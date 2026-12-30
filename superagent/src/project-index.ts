import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { contextOffset, contextPage, contextSummary } from './context-evidence.js'
import { bindRecall, type RecallScore } from './context-recall.js'
import type { Assignment, ReadyReport } from './execution.js'
import type { MainBinding, MainSessionLink } from './main-conversation.js'
import { CoreError, identifier, type Work } from './model.js'
import type { NativeTool } from './native-sessions.js'
import { credentialLike } from './product-memory-import.js'
import type { WorkspaceSnapshot } from './product-workspaces.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief, MainWorkOutcome, WorkRouterSessionState } from './work-delegation.js'

const mutation = ['instanceId', 'commandId', 'id', 'expectedRevision']
const address = ['instanceId', 'conversationId', 'workspaceId', 'projectId', 'after']
const filters = ['scope', 'kind', 'source', 'workItemId', 'query', 'limit']
export const projectIndexFields = {
  'project-index-save': [...mutation, 'conversationId', 'scope', 'kind', 'text', 'workItemId', 'expiresAt'],
  'project-index-share': [...mutation, 'projectIds'],
  'project-index-forget': [...mutation],
  'project-index-query': [...address, ...filters],
  'project-index-read': [...address, 'id', 'maxBytes'],
} as const

type Endpoint = keyof typeof projectIndexFields
type MainReader = { role: 'main'; sessionId: string; conversationId?: string; generation?: number | undefined
  workspace?: WorkspaceSnapshot | undefined; messageId?: string | undefined }
type WorkerReader = { role: 'worker'; ticketId: string; assignmentId: string; sessionId: string; generation?: string }
type RouterReader = { role: 'router'; routerSessionId: string; sessionId: string; generation: number; workBriefId: string }
export type ProjectReader = MainReader | WorkerReader | RouterReader
export type MemoryFactReader = ProjectReader | { role: 'external'; scopes: ProjectIndexScope[] }
export type ProjectIndexScope = { kind: 'global' } | { kind: 'workspace'; workspaceId: string } | { kind: 'project'; projectId: string }
type FactKind = 'fact' | 'decision' | 'occupancy' | 'outcome'
type WorkLink = { workBriefId: string; workItemId?: string; ticketId: string }
type WorkSource = { kind: 'work'; workItemId: string; ticketId: string; workBriefId: string
  assignmentId?: string; reportId?: string; evidenceHash?: string; directionVersion: number }
interface WorkDetails {
  occupancy?: { state: 'running'; since: number }
  evidence?: { summary: string; evidence: string; artifacts: { path: string; bytes: number; sha256: string }[] }
}
interface Fact {
  id: string
  revision: number
  updatedAt: number
  expiresAt?: number
  scope: ProjectIndexScope
  kind: FactKind
  source: { kind: 'main'; conversationId: string } | WorkSource
  text: string
  projectIds: string[]
}
interface Access {
  scopes: ProjectIndexScope[]
  version: string
  owner: boolean
}
interface MutationResult { id: string; revision: number; status: 'saved' | 'shared' | 'forgotten' }
type Receipt = { fingerprint: string; result: MutationResult }
type Posting = { id: string; revision: number }
type PostingPage = { items: { id: string; value: Posting }[]; cursor?: string }
type Payload = Record<string, unknown>
const digest = (input: unknown) => createHash('sha256').update(canonicalJson(input)).digest('hex')
const mainPrefix = (id: string) => id === 'main' ? '' : `main-conversation:${id}:`
const denied = () => new CoreError('MEMORY_DENIED', 'This role no longer has access to the selected memory scope.')
const unavailable = () => new CoreError('NOT_FOUND', 'This fact is unavailable in the current scope.')

export async function memoryMainIn(tx: AsyncTx, conversationId = 'main') {
  identifier(conversationId, 'conversationId')
  const state = await tx.get<MainBinding & { activeCommand?: string }>('main-state', `${mainPrefix(conversationId)}main`)
  if (!state || state.instanceId !== tx.instanceId || (state.conversationId ?? 'main') !== conversationId) throw denied()
  return state
}

