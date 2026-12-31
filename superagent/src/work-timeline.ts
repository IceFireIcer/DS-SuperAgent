import { createHash } from 'node:crypto'
import type { Attention } from './attention.js'
import { activeConversations } from './conversation-organization.js'
import { redactObservationText } from './context-observations.js'
import type { DeliveryView } from './deliveries.js'
import type { EnvironmentHandoffView } from './environment-handoff.js'
import type { Assignment, ReadyReport, SessionRollover } from './execution.js'
import { loadExecutionSelection } from './execution-target.js'
import { readGitHubDeliveryReceipt } from './github-delivery.js'
import type { JobRecord } from './jobs.js'
import { mainPrefix, messageKey, type MainBinding, type MainMessage, type MainSessionRollover } from './main-conversation.js'
import { navigationScope } from './main-navigation.js'
import { CoreError, identifier, triggerDeliveryTarget, type RecordKind } from './model.js'
import { readResultMeasurements } from './result-review.js'
import type { ExecutionSlot } from './slots.js'
import type { AsyncTx } from './storage.js'
import type { readWorkBoard } from './work-board.js'
import { boardFacts, boardTicket } from './work-board-facts.js'
import { readWorkCheckpoints } from './work-checkpoints.js'
import type { PlanRevision } from './work-dependencies.js'
import { mainResultReply, type MainWorkBrief, type MainWorkFollowUp, type MainWorkItem, type MainWorkSplit,
  type MainWorkUpdate, type WorkRouterHandoff, type WorkRouterSessionState } from './work-delegation.js'
import { observationId } from './work-observations.js'
import type { WorkerMcpCall } from './worker-mcp-calls.js'

export interface Address {
  conversationId: string
  mainId: string
  workBriefId: string
  workItemId: string
  ticketId?: string
}

export interface WorkTimelineRequest {
  instanceId: string
  items: Address[]
  limit?: number
  after?: string
  focusEvent?: string
}

export type WorkTimelineOptions = Parameters<typeof readWorkBoard>[1] & {
  canReadDelivery?: (row: DeliveryView, tx: AsyncTx) => boolean | Promise<boolean>
}
type Role = 'main' | 'router' | 'worker'
type Facts = Awaited<ReturnType<typeof boardFacts>>
type Interval = 'main-turn' | 'routing' | 'update' | 'assignment' | 'execution' | 'queue' | 'input' | 'device' | 'dependency' | 'external'
type Point = 'delegation' | 'accepted' | 'rejected' | 'direction' | 'compression' | 'handoff' | 'migration' | 'validation'
  | 'report' | 'failure' | 'plan-revision' | 'delivery-queued' | 'delivered' | 'delivery-unknown' | 'delivery-failed'
export interface Evidence {
  generation?: number | string | undefined
  assignmentId?: string
  directionVersion?: number | undefined
  historical?: boolean
  checkpoint?: { id: string; at: number; revision: number; invalidatedBy?: string }
  decision?: { revision?: number; previousRevision?: number; action?: string; reason?: string }
  outcome?: 'passed' | 'failed' | 'unknown' | 'cancelled'
}
type Event = Evidence & { id: string; workItemId: string; role: Role; evidenceId: string; observationId?: string } & (
  | { type: 'point'; kind: Point; at: number | null }
  | { type: 'interval'; kind: Interval; start: number | null; end: number | null; ongoing: boolean })

const invalid = () => new CoreError('INVALID_INPUT', 'Check the timeline selection and page.')
const missing = () => new CoreError('NOT_FOUND', 'Refresh the work list to see the available timeline.')
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const digest = (value: unknown) => hash(JSON.stringify(value))
const prefix = (kind: string, owner: string) => `${JSON.stringify([kind, owner])}:`
const time = (value?: number) => value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15 ? value : null
const addressKey = (item: Address) => JSON.stringify([item.conversationId, item.mainId, item.workBriefId, item.workItemId, item.ticketId])

export function workTimelineAddresses(request: WorkTimelineRequest) {
  if (!request || !Array.isArray(request.items) || !request.items.length || request.items.length > 50
    || request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 100)
    || request.after !== undefined && (typeof request.after !== 'string' || !request.after || request.after.length > 1024 || request.focusEvent !== undefined)
    || request.focusEvent !== undefined && (typeof request.focusEvent !== 'string' || !/^[0-9a-f]{64}$/u.test(request.focusEvent))) throw invalid()
  identifier(request.instanceId, 'instanceId')
  const items = new Map<string, Address>()
  const required = ['conversationId', 'mainId', 'workBriefId', 'workItemId'] as const
  for (const item of request.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some(key => ![...required, 'ticketId'].includes(key))) throw invalid()
    for (const key of required) identifier(item[key], key)
    if (item.ticketId !== undefined) identifier(item.ticketId, 'ticketId')
    const prior = items.get(item.workItemId)
    if (prior && addressKey(prior) !== addressKey(item)) throw invalid()
    items.set(item.workItemId, item)
  }
  return [...items.values()]
}

