import { createHash } from 'node:crypto'
import { CoreError, identifier, type Work } from './model.js'
import type { NativeSessions } from './native-sessions.js'
import type { AsyncTx, Storage } from './storage.js'
import type { Assignment } from './execution.js'
import { ContextObservations, protectedObservationTool, redactObservationText as redact,
  type ContextObservationAccess, type ContextObservationEvidencePage, type ContextObservationEvidenceRequest,
  type ContextObservationRange, type ContextObservationRequest, type ContextObservationTarget, type ContextTurnPage } from './context-observations.js'
import type { MainBinding, MainMessage, MainSessionLink, MainSessionRollover } from './main-conversation.js'
import { memoryMainIn } from './project-index.js'
import { loadExecutionSelection } from './execution-target.js'
import type { Attentions } from './attention.js'
import type { MainWorkBrief, MainWorkItem, MainWorkOutcome, MainWorkPlanConflict, MainWorkReceipt,
  MainWorkUpdate, WorkRouterSessionState } from './work-delegation.js'
import { mcpBlockIn, mcpCallPageIn, mcpDenialPageIn, type WorkerMcpCall, type WorkerMcpDenial } from './worker-mcp-calls.js'

type ObservationRole = 'router' | 'worker'

interface WorkSplit {
  itemIds: string[]
}

interface SourceRollover {
  instanceId: string
  mainId: string
  sessionId: string
  sessionGeneration: number
  previousSessionId: string
  previousGeneration: number
}

interface MainScopeCommand {
  messageId: string
  userSequence: number
  status: MainMessage['status']
  workspace?: MainWorkBrief['workspace']
  environmentId?: string | null
}

const mainPrefix = (conversationId: string) => conversationId === 'main' ? '' : `main-conversation:${conversationId}:`
const historyBudget = () => new CoreError('WORK_OBSERVATION_BUDGET', 'Main Session history exceeds its scan budget.')

async function mainHistoryRows<T>(tx: AsyncTx, kind: 'main-source-rollover' | 'main-session-link') {
  const rows: { id: string; value: T }[] = []
  let after: string | undefined
  for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
    const page = await tx.scan<T>(kind, { limit: 100, ...(after ? { after } : {}) })
    rows.push(...page.items)
    if (!page.cursor) return rows
    after = page.cursor
  }
  throw historyBudget()
}

async function mainScopeCommand(tx: AsyncTx, prefix: string, state: { activeCommand?: string; sequence?: number }) {
  if (state.activeCommand) {
    const active = await tx.get<MainScopeCommand>('main-command', prefix + state.activeCommand)
    if (active?.status === 'running' || active?.status === 'stopping') return active
  }
  // Replies, handoffs and queued messages do not change the last user-selected scope.
  const key = (sequence: number) => prefix + String(sequence).padStart(16, '0')
  let last = state.sequence ?? 0
  for (let pageIndex = 0; last > 0 && pageIndex < 10; pageIndex++) {
    const limit = Math.min(100, last)
    const page = await tx.scan<MainMessage>('main-message', { after: key(last - limit), limit })
    const message = page.items.findLast(({ id, value }) => id === key(value.sequence) && value.sequence <= last
      && value.role === 'user' && value.status !== 'queued')?.value
    if (message) {
      const link = await tx.get<{ commandKey: string }>('main-message-command', prefix + message.id)
      if (!link) return
      const command = await tx.get<MainScopeCommand>('main-command', prefix + link.commandKey)
      if (command?.messageId === message.id && command.userSequence === message.sequence) return command
      return
    }
    last -= limit
  }
}

function capabilityScope(owner: Pick<MainScopeCommand, 'workspace' | 'environmentId'>, head?: Assignment) {
  const environmentId = head?.environment?.id ?? owner.workspace?.environmentId ?? owner.environmentId
  return { ...(owner.workspace ? { workspace: owner.workspace } : {}), ...(environmentId ? { environmentId } : {}) }
}

async function routerScope(tx: AsyncTx, brief: MainWorkBrief) {
  const split = await tx.get<WorkSplit>('work-split', brief.id)
  const itemId = split?.itemIds.length === 1 ? split.itemIds[0] : undefined
  if (!itemId) return capabilityScope(brief)
  const item = await tx.get<MainWorkItem>('work-item', itemId)
  if (!item || item.id !== itemId || item.workBriefId !== brief.id) return capabilityScope(brief)
  const link = await tx.get<{ ticketId: string; workBriefId?: string; workItemId?: string }>('work-item-ticket', itemId)
  if (link && (link.workBriefId && link.workBriefId !== brief.id || link.workItemId && link.workItemId !== itemId)) {
    return capabilityScope(brief)
  }
  const head = link && await tx.get<Assignment>('assignment', link.ticketId)
  if (head && head.ticketId !== link?.ticketId) return capabilityScope(brief)
  return { ...capabilityScope(brief, head), workItemId: item.id }
}

interface WorkRouterTurn {
  id: string
  workBriefId: string
  sessionId: string
  generation?: number
  routerSessionId?: string
  handoffReason?: 'CONTEXT_WINDOW' | 'MAX_TOKENS'
  phase: 'route' | 'update'
  status: 'pending' | 'completed' | 'failed'
  configurationRevision?: number
  startSeq?: number
  endSeq?: number
  stepCount?: number
  budget: number
  errorCode?: string
  createdAt: number
  updatedAt: number
}

interface ReadyReport {
  id: string
  assignmentId: string
  result: string
  evidence: string
  artifacts: { path: string; bytes: number; sha256: string }[]
  view?: import('./product-views.js').ProductViewCard
  toolFacts: { tool: string; outcome: 'success' | 'failed'; output: Record<string, unknown> }[]
  createdAt: number
}

interface WorkObservationItem {
  id: string
  role: ObservationRole
  workBriefId: string
  workItemId?: string
  ticketId?: string
  title: string
  status: string
  summary: string
  nextStep: string
  sessionId?: string
  generation?: string
  current: boolean
  createdAt: number
  updatedAt: number
}

interface WorkObservationFact {
  label: string
  value: string
  detailId?: string
  detailBytes?: number
}

interface RoleMessage {
  id: string
  from: 'main' | ObservationRole
  to: 'main' | ObservationRole
  text: string
  time: number
}

function roleMessage(id: string, from: RoleMessage['from'], to: RoleMessage['to'], text: string, time: number): RoleMessage {
  return { id, from, to, text: summary(redact(text), 16384), time }
}

interface WorkObservationGeneration {
  assignmentId: string
  generation: string
  sessionId: string
  state: Assignment['state']
  configurationRevision?: number
  current: boolean
  createdAt: number
}

interface WorkObservationRange {
  sessionId?: string
  startSeq?: number
  endSeq?: number
  startTime: number
  endTime?: number
}

interface WorkObservationEvent {
  seq: number
  time?: number
  kind: 'user-message' | 'assistant-message' | 'tool-call' | 'tool-result' | 'turn'
  text: string
  tool?: string
  argumentKeys?: string[]
  isError?: boolean
  reason?: string
  detail?: string
  detailId?: string
  detailBytes?: number
  thinking?: string
  thinkingDetailId?: string
  thinkingBytes?: number
}

export interface WorkObservationPage {
  items: WorkObservationItem[]
  cursor?: string
}

export interface WorkObservationHistory {
  id: string
  role: ObservationRole
  workBriefId: string
  workItemId?: string
  ticketId?: string
  title: string
  status: string
  summary: string
  nextStep: string
  sessionId?: string
  generation?: string
  current: boolean
  historyStatus: 'available' | 'not-started' | 'missing'
  facts: WorkObservationFact[]
  messages: RoleMessage[]
  generations: WorkObservationGeneration[]
  events: WorkObservationEvent[]
  next?: number
  hasMore: boolean
}

export interface WorkObservationDetailPage {
  detailId: string
  label: string
  text: string
  bytes: number
  next?: number
  hasMore: boolean
}

type WorkObservationDetailLocator =
  | { version: 1; kind: 'event'; sessionId: string; seq: number }
  | { version: 1; kind: 'report'; ticketId: string; reportId: string; assignmentId: string
      source: 'result' | 'evidence' | 'tool'; index?: number }

