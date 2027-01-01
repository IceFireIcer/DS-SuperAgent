import { canonicalJson, commandTransaction } from './commands.js'
import type { RoleConfigView } from './config.js'
import type { Effects } from './effects.js'
import type { ExecutionEnvironment } from './environment.js'
import { isExecutionPaused } from './execution-pauses.js'
import { CoreError, identifier, type DesktopSource } from './model.js'
import type { NativeSessions } from './native-sessions.js'
import { digest } from './operation-approval.js'
import { assertUnoccupiedIn } from './resource-coordination.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief, MainWorkNotification, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'
import { affectedItemsIn, currentRouterIn, dependencyState, linkedItemIn, normalizeRevision, recheckIn, revisePlan,
  subscriptionState, subscriptionVersion, validateRevisionIn, verifyDependencyFiles, type AttachRevision, type PlanRevision,
  type PlanRevisionRequest, type Subscription } from './work-dependencies.js'
import { safeRelative } from './worktree-files.js'

const address = ['instanceId', 'conversationId', 'mainId', 'workBriefId']
const mutation = [...address, 'commandId', 'expectedRevision']
export const planActionFields = {
  'work-plan-status': address,
  'work-plan-subscribe': [...mutation, 'workItemId', 'subscriptions'],
  'work-plan-propose': [...mutation, 'reason', 'items'],
  'work-plan-conflict': [...mutation, 'workItemId', 'peerWorkItemId', 'peerRevision', 'target'],
  'work-plan-decide': [...mutation, 'conflictId', 'expectedVersion', 'selectedWorkItemId'],
} as const

export type PlanActionEndpoint = keyof typeof planActionFields
interface Access {
  storage: Storage
  instanceId: string
  source: DesktopSource
  environments: readonly ExecutionEnvironment[]
  effects: Pick<Effects, 'enqueue'>
  sessions?: NativeSessions | undefined
  roles?(): Promise<RoleConfigView>
  authorize(tx: AsyncTx, conversationId: string, mainId: string): Promise<void>
  attach: AttachRevision
}
type Item = Awaited<ReturnType<typeof linkedItemIn>>
interface Conflict {
  id: string
  version: number
  mainId: string
  workBriefId: string
  target: string
  members: { itemId: string; ticketId: string; revision: number; targetVersion: string; directionVersion: number }[]
  impact: { workItemId: string; scope: string }[]
  question: string
  selectedWorkItemId?: string
  decidedAt?: number
}

const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'Open the original authorized Main and review both work permissions.')
const stale = () => new CoreError('PLAN_REVISION_CONFLICT', 'Read the current plan and the current decision before continuing.')
const invalid = () => new CoreError('INVALID_INPUT', 'Choose a current plan, its work items and a supported action.')

async function ownerIn(tx: AsyncTx, access: Access, input: Record<string, unknown>) {
  const { mainId, workBriefId, conversationId = 'main' } = input
  identifier(mainId, 'mainId'); identifier(workBriefId, 'workBriefId'); identifier(conversationId, 'conversationId')
  await access.authorize(tx, conversationId, mainId)
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
  if (brief?.mainId !== mainId || brief.id !== workBriefId || brief.instanceId !== tx.instanceId
    || brief.authorization.actorId !== access.source.actorId || brief.authorization.sourceInstanceId !== access.source.sourceInstanceId
    || split?.workBriefId !== brief.id || split.sourceEventId !== brief.sourceEventId) throw denied()
  return { brief, split, revision: split.revision ?? 1 }
}

