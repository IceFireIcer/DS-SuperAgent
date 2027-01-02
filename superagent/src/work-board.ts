import { createHash } from 'node:crypto'
import type { ClientIdentity } from './client-access.js'
import { activeConversations } from './conversation-organization.js'
import { redactObservationText } from './context-observations.js'
import type { ExecutionEnvironment } from './environment.js'
import type { MainBinding } from './main-conversation.js'
import { conversationView, navigationScope, type MainConversationIndex } from './main-navigation.js'
import type { MainSourceHandoff } from './main-source.js'
import { CoreError, identifier, type Work } from './model.js'
import { readResultReviewSummary, type ResultReviewAccess } from './result-review.js'
import type { AsyncTx, Storage } from './storage.js'
import { boardFacts, boardNotes, boardStates, boardTicket, type BoardAccess } from './work-board-facts.js'
import type { MainWorkBrief, MainWorkItem, MainWorkSplit } from './work-delegation.js'
import { readWorkGraph } from './work-graph.js'
import { verifyDependencyFiles, type ArtifactCheck } from './work-dependencies.js'

export interface WorkBoardRequest {
  instanceId: string
  conversationId?: string
  scope: 'conversation' | 'project' | 'all'
  query?: string
  sort?: 'recent' | 'oldest'
  workspaceId?: string
  projectId?: string
  originConversationId?: string
  status?: string
  source?: string
  deviceId?: string
  after?: string
  limit?: number
  focusItem?: string
}

interface BoardOptions {
  storage: Storage
  environments?: readonly ExecutionEnvironment[]
  actorId: string
  sourceInstanceId: string
  clientId?: string | undefined
  canAnswer?: boolean
  personal?: ResultReviewAccess['personal']
  conversationIn(tx: AsyncTx, id: string): Promise<{ binding: MainBinding; index: MainConversationIndex }>
  canReadTicket(trigger: Work['trigger']): boolean
  deliveries: BoardAccess['deliveries']
}

const invalid = () => new CoreError('INVALID_INPUT', 'Check the Work filters and page size.')
const stale = () => new CoreError('INVALID_INPUT', 'Refresh the work list and try again.')
const states = new Set<string>([...Object.keys(boardStates), ...Object.values(boardStates)])

function validate(request: WorkBoardRequest) {
  if (!request || !['conversation', 'project', 'all'].includes(request.scope)
    || request.sort !== undefined && !['recent', 'oldest'].includes(request.sort)
    || request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 50)
    || request.query !== undefined && (typeof request.query !== 'string' || request.query.length > 256)
    || request.status !== undefined && !states.has(request.status)
    || request.after !== undefined && (typeof request.after !== 'string' || request.after.length > 4096 || request.focusItem !== undefined)) throw invalid()
  for (const field of ['instanceId', 'conversationId', 'workspaceId', 'projectId', 'originConversationId', 'source', 'deviceId', 'focusItem'] as const) {
    if (request[field] !== undefined) identifier(request[field], field)
  }
}