interface ObservationAddress {
  version: 1
  role: ObservationRole
  workBriefId: string
  workItemId?: string
  ticketId?: string
}

interface ObservationCursor {
  version: 1
  fingerprint: string
  createdAt: number
  id: string
}

export const observationId = (address: ObservationAddress) => Buffer.from(JSON.stringify(address)).toString('base64url')
const encodeCursor = (cursor: ObservationCursor) => Buffer.from(JSON.stringify(cursor)).toString('base64url')
const encodeDetailId = (locator: WorkObservationDetailLocator) => Buffer.from(JSON.stringify(locator)).toString('base64url')
const messageText = (content: unknown) => Array.isArray(content) ? content
  .filter(block => block && typeof block === 'object' && (block as { type?: unknown }).type === 'text')
  .map(block => (block as { text?: unknown }).text)
  .filter((text): text is string => typeof text === 'string').join('\n') : ''
const messageReasoning = (content: unknown) => Array.isArray(content) ? content
  .filter(block => block && typeof block === 'object' && (block as { type?: unknown }).type === 'reasoning')
  .map(block => (block as { text?: unknown }).text)
  .filter((text): text is string => typeof text === 'string').join('\n') : ''

function bounded(value: unknown, label: string, maximum: number) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > maximum) throw new CoreError('INVALID_INPUT', `${label} must be bounded text.`)
  return value.trim()
}

function summary(value: string, maximum = 512) {
  return value.length <= maximum ? value : `${value.slice(0, maximum - 1)}…`
}

function comparison(left: Pick<WorkObservationItem, 'createdAt' | 'id'>, right: Pick<WorkObservationItem, 'createdAt' | 'id'>) {
  return right.createdAt - left.createdAt || right.id.localeCompare(left.id)
}

function decodeObservationId(value: unknown): ObservationAddress {
  if (typeof value !== 'string' || value.length < 8 || value.length > 2048) throw new CoreError('NOT_FOUND', 'The requested work observation is unavailable.')
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<ObservationAddress>
    if (Object.keys(decoded).some(key => !['version', 'role', 'workBriefId', 'workItemId', 'ticketId'].includes(key))
      || decoded.version !== 1 || decoded.role !== 'router' && decoded.role !== 'worker'
      || decoded.role === 'router' && (decoded.workItemId !== undefined || decoded.ticketId !== undefined)
      || typeof decoded.workBriefId !== 'string' || !decoded.workBriefId
      || decoded.workItemId !== undefined && (typeof decoded.workItemId !== 'string' || !decoded.workItemId)
      || decoded.ticketId !== undefined && (typeof decoded.ticketId !== 'string' || !decoded.ticketId)) {
      throw new Error('invalid observation address')
    }
    return decoded as ObservationAddress
  } catch {
    throw new CoreError('NOT_FOUND', 'The requested work observation is unavailable.')
  }
}

function decodeCursor(value: unknown): ObservationCursor | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length < 8 || value.length > 2048) throw new CoreError('INVALID_INPUT', 'The work activity cursor is invalid.')
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<ObservationCursor>
    if (decoded.version !== 1 || typeof decoded.fingerprint !== 'string' || !decoded.fingerprint
      || !Number.isSafeInteger(decoded.createdAt) || decoded.createdAt! < 0 || typeof decoded.id !== 'string' || !decoded.id) {
      throw new Error('invalid cursor')
    }
    return decoded as ObservationCursor
  } catch {
    throw new CoreError('INVALID_INPUT', 'The work activity cursor is invalid.')
  }
}

function decodeDetailId(value: unknown): WorkObservationDetailLocator {
  if (typeof value !== 'string' || value.length < 8 || value.length > 4096) {
    throw new CoreError('NOT_FOUND', 'The requested work detail is unavailable.')
  }
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<WorkObservationDetailLocator>
    if (decoded.version !== 1 || !['event', 'report'].includes(decoded.kind ?? '')) throw new Error('invalid detail')
    if (decoded.kind === 'event') {
      if (typeof decoded.sessionId !== 'string' || !decoded.sessionId
        || !Number.isSafeInteger(decoded.seq) || decoded.seq! < 0) throw new Error('invalid event detail')
    } else if (decoded.kind === 'report') {
      if (typeof decoded.ticketId !== 'string' || !decoded.ticketId
        || typeof decoded.reportId !== 'string' || !decoded.reportId
        || typeof decoded.assignmentId !== 'string' || !decoded.assignmentId
        || !['result', 'evidence', 'tool'].includes(decoded.source ?? '')
        || decoded.source === 'tool' && (!Number.isSafeInteger(decoded.index) || decoded.index! < 0)) {
        throw new Error('invalid report detail')
      }
    }
    return decoded as WorkObservationDetailLocator
  } catch {
    throw new CoreError('NOT_FOUND', 'The requested work detail is unavailable.')
  }
}

function detailFact(label: string, value: string, locator: WorkObservationDetailLocator, maximum = 512): WorkObservationFact {
  value = redact(value)
  const bytes = Buffer.byteLength(value)
  return { label, value: summary(value, maximum), ...(bytes > maximum ? { detailId: encodeDetailId(locator), detailBytes: bytes } : {}) }
}

// Tool results can appear on another page than their call. Resolve the name from the original Session before projecting either page.
export function protectedResults(history: readonly unknown[], visibleNames?: Map<number, string>) {
  const names = new Map<string, string>()
  const hidden = new Set<number>()
  for (const raw of history) {
    const { type, data, seq } = raw as { type?: string; seq?: number; data?: { name?: string; id?: string; toolCallId?: string;
      callId?: string; message?: { name?: string; toolCallId?: string; content?: { type: string; name?: string; id?: string }[] } } }
    if (!data) continue
    if (type === 'assistant/message' && Array.isArray(data.message?.content)) {
      for (const block of data.message.content) {
        if (block.type === 'tool-call' && block.name && block.id) names.set(block.id, block.name)
      }
    }
    const id = data.message?.toolCallId ?? data.toolCallId ?? data.id ?? data.callId
    if (type === 'tool/call' && data.name && id) names.set(id, data.name)
    if (type === 'tool/result' && seq !== undefined) {
      const name = (id && names.get(id)) || data.name || data.message?.name
      if (!name || protectedObservationTool(name) || messageText(data.message?.content).includes('read_context_evidence')) hidden.add(Number(seq))
      else visibleNames?.set(Number(seq), name)
    }
  }
  return hidden
}