async function status(access: Access, input: Record<string, unknown>) {
  const snapshot = await access.storage.transaction(access.instanceId, async tx => {
    const { brief, split, revision } = await ownerIn(tx, access, input)
    const router = await currentRouterIn(tx, brief)
    const key = await tx.get<string>('work-plan-revision', 'current:' + brief.id)
    const last = key && await tx.get<PlanRevision>('work-plan-revision', key)
    const items = []
    const questions = new Map<string, Conflict>()
    for (const id of split.itemIds) {
      const receipt = await tx.get<MainWorkReceipt>('work-receipt', id)
      if (receipt?.status !== 'accepted') {
        items.push({ workItemId: id, blocked: 'ticket-pending' })
        continue
      }
      const { item, basis } = await linkedItemIn(tx, id, brief.authorization)
      const ticketId = basis.ticket.id
      const dependencies = await dependencyState(tx, ticketId)
      const changes = await subscriptionState(tx, ticketId)
      const conflictId = await tx.get<string>('work-plan-revision', 'question:' + ticketId)
      const conflict = conflictId && await tx.get<Conflict>('work-plan-revision', conflictId)
      if (conflict && conflict.mainId === brief.mainId && conflict.workBriefId === brief.id) questions.set(conflict.id, conflict)
      items.push({ workItemId: id, ticketId, directionVersion: basis.directionVersion, dataVersion: item.version,
        ...(basis.assignment ? { generation: basis.assignment.generation } : {}),
        ...(dependencies.blocked ? { blocked: dependencies.blocked } : {}), dependencies,
        ...(changes.denied ? {} : { changes: changes.pending, subscriptions: changes.subscriptions }) })
    }
    return { revision, router, ...(last ? { last } : {}), questions: [...questions.values()], items }
  })
  const items = []
  for (const row of snapshot.items) {
    if (!('dependencies' in row)) { items.push(row); continue }
    const { dependencies, ...item } = row
    const readable = await verifyDependencyFiles(dependencies, access.environments, access.instanceId)
    const blocked = item.blocked ?? (readable ? undefined : 'artifact-unavailable')
    const requirements = dependencies.checks.filter(row => row.consumerId === item.ticketId).map(row => row.proof)
    items.push({ ...item, ...(blocked ? { blocked } : {}), requirements })
  }
  return { ...snapshot, items }
}

async function subscribe(tx: AsyncTx, row: Item, subscriptions: unknown) {
  if (!Array.isArray(subscriptions) || subscriptions.length > 20) throw invalid()
  const next: Subscription[] = []
  for (const ref of subscriptions) {
    if (!ref || Object.keys(ref).some(field => !['id', 'kind', 'mode'].includes(field))
      || !['work', 'project', 'memory'].includes(ref.kind) || !['interface', 'reference'].includes(ref.mode)
      || next.some(prior => prior.id === ref.id && prior.kind === ref.kind)) throw invalid()
    identifier(ref.id, 'subscription reference')
    const revision = await subscriptionVersion(tx, row.item, row.brief, ref)
    if (!revision) throw denied()
    next.push({ kind: ref.kind, id: ref.id, mode: ref.mode, revision })
  }
  const key = 'subscriptions:' + row.basis.ticket.id
  if (!await tx.replace('work-plan-revision', key, next)) await tx.insert('work-plan-revision', key, next)
  return { workItemId: row.item.id, subscriptions: next }
}

function conflictMember({ basis, item }: Item) {
  return { itemId: item.id, ticketId: basis.ticket.id, revision: basis.split?.revision ?? 1,
    targetVersion: basis.targetVersion, directionVersion: basis.directionVersion }
}

async function membersIn(tx: AsyncTx, brief: MainWorkBrief, conflict: Conflict) {
  const members = []
  for (const expected of conflict.members) {
    const current = await linkedItemIn(tx, expected.itemId, brief.authorization)
    if (canonicalJson(conflictMember(current)) !== canonicalJson(expected)
      || await tx.get('work-plan-revision', 'hold:' + expected.ticketId) !== conflict.id) throw stale()
    members.push(current)
  }
  return members
}

export async function planQuestionCurrentIn(tx: AsyncTx, notice: MainWorkNotification) {
  const id = notice.update.id.slice('plan-question:'.length)
  const conflict = await tx.get<Conflict>('work-plan-revision', id)
  const brief = await tx.get<MainWorkBrief>('work-brief', notice.update.workBriefId)
  if (!conflict || conflict.decidedAt !== undefined || conflict.mainId !== notice.mainId || conflict.question !== notice.update.summary
    || !brief || conflict.workBriefId !== brief.id || brief.mainId !== conflict.mainId
    || conflict.members[0]?.itemId !== notice.update.workItemId || conflict.members[0]?.ticketId !== notice.update.ticketId) return false
  try { await membersIn(tx, brief, conflict); return true }
  catch (error) {
    if (error instanceof CoreError && ['SOURCE_NOT_AUTHORIZED', 'PLAN_REVISION_CONFLICT'].includes(error.code)) return false
    throw error
  }
}