export async function resolveTimelineAddress(tx: AsyncTx, item: Address, options: WorkTimelineOptions) {
  const { workBriefId, workItemId, mainId } = item
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (!brief || brief.id !== workBriefId || brief.mainId !== mainId || brief.instanceId !== tx.instanceId
    || brief.workspace && brief.workspace.instanceId !== tx.instanceId || brief.authorization && (
      brief.authorization.kind !== 'authorized-main-actor' || brief.authorization.actorId !== options.actorId
      || brief.authorization.sourceInstanceId !== options.sourceInstanceId)) throw missing()
  const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
  if (split) {
    const child = await tx.get<MainWorkItem>('work-item', workItemId)
    if (split.workBriefId !== workBriefId || !split.itemIds.includes(workItemId) || !child || child.id !== workItemId
      || child.workBriefId !== workBriefId || child.sourceEventId !== split.sourceEventId
      || brief.sourceEventId && brief.sourceEventId !== split.sourceEventId) throw missing()
  } else if (workBriefId !== workItemId) throw missing()
  const work = await boardTicket(tx, workBriefId, workItemId, options.canReadTicket)
  if (!work || !brief.authorization && !work.trigger || work.ticket?.id !== item.ticketId
    || work.trigger?.workspace && work.trigger.workspace.instanceId !== tx.instanceId) throw missing()
  const origin = brief.mainSessionId && await tx.get<{ mainId: string; conversationId: string; sessionId: string }>('main-session-link', brief.mainSessionId)
  if (origin && (origin.mainId !== item.mainId || origin.conversationId !== item.conversationId || origin.sessionId !== brief.mainSessionId)) throw missing()
  if (work.trigger && (brief.sourceEventId && work.trigger.eventId && work.trigger.eventId !== brief.sourceEventId
    || brief.authorization && (work.trigger.source.actorId !== brief.authorization.actorId
      || work.trigger.source.sourceInstanceId !== brief.authorization.sourceInstanceId))) throw missing()
  return { brief, work, receipt: work.receipt }
}

export async function resolveTimelineWork(tx: AsyncTx, item: Address, options: WorkTimelineOptions) {
  const { brief, work } = await resolveTimelineAddress(tx, item, options)
  const { workItemId } = item
  const deliveries: DeliveryView[] = []
  if (work.ticket && work.trigger) {
    const { source, threadId } = triggerDeliveryTarget(work.trigger)
    // A redirect can replace the original audience without changing the effect or its receipt.
    const latest = new Map<string, DeliveryView>()
    for (const row of await options.deliveries.list(tx, work.ticket.id)) {
      if (row.ticketId !== work.ticket.id || row.instanceId !== tx.instanceId) continue
      latest.set(JSON.stringify([row.effectId ?? row.id, row.effectGeneration]), row)
    }
    for (const row of latest.values()) {
      if (!row.destination || !['result', 'answer'].includes(row.purpose)) continue
      const visible = options.canReadDelivery ? await options.canReadDelivery(row, tx)
        : row.destination.sourceInstanceId === source.sourceInstanceId && row.destination.actorId === source.actorId
          && row.destination.threadId === threadId
      if (visible) deliveries.push(row)
    }
  }
  const facts = await boardFacts(tx, brief, workItemId, work, { actorId: options.actorId, sourceInstanceId: options.sourceInstanceId,
    writable: false, canAnswer: false, deliveries: { list: async () => deliveries } })
  return { brief, facts, receipt: work.receipt, deliveries, work }
}

// Shared physical sessions can contain other work. Only emit turns with a matching owner and sequence range.
interface ContextTurn {
  id: string; role: Role; scope: { role: Role; sessionId: string; generation?: string | number; ticketId?: string }
  compacted: boolean; observedAt: number; startSeq: number; endSeq: number; messageId?: string; workBriefId?: string; phase?: string
}
interface RouterTurn {
  id: string; workBriefId: string; routerSessionId: string; sessionId: string; generation: number; phase: 'route' | 'update'
  status: 'pending' | 'completed' | 'failed'; createdAt: number; updatedAt: number; acknowledgedAt?: number; startSeq?: number; endSeq?: number
}
interface MainCommand {
  messageId: string; userSequence: number; status: MainMessage['status']; updatedAt?: number
  run?: { sessionId: string; generation: number; messageId: string; startedAt: number }
}

class Timeline {
  readonly events = new Map<string, Event>()
  readonly reports = new Map<string, Evidence['checkpoint']>()
  partial = false
  private readonly contexts = new Map<string, ContextTurn[]>()

