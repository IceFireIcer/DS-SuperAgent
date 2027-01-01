import { createHash } from 'node:crypto'
import { automationStateIn, recordAutomationActivity, type AutomationOwner } from './automation-main.js'
import { canonicalJson, commandTransaction } from './commands.js'
import { isExecutionPaused } from './execution-pauses.js'
import type { Effects, Effect, EffectContext, EffectResult } from './effects.js'
import type { FeishuSourceReply } from './feishu-delivery.js'
import { CoreError, identifier } from './model.js'
import { goalRows, type GoalOptions, type ProductGoal } from './product-goals.js'
import { nextAt, validWhen, type ScheduleWhen } from './product-schedules.js'
import { automationWorkspaceIn, type AutomationTarget, type WorkspaceSource } from './product-workspaces.js'
import type { ProductUsage, ProductUsageReport } from './product-usage.js'
import { proactiveSourceGrant } from './proactive-actions.js'
import { readResultReviewSummary } from './result-review.js'
import { isCurrentSourceEvent, type SourceEvent } from './source-events.js'
import type { AsyncTx, Storage } from './storage.js'
import { reportWorkIn } from './work-board.js'

export const reportFields: Record<string, readonly string[]> = {
  'report-create': ['instanceId', 'commandId', 'title', 'target', 'timezone', 'when', 'external'],
  'report-read': ['instanceId', 'reportId'],
  'report-list': ['instanceId'],
  'report-cancel': ['instanceId', 'commandId', 'reportId'],
}

type ReportTarget = AutomationTarget & { projectId: string }
interface Audience {
  sourceEventId: string
  grant?: string
  destination: FeishuSourceReply['destination']
}
export interface PeriodicReport {
  id: string
  instanceId: string
  title: string
  target: ReportTarget
  authorizedBy: string
  when: ScheduleWhen
  timezone: string
  from: number
  nextAt?: number | undefined
  createdAt: number
  owner?: AutomationOwner
  external?: Audience
  status: 'active' | 'cancelled' | 'settled'
  reason?: string
}
interface Receipt {
  id: string
  reportId: string
  instanceId: string
  actorId: string
  owner: AutomationOwner
  scope: ReportTarget
  revision: number
  from: number
  to: number
  final: boolean
  facts: ReportFact[]
  cost: ReportCost
  messageId: string
  receivedAt: number
  external?: FeishuSourceReply & { effectId: string; generation: string }
}
interface ReportFact {
  workItemId: string
  workBriefId: string
  conversationId: string
  ticketId?: string
  reportId?: string
  resultVersion?: string
  status: string
  at: number
  evidence?: string
}
interface ReportCost {
  status: 'available' | 'partial' | 'missing'
  calls: number
  amounts: Record<string, number>
  missingPrice: number
  missingUsage: number
}
interface Options extends GoalOptions {
  board(): Parameters<typeof reportWorkIn>[1]
  usage: Pick<ProductUsage, 'read'>
  effects: Pick<Effects, 'enqueue' | 'receiptInTransaction'>
}
const hash = (data: unknown) => createHash('sha256').update(canonicalJson(data)).digest('hex')
const invalid = (message: string) => new CoreError('INVALID_INPUT', message)
const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'The original report scope or audience no longer has access.')

async function audienceIn(tx: AsyncTx, target: ReportTarget, sourceEventId: string): Promise<Audience> {
  identifier(sourceEventId, 'sourceEventId')
  const event = await tx.get<SourceEvent>('source-event', sourceEventId)
  if (!event || event.id !== sourceEventId || event.instanceId !== tx.instanceId || event.source.kind !== 'feishu'
    || event.authorKind !== 'human' || event.addressing === 'ambient' || !await isCurrentSourceEvent(tx, event)) throw denied()
  const workspace = await automationWorkspaceIn(tx, target)
  const project = await tx.get<{ sources?: WorkspaceSource[] }>('workspace-registry', target.projectId)
  const sourceInstanceId = event.source.sourceInstanceId
  const allowed = [...workspace.sources ?? [], ...project?.sources ?? []].some(source => source.kind === 'feishu' && !source.unavailable
    && source.sourceInstanceId === sourceInstanceId && (!source.threadId || source.threadId === event.threadId))
  const policy = await tx.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state', JSON.stringify(['policy-state', sourceInstanceId]))
  const grant = await proactiveSourceGrant(tx, sourceInstanceId)
  if (!allowed || grant === null || !policy?.configuration.allowedRequesterIds.includes(event.authorId)) throw denied()
  return { sourceEventId, ...(grant ? { grant } : {}), destination: {
    sourceInstanceId, actorId: event.authorId, eventId: event.objectId, threadId: event.threadId } }
}