async function origins(tx: AsyncTx, scope: string, request: WorkBoardRequest, options: BoardOptions) {
  const currentId = request.conversationId ?? 'main'
  const candidates: MainConversationIndex[] = []
  let after: string | undefined
  do {
    const page = await tx.scan<MainConversationIndex>('main-conversation', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value } of page.items) {
      if (value.conversationId !== id || request.scope === 'conversation' && id !== currentId) continue
      candidates.push(value)
    }
    after = page.cursor
  } while (after)
  const byMain = new Map<string, MainConversationIndex>()
  for (const candidate of await activeConversations(tx, scope, candidates)) {
    try {
      const { binding, index } = await options.conversationIn(tx, candidate.conversationId)
      if (binding.instanceId !== tx.instanceId || binding.mainId !== candidate.mainId || index.mainId !== binding.mainId
        || binding.conversationId !== candidate.conversationId || index.conversationId !== candidate.conversationId) continue
      const { title } = await conversationView(tx, index, scope)
      byMain.set(index.mainId, { ...index, title })
    } catch (error) {
      // An adopted native conversation can move out of the authorized directory independently of other projects.
      if (!(error instanceof CoreError) || !['NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) throw error
    }
  }
  const current = [...byMain.values()].find(row => row.conversationId === currentId)
  return { byMain, current }
}

async function sourceOf(tx: AsyncTx, brief: MainWorkBrief) {
  if (!brief.sourceHandoffId) return 'main'
  const handoff = await tx.get<MainSourceHandoff>('main-source-handoff', brief.sourceHandoffId)
  if (!handoff || handoff.id !== brief.sourceHandoffId || handoff.instanceId !== tx.instanceId || handoff.mainId !== brief.mainId
    || handoff.workBriefId && handoff.workBriefId !== brief.id) return 'unconfirmed'
  return handoff.sourceInstanceId
}

async function collect(tx: AsyncTx, request: WorkBoardRequest, options: BoardOptions, access: BoardAccess,
  { byMain, current }: Awaited<ReturnType<typeof origins>>) {
  const rows = []
  const seen = new Set<string>()
  const workspaceNames = new Map<string, string>()
  let after: string | undefined
  do {
    const page = await tx.scan<MainWorkBrief>('work-brief', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value: brief } of page.items) {
      const origin = byMain.get(brief.mainId)
      if (!origin || brief.id !== id || brief.instanceId !== tx.instanceId || brief.workspace && brief.workspace.instanceId !== tx.instanceId
        || brief.authorization && (brief.authorization.kind !== 'authorized-main-actor' || brief.authorization.actorId !== options.actorId
          || brief.authorization.sourceInstanceId !== options.sourceInstanceId)) continue
      const split = await tx.get<MainWorkSplit>('work-split', id)
      if (split && (split.workBriefId !== id || brief.sourceEventId && brief.sourceEventId !== split.sourceEventId)) continue
      const source = await sourceOf(tx, brief)
      for (const itemId of split?.itemIds ?? [id]) {
        if (seen.has(itemId)) continue
        const item = split && await tx.get<MainWorkItem>('work-item', itemId)
        if (split && (!item || item.id !== itemId || item.workBriefId !== id || item.sourceEventId !== split.sourceEventId)) continue
        const work = await boardTicket(tx, id, itemId, options.canReadTicket)
        if (!work || !brief.authorization && !work.trigger) continue
        const project = brief.workspace ?? work.trigger?.workspace
        if (project && project.instanceId !== tx.instanceId || request.scope === 'project'
          && (!current?.projectId || project?.projectId !== current.projectId)) continue
        const workspaceId = project?.workspaceId
        if (workspaceId && !workspaceNames.has(workspaceId)) {
          const current = await tx.get<{ id: string; name: string; projectIds: string[] }>('workspace-registry', workspaceId)
          const name = current?.id === workspaceId && current.projectIds?.includes(project.projectId) ? current.name : undefined
          workspaceNames.set(workspaceId, name || project.workspaceName || workspaceId)
        }
        seen.add(itemId)
        rows.push({ ...await boardFacts(tx, brief, itemId, work, access), workBriefId: id,
          conversationId: origin.conversationId, mainId: origin.mainId, conversationTitle: origin.title,
          goal: redactObservationText(item?.goal ?? brief.goal), createdAt: brief.createdAt ?? item?.createdAt ?? 0,
          source, projectId: project?.projectId, projectName: project?.projectName, workspaceId,
          workspaceName: workspaceId ? workspaceNames.get(workspaceId) : project?.workspaceName })
      }
    }
    after = page.cursor
  } while (after)
  return rows
}

type Row = Awaited<ReturnType<typeof collect>>[number]
type Edge = Pick<Row, 'createdAt' | 'id'>
const compare = (a: Edge, b: Edge) => a.createdAt - b.createdAt || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1)
const edge = ({ createdAt, id }: Edge) => ({ createdAt, id })
const validEdge = (value: Edge) => value && Number.isSafeInteger(value.createdAt) && typeof value.id === 'string'