  // A malformed or very large history must not turn a board page into an unbounded session scan.
  async history<T>(tx: AsyncTx, kind: RecordKind, start: string, limit = 1000) {
    const entries: { id: string; value: T }[] = []
    let after = start
    while (after.startsWith(start)) {
      const page = await tx.scan<T>(kind, { after, limit: entries.length ? 100 : 8 })
      for (const entry of page.items) {
        if (!entry.id.startsWith(start)) return entries
        if (entries.length === limit) {
          this.partial = true
          return entries
        }
        entries.push(entry)
      }
      if (!page.cursor || page.cursor <= after) break
      after = page.cursor
    }
    return entries
  }

  async compressions(tx: AsyncTx, role: Role, sessionId: string, generation: string | number, ticketId?: string) {
    const start = `${digest([role, sessionId])}:`
    if (!this.contexts.has(start)) {
      const turns = await this.history<ContextTurn>(tx, 'context-observation', start, 100)
      this.contexts.set(start, turns.filter(({ id, value }) => value.compacted === true && value.id === id
        && value.scope?.sessionId === sessionId && value.role === role && value.scope.role === role
        && Number.isSafeInteger(value.startSeq) && value.startSeq >= 0 && Number.isSafeInteger(value.endSeq) && value.endSeq >= value.startSeq
        && id === start + String(Number.MAX_SAFE_INTEGER - value.startSeq).padStart(16, '0')).map(entry => entry.value))
    }
    return this.contexts.get(start)!.filter(turn => turn.scope.ticketId === ticketId && turn.scope.generation === generation)
  }

  lane(item: Address, role: Role) {
    const { workItemId, workBriefId, ticketId } = item
    const observation = role === 'router' ? observationId({ version: 1, role, workBriefId })
      : role === 'worker' && ticketId ? observationId({ version: 1, role, workBriefId, workItemId, ticketId }) : undefined
    const base = (kind: Point | Interval, evidenceId: string) => ({ role, workItemId, evidenceId,
      id: digest([workBriefId, workItemId, role, kind, evidenceId]), ...(observation ? { observationId: observation } : {}) })
    return {
      point: (kind: Point, evidenceId: string, at: number | undefined, evidence: Evidence = {}) => {
        const ref = base(kind, evidenceId)
        this.events.set(ref.id, { ...ref, type: 'point', kind, at: time(at), ...evidence })
      },
      interval: (kind: Interval, evidenceId: string, from: number | undefined, to: number | undefined, open: boolean, evidence: Evidence = {}) => {
        const ref = base(kind, evidenceId)
        const start = time(from)
        const end = time(to)
        this.events.set(ref.id, { ...ref, type: 'interval', kind, start, end: start !== null && end !== null && end < start ? null : end,
          ongoing: open && to === undefined && !evidence.historical, ...evidence })
      },
    }
  }
}

async function mainEvents(tx: AsyncTx, timeline: Timeline, item: Address, binding: MainBinding, brief: MainWorkBrief) {
  const lane = timeline.lane(item, 'main')
  const owner = mainPrefix(item.conversationId)
  const link = brief.mainMessageId && await tx.get<{ commandKey: string }>('main-message-command', owner + brief.mainMessageId)
  const command = link && await tx.get<MainCommand>('main-command', owner + link.commandKey)
  if (command && command.messageId === brief.mainMessageId && Number.isSafeInteger(command.userSequence)) {
    const message = await tx.get<MainMessage>('main-message', owner + messageKey(command.userSequence))
    const { run, status } = command
    if (message?.id === command.messageId && message.role === 'user' && message.sequence === command.userSequence
      && (!run || run.sessionId === brief.mainSessionId)) {
      const finished = ['completed', 'failed', 'interrupted', 'stopped'].includes(status)
      const historical = !!run && (run.sessionId !== binding.mainSessionId || run.generation !== binding.generation)
      lane.interval('main-turn', command.messageId, run?.startedAt, finished ? command.updatedAt : undefined,
        !!run && status === 'running', { generation: run?.generation, historical })
      if (run) {
        for (const turn of await timeline.compressions(tx, 'main', run.sessionId, run.generation)) {
          if (turn.workBriefId ? turn.workBriefId === brief.id && turn.phase === 'delivery' : turn.messageId === run.messageId) {
            lane.point('compression', turn.id, turn.observedAt, { generation: run.generation, historical })
          }
        }
      }
    }
  }
  lane.point('delegation', brief.id, brief.createdAt)
  let session = binding.mainSessionId
  for (let generation = binding.generation; session && session !== brief.mainSessionId && generation >= 0; generation--) {
    if (binding.generation - generation >= 32) { timeline.partial = true; break }
    const id = `main-session-rollover:${session}`
    const handoff = await tx.get<MainSessionRollover>('main-session-rollover', owner + id)
    if (!handoff || handoff.id !== id || handoff.sessionId !== session || handoff.mainId !== item.mainId || handoff.generation !== generation) break
    if (handoff.workIndex.some(ref => ref.workBriefId === item.workBriefId && ref.workItemId === item.workItemId
      && (!ref.ticketId || ref.ticketId === item.ticketId))) lane.point('handoff', id, handoff.createdAt, { generation })
    session = handoff.previousSessionId
  }
}

