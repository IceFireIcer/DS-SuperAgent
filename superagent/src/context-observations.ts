import { createHash } from 'node:crypto'
import { isCapabilityResult } from './capability-lifecycle.js'
import { commandTransaction } from './commands.js'
import { ContextEvidence, contextOffset, contextPage, contextPageLimit,
  type ContextEvidenceAuthorization, type ContextEvidenceScope } from './context-evidence.js'
import { isRecallTool } from './context-recall.js'
import type { ContextPressure, ContextWeights, ContextWindowPlan } from './context-window.js'
import type { Assignment } from './execution.js'
import { CoreError, identifier } from './model.js'
import { ProductMemory } from './product-memory.js'
import { credentialLike } from './product-memory-import.js'
import type { WorkspaceSnapshot } from './product-workspaces.js'
import type { ProjectReader } from './project-index.js'
import { sanitizeSecrets } from './sanitize.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief } from './work-delegation.js'

type Role = ContextEvidenceScope['role']
type Capability = { kind: 'skill' | 'mcp'; name: string }
type LoadedCapability = Capability & { uses?: number; tokens?: number }
type Spill = { id: string; source: string; totalBytes: number }
type Origin = { kind: 'memory' | 'project' | 'source'; mode: 'reference' | 'summary' | 'read'; scope?: string; id?: string; revision?: number }
type Measurement = { kind: 'actual' | 'estimated'; tokens: number } | { kind: 'unavailable' }

export interface ContextTurnInput {
  scope: Readonly<ContextEvidenceScope>
  startSeq: number
  endSeq: number
  events: readonly unknown[]
  observedAt?: number | undefined
  provider?: string | undefined
  model?: string | undefined
  phase?: string | undefined
  plan?: ContextWindowPlan | undefined
  estimates?: Partial<ContextWeights> | undefined
  recall?: string | readonly string[] | undefined
  tools?: readonly string[] | undefined
  active?: readonly LoadedCapability[] | undefined
  evidence?: readonly Spill[] | undefined
  checkpointId?: string | undefined
  compacted?: boolean | undefined
  forkedSessionId?: string | undefined
  workBriefId?: string | undefined
}

export interface ContextObservationRequest {
  instanceId: string
  conversationId?: string
  observationId?: string
  generation?: string
  after?: string
  limit?: number
}

export interface ContextObservationEvidenceRequest extends Omit<ContextObservationRequest, 'limit'> {
  turnId: string
  evidenceId: string
  maxBytes?: number
}

/** Supplied only by the authenticated Host. No client field grants access to a source. */
export interface ContextObservationAccess {
  readOnly?: boolean
  remote?: boolean
  authorizeEvidence?: ContextEvidenceAuthorization
  currentCapabilities?: readonly Capability[]
}

export interface ContextTurnView {
  id: string
  role: Role
  generation?: string
  current: boolean
  startSeq: number
  endSeq: number
  observedAt: number
  provider?: string
  model?: string
  phase?: string
  windowTokens?: number
  reserveTokens?: number
  input: Measurement
  output: Measurement
  remaining: Measurement
  estimates: Partial<ContextWeights>
  pressure?: ContextPressure
  checkpoint: boolean
  compacted: boolean
  handoff?: { reason: 'CONTEXT_WINDOW' | 'MAX_TOKENS'; generation?: string }
  origins: Origin[]
  tools?: string[]
  called?: string[]
  loaded?: Array<Partial<LoadedCapability> & Pick<Capability, 'kind'>>
  evidence: { id?: string; source?: string; totalBytes: number; available: boolean }[]
}

export interface ContextTurnPage {
  role: Role
  items: ContextTurnView[]
  cursor?: string
  currentCapabilities?: Capability[]
}

export interface ContextObservationRange {
  sessionId: string
  current: boolean
  generation?: string | number
  startSeq?: number
  endSeq?: number
  handoff?: ContextTurnView['handoff']
  successor?: string
  nextGeneration?: string
}

export interface ContextObservationTarget {
  role: Role
  mainId: string
  ticketId?: string
  workBriefId?: string
  workItemId?: string
  workspace?: WorkspaceSnapshot
  environmentId?: string
  /** Selected evidence owner. Current capabilities follow the live work item and environment. */
  assignment?: Assignment
  reader?: ProjectReader
  ranges: ContextObservationRange[]
}

