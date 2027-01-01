import type { Attention } from './attention.js'
import type { BrowserOperation } from './browser-resources.js'
import { redactObservationText } from './context-observations.js'
import type { Effect } from './effects.js'
import { sameEnvironment, type ExecutionEnvironment } from './environment.js'
import type { Assignment, ReadyReport } from './execution.js'
import { navigationScope } from './main-navigation.js'
import type { Work } from './model.js'
import { memoryMainIn } from './project-index.js'
import { readSourceWorkIndex, type SourceCenterAccess } from './source-center.js'
import type { SourceProjection } from './source-events.js'
import type { AsyncTx } from './storage.js'
import { boardTicket } from './work-board-facts.js'
import { changedTarget, checkpointBasis, latestWorkCheckpoint, type WorkCheckpoint } from './work-checkpoints.js'
import type { MainWorkBrief, MainWorkNotification, MainWorkSplit, MainWorkUpdate } from './work-delegation.js'
import { authorizedItem, dependencyState, evaluateRequirement, subscriptionVersion, type ArtifactCheck,
  type DependencyProof, type PlanRevision, type Subscription } from './work-dependencies.js'
import { observationId } from './work-observations.js'

interface BoardRow {
  id: string
  workBriefId: string
  conversationId: string
  mainId: string
  ticketId: string | undefined
  directionVersion: number | undefined
  generation: string | undefined
  status: string
  reportId: string | undefined
  goal?: string
  resultReview?: { reportId: string | undefined; generation: string | undefined; directionVersion: number; verification: string }
}

interface GraphAccess {
  actorId: string
  sourceInstanceId: string
  clientId?: string | undefined
  sourceAccess?: SourceCenterAccess
  inspect?(check: ArtifactCheck): boolean
  environments?: readonly ExecutionEnvironment[]
  canReadTicket(trigger: Work['trigger']): boolean
}

async function currentResult(tx: AsyncTx, row: BoardRow, ticket: Work['ticket'], assignment: Assignment) {
  if (!row.reportId || ticket.constraint || assignment.state === 'stopping') return
  // The board's review summary also checks stop records, external operations and assignment ownership.
  const review = row.resultReview
  if (review?.reportId !== row.reportId || review.directionVersion !== row.directionVersion || review.generation !== row.generation) return
  const intent = await tx.get<Work['intent']>('intent', ticket.id)
  if (intent?.ticketId !== ticket.id || intent.instanceId !== tx.instanceId || intent.state !== 'ready' || intent.reason !== 'ready-report') return
  const report = await tx.get<ReadyReport>('report', ticket.id)
  if (!report || report.kind !== 'ready' || report.ticketId !== ticket.id || report.id !== row.reportId
    || report.assignmentId !== assignment.id || report.sessionId !== assignment.sessionId || report.directionVersion !== row.directionVersion) return
  const update = await tx.get<MainWorkUpdate>('work-update-head', row.id)
  const notice = update && await tx.get<MainWorkNotification>('work-update', update.id)
  const notified = update && notice?.mainId === row.mainId && notice.update?.id === update.id && update.status === 'success'
    && notice.update.status === 'success' && notice.receipt?.status === 'accepted' && notice.outcome?.status === 'success'
    && notice.outcome.reportId === report.id && [update, notice.update, notice.receipt, notice.outcome].every(fact =>
      fact.workBriefId === row.workBriefId && (fact.workItemId ?? fact.workBriefId) === row.id && fact.ticketId === ticket.id)
  return { reportId: report.id, ...(notified ? { updateId: update.id } : {}) }
}

async function targetCurrent(tx: AsyncTx, ticketId: string, trigger: Work['trigger'], checkpoint?: WorkCheckpoint) {
  const processing = await tx.get<{ paused: boolean }>('processing-state', JSON.stringify(['processing-state', trigger.source.sourceInstanceId]))
  if (processing?.paused) return false
  const head = await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticketId]))
  if (head) {
    const attention = await tx.get<Attention>('attention', head.attentionId)
    if (attention?.ticketId !== ticketId || attention.id !== head.attentionId || attention.status === 'waiting') return false
  }
  const source = trigger.deliveryOrigin ?? trigger
  if (source.threadId && source.nativeVersion) {
    const key = JSON.stringify([tx.instanceId, source.source.kind, source.source.sourceInstanceId, source.threadId, source.eventId])
    const projection = await tx.get<SourceProjection>('source-object', key)
    if (projection?.state !== 'current' || projection.version.order !== source.nativeVersion.order
      || projection.version.value !== source.nativeVersion.value) return false
  }
  const scope = trigger.workspace
  if (scope) {
    const workspace = await tx.get<{ revision: number; projectIds: string[] }>('workspace-registry', scope.workspaceId)
    const project = await tx.get<{ revision: number; environmentIds: string[] }>('workspace-registry', scope.projectId)
    if (!workspace?.projectIds?.includes(scope.projectId) || !project?.environmentIds?.includes(scope.environmentId)
      || workspace.revision !== scope.workspaceRevision || project.revision !== scope.projectRevision) return false
  }
  for (const id of checkpoint?.externalOperationIds ?? []) {
    if ((await tx.get<{ state: string }>('operation-policy', `execution:${id}`))?.state !== 'succeeded') return false
  }
  return true
}

