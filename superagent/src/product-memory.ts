import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier } from './model.js'
import { bindRecall, type RecallScore } from './context-recall.js'
import {
  externalMemoryScopeIn, type ExternalMemoryScope, type MemoryFactReader,
  memoryFactCurrentIn, memoryFactIn, memoryFactScopeIn, memoryMainIn, memoryMainReaderIn, memoryRouterIn,
  memoryWorkCurrentIn, memoryWorkerIn, memoryWorkIn, ProjectIndex, type MemoryFactReference, type ProjectReader,
} from './project-index.js'
import {
  credentialLike, decodeMemoryExport, parseMemoryImport,
  type MemoryImportOrigin, type MemoryImportOriginalScope,
} from './product-memory-import.js'
import type { AsyncTx, Storage } from './storage.js'
import type { NativeTool } from './native-sessions.js'

export type MemoryScope = { kind: 'main'; conversationId?: string } | { kind: 'work'; workItemId: string }
  | { kind: 'shared'; main: boolean; conversationIds?: string[]; workItemIds: string[] }
export type MemoryOwnerScope = Extract<MemoryScope, { kind: 'main' | 'work' }>
export type MemoryReader = ProjectReader
export type MemorySideTarget = Extract<MemoryScope, { kind: 'main' | 'work' }>

export type MemorySource = { role: 'main'; conversationId: string; messageId?: string }
  | { role: 'worker'; workItemId: string } | { role: 'router'; workBriefId: string } | { role: 'user' }
type ProposalKind = 'fact' | 'lesson' | 'preference' | 'rule'
interface ProposalOptions { kind?: ProposalKind; factId?: string; factRevision?: number }
export interface MemoryConfirmation {
  status: 'confirmed' | 'corrected' | 'verified'
  source: MemorySource
  confirmedAt: number
  reason?: string
  proposalId?: string
}
interface MemoryContent {
  text?: string
  confirmation?: MemoryConfirmation
  fact?: MemoryFactReference
  originalFact?: MemoryFactReference
  workVersion?: string
  expiresAt?: number
}

export interface MemoryProvenance {
  batchId: string
  sourceItemId: string
  sourceHash: string
  originalOwner: string
  originalScope: MemoryImportOriginalScope
}
export interface MemoryEntry extends MemoryContent {
  id: string
  scope: MemoryScope
  ownerScope?: MemoryOwnerScope
  revision: number
  status: 'active' | 'forgotten'
  contentHash?: string
  provenance?: MemoryProvenance
  previous?: MemoryContent
  createdAt: number
  updatedAt: number
}
export interface MemoryProposal {
  id: string
  scope: Extract<MemoryScope, { kind: 'main' | 'work' }>
  text?: string
  reason?: string
  status: 'pending' | 'approved' | 'declined' | 'stale' | 'superseded' | 'forgotten'
  createdAt: number
  expiresAt: number
  accessRevision?: number
  assignmentId?: string
  sessionId: string
  kind?: ProposalKind
  version?: string
  router?: Extract<MemoryReader, { role: 'router' }>
  workVersion?: string
  fact?: MemoryFactReference
  conflict?: boolean
  source?: MemorySource
  dedupHash?: string
  evidenceHash?: string
  entryId?: string
}
export type ProposalResult = Pick<MemoryProposal, 'id' | 'status' | 'entryId'>
export type MemoryReview = Pick<MemoryProposal, 'id' | 'scope' | 'text' | 'reason' | 'status' | 'createdAt' | 'expiresAt'
  | 'kind' | 'fact' | 'conflict' | 'source'>
type ProposalOrigin = Pick<MemoryProposal, 'scope' | 'source' | 'router' | 'version' | 'assignmentId' | 'accessRevision' | 'workVersion'>
export interface WorkAccess { revision: number; enabled: boolean }
export interface MemoryImportBatch {
  id: string
  sourceHash: string
  sourceName: string
  origin: MemoryImportOrigin
  status: 'ready' | 'partial' | 'completed' | 'cancelled'
  itemIds: string[]
  createdAt: number
  updatedAt: number
}
export interface MemoryImportItem {
  id: string
  sourceId: string
  sourceHash: string
  originalScope: MemoryImportOriginalScope
  status: 'ready' | 'rejected' | 'imported' | 'conflict'
  text?: string
  reason?: string
  target?: MemoryScope
  entryId?: string
  existingMemoryId?: string
  existingBatchId?: string
}
interface MemoryImportSourceIdentity {
  id: string
  sourceId: string
  contentHash: string
  batchId: string
  itemId: string
  createdAt: number
}
interface Receipt { fingerprint: string; entryId?: string; proposalId?: string; batchId?: string; revision?: number; status: string }
interface MainState { instanceId: string; mainId: string; mainSessionId: string }
interface Assignment { id: string; sessionId: string; state: string }

const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const workAccessKey = (workItemId: string) => workItemId
const MAX_SCAN = 1000

function proposalOwner(reader: MemoryReader) {
  if (reader.role !== 'main') return reader
  return { role: reader.role, sessionId: reader.sessionId,
    ...(reader.messageId ? { messageId: reader.messageId } : {}),
    ...(reader.conversationId && reader.conversationId !== 'main' ? { conversationId: reader.conversationId } : {}) }
}

function scopeSource(scope: MemoryScope): MemorySource {
  if (scope.kind === 'main') return { role: 'main', conversationId: scope.conversationId ?? 'main' }
  if (scope.kind === 'work') return { role: 'worker', workItemId: scope.workItemId }
  return { role: 'user' }
}

function privateScope(entry: MemoryEntry): MemoryScope {
  // A direct share (including old data) may never have had a private reader.
  if (entry.scope.kind !== 'shared') return entry.scope
  return entry.ownerScope ?? { kind: 'shared', main: false, workItemIds: [] }
}

function sameScope(left: MemoryScope, right: MemoryScope) {
  return digest(left) === digest(right)
}

function proposalHash(text: string) {
  return digest(text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim())
}

function closedProposal(proposal: MemoryProposal, status: MemoryProposal['status'], entryId?: string): MemoryProposal {
  const { id, scope, createdAt, expiresAt, sessionId, dedupHash } = proposal
  const evidenceHash = proposal.fact ? digest([proposal.fact.id, proposal.fact.revision]) : proposal.evidenceHash
  return { id, scope, createdAt, expiresAt, sessionId, status, ...(entryId ? { entryId } : {}),
    ...(dedupHash ? { dedupHash } : {}), ...(evidenceHash ? { evidenceHash } : {}) }
}

function explicitRequest(userText: string | undefined, text: string) {
  const match = userText?.trim().match(/^(?:(?:please\s+)?remember(?:\s+that)?(?:\s*[:：]\s*|\s+)|(?:请|帮我|请帮我)?记住[：:，,\s]*)([\s\S]+)$/iu)
  return match?.[1]?.trim() === text
}

function requiresReview(text: string, kind: ProposalKind) {
  return kind === 'preference' || kind === 'rule'
    || /\b(?:always|never|must|shall|mandatory|required|prefer(?:s|red)?|do not)\b|必须|务必|严禁|不得|总是|永远|一律|偏好|更喜欢/iu.test(text)
}

function expiration(expiresAt: number | undefined, now: number) {
  if (expiresAt === undefined) return {}
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > 8.64e15) {
    throw new CoreError('INVALID_INPUT', 'Choose a future expiration date.')
  }
  return { expiresAt }
}

function validText(value: unknown, label: string, max = 4096): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > max) {
    throw new CoreError('INVALID_INPUT', `${label} needs 1–${max} bytes of text.`)
  }
  const text = value.trim()
  if (credentialLike(text)) {
    throw new CoreError('MEMORY_SENSITIVE', 'Credentials belong in the protected credential store, not memory.')
  }
  return text
}