function readCursor(encoded: string, scope: string) {
  let value: { scope: string; newest: Edge; at: Edge; move: 'next' | 'previous' | 'keep' }
  try { value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) } catch { throw stale() }
  if (value?.scope !== scope || !validEdge(value.newest) || !validEdge(value.at) || !['next', 'previous', 'keep'].includes(value.move)) throw stale()
  return value
}

function filters(rows: Row[]) {
  const workspaces = new Map<string, string>()
  const projects = new Map<string, string>()
  const conversations = new Map<string, string>()
  const sources = new Set<string>()
  const devices = new Map<string, string | undefined>()
  for (const row of rows) {
    if (row.workspaceId) workspaces.set(row.workspaceId, row.workspaceName || row.workspaceId)
    if (row.projectId) projects.set(row.projectId, row.projectName || row.projectId)
    conversations.set(row.conversationId, row.conversationTitle)
    sources.add(row.source)
    if (row.deviceId) devices.set(row.deviceId, row.deviceKind)
  }
  return { workspaces: [...workspaces], projects: [...projects], conversations: [...conversations], sources: [...sources], devices: [...devices] }
}

function pageOf(rows: Row[], request: WorkBoardRequest, identity: string) {
  const { sort = 'recent', limit = 25, workspaceId, projectId, originConversationId, status, source, deviceId } = request
  const query = request.query?.trim().toLowerCase() ?? ''
  const scope = createHash('sha256').update(JSON.stringify([identity, request.scope, sort, query, projectId, originConversationId,
    status, source, deviceId, ...(workspaceId ? [workspaceId] : [])])).digest('hex')
  const cursor = request.after === undefined ? undefined : readCursor(request.after, scope)
  const matching = rows.filter(row => (!workspaceId || row.workspaceId === workspaceId) && (!projectId || row.projectId === projectId)
    && (!originConversationId || row.conversationId === originConversationId) && (!status || row.state === status || row.status === status)
    && (!source || row.source === source) && (!deviceId || row.deviceId === deviceId)
    && (!query || [row.goal, row.evidence, row.projectName, row.workspaceName, row.conversationTitle, row.question?.attention.question,
      row.deviceId, row.source, row.ticketId, row.id].some(value => value?.toLowerCase().includes(query))))
  const order = (a: Edge, b: Edge) => (sort === 'recent' ? -1 : 1) * compare(a, b)
  const sorted = matching.filter(row => !cursor || compare(row, cursor.newest) <= 0).sort(order)
  const newest = cursor?.newest ?? (sort === 'recent' ? sorted[0] : sorted.at(-1))
  const token = (row: Row, move: string) => Buffer.from(JSON.stringify({ scope, newest: edge(newest!), at: edge(row), move })).toString('base64url')
  let start = 0
  let end = limit
  if (cursor) {
    const boundary = sorted.findIndex(row => order(row, cursor.at) >= (cursor.move === 'next' ? 1 : 0))
    const offset = boundary === -1 ? sorted.length : boundary
    start = cursor.move === 'previous' ? Math.max(0, offset - limit) : offset
    end = cursor.move === 'previous' && offset ? offset : start + limit
    if (start === sorted.length) start = Math.max(0, start - limit)
  } else if (request.focusItem) {
    const target = sorted.findIndex(row => row.id === request.focusItem)
    start = Math.floor(Math.max(target, 0) / limit) * limit
    end = start + limit
  }
  const items = sorted.slice(start, end)
  const first = items[0]
  const last = items.at(-1)
  return { items, start, total: sorted.length, newer: matching.length - sorted.length, filters: filters(rows),
    ...(first ? { anchor: token(first, 'keep') } : {}), ...(first && start ? { previous: token(first, 'previous') } : {}),
    ...(last && start + items.length < sorted.length ? { cursor: token(last, 'next') } : {}) }
}

