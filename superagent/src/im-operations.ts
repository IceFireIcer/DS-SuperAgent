// Adapted from DS Bot v0.4.14 host/im/index.js approval cards for product Ticket ownership.
import { commandTransaction } from './commands.js'
import { isExecutionPaused } from './execution-pauses.js'
import type { Assignment } from './execution.js'
import { feishuQuestionCode } from './feishu-delivery.js'
import type { ImAddress, ImInbound, ImSendOptions } from './im-accounts/types.js'
import type { IntakePolicy, Work } from './model.js'
import { digest } from './operation-approval.js'
import { operationRecordKind as kind, type OperationApproval, type OperationPolicy, type OperationPolicyRule } from './operation-policy.js'
import { isCurrentSourceEvent, type SourceEvent } from './source-events.js'
import type { AsyncTx, Storage } from './storage.js'
import { workerStopIn } from './worker-handoff.js'

interface Accounts {
  isPaired(address: ImAddress): boolean
  send(address: ImAddress, text: string, key: string, signal: AbortSignal, options?: ImSendOptions): Promise<string>
}

const lifetime = 15 * 60_000
const outbox = 'im-send:'
const unavailable = 'This approval has expired or belongs to another request.'
const reviewLocally = 'Review this operation on the host in Settings → Operation policies.'

function sameOrigin(a: ImAddress, b: ImAddress) {
  return a.platform === b.platform && a.accountId === b.accountId && a.pairId === b.pairId
    && a.appId === b.appId && a.tenantKey === b.tenantKey && a.senderId === b.senderId
    && a.conversationId === b.conversationId && a.threadId === b.threadId
    && (a.chatType ?? 'direct') === (b.chatType ?? 'direct') && a.workspaceId === b.workspaceId && a.mainId === b.mainId
}

function ordinary({ request }: OperationApproval, rules: OperationPolicyRule[]) {
  if (request.deviceId || request.risk !== 'low' || rules.some(rule => rule.risk !== 'low')) return false
  // Only actions whose meaning the Host owns can be approved in chat. Connector tools may use arbitrary names.
  return request.capability === 'environment' && ['read', 'write', 'test'].includes(request.action)
    || request.capability === 'work-verification' && ['source', 'structure', 'content'].includes(request.action)
}

function decision(text: string) {
  const button = /^a:([a-f0-9-]{36}):(allow|reject)$/iu.exec(text)
  if (button) return { id: button[1]!.toLowerCase(), approved: button[2]!.toLowerCase() === 'allow' }
  const reply = /^A-([a-f0-9]{16})(?:\s*:\s*|\s+)(approve|allow|deny|reject|1|2|允许|拒绝)$/iu.exec(text)
  if (reply) return { code: reply[1]!.toLowerCase(), approved: /^(approve|allow|1|允许)$/iu.test(reply[2]!) }
  return undefined
}

export class ImOperations {
  private flushing: Promise<void> | undefined

  constructor(private readonly policy: OperationPolicy, private readonly accounts: Accounts,
    private readonly storage: Storage, private readonly instanceId: string, private readonly now: () => number = Date.now) {
    policy.onPendingApproval = () => { void this.flush().catch(() => {}) }
  }