function bounded(limit: number | undefined, max: number) {
  const value = limit ?? Math.min(20, max)
  if (!Number.isInteger(value) || value < 1 || value > max) throw new CoreError('INVALID_INPUT', `Choose a limit between 1 and ${max}.`)
  return value
}

function scopeOf(value: MemoryScope): MemoryScope {
  if (!value || typeof value !== 'object') throw new CoreError('INVALID_INPUT', 'Choose a memory owner.')
  if (value.kind === 'main' && Object.keys(value).length === 1) return { kind: 'main' }
  if (value.kind === 'main' && Object.keys(value).length === 2 && value.conversationId !== undefined) {
    identifier(value.conversationId, 'conversationId')
    return value.conversationId === 'main' ? { kind: 'main' } : { kind: 'main', conversationId: value.conversationId }
  }
  if (value.kind === 'work' && Object.keys(value).length === 2) {
    identifier(value.workItemId, 'workItemId')
    return { kind: 'work', workItemId: value.workItemId }
  }
  if (value.kind === 'shared' && Object.keys(value).every(key => ['kind', 'main', 'workItemIds', 'conversationIds'].includes(key))
    && typeof value.main === 'boolean' && Array.isArray(value.workItemIds)
    && (value.conversationIds === undefined || Array.isArray(value.conversationIds))
    && value.workItemIds.length + (value.conversationIds?.length ?? 0) <= 20) {
    const conversations = value.conversationIds ?? []
    value.workItemIds.forEach(id => identifier(id, 'workItemId'))
    conversations.forEach(id => identifier(id, 'conversationId'))
    if (conversations.includes('main') || new Set(conversations).size !== conversations.length) {
      throw new CoreError('INVALID_INPUT', 'Choose distinct additional Main conversations. The main flag selects the default conversation.')
    }
    if (new Set(value.workItemIds).size !== value.workItemIds.length) throw new CoreError('INVALID_INPUT', 'Shared work recipients must be unique.')
    return { kind: 'shared', main: value.main, workItemIds: [...value.workItemIds].sort(),
      ...(conversations.length ? { conversationIds: [...conversations].sort() } : {}) }
  }
  throw new CoreError('INVALID_INPUT', 'Choose Main, one work, or explicit shared recipients.')
}

function pageText(entry: MemoryEntry, after: string | undefined, maxBytes: number, accessVersion?: string) {
  if (!Number.isInteger(maxBytes) || maxBytes < 256 || maxBytes > 4096) throw new CoreError('INVALID_INPUT', 'Read 256–4096 bytes per page.')
  const text = entry.text!
  const version = digest([entry.id, entry.revision, text, ...(accessVersion ? [accessVersion] : [])])
  let offset = 0
  if (after !== undefined) {
    const [raw, hash, extra] = after.split(':')
    if (extra !== undefined || !/^(0|[1-9]\d*)$/u.test(raw ?? '') || hash !== version) {
      throw new CoreError('MEMORY_CURSOR_STALE', 'Memory changed since the last page; start over.')
    }
    offset = Number(raw)
  }
  const totalBytes = Buffer.byteLength(text)
  if (!Number.isSafeInteger(offset) || offset > totalBytes) throw new CoreError('INVALID_INPUT', 'The memory cursor is invalid.')
  let from = 0; let bytes = 0; let end = 0; let counted = 0
  for (const char of text) {
    const width = Buffer.byteLength(char)
    if (counted < offset) {
      if (counted + width > offset) throw new CoreError('INVALID_INPUT', 'The memory cursor splits a character.')
      counted += width; from += char.length; end = from; continue
    }
    if (bytes + width > maxBytes) break
    bytes += width; end += char.length; counted += width
  }
  if (counted !== offset + bytes) throw new CoreError('INVALID_INPUT', 'The memory cursor is invalid.')
  const truncated = offset + bytes < totalBytes
  return { id: entry.id, scope: entry.scope, revision: entry.revision,
    text: text.slice(from, end),
    pagination: { totalBytes, returnedBytes: bytes, truncated,
      ...(truncated ? { cursor: `${offset + bytes}:${version}` } : {}) } }
}

