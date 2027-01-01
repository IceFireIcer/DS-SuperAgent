import type { Attention } from './attention.js'
import { protectedObservationTool, redactObservationText, type ContextObservationAccess,
  type ContextObservationRequest, type ContextTurnPage } from './context-observations.js'
import type { Assignment, ReadyReport, StatusReport } from './execution.js'
import type { MainBinding } from './main-conversation.js'
import { CoreError, identifier, type Work } from './model.js'
import { memoryMainIn } from './project-index.js'
import type { AsyncTx, Storage } from './storage.js'
import { readWorkCheckpoints } from './work-checkpoints.js'
import type { MainWorkBrief, MainWorkItem, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'
import { observationId, type WorkObservationHistory, type WorkObservations } from './work-observations.js'
import { workerHandoffView } from './worker-handoff-view.js'
import { workerStopIn } from './worker-handoff.js'
import { mcpBlockIn } from './worker-mcp-calls.js'
import { workerModelRoutingIn } from './worker-model-pool.js'

export interface WorkerObservationRequest {
  instanceId: string
  conversationId: string
  ticketId: string
  workBriefId?: string
  workItemId?: string
  assignmentId?: string
  generation?: string
  sessionId?: string
  after?: number
  limit?: number
  process?: boolean
  thinking?: boolean
}

const optionalIds = ['workBriefId', 'workItemId', 'assignmentId', 'generation', 'sessionId'] as const
export const workerObservationFields = ['instanceId', 'conversationId', 'ticketId', ...optionalIds, 'after', 'limit', 'process', 'thinking']

interface Reader {
  storage: Pick<Storage, 'transaction'>
  binding: MainBinding
  observations: Pick<WorkObservations, 'read' | 'context'> | undefined
  canReadTicket: (trigger: Work['trigger']) => boolean
  remote: boolean
  access: (address: ContextObservationRequest) => Promise<ContextObservationAccess>
}

type Link = { workBriefId: string; workItemId: string; ticketId: string }
const unavailable = () => new CoreError('NOT_FOUND', 'This Worker is unavailable in the selected conversation.')
const changed = () => new CoreError('WORK_VERSION_CHANGED', 'The Worker binding changed. Refresh to check this run.')
const clean = (text: string) => redactObservationText(text).trim().slice(0, 4096)

function validate(request: WorkerObservationRequest) {
  for (const key of ['instanceId', 'conversationId', 'ticketId'] as const) identifier(request[key], key)
  for (const key of optionalIds) if (request[key] !== undefined) identifier(request[key], key)
  const { after, limit, process, thinking } = request
  if (Object.keys(request).some(key => !workerObservationFields.includes(key))
    || after !== undefined && (!Number.isSafeInteger(after) || after < 0 || !process || !request.generation)
    || limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)
    || process !== undefined && typeof process !== 'boolean' || thinking !== undefined && typeof thinking !== 'boolean') {
    throw new CoreError('INVALID_INPUT', 'Use a bounded page from the selected Worker run.')
  }
}

async function history<T extends Assignment | ReadyReport | StatusReport>(tx: AsyncTx,
  kind: 'assignment-history' | 'report-history' | 'status-history', ticketId: string) {
  const prefix = `${JSON.stringify([kind === 'status-history' ? 'status-report' : kind, ticketId])}:`
  const records: T[] = []
  let after = prefix
  for (let page = 0; page < 10; page++) {
    const result = await tx.scan<T>(kind, { after, limit: 100 })
    for (const { id, value } of result.items) {
      if (!id.startsWith(prefix)) break
      if (value.ticketId !== ticketId || id !== (kind === 'status-history' ? value.id : prefix + value.id)) throw unavailable()
      records.push(value)
    }
    if (!result.cursor?.startsWith(prefix)) return records.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    after = result.cursor
  }
  throw new CoreError('ASSIGNMENT_BUDGET', 'The Worker history exceeds its 1000-record budget.')
}