async function routerEvents(tx: AsyncTx, timeline: Timeline, item: Address, brief: MainWorkBrief) {
  if (!brief.routerSessionId) return
  const lane = timeline.lane(item, 'router')
  const state = await tx.get<WorkRouterSessionState>('work-router-state', brief.routerSessionId)
  const turns = await timeline.history<RouterTurn>(tx, 'work-router-turn', prefix('work-router-turn', brief.id))
  for (const { id, value: turn } of turns) {
    if (turn.id !== id || turn.workBriefId !== brief.id || turn.routerSessionId !== brief.routerSessionId
      || !turn.sessionId || !Number.isSafeInteger(turn.generation) || !['route', 'update'].includes(turn.phase)) continue
    const { generation, sessionId } = turn
    const current = state?.routerSessionId === brief.routerSessionId && state.sessionId === sessionId && state.generation === generation
    const historical = !!state && !current
    // Acknowledgement overwrites updatedAt. It cannot establish when the turn ended.
    const end = turn.status !== 'pending' && turn.acknowledgedAt === undefined ? turn.updatedAt : undefined
    lane.interval(turn.phase === 'route' ? 'routing' : 'update', id, turn.createdAt, end,
      current && !state.pendingHandoffId && turn.status === 'pending', { generation, historical })
    if (turn.startSeq !== undefined && turn.endSeq !== undefined) {
      for (const context of await timeline.compressions(tx, 'router', sessionId, generation)) {
        if (context.startSeq === turn.startSeq && context.endSeq === turn.endSeq && (!context.workBriefId || context.workBriefId === brief.id)) {
          lane.point('compression', context.id, context.observedAt, { generation, historical })
        }
      }
    }
    const key = prefix('work-router-handoff', brief.routerSessionId) + String(generation + 1).padStart(10, '0')
    const handoff = await tx.get<WorkRouterHandoff>('work-router-handoff', key)
    if (handoff?.id === key && handoff.routerSessionId === brief.routerSessionId && handoff.sourceTurnId === id
      && handoff.fromSessionId === sessionId && handoff.fromGeneration === generation && handoff.generation === generation + 1
      && handoff.phase === 'active') lane.point('handoff', key, handoff.updatedAt, { generation: handoff.generation })
  }
}

type TicketAddress = Address & { ticketId: string }
type Assignments = Map<string, Assignment>
const reference = (assignment: Assignment, facts: Facts, directionVersion?: number): Evidence => ({
  assignmentId: assignment.id, generation: assignment.generation, directionVersion,
  historical: assignment.generation !== facts.generation || directionVersion !== undefined && directionVersion !== facts.directionVersion,
})