export class ProductMemory {
  readonly projectIndex: ProjectIndex
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly now = Date.now) {
    this.projectIndex = new ProjectIndex(storage, instanceId, now)
  }

  private async main(tx: AsyncTx) {
    const main = await tx.get<MainState>('main-state', 'main')
    if (!main || main.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'No current Main owns this memory.')
    return main
  }

  private async work(tx: AsyncTx, workItemId: string) {
    return (await memoryWorkIn(tx, workItemId)).ticketId
  }

  private async authorize(tx: AsyncTx, reader: MemoryReader): Promise<{ workItemId?: string; accessRevision?: number; version: string }> {
    if (reader?.role === 'main') {
      const { state } = await memoryMainReaderIn(tx, reader)
      return { version: digest([this.instanceId, state.mainId, state.mainSessionId, state.generation ?? 0]) }
    }
    if (reader?.role !== 'worker') throw new CoreError('MEMORY_DENIED', 'The role cannot read memory.')
    return memoryWorkerIn(tx, reader)
  }

  private async proposalIsCurrent(tx: AsyncTx, proposal: MemoryProposal) {
    if (proposal.expiresAt <= this.now()) return false
    try {
      if (proposal.router) {
        const { owner } = await memoryRouterIn(tx, proposal.router)
        return proposal.scope.kind === 'main' && (proposal.scope.conversationId ?? 'main') === (owner.conversationId ?? 'main')
          && !!proposal.fact && await memoryFactCurrentIn(tx, proposal.fact, this.now(), proposal.router)
      }
      if (proposal.scope.kind === 'main') {
        const state = await memoryMainIn(tx, proposal.scope.conversationId)
        return state.mainSessionId === proposal.sessionId && (!proposal.version
          || proposal.version === digest([state.mainId, state.mainSessionId, state.generation ?? 0]))
          && (!proposal.fact || await memoryFactCurrentIn(tx, proposal.fact, this.now()))
      }
      if (!proposal.assignmentId) return false
      const ticketId = await this.work(tx, proposal.scope.workItemId)
      const reader = { role: 'worker' as const, ticketId, assignmentId: proposal.assignmentId, sessionId: proposal.sessionId }
      const access = await memoryWorkerIn(tx, reader)
      return access.workItemId === proposal.scope.workItemId && access.accessRevision === proposal.accessRevision
        && (!proposal.version || proposal.version === access.version)
        && (!proposal.fact || await memoryFactCurrentIn(tx, proposal.fact, this.now(), reader))
    } catch (error) {
      if (error instanceof CoreError && ['MEMORY_DENIED', 'NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) return false
      throw error
    }
  }

  private async validity(tx: AsyncTx, content: MemoryContent, reader?: MemoryFactReader) {
    const now = this.now()
    if (content.expiresAt !== undefined && content.expiresAt <= now) return 'expired'
    if (content.fact && !await memoryFactCurrentIn(tx, content.fact, now, reader)) return 'conflict'
    if (content.originalFact && !await memoryFactScopeIn(tx, content.originalFact, reader)) return 'conflict'
    const source = content.confirmation?.source
    if (content.workVersion && source?.role === 'worker') {
      try {
        if (!await memoryWorkCurrentIn(tx, source.workItemId, content.workVersion)) return 'conflict'
      } catch (error) {
        if (error instanceof CoreError && ['NOT_FOUND', 'MEMORY_DENIED'].includes(error.code)) return 'conflict'
        throw error
      }
    }
    return 'current'
  }

  private async management(tx: AsyncTx, entry: MemoryEntry) {
    const { previous, workVersion: _version, contentHash: _hash, ...details } = entry
    return { ...details, validity: await this.validity(tx, entry),
      canUndo: !!previous?.text && await this.validity(tx, previous) === 'current' }
  }

  private visible(entry: MemoryEntry, reader: MemoryReader, workItemId?: string) {
    if (entry.status !== 'active' || !entry.text) return false
    if (reader.role === 'main') {
      const conversationId = reader.conversationId ?? 'main'
      return entry.scope.kind === 'main' && (entry.scope.conversationId ?? 'main') === conversationId
        || entry.scope.kind === 'shared' && (conversationId === 'main' ? entry.scope.main : entry.scope.conversationIds?.includes(conversationId))
    }
    return entry.scope.kind === 'work' && entry.scope.workItemId === workItemId
      || entry.scope.kind === 'shared' && entry.scope.workItemIds.includes(workItemId!)
  }

  private readerScope(scope: MemoryScope, reader: MemoryReader, workItemId?: string): MemoryScope {
    if (scope.kind !== 'shared') return scope
    if (reader.role === 'main') {
      const id = reader.conversationId ?? 'main'
      return { kind: 'shared', main: id === 'main', workItemIds: [], ...(id === 'main' ? {} : { conversationIds: [id] }) }
    }
    return { kind: 'shared', main: false, workItemIds: [workItemId!] }
  }

  private async sideReader(tx: AsyncTx, target: MemorySideTarget): Promise<{ reader: MemoryReader; workItemId?: string; version: string }> {
    if (target?.kind === 'main') {
      scopeOf(target)
      const main = await memoryMainIn(tx, target.conversationId)
      const reader: MemoryReader = { role: 'main', sessionId: main.mainSessionId, conversationId: target.conversationId ?? 'main' }
      const { version } = await this.authorize(tx, reader)
      return { reader, version }
    }
    if (target?.kind !== 'work' || Object.keys(target).length !== 2) {
      throw new CoreError('INVALID_INPUT', 'Choose Main or one work for a side query.')
    }
    identifier(target.workItemId, 'workItemId')
    const ticketId = await this.work(tx, target.workItemId)
    const assignment = await tx.get<Assignment>('assignment', ticketId)
    if (!assignment) throw new CoreError('MEMORY_DENIED', 'No current Worker can read this work memory.')
    const reader: MemoryReader = { role: 'worker', ticketId, assignmentId: assignment.id, sessionId: assignment.sessionId }
    const { workItemId, version } = await this.authorize(tx, reader)
    if (workItemId !== target.workItemId) throw new CoreError('MEMORY_DENIED', 'The Worker no longer owns this work memory.')
    return { reader, workItemId, version }
  }

  private async searchIn(tx: AsyncTx, reader: MemoryReader, workItemId: string | undefined, wanted: string[] | RecallScore, limit: number) {
    const matches: Array<{ id: string; scope: MemoryScope; snippet: string; score: number; fact?: Pick<MemoryFactReference, 'id' | 'revision'> }> = []
    let after: string | undefined
    for (let scanned = 0; scanned < MAX_SCAN; scanned += 100) {
      const page = await tx.scan<MemoryEntry>('product-memory', { limit: 100, ...(after ? { after } : {}) })
      for (const { value } of page.items) {
        if (!this.visible(value, reader, workItemId)) continue
        const text = value.text!.toLocaleLowerCase()
        const score = typeof wanted === 'function' ? wanted(text) : wanted.filter(token => text.includes(token)).length
        if (score && await this.validity(tx, value, reader) === 'current') {
          matches.push({ id: value.id, scope: this.readerScope(value.scope, reader, workItemId), snippet: value.text!.slice(0, 200), score,
            ...(value.fact ? { fact: { id: value.fact.id, revision: value.fact.revision } } : {}) })
        }
      }
      if (!page.cursor) break
      if (scanned + 100 >= MAX_SCAN) throw new CoreError('MEMORY_BUDGET', 'Search exceeded its bounded memory index.')
      after = page.cursor
    }
    return matches.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit)
  }

  async search(reader: MemoryReader, query: string, limit = 10) {
    const wanted = validText(query, 'Search', 256).toLocaleLowerCase().split(/\s+/u)
    bounded(limit, 20)
    return this.storage.transaction(this.instanceId, async tx => {
      const { workItemId } = await this.authorize(tx, reader)
      return this.searchIn(tx, reader, workItemId, wanted, limit)
    })
  }

  async recall(reader: MemoryReader, score: RecallScore) {
    return this.storage.transaction(this.instanceId, async tx => {
      const { workItemId } = await this.authorize(tx, reader)
      // Several approved memories may cite the same fact. Apply the role limit after merging with the index.
      const matches = await this.searchIn(tx, reader, workItemId, score, MAX_SCAN)
      return matches.map(({ scope, ...match }) => ({ ...match, scope: scope.kind }))
    })
  }

  async externalAccessIn(tx: AsyncTx, scope: ExternalMemoryScope) {
    const owner = await externalMemoryScopeIn(tx, scope)
    const target: MemorySideTarget = scope.workItemId === undefined ? { kind: 'main', conversationId: scope.conversationId }
      : { kind: 'work', workItemId: scope.workItemId }
    const { reader, workItemId, version } = await this.sideReader(tx, target)
    const factReader: MemoryFactReader = reader.role === 'main' ? { role: 'external', scopes: owner.scopes } : reader
    const read = async (id: string, revision: number) => {
      const entry = await tx.get<MemoryEntry>('product-memory', id)
      if (!entry || entry.id !== id || entry.revision !== revision || !this.visible(entry, reader, workItemId)
        || await this.validity(tx, entry, factReader) !== 'current') return undefined
      return entry.text
    }
    return { read, scopeKey: digest([tx.instanceId, owner.mainId, scope]), version: digest([owner.version, version]) }
  }

  async sideSearch(target: MemorySideTarget, query: string, limit = 10) {
    const wanted = validText(query, 'Search', 256).toLocaleLowerCase().split(/\s+/u)
    bounded(limit, 20)
    return this.storage.transaction(this.instanceId, async tx => {
      const { reader, workItemId } = await this.sideReader(tx, target)
      return this.searchIn(tx, reader, workItemId, wanted, limit)
    })
  }

  async sideRead(target: MemorySideTarget, id: string, after?: string, maxBytes = 4096) {
    identifier(id, 'memoryId')
    return this.storage.transaction(this.instanceId, async tx => {
      const { reader, workItemId, version } = await this.sideReader(tx, target)
      const entry = await tx.get<MemoryEntry>('product-memory', id)
      if (!entry || !this.visible(entry, reader, workItemId) || await this.validity(tx, entry, reader) !== 'current') {
        throw new CoreError('NOT_FOUND', 'The memory is unavailable in this scope.')
      }
      return { ...pageText(entry, after, maxBytes, version), scope: this.readerScope(entry.scope, reader, workItemId) }
    })
  }

  async read(reader: MemoryReader, id: string, after?: string, maxBytes = 4096) {
    identifier(id, 'memoryId')
    return this.storage.transaction(this.instanceId, async tx => {
      const { workItemId, version } = await this.authorize(tx, reader)
      const entry = await tx.get<MemoryEntry>('product-memory', id)
      if (!entry || !this.visible(entry, reader, workItemId) || await this.validity(tx, entry, reader) !== 'current') {
        throw new CoreError('NOT_FOUND', 'The memory is unavailable in this scope.')
      }
      return { ...pageText(entry, after, maxBytes, version), scope: this.readerScope(entry.scope, reader, workItemId) }
    })
  }

  async list(limit = 50, after?: string, query?: string) {
    bounded(limit, 100)
    if (after !== undefined) identifier(after, 'cursor')
    const terms = query === undefined || query.trim() === '' ? [] : validText(query, 'Search', 256).toLocaleLowerCase().split(/\s+/u)
    return this.storage.transaction(this.instanceId, async tx => {
      await this.main(tx)
      const entries: Awaited<ReturnType<ProductMemory['management']>>[] = []
      let cursor = after
      let scanned = 0
      while (scanned < MAX_SCAN && entries.length < limit) {
        const starting = cursor
        const page = await tx.scan<MemoryEntry>('product-memory', { limit: Math.min(100, limit - entries.length, MAX_SCAN - scanned),
          ...(cursor ? { after: cursor } : {}) })
        scanned += page.items.length
        for (const row of page.items) {
          cursor = row.id
          if (row.value.status === 'active' && row.value.text && terms.every(term => row.value.text!.toLocaleLowerCase().includes(term))) {
            entries.push({ ...await this.management(tx, row.value), text: row.value.text.slice(0, 200) })
          }
        }
        if (!page.cursor) return { items: entries }
        if (scanned >= MAX_SCAN || page.cursor === starting) throw new CoreError('MEMORY_BUDGET', 'The memory list exceeded its bounded scan.')
      }
      return { items: entries, ...(cursor ? { cursor } : {}) }
    })
  }

  async readUser(id: string, after?: string, maxBytes = 4096) {
    identifier(id, 'memoryId')
    return this.storage.transaction(this.instanceId, async tx => {
      await this.main(tx)
      const entry = await tx.get<MemoryEntry>('product-memory', id)
      if (!entry || entry.status !== 'active') throw new CoreError('NOT_FOUND', 'The memory was forgotten or does not exist.')
      return { ...await this.management(tx, entry), ...pageText(entry, after, maxBytes) }
    })
  }

  private async importItems(tx: AsyncTx, batch: MemoryImportBatch) {
    const items: MemoryImportItem[] = []
    for (const id of batch.itemIds) {
      const item = await tx.get<MemoryImportItem>('product-memory-import-item', id)
      if (!item) throw new CoreError('MEMORY_IMPORT_STALE', 'A memory import item is missing.')
      items.push(item)
    }
    return items
  }

  private async loadImportBatch(tx: AsyncTx, batchId: string) {
    const batch = await tx.get<MemoryImportBatch>('product-memory-import', batchId)
    if (!batch) throw new CoreError('NOT_FOUND', 'This memory import batch does not exist.')
    return { batch, items: await this.importItems(tx, batch) }
  }

  private async importBatchView(tx: AsyncTx, batchId: string) {
    identifier(batchId, 'importBatchId')
    const { batch, items } = await this.loadImportBatch(tx, batchId)
    return { ...batch, targetInstanceId: this.instanceId, targetRoles: ['main', 'worker', 'shared'], items }
  }

  private importStatus(items: MemoryImportItem[]): MemoryImportBatch['status'] {
    if (items.every(item => item.status === 'imported')) return 'completed'
    if (items.every(item => item.status === 'ready')) return 'ready'
    return 'partial'
  }

  private async scanActiveMemory(tx: AsyncTx) {
    const entries: MemoryEntry[] = []
    let after: string | undefined
    for (let scanned = 0; scanned < MAX_SCAN; scanned += 100) {
      const page = await tx.scan<MemoryEntry>('product-memory', { limit: 100, ...(after ? { after } : {}) })
      entries.push(...page.items.map(item => item.value).filter(entry => entry.status === 'active' && entry.text))
      if (!page.cursor) return entries
      if (scanned + 100 >= MAX_SCAN) throw new CoreError('MEMORY_BUDGET', 'The import conflict check exceeded its bounded scan.')
      after = page.cursor
    }
    return entries
  }

  private importSelection(value: { sourceId: string; scope: MemoryScope }) {
    identifier(value.sourceId, 'sourceMemoryId')
    const scope = scopeOf(value.scope)
    if (scope.kind === 'shared' && !scope.main && !scope.workItemIds.length && !scope.conversationIds?.length) {
      throw new CoreError('INVALID_INPUT', 'Choose at least one recipient for imported shared memory.')
    }
    return { sourceId: value.sourceId, scope }
  }

  async importBatches(limit = 20) {
    const take = bounded(limit, 100)
    return this.storage.transaction(this.instanceId, async tx => {
      await this.main(tx)
      const batches: MemoryImportBatch[] = []
      let after: string | undefined
      for (let scanned = 0; scanned < MAX_SCAN; scanned += 100) {
        const page = await tx.scan<MemoryImportBatch>('product-memory-import', { limit: 100, ...(after ? { after } : {}) })
        batches.push(...page.items.map(item => item.value))
        if (!page.cursor) break
        if (scanned + 100 >= MAX_SCAN) throw new CoreError('MEMORY_BUDGET', 'The import list exceeded its bounded scan.')
        after = page.cursor
      }
      return { items: batches.sort((left, right) => right.updatedAt - left.updatedAt).slice(0, take) }
    })
  }

  async importBatch(batchId: string) {
    return this.storage.transaction(this.instanceId, async tx => {
      await this.main(tx)
      return this.importBatchView(tx, batchId)
    })
  }

  async previewImport(command: { commandId: string; sourceName: string; data: string | Uint8Array }) {
    const sourceName = validText(command.sourceName, 'Memory export file name', 256)
    const { bytes, text: exported } = decodeMemoryExport(command.data)
    const sourceHash = createHash('sha256').update(bytes).digest('hex')
    return this.command(command.commandId, { sourceName, sourceHash }, async tx => {
      await this.main(tx)
      const batchId = digest(['memory-import-batch', sourceHash])
      const existing = await tx.get<MemoryImportBatch>('product-memory-import', batchId)
      if (existing) {
        return { receipt: { fingerprint: '', batchId, status: existing.status }, value: await this.importBatchView(tx, batchId) }
      }
      const parsed = parseMemoryImport(exported, (value, label) => validText(value, label))
      const now = this.now()
      const items: MemoryImportItem[] = []
      for (const item of parsed.items) {
        const id = digest(['memory-import-item', batchId, item.sourceId])
        const contentHash = item.text ? digest(item.text) : digest([item.sourceId, item.originalScope, item.status])
        const sourceId = digest(['memory-import-source', parsed.origin.owner, parsed.origin.instanceId ?? '', item.sourceId])
        const previous = item.status === 'ready'
          ? await tx.get<MemoryImportSourceIdentity>('product-memory-import-source', sourceId) : undefined
        const conflict = previous && previous.contentHash !== contentHash
        if (item.status === 'ready' && !previous) {
          await tx.insert('product-memory-import-source', sourceId, { id: sourceId, sourceId: item.sourceId,
            contentHash, batchId, itemId: id, createdAt: now })
        }
        items.push({
          id, sourceId: item.sourceId, sourceHash: contentHash, originalScope: item.originalScope,
          status: conflict ? 'conflict' : item.status,
          ...(conflict ? { reason: 'SOURCE_CONTENT_CONFLICT', existingBatchId: previous.batchId } : {}),
          ...(item.text ? { text: item.text } : {}),
          ...(item.reason ? { reason: item.reason } : {}),
        })
      }
      const batch: MemoryImportBatch = {
        id: batchId, sourceHash, sourceName, origin: parsed.origin, status: this.importStatus(items),
        itemIds: items.map(item => item.id), createdAt: now, updatedAt: now,
      }
      for (const item of items) await tx.insert('product-memory-import-item', item.id, item)
      await tx.insert('product-memory-import', batch.id, batch)
      return { receipt: { fingerprint: '', batchId: batch.id, status: batch.status },
        value: await this.importBatchView(tx, batch.id) }
    }, async (tx, receipt) => this.importBatchView(tx, receipt.batchId!))
  }

  async commitImport(command: {
    commandId: string; batchId: string; selections: Array<{ sourceId: string; scope: MemoryScope }>
  }) {
    identifier(command.batchId, 'importBatchId')
    if (!Array.isArray(command.selections) || command.selections.length < 1 || command.selections.length > 50) {
      throw new CoreError('INVALID_INPUT', 'Choose between 1 and 50 memory items to import.')
    }
    const selections = command.selections.map(value => this.importSelection(value))
    if (new Set(selections.map(selection => selection.sourceId)).size !== selections.length) {
      throw new CoreError('INVALID_INPUT', 'Each imported memory item can be selected only once.')
    }
    return this.command(command.commandId, { batchId: command.batchId, selections }, async tx => {
      await this.main(tx)
      const { batch, items } = await this.loadImportBatch(tx, command.batchId)
      if (batch.status === 'cancelled') throw new CoreError('MEMORY_IMPORT_CANCELLED', 'Retry this import before choosing items.')
      const bySource = new Map(items.map(item => [item.sourceId, item]))
      for (const selection of selections) {
        const item = bySource.get(selection.sourceId)
        if (!item || item.status === 'rejected') throw new CoreError('MEMORY_IMPORT_STALE', 'A selected memory item cannot be imported.')
        if (item.reason === 'SOURCE_CONTENT_CONFLICT') {
          throw new CoreError('MEMORY_IMPORT_CONFLICT', 'This source item changed after it was first previewed.')
        }
        await this.checkScope(tx, selection.scope)
        if (item.status === 'imported' && digest(item.target) !== digest(selection.scope)) {
          throw new CoreError('MEMORY_IMPORT_CONFLICT', 'This item was already imported to another target.')
        }
      }
      const activeEntries = await this.scanActiveMemory(tx)
      for (const selection of selections) {
        const item = bySource.get(selection.sourceId)!
        if (item.status === 'imported') continue
        const duplicate = activeEntries.find(entry => digest(entry.scope) === digest(selection.scope)
          && (entry.contentHash ?? digest(entry.text!)) === item.sourceHash)
        if (duplicate) {
          const conflict: MemoryImportItem = { ...item, status: 'conflict', reason: 'DUPLICATE_MEMORY',
            existingMemoryId: duplicate.id, target: selection.scope }
          bySource.set(item.sourceId, conflict)
          await tx.replace('product-memory-import-item', item.id, conflict)
          continue
        }
        const entry = await this.createImportedMemory(tx, batch, item, selection.scope)
        activeEntries.push(entry)
        const imported: MemoryImportItem = { ...item, status: 'imported', target: selection.scope, entryId: entry.id }
        bySource.set(item.sourceId, imported)
        await tx.replace('product-memory-import-item', item.id, imported)
      }
      const nextItems = items.map(item => bySource.get(item.sourceId)!)
      const updated = { ...batch, status: this.importStatus(nextItems), updatedAt: this.now() }
      await tx.replace('product-memory-import', batch.id, updated)
      return { receipt: { fingerprint: '', batchId: batch.id, status: updated.status },
        value: await this.importBatchView(tx, batch.id) }
    }, async (tx, receipt) => this.importBatchView(tx, receipt.batchId!))
  }

  private async createImportedMemory(tx: AsyncTx, batch: MemoryImportBatch, item: MemoryImportItem, scope: MemoryScope) {
    const now = this.now()
    const entry: MemoryEntry = {
      id: randomUUID(), scope, revision: 1, status: 'active', text: item.text!, contentHash: item.sourceHash,
      provenance: {
        batchId: batch.id, sourceItemId: item.sourceId, sourceHash: batch.sourceHash,
        originalOwner: batch.origin.owner, originalScope: item.originalScope,
      },
      confirmation: { status: 'confirmed', source: { role: 'user' }, confirmedAt: now },
      createdAt: now, updatedAt: now,
    }
    await tx.insert('product-memory', entry.id, entry)
    return entry
  }

  async cancelImport(command: { commandId: string; batchId: string }) {
    identifier(command.batchId, 'importBatchId')
    return this.command(command.commandId, command, async tx => {
      await this.main(tx)
      const { batch } = await this.loadImportBatch(tx, command.batchId)
      const updated = batch.status === 'ready' || batch.status === 'partial'
        ? { ...batch, status: 'cancelled' as const, updatedAt: this.now() } : batch
      if (updated !== batch) await tx.replace('product-memory-import', batch.id, updated)
      return { receipt: { fingerprint: '', batchId: batch.id, status: updated.status },
        value: await this.importBatchView(tx, batch.id) }
    }, async (tx, receipt) => this.importBatchView(tx, receipt.batchId!))
  }

  async retryImport(command: { commandId: string; batchId: string }) {
    identifier(command.batchId, 'importBatchId')
    return this.command(command.commandId, command, async tx => {
      await this.main(tx)
      const { batch, items } = await this.loadImportBatch(tx, command.batchId)
      let updated = batch
      if (batch.status === 'cancelled') {
        updated = { ...batch, status: this.importStatus(items), updatedAt: this.now() }
        await tx.replace('product-memory-import', batch.id, updated)
      }
      return { receipt: { fingerprint: '', batchId: batch.id, status: updated.status },
        value: await this.importBatchView(tx, batch.id) }
    }, async (tx, receipt) => this.importBatchView(tx, receipt.batchId!))
  }

  private async checkScope(tx: AsyncTx, scope: MemoryScope) {
    if (scope.kind === 'main' && scope.conversationId) await memoryMainIn(tx, scope.conversationId)
    if (scope.kind === 'work') await this.work(tx, scope.workItemId)
    if (scope.kind === 'shared') {
      for (const id of scope.workItemIds) await this.work(tx, id)
      for (const id of scope.conversationIds ?? []) await memoryMainIn(tx, id)
    }
  }

  private async command<T>(id: string, input: unknown, action: (tx: AsyncTx) => Promise<{ receipt: Receipt; value: T }>,
    replay: (tx: AsyncTx, receipt: Receipt) => Promise<T>): Promise<T> {
    identifier(id, 'commandId')
    const fingerprint = digest(input)
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const previous = await tx.get<Receipt>('product-memory-command', id)
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The memory command ID was used for different input.')
        return replay(tx, previous)
      }
      const { receipt, value } = await action(tx)
      await tx.insert('product-memory-command', id, { ...receipt, fingerprint })
      return value
    })
  }

  async save(command: { commandId: string; scope: MemoryScope; text: string; expiresAt?: number }) {
    const scope = scopeOf(command.scope), text = validText(command.text, 'Memory')
    if (scope.kind === 'shared' && !scope.main && !scope.workItemIds.length && !scope.conversationIds?.length) {
      throw new CoreError('INVALID_INPUT', 'Choose at least one recipient before saving shared memory.')
    }
    const expires = command.expiresAt === undefined ? {} : { expiresAt: command.expiresAt }
    return this.command(command.commandId, { scope, text, ...expires }, async tx => {
      await this.main(tx); await this.checkScope(tx, scope)
      const now = this.now(), entry: MemoryEntry = { id: randomUUID(), scope, revision: 1, status: 'active',
        text, contentHash: digest(text), ...expiration(command.expiresAt, now),
        confirmation: { status: 'confirmed', source: scope.kind === 'main' ? scopeSource(scope) : { role: 'user' }, confirmedAt: now },
        createdAt: now, updatedAt: now }
      await tx.insert('product-memory', entry.id, entry)
      return { receipt: { fingerprint: '', entryId: entry.id, status: 'saved' }, value: { id: entry.id, revision: 1, status: 'saved' } }
    }, async (tx, receipt) => {
      const entry = await tx.get<MemoryEntry>('product-memory', receipt.entryId!)
      return { id: receipt.entryId!, revision: entry?.revision, status: entry?.status === 'active' ? 'saved' : 'forgotten' }
    })
  }

  private async editable(tx: AsyncTx, command: { id: string; expectedRevision: number }) {
    await this.main(tx)
    const entry = await tx.get<MemoryEntry>('product-memory', command.id)
    if (!entry || entry.status !== 'active' || !entry.text) throw new CoreError('NOT_FOUND', 'The memory was forgotten or does not exist.')
    if (entry.revision !== command.expectedRevision) throw new CoreError('MEMORY_STALE', 'Memory changed. Review its current revision.')
    return entry
  }

  async share(command: { commandId: string; id: string; expectedRevision: number; main: boolean; workItemIds: string[]; conversationIds?: string[] }) {
    identifier(command.id, 'memoryId')
    const requestedScope = scopeOf({ kind: 'shared', main: command.main, workItemIds: command.workItemIds,
      ...(command.conversationIds !== undefined ? { conversationIds: command.conversationIds } : {}) })
    return this.command(command.commandId, command, async tx => {
      const entry = await this.editable(tx, command)
      const owner = privateScope(entry)
      const revoking = !command.main && !command.workItemIds.length && !command.conversationIds?.length
      const scope = revoking ? owner : requestedScope
      if (!revoking) {
        const prior = entry.scope
        const narrowing = prior.kind === 'shared' && (!command.main || prior.main)
          && command.workItemIds.every(id => prior.workItemIds.includes(id))
          && (command.conversationIds ?? []).every(id => prior.conversationIds?.includes(id))
        if (!narrowing && await this.validity(tx, entry) !== 'current') {
          throw new CoreError('MEMORY_STALE', 'Review the source before sharing this memory.')
        }
        await this.checkScope(tx, scope)
      }
      const { previous: _previous, ...current } = entry
      const updated: MemoryEntry = { ...current, scope, ...(owner.kind !== 'shared' ? { ownerScope: owner } : {}),
        revision: entry.revision + 1, updatedAt: this.now() }
      await tx.replace('product-memory', entry.id, updated)
      return { receipt: { fingerprint: '', entryId: entry.id, revision: updated.revision, status: 'shared' },
        value: { id: entry.id, scope: updated.scope, revision: updated.revision, status: 'shared' } }
    }, async (tx, receipt) => {
      const entry = await tx.get<MemoryEntry>('product-memory', receipt.entryId!)
      return { id: receipt.entryId!, scope: entry?.status === 'active' ? entry.scope : undefined,
        revision: entry?.revision, status: entry?.status === 'active' ? 'shared' : 'forgotten' }
    })
  }

  async correct(command: { commandId: string; id: string; expectedRevision: number; text: string; reason?: string; expiresAt?: number | null }) {
    identifier(command.id, 'memoryId')
    const text = validText(command.text, 'Corrected memory')
    const reason = command.reason === undefined ? undefined : validText(command.reason, 'Correction reason', 512)
    return this.command(command.commandId, ['correct', command], async tx => {
      const entry = await this.editable(tx, command)
      const now = this.now()
      const scope = privateScope(entry)
      await this.checkScope(tx, scope)
      const current = await this.validity(tx, entry) === 'current'
      if (!current && text === entry.text) throw new CoreError('MEMORY_STALE', 'Correct the outdated memory before saving it.')
      const expiresAt = command.expiresAt === undefined ? entry.expiresAt : command.expiresAt ?? undefined
      const previous: MemoryContent = { text: entry.text!, ...(entry.confirmation ? { confirmation: entry.confirmation } : {}),
        ...(entry.fact ? { fact: entry.fact } : {}), ...(entry.workVersion ? { workVersion: entry.workVersion } : {}),
        ...(entry.originalFact ? { originalFact: entry.originalFact } : {}),
        ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}) }
      // A user correction replaces the claim but stays inside its original project boundary.
      const originalFact = entry.fact ?? entry.originalFact
      const updated: MemoryEntry = { id: entry.id, scope, createdAt: entry.createdAt, status: 'active',
        revision: entry.revision + 1, text, contentHash: digest(text), ...expiration(expiresAt, now),
        ...(current ? { previous } : {}), ...(entry.provenance ? { provenance: entry.provenance } : {}),
        ...(originalFact ? { originalFact } : {}),
        confirmation: { status: 'corrected', source: scope.kind === 'main' ? scopeSource(scope) : { role: 'user' }, confirmedAt: now,
          ...(reason ? { reason } : {}) }, updatedAt: now }
      await this.closeEntryProposal(tx, entry, 'superseded')
      await tx.replace('product-memory', entry.id, updated)
      return { receipt: { fingerprint: '', entryId: entry.id, revision: updated.revision, status: 'corrected' },
        value: { id: entry.id, revision: updated.revision, status: 'corrected' } }
    }, async (tx, receipt) => {
      const entry = await tx.get<MemoryEntry>('product-memory', receipt.entryId!)
      return { id: receipt.entryId!, revision: receipt.revision, status: entry?.status === 'active' ? 'corrected' : 'forgotten' }
    })
  }

  async undo(command: { commandId: string; id: string; expectedRevision: number }) {
    identifier(command.id, 'memoryId')
    return this.command(command.commandId, ['undo', command], async tx => {
      const entry = await this.editable(tx, command)
      const previous = entry.previous
      if (!previous?.text || await this.validity(tx, previous) !== 'current') {
        throw new CoreError('MEMORY_STALE', 'This correction can no longer be undone.')
      }
      const scope = privateScope(entry)
      await this.checkScope(tx, scope)
      // Only the preceding content can be restored. Recipients and grants are never part of an undo.
      const updated: MemoryEntry = { id: entry.id, scope, status: 'active', ...previous,
        ...(entry.provenance ? { provenance: entry.provenance } : {}), contentHash: digest(previous.text),
        revision: entry.revision + 1, createdAt: entry.createdAt, updatedAt: this.now() }
      const proposalId = previous.confirmation?.proposalId
      if (proposalId) {
        const proposal = await tx.get<MemoryProposal>('product-memory-proposal', proposalId)
        if (proposal?.status === 'superseded') {
          await tx.replace('product-memory-proposal', proposal.id, closedProposal(proposal, 'approved', entry.id))
        }
      }
      await tx.replace('product-memory', entry.id, updated)
      return { receipt: { fingerprint: '', entryId: entry.id, revision: updated.revision, status: 'undone' },
        value: { id: entry.id, revision: updated.revision, status: 'undone' } }
    }, async (tx, receipt) => {
      const entry = await tx.get<MemoryEntry>('product-memory', receipt.entryId!)
      return { id: receipt.entryId!, revision: receipt.revision, status: entry?.status === 'active' ? 'undone' : 'forgotten' }
    })
  }

  async forget(command: { commandId: string; id: string; expectedRevision: number }) {
    identifier(command.id, 'memoryId')
    return this.command(command.commandId, command, async tx => {
      const entry = await this.editable(tx, command)
      await tx.remove('product-memory', entry.id)
      if (entry.provenance) await this.forgetImportedItem(tx, entry)
      await this.closeEntryProposal(tx, entry, 'forgotten')
      return { receipt: { fingerprint: '', entryId: entry.id, status: 'forgotten' }, value: { id: entry.id, status: 'forgotten' } }
    }, async (_tx, receipt) => ({ id: receipt.entryId!, status: 'forgotten' }))
  }

  private async forgetImportedItem(tx: AsyncTx, entry: MemoryEntry) {
    const batch = await tx.get<MemoryImportBatch>('product-memory-import', entry.provenance!.batchId)
    if (!batch) return
    const items = await this.importItems(tx, batch)
    const updatedItems: MemoryImportItem[] = []
    for (const item of items) {
      if (item.entryId !== entry.id) {
        updatedItems.push(item)
        continue
      }
      const { text: _text, target: _target, entryId: _entryId, ...kept } = item
      const forgotten: MemoryImportItem = { ...kept, status: 'rejected', reason: 'MEMORY_FORGOTTEN' }
      await tx.replace('product-memory-import-item', item.id, forgotten)
      updatedItems.push(forgotten)
    }
    if (updatedItems.some((item, index) => item !== items[index])) {
      await tx.replace('product-memory-import', batch.id,
        { ...batch, status: this.importStatus(updatedItems), updatedAt: this.now() })
    }
  }

  private async closeEntryProposal(tx: AsyncTx, entry: MemoryEntry, status: 'forgotten' | 'superseded') {
    const proposalId = entry.confirmation?.proposalId ?? entry.previous?.confirmation?.proposalId
    if (!proposalId) return
    const proposal = await tx.get<MemoryProposal>('product-memory-proposal', proposalId)
    if (proposal && (proposal.entryId === entry.id || proposal.status === 'superseded')) {
      await tx.replace('product-memory-proposal', proposal.id, closedProposal(proposal, status))
    }
  }

  async grant(command: { commandId: string; workItemId: string; expectedRevision: number; enabled: boolean }) {
    identifier(command.workItemId, 'workItemId')
    if (typeof command.enabled !== 'boolean') throw new CoreError('INVALID_INPUT', 'Memory access must be enabled or revoked explicitly.')
    return this.command(command.commandId, command, async tx => {
      await this.work(tx, command.workItemId)
      const current = await tx.get<WorkAccess>('product-memory-access', workAccessKey(command.workItemId))
      if ((current?.revision ?? 0) !== command.expectedRevision) throw new CoreError('MEMORY_STALE', 'Work memory access changed; reload it.')
      const next = { enabled: command.enabled, revision: command.expectedRevision + 1 }
      if (!await tx.replace('product-memory-access', workAccessKey(command.workItemId), next)) await tx.insert('product-memory-access', workAccessKey(command.workItemId), next)
      return { receipt: { fingerprint: '', revision: next.revision, status: command.enabled ? 'granted' : 'revoked' }, value: next }
    }, async tx => await tx.get<WorkAccess>('product-memory-access', workAccessKey(command.workItemId)) ?? { enabled: false, revision: 0 })
  }

  async access(workItemId: string) {
    return this.storage.transaction(this.instanceId, async tx => {
      await this.work(tx, workItemId)
      return await tx.get<WorkAccess>('product-memory-access', workAccessKey(workItemId)) ?? { enabled: false, revision: 0 }
    })
  }

  private async proposalOrigin(tx: AsyncTx, reader: MemoryReader): Promise<{ origin: ProposalOrigin; userText?: string | undefined }> {
    if (reader.role === 'worker') {
      const { workItemId, version, workVersion, accessRevision } = await memoryWorkerIn(tx, reader)
      return { origin: { scope: { kind: 'work', workItemId }, source: { role: 'worker', workItemId },
        assignmentId: reader.assignmentId, version, workVersion, accessRevision } }
    }
    if (reader.role === 'router') {
      const { owner } = await memoryRouterIn(tx, reader)
      const conversationId = owner.conversationId ?? 'main'
      return { origin: { scope: conversationId === 'main' ? { kind: 'main' } : { kind: 'main', conversationId },
        source: { role: 'router', workBriefId: reader.workBriefId }, router: reader } }
    }
    if (reader.role !== 'main') throw new CoreError('MEMORY_DENIED', 'This role cannot propose lasting memory.')
    const { state, userText } = await memoryMainReaderIn(tx, reader)
    const conversationId = state.conversationId ?? 'main'
    return { userText, origin: { scope: conversationId === 'main' ? { kind: 'main' } : { kind: 'main', conversationId },
      source: { role: 'main', conversationId, ...(reader.messageId ? { messageId: reader.messageId } : {}) },
      version: digest([state.mainId, state.mainSessionId, state.generation ?? 0]) } }
  }

  private async approve(tx: AsyncTx, proposal: MemoryProposal, status: 'confirmed' | 'verified') {
    const now = this.now()
    const entry: MemoryEntry = { id: randomUUID(), scope: proposal.scope, revision: 1, status: 'active',
      text: proposal.text!, contentHash: digest(proposal.text!), createdAt: now, updatedAt: now,
      ...(proposal.fact ? { fact: proposal.fact, ...expiration(proposal.fact.expiresAt, now) } : {}),
      ...(proposal.workVersion ? { workVersion: proposal.workVersion } : {}),
      confirmation: { status, source: proposal.source ?? scopeSource(proposal.scope), confirmedAt: now,
        ...(proposal.reason ? { reason: proposal.reason } : {}), proposalId: proposal.id } }
    await tx.insert('product-memory', entry.id, entry)
    return entry.id
  }

  private async proposalResult(tx: AsyncTx, id: string): Promise<ProposalResult> {
    const proposal = await tx.get<MemoryProposal>('product-memory-proposal', id)
    if (!proposal || proposal.status === 'pending' && !await this.proposalIsCurrent(tx, proposal)) return { id, status: 'stale' }
    if (proposal.status === 'approved' && proposal.entryId) {
      const entry = await tx.get<MemoryEntry>('product-memory', proposal.entryId)
      if (!entry || entry.status !== 'active') return { id, status: 'forgotten' }
      if (await this.validity(tx, entry) !== 'current') return { id, status: 'stale' }
      return { id, status: proposal.status, entryId: entry.id }
    }
    return { id, status: proposal.status }
  }

  private async duplicate(tx: AsyncTx, candidate: MemoryProposal) {
    const evidenceHash = candidate.fact && digest([candidate.fact.id, candidate.fact.revision])
    let after: string | undefined
    for (let scanned = 0; scanned < MAX_SCAN; scanned += 100) {
      const page = await tx.scan<MemoryProposal>('product-memory-proposal', { limit: 100, ...(after ? { after } : {}) })
      for (const { value } of page.items) {
        const hash = value.dedupHash ?? (value.text && proposalHash(value.text))
        if (hash !== candidate.dedupHash || !sameScope(value.scope, candidate.scope)) continue
        if (evidenceHash && value.evidenceHash === evidenceHash
          && ['declined', 'superseded', 'forgotten'].includes(value.status)) return value
        if (value.status === 'approved' && value.entryId) {
          const entry = await tx.get<MemoryEntry>('product-memory', value.entryId)
          if (entry?.status === 'active' && sameScope(entry.scope, candidate.scope)
            && entry.fact?.id === candidate.fact?.id && await this.validity(tx, entry) === 'current') return value
        }
        if (value.status === 'pending') {
          if (!await this.proposalIsCurrent(tx, value)) {
            await tx.replace('product-memory-proposal', value.id, closedProposal(value, 'stale'))
          } else if (value.fact?.id === candidate.fact?.id) return value
        }
      }
      if (!page.cursor) break
      if (scanned + 100 >= MAX_SCAN) throw new CoreError('MEMORY_BUDGET', 'Learning proposal deduplication exceeded its bounded index.')
      after = page.cursor
    }
  }

  async propose(reader: MemoryReader, commandId: string, text: string, reason: string, options: ProposalOptions = {}) {
    const entryText = validText(text, 'Proposed memory')
    const why = validText(reason, 'Reason', 512)
    const kind = options.kind ?? (reader.role === 'router' ? 'lesson' : 'fact')
    if (!['fact', 'lesson', 'preference', 'rule'].includes(kind)) throw new CoreError('INVALID_INPUT', 'Choose a valid memory kind.')
    if (options.factId !== undefined || options.factRevision !== undefined || reader.role === 'router') {
      identifier(options.factId, 'factId')
      if (!Number.isSafeInteger(options.factRevision) || options.factRevision! < 1) {
        throw new CoreError('INVALID_INPUT', 'Include the reviewed fact revision.')
      }
    }
    const input = { reader: proposalOwner(reader), entryText, why, ...options }
    return this.command<ProposalResult>(commandId, input, async tx => {
      const { origin, userText } = await this.proposalOrigin(tx, reader)
      const now = this.now()
      const fact = options.factId ? await memoryFactIn(tx, reader, options.factId, now) : undefined
      if (fact && fact.ref.revision !== options.factRevision) throw new CoreError('MEMORY_STALE', 'Read the current fact before proposing memory.')
      const verified = fact?.ref.scope.kind === 'project' && (
        reader.role !== 'router' && kind === 'fact' && (fact.kind === 'fact' || fact.kind === 'outcome') && entryText === fact.text
        || reader.role !== 'worker' && kind === 'lesson' && fact.kind === 'outcome' && entryText === fact.evidence)
      const requested = !fact && explicitRequest(userText, entryText)
      const automatic = (requested || verified) && !requiresReview(entryText, kind)
      const proposal: MemoryProposal = { id: randomUUID(), ...origin, kind, text: entryText, reason: why, status: 'pending',
        createdAt: now, expiresAt: now + 10 * 60_000, sessionId: reader.sessionId,
        dedupHash: proposalHash(entryText), ...(fact ? { fact: fact.ref } : {}),
        ...(fact && kind === 'fact' && entryText !== fact.text ? { conflict: true } : {}) }
      const duplicate = await this.duplicate(tx, proposal)
      if (duplicate && (duplicate.status !== 'pending' || !automatic || duplicate.kind === 'rule' || duplicate.kind === 'preference')) {
        return { receipt: { fingerprint: '', proposalId: duplicate.id, status: duplicate.status },
          value: await this.proposalResult(tx, duplicate.id) }
      }
      if (duplicate) await tx.replace('product-memory-proposal', duplicate.id, closedProposal(duplicate, 'superseded'))
      const entryId = automatic ? await this.approve(tx, proposal, requested ? 'confirmed' : 'verified') : undefined
      const stored = entryId ? closedProposal(proposal, 'approved', entryId) : proposal
      await tx.insert('product-memory-proposal', proposal.id, stored)
      return { receipt: { fingerprint: '', proposalId: proposal.id, status: stored.status },
        value: { id: proposal.id, status: stored.status, ...(entryId ? { entryId } : {}) } }
    }, async (tx, receipt) => {
      await this.proposalOrigin(tx, reader)
      return this.proposalResult(tx, receipt.proposalId!)
    })
  }

  async proposals() {
    return this.storage.transaction(this.instanceId, async tx => {
      await this.main(tx)
      const result: MemoryReview[] = []
      let after: string | undefined
      for (let scanned = 0; scanned < MAX_SCAN; scanned += 100) {
        const page = await tx.scan<MemoryProposal>('product-memory-proposal', { limit: 100, ...(after ? { after } : {}) })
        for (const row of page.items) {
          const proposal = row.value
          if (proposal.status !== 'pending') continue
          if (!await this.proposalIsCurrent(tx, proposal)) {
            await tx.replace('product-memory-proposal', proposal.id, closedProposal(proposal, 'stale'))
            continue
          }
          const { sessionId: _session, assignmentId: _assignment, router: _router, version: _version,
            workVersion: _workVersion, accessRevision: _access, dedupHash: _hash, evidenceHash: _evidenceHash, ...review } = proposal
          result.push(review)
        }
        if (!page.cursor) break
        if (scanned + 100 >= MAX_SCAN) throw new CoreError('MEMORY_BUDGET', 'The learning review exceeded its bounded index.')
        after = page.cursor
      }
      return result
    })
  }

  async decide(command: { commandId: string; proposalId: string; approve: boolean }) {
    identifier(command.proposalId, 'proposalId')
    if (typeof command.approve !== 'boolean') throw new CoreError('INVALID_INPUT', 'Approve or decline the learning proposal.')
    return this.command<ProposalResult>(command.commandId, command, async tx => {
      await this.main(tx)
      const proposal = await tx.get<MemoryProposal>('product-memory-proposal', command.proposalId)
      if (proposal?.status === 'stale') {
        return { receipt: { fingerprint: '', proposalId: proposal.id, status: 'stale' }, value: { id: proposal.id, status: 'stale' } }
      }
      if (!proposal || proposal.status !== 'pending') throw new CoreError('MEMORY_STALE', 'This learning proposal is no longer pending.')
      const current = await this.proposalIsCurrent(tx, proposal)
      const status = !command.approve ? 'declined' : current ? 'approved' : 'stale'
      const entryId = status === 'approved' ? await this.approve(tx, proposal, 'confirmed') : undefined
      await tx.replace('product-memory-proposal', proposal.id, closedProposal(proposal, status, entryId))
      return { receipt: { fingerprint: '', proposalId: proposal.id, ...(entryId ? { entryId } : {}), status },
        value: { id: proposal.id, status, ...(entryId ? { entryId } : {}) } }
    }, async (tx, receipt) => this.proposalResult(tx, receipt.proposalId!))
  }
}

