import { createHash } from 'node:crypto'
import type { BrowserOperation } from './browser-resources.js'
import { canonicalJson, commandTransaction } from './commands.js'
import type { Effect } from './effects.js'
import type { StopState } from './execution.js'
import type { JobRecord } from './jobs.js'
import { goalActiveIn, workGoalIn } from './goal-scope.js'
import type { MainSourceHandoff } from './main-source.js'
import { CoreError, identifier, type RecordKind, type Work } from './model.js'
import type { OperationApproval } from './operation-approval.js'
import type { OperationReceipt } from './operation-receipts.js'
import type { ProactiveRun } from './proactive.js'
import type { ProductSchedule, ScheduledOccurrence } from './product-schedules.js'
import { sanitizeSecrets } from './sanitize.js'
import type { AsyncTx, Storage } from './storage.js'
import type { SubagentRecord } from './subagents.js'
import type { MainWorkBrief, MainWorkItem, MainWorkReceipt } from './work-delegation.js'
import type { WorkInput } from './work-inputs.js'
import type { WorkerMcpCall } from './worker-mcp-calls.js'

export const executionPauseFields = {
  'execution-pause-list': ['instanceId'],
  'execution-pause-set': ['instanceId', 'commandId', 'scope', 'targetId', 'paused', 'expectedRevision'],
} as const

const kind = 'execution-pause'
const scopes = ['work', 'project', 'background', 'all'] as const
type Scope = typeof scopes[number]
interface Layer { scope: Scope; targetId?: string; paused: boolean; revision: number; updatedAt: number }
interface Receipt { fingerprint: string; result: Layer }
interface Project { id: string; name: string; environmentIds: string[] }
interface WorkLink { ticketId?: string; workBriefId: string; workItemId?: string }

export interface ExecutionPauseScope {
  ticketId?: string | undefined
  inputId?: string | undefined
  workItemId?: string | undefined
  workBriefId?: string | undefined
  projectId?: string | undefined
  background?: boolean | undefined
}

const layerKey = (scope: Scope, targetId?: string) => `layer:${scope}:${targetId ?? ''}`
const title = (text: string) => sanitizeSecrets(text).replace(/\s+/gu, ' ').trim().slice(0, 160)

// Use the accepted work's identity and workspace even after the user switches projects.
async function resolveWork(tx: AsyncTx, input: ExecutionPauseScope, knownTicket?: Work['ticket']) {
  const link = input.ticketId ? await tx.get<WorkLink>('work-ticket', input.ticketId) : undefined
  const workItemId = link?.workItemId ?? input.workItemId
  const item = workItemId ? await tx.get<MainWorkItem>('work-item', workItemId) : undefined
  const index = !input.ticketId && workItemId ? await tx.get<WorkLink>('work-item-ticket', workItemId) : undefined
  const ticketId = input.ticketId ?? index?.ticketId
  const ticket = knownTicket ?? (ticketId ? await tx.get<Work['ticket']>('ticket', ticketId) : undefined)
  const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  const workBriefId = link?.workBriefId ?? item?.workBriefId ?? index?.workBriefId ?? input.workBriefId
  const brief = workBriefId ? await tx.get<MainWorkBrief>('work-brief', workBriefId) : undefined
  const projectId = brief?.workspace?.projectId ?? trigger?.workspace?.projectId ?? input.projectId
  const handoff = brief?.sourceHandoffId ? await tx.get<MainSourceHandoff>('main-source-handoff', brief.sourceHandoffId) : undefined
  const followUp = input.inputId ? await tx.get<WorkInput>('work-input', input.inputId) : undefined
  const background = !!(input.background || trigger?.proactive || trigger?.source?.kind === 'schedule'
    || trigger?.deliveryOrigin?.source.kind === 'schedule' || handoff?.sourceInstanceId.startsWith('schedule:')
    || followUp?.ticketId === ticketId && followUp?.association?.source.kind === 'schedule')
  return { ticketId, workItemId, workBriefId, projectId, background, ticket, item, brief }
}

function applicableKeys(scope: ExecutionPauseScope, active?: Record<Scope, number>) {
  const keys: string[] = []
  if (!active || active.all) keys.push(layerKey('all'))
  if (scope.background && (!active || active.background)) keys.push(layerKey('background'))
  if (scope.projectId && (!active || active.project)) keys.push(layerKey('project', scope.projectId))
  if (!active || active.work) {
    for (const id of [scope.workBriefId, scope.workItemId, scope.ticketId]) if (id) keys.push(layerKey('work', id))
  }
  return keys
}