async function reportGoalIn(tx: AsyncTx, target: ReportTarget, actorId: string) {
  if (!target.goalId) return
  const goal = await tx.get<ProductGoal>('product-goal', target.goalId)
  if (!goal || goal.id !== target.goalId || goal.instanceId !== tx.instanceId || goal.authorizedBy !== actorId
    || goal.target.workspaceId !== target.workspaceId || goal.target.projectId !== target.projectId
    || target.environmentId && goal.target.environmentId !== target.environmentId) throw denied()
  return goal
}

function goalReportEnd(goal: ProductGoal | undefined) {
  // A delayed wake can record expiry much later than the authorized cutoff.
  if (goal?.status === 'stopped') return Math.min(goal.updatedAt, goal.stopAt)
  return goal?.completedAt
}

function costs(usage: ProductUsageReport | undefined, briefIds: Set<string>): ReportCost {
  const rows = usage?.byWork.filter(row => briefIds.has(row.id)) ?? []
  const result: ReportCost = { status: 'missing', calls: 0, amounts: {}, missingPrice: 0, missingUsage: 0 }
  for (const { total, unavailableSessions } of rows) {
    result.calls += total.calls
    result.missingPrice += total.cost.missingPriceCalls
    result.missingUsage += total.cost.missingUsageCalls + unavailableSessions
    for (const charge of total.cost.amounts) result.amounts[charge.currency] = (result.amounts[charge.currency] ?? 0) + charge.amount
  }
  if (rows.length) result.status = result.missingUsage || result.missingPrice || usage?.coverage.status !== 'available' ? 'partial' : 'available'
  return result
}

async function factsIn(tx: AsyncTx, options: Options, scope: ReportTarget, goal: ProductGoal | undefined, from: number, to: number, final: boolean) {
  const rows = await reportWorkIn(tx, options.board(), scope.workspaceId, scope.projectId)
  const facts: ReportFact[] = []
  const seen = new Set<string>()
  const briefIds = new Set<string>()
  const selected = goal && new Set(goal.progress?.map(row => row.workItemId))
  for (const row of rows) {
    if (selected && !selected.has(row.id)) continue
    briefIds.add('brief:' + row.workBriefId)
    const at = row.observedAt ?? row.createdAt
    if (!final && (at < from || at >= to)) continue
    const review = await readResultReviewSummary(tx, { instanceId: tx.instanceId, conversationId: row.conversationId,
      mainId: row.mainId, workBriefId: row.workBriefId, workItemId: row.id, ticketId: row.ticketId,
      directionVersion: row.directionVersion }, { remote: false, canReadTicket: options.canReadTicket })
    const status = row.question ? 'decision' : review?.verification === 'failed' || row.status === 'failed' ? 'failed'
      : row.status === 'reported' ? review?.verification === 'passed' ? 'completed' : 'unverified' : row.status
    const identity = hash([row.ticketId ?? row.id, row.directionVersion ?? null, row.reportId ?? null, status])
    if (seen.has(identity)) continue
    seen.add(identity)
    facts.push({ workItemId: row.id, workBriefId: row.workBriefId, conversationId: row.conversationId, status, at,
      ...(row.ticketId && { ticketId: row.ticketId }), ...(row.reportId && { reportId: row.reportId }),
      ...(review?.resultVersion && { resultVersion: review.resultVersion }), ...(row.evidence && { evidence: row.evidence }) })
  }
  return { facts, briefIds }
}