async function resolve(tx: AsyncTx, request: WorkerObservationRequest, reader: Reader) {
  const { instanceId, conversationId, ticketId } = request
  const { binding } = reader
  const main = await memoryMainIn(tx, conversationId)
  if (instanceId !== tx.instanceId || binding.instanceId !== instanceId || binding.conversationId !== conversationId
    || main.mainId !== binding.mainId || main.mainSessionId !== binding.mainSessionId || (main.generation ?? 0) !== binding.generation) throw unavailable()
  const link = await tx.get<Link>('work-ticket', ticketId)
  if (!link?.workItemId || link.ticketId !== ticketId || request.workBriefId && link.workBriefId !== request.workBriefId
    || request.workItemId && link.workItemId !== request.workItemId) throw unavailable()
  const { workBriefId, workItemId } = link
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  const item = await tx.get<MainWorkItem>('work-item', workItemId)
  const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
  const forward = await tx.get<Link>('work-item-ticket', workItemId)
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', workItemId)
  if (brief?.id !== workBriefId || brief.instanceId !== instanceId || brief.mainId !== main.mainId
    || brief.workspace && brief.workspace.instanceId !== instanceId || item?.id !== workItemId || item.workBriefId !== workBriefId
    || split?.workBriefId !== workBriefId || !split.itemIds.includes(workItemId) || split.sourceEventId !== item.sourceEventId
    || brief.sourceEventId && brief.sourceEventId !== item.sourceEventId || forward?.ticketId !== ticketId
    || forward.workBriefId !== workBriefId || forward.workItemId !== workItemId || receipt?.status !== 'accepted'
    || receipt.workItemId !== workItemId || receipt.workBriefId !== workBriefId || receipt.ticketId && receipt.ticketId !== ticketId) throw unavailable()
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (ticket?.id !== ticketId || ticket.instanceId !== instanceId) throw unavailable()
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!trigger || trigger.instanceId !== instanceId || trigger.id !== ticket.triggerId || !reader.canReadTicket(trigger)) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This Worker is outside the authorized source.')
  }

  const head = await tx.get<Assignment>('assignment', ticketId)
  if (head && head.ticketId !== ticketId) throw unavailable()
  const runs = await history<Assignment>(tx, 'assignment-history', ticketId)
  const recorded = runs.find(run => run.id === head?.id)
  if (recorded && (!head || recorded.generation !== head.generation || recorded.sessionId !== head.sessionId)) throw unavailable()
  if (head && !recorded) runs.push(head)
  if (runs.some(run => !run.id || !run.generation || !run.sessionId) || new Set(runs.map(run => run.generation)).size !== runs.length) throw unavailable()
  // A retry may reuse a physical Session. Its id alone cannot identify a run.
  const run = request.assignmentId || request.generation || request.sessionId
    ? runs.findLast(row => (!request.assignmentId || row.id === request.assignmentId)
      && (!request.generation || row.generation === request.generation) && (!request.sessionId || row.sessionId === request.sessionId))
    : head ?? runs.at(-1)
  if (!run) throw unavailable()
  const selected = run.id === head?.id ? head : run
  const id = observationId({ version: 1, role: 'worker', workBriefId, workItemId, ticketId })
  return { id, item, ticket, head, selected, runs, recorded: selected !== head || !!recorded, current: selected === head }
}

type Target = Awaited<ReturnType<typeof resolve>>