async function ask(tx: AsyncTx, access: Access, owner: Item, input: Record<string, unknown>) {
  identifier(input.peerWorkItemId, 'peerWorkItemId')
  safeRelative(input.target)
  const peer = await linkedItemIn(tx, input.peerWorkItemId, owner.brief.authorization)
  if ((peer.basis.split?.revision ?? 1) !== input.peerRevision) throw stale()
  if (peer.brief.mainId === owner.brief.mainId || !owner.brief.environmentId
    || peer.brief.environmentId !== owner.brief.environmentId || peer.brief.workspace?.projectId !== owner.brief.workspace?.projectId
    || peer.brief.workspace?.workspaceId !== owner.brief.workspace?.workspaceId
    || peer.brief.sourceHandoffId || owner.brief.sourceHandoffId) throw denied()
  const members = [owner, peer].map(conflictMember)
  const id = 'conflict:' + digest([input.target, members.toSorted((a, b) => a.itemId.localeCompare(b.itemId))])
  const existing = await tx.get<Conflict>('work-plan-revision', id)
  if (existing) return { id, version: existing.version, mainId: existing.mainId, pending: !existing.decidedAt }
  for (const { ticketId } of members) {
    if (await tx.get('work-plan-revision', 'hold:' + ticketId)) throw stale()
  }
  const affected = await affectedItemsIn(tx, owner.brief.authorization, members.map(value => value.itemId))
  const impact = affected.map(({ item, scope }) => ({ workItemId: item.id, scope }))
  const question = 'Two authorized work items require incompatible versions of ' + input.target
    + '. Which interface should both use, this request or the other request?'
  const conflict: Conflict = { id, version: 1, mainId: owner.brief.mainId, workBriefId: owner.brief.id,
    target: input.target, members, impact, question }
  await tx.insert('work-plan-revision', id, conflict)
  for (const { ticketId } of members) {
    await tx.insert('work-plan-revision', 'hold:' + ticketId, id)
    const key = 'question:' + ticketId
    if (!await tx.replace('work-plan-revision', key, id)) await tx.insert('work-plan-revision', key, id)
  }
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', owner.item.id)
  if (!receipt) throw denied()
  const updateId = 'plan-question:' + id
  const notification: MainWorkNotification = { mainId: owner.brief.mainId, receipt,
    update: { version: 1, id: updateId, workBriefId: owner.brief.id, workItemId: owner.item.id,
      ticketId: owner.basis.ticket.id, status: 'waiting', owner: 'user', summary: question, needsDecision: true, createdAt: Date.now() } }
  await tx.insert('work-update', updateId, notification)
  await access.effects.enqueue(tx, { key: updateId, stream: 'notice', scope: 'main:' + owner.brief.mainId,
    payload: { type: 'main-work-update', updateId } })
  return { id, version: conflict.version, mainId: conflict.mainId, pending: true }
}

async function decide(tx: AsyncTx, access: Access, brief: MainWorkBrief, input: Record<string, unknown>) {
  identifier(input.conflictId, 'conflictId')
  identifier(input.selectedWorkItemId, 'selectedWorkItemId')
  const conflict = await tx.get<Conflict>('work-plan-revision', input.conflictId)
  if (!conflict || conflict.id !== input.conflictId || conflict.workBriefId !== brief.id || conflict.mainId !== brief.mainId) throw denied()
  if (conflict.decidedAt !== undefined || conflict.version !== input.expectedVersion) throw stale()
  const members = await membersIn(tx, brief, conflict)
  const selected = members.find(row => row.item.id === input.selectedWorkItemId)
  if (!selected) throw invalid()
  const env = access.environments.find(row => row.config.id === brief.environmentId)
  if (!env || env.kind !== 'local' || !env.config.permissions.includes('write')) throw denied()
  env.authorize({ instanceId: tx.instanceId, actorId: brief.authorization.actorId })
  await assertUnoccupiedIn(tx, env.config.root, conflict.target)
  for (const row of members) {
    if (row.basis.ticket.constraint || await isExecutionPaused(tx, { ticketId: row.basis.ticket.id })) throw stale()
    const message = row === selected ? 'Preserve the selected interface for ' + conflict.target + '.'
      : 'Use the selected interface for ' + conflict.target + ' from work item ' + selected.item.id + '. Inspect its current evidence before continuing.'
    const receipt = await recheckIn(tx, row, message, access.attach, conflict.id)
    if (receipt.status !== 'attached') throw stale()
    await tx.remove('work-plan-revision', 'hold:' + row.basis.ticket.id)
  }
  const decision = { ...conflict, selectedWorkItemId: selected.item.id, decidedAt: Date.now(), version: conflict.version + 1 }
  await tx.replace('work-plan-revision', conflict.id, decision)
  return decision
}

