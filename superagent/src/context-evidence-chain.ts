import { createHash } from 'node:crypto'
import { contextOffset, contextPage, type ContextEvidenceScope } from './context-evidence.js'
import { redactObservationText, type ContextObservationAccess, type ContextObservationRequest, type ContextObservationTarget,
  type ContextTurnView } from './context-observations.js'
import { contextSourceDigest } from './context-usage-evidence.js'
import type { ReadyReport } from './execution.js'
import { mainPrefix, messageKey, type MainMessage } from './main-conversation.js'
import { CoreError, identifier, type Work } from './model.js'
import { ProductMemory } from './product-memory.js'
import type { ProjectReader } from './project-index.js'
import type { AsyncTx, Storage } from './storage.js'
import { changedTarget, checkpointBasis, readWorkCheckpoints, type WorkCheckpoint } from './work-checkpoints.js'
import type { MainWorkBrief, MainWorkFollowUp } from './work-delegation.js'
import type { WorkObservations } from './work-observations.js'

export interface ContextEvidenceChainRequest extends Pick<ContextObservationRequest, 'instanceId' | 'conversationId' | 'observationId' | 'generation'> {
  turnId?: string
  checkpointId?: string
  reportId?: string
  turnAfter?: string
  ref?: string
  after?: string
  maxBytes?: number
}
export const contextEvidenceChainFields = ['instanceId', 'conversationId', 'observationId', 'generation', 'turnId',
  'checkpointId', 'reportId', 'turnAfter', 'ref', 'after', 'maxBytes'] as const
export interface ContextEvidenceChainOptions {
  storage: Storage
  observations: Pick<WorkObservations, 'context' | 'contextTarget' | 'contextEvidence'>
  access: ContextObservationAccess
  originalInput?(mainId: string, messageId: string, sequence: number): Promise<string | undefined>
}
type Recorded = ContextTurnView & { scope: ContextEvidenceScope; messageId?: string; workBriefId?: string }
type Relation = 'direct' | 'summary' | 'reference' | 'read' | 'attempt'
type State = 'available' | 'stale' | 'unavailable' | 'restricted' | 'unrecorded' | 'limited'
export interface Node {
  id: string
  kind: 'turn' | 'report' | 'checkpoint' | 'decision' | 'direction' | 'message' | 'work' | 'memory' | 'project' | 'external' | 'source'
  relation: Relation
  state: State
  revision?: number
  directionVersion?: number
  stage?: string
  turnId?: string
  messageId?: string
  returnedBytes?: number
  totalBytes?: number
  complete?: boolean
}
type Entry = { node: Node; text?: string; sourceId?: string; reader?: ProjectReader; scope?: string
  input?: { mainId: string; messageId: string; sequence: number }
  guard?: (tx: AsyncTx) => Promise<boolean> }
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? 'null').digest('hex')
const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'This evidence chain is unavailable in the current scope.')
const invalid = () => new CoreError('INVALID_INPUT', 'Select a recorded turn, report or checkpoint in this context.')
const changed = () => new CoreError('WORK_VERSION_CHANGED', 'The evidence owner changed. Reopen the selected context.')
const previewLimit = 1024 * 1024
const identity = (target: ContextObservationTarget) => hash([target.role, target.mainId, target.ticketId, target.workBriefId,
  target.workItemId, target.assignment, target.ranges, target.reader, target.workspace])