async function executionEvents(tx: AsyncTx, timeline: Timeline, item: TicketAddress, facts: Facts) {
  const { ticketId } = item
  const lane = timeline.lane(item, 'worker')
  const assignments: Assignments = new Map()
  const start = prefix('assignment-history', ticketId)
  const valid = (value: Assignment) => value.ticketId === ticketId && value.id && value.generation && value.sessionId
  for (const { id, value } of await timeline.history<Assignment>(tx, 'assignment-history', start)) {
    if (valid(value) && id === start + value.id) assignments.set(value.id, value)
  }
  const current = await tx.get<Assignment>('assignment', ticketId)
  if (current && valid(current)) assignments.set(current.id, current)
  for (const assignment of assignments.values()) {
    const { id, sessionId, generation, sessionStartSeq, sessionEndSeq } = assignment
    const evidence = reference(assignment, facts)
    const live = current?.id === id && generation === facts.generation
    evidence.historical = !live
    lane.interval('assignment', id, assignment.createdAt, assignment.endedAt,
      live && ['running', 'pending'].includes(assignment.state) && ['running', 'assigned', 'waiting', 'blocked', 'paused'].includes(facts.status), evidence)
    if (live && (facts.status === 'running' || facts.reason?.startsWith('slot-'))) {
      const slot = await tx.get<ExecutionSlot>('execution-slot', `${JSON.stringify(['execution-slot'])}:${ticketId}`)
      const owns = slot?.ticketId === ticketId && slot.assignmentId === id
      if (facts.reason === 'worker-running') {
        lane.interval('execution', id, owns && slot.state === 'holding' && slot.phase === 'turn' ? slot.since : undefined, undefined, true, evidence)
      } else if (facts.reason?.startsWith('slot-')) {
        lane.interval('queue', id, owns && slot.state === 'waiting' ? slot.since : undefined, undefined, true, evidence)
      }
    }
    for (const turn of await timeline.compressions(tx, 'worker', sessionId, generation, ticketId)) {
      if (turn.workBriefId && turn.workBriefId !== item.workBriefId || sessionStartSeq !== undefined && turn.startSeq < sessionStartSeq
        || sessionEndSeq !== undefined && turn.endSeq > sessionEndSeq) continue
      lane.point('compression', turn.id, turn.observedAt, evidence)
    }
    const key = prefix('session-rollover', ticketId) + sessionId
    const rollover = await tx.get<SessionRollover>('session-rollover', key)
    if (rollover?.id === key && rollover.instanceId === tx.instanceId && rollover.ticketId === ticketId
      && rollover.assignmentId === id && rollover.sessionId === sessionId && rollover.previousAssignmentId !== id
      && assignments.get(rollover.previousAssignmentId)?.sessionId === rollover.previousSessionId) {
      lane.point('handoff', key, rollover.createdAt, reference(assignment, facts, rollover.directionVersion))
    }
  }
  for (const { value: move } of await timeline.history<EnvironmentHandoffView>(tx, 'handoff-history', prefix('handoff-history', ticketId))) {
    const target = move.targetAssignmentId && assignments.get(move.targetAssignmentId)
    if (move.state === 'completed' && move.ticketId === ticketId && move.instanceId === tx.instanceId && target
      && target.generation === move.targetGeneration && assignments.get(move.sourceAssignmentId)?.generation === move.sourceGeneration) {
      lane.point('migration', move.id, move.completedAt, reference(target, facts))
    }
  }
  return assignments
}

async function waits(tx: AsyncTx, timeline: Timeline, item: TicketAddress, facts: Facts, assignments: Assignments) {
  const { ticketId } = item
  const lane = timeline.lane(item, 'worker')
  const questions = await timeline.history<Attention>(tx, 'attention', prefix('attention', hash(ticketId)))
  for (const { id, value } of questions) {
    const assignment = assignments.get(value.assignmentId)
    if (!assignment || id !== value.id || value.instanceId !== tx.instanceId || value.ticketId !== ticketId || assignment.sessionId !== value.sessionId) continue
    const end = value.status === 'answered' ? value.answeredAt : value.status === 'superseded' ? value.supersededAt : undefined
    lane.interval('input', id, value.createdAt, end, facts.question?.attention.id === id, reference(assignment, facts, value.directionVersion ?? 1))
  }
  if (facts.reason === 'environment-waiting') {
    const selection = await loadExecutionSelection(tx, ticketId)
    const since = selection?.ticketId === ticketId && selection.status === 'waiting' ? selection.decidedAt : undefined
    lane.interval('device', ticketId, since, undefined, true, { generation: facts.generation })
  }
  const jobs = new Map<string, JobRecord>()
  const start = prefix('job', ticketId)
  let activeJob = false
  for (const { id, value: job } of await timeline.history<JobRecord>(tx, 'job', start)) {
    const assignment = assignments.get(job.assignmentId)
    if (!assignment || id !== start + job.id || job.ticketId !== ticketId || assignment.generation !== job.generation
      || assignment.environment && assignment.environment.id !== job.environmentId) continue
    jobs.set(job.id, job)
    const running = ['starting', 'running', 'cancelling'].includes(job.state) && job.finishedAt === undefined
      && facts.generation === job.generation && !['stopped', 'ended', 'reported', 'failed'].includes(facts.status)
    activeJob ||= running
    lane.interval('external', job.id, job.startedAt, job.finishedAt, running, reference(assignment, facts))
  }
  let pendingCall = false
  for (const { id, value: call } of await timeline.history<WorkerMcpCall>(tx, 'worker-mcp-call', prefix('worker-mcp-call', ticketId))) {
    const assignment = assignments.get(call.assignmentId)
    if (!assignment || id !== call.id || call.ticketId !== ticketId || call.workItemId !== item.workItemId
      || assignment.generation !== call.generation || assignment.environment && assignment.environment.id !== call.environmentId) continue
    const waiting = call.state === 'unknown' && facts.reason === 'external-operation' && call.generation === facts.generation
    pendingCall ||= waiting
    lane.interval('external', id, call.startedAt, call.settledAt, waiting, reference(assignment, facts))
  }
  if (facts.reason === 'worker-background' && !activeJob || facts.reason === 'external-operation' && !pendingCall) {
    lane.interval('external', ticketId, undefined, undefined, true, { generation: facts.generation })
  }
  return jobs
}

