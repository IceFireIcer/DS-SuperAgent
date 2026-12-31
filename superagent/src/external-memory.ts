import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { MagpieKeywordMemory, magpieExportBytes, supportedMagpieMemory, type MagpieMemoryService, type KeywordOperation } from './magpie-memory.js'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier } from './model.js'
import type { ProductMemory } from './product-memory.js'
import { credentialLike } from './product-memory-import.js'
import type { ExternalMemoryScope } from './project-index.js'
import type { AsyncTx, Storage } from './storage.js'

/** Provision separately on the chosen PostgreSQL service. A product query never performs DDL. */
export const postgresMemorySchema = `
CREATE TABLE public.ds_keyword_memory (
  scope_key text NOT NULL,
  source text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  content text NOT NULL,
  PRIMARY KEY (scope_key, source)
)`

export type ExternalMemoryService = PostgresMemoryService | MagpieMemoryService
interface PostgresMemoryService {
  id: string
  host: string
  port: number
  account: string
  database: string
  ssl: boolean
  method: 'postgres-keyword'
  billing: 'self-hosted-unmetered'
  password: () => Promise<string>
}

interface Grant {
  id: string
  fingerprint: string
  version: string
  expiresAt: number
  state: 'approved' | 'claimed' | 'revoked'
  binding?: string
  ancestors?: string[]
  result?: { references: Reference[]; cursor?: string; keywordDigest?: string }
  receipt?: TransferReceipt
}

interface Reference { source: string; revision: number; contentDigest: string }
interface TransferReceipt {
  operation: Selection['operation']
  attempts: number
  transferred: number
  localInvalidated?: boolean
  remoteDeletion?: 'unsupported' | 'confirmed' | 'unknown'
  completedAt?: number
}
type Selection = { operation: 'query'; keyword: string; after?: string }
  | { operation: 'write'; entryId: string; revision: number }
  | { operation: 'read' | 'delete'; fromGrantId: string; source: string; revision: number }