function projectEvent(raw: unknown, sessionId: string, hidden: Set<number>): WorkObservationEvent | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const event = raw as { seq?: unknown; time?: unknown; type?: unknown; data?: Record<string, unknown> }
  const seq = Number(event.seq)
  if (!Number.isSafeInteger(seq) || seq < 0) return undefined
  const time = Number.isSafeInteger(event.time) ? Number(event.time) : undefined
  const common = { seq, ...(time === undefined ? {} : { time }) }
  if (event.type === 'user/message') {
    const text = redact(messageText(event.data?.content)).trim()
    if (text.startsWith('Current runtime context.') || text.startsWith('Generate the session title from this JSON array')) return undefined
    return text ? { ...common, kind: 'user-message', text: summary(text, 4096) } : undefined
  }
  if (event.type === 'assistant/message') {
    const message = event.data?.message as { content?: unknown } | undefined
    const text = redact(messageText(message?.content)).trim()
    const thinking = redact(messageReasoning(message?.content)).trim()
    if (!text && !thinking) return undefined
    const thinkingBytes = Buffer.byteLength(thinking)
    return { ...common, kind: 'assistant-message', text: summary(text, 4096),
      ...(thinking ? { thinking: summary(thinking, 1024), ...(thinkingBytes > 1024
        ? { thinkingDetailId: encodeDetailId({ version: 1, kind: 'event', sessionId, seq }), thinkingBytes } : {}) } : {}) }
  }
  if (event.type === 'tool/call') {
    const tool = typeof event.data?.name === 'string' ? redact(event.data.name).slice(0, 256) : 'tool'
    let argumentKeys: string[] = []
    try {
      const parsed = typeof event.data?.arguments === 'string' ? JSON.parse(event.data.arguments) : event.data?.arguments
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !protectedObservationTool(tool)) {
        argumentKeys = Object.keys(parsed).filter(key => /^[a-z][a-z0-9_]{0,63}$/iu.test(key)).sort().slice(0, 32)
      }
    } catch { /* Invalid arguments are still only a tool-call fact. */ }
    return { ...common, kind: 'tool-call', tool, ...(argumentKeys.length ? { argumentKeys } : {}),
      text: `Called ${tool}.` }
  }
  if (event.type === 'tool/result') {
    const message = event.data?.message as { isError?: unknown; content?: unknown } | undefined
    const output = hidden.has(seq) ? '' : redact(messageText(message?.content)).trim()
    const detailId = Buffer.byteLength(output) > 1024 ? encodeDetailId({ version: 1, kind: 'event', sessionId, seq }) : undefined
    return { ...common, kind: 'tool-result', isError: message?.isError === true,
      text: message?.isError === true ? 'Tool call failed.' : 'Tool call completed.',
      ...(output ? { detail: summary(output, 1024) } : {}),
      ...(detailId ? { detailId, detailBytes: Buffer.byteLength(output) } : {}) }
  }
  if (event.type === 'turn/end') {
    const reason = event.data?.reason as { kind?: unknown } | undefined
    return { ...common, kind: 'turn', ...(typeof reason?.kind === 'string' ? { reason: reason.kind.slice(0, 128) } : {}),
      text: typeof reason?.kind === 'string' ? `Turn ended: ${reason.kind.slice(0, 128)}.` : 'Turn ended.' }
  }
  return undefined
}

function workerStatus(ticket: Work['ticket'] | undefined, intent: Work['intent'] | undefined,
  update: MainWorkUpdate | undefined, outcome: MainWorkOutcome | undefined) {
  if (ticket?.constraint?.kind === 'stopped') {
    return { status: 'stopped', summary: 'The Ticket is stopped.', nextStep: 'Review the stop before resuming.' }
  }
  if (ticket?.constraint?.kind === 'waiting-human') {
    return { status: 'waiting', summary: 'The Worker is waiting for an answer.', nextStep: 'Answer the current work question.' }
  }
  if (outcome?.status) return { status: outcome.status, summary: outcome.summary, nextStep: outcome.nextStep }
  if (intent?.reason === 'worker-failed') return { status: 'failed', summary: intent.failure?.message ?? 'The Worker execution failed.',
    nextStep: 'Review the failure before deciding whether to retry.' }
  if (update) return { status: update.status, summary: update.summary, nextStep: observationNextStep(update.status) }
  if (intent?.state === 'ready' || intent?.reason === 'ready-report') {
    return { status: 'success', summary: 'The Worker recorded a verified result.', nextStep: 'Review the verified result and evidence.' }
  }
  if (ticket?.state === 'ended' || intent?.reason === 'worker-idle') {
    return { status: 'failed', summary: 'The Worker ended without a verified result.', nextStep: 'Review the failure before deciding whether to retry.' }
  }
  if (intent?.reason === 'environment-waiting' || intent?.reason === 'setup-failed') {
    return { status: 'blocked', summary: 'The execution environment is not ready.', nextStep: 'Resolve the execution blocker.' }
  }
  if (intent?.state === 'running') {
    return { status: 'running', summary: 'The Worker is executing this Ticket.', nextStep: 'Inspect the execution history or wait for the next update.' }
  }
  return { status: 'pending', summary: 'The Ticket is waiting for Worker execution.', nextStep: 'Wait for the assigned Worker to start.' }
}

function unknownMcpStatus(ticket: Work['ticket'] | undefined, call: WorkerMcpCall) {
  if (ticket?.constraint?.kind === 'stopped') {
    return { status: 'stopped',
      summary: `The Ticket is stopped; MCP request ${call.requestId} has no confirmed result.`,
      nextStep: 'Reconcile the original MCP request before resuming or retrying.' }
  }
  return { status: 'unknown', summary: `MCP request ${call.requestId} has no confirmed result.`,
    nextStep: 'Reconcile the original MCP request before retrying.' }
}

function observationNextStep(status: string) {
  if (status === 'success') return 'Review the verified result and evidence.'
  if (status === 'waiting') return 'Answer the current work question.'
  if (status === 'stopped') return 'Review the stop before resuming.'
  if (status === 'blocked') return 'Resolve the execution blocker.'
  if (status === 'unknown') return 'Reconcile the original work before retrying.'
  if (status === 'failed') return 'Review the failure before deciding whether to retry.'
  if (status === 'running') return 'Inspect the execution history or wait for the next update.'
  return 'Wait for the next durable work update.'
}