async function ticketFacts(tx: AsyncTx, row: BoardRow, access: GraphAccess) {
  const { id, workBriefId, ticketId, directionVersion, generation } = row
  if (!ticketId) return
  const work = await boardTicket(tx, workBriefId, id, access.canReadTicket)
  if (work?.ticket?.id !== ticketId || !work.trigger || (work.ticket.directionVersion ?? 1) !== directionVersion) return
  if (work.receipt?.status !== 'accepted') return { row, facts: { result: undefined } }
  const current = await tx.get<Assignment>('assignment', ticketId)
  const assignment = current?.ticketId === ticketId && current.id && current.sessionId && current.generation
    && current.generation === generation ? current : undefined
  const result = assignment && await currentResult(tx, row, work.ticket, assignment)
  const worker = assignment && { id: assignment.id, generation, state: assignment.state,
    observationId: observationId({ version: 1, role: 'worker', workBriefId, workItemId: id, ticketId }) }
  const facts = { worker, result }
  if (access.clientId !== undefined || !work.ticket.mandateId) return { row, facts, acceptedTicketId: ticketId }
  const saved = await latestWorkCheckpoint(tx, ticketId)
  const basis = await checkpointBasis(tx, ticketId)
  const checkpoint = basis && saved && !saved.invalidatedBy && !saved.requiresReplan && !changedTarget(saved, basis)
    && (!saved.workBriefId || saved.workBriefId === workBriefId) && (!saved.workItemId || saved.workItemId === id)
    && (!saved.assignmentId || saved.assignmentId === assignment?.id && saved.generation === generation) ? saved : undefined
  const available = !!result && row.status === 'reported' && (!saved || !!checkpoint)
    && await targetCurrent(tx, ticketId, work.trigger, checkpoint)
  return { row, facts, acceptedTicketId: ticketId, checkpoint, basis, targetVersion: basis?.targetVersion, available }
}

type TicketFacts = NonNullable<Awaited<ReturnType<typeof ticketFacts>>>

// Apply the checkpoint recovery read limits once for the page. A partial scan cannot certify a result.
async function unresolvedOperations(tx: AsyncTx, visible: Map<string, TicketFacts>) {
  const required = new Set<string>()
  for (const ticket of visible.values()) {
    for (const entry of ticket.checkpoint?.dependencies ?? []) {
      if (visible.get(entry.ticketId)?.available) required.add(entry.ticketId)
    }
  }
  const unknown = new Set<string>()
  if (!required.size) return unknown
  let after: string | undefined
  for (let count = 0; count < 10; count++) {
    const page = await tx.scan<Effect>('effect', { limit: 100, ...(after ? { after } : {}) })
    for (const { value } of page.items) {
      if (value.state !== 'unknown') continue
      if (required.has(value.scope)) unknown.add(value.scope)
      const id = value.payload?.ticketId
      if (typeof id === 'string' && required.has(id)) unknown.add(id)
    }
    after = page.cursor
    if (!after) break
  }
  if (after) return required
  const resources = await tx.scan<{ id: string }>('browser-resource', { limit: 100 })
  if (resources.cursor) return required
  for (const { value } of resources.items) {
    const lease = await tx.get<{ ticketId: string; operationId?: string }>('browser-lease', value.id)
    if (!lease?.operationId || !required.has(lease.ticketId)) continue
    const operation = await tx.get<BrowserOperation>('browser-operation', lease.operationId)
    if (operation?.ticketId !== lease.ticketId || operation.state === 'pending' || operation.state === 'unknown') unknown.add(lease.ticketId)
  }
  return unknown
}