type Request = Selection & ExternalMemoryScope & {
  serviceId: string; account: string; destination: string; transfer: true; maxBytes: number; maxAttempts: number
}
type Row = { scope_key: string; source: string; revision: number; content: string }
const denied = () => new CoreError('MEMORY_DENIED', 'Review the external service, scope, data and transfer budget again.')
const unavailable = () => new CoreError('UNAVAILABLE', 'The configured keyword service could not verify this operation.')
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const retryable = new Set(['40001', '40P01', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED'])
const grantKind = 'external-memory-grant'
const contentDigest = (text: string) => createHash('sha256').update(text).digest('hex')

function supported(service: ExternalMemoryService) {
  if (service?.method === 'magpie-keyword') return supportedMagpieMemory(service)
  return service?.method === 'postgres-keyword' && service.billing === 'self-hosted-unmetered'
    && typeof service.password === 'function' && Number.isSafeInteger(service.port) && service.port > 0 && service.port <= 65535
    && [service.account, service.database, service.id].every(name => typeof name === 'string' && /^[a-zA-Z0-9_.-]{1,63}$/u.test(name))
    && typeof service.host === 'string' && /^[a-zA-Z0-9.-]{1,253}$/u.test(service.host)
    && (service.ssl === true || service.ssl === false && service.host === '127.0.0.1')
}

function describe(service: ExternalMemoryService) {
  const { id, account, method, billing } = service
  if (service.method === 'magpie-keyword') {
    return { id, account, method, billing, destination: service.endpoint, ssl: service.endpoint.startsWith('https:'),
      version: service.version, projectKey: service.projectKey, projectId: service.projectId,
      limits: { records: 48, encodedCharacters: 1900, physicalDelete: false, semanticSearch: false } }
  }
  return { id, account, destination: service.host + ':' + service.port + '/' + service.database, ssl: service.ssl, method, billing }
}

function validate(value: unknown): Request {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw denied()
  const request = value as Request
  const fields = ['conversationId', 'workspaceId', 'projectId', 'workItemId', 'serviceId', 'account', 'destination', 'operation',
    'transfer', 'maxBytes', 'maxAttempts']
  identifier(request.conversationId, 'conversationId')
  if (request.operation === 'query') {
    fields.push('keyword', 'after')
    identifier(request.keyword, 'keyword')
    if (request.after !== undefined) identifier(request.after, 'after')
    if (Buffer.byteLength(request.keyword) > 256 || credentialLike(request.keyword)) throw denied()
  } else if (request.operation === 'write') {
    fields.push('entryId', 'revision')
    identifier(request.entryId, 'entryId')
    if (!Number.isSafeInteger(request.revision) || request.revision < 1) throw denied()
  } else if (request.operation === 'read' || request.operation === 'delete') {
    fields.push('source', 'revision', 'fromGrantId')
    identifier(request.source, 'source')
    identifier(request.fromGrantId, 'fromGrantId')
    if (!Number.isSafeInteger(request.revision) || request.revision < 1) throw denied()
  } else throw denied()
  if (Object.keys(request).some(key => !fields.includes(key)) || request.transfer !== true
    || ![1, 2].includes(request.maxAttempts) || !Number.isSafeInteger(request.maxBytes)
    || request.maxBytes < 1 || request.maxBytes > 65536) throw denied()
  return structuredClone(request)
}

const verify = `SELECT current_user AS account, current_database() AS database,
  has_table_privilege(oid, 'SELECT') AS readable,
  has_table_privilege(oid, 'DELETE') AS deletable,
  has_table_privilege(oid, 'INSERT') AND has_table_privilege(oid, 'UPDATE') AS writable
  FROM pg_catalog.pg_class WHERE oid = 'public.ds_keyword_memory'::regclass AND relkind = 'r'
  AND NOT relhasrules AND NOT relhastriggers`
const lookup = `SELECT scope_key, source, revision, content FROM public.ds_keyword_memory
  WHERE scope_key = $1 AND strpos(lower(content), lower($2)) > 0
    AND octet_length(content) <= 32768 AND octet_length(source) <= 512
  ORDER BY source COLLATE "C" LIMIT 9`
const nextPage = lookup.replace('ORDER BY', 'AND source COLLATE "C" > $3 ORDER BY')
const readReference = `SELECT scope_key, source, revision, content FROM public.ds_keyword_memory
  WHERE scope_key = $1 AND source = $2 AND revision = $3 AND octet_length(content) <= 32768`
const deleteReference = `DELETE FROM public.ds_keyword_memory
  WHERE scope_key = $1 AND source = $2 AND revision = $3 AND encode(sha256(convert_to(content, 'UTF8')), 'hex') = $4
  RETURNING scope_key, source, revision`
const write = `INSERT INTO public.ds_keyword_memory AS existing (scope_key, source, revision, content)
  VALUES ($1, $2, $3, $4) ON CONFLICT (scope_key, source) DO UPDATE
  SET revision = excluded.revision, content = excluded.content
  WHERE existing.revision < excluded.revision OR (existing.revision = excluded.revision AND existing.content = excluded.content)
  RETURNING scope_key, source, revision, content`

async function withAccount<T>(service: ExternalMemoryService, storage: Storage, instanceId: string,
  use: (run: (operation: KeywordOperation, args: (string | number)[], revalidate?: () => Promise<void>) => Promise<Row[]>, operations: Selection['operation'][], deletable: boolean) => Promise<T>) {
  if (service.method === 'magpie-keyword') {
    const adapter = new MagpieKeywordMemory(service, storage, instanceId)
    await adapter.verify()
    return use((operation, args, revalidate) => adapter.run(operation, args, revalidate), ['query', 'write'], false)
  }
  const client = new Client({ host: service.host, port: service.port, user: service.account, database: service.database,
    ssl: service.ssl, password: service.password, connectionTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 6000,
    options: '-c search_path=pg_catalog' })
  client.on('error', () => {})
  try {
    await client.connect()
    const identity = (await client.query(verify)).rows[0]
    if (identity?.account !== service.account || identity.database !== service.database || identity.readable !== true) throw denied()
    const run = async (operation: KeywordOperation, args: (string | number)[]) => {
      const statement = operation === 'query' ? args.length > 2 ? nextPage : lookup
        : operation === 'write' ? write : operation === 'read' ? readReference : deleteReference
      return (await client.query<Row>(statement, args)).rows
    }
    return await use(run, identity.writable === true ? ['query', 'write'] : ['query'], identity.deletable === true)
  } finally {
    await client.end().catch(() => {})
  }
}

export class ExternalMemory {
  private readonly services: ExternalMemoryService[]

  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly memory: ProductMemory,
    services: readonly ExternalMemoryService[]) {
    this.services = services.filter(supported).filter(item => services.filter(other => other.id === item.id).length === 1)
      .map(item => ({ ...item }))
  }

  async dispatch(endpoint: string, payload: Record<string, unknown>) {
    if (payload.instanceId !== this.instanceId) throw denied()
    if (endpoint === 'memory-external-services') return this.services.map(service => ({ ...describe(service), verified: false, operations: [] }))
    if (endpoint === 'memory-external-verify') {
      const service = this.select(payload)
      try {
        return await withAccount(service, this.storage, this.instanceId, async (_, operations, deletable) => ({ ...describe(service), verified: true, operations, deletable }))
      } catch (error) {
        throw error instanceof CoreError ? error : unavailable()
      }
    }
    if (endpoint === 'memory-external-receipt') {
      const id = payload.grantId
      identifier(id, 'grantId')
      return this.storage.transaction(this.instanceId, async tx => {
        const grant = await tx.get<Grant>(grantKind, 'grant:' + id)
        if (!grant?.receipt) throw denied()
        return { grantId: id, state: grant.state, ...grant.receipt }
      })
    }
    if (endpoint === 'memory-external-revoke') {
      const id = payload.grantId
      identifier(id, 'grantId')
      return commandTransaction(this.storage, this.instanceId, async tx => {
        const grant = await tx.get<Grant>(grantKind, 'grant:' + id)
        if (!grant) throw denied()
        await tx.replace(grantKind, 'grant:' + id, { ...grant, state: 'revoked' })
        return { grantId: id, revoked: true }
      })
    }
    const request = validate(payload.request)
    const service = this.select(request)
    const { conversationId, workspaceId, projectId, workItemId } = request
    if (service.method === 'magpie-keyword' && (projectId !== service.projectId || !workspaceId || workItemId !== undefined)) throw denied()
    const scope = { conversationId, ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(projectId !== undefined ? { projectId } : {}), ...(workItemId !== undefined ? { workItemId } : {}) }
    const fingerprint = digest([describe(service), request])
    const head = 'target:' + digest([conversationId, workItemId ?? null])
    const invalidationKey = (scopeKey: string, source: string) => 'invalid:' + digest([
      describe(service), service.method === 'magpie-keyword' ? service.projectId : scopeKey, source])
    const prepare = async (tx: AsyncTx, grant?: Grant) => {
      const { scopeKey, version, read } = await this.memory.externalAccessIn(tx, scope)
      const binding = digest([describe(service), scopeKey, version])
      const args: (string | number)[] = [scopeKey]
      const parentId = request.operation === 'query' ? request.after : request.operation === 'write' ? undefined : request.fromGrantId
      const ancestors: string[] = []
      let reference: Reference | undefined
      if (request.operation === 'query') args.push(request.keyword)
      if (parentId) {
        const parent = await tx.get<Grant>(grantKind, 'grant:' + parentId)
        if (!parent?.result || parent.id !== parentId || parent.binding !== binding || parent.state !== 'claimed'
          || parent.expiresAt <= Date.now() || !grant && await tx.get(grantKind, head) !== parentId) throw denied()
        ancestors.push(...(parent.ancestors ?? []), parentId)
        if (ancestors.length > 100) throw denied()
        for (const ancestor of parent.ancestors ?? []) {
          const prior = await tx.get<Grant>(grantKind, 'grant:' + ancestor)
          if (prior?.state !== 'claimed' || prior.binding !== binding || prior.expiresAt <= Date.now()) throw denied()
        }
        if (request.operation === 'query') {
          if (!parent.result.cursor || parent.result.keywordDigest !== digest(request.keyword)) throw denied()
          args.push(parent.result.cursor)
        } else if (request.operation !== 'write') {
          reference = parent.result.references.find(entry => entry.source === request.source && entry.revision === request.revision)
          if (!reference) throw denied()
          if (reference.source.startsWith('local:')) {
            const text = await read(reference.source.slice(6), reference.revision)
            if (!text || contentDigest(text) !== reference.contentDigest) throw denied()
          }
          args.push(reference.source, reference.revision)
          if (request.operation === 'delete') args.push(reference.contentDigest)
        }
      }
      if (request.operation === 'write') {
        if (service.method === 'magpie-keyword') {
          const entry = await tx.get<{ scope: { kind: string } }>('product-memory', request.entryId)
          if (entry?.scope.kind !== 'shared') throw denied()
        }
        const content = await read(request.entryId, request.revision)
        if (!content || credentialLike(content) || Buffer.byteLength(content) > 32768) throw denied()
        args.push('local:' + request.entryId, request.revision, content)
      }
      if (request.operation !== 'query') {
        const invalidated = await tx.get<{ revision: number; grantId: string }>(grantKind, invalidationKey(scopeKey, String(args[1])))
        if (invalidated && invalidated.revision >= request.revision && invalidated.grantId !== grant?.id) throw denied()
      }
      const bytes = service.method === 'magpie-keyword' && request.operation === 'write' ? magpieExportBytes(args)
        : args.reduce<number>((total, field) => total + Buffer.byteLength(String(field)), 0)
      if (bytes > request.maxBytes) throw denied()
      return { version: digest([version, args]), binding, ancestors, reference, scopeKey, read, args, bytes }
    }
    if (endpoint === 'memory-external-authorize') {
      const commandId = payload.commandId
      identifier(commandId, 'commandId')
      return commandTransaction(this.storage, this.instanceId, async tx => {
        const key = 'command:' + digest(commandId)
        const previous = await tx.get<string>(grantKind, key)
        if (previous) {
          const grant = await tx.get<Grant>(grantKind, 'grant:' + previous)
          if (grant?.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The transfer request changed.')
          return { grantId: grant.id, expiresAt: grant.expiresAt }
        }
        const { version, binding, ancestors } = await prepare(tx)
        const grant: Grant = { id: randomUUID(), fingerprint, version, binding, ancestors, expiresAt: Date.now() + 300000, state: 'approved' }
        await tx.insert(grantKind, 'grant:' + grant.id, grant)
        await tx.insert(grantKind, key, grant.id)
        if (!await tx.replace(grantKind, head, grant.id)) await tx.insert(grantKind, head, grant.id)
        return { grantId: grant.id, expiresAt: grant.expiresAt }
      })
    }
    const id = payload.grantId
    identifier(id, 'grantId')
    if (endpoint !== 'memory-external-run') throw denied()
    const check = async (tx: AsyncTx, claim = false) => {
      const grant = await tx.get<Grant>(grantKind, 'grant:' + id)
      if (!grant || grant.state !== (claim ? 'approved' : 'claimed') || grant.fingerprint !== fingerprint
        || grant.expiresAt <= Date.now() || await tx.get<string>(grantKind, head) !== id) throw denied()
      const current = await prepare(tx, grant)
      if (grant.version !== current.version) throw denied()
      if (claim) {
        const receipt: TransferReceipt = { operation: request.operation, attempts: 0, transferred: 0 }
        if (request.operation === 'delete') {
          // Local invalidation and the single dispatch claim must survive an unavailable service or lost reply.
          const key = invalidationKey(current.scopeKey, request.source)
          const marker = { grantId: id, revision: request.revision }
          if (!await tx.replace(grantKind, key, marker)) await tx.insert(grantKind, key, marker)
          receipt.localInvalidated = true
          receipt.remoteDeletion = 'unknown'
        }
        await tx.replace(grantKind, 'grant:' + id, { ...grant, state: 'claimed', receipt })
      }
      return { ...current, grant }
    }
    await this.storage.transaction(this.instanceId, tx => check(tx, true))
    const reserve = () => this.storage.transaction(this.instanceId, async tx => {
      const { grant, args, bytes } = await check(tx)
      const prior = grant.receipt!
      const receipt = { ...prior, transferred: prior.transferred + bytes, attempts: prior.attempts + 1 }
      if (receipt.transferred > request.maxBytes || receipt.attempts > request.maxAttempts) throw denied()
      await tx.replace(grantKind, 'grant:' + id, { ...grant, receipt })
      return args
    })
    if (request.operation === 'delete') {
      let remoteDeletion: TransferReceipt['remoteDeletion'] = 'unknown'
      try {
        remoteDeletion = await withAccount(service, this.storage, this.instanceId, async (run, _, deletable) => {
          if (!deletable) return 'unsupported' as const
          const args = await reserve()
          const rows = await run('delete', args)
          const [row] = rows
          return rows.length === 1 && row && row.scope_key === args[0] && row.source === args[1] && row.revision === args[2]
            ? 'confirmed' as const : 'unknown' as const
        })
      } catch (error) {
        if (error instanceof CoreError) throw error
        // A lost DELETE response cannot authorize another mutation, even if the network error is retryable.
      }
      return this.storage.transaction(this.instanceId, async tx => {
        const { grant } = await check(tx)
        const receipt = { ...grant.receipt!, remoteDeletion, completedAt: Date.now() }
        await tx.replace(grantKind, 'grant:' + id, { ...grant, receipt })
        return { ...describe(service), grantId: id, ...receipt }
      })
    }
    for (let attempts = 1; attempts <= request.maxAttempts; attempts++) {
      await this.storage.transaction(this.instanceId, tx => check(tx))
      try {
        const { rows, operations, args } = await withAccount(service, this.storage, this.instanceId, async (run, operations) => {
          if (request.operation === 'write' && !operations.includes('write')) throw denied()
          const args = await reserve()
          const rows = await run(request.operation, args, async () => { await this.storage.transaction(this.instanceId, tx => check(tx)) })
          return { rows, operations, args }
        })
        return await this.storage.transaction(this.instanceId, async tx => {
          const { scopeKey, read, grant, reference } = await check(tx)
          const magpie = service.method === 'magpie-keyword'
          if (rows.length > (magpie ? 48 : 9) || request.operation !== 'query' && rows.length !== 1) throw denied()
          const valid = new Map<string, Row>()
          const conflicts = new Set<string>()
          let partial = false
          let foreign = false
          for (const row of magpie ? rows : rows.slice(0, 8)) {
            if (row?.scope_key !== scopeKey) { foreign = true; continue }
            if (!Number.isSafeInteger(row.revision) || row.revision < 1 || typeof row.content !== 'string'
              || !row.content.trim() || Buffer.byteLength(row.content) > 32768 || credentialLike(row.content)) { partial = true; continue }
            try { identifier(row.source, 'source') } catch { partial = true; continue }
            if (credentialLike(row.source) || row.source === 'local:') { partial = true; continue }
            if (request.operation === 'write' && (row.source !== args[1] || row.revision !== args[2] || row.content !== args[3])) throw denied()
            if (request.operation === 'read' && (row.source !== args[1] || row.revision !== args[2]
              || contentDigest(row.content) !== reference?.contentDigest)) throw denied()
            if (request.operation === 'query' && request.after && Buffer.compare(Buffer.from(row.source), Buffer.from(String(args[2]))) <= 0) throw denied()
            if (magpie && (!row.source.startsWith('local:') || await read(row.source.slice(6), row.revision) !== row.content
              || (await tx.get<{ scope: { kind: string } }>('product-memory', row.source.slice(6)))?.scope.kind !== 'shared')) continue
            const prior = valid.get(row.source)
            if (prior && (prior.content !== row.content || prior.revision !== row.revision)) conflicts.add(row.source)
            valid.set(row.source, row)
          }
          const items = []
          for (const row of valid.values()) {
            const invalidated = await tx.get<{ revision: number }>(grantKind, invalidationKey(scopeKey, row.source))
            if (conflicts.has(row.source) || invalidated && invalidated.revision >= row.revision
              || !magpie && row.source.startsWith('local:') && await read(row.source.slice(6), row.revision) !== row.content) {
              partial = true
              continue
            }
            items.push({ source: row.source, revision: row.revision, content: row.content })
          }
          if (!items.length && (foreign || request.operation !== 'query')) throw denied()
          const more = magpie ? items.length > 8 : rows.length === 9
          if (more) items.splice(8)
          const references = items.map(({ source, revision, content }) => ({ source, revision, contentDigest: contentDigest(content) }))
          // Skip even withheld rows when paging so an entirely stale page cannot hide later live references.
          const last = magpie ? items.at(-1)?.source : [...valid.keys()].at(-1)
          const next = request.operation === 'query' && more && last
            ? { cursor: last, keywordDigest: digest(request.keyword) } : undefined
          const result = { references, ...next }
          const receipt = { ...grant.receipt!, completedAt: Date.now() }
          await tx.replace(grantKind, 'grant:' + id, { ...grant, result, receipt })
          return { ...describe(service), verified: true, operations, ...receipt, grantId: id, scope: scopeKey, items,
            ...(partial || foreign ? { partial: true } : {}), ...(next ? { cursor: id } : {}) }
        })
      } catch (error) {
        if (error instanceof CoreError) throw error
        if (attempts === request.maxAttempts || !retryable.has((error as { code: string })?.code)) throw unavailable()
      }
    }
    throw unavailable()
  }

  private select({ serviceId, account, destination }: { serviceId?: unknown; account?: unknown; destination?: unknown }) {
    const service = this.services.find(row => row.id === serviceId && row.account === account)
    if (!service || describe(service).destination !== destination) throw denied()
    return service
  }
}