async function runState(tx: AsyncTx, target: Target) {
  const { ticket, current, selected } = target
  const { id, constraint } = ticket
  const matches = (report: ReadyReport) => report.kind === 'ready' && report.ticketId === id
    && report.assignmentId === selected.id && report.sessionId === selected.sessionId
  if (!current) {
    const report = (await history<ReadyReport>(tx, 'report-history', id)).findLast(matches)
    return { status: 'historical', report }
  }
  const { blocked, stop } = await workerStopIn(tx, ticket)
  if (blocked) {
    const confirmed = stop && stop.assignmentId === selected.id && stop.state === 'stopped' && stop.resumedAt === undefined
      && !stop.pendingDeviceConfirmation && stop.cancellationConfirmedAt !== undefined
    return { status: confirmed ? 'stopped' : 'stopping' }
  }
  if (selected.state === 'stopping') return { status: 'stopping' }
  if (constraint?.kind === 'waiting-human') {
    const question = constraint.attentionId && await tx.get<Attention>('attention', constraint.attentionId)
    if (question && question.id === constraint.attentionId && question.instanceId === tx.instanceId && question.status === 'waiting'
      && question.ticketId === id && question.assignmentId === selected.id && question.sessionId === selected.sessionId
      && (question.directionVersion === undefined || question.directionVersion === (ticket.directionVersion ?? 1))) {
      return { status: 'waiting', question: question.question }
    }
    return { status: 'unconfirmed' }
  }
  if (await mcpBlockIn(tx, id)) return { status: 'unknown', reason: 'mcp-unknown' }
  const intent = await tx.get<Work['intent']>('intent', id)
  if (intent?.instanceId !== tx.instanceId || intent.ticketId !== id) return { status: 'unconfirmed' }
  const { reason } = intent
  if (reason === 'worker-failed' && intent.failure?.assignmentId === selected.id) return { status: 'failed', failure: intent.failure.message }
  if (reason === 'ready-report' && intent.state === 'ready') {
    const report = await tx.get<ReadyReport>('report', id)
    if (report && matches(report) && report.directionVersion === (ticket.directionVersion ?? 1)) return { status: 'reported', report }
    return { status: 'unconfirmed' }
  }
  if (['worker-idle', 'setup-failed', 'recovery-exhausted'].includes(reason)) return { status: 'failed', reason }
  if (selected.state === 'ended' || ticket.state === 'ended') return { status: 'ended', ...(reason === 'worker-handback' ? { reason } : {}) }
  if (selected.state === 'running' && intent.state === 'running' && (reason === 'worker-running' || reason === 'worker-background')) {
    return { status: 'running', reason }
  }
  return { status: selected.state === 'pending' ? 'assigned' : 'pending', reason }
}

function runsView({ head, selected }: Target, runs: Awaited<ReturnType<typeof workerHandoffView>>['runs'], details: boolean) {
  const sessions = new Map<string, number>()
  return runs.map(({ run: record, ...history }, index) => {
    const run = record.id === head?.id ? head : record
    if (!sessions.has(run.sessionId)) sessions.set(run.sessionId, sessions.size + 1)
    const { id, generation, sessionId, state, createdAt, endedAt, environment, configurationRevision } = run
    return { ...history, assignmentId: id, generation, sessionId, current: run === head, number: index + 1, sessionNumber: sessions.get(sessionId),
      state, createdAt, endedAt, configurationRevision, ...(environment ? { environment: { kind: environment.kind,
        ...(details ? { id: environment.id, deviceId: environment.deviceId,
          ...(run.id === selected.id && environment.root ? { root: clean(environment.root) } : {}) } : {}) } } : {}) }
  })
}