async function briefOwner(tx: AsyncTx, brief: MainWorkBrief) {
  const origin = brief.mainSessionId && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  const main = await memoryMainIn(tx, origin ? origin.conversationId : 'main')
  if (brief.mainId !== main.mainId || origin && (origin.mainId !== brief.mainId || origin.sessionId !== brief.mainSessionId)) {
    throw unavailable()
  }
  return main
}

export async function memoryWorkIn(tx: AsyncTx, workItemId: string) {
  identifier(workItemId, 'workItemId')
  const link = await tx.get<WorkLink>('work-item-ticket', workItemId)
  const brief = link && await tx.get<MainWorkBrief>('work-brief', link.workBriefId)
  if (!link || !brief || brief.id !== link.workBriefId || brief.instanceId !== tx.instanceId
    || link.workItemId !== undefined && link.workItemId !== workItemId) throw unavailable()
  await briefOwner(tx, brief)
  return { ticketId: link.ticketId, brief }
}

export async function currentWorkerIn(tx: AsyncTx, reader: Omit<WorkerReader, 'role'>) {
  identifier(reader.ticketId, 'ticketId')
  identifier(reader.assignmentId, 'assignmentId')
  identifier(reader.sessionId, 'sessionId')
  const assignment = await tx.get<Assignment>('assignment', reader.ticketId)
  const ticket = await tx.get<Work['ticket']>('ticket', reader.ticketId)
  if (!assignment || assignment.id !== reader.assignmentId || assignment.sessionId !== reader.sessionId
    || assignment.state !== 'running' || assignment.ticketId !== undefined && assignment.ticketId !== reader.ticketId
    || reader.generation !== undefined && assignment.generation !== reader.generation
    || !ticket || ticket.instanceId !== tx.instanceId || ticket.id !== reader.ticketId || ticket.state !== 'open'
    || ticket.constraint) throw denied()
  return { ticket, assignment }
}

export async function memoryWorkerIn(tx: AsyncTx, reader: WorkerReader) {
  const { ticket, assignment } = await currentWorkerIn(tx, reader)
  const index = await tx.get<WorkLink>('work-ticket', reader.ticketId)
  if (!index?.workItemId || index.ticketId !== undefined && index.ticketId !== reader.ticketId) throw denied()
  const { ticketId, brief } = await memoryWorkIn(tx, index.workItemId)
  if (ticketId !== reader.ticketId || index.workBriefId !== brief.id) throw denied()
  const access = await tx.get<{ enabled: boolean; revision: number }>('product-memory-access', index.workItemId)
  if (!access?.enabled) throw denied()
  return { workItemId: index.workItemId, accessRevision: access.revision, brief,
    workVersion: digest([ticketId, brief.id, ticket.directionVersion ?? 0, access.revision]),
    version: digest([reader.ticketId, assignment.id, assignment.sessionId, assignment.generation ?? null,
      ticket.directionVersion ?? 0, access.revision]) }
}

export async function memoryWorkCurrentIn(tx: AsyncTx, workItemId: string, version: string) {
  const { ticketId, brief } = await memoryWorkIn(tx, workItemId)
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const access = await tx.get<{ enabled: boolean; revision: number }>('product-memory-access', workItemId)
  return !!access?.enabled && ticket?.instanceId === tx.instanceId && ticket.id === ticketId
    && digest([ticketId, brief.id, ticket.directionVersion ?? 0, access.revision]) === version
}

async function registered(tx: AsyncTx, kind: 'workspace' | 'project', id: unknown) {
  identifier(id, `${kind}Id`)
  const record = id.startsWith(`${kind}-`) && await tx.get<{
    id: string; revision: number; projectIds?: string[]; environmentIds?: string[]
  }>('workspace-registry', id)
  if (!record || record.id !== id) throw denied()
  return record
}