function renderReport(rule: PeriodicReport, receipt: Receipt, external = false) {
  const { from, to, final, revision, facts, cost } = receipt
  const date = (at: number) => new Intl.DateTimeFormat('en', { timeZone: rule.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(at)
  const lines = [rule.title + (final ? ' · Final settlement' : ''), date(from) + ' – ' + date(to) + ' (' + rule.timezone + ') · v' + revision]
  if (!facts.length) lines.push('No verified changes in this period.')
  for (const fact of facts) {
    const reference = fact.ticketId ? 'superagent://' + encodeURIComponent(receipt.instanceId) + '/tickets/' + encodeURIComponent(fact.ticketId)
      : fact.workItemId
    lines.push(fact.status + ' · ' + reference + (fact.reportId ? ' · ' + fact.reportId : ''))
    if (!external && fact.evidence) lines.push(fact.evidence)
  }
  lines.push(cost.status === 'missing' ? 'Usage and cost data missing.' : 'Calls ' + cost.calls + ' · ' + JSON.stringify(cost.amounts)
    + (cost.status === 'partial' ? ' · Usage or pricing incomplete.' : ''))
  return lines.join('\n')
}

export class PeriodicReports {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly actorId: string,
    private readonly options: Options, private readonly now = Date.now) {}

  private async readIn(tx: AsyncTx, id: unknown) {
    identifier(id, 'reportId')
    const rule = await tx.get<PeriodicReport>('product-report', id)
    if (!rule || rule.id !== id || rule.instanceId !== this.instanceId || rule.authorizedBy !== this.actorId) throw denied()
    await automationWorkspaceIn(tx, rule.target)
    await reportGoalIn(tx, rule.target, this.actorId)
    return rule
  }

  async dispatch(endpoint: string, payload: Record<string, unknown>) {
    const fields = reportFields[endpoint]
    if (!fields || Object.keys(payload).some(key => !fields.includes(key))) throw invalid('Unexpected report field.')
    if (payload.instanceId !== this.instanceId) throw denied()
    if (endpoint === 'report-list') return this.storage.transaction(this.instanceId, async tx => {
      const items = []
      for await (const rule of goalRows<PeriodicReport>(tx, 'product-report', 'report-')) {
        if (rule.authorizedBy !== this.actorId) continue
        try { items.push(await this.readIn(tx, rule.id)) }
        catch (error) { if (!(error instanceof CoreError) || !['SOURCE_NOT_AUTHORIZED', 'ENVIRONMENT_DENIED'].includes(error.code)) throw error }
      }
      return { items }
    })
    if (endpoint === 'report-read') return this.storage.transaction(this.instanceId, async tx => {
      const rule = await this.readIn(tx, payload.reportId)
      const receipts = []
      for await (const receipt of goalRows<Receipt>(tx, 'product-report-receipt', rule.id + ':')) {
        if (receipt.actorId !== this.actorId || receipt.instanceId !== this.instanceId) continue
        const sent = receipt.external && await this.options.effects.receiptInTransaction(tx, receipt.external.effectId, receipt.external.generation)
        receipts.push({ ...receipt, ...(receipt.external ? { external: { ...receipt.external, state: sent?.delivery ?? 'pending' } } : {}) })
      }
      return { ...rule, receipts }
    })
    identifier(payload.commandId, 'commandId')
    const fingerprint = hash([endpoint, payload])
    const command = 'command:' + hash([this.actorId, payload.commandId])
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string; id: string }>('product-report', command)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This report command has other input.')
        return this.readIn(tx, prior.id)
      }
      if (endpoint === 'report-cancel') {
        const previous = await this.readIn(tx, payload.reportId)
        const rule = { ...previous, status: 'cancelled' as const, nextAt: undefined }
        await tx.replace('product-report', rule.id, rule)
        await tx.insert('product-report', command, { fingerprint, id: rule.id })
        return rule
      }
      const { title, timezone } = payload
      if (typeof title !== 'string' || !title.trim() || Buffer.byteLength(title) > 120 || typeof timezone !== 'string'
        || !timezone || timezone.length > 128) throw invalid('Provide the report title and timezone.')
      try { new Intl.DateTimeFormat('en', { timeZone: timezone }) }
      catch { throw invalid('Choose an IANA timezone.') }
      const target = payload.target as ReportTarget
      if (!target || Object.keys(target).some(key => !['workspaceId', 'projectId', 'goalId', 'environmentId'].includes(key))) throw invalid('Choose a report scope.')
      identifier(target.workspaceId, 'workspaceId')
      identifier(target.projectId, 'projectId')
      if (target.goalId !== undefined) identifier(target.goalId, 'goalId')
      if (target.environmentId !== undefined) identifier(target.environmentId, 'environmentId')
      await automationWorkspaceIn(tx, target)
      const goal = await reportGoalIn(tx, target, this.actorId)
      const when = validWhen(payload.when as ScheduleWhen)
      if (when.kind !== 'daily' && when.kind !== 'weekly') throw invalid('Choose daily or weekly reporting.')
      const external = payload.external as { sourceEventId: string; approved: boolean } | undefined
      if (external !== undefined && (!external || external.approved !== true || Object.keys(external).some(key => !['sourceEventId', 'approved'].includes(key)))) {
        throw invalid('External reports require explicit authorization for an original source event.')
      }
      const createdAt = this.now()
      const owner = goal?.owner
      const rule: PeriodicReport = { id: 'report-' + hash([this.instanceId, this.actorId, payload.commandId]), instanceId: this.instanceId,
        target: structuredClone(goal?.target ?? target), authorizedBy: this.actorId, title: title.trim(), when, timezone, from: createdAt,
        createdAt, status: 'active', nextAt: nextAt({ when, timezone, createdAt }, createdAt), ...(owner && { owner }),
        ...(external && { external: await audienceIn(tx, target, external.sourceEventId) }) }
      await tx.insert('product-report', rule.id, rule)
      await tx.insert('product-report', command, { fingerprint, id: rule.id })
      return rule
    })
  }

  async tick(now = this.now()) {
    const ids = await this.storage.transaction(this.instanceId, async tx => {
      const result = []
      for await (const rule of goalRows<PeriodicReport>(tx, 'product-report', 'report-')) {
        if (rule.authorizedBy === this.actorId && rule.status === 'active') result.push(rule.id)
      }
      return result
    })
    for (const id of ids) {
      try {
        // Bound work per wake without dropping elapsed local periods during a long outage.
        for (let period = 0; period < 31; period++) if (!await this.settle(id, now)) break
      } catch (error) {
        if (!(error instanceof CoreError)) throw error
        await this.storage.transaction(this.instanceId, async tx => {
          const previous = await tx.get<PeriodicReport>('product-report', id)
          if (previous?.status === 'active' && previous.authorizedBy === this.actorId) await tx.replace('product-report', id,
            { ...previous, reason: error.code })
        })
      }
    }
  }

  private async settle(id: string, now: number) {
    const planned = await this.storage.transaction(this.instanceId, async tx => {
      const rule = await this.readIn(tx, id)
      if (rule.status !== 'active' || rule.nextAt === undefined) return
      const goal = await reportGoalIn(tx, rule.target, this.actorId)
      const end = goalReportEnd(goal)
      const final = end !== undefined && end <= now && end <= rule.nextAt
      const to = final ? Math.max(end, rule.from + 1) : rule.nextAt
      if (!final && to > now) return
      return { rule, to, final, end, revision: goal?.revision ?? 1 }
    })
    if (!planned) return false
    const { rule: original, to, final, revision } = planned
    const owner = await this.options.ensure(original.target, async tx => {
      const rule = await this.readIn(tx, id)
      return rule.status === 'active' && rule.from === original.from && rule.nextAt === original.nextAt
    })
    if (!owner) return false
    const usage = await this.options.usage.read(false, { from: original.from, to }).catch(() => undefined)
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const rule = await this.readIn(tx, id)
      if (rule.status !== 'active' || rule.from !== original.from || rule.nextAt !== original.nextAt) return false
      if (rule.owner && (rule.owner.mainId !== owner.mainId || rule.owner.conversationId !== owner.conversationId)) throw denied()
      await this.options.authorizeIn(tx, owner)
      if ((await tx.get<{ enabled: boolean }>('product-schedule-source', 'product-schedule-source'))?.enabled === false
        || await isExecutionPaused(tx, { projectId: owner.projectId, background: true })) return false
      const goal = await reportGoalIn(tx, rule.target, this.actorId)
      if ((goal?.revision ?? 1) !== revision || goalReportEnd(goal) !== planned.end) return false
      const state = await automationStateIn(tx, owner, this.actorId)
      if (!state || state.mainId !== owner.mainId || goal?.owner && goal.owner.mainId !== state.mainId) throw denied()
      const receiptId = rule.id + ':' + String(to).padStart(16, '0') + ':' + hash([rule.target, rule.from, to, revision, owner.mainId, rule.external ?? null])
      const previous = await tx.get<Receipt>('product-report-receipt', receiptId)
      if (!previous) {
        const { facts, briefIds } = await factsIn(tx, this.options, rule.target, goal, rule.from, to, final)
        const receipt: Receipt = { id: receiptId, reportId: id, instanceId: this.instanceId, actorId: this.actorId, owner,
          scope: rule.target, revision, from: rule.from, to, final, facts, cost: costs(usage, briefIds), messageId: 'report:' + hash(receiptId), receivedAt: this.now() }
        await recordAutomationActivity(tx, state, receipt.messageId, renderReport(rule, receipt))
        if (rule.external) {
          const current = await audienceIn(tx, rule.target, rule.external.sourceEventId)
          if (hash(current) !== hash(rule.external)) throw denied()
          const effect = await this.options.effects.enqueue(tx, { key: receiptId, stream: 'outbox', scope: 'report:' + id,
            payload: { type: 'periodic-report', receiptId } })
          receipt.external = { id: receiptId, text: renderReport(rule, receipt, true), createdAt: receipt.receivedAt,
            destination: current.destination, effectId: effect.id, generation: effect.generation }
        }
        await tx.insert('product-report-receipt', receiptId, receipt)
      }
      const next = nextAt(rule, to)
      const { reason: _reason, ...base } = rule
      await tx.replace('product-report', id, { ...base, owner, from: to, ...(final
        ? { status: 'settled', nextAt: undefined } : { nextAt: next }) })
      return !final && !!next && Math.min(next, planned.end ?? next) <= now
    })
  }
}