function validate(request: ContextEvidenceChainRequest) {
  if (!request || Object.keys(request).some(key => !contextEvidenceChainFields.includes(key as typeof contextEvidenceChainFields[number]))) throw invalid()
  for (const key of ['instanceId', 'conversationId', 'observationId', 'generation', 'turnId', 'checkpointId', 'reportId'] as const) {
    if (request[key] !== undefined) identifier(request[key], key)
  }
  identifier(request.instanceId, 'instanceId')
  if ([request.turnId, request.reportId, request.checkpointId].filter(value => value !== undefined).length !== 1
    || request.ref !== undefined && (typeof request.ref !== 'string' || !/^[a-f0-9]{64}$/u.test(request.ref))
    || request.after !== undefined && (!request.ref || typeof request.after !== 'string' || request.after.length > 160)
    || request.turnAfter !== undefined && (request.turnId !== undefined || typeof request.turnAfter !== 'string' || request.turnAfter.length > 256)
    || request.maxBytes !== undefined && (!Number.isInteger(request.maxBytes) || request.maxBytes < 4 || request.maxBytes > 16384)) throw invalid()
}

function addressOf(request: ContextEvidenceChainRequest): ContextObservationRequest {
  return { instanceId: request.instanceId, conversationId: request.conversationId ?? 'main',
    ...(request.observationId === undefined ? {} : { observationId: request.observationId }),
    ...(request.generation === undefined ? {} : { generation: request.generation }) }
}

function ownerScope(target: ContextObservationTarget): ContextEvidenceScope {
  const range = target.ranges[0]
  if (!range) throw denied()
  return { role: target.role, sessionId: range.sessionId, ...(target.ticketId ? { ticketId: target.ticketId } : {}),
    ...(range.generation === undefined ? {} : { generation: range.generation }) }
}

async function authorize(tx: AsyncTx, target: ContextObservationTarget, access: ContextObservationAccess, scope = ownerScope(target)) {
  if (access.remote || access.readOnly || await access.authorizeEvidence?.(tx, scope, 'context-chain') !== true) throw denied()
}

function belongs(point: WorkCheckpoint, target: ContextObservationTarget) {
  return point.ticketId === target.ticketId && point.workBriefId === target.workBriefId && point.workItemId === target.workItemId
    && point.assignmentId === target.assignment?.id && point.generation === target.assignment?.generation
}

async function anchorIn(tx: AsyncTx, request: ContextEvidenceChainRequest, target: ContextObservationTarget, access: ContextObservationAccess) {
  if (request.turnId) return undefined
  if (target.role !== 'worker' || !target.ticketId || !target.assignment) throw denied()
  if (request.checkpointId) {
    const point = await tx.get<WorkCheckpoint>('work-checkpoint', request.checkpointId)
    if (!point || point.id !== request.checkpointId || point.instanceId !== tx.instanceId || !belongs(point, target)
      || await access.authorizeCheckpoint?.(tx, ownerScope(target), point.id) !== true) throw denied()
    const basis = await checkpointBasis(tx, point.ticketId)
    const stale = !!point.invalidatedBy || point.requiresReplan || !basis || !!changedTarget(point, basis)
    return { kind: 'checkpoint' as const, value: point, stale }
  }
  const id = request.reportId!
  const latest = await tx.get<ReadyReport>('report', target.ticketId)
  const report = latest?.id === id ? latest
    : await tx.get<ReadyReport>('report-history', JSON.stringify(['report-history', target.ticketId]) + ':' + id)
  if (report?.id !== id || report.kind !== 'ready' || report.ticketId !== target.ticketId
    || report.assignmentId !== target.assignment.id || report.sessionId !== target.assignment.sessionId) throw denied()
  return { kind: 'report' as const, value: report }
}

function recordedMatches(raw: Recorded | undefined, turn: ContextTurnView, target: ContextObservationTarget): raw is Recorded {
  return !!raw && raw.id === turn.id && raw.role === target.role && raw.scope?.role === target.role
    && raw.scope.ticketId === target.ticketId && raw.startSeq === turn.startSeq && raw.endSeq === turn.endSeq
    && target.ranges.some(range => range.sessionId === raw.scope.sessionId
      && (range.generation === undefined || range.generation === raw.scope.generation
        || target.role === 'main' && range.current && raw.scope.generation === undefined)
      && (range.startSeq === undefined || raw.startSeq >= range.startSeq) && (range.endSeq === undefined || raw.endSeq <= range.endSeq))
}