/** Check in the admission transaction. Stop, permission and budget checks still run independently. */
export async function isExecutionPaused(tx: AsyncTx, scope: ExecutionPauseScope): Promise<boolean> {
  if ((scope.ticketId || scope.workBriefId || scope.workItemId) && await tx.get('product-goal', 'enabled')) {
    const goal = await workGoalIn(tx, scope)
    if (goal && !await goalActiveIn(tx, goal)) return true
  }
  const active = await tx.get<Record<Scope, number>>(kind, 'active')
  if (!active) return false
  if (active.all || active.background && scope.background) return true
  if (!active.background && !active.project && !active.work) return false
  const resolved = await resolveWork(tx, scope)
  for (const key of applicableKeys(resolved, active)) {
    if ((await tx.get<Layer>(kind, key))?.paused) return true
  }
  return false
}

async function checkTarget(tx: AsyncTx, scope: Scope, id: string) {
  if (scope === 'project') {
    const project = await tx.get<Project>('workspace-registry', id)
    if (project?.id === id && Array.isArray(project.environmentIds)) return
  } else if (await tx.get('work-item', id) || await tx.get('work-brief', id) || await tx.get('ticket', id)) return
  throw new CoreError('NOT_FOUND', 'Choose an existing work item or project in this Instance.')
}

async function manualStop(tx: AsyncTx, ticket: Work['ticket']) {
  const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticket.id]))
  const stopId = head?.stopId ?? ticket.constraint?.stopId
  const stop = stopId ? await tx.get<StopState>('stop-state', stopId) : undefined
  const current = stop?.ticketId === ticket.id && stop.resumedAt === undefined ? stop : undefined
  if (!current && ticket.constraint?.kind !== 'stopped') return
  return { cancellationConfirmed: current?.state === 'stopped' && !current.pendingDeviceConfirmation
    && current.cancellationConfirmedAt !== undefined }
}

// A bounded observation must say when it is incomplete. Admission always looks up the exact records.
async function* rows<T>(tx: AsyncTx, record: RecordKind, view: { truncated: boolean }, prefix = '') {
  let after = prefix
  for (let page = 0; page < 10; page++) {
    const batch = await tx.scan<T>(record, { after, limit: 100 })
    for (const entry of batch.items) {
      if (!entry.id.startsWith(prefix)) return
      yield entry
    }
    if (!batch.cursor) return
    after = batch.cursor
  }
  view.truncated = true
}

interface Observation {
  kind: 'job' | 'remote-job' | 'browser' | 'mcp' | 'subagent' | 'delivery' | 'operation' | 'proactive'
  id: string
  ticketId?: string
  state: 'starting' | 'running' | 'cancelling' | 'pending' | 'unknown'
}