function prerequisites(current: TicketFacts, visible: Map<string, TicketFacts>, unresolved: Set<string>) {
  const links = []
  const seen = new Set<string>()
  for (const requirement of current.checkpoint?.dependencies ?? []) {
    const { ticketId, directionVersion: requiredVersion, targetVersion, reportId } = requirement
    const upstream = visible.get(ticketId)
    // A checkpoint reference does not authorize reading a different Ticket or reveal a filtered-out branch.
    if (!upstream || upstream === current || seen.has(ticketId)) continue
    seen.add(ticketId)
    const { row, facts } = upstream
    let status = 'pending'
    if (!requiredVersion || !targetVersion || !upstream.targetVersion) status = 'unverified'
    else if (requiredVersion !== row.directionVersion || targetVersion !== upstream.targetVersion
      || reportId && facts.result && facts.result.reportId !== reportId) status = 'changed'
    else if (['failed', 'stopped', 'rejected'].includes(row.status) || row.resultReview?.verification === 'failed') status = 'failed'
    else if (unresolved.has(ticketId) || row.resultReview?.verification === 'expired') status = 'unverified'
    else if (upstream.available) status = 'satisfied'
    links.push({ workItemId: row.id, ticketId, requiredVersion, currentVersion: row.directionVersion, status,
      ...(reportId ? { requiredReportId: reportId } : {}) })
  }
  return links
}

// Only plan edges explicitly admitted by the Router may cross a page boundary.
// A historical checkpoint alone is never enough to recover a hidden identity.
async function planFacts(tx: AsyncTx, ticket: TicketFacts, brief: MainWorkBrief, authorized: Map<string, BoardRow>, access: GraphAccess) {
  const current = ticket.basis
  if (!current?.item || !brief.authorization || !current.split) return
  const item = current.item
  const ticketId = current.ticket.id
  const revision = current.split.revision ?? 1
  const subscriptions = await tx.get<Subscription[]>('work-plan-revision', 'subscriptions:' + ticketId) ?? []
  if (!item.dependencies?.length && !subscriptions.length && revision === 1) return
  if (!await authorizedItem(tx, current, brief.authorization)) return { blocked: 'dependency-unavailable' }
  const state = await dependencyState(tx, ticketId)
  const pinned = await tx.get<DependencyProof[]>('work-dependency-release', ticketId)
  const links = []
  let blocked = state.blocked
  for (const requirement of item.dependencies ?? []) {
    const row = authorized.get(requirement.workItemId)
    const basis = row?.ticketId && await checkpointBasis(tx, row.ticketId)
    if (!basis || !row || basis.item?.id !== row.id || row.id === item.id || !access.canReadTicket(basis.trigger)) {
      blocked = 'dependency-unavailable'
      continue
    }
    const source = await authorizedItem(tx, basis, brief.authorization)
    if (!source || source.id !== row.workBriefId || source.mainId !== row.mainId) {
      blocked = 'dependency-unavailable'
      continue
    }
    const location = basis.assignment?.environment
    if (location && access.environments) {
      const environment = access.environments.find(value => sameEnvironment(location, value))
      try {
        if (!environment?.config.permissions.includes('read')) {
          blocked = 'artifact-unavailable'
          continue
        }
        environment.authorize({ actorId: access.actorId, instanceId: tx.instanceId })
      } catch {
        blocked = 'artifact-unavailable'
        continue
      }
    }
    const earlier = pinned?.find(proof => proof.workItemId === row.id && proof.artifact === requirement.artifact)
    const check = await evaluateRequirement(tx, ticketId, { ...requirement, condition: 'available' }, basis, source)
    const reported = Boolean(row.reportId && row.generation === basis.assignment?.generation)
    const available = typeof check !== 'string' && !!access.inspect?.(check)
    const passed = available && check.verification === 'passed'
    if (!available && basis.assignment?.environment?.kind === 'remote' && typeof check !== 'string') {
      blocked = 'artifact-unavailable'
      continue
    }
    const failed = ['failed', 'stopped', 'rejected'].includes(row.status) || check === 'verification-failed'
    const changed = check === 'dependency-changed' || check === 'artifact-changed' || earlier && (
      earlier.directionVersion !== row.directionVersion || earlier.reportId !== row.reportId || earlier.generation !== row.generation)
    const status = changed ? 'changed' : failed ? 'failed' : !reported ? 'pending'
      : available && (requirement.condition !== 'verified' || passed) ? 'satisfied' : 'unverified'
    if (status !== 'satisfied') blocked ??= typeof check === 'string' ? check : 'artifact-unavailable'
    links.push({ workItemId: row.id, ticketId: row.ticketId, goal: row.goal, currentVersion: row.directionVersion,
      requiredVersion: earlier?.directionVersion ?? row.directionVersion, status, reported, available, passed,
      artifact: redactObservationText(requirement.artifact), condition: requirement.condition,
      ...(earlier ? { requiredReportId: earlier.reportId } : {}), ...(available ? { sha256: check.proof.sha256 } : {}) })
  }
  // The first snapshot collects every transitive measurement for the second read.
  for (const check of state.checks) {
    if (!access.inspect?.(check)) blocked ??= 'artifact-unavailable'
  }
  const references = []
  for (const subscription of subscriptions) {
    if (subscription.kind === 'work' && !links.some(link => link.workItemId === subscription.id)) continue
    if (await subscriptionVersion(tx, item, brief, subscription).catch(() => undefined)) {
      references.push({ mode: subscription.mode, kind: subscription.kind })
    }
  }
  const latest = await tx.get<string>('work-plan-revision', 'current:' + brief.id)
  const decision = latest && await tx.get<PlanRevision>('work-plan-revision', latest)
  const impact = decision && decision.id === latest && decision.mainId === brief.mainId && decision.workBriefId === brief.id
    && decision.revision === revision && decision.impact.find(row => row.ticketId === ticketId && row.workItemId === item.id)
  return { revision, links, references, ...(blocked ? { blocked } : {}),
    ...(impact ? { impact: { scope: impact.scope, action: impact.action } } : {}) }
}