async function accessIn(tx: AsyncTx, identity: unknown, personal: boolean, workspaceId?: unknown, projectId?: unknown,
  environmentId?: string, owner = false): Promise<Access> {
  const scopes: ProjectIndexScope[] = personal ? [{ kind: 'global' }] : []
  const workspace = workspaceId === undefined ? undefined : await registered(tx, 'workspace', workspaceId)
  const project = projectId === undefined ? undefined : await registered(tx, 'project', projectId)
  if (workspace && project && !workspace.projectIds?.includes(project.id)) throw denied()
  if (environmentId && !project?.environmentIds?.includes(environmentId)) throw denied()
  if (workspace) scopes.push({ kind: 'workspace', workspaceId: workspace.id })
  if (project) scopes.push({ kind: 'project', projectId: project.id })
  return { scopes, owner, version: digest([tx.instanceId, identity, scopes, workspace?.revision ?? null, project?.revision ?? null]) }
}

export async function memoryMainReaderIn(tx: AsyncTx, reader: MainReader) {
  identifier(reader.sessionId, 'sessionId')
  const state = await memoryMainIn(tx, reader.conversationId)
  if (state.mainSessionId !== reader.sessionId || reader.generation !== undefined && state.generation !== reader.generation) throw denied()
  if (reader.messageId === undefined) return { state, workspace: reader.workspace }
  identifier(reader.messageId, 'messageId')
  const prefix = mainPrefix(reader.conversationId ?? 'main')
  const link = await tx.get<{ commandKey: string }>('main-message-command', prefix + reader.messageId)
  if (!link || state.activeCommand !== link.commandKey) throw denied()
  const command = await tx.get<{ messageId: string; status: string; workspace?: WorkspaceSnapshot; text?: string; clientId?: string }>(
    'main-command', prefix + link.commandKey)
  if (!command || command.messageId !== reader.messageId || command.status !== 'running') throw denied()
  return { state, workspace: command.workspace, userText: command.clientId ? undefined : command.text }
}

export async function memoryRouterIn(tx: AsyncTx, reader: RouterReader) {
  identifier(reader.sessionId, 'sessionId')
  identifier(reader.routerSessionId, 'routerSessionId')
  identifier(reader.workBriefId, 'workBriefId')
  const state = await tx.get<WorkRouterSessionState>('work-router-state', reader.routerSessionId)
  const brief = await tx.get<MainWorkBrief>('work-brief', reader.workBriefId)
  if (!state || state.pendingHandoffId || state.routerSessionId !== reader.routerSessionId
    || state.sessionId !== reader.sessionId || state.generation !== reader.generation
    || !brief || brief.id !== reader.workBriefId || brief.routerSessionId !== reader.routerSessionId || brief.instanceId !== tx.instanceId) throw denied()
  const owner = await briefOwner(tx, brief)
  if (owner.routerSessionId !== reader.routerSessionId) throw denied()
  return { brief, owner }
}

async function roleAccess(tx: AsyncTx, reader: ProjectReader) {
  identifier(reader.sessionId, 'sessionId')
  let workspace: WorkspaceSnapshot | undefined
  let revision: number | string
  if (reader.role === 'main') {
    const access = await memoryMainReaderIn(tx, reader)
    workspace = access.workspace
    revision = access.state.generation ?? 0
  } else if (reader.role === 'router') {
    const { brief } = await memoryRouterIn(tx, reader)
    workspace = brief.workspace
    revision = reader.generation
  } else if (reader.role === 'worker') {
    const access = await memoryWorkerIn(tx, reader)
    workspace = access.brief.workspace
    revision = access.version
  } else throw denied()
  if (workspace && (workspace.instanceId !== tx.instanceId || !workspace.workspaceId || !workspace.projectId || !workspace.environmentId)) throw denied()
  const identity = [reader.role, reader.sessionId, revision, reader.role === 'worker' ? reader.assignmentId : null,
    reader.role === 'router' ? reader.workBriefId : null, reader.role === 'main' ? reader.messageId ?? null : null]
  return accessIn(tx, identity, reader.role === 'main', workspace?.workspaceId, workspace?.projectId, workspace?.environmentId)
}

async function ownerAccess(tx: AsyncTx, input: Payload) {
  if (input.conversationId !== undefined) identifier(input.conversationId, 'conversationId')
  const main = await memoryMainIn(tx, input.conversationId)
  return accessIn(tx, ['owner', main.mainId, main.mainSessionId], true, input.workspaceId, input.projectId, undefined, true)
}