async function observations(tx: AsyncTx, view: { truncated: boolean }) {
  const items: Observation[] = []
  for await (const { value: job } of rows<JobRecord>(tx, 'job', view)) {
    const remote = job.environmentKind === 'remote' || !!job.remote
    const { state } = job
    const terminal = state === 'cancelled' || state === 'exited'
    if (terminal && (!remote || job.remote?.rangeSettled)) continue
    items.push({ kind: remote ? 'remote-job' : 'job', id: job.id, ticketId: job.ticketId,
      state: terminal || job.remote?.deviceState === 'unknown' ? 'unknown' : state })
  }
  for await (const { value } of rows<BrowserOperation>(tx, 'browser-operation', view)) {
    if (value.state === 'pending' || value.state === 'unknown') {
      items.push({ kind: 'browser', id: value.id, ticketId: value.ticketId, state: value.state })
    }
  }
  for await (const { value } of rows<WorkerMcpCall>(tx, 'worker-mcp-call', view)) {
    if (value.state === 'unknown') items.push({ kind: 'mcp', id: value.id, ticketId: value.ticketId, state: value.state })
  }
  for await (const { value } of rows<SubagentRecord>(tx, 'subagent', view)) {
    if (value.state === 'running' || value.state === 'cancelling' || value.state === 'unknown') {
      items.push({ kind: 'subagent', id: value.id, ticketId: value.ticketId, state: value.state })
    }
  }
  for await (const { value } of rows<Effect>(tx, 'effect', view)) {
    if (value.stream !== 'outbox' || value.state !== 'running' && value.state !== 'unknown') continue
    const ticketId = value.payload.ticketId
    items.push({ kind: 'delivery', id: value.id, state: value.state, ...(typeof ticketId === 'string' ? { ticketId } : {}) })
  }
  for await (const { value } of rows<ProactiveRun>(tx, 'proactive-run', view)) {
    if (value.state === 'running') items.push({ kind: 'proactive', id: value.id, state: value.state })
  }
  for await (const { id, value } of rows<{ approvalId?: string; state: string }>(tx, 'operation-policy', view, 'execution:')) {
    if (value.state !== 'running' && value.state !== 'unknown') continue
    const approval = value.approvalId ? await tx.get<OperationApproval>('operation-policy', `approval:${value.approvalId}`) : undefined
    const ticketId = approval?.request.ticketId
    items.push({ kind: 'operation', id: id.slice('execution:'.length), state: value.state, ...(ticketId ? { ticketId } : {}) })
  }
  // The same device job or outbound delivery can also have an operation receipt.
  const key = (item: Observation) => JSON.stringify([item.kind, item.ticketId, item.id])
  const unique = new Map(items.map(item => [key(item), item]))
  for await (const { value } of rows<OperationReceipt>(tx, 'operation-receipt', view, 'receipt:')) {
    if (value.state !== 'running' && value.state !== 'unknown') continue
    const item: Observation = { kind: 'operation', id: value.operationId, state: value.state,
      ...(value.ticketId ? { ticketId: value.ticketId } : {}) }
    if (value.source === 'remote' && value.jobId) {
      item.kind = 'remote-job'
      item.id = value.jobId
    } else if (value.source === 'github' && value.effectId) {
      item.kind = 'delivery'
      item.id = value.effectId
    }
    const earlier = unique.get(key(item))
    if (!earlier || item.state === 'unknown') unique.set(key(item), item)
  }
  return [...unique.values()]
}

async function workView(tx: AsyncTx, layers: Layer[], view: { truncated: boolean }) {
  const active = new Map(layers.filter(layer => layer.paused).map(layer => [layerKey(layer.scope, layer.targetId), layer]))
  const scheduled = new Set<string>()
  const schedules: { ruleId: string; title: string; targetId?: string; pausedBy: Layer[] }[] = []
  let pendingRules: Set<string> | undefined
  for await (const { value } of rows<ProductSchedule>(tx, 'product-schedule', view)) {
    if (value.status === 'cancelled') continue
    // A one-time rule completes when its occurrence is queued, before delivery or retries.
    if (value.status === 'completed') {
      if (!pendingRules) {
        pendingRules = new Set()
        for await (const { value: due } of rows<ScheduledOccurrence>(tx, 'product-schedule-occurrence', view)) {
          if (due.status === 'pending' || due.status === 'failed' && due.attempts < 3) pendingRules.add(due.ruleId)
        }
      }
      if (!pendingRules.has(value.ruleId)) continue
    }
    const scope = value.target.kind === 'work'
      ? await resolveWork(tx, { background: true, ticketId: value.target.ticketId, workItemId: value.target.workItemId })
      : { background: true }
    const pausedBy = applicableKeys(scope).flatMap(key => active.get(key) ?? [])
    schedules.push({ ruleId: value.ruleId, title: title(value.title),
      ...(value.target.kind === 'work' ? { targetId: value.target.workItemId } : {}), pausedBy })
    if (value.target.kind === 'work') scheduled.add(value.target.ticketId)
  }
  if (active.has(layerKey('background'))) {
    for await (const { value } of rows<{ ticketId: string; inputId: string }>(tx, 'pending-input', view)) {
      const input = await tx.get<WorkInput>('work-input', value.inputId)
      if (input?.ticketId === value.ticketId && input.association?.source.kind === 'schedule') scheduled.add(value.ticketId)
    }
  }
  const work = []
  async function describe(scope: ExecutionPauseScope, knownTicket?: Work['ticket']) {
    const resolved = await resolveWork(tx, scope, knownTicket)
    const { ticketId, workItemId, workBriefId, projectId, background, ticket, item, brief } = resolved
    const targetId = workItemId ?? ticketId ?? workBriefId!
    const pausedBy = applicableKeys(resolved).flatMap(key => active.get(key) ?? [])
    const scheduledPause = !background && ticketId && scheduled.has(ticketId) && active.has(layerKey('background'))
    const stop = ticket && await manualStop(tx, ticket)
    return { targetId, title: title(item?.goal ?? brief?.goal ?? targetId), ticketId, workItemId, workBriefId,
      projectId, background, pausedBy, ...(scheduledPause ? { scheduledPause: true } : {}), ...(stop ? { manualStop: stop } : {}) }
  }
  for await (const { value } of rows<Work['ticket']>(tx, 'ticket', view)) {
    if (value.state === 'open' || value.constraint?.kind === 'stopped' || scheduled.has(value.id)) {
      work.push(await describe({ ticketId: value.id }, value))
    }
  }
  // The Router can be paused before the first Ticket exists, including between two items of one brief.
  for await (const { value } of rows<MainWorkReceipt>(tx, 'work-receipt', view)) {
    if (value.status !== 'routing') continue
    if (value.workItemId) {
      if (!await tx.get('work-item-ticket', value.workItemId)) work.push(await describe({ workItemId: value.workItemId }))
    } else if (!await tx.get('work-split', value.workBriefId)) work.push(await describe({ workBriefId: value.workBriefId }))
  }
  return { work, schedules }
}