async function progressView(tx: AsyncTx, target: Target, state: Awaited<ReturnType<typeof runState>>,
  page: Awaited<ReturnType<typeof readWorkCheckpoints>> | undefined) {
  const { ticket, item, selected, current } = target
  const { report } = state
  const records = page?.items.filter(row => row.workBriefId === item.workBriefId && row.workItemId === item.id
    && row.assignmentId === selected.id && row.generation === selected.generation) ?? []
  const checkpoint = current && records.find(row => !row.invalidated && !row.requiresReplan && row.directionVersion === (ticket.directionVersion ?? 1)
    && (row.stage !== 'completed' || report && row.evidence.includes(report.id)))
  const failures = records.filter(row => row.stage === 'failure').flatMap(row => row.attempts.length ? row.attempts : [row.reason])
  if (state.failure) failures.unshift(state.failure)
  const status = current ? await tx.get<StatusReport>('status-report', `${JSON.stringify(['status-report', ticket.id])}:current`)
    : (await history<StatusReport>(tx, 'status-history', ticket.id)).findLast(row => row.assignmentId === selected.id)
  const direction = current && page?.items.find(row => row.stage === 'direction' && row.directionVersion === (ticket.directionVersion ?? 1))
  const lastStatus = status?.ticketId === ticket.id && status.assignmentId === selected.id && status.createdAt >= selected.createdAt
    && (!current || (ticket.directionVersion ?? 1) === 1 || direction && status.createdAt > direction.createdAt)
    ? { text: clean(status.text), createdAt: status.createdAt } : undefined
  return {
    ...(state.question ? { question: clean(state.question) } : {}),
    ...(lastStatus ? { lastStatus } : {}), failures: [...new Set(failures.map(clean))].slice(0, 10),
    ...(checkpoint ? { checkpoint: { id: checkpoint.id, revision: checkpoint.revision, stage: checkpoint.stage, createdAt: checkpoint.createdAt,
      ...(checkpoint.plan && checkpoint.plan !== item.goal ? { plan: clean(checkpoint.plan) } : {}),
      decision: clean(checkpoint.decision), reason: clean(checkpoint.reason), nextStep: clean(checkpoint.nextStep) } } : {}),
    ...(report ? { report: { directionVersion: report.directionVersion, createdAt: report.createdAt, result: clean(report.result),
      ...(page ? { id: report.id, evidence: clean(report.evidence), artifacts: report.artifacts.slice(0, 100).map(({ path, bytes, sha256 }) =>
        ({ path: clean(path), bytes, sha256 })), tools: report.toolFacts.filter(fact => !protectedObservationTool(fact.tool))
        .slice(0, 100).map(({ tool, outcome }) => ({ tool: clean(tool), outcome })) } : {}) } } : {}),
  }
}

function contextView(page: ContextTurnPage, target: Target, limited: boolean) {
  const turn = page.items[0]
  if (page.role !== 'worker' || turn && (turn.role !== 'worker' || turn.generation !== target.selected.generation
    || turn.current !== target.current)) throw changed()
  if (!turn) return
  const { model, provider, observedAt, remaining, windowTokens } = turn
  return { model, provider, observedAt, remaining, windowTokens, ...(!limited ? {
    loaded: turn.loaded?.map(item => item.name).filter(Boolean), called: turn.called, tools: turn.tools,
    available: page.currentCapabilities?.map(item => item.name),
  } : {}) }
}

async function processView(tx: AsyncTx, target: Target, page: WorkObservationHistory, access: ContextObservationAccess, thinking: boolean) {
  const { selected, ticket, item } = target
  if (page.id !== target.id || page.role !== 'worker' || page.ticketId !== ticket.id || page.workBriefId !== item.workBriefId
    || page.workItemId !== item.id || page.generation !== selected.generation || page.sessionId !== selected.sessionId
    || page.current !== target.current) throw changed()
  const scope = { role: 'worker' as const, ticketId: ticket.id, sessionId: selected.sessionId, generation: selected.generation }
  const events = []
  const allowed = new Map<string, boolean>()
  for (const event of page.events) {
    const { kind, seq, time, tool } = event
    if (kind === 'user-message') continue
    if (kind === 'assistant-message') {
      const text = clean(event.text)
      const reasoning = thinking && event.thinking ? clean(event.thinking) : undefined
      if (text || reasoning) events.push({ kind, seq, time, text, ...(reasoning ? { thinking: reasoning } : {}) })
    } else if (kind === 'tool-call') {
      if (!tool || protectedObservationTool(tool)) continue
      if (!allowed.has(tool)) allowed.set(tool, await access.authorizeEvidence?.(tx, scope, tool) === true)
      if (allowed.get(tool)) events.push({ kind, seq, time, tool: clean(tool),
        ...(thinking && event.argumentKeys?.length ? { argumentKeys: event.argumentKeys.map(clean) } : {}) })
    } else if (kind === 'tool-result') {
      // A result without a source cannot grant access to its output.
      events.push({ kind, seq, time, isError: event.isError === true })
    } else if (kind === 'turn') events.push({ kind, seq, time })
  }
  return { historyStatus: page.historyStatus, events, next: page.next, hasMore: page.hasMore }
}