type AddEntry = (key: string, kind: Node['kind'], relation: Relation, state?: State) => Entry

async function originalMessage(tx: AsyncTx, messageId: string, request: ContextEvidenceChainRequest, target: ContextObservationTarget,
  add: AddEntry, direct: boolean) {
  const entry = add('message:' + messageId, 'message', direct ? 'direct' : 'reference')
  const prefix = mainPrefix(request.conversationId ?? 'main')
  const index = await tx.get<{ commandKey: string }>('main-message-command', prefix + messageId)
  const command = index && await tx.get<{ messageId: string; userSequence: number; run?: { sessionId: string; generation: number } }>(
    'main-command', prefix + index.commandKey)
  const message = command && await tx.get<MainMessage>('main-message', prefix + messageKey(command.userSequence))
  if (!command || command.messageId !== messageId || message?.id !== messageId || message.role !== 'user'
    || message.sequence !== command.userSequence) return
  if (message.source && message.source.kind !== 'client') { entry.node.state = 'restricted'; return }
  if (direct && (!command.run || !target.ranges.some(range => range.sessionId === command.run!.sessionId
    && (range.generation === undefined || range.generation === command.run!.generation)))) return
  entry.node.state = 'available'
  entry.node.messageId = messageId
  // Completed inputs keep their text in the Main session log, outside this transaction.
  if (message.text) entry.text = message.text
  entry.input = { mainId: target.mainId, sequence: message.sequence, messageId }
  entry.guard = async check => hash(await check.get('main-message', prefix + messageKey(command.userSequence))) === hash(message)
    && hash(await check.get('main-message-command', prefix + messageId)) === hash(index)
    && hash(await check.get('main-command', prefix + index!.commandKey)) === hash(command)
}