async function propose(access: Access, input: Record<string, unknown>) {
  const { sessions, roles } = access
  if (!sessions || !roles) throw new CoreError('DELEGATION_UNAVAILABLE', 'The original Router is unavailable.')
  const normalized = normalizeRevision(input as unknown as PlanRevisionRequest)
  const { brief, router, prior } = await access.storage.transaction(access.instanceId, async tx => {
    const { brief, split, revision } = await ownerIn(tx, access, input)
    const prior = await tx.get<{ fingerprint: string; value: PlanRevision }>('work-plan-command', digest([brief.authorization, input.commandId]))
    if (!prior) {
      if (revision !== normalized.expectedRevision) throw stale()
      if (await isExecutionPaused(tx, { workBriefId: brief.id })) throw new CoreError('EXECUTION_PAUSED', 'Resume work to change its plan.')
      await validateRevisionIn(tx, split.itemIds, brief.authorization, normalized)
    }
    return { brief, router: prior?.value.router ?? await currentRouterIn(tx, brief), prior }
  })
  const request = { ...normalized, router }
  const publish = () => revisePlan(access.storage, request, brief.authorization, async tx => {
    await ownerIn(tx, access, input)
  }, access.attach)
  if (prior) return publish()
  let result: PlanRevision | undefined
  await sessions.run({ role: 'router', sessionId: router.sessionId, phase: 'planning', profile: (await roles()).roles.router,
    usageScope: { workBriefId: brief.id }, stepBudget: 3,
    text: 'Review the requested revision to the accepted plan. Call submit_plan_revision only for the exact requested changes. '
      + JSON.stringify({ workBriefId: brief.id, revision: request.expectedRevision, items: request.items, reason: request.reason }),
    tools: [{ name: 'submit_plan_revision', description: 'Submit the requested revision to the Engine for independent checks.', parameters: {},
      execute: async () => {
        result = await publish()
        return JSON.stringify({ id: result.id, revision: result.revision })
      } }] })
  if (!result) throw new CoreError('WORK_PLAN_PENDING', 'The Router has not submitted this plan revision.')
  return result
}

export async function dispatchPlanAction(endpoint: PlanActionEndpoint, input: Record<string, unknown>, access: Access): Promise<unknown> {
  if (input.instanceId !== access.instanceId || !access.source.allowedActorIds.includes(access.source.actorId)) throw denied()
  const fields: readonly string[] = planActionFields[endpoint]
  if (!fields || Object.keys(input).some(name => !fields.includes(name))) throw invalid()
  if (endpoint === 'work-plan-status') return status(access, input)
  identifier(input.commandId, 'commandId')
  if (endpoint === 'work-plan-propose') return propose(access, input)
  const fingerprint = digest([endpoint, input])
  return commandTransaction(access.storage, access.instanceId, async tx => {
    const { brief, revision, split } = await ownerIn(tx, access, input)
    const key = 'action:' + digest([brief.authorization, input.commandId])
    const previous = await tx.get<{ fingerprint: string; result: unknown }>('work-plan-command', key)
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The plan decision command changed.')
      return previous.result
    }
    if (revision !== input.expectedRevision) throw stale()
    if (await isExecutionPaused(tx, { workBriefId: brief.id })) throw new CoreError('EXECUTION_PAUSED', 'Resume work to change its plan.')
    let result
    if (endpoint === 'work-plan-decide') result = await decide(tx, access, brief, input)
    else {
      identifier(input.workItemId, 'workItemId')
      if (!split.itemIds.includes(input.workItemId)) throw denied()
      const own = await linkedItemIn(tx, input.workItemId, brief.authorization)
      result = endpoint === 'work-plan-conflict' ? await ask(tx, access, own, input) : await subscribe(tx, own, input.subscriptions)
    }
    await tx.insert('work-plan-command', key, { fingerprint, result })
    return result
  })
}