export async function deliverPeriodicReport(storage: Storage, instanceId: string, effect: Effect, context: EffectContext,
  reconciling: boolean, channel: {
    deliverSourceReply?(reply: FeishuSourceReply, context: EffectContext): Promise<EffectResult>
    reconcileSourceReply?(reply: FeishuSourceReply, context: EffectContext): Promise<EffectResult>
  }): Promise<EffectResult> {
  const invalid = (): EffectResult => ({ type: reconciling ? 'unknown' : 'permanent', reason: 'REPORT_AUDIENCE_UNAVAILABLE' })
  if (effect.payload.receiptId !== effect.key || context.inspectOnly) return invalid()
  const reply = await storage.transaction(instanceId, async tx => {
    const receipt = await tx.get<Receipt>('product-report-receipt', effect.key)
    const external = receipt?.external
    if (!receipt || receipt.instanceId !== tx.instanceId || external?.effectId !== effect.id || external.generation !== effect.generation) return
    const rule = await tx.get<PeriodicReport>('product-report', receipt.reportId)
    if (!rule || rule.authorizedBy !== receipt.actorId || rule.status === 'cancelled' || !rule.external
      || rule.owner?.mainId !== receipt.owner.mainId || hash(rule.target) !== hash(receipt.scope)
      || (await tx.get<{ enabled: boolean }>('product-schedule-source', 'product-schedule-source'))?.enabled === false
      || await isExecutionPaused(tx, { background: true, projectId: rule.target.projectId })) return
    const goal = await reportGoalIn(tx, rule.target, rule.authorizedBy)
    if (goal && goal.revision !== receipt.revision) return
    const current = await audienceIn(tx, rule.target, rule.external.sourceEventId)
    if (hash(current) !== hash(rule.external) || hash(current.destination) !== hash(external.destination)) return
    return { ...external, attempts: effect.attempts }
  }).catch(error => {
    if (error instanceof CoreError && ['SOURCE_NOT_AUTHORIZED', 'ENVIRONMENT_DENIED'].includes(error.code)) return
    throw error
  })
  if (!reply) return invalid()
  const action = reconciling ? channel.reconcileSourceReply?.bind(channel) : channel.deliverSourceReply?.bind(channel)
  return action ? action(reply, context) : { type: 'unknown', reason: 'REPORT_CHANNEL_UNAVAILABLE' }
}