export interface ExternalMemoryScope {
  conversationId: string
  workspaceId?: string
  projectId?: string
  workItemId?: string
}

export async function externalMemoryScopeIn(tx: AsyncTx, scope: ExternalMemoryScope) {
  const { conversationId, workspaceId, projectId, workItemId } = scope
  const main = await memoryMainIn(tx, conversationId)
  if ((workspaceId === undefined) !== (projectId === undefined)) throw denied()
  if (workItemId !== undefined) {
    const { brief } = await memoryWorkIn(tx, workItemId)
    if (brief.mainId !== main.mainId || brief.workspace?.workspaceId !== workspaceId || brief.workspace?.projectId !== projectId) throw denied()
  }
  const access = await accessIn(tx, [main.mainId, main.mainSessionId, main.generation ?? 0], true, workspaceId, projectId)
  return { mainId: main.mainId, version: access.version, scopes: access.scopes }
}

async function scopeOf(tx: AsyncTx, value: unknown): Promise<ProjectIndexScope> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CoreError('INVALID_INPUT', 'Choose a memory scope.')
  const scope = value as Payload
  const fields = Object.keys(scope).length
  if (fields === 1 && scope.kind === 'global') return { kind: 'global' }
  if (fields === 2 && scope.kind === 'workspace') return { kind: 'workspace', workspaceId: (await registered(tx, 'workspace', scope.workspaceId)).id }
  if (fields === 2 && scope.kind === 'project') return { kind: 'project', projectId: (await registered(tx, 'project', scope.projectId)).id }
  throw new CoreError('INVALID_INPUT', 'Choose global preferences, a workspace or a project.')
}

function factKind(value: unknown): FactKind {
  if (value === 'fact' || value === 'decision' || value === 'occupancy' || value === 'outcome') return value
  throw new CoreError('INVALID_INPUT', 'Choose a fact, decision, occupancy or outcome.')
}

async function workEvidence(tx: AsyncTx, scope: ProjectIndexScope, kind: FactKind, workItemId: string,
  mainId?: string): Promise<WorkDetails & { source: WorkSource }> {
  const { brief, ticketId } = await memoryWorkIn(tx, workItemId)
  const reverse = await tx.get<WorkLink>('work-ticket', ticketId)
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (scope.kind !== 'project' || !brief.workspace || brief.workspace.instanceId !== tx.instanceId
    || brief.workspace.projectId !== scope.projectId || mainId && mainId !== brief.mainId
    || !ticket || ticket.id !== ticketId || ticket.instanceId !== tx.instanceId
    || reverse?.workBriefId !== brief.id || reverse.workItemId !== workItemId
    || reverse.ticketId !== undefined && reverse.ticketId !== ticketId) throw unavailable()
  const source: WorkSource = { kind: 'work', workItemId, ticketId, workBriefId: brief.id, directionVersion: ticket.directionVersion ?? 0 }
  if (kind === 'decision' || kind === 'fact') return { source }
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  if (!assignment || assignment.ticketId !== ticketId || ticket.constraint) throw unavailable()
  source.assignmentId = assignment.id
  if (kind === 'occupancy') {
    if (ticket.state !== 'open' || assignment.state !== 'running') throw unavailable()
    return { source, occupancy: { state: assignment.state, since: assignment.createdAt } }
  }
  const outcome = await tx.get<MainWorkOutcome>('work-outcome', workItemId)
  const report = await tx.get<ReadyReport>('report', ticketId)
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  if (!outcome || outcome.workBriefId !== brief.id || outcome.workItemId !== workItemId || outcome.ticketId !== ticketId
    || outcome.status !== 'success' || !report || report.kind !== 'ready' || report.id !== outcome.reportId
    || report.ticketId !== ticketId || report.assignmentId !== assignment.id || report.directionVersion !== ticket.directionVersion
    || intent?.ticketId !== ticketId || intent.state !== 'ready' || intent.reason !== 'ready-report') throw unavailable()
  source.reportId = report.id
  // Work cards are the disclosure boundary. Never expand a report into raw tools, private chat or asset handles.
  if (credentialLike(outcome.summary) || credentialLike(outcome.evidence)
    || outcome.artifacts.some(artifact => credentialLike(artifact.path))) throw unavailable()
  const evidence = { summary: contextSummary(outcome.summary, 1024), evidence: contextSummary(outcome.evidence, 1024),
    artifacts: outcome.artifacts.slice(0, 10).map(({ path, bytes, sha256 }) => ({ path: contextSummary(path, 256), bytes, sha256 })) }
  source.evidenceHash = digest(evidence)
  return { source, evidence }
}