  private async current(tx: AsyncTx, id: string) {
    const current = await this.policy.pendingApprovalIn(tx, id)
    if (!current || this.now() >= current.pending.createdAt + lifetime) return
    const { pending, rules } = current
    const { ticketId, assignmentId, generation, workItemId, workspaceId, projectId } = pending.request
    if (!ticketId || !generation) return
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId || ticket.state !== 'open' || ticket.constraint
      || (await workerStopIn(tx, ticket)).blocked || await isExecutionPaused(tx, { ticketId })) return
    const run = await tx.get<Assignment>('assignment', ticketId)
    if (!run || run.ticketId !== ticketId || run.generation !== generation || assignmentId && run.id !== assignmentId
      || run.state !== 'running' && !(run.state === 'ended' && pending.request.capability === 'work-verification')) return
    const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    const origin = trigger?.deliveryOrigin
    if (!trigger || trigger.instanceId !== tx.instanceId || trigger.id !== ticket.triggerId || origin?.source.kind !== 'im'
      || !origin.threadId || workspaceId && workspaceId !== trigger.workspace?.workspaceId
      || projectId && projectId !== trigger.workspace?.projectId) return
    if (workItemId && (await tx.get<{ workItemId: string }>('work-ticket', ticketId))?.workItemId !== workItemId) return
    const event = await tx.get<SourceEvent>('source-event', origin.sourceEventId)
    if (!event || event.authorKind !== 'human' || event.authorId !== origin.authorId || event.source.kind !== 'im'
      || event.source.sourceInstanceId !== origin.source.sourceInstanceId || event.source.actorId !== origin.source.actorId
      || event.objectId !== origin.eventId || event.threadId !== origin.threadId || !await isCurrentSourceEvent(tx, event)) return
    const grant = await tx.get<{ configuration: IntakePolicy }>('policy-state', JSON.stringify(['policy-state', event.source.sourceInstanceId]))
    if (!grant?.configuration.allowedRequesterIds.includes(event.source.actorId) || grant.configuration.selfActorIds?.includes(event.authorId)) return
    const route = await tx.get<{ threadId: string; address: ImAddress }>('im-main-address', origin.eventId)
    if (!route?.address || route.threadId !== origin.threadId || !this.accounts.isPaired(route.address)
      || route.address.chatType === 'group' && route.address.senderId !== origin.authorId) return
    const local = !ordinary(pending, rules) || run.environment?.kind !== 'local' || run.environment.id !== pending.request.resource
    return { pending, address: route.address, local }
  }

  flush() {
    return this.flushing ??= this.publish().finally(() => { this.flushing = undefined })
  }

  private async publish() {
    const queue = await this.storage.transaction(this.instanceId, async tx =>
      (await tx.scan<string>(kind, { after: outbox, limit: 32 })).items.filter(row => row.id.startsWith(outbox)))
    for (const { id: key, value: id } of queue) {
      const code = feishuQuestionCode(id)
      const card = await this.storage.transaction(this.instanceId, async tx => {
        const active = await this.current(tx, id)
        if (!active) { await tx.remove(kind, key); return }
        const codeKey = 'im-code:' + code
        const known = await tx.get<string>(kind, codeKey)
        if (!active.local && !known) await tx.insert(kind, codeKey, id)
        if (known && known !== id) active.local = true
        return active
      })
      if (!card) continue
      const { pending, local, address } = card
      const buttons = [{ data: `a:${id}:allow`, label: 'Allow once' }, { data: `a:${id}:reject`, label: 'Reject' }]
      const text = local ? reviewLocally : `A-${code} · ${pending.request.action} · Ticket ${pending.request.ticketId}\nReply A-${code}: 1 to allow once or A-${code}: 2 to reject.`
      try {
        await this.accounts.send(address, text, key, AbortSignal.timeout(10_000), local ? {} : { buttons })
      } catch { continue }
      await this.storage.transaction(this.instanceId, tx => tx.remove(kind, key))
    }
  }

  async receive(message: ImInbound) {
    const text = message.text.trim()
    const choice = decision(text)
    if (!choice) return /^a:|^A-[a-f0-9]{16}\b/iu.test(text)
    if (!this.accounts.isPaired(message) || message.addressing === 'ambient') return true
    const key = 'im-reply:' + digest([message.platform, message.accountId, message.pairId, message.conversationId,
      message.senderId, message.threadId ?? null, message.actionId ?? message.messageId])
    const response = await commandTransaction(this.storage, this.instanceId, async tx => {
      const previous = await tx.get<string>(kind, key)
      if (previous) return previous
      const code = choice.id ? feishuQuestionCode(choice.id) : choice.code!
      const id = await tx.get<string>(kind, 'im-code:' + code)
      if (!id || choice.id && choice.id !== id) return unavailable
      const current = await this.current(tx, id)
      if (!current || !sameOrigin(current.address, message)) return unavailable
      if (current.local) return reviewLocally
      await this.policy.decideOnceIn(tx, current.pending, choice.approved)
      const result = choice.approved ? 'Approved once.' : 'Rejected.'
      await tx.insert(kind, key, result)
      return result
    })
    await this.accounts.send(message, response, key, AbortSignal.timeout(10_000)).catch(() => {})
    return true
  }
}