export function timelineDirection(id: string, note: MainWorkFollowUp, item: Address, brief: MainWorkBrief, options: WorkTimelineOptions) {
  return Boolean(note.id && id === prefix('work-follow-up', item.workItemId) + hash(note.id) && note.instanceId === brief.instanceId
    && note.workBriefId === brief.id && note.workItemId === item.workItemId && note.ticketId === item.ticketId && note.mainId === brief.mainId
    && (!brief.sourceEventId || note.originalSourceEventId === brief.sourceEventId)
    && (!note.authorization || note.authorization.kind === 'authorized-main-actor' && note.authorization.actorId === options.actorId
      && note.authorization.sourceInstanceId === options.sourceInstanceId))
}

async function directionAndValidation(tx: AsyncTx, timeline: Timeline, item: TicketAddress, facts: Facts, brief: MainWorkBrief,
  options: WorkTimelineOptions, assignments: Assignments, jobs: Map<string, JobRecord>) {
  const { workItemId, ticketId } = item
  const main = timeline.lane(item, 'main')
  const worker = timeline.lane(item, 'worker')
  const directions = new Set<number>()
  const start = prefix('work-follow-up', workItemId)
  for (const { id, value: note } of await timeline.history<MainWorkFollowUp>(tx, 'work-follow-up', start)) {
    if (!timelineDirection(id, note, item, brief, options)) continue
    directions.add(note.directionVersion)
    main.point('direction', note.id, note.createdAt, { directionVersion: note.directionVersion, historical: note.directionVersion !== facts.directionVersion })
  }
  if (options.clientId !== undefined) return
  const checkpoints = []
  let cursor
  do {
    const page = await readWorkCheckpoints(tx, ticketId, { limit: 100, ...(cursor ? { cursor } : {}) })
    checkpoints.push(...page.items)
    cursor = page.cursor
  } while (cursor && checkpoints.length < 1000)
  if (cursor) timeline.partial = true
  const measurements = await readResultMeasurements(tx, { instanceId: tx.instanceId, ...item }, checkpoints, {
    remote: false, canReadTicket: options.canReadTicket,
  })
  for (const checkpoint of checkpoints) {
    if (checkpoint.workItemId && checkpoint.workItemId !== workItemId || checkpoint.workBriefId && checkpoint.workBriefId !== brief.id) continue
    const { id, directionVersion, recovery, validationJobId, assignmentId } = checkpoint
    const assignment = assignmentId ? assignments.get(assignmentId) : undefined
    if (assignmentId && (!assignment || assignment.generation !== checkpoint.generation)) continue
    const evidence: Evidence = assignment ? reference(assignment, facts, directionVersion) : { directionVersion }
    evidence.historical ||= checkpoint.invalidated || directionVersion !== facts.directionVersion
    if (Number.isSafeInteger(checkpoint.revision) && time(checkpoint.createdAt) !== null) {
      evidence.checkpoint = { id, at: checkpoint.createdAt, revision: checkpoint.revision,
        ...(checkpoint.invalidatedBy ? { invalidatedBy: checkpoint.invalidatedBy } : {}) }
      if (checkpoint.stage === 'failure') {
        worker.point('failure', id, checkpoint.createdAt, { ...evidence,
          decision: checkpoint.reason ? { reason: redactObservationText(checkpoint.reason).slice(0, 512) } : {} })
      } else if (checkpoint.stage === 'completed' && assignment) {
        for (const reportId of checkpoint.evidence ?? []) {
          timeline.reports.set(digest([ticketId, assignment.id, assignment.generation, directionVersion, reportId]), evidence.checkpoint)
        }
      }
    }
    if (checkpoint.stage === 'direction' && !directions.has(directionVersion)) {
      main.point('direction', id, checkpoint.createdAt, evidence)
      directions.add(directionVersion)
    }
    if (recovery?.action === 'wait' && recovery.ticketId === ticketId && recovery.checkpointId === id
      && ['dependency-pending', 'dependency-unverified'].includes(recovery.reason)) {
      // The checkpoint predates recovery. Its creation time is not a wait boundary.
      worker.interval('dependency', id, undefined, undefined, checkpoint === checkpoints[0] && ['assigned', 'blocked', 'pending'].includes(facts.status), evidence)
    }
    if (!validationJobId) {
      const outcome = measurements.get(id)
      if (outcome && assignment) worker.point('validation', id + ':measurement', checkpoint.createdAt, { ...evidence, outcome })
      continue
    }
    const job = jobs.get(validationJobId)
    if (job && (job.assignmentId !== assignmentId || job.generation !== checkpoint.generation)) continue
    const outcome = job?.state === 'exited' && time(job.finishedAt) !== null && typeof job.exitCode === 'number'
      ? job.exitCode === 0 ? 'passed' : 'failed' : job?.state === 'cancelled' ? 'cancelled' : 'unknown'
    worker.point('validation', validationJobId, job?.finishedAt, { ...evidence, outcome })
  }
  const split = await tx.get<MainWorkSplit>('work-split', brief.id)
  let expected = split?.revision ?? 1
  let id = expected > 1 ? await tx.get<string>('work-plan-revision', 'current:' + brief.id) : undefined
  for (let count = 0; id && expected > 1 && count < 1000; count++) {
    const row: PlanRevision | undefined = await tx.get<PlanRevision>('work-plan-revision', id)
    if (!row || row.id !== id || row.workBriefId !== brief.id || row.mainId !== brief.mainId
      || row.revision !== expected || row.previousRevision !== expected - 1) break
    const change = row.impact.find(value => value.ticketId === ticketId && value.workItemId === workItemId)
    if (change) {
      const point = checkpoints.findLast(value => value.stage === 'plan' && value.planRevision === row.revision
        && value.directionVersion === change.directionVersion && value.workItemId === workItemId && value.workBriefId === brief.id
        && (!change.generation || value.generation === change.generation))
      const reason = change.reason || row.reason
      timeline.lane(item, 'router').point('plan-revision', row.id, row.createdAt, {
        historical: row.revision !== split?.revision || change.directionVersion !== facts.directionVersion,
        generation: change.generation, directionVersion: change.directionVersion,
        decision: { revision: row.revision, previousRevision: row.previousRevision, action: change.action,
          ...(reason ? { reason: redactObservationText(reason).slice(0, 512) } : {}) },
        ...(point ? { checkpoint: { id: point.id, revision: point.revision, at: point.createdAt,
          ...(point.invalidatedBy ? { invalidatedBy: point.invalidatedBy } : {}) } } : {}),
      })
    }
    id = row.previousId
    expected = row.previousRevision
  }
  if (expected > 1) timeline.partial = true
}