const prefixOf = (scope: ProjectIndexScope) => `scope:${digest(scope)}:`
function audiences(fact: Fact): ProjectIndexScope[] {
  return [fact.scope, ...fact.projectIds.map(projectId => ({ kind: 'project' as const, projectId }))]
}

async function saveFact(tx: AsyncTx, input: Payload, id: string, revision: number, now: number): Promise<Fact> {
  if (input.conversationId !== undefined) identifier(input.conversationId, 'conversationId')
  const main = await memoryMainIn(tx, input.conversationId)
  const scope = await scopeOf(tx, input.scope)
  const kind = factKind(input.kind ?? 'fact')
  if (typeof input.text !== 'string' || !input.text.trim() || Buffer.byteLength(input.text) > 4096) {
    throw new CoreError('INVALID_INPUT', 'Publish up to 4096 bytes of fact text.')
  }
  if (credentialLike(input.text)) throw new CoreError('MEMORY_SENSITIVE', 'Keep credentials in the protected credential store.')
  const { expiresAt } = input
  if (expiresAt !== undefined && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > 8.64e15)) {
    throw new CoreError('INVALID_INPUT', 'Choose a future expiration date.')
  }
  let source: Fact['source'] = { kind: 'main', conversationId: main.conversationId ?? 'main' }
  if (input.workItemId !== undefined || kind === 'outcome' || kind === 'occupancy') {
    identifier(input.workItemId, 'workItemId')
    source = (await workEvidence(tx, scope, kind, input.workItemId, main.mainId)).source
  }
  // A grant covers the reviewed content only. Publishing a revision requires a new sharing decision.
  return { id, scope, kind, text: input.text.trim(), source, revision, updatedAt: now, projectIds: [],
    ...(expiresAt !== undefined ? { expiresAt } : {}) }
}

async function shareFact(tx: AsyncTx, fact: Fact, value: unknown, now: number): Promise<Fact> {
  if (fact.scope.kind !== 'project' || !Array.isArray(value) || value.length > 20 || new Set(value).size !== value.length) {
    throw new CoreError('INVALID_INPUT', 'Choose up to 20 distinct projects for this fact.')
  }
  const projectIds: string[] = []
  if (value.some(id => !fact.projectIds.includes(id)) && !await currentWork(tx, fact, now)) throw unavailable()
  for (const id of value) {
    const project = await registered(tx, 'project', id)
    if (project.id === fact.scope.projectId) throw new CoreError('INVALID_INPUT', 'Choose a different project for sharing.')
    projectIds.push(project.id)
  }
  return { ...fact, projectIds: projectIds.sort(), revision: fact.revision + 1, updatedAt: now }
}