type ResolveTarget = (tx: AsyncTx) => Promise<ContextObservationTarget>
type RecordedTurn = Omit<ContextTurnView, 'current' | 'generation' | 'handoff' | 'evidence' | 'loaded'> & {
  scope: ContextEvidenceScope
  messageId?: string
  workBriefId?: string
  forkedSessionId?: string
  loaded?: LoadedCapability[]
  evidence: Spill[]
}

const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'This context evidence is unavailable to the current observer.')
const invalid = () => new CoreError('INVALID_INPUT', 'Use a bounded page from the selected context observation.')
const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const categories = ['system', 'history', 'task', 'memory', 'tools', 'results'] as const
const originScopes = new Set(['main', 'work', 'shared', 'project', 'workspace', 'global'])
const turnPattern = /^[a-f0-9]{64}:\d{16}$/u
const evidencePattern = /^[a-f0-9]{64}$/u
const prefixOf = (role: Role, sessionId: string) => `${hash([role, sessionId])}:`
// The storage scan is ascending. Reverse sequence numbers give stable, newest-first pages after a new turn arrives.
const orderKey = (seq: number) => String(Number.MAX_SAFE_INTEGER - seq).padStart(16, '0')

export function redactObservationText(value: string) {
  const text = value.replace(/\b(?:AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/gu, '[redacted]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/giu, '$1[redacted]@')
    .replace(/((?:authorization|(?:set-)?cookie)["']?\s*[:=]\s*)[^\r\n]*/giu, '$1[redacted]')
    .replace(/((?:api[_-]?key|token|password|passwd|secret|credential|private[_-]?key|handle)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;]+)/giu, '$1[redacted]')
  return sanitizeSecrets(text)
}

export function protectedObservationTool(name?: string) {
  return !!name && (isRecallTool(name) || isCapabilityResult(name)
    || /^(?:read_context_evidence|.*(?:memory|credential|secret|project_index)|mcp_.*|read_skill.*)(?:_\d+)?$/u.test(name))
}

function safeName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 160 && /^[\p{L}\p{N}_.@/-][\p{L}\p{N}_.@/ :+-]*$/u.test(value)
    && !credentialLike(value) && redactObservationText(value) === value
}

function capabilities(items: readonly LoadedCapability[]) {
  const selected = new Map<string, LoadedCapability>()
  for (const { name, kind, tokens, uses } of items) {
    if (!safeName(name) || (kind !== 'skill' && kind !== 'mcp')) continue
    const key = `${kind}:${name}`
    if (!selected.has(key) && selected.size >= 128) continue
    const prior = selected.get(key)
    selected.set(key, { kind, name, ...(count(tokens) ? { tokens } : {}),
      ...(count(uses) ? { uses: Math.max(uses, prior?.uses ?? 0) } : {}) })
  }
  return [...selected.values()]
}

function parseOrigin(raw: unknown, mode: Origin['mode']): Origin | undefined {
  if (!raw || typeof raw !== 'object') return
  const { tool, id, revision, scope } = raw as Record<string, unknown>
  if (typeof tool !== 'string' || !isRecallTool(tool)) return
  const kind = tool.includes('memory') ? 'memory' : tool.includes('project_index') ? 'project' : 'source'
  // Native event IDs contain a serialized source address. Only a fingerprint can enter the observation log.
  if (kind === 'source') return { kind, mode, ...(typeof id === 'string' ? { id: hash(id) } : {}) }
  if (!safeName(id)) return
  return { kind, mode, id, ...(typeof scope === 'string' && originScopes.has(scope) ? { scope } : {}),
    ...(count(revision) ? { revision } : {}) }
}

function originsFor(input: ContextTurnInput) {
  const origins = new Map<string, Origin>()
  function add(origin: Origin | undefined) {
    if (origin && origins.size < 64) origins.set(`${origin.kind}:${origin.id}:${origin.mode}`, origin)
  }
  for (const section of typeof input.recall === 'string' ? [input.recall] : input.recall ?? []) {
    for (const line of section.split('\n')) {
      if (!line.startsWith('{')) continue
      try {
        const row = JSON.parse(line)
        add(parseOrigin(row, typeof row?.summary === 'string' ? 'summary' : 'reference'))
      } catch { /* Ignore non-reference instructions. */ }
    }
  }
  return { add, origins }
}

function measurement(actual: unknown, estimate?: number): Measurement {
  if (count(actual)) return { kind: 'actual', tokens: actual }
  if (count(estimate)) return { kind: 'estimated', tokens: estimate }
  return { kind: 'unavailable' }
}

function capture(input: ContextTurnInput): RecordedTurn {
  const { scope, plan, startSeq, endSeq } = input
  const { role, sessionId, generation, ticketId } = scope
  identifier(sessionId, 'sessionId')
  if (ticketId !== undefined) identifier(ticketId, 'ticketId')
  if (typeof generation === 'string') identifier(generation, 'generation')
  if (!['main', 'router', 'worker'].includes(role) || plan && plan.role !== role || !count(startSeq) || !count(endSeq)
    || endSeq < startSeq || typeof generation === 'number' && !count(generation)) throw invalid()
  const estimates: Partial<ContextWeights> = {}
  for (const key of categories) {
    const estimate = input.estimates?.[key]
    if (count(estimate)) estimates[key] = estimate
  }
  const { add, origins } = originsFor(input)
  const calls = new Set<string>()
  let messageId: string | undefined
  let usage: Record<string, unknown> | undefined
  for (const event of input.events) {
    const row = event as { seq?: number; type?: string; data?: { id?: string; name?: string; arguments?: unknown; usage?: Record<string, unknown> } }
    if (!row?.data || row.seq !== undefined && (!count(row.seq) || row.seq < startSeq || row.seq > endSeq)) continue
    if (role === 'main' && row.type === 'user/message' && safeName(row.data.id)) messageId = row.data.id
    // Occupancy is a single request, unlike billable usage summed over every step in the turn.
    if (row.type === 'assistant/message') usage = row.data.usage
    if (row.type !== 'tool/call' || !safeName(row.data.name)) continue
    const tool = row.data.name
    if (calls.size < 128) calls.add(tool)
    if (!isRecallTool(tool) || !tool.startsWith('read_')) continue
    try {
      const args = typeof row.data.arguments === 'string' ? JSON.parse(row.data.arguments) : row.data.arguments
      if (args && typeof args === 'object' && 'id' in args) add(parseOrigin({ tool, id: args.id }, 'read'))
    } catch { /* Malformed arguments are never an origin. */ }
  }
  const actualInput = usage && count(usage.inputTokens) && count(usage.cacheReadTokens ?? 0) && count(usage.cacheWriteTokens ?? 0)
    ? usage.inputTokens + Number(usage.cacheReadTokens ?? 0) + Number(usage.cacheWriteTokens ?? 0) : undefined
  const measuredInput = measurement(actualInput, plan?.inputTokens)
  const output = measurement(usage?.outputTokens)
  const total = usage && count(usage.totalTokens) ? usage.totalTokens
    : measuredInput.kind === 'actual' && output.kind === 'actual' ? measuredInput.tokens + output.tokens : undefined
  const remaining = measurement(plan && count(total) ? Math.max(0, plan.windowTokens - total) : undefined,
    plan ? Math.max(0, plan.windowTokens - (measuredInput.kind === 'unavailable' ? plan.inputTokens : measuredInput.tokens)
      - (output.kind === 'actual' ? output.tokens : plan.outputTokens)) : undefined)
  const evidence = new Map<string, Spill>()
  for (const { id, source, totalBytes } of input.evidence ?? []) {
    if (evidence.size < 64 && evidencePattern.test(id) && safeName(source) && !protectedObservationTool(source) && count(totalBytes)) {
      evidence.set(id, { id, source, totalBytes })
    }
  }
  const phase = input.phase ?? plan?.phase
  return {
    id: prefixOf(role, sessionId) + orderKey(startSeq), role, startSeq, endSeq,
    scope: { role, sessionId, ...(ticketId ? { ticketId } : {}), ...(generation === undefined ? {} : { generation }) },
    ...(messageId ? { messageId } : {}),
    observedAt: count(input.observedAt) ? input.observedAt : Date.now(),
    ...(safeName(input.provider) ? { provider: input.provider } : {}), ...(safeName(input.model) ? { model: input.model } : {}),
    ...(safeName(phase) ? { phase } : {}), ...(input.workBriefId ? { workBriefId: input.workBriefId } : {}),
    ...(input.forkedSessionId ? { forkedSessionId: input.forkedSessionId } : {}),
    ...(plan ? { windowTokens: plan.windowTokens, reserveTokens: plan.outputTokens, pressure: plan.pressure } : {}),
    estimates, input: measuredInput, output, remaining, checkpoint: !!input.checkpointId, compacted: input.compacted === true,
    origins: [...origins.values()], called: [...calls], ...(input.tools ? { tools: [...new Set(input.tools.filter(safeName))].slice(0, 256) } : {}),
    ...(input.active ? { loaded: capabilities(input.active) } : {}), evidence: [...evidence.values()],
  }
}

function matches(turn: RecordedTurn, target: ContextObservationTarget, range: ContextObservationRange) {
  const { scope } = turn
  return turn.role === target.role && scope.role === target.role && scope.sessionId === range.sessionId
    && turn.id === prefixOf(scope.role, scope.sessionId) + orderKey(turn.startSeq)
    && scope.ticketId === target.ticketId
    && (range.generation === undefined || scope.generation === range.generation
      || scope.generation === undefined && target.role === 'main' && range.current)
    && (range.startSeq === undefined || turn.startSeq >= range.startSeq)
    && (range.endSeq === undefined || turn.endSeq <= range.endSeq)
    && (target.role !== 'router' || turn.startSeq === range.startSeq && turn.endSeq === range.endSeq)
}

async function matchesBrief(tx: AsyncTx, turn: RecordedTurn, target: ContextObservationTarget) {
  if (!turn.workBriefId) return true
  if (target.role !== 'main') return turn.workBriefId === target.workBriefId
  // A delivery runs in the owning Main, even when the work started in a previous physical Session.
  if (turn.phase !== 'delivery') return false
  const brief = await tx.get<MainWorkBrief>('work-brief', turn.workBriefId)
  return brief?.id === turn.workBriefId && brief.instanceId === tx.instanceId && brief.mainId === target.mainId
}

function canRead(access: ContextObservationAccess) {
  return !access.readOnly && !access.remote && typeof access.authorizeEvidence === 'function'
}

/** A sidebar read is limited to the last recorded request for this exact binding. */
export async function remainingContextIn(tx: AsyncTx, target: ContextObservationTarget, routerSessionId?: string): Promise<Measurement> {
  const range = target.ranges[0]
  if (!range?.current) return { kind: 'unavailable' }
  const prefix = prefixOf(target.role, range.sessionId)
  const [row] = (await tx.scan<RecordedTurn>('context-observation', { after: prefix, limit: 1 })).items
  if (!row?.id.startsWith(prefix) || row.id !== row.value.id) return { kind: 'unavailable' }
  if (target.role === 'router') {
    const { workBriefId, startSeq, endSeq } = row.value
    const brief = workBriefId && await tx.get<MainWorkBrief>('work-brief', workBriefId)
    if (!brief || brief.id !== workBriefId || brief.mainId !== target.mainId || brief.instanceId !== tx.instanceId
      || brief.routerSessionId !== routerSessionId || !matches(row.value, target, { ...range, startSeq, endSeq })) return { kind: 'unavailable' }
  } else if (!matches(row.value, target, range) || !await matchesBrief(tx, row.value, target)) return { kind: 'unavailable' }
  const reading = row.value.remaining
  return (reading?.kind === 'actual' || reading?.kind === 'estimated') && count(reading.tokens)
    ? { kind: reading.kind, tokens: reading.tokens } : { kind: 'unavailable' }
}

const addressFields = ['instanceId', 'conversationId', 'observationId', 'generation', 'after']
export const contextObservationFields = {
  'observe-context': [...addressFields, 'limit'],
  'observe-context-evidence': [...addressFields, 'turnId', 'evidenceId', 'maxBytes'],
}

export interface ContextObservationEvidencePage {
  turnId: string
  evidenceId: string
  text: string
  pagination: { totalBytes: number; returnedBytes: number; truncated: boolean; cursor?: string }
}

/** Capture only a projection of the actual turn. Reads never create, open or resume native Sessions. */
export class ContextObservations {
  private readonly memory: ProductMemory

  constructor(private readonly storage: Storage, private readonly instanceId: string) {
    this.memory = new ProductMemory(storage, instanceId)
  }

  async record(input: ContextTurnInput): Promise<void> {
    const turn = capture(input)
    await commandTransaction(this.storage, this.instanceId, async tx => {
      if (await tx.get('context-observation', turn.id)) return
      await tx.insert('context-observation', turn.id, turn)
    })
  }

  private check(request: ContextObservationRequest, fields: string[]) {
    if (!request || request.instanceId !== this.instanceId) throw denied()
    if (Object.keys(request).some(key => !fields.includes(key))) throw invalid()
    if (request.conversationId !== undefined) identifier(request.conversationId, 'conversationId')
    if (request.generation !== undefined) identifier(request.generation, 'generation')
    if (request.after !== undefined && (typeof request.after !== 'string' || request.after.length > 256)) throw invalid()
  }

  private async select(tx: AsyncTx, target: ContextObservationTarget, limit: number, cursor?: string) {
    const rows: { turn: RecordedTurn; range: ContextObservationRange; available: Set<string> }[] = []
    let resume = cursor
    if (resume) {
      const anchor = await tx.get<RecordedTurn>('context-observation', resume)
      if (!anchor || anchor.id !== resume || !target.ranges.some(range => matches(anchor, target, range))
        || !await matchesBrief(tx, anchor, target)) throw invalid()
    }
    for (const range of target.ranges) {
      const prefix = prefixOf(target.role, range.sessionId)
      if (target.role === 'router') {
        // The shared Router may have unrelated WorkBriefs between any two turns.
        if (range.startSeq === undefined || range.endSeq === undefined) continue
        const id = prefix + orderKey(range.startSeq)
        if (resume) {
          if (resume === id) resume = undefined
          continue
        }
        const turn = await tx.get<RecordedTurn>('context-observation', id)
        if (turn?.id === id && matches(turn, target, range) && await matchesBrief(tx, turn, target)) {
          rows.push({ turn, range, available: new Set() })
        }
      } else {
        if (resume && !resume.startsWith(prefix)) continue
        let after = resume ?? (range.endSeq !== undefined && range.endSeq < Number.MAX_SAFE_INTEGER
          ? prefix + orderKey(range.endSeq + 1) : prefix)
        resume = undefined
        for (;;) {
          const page = await tx.scan<RecordedTurn>('context-observation', { after, limit: Math.max(8, limit + 1 - rows.length) })
          for (const { id, value } of page.items) {
            if (!id.startsWith(prefix) || range.startSeq !== undefined && value.startSeq < range.startSeq) break
            if (value.id === id && matches(value, target, range) && await matchesBrief(tx, value, target)) {
              rows.push({ turn: value, range, available: new Set() })
            }
            if (rows.length > limit) break
          }
          if (rows.length > limit || !page.cursor?.startsWith(prefix)
            || range.startSeq !== undefined && page.cursor >= prefix + orderKey(range.startSeq)) break
          after = page.cursor
        }
      }
      if (rows.length > limit) break
    }
    return rows
  }

  private async originView(origin: Origin, reader?: ProjectReader): Promise<Origin> {
    const { kind, mode, scope, id, revision } = origin
    const hidden = { kind, mode }
    if (!reader || !id) return hidden
    if (kind === 'source') return { ...hidden, id: id.slice(0, 12) }
    try {
      // Resolve through the current role reader so a forgotten entry, revoked grant or different owner cannot expose even its ID.
      const entry = kind === 'memory' ? await this.memory.read(reader, id, undefined, 256)
        : await this.memory.projectIndex.read(reader, { id, maxBytes: 256 })
      if (scope && scope !== entry.scope.kind || revision !== undefined && revision !== entry.revision) return hidden
      return { kind, mode, id, scope: entry.scope.kind, ...(revision === undefined ? {} : { revision }) }
    } catch (error) {
      if (error instanceof CoreError) return hidden
      throw error
    }
  }

  private async readerFor(turn: RecordedTurn, reader?: ProjectReader): Promise<ProjectReader | undefined> {
    if (!turn.messageId || reader?.role !== 'main' || !turn.origins.some(origin => origin.kind === 'project')) return reader
    const prefix = reader.conversationId && reader.conversationId !== 'main' ? `main-conversation:${reader.conversationId}:` : ''
    const workspace = await this.storage.transaction(this.instanceId, async tx => {
      const index = await tx.get<{ commandKey: string }>('main-message-command', prefix + turn.messageId)
      if (!index) return
      const command = await tx.get<{ messageId: string; workspace?: WorkspaceSnapshot }>('main-command', prefix + index.commandKey)
      if (command?.messageId === turn.messageId) return command?.workspace
    })
    return { ...reader, workspace }
  }

  async page(request: ContextObservationRequest, access: ContextObservationAccess, resolve: ResolveTarget): Promise<ContextTurnPage> {
    this.check(request, contextObservationFields['observe-context'])
    const limit = request.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid()
    const { target, rows, cursor } = await this.storage.transaction(this.instanceId, async tx => {
      const target = await resolve(tx)
      const fingerprint = hash([this.instanceId, target.mainId, request.conversationId ?? 'main', request.observationId, request.generation])
      const anchor = request.after?.slice(65)
      if (request.after !== undefined && (!request.after.startsWith(`${fingerprint}:`) || !anchor || !turnPattern.test(anchor))) throw invalid()
      const rows = await this.select(tx, target, limit, anchor)
      const more = rows.length > limit
      if (more) rows.pop()
      if (canRead(access)) {
        for (const { turn, available } of rows) for (const spill of turn.evidence) {
          if (await access.authorizeEvidence!(tx, turn.scope, spill.source) === true) available.add(spill.id)
        }
      }
      return { target, rows, cursor: more ? `${fingerprint}:${rows.at(-1)!.turn.id}` : undefined }
    })
    const limited = access.readOnly || access.remote
    const currentCapabilities = !limited && access.currentCapabilities ? capabilities(access.currentCapabilities) : undefined
    const items: ContextTurnView[] = []
    for (const { turn, range, available } of rows) {
      const { scope, messageId: _message, forkedSessionId, workBriefId: _brief, origins, evidence, loaded, tools, called, ...metrics } = turn
      const generation = scope.generation ?? range.generation
      const handoff = range.handoff ?? (forkedSessionId && forkedSessionId === range.successor
        ? { reason: 'CONTEXT_WINDOW' as const, ...(range.nextGeneration ? { generation: range.nextGeneration } : {}) } : undefined)
      const sources: Origin[] = []
      const reader = limited ? undefined : await this.readerFor(turn, target.reader)
      for (const origin of origins) sources.push(await this.originView(origin, reader))
      items.push({ ...metrics, current: range.current, ...(generation === undefined ? {} : { generation: String(generation) }),
        ...(handoff ? { handoff } : {}), origins: sources, ...(!limited && called ? { called } : {}),
        ...(!limited && tools ? { tools } : {}),
        ...(loaded ? { loaded: loaded.map(item => limited ? { kind: item.kind } : item) } : {}),
        evidence: evidence.map(({ id, totalBytes, source }) => available.has(id)
          ? { id, totalBytes, source, available: true } : { totalBytes, available: false }),
      })
    }
    return { role: target.role, items, ...(cursor ? { cursor } : {}), ...(currentCapabilities ? { currentCapabilities } : {}) }
  }

  async evidence(request: ContextObservationEvidenceRequest, access: ContextObservationAccess,
    resolve: ResolveTarget): Promise<ContextObservationEvidencePage> {
    this.check(request, contextObservationFields['observe-context-evidence'])
    const { turnId, evidenceId, maxBytes = 4096 } = request
    if (!canRead(access)) throw denied()
    if (typeof turnId !== 'string' || !turnPattern.test(turnId) || typeof evidenceId !== 'string' || !evidencePattern.test(evidenceId)
      || !Number.isInteger(maxBytes) || maxBytes < 4 || maxBytes > contextPageLimit) throw invalid()
    const { scope, spill, version } = await this.storage.transaction(this.instanceId, async tx => {
      const target = await resolve(tx)
      const turn = await tx.get<RecordedTurn>('context-observation', turnId)
      const spill = turn?.evidence.find(item => item.id === evidenceId)
      if (!turn || turn.id !== turnId || !spill || !target.ranges.some(range => matches(turn, target, range))
        || !await matchesBrief(tx, turn, target)) throw denied()
      return { scope: turn.scope, spill, version: hash([this.instanceId, target.mainId, target.workBriefId, turnId, evidenceId]) }
    })
    const reader = new ContextEvidence(this.storage, this.instanceId).bind(scope, (tx, owner, source) =>
      source === spill.source && !protectedObservationTool(source) && access.authorizeEvidence!(tx, owner, source))
    // Redact the complete stream before slicing. Starting a page in the middle of a credential must never reveal its tail.
    const parts: string[] = []
    let after: string | undefined
    do {
      const page = await reader.read({ id: evidenceId, maxBytes: contextPageLimit, ...(after ? { after } : {}) })
      if (page.pagination.totalBytes !== spill.totalBytes) throw denied()
      parts.push(page.text)
      after = page.pagination.cursor
    } while (after)
    const bytes = Buffer.from(redactObservationText(parts.join('')))
    const offset = contextOffset(request.after, version, bytes.length)
    return { turnId, evidenceId, ...contextPage(bytes.subarray(offset), offset, maxBytes, bytes.length, version) }
  }
}