async function mayReadDetails(tx: AsyncTx, target: Target, access: ContextObservationAccess) {
  return !access.remote && !access.readOnly && await access.authorizeEvidence?.(tx, { role: 'worker', ticketId: target.ticket.id,
    sessionId: target.selected.sessionId, generation: target.selected.generation }, 'worker-observation') === true
}

export async function readWorkerObservation(request: WorkerObservationRequest, reader: Reader) {
  validate(request)
  const { instanceId, conversationId, ticketId, after, limit } = request
  const { binding, observations, storage } = reader
  if (instanceId !== binding.instanceId || conversationId !== binding.conversationId) throw unavailable()
  const initial = await storage.transaction(instanceId, tx => resolve(tx, request, reader))
  const { id, selected, item } = initial
  const { generation, sessionId } = selected
  const address = { instanceId, conversationId, observationId: id, generation }
  const available = initial.recorded ? observations : undefined
  const access: ContextObservationAccess = available ? await reader.access(address) : { readOnly: true }
  const remote = reader.remote || !!access.remote
  const limited = remote || !!access.readOnly
  const context = await available?.context({ ...address, limit: 1 }, remote ? { remote: true, readOnly: true } : access)
  const process = available && request.process && !limited && await storage.transaction(instanceId, tx => mayReadDetails(tx, initial, access))
    ? await available.read(binding.mainId, { observationId: id, generation, limit: limit ?? 40, ...(after === undefined ? {} : { after }) })
    : undefined

  // Public Session reads run outside the product transaction. Re-resolve ownership before returning any of their data.
  return storage.transaction(instanceId, async tx => {
    const target = await resolve(tx, request, reader)
    if (target.id !== id || target.head?.id !== initial.head?.id || target.selected.id !== selected.id
      || target.selected.sessionId !== sessionId || target.selected.generation !== generation || target.recorded !== initial.recorded
      || target.ticket.directionVersion !== initial.ticket.directionVersion || target.ticket.triggerId !== initial.ticket.triggerId) throw changed()
    const details = !limited && await mayReadDetails(tx, target, access)
    const state = await runState(tx, target)
    const current = target.current ? state : target.head ? await runState(tx, { ...target, selected: target.head, current: true })
      : { status: 'unconfirmed' }
    const page = details ? await readWorkCheckpoints(tx, ticketId, { limit: 100 }) : undefined
    const { runs, handoff } = await workerHandoffView(tx, target, current, page?.items, state.report)
    if (page?.cursor) handoff.partial = true
    const modelRouting = details ? await workerModelRoutingIn(tx, selected.id) : undefined
    return {
      ...(modelRouting ? { modelRouting } : {}),
      instanceId, conversationId, mainId: binding.mainId, ticketId, workBriefId: item.workBriefId, workItemId: item.id,
      observationId: id, goal: clean(target.item.goal), assignmentId: selected.id, generation, sessionId,
      current: target.current, runs: runsView(target, runs, details), handoff, status: state.status, reason: state.reason,
      visibility: remote ? 'summary' : details ? 'local' : 'restricted', contextAvailable: !!available,
      ...(context ? { context: contextView(context, target, !details) } : {}),
      ...(!remote ? await progressView(tx, target, state, page) : {}),
      ...(details && process ? { process: await processView(tx, target, process, access, request.thinking === true) } : {}),
    }
  })
}
