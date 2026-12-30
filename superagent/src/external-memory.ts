import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'pg'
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

export interface ExternalMemoryService {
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
}

type Selection = { operation: 'query'; keyword: string } | { operation: 'write'; entryId: string; revision: number }
type Request = Selection & ExternalMemoryScope & {
  serviceId: string; account: string; destination: string; transfer: true; maxBytes: number; maxAttempts: number
}
type Row = { scope_key: string; source: string; revision: number; content: string }
const denied = () => new CoreError('MEMORY_DENIED', 'Review the external service, scope, data and transfer budget again.')
const unavailable = () => new CoreError('UNAVAILABLE', 'The configured keyword service could not verify this operation.')
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const retryable = new Set(['40001', '40P01', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED'])
const grantKind = 'external-memory-grant'

function supported(service: ExternalMemoryService) {
  return service?.method === 'postgres-keyword' && service.billing === 'self-hosted-unmetered'
    && typeof service.password === 'function' && Number.isSafeInteger(service.port) && service.port > 0 && service.port <= 65535
    && [service.account, service.database, service.id].every(name => typeof name === 'string' && /^[a-zA-Z0-9_.-]{1,63}$/u.test(name))
    && typeof service.host === 'string' && /^[a-zA-Z0-9.-]{1,253}$/u.test(service.host)
    && (service.ssl === true || service.ssl === false && service.host === '127.0.0.1')
}

function describe({ id, host, port, database, account, ssl, method, billing }: ExternalMemoryService) {
  return { id, account, destination: host + ':' + port + '/' + database, ssl, method, billing }
}

function validate(value: unknown): Request {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw denied()
  const request = value as Request
  const fields = ['conversationId', 'workspaceId', 'projectId', 'workItemId', 'serviceId', 'account', 'destination', 'operation',
    'transfer', 'maxBytes', 'maxAttempts']
  identifier(request.conversationId, 'conversationId')
  if (request.operation === 'query') {
    fields.push('keyword')
    identifier(request.keyword, 'keyword')
    if (Buffer.byteLength(request.keyword) > 256 || credentialLike(request.keyword)) throw denied()
  } else if (request.operation === 'write') {
    fields.push('entryId', 'revision')
    identifier(request.entryId, 'entryId')
    if (!Number.isSafeInteger(request.revision) || request.revision < 1) throw denied()
  } else throw denied()
  if (Object.keys(request).some(key => !fields.includes(key)) || request.transfer !== true
    || ![1, 2].includes(request.maxAttempts) || !Number.isSafeInteger(request.maxBytes)
    || request.maxBytes < 1 || request.maxBytes > 65536) throw denied()
  return structuredClone(request)
}

const verify = `SELECT current_user AS account, current_database() AS database,
  has_table_privilege(oid, 'SELECT') AS readable,
  has_table_privilege(oid, 'INSERT') AND has_table_privilege(oid, 'UPDATE') AS writable
  FROM pg_catalog.pg_class WHERE oid = 'public.ds_keyword_memory'::regclass AND relkind = 'r'
  AND NOT relhasrules AND NOT relhastriggers`
const lookup = `SELECT scope_key, source, revision, content FROM public.ds_keyword_memory
  WHERE scope_key = $1 AND strpos(lower(content), lower($2)) > 0
    AND octet_length(content) <= 32768 AND octet_length(source) <= 512
  ORDER BY source LIMIT 8`
const write = `INSERT INTO public.ds_keyword_memory AS existing (scope_key, source, revision, content)
  VALUES ($1, $2, $3, $4) ON CONFLICT (scope_key, source) DO UPDATE
  SET revision = excluded.revision, content = excluded.content
  WHERE existing.revision < excluded.revision OR (existing.revision = excluded.revision AND existing.content = excluded.content)
  RETURNING scope_key, source, revision, content`

async function withAccount<T>(service: ExternalMemoryService, use: (client: Client, operations: Selection['operation'][]) => Promise<T>) {
  const client = new Client({ host: service.host, port: service.port, user: service.account, database: service.database,
    ssl: service.ssl, password: service.password, connectionTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 6000,
    options: '-c search_path=pg_catalog' })
  client.on('error', () => {})
  try {
    await client.connect()
    const identity = (await client.query(verify)).rows[0]
    if (identity?.account !== service.account || identity.database !== service.database || identity.readable !== true) throw denied()
    return await use(client, identity.writable === true ? ['query', 'write'] : ['query'])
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
        return await withAccount(service, async (_, operations) => ({ ...describe(service), verified: true, operations }))
      } catch (error) {
        throw error instanceof CoreError ? error : unavailable()
      }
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
    const scope = { conversationId, ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(projectId !== undefined ? { projectId } : {}), ...(workItemId !== undefined ? { workItemId } : {}) }
    const fingerprint = digest([describe(service), request])
    const head = 'target:' + digest([conversationId, workItemId ?? null])
    const prepare = async (tx: AsyncTx) => {
      const { scopeKey, version, read } = await this.memory.externalAccessIn(tx, scope)
      const args: (string | number)[] = [scopeKey]
      if (request.operation === 'query') args.push(request.keyword)
      else {
        const content = await read(request.entryId, request.revision)
        if (!content || credentialLike(content) || Buffer.byteLength(content) > 32768) throw denied()
        args.push('local:' + request.entryId, request.revision, content)
      }
      const bytes = args.reduce<number>((total, field) => total + Buffer.byteLength(String(field)), 0)
      if (bytes > request.maxBytes) throw denied()
      return { version: digest([version, args]), scopeKey, read, args, bytes }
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
        const { version } = await prepare(tx)
        const grant: Grant = { id: randomUUID(), fingerprint, version, expiresAt: Date.now() + 300000, state: 'approved' }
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
      const current = await prepare(tx)
      if (grant.version !== current.version) throw denied()
      if (claim) await tx.replace(grantKind, 'grant:' + id, { ...grant, state: 'claimed' })
      return current
    }
    await this.storage.transaction(this.instanceId, tx => check(tx, true))
    let transferred = 0
    for (let attempts = 1; attempts <= request.maxAttempts; attempts++) {
      await this.storage.transaction(this.instanceId, tx => check(tx))
      try {
        const { rows, operations, args } = await withAccount(service, async (client, operations) => {
          if (!operations.includes(request.operation)) throw denied()
          const { args, bytes } = await this.storage.transaction(this.instanceId, tx => check(tx))
          transferred += bytes
          if (transferred > request.maxBytes) throw denied()
          const { rows } = await client.query<Row>(request.operation === 'query' ? lookup : write, args)
          return { rows, operations, args }
        })
        return await this.storage.transaction(this.instanceId, async tx => {
          const { scopeKey, read } = await check(tx)
          if (rows.length > 8 || request.operation === 'write' && rows.length !== 1) throw denied()
          const items = []
          for (const row of rows) {
            if (row.scope_key !== scopeKey || !Number.isSafeInteger(row.revision) || row.revision < 1
              || typeof row.content !== 'string' || Buffer.byteLength(row.content) > 32768) throw denied()
            identifier(row.source, 'source')
            if (request.operation === 'write' && (row.source !== args[1] || row.revision !== args[2] || row.content !== args[3])) throw denied()
            if (row.source.startsWith('local:') && await read(row.source.slice(6), row.revision) !== row.content) continue
            items.push({ source: row.source, revision: row.revision, content: row.content })
          }
          return { ...describe(service), verified: true, operations, operation: request.operation, scope: scopeKey, attempts, transferred, items }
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