async function mutate(tx: AsyncTx, endpoint: Endpoint, input: Payload, now: number): Promise<MutationResult> {
  identifier(input.commandId, 'commandId')
  const key = `command:${digest(input.commandId)}`
  const fingerprint = digest([endpoint, input])
  const receipt = await tx.get<Receipt>('project-index', key)
  if (receipt) {
    if (receipt.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This index command was already used.')
    return receipt.result
  }
  const create = endpoint === 'project-index-save' && input.id === undefined
  const id = create ? `fact-${randomUUID()}` : input.id
  identifier(id, 'id')
  if (!id.startsWith('fact-')) throw unavailable()
  const prior = create ? undefined : await tx.get<Fact>('project-index', id)
  if (!create && !prior) throw unavailable()
  if (input.expectedRevision !== (prior?.revision ?? 0) && !(create && input.expectedRevision === undefined)) {
    throw new CoreError('MEMORY_STALE', 'This fact changed. Reload it before editing.')
  }
  const revision = (prior?.revision ?? 0) + 1
  const next = endpoint === 'project-index-save' ? await saveFact(tx, input, id, revision, now)
    : endpoint === 'project-index-share' ? await shareFact(tx, prior!, input.projectIds, now) : undefined
  // Scope postings contain references only. Replace postings, content and retry receipt in one transaction.
  if (prior) {
    for (const scope of audiences(prior)) await tx.remove('project-index', prefixOf(scope) + id)
    await tx.remove('project-index', id)
  }
  if (next) {
    await tx.insert('project-index', id, next)
    for (const scope of audiences(next)) await tx.insert('project-index', prefixOf(scope) + id, { id, revision })
  }
  const result: MutationResult = { id, revision, status: !next ? 'forgotten' : endpoint === 'project-index-share' ? 'shared' : 'saved' }
  await tx.insert('project-index', key, { fingerprint, result })
  return result
}

function visibility(fact: Fact, access: Access) {
  const scopes = new Set(access.scopes.map(prefixOf))
  if (scopes.has(prefixOf(fact.scope))) return 'origin'
  if (fact.scope.kind === 'project' && fact.projectIds.some(projectId => scopes.has(prefixOf({ kind: 'project', projectId })))) return 'shared'
}

async function currentWork(tx: AsyncTx, fact: Fact, now: number): Promise<WorkDetails | undefined> {
  if (fact.expiresAt !== undefined && fact.expiresAt <= now) return undefined
  if (fact.source.kind === 'main') return {}
  try {
    const { source, ...details } = await workEvidence(tx, fact.scope, fact.kind, fact.source.workItemId)
    if (digest(source) === digest(fact.source)) return details
  } catch (error) {
    if (!(error instanceof CoreError) || !['NOT_FOUND', 'MEMORY_DENIED'].includes(error.code)) throw error
  }
  return undefined
}

function metadata(fact: Fact, access: Access, shared: boolean) {
  const { id, kind, scope, revision, updatedAt, source } = fact
  return { id, kind, scope, revision, updatedAt, ...(fact.expiresAt !== undefined ? { expiresAt: fact.expiresAt } : {}),
    source: source.kind === 'work' ? { kind: source.kind, workItemId: source.workItemId, directionVersion: source.directionVersion,
      ...(!shared && source.reportId ? { reportId: source.reportId } : {}) } : source,
    ...(shared ? { shared: true } : access.owner ? { projectIds: fact.projectIds } : {}) }
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase()
async function queryIn(tx: AsyncTx, access: Access, input: Payload, now: number, recall?: RecallScore) {
  const { after, query = '', limit = 5, workItemId, scope, source } = input
  if (source !== undefined && source !== 'main' && source !== 'work') {
    throw new CoreError('INVALID_INPUT', 'Choose main or work as the source.')
  }
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20
    || typeof query !== 'string' || Buffer.byteLength(query) > 256
    || scope !== undefined && scope !== 'global' && scope !== 'workspace' && scope !== 'project') {
    throw new CoreError('INVALID_INPUT', 'Choose a scope, up to 256 bytes of search text and 1–20 results.')
  }
  if (after !== undefined) identifier(after, 'after')
  if (workItemId !== undefined) identifier(workItemId, 'workItemId')
  const kind = input.kind === undefined ? undefined : factKind(input.kind)
  const phrase = normalize(query.trim())
  const terms = phrase.split(/\s+/u)
  const results: Array<ReturnType<typeof metadata> & { summary: string; score: number }> = []
  for (const audience of access.scopes) {
    if (scope && audience.kind !== scope) continue
    const prefix = prefixOf(audience)
    let cursor = prefix
    let scanned = 0
    for (;;) {
      const page: PostingPage = await tx.scan<Posting>('project-index', { after: cursor, limit: 100 })
      for (const row of page.items) {
        if (!row.id.startsWith(prefix)) break
        if (++scanned > 1000) throw new CoreError('MEMORY_BUDGET', 'Search exceeded the project index budget.')
        const fact = await tx.get<Fact>('project-index', row.value.id)
        if (!fact || row.id !== prefix + fact.id || fact.revision !== row.value.revision || kind && kind !== fact.kind
          || source && fact.source.kind !== source
          || workItemId && (fact.source.kind !== 'work' || fact.source.workItemId !== workItemId)) continue
        const visible = visibility(fact, access)
        if (!visible) continue
        const work = await currentWork(tx, fact, now)
        if (!work) continue
        const evidence = visible === 'origin' && work.evidence
        const text = normalize(fact.text)
        const searchable = evidence ? normalize([fact.text, evidence.summary, evidence.evidence,
          ...evidence.artifacts.map(artifact => artifact.path)].join('\n')) : text
        if (!terms.every(term => searchable.includes(term))) continue
        const score = recall ? recall(searchable) : !phrase ? 0 : text === phrase ? 3 : text.startsWith(phrase) ? 2 : text.includes(phrase) ? 1 : 0
        if (recall && !score) continue
        results.push({ ...metadata(fact, access, visible === 'shared'), summary: contextSummary(fact.text), score })
      }
      if (!page.cursor?.startsWith(prefix)) break
      cursor = page.cursor
    }
  }
  results.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  const version = digest([access.version, phrase, scope ?? null, kind ?? null, workItemId ?? null,
    ...(source ? [source] : []),
    results.map(item => [item.id, item.revision])])
  const offset = contextOffset(after, version, results.length)
  const end = offset + limit
  return { items: results.slice(offset, end), ...(end < results.length ? { cursor: `${end}:${version}` } : {}) }
}

async function readIn(tx: AsyncTx, access: Access, input: Payload, now: number) {
  const { id, after, maxBytes = 2048 } = input
  identifier(id, 'id')
  if (after !== undefined) identifier(after, 'after')
  if (typeof maxBytes !== 'number' || !Number.isInteger(maxBytes) || maxBytes < 4 || maxBytes > 4096) {
    throw new CoreError('INVALID_INPUT', 'Read 4–4096 bytes per page.')
  }
  const fact = id.startsWith('fact-') ? await tx.get<Fact>('project-index', id) : undefined
  const visible = fact && visibility(fact, access)
  if (!fact || !visible || fact.id !== id) throw unavailable()
  const work = await currentWork(tx, fact, now)
  if (!work) throw unavailable()
  const bytes = Buffer.from(fact.text)
  const version = digest([access.version, id, fact.revision, fact.source])
  const offset = contextOffset(after, version, bytes.length)
  return { ...metadata(fact, access, visible === 'shared'), ...contextPage(bytes.subarray(offset), offset, maxBytes, bytes.length, version),
    ...(visible === 'origin' && offset === 0 ? work : {}) }
}

export interface MemoryFactReference {
  id: string
  revision: number
  scope: ProjectIndexScope
  workspaceId?: string
  expiresAt?: number
}

/** A shared preview cannot be republished as a new source of authority. */
export async function memoryFactIn(tx: AsyncTx, reader: ProjectReader, id: string, now: number) {
  const access = await roleAccess(tx, reader)
  const item = await readIn(tx, access, { id, maxBytes: 4096 }, now)
  if ('shared' in item && item.shared) throw denied()
  const workspace = access.scopes.find(scope => scope.kind === 'workspace')
  const ref: MemoryFactReference = { id: item.id, revision: item.revision, scope: item.scope,
    ...(item.scope.kind === 'project' && workspace ? { workspaceId: workspace.workspaceId } : {}),
    ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}) }
  return { ref, kind: item.kind, text: item.text, evidence: item.evidence?.evidence }
}