export class ExecutionPauses {
  constructor(private readonly storage: Storage, private readonly instanceId: string) {}

  async dispatch(endpoint: string, payload: Record<string, unknown> = {}) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Execution controls belong to another Instance.')
    if (endpoint !== 'execution-pause-list' && endpoint !== 'execution-pause-set') throw new CoreError('INVALID_INPUT', 'Unknown execution control.')
    const fields: readonly string[] = executionPauseFields[endpoint]
    if (Object.keys(payload).some(field => !fields.includes(field))) throw new CoreError('INVALID_INPUT', 'Unexpected execution control field.')
    if (endpoint === 'execution-pause-list') return this.list()
    const { commandId, targetId, paused, expectedRevision } = payload
    const scope = payload.scope as Scope
    identifier(commandId, 'commandId')
    if (targetId !== undefined) identifier(targetId, 'targetId')
    if (!scopes.includes(scope) || (scope === 'project' || scope === 'work') !== (targetId !== undefined)
      || typeof paused !== 'boolean' || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CoreError('INVALID_INPUT', 'Choose a pause scope, its target, a state and the current revision.')
    }
    const fingerprint = createHash('sha256').update(canonicalJson([scope, targetId ?? null, paused, expectedRevision])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const key = `command:${commandId}`
      const receipt = await tx.get<Receipt>(kind, key)
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This pause command has different input.')
        return receipt.result
      }
      const id = layerKey(scope, targetId)
      const previous = await tx.get<Layer>(kind, id)
      if ((previous?.revision ?? 0) !== expectedRevision) {
        throw new CoreError('CONFIG_REVISION_CONFLICT', 'This pause changed. Reload before trying again.')
      }
      if (targetId && (paused || !previous)) await checkTarget(tx, scope, targetId)
      const result: Layer = { scope, ...(targetId ? { targetId } : {}), paused, revision: expectedRevision + 1, updatedAt: Date.now() }
      if (!await tx.replace(kind, id, result)) await tx.insert(kind, id, result)
      // Keep the common unpaused admission path to one read, independent of command history.
      if ((previous?.paused ?? false) !== paused) {
        const active = await tx.get<Record<Scope, number>>(kind, 'active') ?? { work: 0, project: 0, background: 0, all: 0 }
        active[scope] += paused ? 1 : -1
        if (!await tx.replace(kind, 'active', active)) await tx.insert(kind, 'active', active)
      }
      await tx.insert(kind, key, { fingerprint, result } satisfies Receipt)
      return result
    })
  }

  list() {
    return this.storage.transaction(this.instanceId, async tx => {
      const view = { truncated: false }
      const layers: Layer[] = []
      let after = 'layer:'
      for (;;) {
        const page = await tx.scan<Layer>(kind, { after, limit: 100 })
        layers.push(...page.items.map(entry => entry.value))
        if (!page.cursor) break
        after = page.cursor
      }
      const projects = []
      for await (const { id, value } of rows<Project>(tx, 'workspace-registry', view, 'project-')) {
        if (value.id === id && Array.isArray(value.environmentIds)) projects.push({ id, name: title(value.name) })
      }
      const { work, schedules } = await workView(tx, layers, view)
      const inFlight = await observations(tx, view)
      return { layers, projects, work, schedules, inFlight, truncated: view.truncated, at: Date.now() }
    })
  }
}