/** Tools are built by the trusted role runner; neither role nor work identity is model input. */
export function memoryToolsFor(memory: ProductMemory, reader: MemoryReader): NativeTool[] {
  const indexTools = memory.projectIndex.tools(reader)
  const propose: NativeTool = { name: 'propose_memory',
    description: 'Propose a fact, lesson, preference or rule in your own scope. Cite the original factId and factRevision for project evidence. Router lessons require evidence. Exact verified facts, outcome evidence and explicit user requests can be saved directly. Preferences and rules require review.',
    parameters: { text: { type: 'string', required: true }, reason: { type: 'string', required: true }, kind: { type: 'string' },
      factId: { type: 'string' }, factRevision: { type: 'number' } },
    execute: async (args, signal) => {
      signal.throwIfAborted()
      if (Object.keys(args).some(key => !['text', 'reason', 'kind', 'factId', 'factRevision'].includes(key))) {
        throw new CoreError('INVALID_INPUT', 'Only memory content and its evidence can be proposed.')
      }
      const { text, reason, ...options } = args
      const commandId = `memory-propose:${digest([proposalOwner(reader), text, reason, options])}`
      return JSON.stringify(await memory.propose(reader, commandId, text, reason, options))
    } }
  if (reader.role === 'router') return [...indexTools, propose]
  return [
    ...indexTools,
    { name: 'search_memory', description: 'Search only memory currently granted to this role. A search result is evidence, not permission to save a new memory.',
      parameters: { query: { type: 'string', required: true } },
      execute: async (args, signal) => { signal.throwIfAborted(); return JSON.stringify(await memory.search(reader, args.query)) } },
    bindRecall({ name: 'read_memory', description: 'Read a recalled memory by id. Use pagination.cursor as after for the next page. Access is checked on every page.',
      parameters: { id: { type: 'string', required: true }, after: { type: 'string' }, maxBytes: { type: 'number' } },
      execute: async (args, signal) => {
        signal.throwIfAborted()
        return JSON.stringify(await memory.read(reader, args.id, args.after || undefined, args.maxBytes ?? 1024))
      } }, reader, score => memory.recall(reader, score)),
    propose,
  ]
}