export async function memoryFactScopeIn(tx: AsyncTx, ref: MemoryFactReference, reader?: MemoryFactReader) {
  try {
    await scopeOf(tx, ref.scope)
    if (ref.scope.kind === 'project' && ref.workspaceId) {
      const workspace = await registered(tx, 'workspace', ref.workspaceId)
      if (!workspace.projectIds?.includes(ref.scope.projectId)) return false
    }
    if (!reader) return true
    const access = reader.role === 'external' ? reader : await roleAccess(tx, reader)
    if (reader.role === 'external' && ref.workspaceId && !reader.scopes.some(scope =>
      scope.kind === 'workspace' && scope.workspaceId === ref.workspaceId)) return false
    return access.scopes.some(scope => prefixOf(scope) === prefixOf(ref.scope))
  } catch (error) {
    if (error instanceof CoreError && ['MEMORY_DENIED', 'NOT_FOUND'].includes(error.code)) return false
    throw error
  }
}

export async function memoryFactCurrentIn(tx: AsyncTx, ref: MemoryFactReference, now: number, reader?: MemoryFactReader) {
  const fact = await tx.get<Fact>('project-index', ref.id)
  if (!fact || fact.id !== ref.id || fact.revision !== ref.revision || digest(fact.scope) !== digest(ref.scope)) return false
  return await memoryFactScopeIn(tx, ref, reader) && !!await currentWork(tx, fact, now)
}