/** A read-only projection over durable Main work and its public native Session logs. */
export class WorkObservations {
  private readonly contexts: ContextObservations

  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly sessions: NativeSessions,
    private readonly attentions: Attentions) {
    this.contexts = new ContextObservations(storage, instanceId)
  }

  context(request: ContextObservationRequest, access: ContextObservationAccess = { readOnly: true }): Promise<ContextTurnPage> {
    return this.contexts.page(request, access, tx => this.contextTarget(tx, request))
  }

  contextEvidence(request: ContextObservationEvidenceRequest,
    access: ContextObservationAccess = { readOnly: true }): Promise<ContextObservationEvidencePage> {
    return this.contexts.evidence(request, access, tx => this.contextTarget(tx, request))
  }

  private async mainRanges(tx: AsyncTx, binding: MainBinding, conversationId: string, generation?: string) {
    let currentGeneration = binding.generation ?? 0
    const selected = generation === undefined ? undefined : Number(generation)
    if (generation !== undefined && (!/^(0|[1-9]\d*)$/u.test(generation) || Number(generation) > currentGeneration)) {
      throw new CoreError('NOT_FOUND', 'The selected Main generation is unavailable.')
    }
    const current = await tx.get<MainSessionLink>('main-session-link', binding.mainSessionId)
    const owned = (link: MainSessionLink, id: string) => link.sessionId === id && link.mainId === binding.mainId
      && link.conversationId === conversationId
    if (current && !owned(current, binding.mainSessionId)) throw new CoreError('NOT_FOUND', 'The selected Main Session is unavailable.')
    const ranges: ContextObservationRange[] = [{ sessionId: binding.mainSessionId, generation: currentGeneration, current: true }]
    const seen = new Set([binding.mainSessionId])
    const prefix = mainPrefix(conversationId)
    let sources: SourceRollover[] | undefined
    let legacy: MainSessionLink[] | undefined
    while (currentGeneration > (selected ?? 0)) {
      if (seen.size >= 1000) throw historyBudget()
      const successor = ranges.at(-1)!.sessionId
      const id = `main-session-rollover:${successor}`
      const transition = await tx.get<MainSessionRollover>('main-session-rollover', prefix + id)
      let previousGeneration = currentGeneration - 1
      let previousSessionId: string | undefined
      if (transition) {
        if (transition.id !== id || transition.mainId !== binding.mainId || transition.sessionId !== successor
          || transition.generation !== currentGeneration) break
        previousSessionId = transition.previousSessionId
      } else {
        // Source recoveries are keyed by handoff, not by the successor Session alone.
        if (!sources) {
          const rows = await mainHistoryRows<SourceRollover>(tx, 'main-source-rollover')
          sources = rows.map(entry => entry.value).filter(row => row.instanceId === tx.instanceId && row.mainId === binding.mainId)
        }
        const source = sources.find(row => row.sessionId === successor)
        if (source) {
          if (source.sessionGeneration !== currentGeneration || !Number.isSafeInteger(source.previousGeneration)
            || source.previousGeneration < 0 || source.previousGeneration >= currentGeneration) break
          previousGeneration = source.previousGeneration
          previousSessionId = source.previousSessionId
        } else {
          // A legacy link-only history needs a complete, unambiguous order to assign generations.
          if (!legacy) {
            const rows = await mainHistoryRows<MainSessionLink>(tx, 'main-session-link')
            legacy = rows.filter(({ id, value }) => owned(value, id) && !seen.has(id))
              .map(entry => entry.value).sort((a, b) => a.createdAt - b.createdAt)
            if (legacy.length !== currentGeneration || legacy.some((link, index, links) => link.createdAt === links[index - 1]?.createdAt)) break
          }
          previousSessionId = legacy[previousGeneration]?.sessionId
        }
      }
      if (!previousSessionId || seen.has(previousSessionId)) break
      const link = await tx.get<MainSessionLink>('main-session-link', previousSessionId)
      if (!link || !owned(link, previousSessionId)) break
      seen.add(previousSessionId)
      ranges.push({ sessionId: previousSessionId, generation: previousGeneration, current: false, successor,
        nextGeneration: String(currentGeneration), ...(link.readableThroughSeq === undefined ? {} : { endSeq: link.readableThroughSeq }) })
      currentGeneration = previousGeneration
    }
    if (selected === undefined) return ranges
    if (currentGeneration !== selected) throw new CoreError('NOT_FOUND', 'The selected Main generation is unavailable.')
    return ranges.slice(-1)
  }

  async contextTarget(tx: AsyncTx, request: ContextObservationRequest): Promise<ContextObservationTarget> {
    const conversationId = request.conversationId ?? 'main'
    const binding = await memoryMainIn(tx, conversationId)
    const { mainId } = binding
    if (request.observationId === undefined) {
      const command = await mainScopeCommand(tx, mainPrefix(conversationId), binding)
      return { role: 'main', mainId, ranges: await this.mainRanges(tx, binding, conversationId, request.generation),
        ...(command ? capabilityScope(command) : {}),
        reader: { role: 'main', conversationId, sessionId: binding.mainSessionId, generation: binding.generation } }
    }
    const address = decodeObservationId(request.observationId)
    const brief = await this.briefIn(tx, mainId, address)
    if (address.role === 'router') {
      if (binding.routerSessionId !== brief.routerSessionId) throw new CoreError('NOT_FOUND', 'The selected Router is unavailable.')
      const state = await tx.get<WorkRouterSessionState>('work-router-state', brief.routerSessionId)
      const { turns } = await this.routerRanges(tx, brief)
      const ranges: ContextObservationRange[] = []
      for (const turn of turns.reverse()) {
        if (turn.startSeq === undefined || turn.endSeq === undefined || turn.status === 'pending'
          || request.generation !== undefined && String(turn.generation) !== request.generation) continue
        const current = state ? state.sessionId === turn.sessionId && state.generation === turn.generation
          : turn.sessionId === brief.routerSessionId
        ranges.push({ sessionId: turn.sessionId, current, startSeq: turn.startSeq, endSeq: turn.endSeq,
          ...(turn.generation === undefined ? {} : { generation: turn.generation }),
          ...(turn.handoffReason ? { handoff: { reason: turn.handoffReason,
            ...(turn.generation === undefined || current ? {} : { generation: String(turn.generation + 1) }) } } : {}) })
      }
      if (request.generation !== undefined && !ranges.length) throw new CoreError('NOT_FOUND', 'The selected Router generation is unavailable.')
      return { role: 'router', mainId, workBriefId: brief.id, ranges, ...await routerScope(tx, brief),
        ...(state ? { reader: { role: 'router', routerSessionId: brief.routerSessionId, workBriefId: brief.id,
          sessionId: state.sessionId, generation: state.generation } } : {}) }
    }
    const { ticketId, item } = await this.workerIn(tx, address, brief)
    const assignments = await this.assignments(tx, ticketId)
    const head = await tx.get<Assignment>('assignment', ticketId)
    const generation = request.generation ?? head?.generation ?? assignments.at(-1)?.generation
    const index = assignments.findIndex(item => item.generation === generation)
    const selected = assignments[index]
    if (!selected) throw new CoreError('NOT_FOUND', 'The requested work observation generation is unavailable.')
    const next = assignments[index + 1]
    const current = head?.id === selected.id && head.generation === selected.generation
    const endSeq = selected.sessionEndSeq ?? (next?.sessionId === selected.sessionId && next.sessionStartSeq !== undefined
      ? next.sessionStartSeq - 1 : undefined)
    return { role: 'worker', mainId, ticketId, workBriefId: brief.id, workItemId: item.id, assignment: selected,
      ...capabilityScope(brief, head),
      ranges: [{ sessionId: selected.sessionId, generation: selected.generation, current,
        ...(selected.sessionStartSeq === undefined ? {} : { startSeq: selected.sessionStartSeq }),
        ...(endSeq === undefined ? {} : { endSeq }), ...(next ? { successor: next.sessionId, nextGeneration: next.generation } : {}) }],
      ...(current ? { reader: { role: 'worker', ticketId, assignmentId: selected.id, sessionId: selected.sessionId,
        generation: selected.generation } } : {}) }
  }

  async list(mainId: string, options: { limit?: number; after?: string; query?: string } = {}): Promise<WorkObservationPage> {
    identifier(mainId, 'mainId')
    const limit = options.limit ?? 30
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new CoreError('INVALID_INPUT', 'Work activity needs a bounded page.')
    const query = bounded(options.query ?? '', 'Work activity search', 256).toLocaleLowerCase()
    const fingerprint = createHash('sha256').update(JSON.stringify(['work-observation-list-v1', this.instanceId, mainId, query])).digest('hex')
    const cursor = decodeCursor(options.after)
    if (cursor && cursor.fingerprint !== fingerprint) throw new CoreError('INVALID_INPUT', 'The work activity cursor belongs to another search.')
    const items = (await this.storage.transaction(this.instanceId, transaction => this.listIn(transaction, mainId)))
      .map(item => ({ ...item, title: redact(item.title), summary: redact(item.summary), nextStep: redact(item.nextStep) }))
    const matching = items.filter(item => !query || [
      item.role, item.title, item.status, item.summary, item.nextStep, item.ticketId ?? '',
      item.workBriefId, item.workItemId ?? '', item.generation ?? '',
    ].join('\n').toLocaleLowerCase().includes(query))
      .sort(comparison)
      .filter(item => !cursor || comparison(item, cursor) > 0)
    const page = matching.slice(0, limit)
    const last = page.at(-1)
    return { items: page, ...(matching.length > limit && last
      ? { cursor: encodeCursor({ version: 1, fingerprint, createdAt: last.createdAt, id: last.id }) } : {}) }
  }

  async read(mainId: string, request: { observationId: string; generation?: string; after?: number; limit?: number }): Promise<WorkObservationHistory> {
    identifier(mainId, 'mainId')
    const after = request.after
    const limit = request.limit ?? 50
    if (after !== undefined && (!Number.isSafeInteger(after) || after < 0) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new CoreError('INVALID_INPUT', 'Work observation history needs a bounded page and non-negative cursor.')
    }
    const address = decodeObservationId(request.observationId)
    const resolved = await this.storage.transaction(this.instanceId,
      transaction => this.readFacts(transaction, mainId, address, request.generation))
    const { ranges, sessionExpectedToExist, ...facts } = resolved
    const history = await this.readSession(facts.sessionId, ranges, sessionExpectedToExist, after, limit)
    return { id: observationId(address), ...facts, title: redact(facts.title), summary: redact(facts.summary), nextStep: redact(facts.nextStep),
      facts: facts.facts.map(fact => ({ ...fact, value: redact(fact.value), label: redact(fact.label) })),
      historyStatus: history.historyStatus, events: history.events,
      ...(history.next === undefined ? {} : { next: history.next }), hasMore: history.hasMore }
  }

  async detail(mainId: string, request: { observationId: string; generation?: string; detailId: string;
    offset?: number; limit?: number }): Promise<WorkObservationDetailPage> {
    identifier(mainId, 'mainId')
    const offset = request.offset ?? 0
    const limit = request.limit ?? 8192
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 16384) {
      throw new CoreError('INVALID_INPUT', 'Work detail needs a bounded page and non-negative offset.')
    }
    const address = decodeObservationId(request.observationId)
    const locator = decodeDetailId(request.detailId)
    const resolved = await this.storage.transaction(this.instanceId,
      transaction => this.readFacts(transaction, mainId, address, request.generation))
    let label = 'Work detail'
    let text: string
    if (locator.kind === 'event') {
      if (resolved.role !== 'router' && locator.sessionId !== resolved.sessionId
        || !this.inRanges(locator.seq, resolved.ranges, locator.sessionId)) {
        throw new CoreError('NOT_FOUND', 'The requested work detail is unavailable.')
      }
      let raw: unknown
      try {
        const events = await this.sessions.readSessionEvents(locator.sessionId, locator.seq)
        if (events && !protectedResults(events).has(locator.seq)) raw = events.find(event => Number(event.seq) === locator.seq)
      } catch (error) {
        if (error instanceof CoreError && error.code === 'NOT_FOUND') {
          throw new CoreError('NOT_FOUND', 'The requested Session detail is missing.')
        }
        throw error
      }
      const event = raw as { type?: unknown; data?: Record<string, unknown> } | undefined
      const message = event?.data?.message as { content?: unknown } | undefined
      if (event?.type === 'tool/result') {
        text = redact(messageText(message?.content)).trim()
        label = 'Tool output'
      } else if (event?.type === 'assistant/message') {
        text = redact(messageReasoning(message?.content)).trim()
        label = 'Thinking process'
      } else text = ''
      if (!text) throw new CoreError('NOT_FOUND', 'The requested work detail is unavailable.')
    } else {
      if (address.role !== 'worker' || resolved.role !== 'worker' || locator.ticketId !== resolved.ticketId
        || !resolved.generations.some(item => item.generation === resolved.generation && item.assignmentId === locator.assignmentId)) {
        throw new CoreError('NOT_FOUND', 'The requested work detail is unavailable.')
      }
      const report = (await this.storage.transaction(this.instanceId,
        transaction => this.reports(transaction, locator.ticketId)))
        .find(candidate => candidate.id === locator.reportId && candidate.assignmentId === locator.assignmentId)
      if (!report) throw new CoreError('NOT_FOUND', 'The requested work detail is unavailable.')
      if (locator.source === 'result') {
        label = 'Result'
        text = redact(report.result)
      } else if (locator.source === 'evidence') {
        label = 'Evidence'
        text = redact(report.evidence)
      } else {
        const toolFact = locator.index === undefined ? undefined : report.toolFacts[locator.index]
        if (!toolFact || protectedObservationTool(toolFact.tool)) throw new CoreError('NOT_FOUND', 'The requested work detail is unavailable.')
        label = `Tool fact: ${redact(toolFact.tool)}`
        text = redact(JSON.stringify({ outcome: toolFact.outcome, output: toolFact.output }, null, 2))
      }
    }
    const end = Math.min(text.length, offset + limit)
    return { detailId: request.detailId, label, text: text.slice(offset, end), bytes: Buffer.byteLength(text),
      ...(end < text.length ? { next: end } : {}), hasMore: end < text.length }
  }

  private async listIn(transaction: AsyncTx, mainId: string) {
    const briefs: MainWorkBrief[] = []
    let after: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<MainWorkBrief>('work-brief', { limit: 100, ...(after === undefined ? {} : { after }) })
      briefs.push(...page.items.map(item => item.value).filter(brief => brief.mainId === mainId && brief.instanceId === this.instanceId))
      if (!page.cursor) break
      after = page.cursor
      if (pageCount === 9) throw new CoreError('WORK_OBSERVATION_BUDGET', 'The work activity index exceeds its 1000-brief budget.')
    }
    const items: WorkObservationItem[] = []
    for (const brief of briefs) {
      const split = await transaction.get<WorkSplit>('work-split', brief.id)
      const receipt = await transaction.get<MainWorkReceipt>('work-receipt', brief.id)
      const itemReceipts = split ? await Promise.all(split.itemIds.map(id => transaction.get<MainWorkReceipt>('work-receipt', id))) : []
      const routerStatus = itemReceipts.some(value => value?.status === 'rejected') ? 'rejected'
        : itemReceipts.some(value => value?.status === 'routing') ? 'routing'
          : receipt?.status ?? 'routing'
      items.push({
        id: observationId({ version: 1, role: 'router', workBriefId: brief.id }),
        role: 'router',
        workBriefId: brief.id,
        title: brief.goal,
        status: routerStatus,
        summary: split ? 'Router is coordinating the durable work plan.' : 'Router is deciding the work plan.',
        nextStep: receipt?.nextStep ?? 'Wait for Router to establish the durable work plan.',
        sessionId: brief.routerSessionId,
        current: true,
        createdAt: brief.createdAt,
        updatedAt: brief.createdAt,
      })
      if (!split) continue
      const workItems = await Promise.all(split.itemIds.map(id => transaction.get<MainWorkItem>('work-item', id)))
      for (const item of workItems.filter((value): value is MainWorkItem => !!value)) {
        const itemReceipt = await transaction.get<MainWorkReceipt>('work-receipt', item.id)
        const index = await transaction.get<{ ticketId: string }>('work-item-ticket', item.id)
        const ticketId = itemReceipt?.ticketId ?? index?.ticketId
        if (item.workBriefId !== brief.id || itemReceipt?.status !== 'accepted' || !ticketId || index && index.ticketId !== ticketId) continue
        const ticket = await transaction.get<Work['ticket']>('ticket', ticketId)
        if (!ticket || ticket.instanceId !== this.instanceId || ticket.id !== ticketId) continue
        const assignments = await this.assignments(transaction, ticketId)
        const currentAssignment = await transaction.get<Assignment>('assignment', ticketId)
        const generation = currentAssignment?.generation ?? assignments.at(-1)?.generation
        const sessionId = currentAssignment?.sessionId ?? assignments.at(-1)?.sessionId
        if (!generation || !sessionId) continue
        const intent = await transaction.get<Work['intent']>('intent', ticketId)
        const update = await transaction.get<MainWorkUpdate>('work-update-head', item.id)
        const outcome = await transaction.get<MainWorkOutcome>('work-outcome', item.id)
        const report = await transaction.get<ReadyReport>('report', ticketId)
        const mcpUnknown = await mcpBlockIn(transaction, ticketId)
        const latestAssignment = currentAssignment ?? assignments.at(-1)
        const currentUpdate = update && latestAssignment && update.createdAt >= latestAssignment.createdAt ? update : undefined
        const currentOutcome = outcome && report && report.assignmentId === latestAssignment?.id && outcome.reportId === report.id
          ? outcome : undefined
        const state = mcpUnknown ? unknownMcpStatus(ticket, mcpUnknown)
          : workerStatus(ticket, intent, currentUpdate, currentOutcome)
        items.push({
          id: observationId({ version: 1, role: 'worker', workBriefId: brief.id, workItemId: item.id, ticketId }),
          role: 'worker',
          workBriefId: brief.id,
          workItemId: item.id,
          ticketId,
          title: item.goal,
          ...state,
          ...(sessionId ? { sessionId } : {}),
          ...(generation ? { generation } : {}),
          current: !!currentAssignment,
          createdAt: item.createdAt,
          updatedAt: Math.max(item.createdAt, update?.createdAt ?? 0, outcome?.updatedAt ?? 0, currentAssignment?.createdAt ?? 0,
            assignments.at(-1)?.createdAt ?? 0),
        })
      }
    }
    return items
  }

  private async briefIn(transaction: AsyncTx, mainId: string, address: ObservationAddress) {
    const brief = await transaction.get<MainWorkBrief>('work-brief', address.workBriefId)
    if (!brief || brief.id !== address.workBriefId || brief.instanceId !== this.instanceId || brief.mainId !== mainId) {
      throw new CoreError('NOT_FOUND', 'The requested work observation is unavailable.')
    }
    return brief
  }

  private async workerIn(transaction: AsyncTx, address: ObservationAddress, brief: MainWorkBrief) {
    if (!address.workItemId || !address.ticketId) throw new CoreError('NOT_FOUND', 'The requested work observation is unavailable.')
    const item = await transaction.get<MainWorkItem>('work-item', address.workItemId)
    const receipt = await transaction.get<MainWorkReceipt>('work-receipt', address.workItemId)
    const index = await transaction.get<{ ticketId: string; workBriefId?: string }>('work-item-ticket', address.workItemId)
    const ticketId = receipt?.ticketId ?? index?.ticketId
    if (!item || item.id !== address.workItemId || item.workBriefId !== brief.id || receipt?.status !== 'accepted'
      || ticketId !== address.ticketId || index && index.ticketId !== ticketId || index?.workBriefId && index.workBriefId !== brief.id) {
      throw new CoreError('NOT_FOUND', 'The requested work observation is unavailable.')
    }
    const ticket = await transaction.get<Work['ticket']>('ticket', ticketId)
    const trigger = ticket ? await transaction.get<Work['trigger']>('trigger', ticket.triggerId) : undefined
    if (!ticket || !trigger || ticket.instanceId !== this.instanceId || ticket.id !== ticketId) {
      throw new CoreError('NOT_FOUND', 'The requested work observation is unavailable.')
    }
    return { ticket, ticketId, item }
  }

  private async readFacts(transaction: AsyncTx, mainId: string, address: ObservationAddress, requestedGeneration?: string) {
    const brief = await this.briefIn(transaction, mainId, address)
    if (address.role === 'router') {
      if (address.workItemId !== undefined || address.ticketId !== undefined) throw new CoreError('NOT_FOUND', 'The requested work observation is unavailable.')
      const split = await transaction.get<WorkSplit>('work-split', brief.id)
      const receipts = split ? await Promise.all(split.itemIds.map(id => transaction.get<MainWorkReceipt>('work-receipt', id))) : []
      const status = receipts.some(value => value?.status === 'rejected') ? 'rejected'
        : receipts.some(value => value?.status === 'routing') ? 'routing' : receipts.length && receipts.every(value => value?.status === 'accepted')
          ? 'accepted' : 'routing'
      const { ranges, turns } = await this.routerRanges(transaction, brief)
      const plan: string[] = []
      const messages = [roleMessage(brief.id, 'main', 'router', brief.goal, brief.createdAt)]
      if (split) {
        for (const [position, itemId] of split.itemIds.entries()) {
          const item = await transaction.get<MainWorkItem>('work-item', itemId)
          const receipt = await transaction.get<MainWorkReceipt>('work-receipt', itemId)
          const ticket = await transaction.get<{ ticketId: string }>('work-item-ticket', itemId)
          if (item) plan.push(`${position + 1}. ${summary(item.goal, 192)} — ${receipt?.status ?? 'routing'}${ticket?.ticketId ? ` (${ticket.ticketId})` : ''}`)
          if (item && receipt?.status === 'accepted') {
            messages.push(roleMessage(`assigned:${itemId}`, 'router', 'worker', item.goal, receipt.createdAt))
            const report = receipt.ticketId ? await transaction.get<ReadyReport>('report', receipt.ticketId) : undefined
            if (report) messages.push(roleMessage(report.id, 'worker', 'router', report.result, report.createdAt))
            const outcome = await transaction.get<MainWorkOutcome>('work-outcome', itemId)
            if (outcome) messages.push(roleMessage(`outcome:${itemId}`, 'router', 'main', outcome.summary, outcome.updatedAt))
          } else if (receipt?.reason) messages.push(roleMessage(`receipt:${itemId}`, 'router', 'main', receipt.reason, receipt.createdAt))
        }
      }
      const conflictHead = await transaction.get<{ conflictId: string }>('work-plan-conflict-head', brief.id)
      const conflict = conflictHead
        ? await transaction.get<MainWorkPlanConflict>('work-plan-conflict', conflictHead.conflictId) : undefined
      const routerRevision = turns.at(-1)?.configurationRevision
      const facts = [
        { label: 'Role', value: 'Router' },
        { label: 'Work brief', value: brief.id },
        { label: 'Session', value: brief.routerSessionId },
        { label: 'Configuration revision', value: routerRevision === undefined ? 'unknown' : String(routerRevision) },
        { label: 'Receipt', value: status },
        { label: 'Goal', value: summary(brief.goal) },
        { label: 'Constraints', value: summary(brief.constraints) },
        { label: 'Acceptance criteria', value: summary(brief.acceptanceCriteria) },
        ...(turns.length ? [{ label: 'Router turns', value: summary(turns.map(turn =>
          `${turn.phase}@v${turn.configurationRevision ?? '?'}: ${turn.status}, steps ${turn.stepCount ?? 0}/${turn.budget}${turn.errorCode ? `, ${turn.errorCode}` : ''}`).join('\n'), 2048) }] : []),
        ...(plan.length ? [{ label: 'Decomposition', value: summary(plan.join('\n'), 2048) }] : []),
        ...(conflict ? [{ label: 'Conflict', value: summary(conflict.message, 1024) }] : []),
      ]
      return {
        role: 'router' as const,
        workBriefId: brief.id,
        title: brief.goal,
        status,
        summary: split ? 'Router is coordinating the durable work plan.' : 'Router has not established a durable work plan.',
        nextStep: status === 'routing' ? 'Wait for Router to establish the remaining durable work.' : 'Review the independent Worker activity.',
        sessionId: brief.routerSessionId,
        current: true,
        facts,
        messages,
        generations: [],
        ranges,
        sessionExpectedToExist: turns.some(turn => turn.status !== 'pending' || turn.startSeq !== undefined || turn.endSeq !== undefined),
      }
    }
    const { ticket, ticketId, item } = await this.workerIn(transaction, address, brief)
    const selection = await loadExecutionSelection(transaction, ticketId)
    const assignments = await this.assignments(transaction, ticketId)
    const currentAssignment = await transaction.get<Assignment>('assignment', ticketId)
    const selected = typeof requestedGeneration === 'string'
      ? assignments.find(assignment => assignment.generation === requestedGeneration) : undefined
    if (!selected) throw new CoreError('NOT_FOUND', 'The requested work observation generation is unavailable.')
    const current = currentAssignment?.generation === selected.generation
    const intent = await transaction.get<Work['intent']>('intent', ticketId)
    const update = await transaction.get<MainWorkUpdate>('work-update-head', item.id)
    const outcome = await transaction.get<MainWorkOutcome>('work-outcome', item.id)
    const reports = await this.reports(transaction, ticketId)
    const assignmentReports = reports.filter(candidate => candidate.assignmentId === selected.id).sort((left, right) => left.createdAt - right.createdAt)
    const report = assignmentReports.at(-1)
    const currentReport = await transaction.get<ReadyReport>('report', ticketId)
    const mcpUnknown = await mcpBlockIn(transaction, ticketId)
    const mcpCalls = await this.mcpCalls(transaction, ticketId, selected.id)
    const mcpDenials = await this.mcpDenials(transaction, ticketId, selected.id)
    const ticketQuestions = await this.attentions.history(transaction, ticketId)
    const questions = ticketQuestions.filter(question => question.assignmentId === selected.id)
    const attention = questions.at(-1)
    const stopHead = await transaction.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
    const stop = stopHead ? await transaction.get<{ state?: string; reason?: string; pendingDeviceConfirmation?: boolean;
      cancellationConfirmedAt?: number }>('stop-state', stopHead.stopId) : undefined
    const currentUpdate = update && update.createdAt >= selected.createdAt ? update : undefined
    const currentOutcome = outcome && currentReport?.assignmentId === selected.id && outcome.reportId === currentReport.id ? outcome : undefined
    const state = current && mcpUnknown
      ? unknownMcpStatus(ticket, mcpUnknown)
      : current ? workerStatus(ticket, intent, currentUpdate, currentOutcome)
      : { status: selected.state, summary: 'This Assignment generation is retained in history.',
        nextStep: 'Return to the current generation for the next executable step.' }
    const selectedIndex = assignments.findIndex(assignment => assignment.id === selected.id)
    const nextGeneration = assignments[selectedIndex + 1]
    const messages = [roleMessage(selected.id, 'router', 'worker', item.goal, selected.createdAt)]
    for (const question of questions) {
      messages.push(roleMessage(question.id, 'worker', 'main', question.question, question.createdAt))
      if (question.answerText) messages.push(roleMessage(`answer:${question.id}`, 'main', 'worker', question.answerText, question.answeredAt ?? question.createdAt))
    }
    for (const ready of assignmentReports) messages.push(roleMessage(ready.id, 'worker', 'router', ready.result, ready.createdAt))
    const endSeq = selected.sessionEndSeq ?? (nextGeneration?.sessionId === selected.sessionId && nextGeneration.sessionStartSeq !== undefined
      ? nextGeneration.sessionStartSeq - 1 : undefined)
    const range: WorkObservationRange = {
      ...(selected.sessionStartSeq === undefined ? {} : { startSeq: selected.sessionStartSeq }),
      ...(endSeq === undefined ? {} : { endSeq }),
      startTime: selected.createdAt,
      ...(nextGeneration ? { endTime: nextGeneration.createdAt } : {}),
    }
    const generations = assignments.map(assignment => ({
      assignmentId: assignment.id,
      generation: assignment.generation,
      sessionId: assignment.sessionId,
      state: assignment.state,
      ...(assignment.configurationRevision === undefined ? {} : { configurationRevision: assignment.configurationRevision }),
      current: currentAssignment?.generation === assignment.generation,
      createdAt: assignment.createdAt,
    }))
    return {
      role: 'worker' as const,
      workBriefId: brief.id,
      workItemId: item.id,
      ticketId,
      title: item.goal,
      ...state,
      sessionId: selected.sessionId,
      generation: selected.generation,
      current,
      messages,
      facts: [
        { label: 'Role', value: 'Worker' },
        { label: 'Work item', value: item.id },
        { label: 'Ticket', value: ticketId },
        { label: 'Mandate', value: ticket.mandateId },
        { label: 'Session', value: selected.sessionId },
        { label: 'Generation', value: selected.generation },
        { label: 'Configuration revision', value: selected.configurationRevision === undefined
          ? 'unknown' : String(selected.configurationRevision) },
        { label: 'Generation state', value: current ? 'Current' : 'Historical' },
        { label: 'Environment', value: selected.environment?.id ?? 'unknown' },
        { label: 'Execution target', value: brief.target ?? selection?.target ?? 'local-only' },
        { label: 'Required capabilities', value: brief.capabilities?.join(', ') || 'none' },
        ...(selection ? [
          { label: 'Selection source', value: selection.source },
          { label: 'Selection status', value: selection.status },
          ...(selection.reason ? [{ label: 'Selection reason', value: summary(selection.reason) }] : []),
          ...selection.candidates.map(candidate => ({ label: 'Execution candidate', value: summary(
            `${candidate.id} (${candidate.kind}): ${candidate.eligible ? 'eligible' : 'blocked'}${candidate.reasons.length ? `; ${candidate.reasons.join('; ')}` : ''}`,
            2048) })),
        ] : []),
        ...mcpCalls.items.map(call => ({ label: 'MCP request', value: [
          `${call.state === 'confirmed' ? `confirmed ${call.outcome ?? 'unknown'}` : 'unknown'} · ${call.serverName}/${call.toolName}`,
          `original request ${call.requestId}`, `input SHA-256 ${call.inputSha256}`,
          `started ${new Date(call.startedAt).toISOString()}`,
          ...(call.settledAt ? [`settled ${new Date(call.settledAt).toISOString()}`] : []),
          ...(call.code ? [`code ${call.code}`] : []),
        ].join(' · ') })),
        ...mcpDenials.items.map(denial => ({ label: 'MCP state', value: [
          `not dispatched · ${denial.serverName}/${denial.toolName}`, `code ${denial.code}`,
          `denied ${new Date(denial.deniedAt).toISOString()}`,
        ].join(' · ') })),
        ...(mcpUnknown && mcpUnknown.assignmentId === selected.id && !mcpCalls.items.some(call => call.id === mcpUnknown.id)
          ? [{ label: 'MCP request', value: `unknown · ${mcpUnknown.serverName}/${mcpUnknown.toolName} · original request ${mcpUnknown.requestId} · input SHA-256 ${mcpUnknown.inputSha256}` }]
          : []),
        ...(mcpCalls.truncated ? [{ label: 'MCP history', value: 'The 1000-record scan limit was reached; later MCP requests may be omitted.' }] : []),
        ...(mcpDenials.truncated ? [{ label: 'MCP history', value: 'The 1000-record scan limit was reached; later MCP denials may be omitted.' }] : []),
        ...(selected.environment?.deviceId ? [{ label: 'Device', value: selected.environment.deviceId }] : []),
        ...(selected.environment?.root ? [{ label: 'Directory', value: selected.environment.root }] : []),
        { label: 'Goal', value: summary(item.goal) },
        { label: 'Constraints', value: summary(item.constraints) },
        { label: 'Acceptance criteria', value: summary(item.acceptanceCriteria) },
        ...(intent?.failure && current ? [{ label: 'Failure', value: summary(intent.failure.message, 1024) }] : []),
        ...(currentUpdate ? [{ label: 'Last Main fact', value: summary(currentUpdate.summary) }] : []),
        ...(attention ? [{ label: `Attention v${attention.sequence}`, value: summary([
          attention.status, attention.question, attention.options.length ? `Options: ${attention.options.join(' / ')}` : '',
          attention.answeredBy ? `Answered by: ${attention.answeredBy}` : '', attention.answerText ? `Answer: ${attention.answerText}` : '',
        ].filter(Boolean).join('\n')) }] : []),
        ...(stop ? [{ label: 'Stop', value: [stop.state ?? 'unknown', stop.pendingDeviceConfirmation ? 'device confirmation pending' : '',
          stop.cancellationConfirmedAt ? 'cancellation confirmed' : '', stop.reason ?? ''].filter(Boolean).join(' · ') }] : []),
        ...(report ? [
          detailFact('Result', report.result, { version: 1, kind: 'report', ticketId, reportId: report.id,
            assignmentId: selected.id, source: 'result' }),
          detailFact('Evidence', report.evidence, { version: 1, kind: 'report', ticketId, reportId: report.id,
            assignmentId: selected.id, source: 'evidence' }),
          { label: 'Artifacts', value: summary(report.artifacts.map(artifact =>
            `${artifact.path} (${artifact.bytes} bytes, sha256:${artifact.sha256.slice(0, 16)}…)`).join('\n'), 2048) },
          ...report.toolFacts.map((toolFact, index) => detailFact(`Tool fact ${index + 1}: ${toolFact.tool}`,
            protectedObservationTool(toolFact.tool) ? toolFact.outcome : JSON.stringify({ outcome: toolFact.outcome, output: toolFact.output }, null, 2),
            { version: 1, kind: 'report', ticketId, reportId: report.id, assignmentId: selected.id, source: 'tool', index })),
        ] : []),
      ],
      generations,
      ranges: [range],
      sessionExpectedToExist: selected.state !== 'pending' || selected.sessionStartSeq !== undefined
        || selected.sessionEndSeq !== undefined || !!report,
    }
  }

  private async routerRanges(transaction: AsyncTx, brief: MainWorkBrief) {
    const prefix = `${JSON.stringify(['work-router-turn', brief.id])}:`
    const turns: WorkRouterTurn[] = []
    let after = prefix
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<WorkRouterTurn>('work-router-turn', { limit: 100, after })
      for (const entry of page.items) {
        if (!entry.id.startsWith(prefix)) break
        if (entry.value.workBriefId === brief.id && (!entry.value.routerSessionId || entry.value.routerSessionId === brief.routerSessionId)) {
          turns.push(entry.value)
        }
      }
      if (!page.cursor || !page.cursor.startsWith(prefix)) break
      after = page.cursor
      if (pageCount === 9) throw new CoreError('ROUTER_OBSERVATION_BUDGET', 'Router observation history exceeds its 1000-turn budget.')
    }
    const ordered = turns.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    if (ordered.length) return {
      turns: ordered,
      ranges: ordered.map(turn => ({
        sessionId: turn.sessionId,
        ...(turn.startSeq === undefined ? {} : { startSeq: turn.startSeq }),
        ...(turn.endSeq === undefined ? {} : { endSeq: turn.endSeq }),
        startTime: turn.createdAt,
        ...(turn.status === 'pending' ? {} : { endTime: turn.updatedAt }),
      })),
    }

    const next = await this.nextRouterBrief(transaction, brief)
    return { turns: [], ranges: [{ startTime: brief.createdAt, ...(next ? { endTime: next.createdAt } : {}) }] }
  }

  private async nextRouterBrief(transaction: AsyncTx, brief: MainWorkBrief) {
    let next: MainWorkBrief | undefined
    let after: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<MainWorkBrief>('work-brief', { limit: 100, ...(after === undefined ? {} : { after }) })
      for (const item of page.items) {
        const candidate = item.value
        if (candidate.id === brief.id || candidate.routerSessionId !== brief.routerSessionId || candidate.createdAt <= brief.createdAt) continue
        if (!next || candidate.createdAt < next.createdAt) next = candidate
      }
      if (!page.cursor) break
      after = page.cursor
      if (pageCount === 9) throw new CoreError('WORK_OBSERVATION_BUDGET', 'The Router attribution scan exceeds its 1000-brief budget.')
    }
    return next
  }

  private async reports(transaction: AsyncTx, ticketId: string) {
    const prefix = `${JSON.stringify(['report-history', ticketId])}:`
    const reports = new Map<string, ReadyReport>()
    const current = await transaction.get<ReadyReport>('report', ticketId)
    if (current) reports.set(current.id, current)
    let after = prefix
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<ReadyReport>('report-history', { limit: 100, after })
      for (const entry of page.items) {
        if (!entry.id.startsWith(prefix)) break
        reports.set(entry.value.id, entry.value)
      }
      if (!page.cursor || !page.cursor.startsWith(prefix)) break
      after = page.cursor
      if (pageCount === 9) throw new CoreError('REPORT_BUDGET', 'The observation report history exceeds its 1000-record budget.')
    }
    return [...reports.values()]
  }

  private async mcpDenials(transaction: AsyncTx, ticketId: string, assignmentId: string) {
    const denials: WorkerMcpDenial[] = []
    let after: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await mcpDenialPageIn(transaction, ticketId, after)
      denials.push(...page.items.filter(denial => denial.assignmentId === assignmentId))
      if (!page.cursor) return { items: denials.sort((a, b) => a.deniedAt - b.deniedAt || a.id.localeCompare(b.id)), truncated: false }
      after = page.cursor
    }
    return { items: denials.sort((a, b) => a.deniedAt - b.deniedAt || a.id.localeCompare(b.id)), truncated: true }
  }

  private async mcpCalls(transaction: AsyncTx, ticketId: string, assignmentId: string) {
    const calls: WorkerMcpCall[] = []
    let after: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await mcpCallPageIn(transaction, ticketId, after)
      calls.push(...page.items.filter(call => call.assignmentId === assignmentId))
      if (!page.cursor) return { items: calls.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id)), truncated: false }
      after = page.cursor
    }
    return { items: calls.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id)), truncated: true }
  }

  private async assignments(transaction: AsyncTx, ticketId: string) {
    const prefix = `${JSON.stringify(['assignment-history', ticketId])}:`
    const records = new Map<string, Assignment>()
    let after = prefix
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<Assignment>('assignment-history', { limit: 100, after })
      for (const entry of page.items) {
        if (!entry.id.startsWith(prefix)) break
        if (entry.value.ticketId === ticketId) records.set(entry.value.id, entry.value)
      }
      if (!page.cursor || !page.cursor.startsWith(prefix)) break
      after = page.cursor
      if (pageCount === 9) throw new CoreError('ASSIGNMENT_BUDGET', 'The observation Assignment history exceeds its 1000-record budget.')
    }
    return [...records.values()].sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  private async readSession(sessionId: string | undefined, ranges: WorkObservationRange[], sessionExpectedToExist: boolean,
    after: number | undefined, limit: number) {
    if (!sessionId) return { historyStatus: 'not-started' as const, events: [] as WorkObservationEvent[], next: after, hasMore: false }
    if (ranges.some(range => range.sessionId !== undefined)) {
      const grouped = new Map<string, WorkObservationRange[]>()
      for (const range of ranges) {
        const owner = range.sessionId ?? sessionId
        const current = grouped.get(owner) ?? []
        current.push(range)
        grouped.set(owner, current)
      }
      const orderedEvents: { order: number; seq: number; event: WorkObservationEvent }[] = []
      let missing = false
      for (const [owner, ownerRanges] of grouped) {
        const history = await this.sessions.readSessionEvents(owner)
        if (!history) { missing = true; continue }
        const hidden = protectedResults(history)
        for (const rawEvent of history) {
          const raw = rawEvent as unknown as { seq?: unknown; time?: unknown }
          const seq = Number(raw.seq)
          const time = Number(raw.time)
          const range = ownerRanges.find(candidate => candidate.startSeq !== undefined || candidate.endSeq !== undefined
            ? (candidate.startSeq === undefined || seq >= candidate.startSeq) && (candidate.endSeq === undefined || seq <= candidate.endSeq)
            : Number.isFinite(time) && time >= candidate.startTime && (candidate.endTime === undefined || time < candidate.endTime))
          if (!range) continue
          const event = projectEvent(rawEvent, owner, hidden)
          if (event) orderedEvents.push({ order: range.startTime, seq, event })
        }
      }
      orderedEvents.sort((left, right) => left.order - right.order || left.seq - right.seq)
      const offset = after === undefined ? 0 : Math.max(0, after + 1)
      const page = orderedEvents.slice(offset, offset + limit)
      const next = page.length ? offset + page.length - 1 : after
      return { historyStatus: orderedEvents.length || !missing ? 'available' as const
        : sessionExpectedToExist ? 'missing' as const : 'not-started' as const,
        events: page.map(entry => entry.event), next, hasMore: offset + page.length < orderedEvents.length }
    }
    const events: WorkObservationEvent[] = []
    const orderedRanges = ranges.sort((left, right) => left.startTime - right.startTime || (left.startSeq ?? Infinity) - (right.startSeq ?? Infinity))
    const firstStart = orderedRanges.find(range => range.startSeq !== undefined)?.startSeq
    const rawAfter = after ?? (firstStart === undefined || firstStart === 0 ? undefined : firstStart - 1)
    let next = after
    const history = await this.sessions.readSessionEvents(sessionId)
    if (!history) return { historyStatus: sessionExpectedToExist ? 'missing' as const : 'not-started' as const,
      events: [], next: after, hasMore: false }
    const hidden = protectedResults(history)
    let scanned = 0
    for (const raw of history) {
      const seq = Number(raw.seq)
      if (rawAfter !== undefined && seq <= rawAfter) continue
      if (events.length === limit || scanned++ === 1000) {
        return { historyStatus: 'available' as const, events, next, hasMore: true }
      }
      next = seq
      const time = Number(raw.time)
      const inRange = orderedRanges.some(range => range.startSeq !== undefined || range.endSeq !== undefined
        ? (range.startSeq === undefined || seq >= range.startSeq) && (range.endSeq === undefined || seq <= range.endSeq)
        : Number.isFinite(time) && time >= range.startTime && (range.endTime === undefined || time < range.endTime))
      if (!inRange) continue
      const event = projectEvent(raw, sessionId, hidden)
      if (event) events.push(event)
    }
    return { historyStatus: 'available' as const, events, next, hasMore: false }
  }

  private inRanges(seq: number, ranges: WorkObservationRange[], sessionId?: string) {
    return ranges.some(range => range.startSeq !== undefined || range.endSeq !== undefined
      ? (range.sessionId === undefined || sessionId === undefined || range.sessionId === sessionId)
        && (range.startSeq === undefined || seq >= range.startSeq) && (range.endSeq === undefined || seq <= range.endSeq)
      : false)
  }
}