async function workEntries(tx: AsyncTx, target: ContextObservationTarget, raw: Recorded | undefined, request: ContextEvidenceChainRequest,
  access: ContextObservationAccess, add: AddEntry, anchor: Awaited<ReturnType<typeof anchorIn>>) {
  const scope = raw?.scope ?? ownerScope(target)
  const captured = raw?.usage?.evidence
  let direction = anchor?.value.directionVersion ?? captured?.directionVersion
  if (target.ticketId) {
    const ticket = await tx.get<Work['ticket']>('ticket', target.ticketId)
    if (ticket?.instanceId !== tx.instanceId || ticket.id !== target.ticketId) throw denied()
    const mandate = await tx.get<Work['mandate']>('mandate', ticket.mandateId)
    const decision = mandate && await tx.get<Work['decision']>('decision', mandate.decisionId)
    const valid = mandate?.instanceId === tx.instanceId && mandate.id === ticket.mandateId
      && decision?.instanceId === tx.instanceId && decision.id === mandate.decisionId
      && decision.triggerId === ticket.triggerId && decision.outcome === 'accept'
    const accepted = add('decision', 'decision', 'reference', valid ? 'available' : 'unavailable')
    if (valid && mandate && decision) {
      accepted.text = mandate.scope
      accepted.guard = async check => hash(await check.get('mandate', mandate.id)) === hash(mandate)
        && hash(await check.get('decision', decision.id)) === hash(decision)
        && hash(await check.get('ticket', ticket.id)) === hash(ticket)
    }
    const points = await readWorkCheckpoints(tx, target.ticketId, { limit: 100 })
    for (const point of points.items.filter(point => belongs(point, target))) {
      const exact = captured?.links.some(link => link.kind === 'checkpoint' && link.digest === contextSourceDigest('checkpoint', point.id))
      if (!exact && point.id !== request.checkpointId && !(request.reportId && point.evidence.includes(request.reportId))) continue
      if (await access.authorizeCheckpoint?.(tx, scope, point.id) !== true) continue
      const saved = await tx.get<WorkCheckpoint>('work-checkpoint', point.id)
      const entry = add('checkpoint:' + point.id, 'checkpoint', 'reference',
        point.invalidated || point.requiresReplan ? 'stale' : 'available')
      Object.assign(entry.node, { revision: point.revision, directionVersion: point.directionVersion, stage: point.stage })
      entry.text = [point.decision, point.reason, point.plan, point.nextStep].filter(Boolean).join('\n\n')
      entry.guard = async check => await access.authorizeCheckpoint?.(check, scope, point.id) === true
        && hash(await check.get('work-checkpoint', point.id)) === hash(saved)
      direction ??= point.directionVersion
    }
    let report = await tx.get<ReadyReport>('report', target.ticketId)
    const linked = (id: string) => captured?.links.some(link => link.kind === 'report' && link.digest === contextSourceDigest('report', id))
    if (captured?.links.some(link => link.kind === 'report') && (!report || !linked(report.id))) {
      const prefix = JSON.stringify(['report-history', target.ticketId]) + ':'
      const history = await tx.scan<ReadyReport>('report-history', { after: prefix, limit: 100 })
      report = history.items.find(row => row.id === prefix + row.value.id && linked(row.value.id))?.value
    }
    if (report?.ticketId === target.ticketId && report.kind === 'ready' && report.assignmentId === target.assignment?.id
      && report.sessionId === target.assignment?.sessionId && (linked(report.id) || report.id === request.reportId)) {
      const exact = linked(report.id)
      const entry = add('report:' + report.id, 'report', exact ? 'direct' : 'reference', 'available')
      entry.node.directionVersion = report.directionVersion
      entry.text = [report.result, report.evidence].filter(Boolean).join('\n\n')
      const id = report.id
      const key = JSON.stringify(['report-history', target.ticketId]) + ':' + id
      entry.guard = async check => hash(await check.get('report-history', key)) === hash(report)
        || hash(await check.get('report', ticket.id)) === hash(report)
      direction ??= report.directionVersion
    }
  }
  if (direction !== undefined) add('direction:' + direction, 'direction', 'reference', 'available').node.directionVersion = direction
  const briefId = target.workBriefId ?? raw?.workBriefId
  if (!briefId) {
    if (raw?.messageId && target.role === 'main') await originalMessage(tx, raw.messageId, request, target, add, true)
    return
  }
  const brief = await tx.get<MainWorkBrief>('work-brief', briefId)
  if (brief?.id !== briefId || brief.instanceId !== tx.instanceId || brief.mainId !== target.mainId) throw denied()
  const work = add('work:' + briefId, 'work', 'reference', 'available')
  work.guard = async check => hash(await check.get('work-brief', briefId)) === hash(brief)
  work.text = [brief.goal, brief.constraints, brief.acceptanceCriteria].filter(Boolean).join('\n\n')
  if (brief.sourceHandoffId) add('message:restricted', 'message', 'reference', 'restricted')
  else if (brief.mainMessageId) await originalMessage(tx, brief.mainMessageId, request, target, add, false)
  if (direction === undefined || !target.workItemId) return
  const prefix = JSON.stringify(['work-follow-up', target.workItemId]) + ':'
  const page = await tx.scan<MainWorkFollowUp>('work-follow-up', { after: prefix, limit: 100 })
  for (const { id, value } of page.items) {
    if (!id.startsWith(prefix) || value.workBriefId !== brief.id || value.workItemId !== target.workItemId
      || value.instanceId !== tx.instanceId || value.mainId !== target.mainId || value.ticketId !== target.ticketId
      || value.directionVersion !== direction || hash(value.authorization) !== hash(brief.authorization)
      || value.originalSourceEventId !== brief.sourceEventId || value.source?.kind !== 'main-message') continue
    await originalMessage(tx, value.source.id, request, target, add, false)
  }
}