export async function authorizedWorkIn(tx: AsyncTx, options: BoardOptions) {
  const request: WorkBoardRequest = { instanceId: tx.instanceId, scope: 'all' }
  const scope = await navigationScope(tx, options.actorId)
  const available = await origins(tx, scope, request, options)
  return collect(tx, request, options, { actorId: options.actorId, sourceInstanceId: options.sourceInstanceId,
    deliveries: options.deliveries, writable: false, canAnswer: false }, available)
}

export async function reportWorkIn(tx: AsyncTx, options: BoardOptions, workspaceId: string, projectId: string) {
  const rows = await authorizedWorkIn(tx, options)
  return rows.filter(row => row.workspaceId === workspaceId && row.projectId === projectId)
}

// Compute counts and page boundaries from the same authorized transaction. Only the visible page needs notes.
export async function readWorkBoard(request: WorkBoardRequest, options: BoardOptions) {
  validate(request)
  const proofs = new Map<string, ArtifactCheck>()
  const available = new Set<string>()
  const inspect = (check: ArtifactCheck) => {
    // Available and verified requirements can share the same physical file observation.
    const id = JSON.stringify([check.location, check.actorId, { ...check.proof, condition: undefined }])
    proofs.set(id, check)
    return available.has(id)
  }
  const first = await boardSnapshot(request, options, inspect)
  if (!proofs.size || !options.environments) return first
  // Inspect outside the storage lock. The second snapshot checks grants and
  // accepts the observation only if the file, report and direction still match.
  const readers = options.environments.filter(environment => environment.inspectArtifact)
  const signal = AbortSignal.timeout(10_000)
  const pending = [...proofs]
  for (let start = 0; start < pending.length && !signal.aborted; start += 4) {
    await Promise.all(pending.slice(start, start + 4).map(async ([id, proof]) => {
      if (await verifyDependencyFiles({ checks: [proof] }, readers, request.instanceId, signal)) available.add(id)
    }))
  }
  return boardSnapshot(request, options, inspect)
}

async function boardSnapshot(request: WorkBoardRequest, options: BoardOptions, inspect: (check: ArtifactCheck) => boolean) {
  const { actorId, clientId, sourceInstanceId, deliveries } = options
  return options.storage.transaction(request.instanceId, async tx => {
    const scope = await navigationScope(tx, actorId, clientId)
    const client = clientId !== undefined ? await tx.get<ClientIdentity>('client', clientId) : undefined
    const writable = clientId === undefined || !!client?.grants.some(grant => grant.instanceId === tx.instanceId && grant.capabilities.includes('command'))
    const available = await origins(tx, scope, request, options)
    const { current } = available
    const position = (await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0
    const access = { actorId, sourceInstanceId, deliveries, writable, canAnswer: options.canAnswer ?? true }
    const rows = await collect(tx, request, options, access, available)
    const identity = JSON.stringify([scope, sourceInstanceId, request.conversationId ?? 'main', current?.mainId,
      request.scope === 'project' ? current?.projectId : undefined])
    const page = pageOf(rows, request, identity)
    const items = []
    for (const row of page.items) {
      const summary = await readResultReviewSummary(tx, { instanceId: tx.instanceId, conversationId: row.conversationId,
        mainId: row.mainId, workBriefId: row.workBriefId, workItemId: row.id, ticketId: row.ticketId,
        directionVersion: row.directionVersion }, { remote: clientId !== undefined, canReadTicket: options.canReadTicket,
        ...(options.personal ? { personal: options.personal } : {}) })
      items.push({ ...row, notes: await boardNotes(tx, row, access), ...(summary ? { resultReview: summary } : {}) })
    }
    const graph = await readWorkGraph(tx, items, { ...options, inspect }, rows)
    if (scope !== await navigationScope(tx, actorId, clientId)) throw stale()
    return { ...page, items, graph, position, hasProject: Boolean(current?.projectId) }
  })
}