async function receiptTime(tx: AsyncTx, delivery: DeliveryView) {
  const key = JSON.stringify([delivery.effectId, delivery.effectGeneration])
  const { sourceInstanceId, threadId } = delivery.destination
  if (sourceInstanceId.startsWith('github:')) {
    const receipt = await readGitHubDeliveryReceipt(tx, key, delivery)
    if (receipt?.sourceInstanceId === sourceInstanceId && receipt.threadId === threadId && /^[1-9]\d*$/u.test(receipt.messageId)) return receipt.recordedAt
  } else if (sourceInstanceId.startsWith('feishu:')) {
    const receipt = await tx.get<{ sourceInstanceId: string; deliveryId: string; idempotencyKey: string; messageId: string; recordedAt: number }>(
      'channel-cursor', JSON.stringify(['feishu-delivery-receipt', sourceInstanceId, delivery.id, key]))
    if (receipt?.sourceInstanceId === sourceInstanceId && receipt.deliveryId === delivery.id && receipt.idempotencyKey === key && receipt.messageId) {
      return receipt.recordedAt
    }
  }
}

async function resultEvents(tx: AsyncTx, timeline: Timeline, item: TicketAddress, facts: Facts, assignments: Assignments, deliveries: DeliveryView[]) {
  const { ticketId } = item
  const main = timeline.lane(item, 'main')
  const worker = timeline.lane(item, 'worker')
  const start = prefix('report-history', ticketId)
  const reports = new Map<string, ReadyReport>()
  for (const { id, value } of await timeline.history<ReadyReport>(tx, 'report-history', start)) {
    if (id === start + value.id) reports.set(value.id, value)
  }
  const current = await tx.get<ReadyReport>('report', ticketId)
  if (current) reports.set(current.id, current)
  const evidence = new Map<string, Evidence>()
  for (const report of reports.values()) {
    const assignment = assignments.get(report.assignmentId)
    if (!assignment || report.kind !== 'ready' || report.ticketId !== ticketId || report.sessionId !== assignment.sessionId) continue
    const ref = reference(assignment, facts, report.directionVersion)
    ref.historical ||= report.id !== facts.reportId
    evidence.set(report.id, ref)
    const checkpoint = timeline.reports.get(digest([ticketId, assignment.id, assignment.generation, report.directionVersion, report.id]))
    worker.point('report', report.id, report.createdAt, checkpoint ? { ...ref, checkpoint } : ref)
  }
  if (facts.reportId && evidence.has(facts.reportId) && await mainResultReply(tx, ticketId, facts.reportId, true)) {
    const update = await tx.get<MainWorkUpdate>('work-update-head', item.workItemId)
    if (update) {
      const reply = await tx.get<{ updatedAt?: number }>('main-update-command', mainPrefix(item.conversationId) + update.id)
      main.point('delivered', update.id, reply?.updatedAt, evidence.get(facts.reportId))
    }
  }
  for (const row of deliveries) {
    const ref = row.reportId && evidence.get(row.reportId)
    if (!ref || row.directionVersion !== ref.directionVersion || !row.effectId || !row.effectGeneration) continue
    main.point('delivery-queued', row.id, row.createdAt, ref)
    if (row.state === 'sent') main.point('delivered', row.id, await receiptTime(tx, row), ref)
    if (row.state === 'unknown') main.point('delivery-unknown', row.id, undefined, ref)
    if (row.state === 'dropped') main.point('delivery-failed', row.id, undefined, ref)
  }
}