async function sourceText(entry: Entry, options: ContextEvidenceChainOptions, request: ContextEvidenceChainRequest) {
  if (entry.node.state !== 'available') return
  if (entry.text !== undefined) return entry.text
  if (entry.input) {
    const { mainId, messageId, sequence } = entry.input
    const text = await options.originalInput?.(mainId, messageId, sequence)
    if (!text) entry.node.state = 'unavailable'
    return text || undefined
  }
  if (!entry.reader || !entry.sourceId || !['memory', 'project'].includes(entry.node.kind)) return
  const memory = new ProductMemory(options.storage, request.instanceId)
  const read = (after?: string) => entry.node.kind === 'memory' ? memory.read(entry.reader!, entry.sourceId!, after, 4096)
    : memory.projectIndex.read(entry.reader!, { id: entry.sourceId!, maxBytes: 4096, ...(after ? { after } : {}) })
  let page = await read()
  if (entry.node.revision === undefined) { entry.node.state = 'unrecorded'; return }
  if (page.revision !== entry.node.revision || entry.scope && page.scope.kind !== entry.scope) { entry.node.state = 'stale'; return }
  if (page.pagination.totalBytes > previewLimit) { entry.node.state = 'limited'; return }
  const parts = [page.text]
  let after = page.pagination.cursor
  for (let budget = 1; after && budget < 256; budget++) {
    page = await read(after)
    if (page.revision !== entry.node.revision) throw changed()
    parts.push(page.text)
    if (page.pagination.cursor === after) throw changed()
    after = page.pagination.cursor
  }
  if (after) throw changed()
  const final = await read()
  if (final.revision !== entry.node.revision) throw changed()
  return parts.join('')
}

async function probeSource(entry: Entry, options: ContextEvidenceChainOptions, instanceId: string) {
  if (!entry.sourceId || !entry.reader || !['memory', 'project'].includes(entry.node.kind)) return
  const memory = new ProductMemory(options.storage, instanceId)
  try {
    const page = entry.node.kind === 'memory' ? await memory.read(entry.reader, entry.sourceId, undefined, 256)
      : await memory.projectIndex.read(entry.reader, { id: entry.sourceId, maxBytes: 256 })
    if (entry.node.revision !== undefined && page.revision !== entry.node.revision
      || entry.scope && entry.scope !== page.scope.kind) entry.node.state = 'stale'
  } catch (error) {
    if (!(error instanceof CoreError)) throw error
    entry.node.state = /DENIED|AUTHORIZED|REVOKED/u.test(error.code) ? 'restricted' : 'unavailable'
  }
}