function checkFields(input: Payload, fields: readonly string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !fields.includes(key))) {
    throw new CoreError('INVALID_INPUT', 'Use only the supported project index fields.')
  }
}

export class ProjectIndex {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly now = Date.now) {}

  async dispatch(endpoint: keyof typeof projectIndexFields, input: Payload) {
    if (!Object.hasOwn(projectIndexFields, endpoint)) throw new CoreError('INVALID_INPUT', 'Unknown project index operation.')
    checkFields(input, projectIndexFields[endpoint])
    if (input.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This index belongs to another Instance.')
    if (endpoint === 'project-index-query') return this.storage.transaction(this.instanceId, async tx => queryIn(tx, await ownerAccess(tx, input), input, this.now()))
    if (endpoint === 'project-index-read') return this.storage.transaction(this.instanceId, async tx => readIn(tx, await ownerAccess(tx, input), input, this.now()))
    return commandTransaction(this.storage, this.instanceId, tx => mutate(tx, endpoint, input, this.now()))
  }

  async query(reader: ProjectReader, input: Payload = {}) {
    checkFields(input, [...filters, 'after'])
    return this.storage.transaction(this.instanceId, async tx => queryIn(tx, await roleAccess(tx, reader), input, this.now()))
  }

  async read(reader: ProjectReader, input: Payload) {
    checkFields(input, ['id', 'after', 'maxBytes'])
    return this.storage.transaction(this.instanceId, async tx => readIn(tx, await roleAccess(tx, reader), input, this.now()))
  }

  tools(reader: ProjectReader): NativeTool[] {
    return [
      { name: 'query_project_index', description: 'Find published facts in your current scope. Filter scope by global, workspace or project and kind by fact, decision, occupancy or outcome. Omit query to browse by source (main or work) or scope. Use the returned cursor as after.',
        parameters: { query: { type: 'string' }, scope: { type: 'string' }, kind: { type: 'string' }, source: { type: 'string' },
          workItemId: { type: 'string' }, limit: { type: 'number' }, after: { type: 'string' } },
        execute: async (args, signal) => { signal.throwIfAborted(); return JSON.stringify(await this.query(reader, args)) } },
      bindRecall({ name: 'read_project_index', description: 'Read a published fact and its authorized work evidence. Use the page cursor as after. Work references confer no execution rights.',
        parameters: { id: { type: 'string', required: true }, after: { type: 'string' }, maxBytes: { type: 'number' } },
        execute: async (args, signal) => { signal.throwIfAborted(); return JSON.stringify(await this.read(reader, args)) } },
      reader, score => this.storage.transaction(this.instanceId, async tx => {
        const page = await queryIn(tx, await roleAccess(tx, reader), { limit: 8 }, this.now(), score)
        return page.items.map(item => ({ id: item.id, scope: item.scope.kind, revision: item.revision,
          fact: { id: item.id, revision: item.revision },
          snippet: item.summary, score: item.score }))
      })),
    ]
  }
}