const moment = (event: Event) => (event.type === 'point' ? event.at : event.start ?? event.end) ?? Number.MAX_SAFE_INTEGER
const compare = (a: Event, b: Event) => moment(a) - moment(b) || a.id.localeCompare(b.id)

function pageOf(timeline: Timeline, request: WorkTimelineRequest, scope: string) {
  const { limit = 50, after, focusEvent } = request
  const events = [...timeline.events.values()].sort(compare)
  const token = (event: Event, move: string) => Buffer.from(JSON.stringify({ scope, id: event.id, move })).toString('base64url')
  let start = 0
  let end = limit
  if (after) {
    let cursor: { scope: string; id: string; move: string }
    try { cursor = JSON.parse(Buffer.from(after, 'base64url').toString('utf8')) } catch { throw invalid() }
    if (cursor?.scope !== scope || !['previous', 'next', 'keep'].includes(cursor.move)) throw invalid()
    const index = events.findIndex(event => event.id === cursor.id)
    if (index < 0) throw invalid()
    if (cursor.move === 'previous') {
      end = index
      start = Math.max(0, end - limit)
    } else {
      start = cursor.move === 'next' ? index + 1 : index
      end = start + limit
    }
  } else if (focusEvent) {
    const index = events.findIndex(event => event.id === focusEvent)
    start = Math.floor(Math.max(0, index) / limit) * limit
    end = start + limit
  }
  const items = events.slice(start, end)
  const first = items[0]
  const last = items.at(-1)
  return { items, total: events.length, start, partial: timeline.partial, ...(first ? { anchor: token(first, 'keep') } : {}),
    ...(first && start ? { previous: token(first, 'previous') } : {}), ...(last && end < events.length ? { cursor: token(last, 'next') } : {}) }
}

export async function readWorkTimeline(request: WorkTimelineRequest, options: WorkTimelineOptions) {
  const items = workTimelineAddresses(request)
  const { actorId, clientId, sourceInstanceId } = options
  return options.storage.transaction(request.instanceId, async tx => {
    const scope = await navigationScope(tx, actorId, clientId)
    const bindings = new Map<string, MainBinding>()
    const indexes = []
    for (const conversationId of new Set(items.map(item => item.conversationId))) {
      const { binding, index } = await options.conversationIn(tx, conversationId)
      if (binding.instanceId !== tx.instanceId || binding.conversationId !== conversationId || index.conversationId !== conversationId
        || binding.mainId !== index.mainId) throw missing()
      indexes.push(index)
      bindings.set(conversationId, binding)
    }
    if ((await activeConversations(tx, scope, indexes)).length !== indexes.length) throw missing()
    const timeline = new Timeline()
    const work = []
    for (const item of items) {
      const binding = bindings.get(item.conversationId)
      if (!binding || binding.mainId !== item.mainId) throw missing()
      const { brief, facts, receipt, deliveries } = await resolveTimelineWork(tx, item, options)
      const { id, state, status, reason, directionVersion, generation, reportId } = facts
      work.push({ id, state, status, reason, directionVersion, generation, reportId })
      await mainEvents(tx, timeline, item, binding, brief)
      await routerEvents(tx, timeline, item, brief)
      if (receipt?.status === 'accepted' || receipt?.status === 'rejected') {
        timeline.lane(item, 'router').point(receipt.status, item.workItemId, receipt.createdAt)
      }
      if (!item.ticketId) continue
      const ticket = { ...item, ticketId: item.ticketId }
      const assignments = await executionEvents(tx, timeline, ticket, facts)
      const jobs = await waits(tx, timeline, ticket, facts, assignments)
      await directionAndValidation(tx, timeline, ticket, facts, brief, options, assignments, jobs)
      await resultEvents(tx, timeline, ticket, facts, assignments, deliveries)
    }
    const position = (await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0
    if (scope !== await navigationScope(tx, actorId, clientId)) throw missing()
    const page = pageOf(timeline, request, digest([scope, sourceInstanceId, items.map(addressKey).sort()]))
    return { ...page, work, position, observedAt: Date.now() }
  })
}