export async function readContextEvidenceChain(request: ContextEvidenceChainRequest, options: ContextEvidenceChainOptions) {
  validate(request)
  const address = addressOf(request)
  const { storage, observations, access } = options
  const initial = await storage.transaction(request.instanceId, async tx => {
    const target = await observations.contextTarget(tx, address)
    if (target.role === 'worker' && request.generation === undefined) throw invalid()
    await authorize(tx, target, access)
    return { target, anchor: await anchorIn(tx, request, target, access) }
  })
  const page = await observations.context({ ...address, ...(request.turnId ? { turnId: request.turnId, limit: 1 }
    : { limit: 32, ...(request.turnAfter ? { after: request.turnAfter } : {}) }) }, access)
  if (page.role !== initial.target.role) throw changed()
  const anchorDigest = initial.anchor && contextSourceDigest(initial.anchor.kind, initial.anchor.value.id)
  const turn = request.turnId ? page.items.find(turn => turn.id === request.turnId)
    : await storage.transaction(request.instanceId, async tx => {
      for (const candidate of page.items) {
        const record = await tx.get<Recorded>('context-observation', candidate.id)
        if (recordedMatches(record, candidate, initial.target)
          && record.usage?.evidence?.links.some(link => link.kind === initial.anchor?.kind && link.digest === anchorDigest)) return candidate
      }
    })
  if (request.turnId && !turn) throw denied()
  const key = [request.instanceId, request.conversationId ?? 'main', request.observationId, request.generation,
    request.turnId ?? null, request.checkpointId ?? null, request.reportId ?? null]
  const entries: Entry[] = []
  const add: AddEntry = (id, kind, relation, state = 'unavailable') => {
    const nodeId = hash([...key, id])
    const existing = entries.find(entry => entry.node.id === nodeId)
    if (existing) return existing
    const entry: Entry = { node: { id: nodeId, kind, relation, state } }
    entries.push(entry)
    return entry
  }
  const state = await storage.transaction(request.instanceId, async tx => {
    const target = await observations.contextTarget(tx, address)
    if (identity(target) !== identity(initial.target)) throw changed()
    const raw = turn && await tx.get<Recorded>('context-observation', turn.id)
    if (turn && !recordedMatches(raw, turn, target)) throw denied()
    await authorize(tx, target, access, raw?.scope)
    const anchor = await anchorIn(tx, request, target, access)
    if (hash(anchor) !== hash(initial.anchor)) throw changed()
    if (anchor) {
      const entry = add(anchor.kind + ':' + anchor.value.id, anchor.kind, 'direct',
        anchor.kind === 'checkpoint' && anchor.stale ? 'stale' : 'available')
      entry.node.directionVersion = anchor.value.directionVersion
      if (anchor.kind === 'checkpoint') Object.assign(entry.node, { revision: anchor.value.revision, stage: anchor.value.stage })
      entry.text = anchor.kind === 'report' ? [anchor.value.result, anchor.value.evidence].join('\n\n')
        : [anchor.value.decision, anchor.value.reason, anchor.value.plan, anchor.value.nextStep].filter(Boolean).join('\n\n')
    }
    if (raw && turn) {
      add('turn:' + turn.id, 'turn', 'direct', 'available').node.turnId = turn.id
      let reader = target.reader
      if (reader?.role === 'main' && raw.messageId) {
        const prefix = mainPrefix(request.conversationId ?? 'main')
        const index = await tx.get<{ commandKey: string }>('main-message-command', prefix + raw.messageId)
        const command = index && await tx.get<{ messageId: string; workspace?: typeof target.workspace }>('main-command', prefix + index.commandKey)
        reader = { ...reader, workspace: command?.messageId === raw.messageId ? command.workspace : undefined }
      }
      for (const origin of raw.origins.slice(0, 64)) {
        const receipt = origin.mode === 'read' && origin.id && raw.usage?.evidence?.reads.find(row => row.kind === origin.kind
          && row.digest === contextSourceDigest(row.kind, origin.id!))
        const revision = receipt ? receipt.revision : origin.revision
        const entry = add('origin:' + origin.kind + ':' + origin.id + ':' + origin.mode, origin.kind,
          receipt ? 'read' : origin.mode === 'read' ? 'attempt' : origin.mode,
          !origin.id || !reader || origin.kind === 'source' ? 'restricted' : revision === undefined ? 'unrecorded' : 'available')
        if (revision !== undefined) entry.node.revision = revision
        if (receipt) Object.assign(entry.node, { returnedBytes: receipt.returnedBytes, totalBytes: receipt.totalBytes, complete: receipt.complete })
        if (origin.id) entry.sourceId = origin.id
        if (reader) entry.reader = reader
        if (origin.scope) entry.scope = origin.scope
      }
      for (const [index, spill] of raw.evidence.slice(0, 64).entries()) {
        const visible = turn.evidence.find(value => value.id === spill.id && value.available)
        const receipt = spill.id && raw.usage?.evidence?.reads.find(row => row.kind === 'external'
          && row.digest === contextSourceDigest('external', spill.id!))
        const entry = add('external:' + index, 'external', receipt ? 'read' : 'reference', !visible ? 'restricted' : 'available')
        entry.node.totalBytes = spill.totalBytes
        if (receipt) Object.assign(entry.node, { returnedBytes: receipt.returnedBytes, complete: receipt.complete })
        if (visible?.id) entry.sourceId = visible.id
      }
    }
    await workEntries(tx, target, raw, request, access, add, anchor)
    return { target, raw, anchor }
  })
  const selected = entries.find(entry => entry.node.id === request.ref)
  if (request.ref && !selected) throw denied()
  for (const entry of entries) if (entry.node.state === 'available') await probeSource(entry, options, request.instanceId)
  let text: string | undefined
  let external: Awaited<ReturnType<WorkObservations['contextEvidence']>> | undefined
  if (selected) {
    try {
      if (selected.node.kind === 'external' && selected.node.state === 'available' && selected.sourceId && turn) {
        external = await observations.contextEvidence({ ...address, turnId: turn.id, evidenceId: selected.sourceId,
          maxBytes: request.maxBytes ?? 4096, ...(request.after ? { after: request.after } : {}) }, access)
        if (external.turnId !== turn.id || external.evidenceId !== selected.sourceId) throw changed()
      } else text = await sourceText(selected, options, request)
    }
    catch (error) {
      if (!(error instanceof CoreError)) throw error
      if (['CONTEXT_CURSOR_STALE', 'MEMORY_CURSOR_STALE', 'WORK_VERSION_CHANGED'].includes(error.code)) throw error
      selected.node.state = /DENIED|AUTHORIZED|REVOKED/u.test(error.code) ? 'restricted' : 'unavailable'
    }
  }
  await storage.transaction(request.instanceId, async tx => {
    const target = await observations.contextTarget(tx, address)
    if (identity(target) !== identity(state.target)) throw changed()
    await authorize(tx, target, access, state.raw?.scope)
    for (const entry of entries) if (entry.guard && !await entry.guard(tx)) throw changed()
    const raw = turn && await tx.get<Recorded>('context-observation', turn.id)
    if (hash(raw) !== hash(state.raw) || hash(await anchorIn(tx, request, target, access)) !== hash(state.anchor)) throw changed()
  })
  const bytes = text === undefined ? undefined : Buffer.from(redactObservationText(text))
  const version = bytes && hash([key, selected?.node.id, state.raw?.scope, bytes.toString('base64')])
  const offset = bytes && version ? contextOffset(request.after, version, bytes.length) : 0
  const nodes = entries.map(entry => entry.node)
  return { ...address, role: state.target.role, ...(turn ? { turnId: turn.id } : {}),
    ...(request.checkpointId ? { checkpointId: request.checkpointId } : {}), ...(request.reportId ? { reportId: request.reportId } : {}),
    nodes, links: evidenceLinks(nodes),
    exactTurn: !!turn, ...(!turn && page.cursor ? { cursor: page.cursor } : {}),
    ...(turn ? { capabilities: { configured: state.raw?.usage?.evidence?.configured, loaded: turn.loaded, called: turn.called, available: page.currentCapabilities } } : {}),
    ...(selected ? { selectedRef: selected.node.id } : {}),
    ...(external && selected ? { content: { ref: selected.node.id, text: external.text, pagination: external.pagination } } : {}),
    ...(bytes && version ? { content: { ref: selected && selected.node.id, ...contextPage(bytes.subarray(offset), offset, request.maxBytes ?? 4096, bytes.length, version) } } : {}) }
}

function evidenceLinks(nodes: Node[]) {
  const parent: Partial<Record<Node['kind'], Node['kind']>> = { decision: 'work', direction: 'decision', checkpoint: 'direction',
    report: 'checkpoint', message: 'direction', memory: 'turn', project: 'turn', source: 'turn', external: 'turn', turn: 'report' }
  const root = nodes.find(node => node.kind === 'work') ?? nodes.find(node => node.kind === 'turn') ?? nodes[0]
  return nodes.flatMap(node => {
    if (!root || node === root) return []
    const from = nodes.find(other => other.kind === parent[node.kind]) ?? root
    return [{ from: from.id, to: node.id, relation: node.relation }]
  })
}