/** Extend a filtered, authorized work-board page inside its read transaction. Never accept rows from the client. */
export async function readWorkGraph(tx: AsyncTx, items: readonly BoardRow[], access: GraphAccess, scope: readonly BoardRow[] = items) {
  if (access.clientId !== undefined) await navigationScope(tx, access.actorId, access.clientId)
  const visible = new Map<string, TicketFacts>()
  const rows = []
  for (const row of items) {
    const { workBriefId, mainId, conversationId, id, ticketId, directionVersion, generation, status, reportId } = row
    const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
    if (brief?.id !== workBriefId || brief.mainId !== mainId || brief.instanceId !== tx.instanceId
      || brief.authorization && (brief.authorization.kind !== 'authorized-main-actor' || brief.authorization.actorId !== access.actorId
        || brief.authorization.sourceInstanceId !== access.sourceInstanceId)) continue
    const main = await memoryMainIn(tx, conversationId)
    if (main.mainId !== mainId) continue
    const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
    if (split ? split.workBriefId !== workBriefId || !split.itemIds.includes(id)
      || brief.sourceEventId && brief.sourceEventId !== split.sourceEventId : id !== workBriefId) continue
    const ticket = await ticketFacts(tx, row, access)
    if (!ticket && (ticketId || !brief.authorization)) continue
    if (ticketId && ticket) visible.set(ticketId, ticket)
    const router = brief.routerSessionId && brief.routerSessionId === main.routerSessionId
    const branch = { workItemId: id, workBriefId, mainId, conversationId, ticketId, directionVersion, generation, status, reportId,
      ...(router ? { routerObservationId: observationId({ version: 1, role: 'router', workBriefId }) } : {}) }
    rows.push({ branch, ticket, split, brief })
  }
  const ids = new Map(rows.map(({ branch }) => [branch.workItemId, branch.workBriefId]))
  const unresolved = await unresolvedOperations(tx, visible)
  const reader = access.sourceAccess
  const accepted = [...visible.values()].flatMap(ticket => ticket.acceptedTicketId ? [ticket.acceptedTicketId] : [])
  const sources = reader && reader.actorId === access.actorId && reader.sourceInstanceId === access.sourceInstanceId
    && reader.clientId === access.clientId ? await readSourceWorkIndex(tx, accepted, reader) : undefined
  const authorized = new Map(scope.map(row => [row.id, row]))
  const branches = []
  for (const { branch, ticket, split, brief } of rows) {
    const source = branch.ticketId ? sources?.get(branch.ticketId) : undefined
    const subscriptions = source?.subscriptions.filter(stream => stream.mode === 'worker').map(stream => redactObservationText(stream.threadId)) ?? []
    const plan = ticket && access.clientId === undefined ? await planFacts(tx, ticket, brief, authorized, access) : undefined
    branches.push({ ...branch,
      ...(!split || split.itemIds.every(id => ids.get(id) === brief.id) ? { briefTitle: redactObservationText(brief.goal ?? '').slice(0, 160) } : {}),
      ...ticket?.facts, ...source, subscriptions, ...(plan ? { plan } : {}),
      dependencies: ticket?.basis?.item?.dependencies?.length ? [] : ticket ? prerequisites(ticket, visible, unresolved) : [] })
  }
  if (access.clientId !== undefined) await navigationScope(tx, access.actorId, access.clientId)
  return { instanceId: tx.instanceId, dependenciesAvailable: access.clientId === undefined, branches }
}
