import { createHash, randomUUID } from 'node:crypto'
import { commandTransaction } from './commands.js'
import { CoreError } from './model.js'
import type { AsyncTx, Storage } from './storage.js'

export interface MagpieMemoryService {
  id: string
  account: string
  endpoint: string
  projectId: string
  projectKey: string
  version: '0.1.8096'
  method: 'magpie-keyword'
  billing: 'self-hosted-unmetered'
  password: () => Promise<string>
}

export interface KeywordRow { scope_key: string; source: string; revision: number; content: string }
export type KeywordOperation = 'query' | 'write' | 'read' | 'delete'
export type KeywordRun = (operation: KeywordOperation, args: (string | number)[], revalidate?: () => Promise<void>) => Promise<KeywordRow[]>
interface ExportRecord { source: string; revision: number; fingerprint: string; remoteId?: string; state: 'pending' | 'saved' }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const unavailable = () => new CoreError('UNAVAILABLE', 'The configured Magpie service could not verify its version, scope or keyword memory.')
const denied = () => new CoreError('MEMORY_DENIED', 'Review the original Magpie memory source and permission.')
const prefix = 'DS-SA-MEMORY-v1 '
const kind = 'external-memory-grant'

function envelope(args: (string | number)[]) {
  const [, source, revision, content] = args
  return prefix + Buffer.from(JSON.stringify({ source, revision, content })).toString('base64url')
}

export function magpieExportBytes(args: (string | number)[]) {
  const size = Buffer.byteLength(envelope(args))
  if (size > 1900) throw new CoreError('MEMORY_BUDGET', 'This Magpie protocol accepts one short fact per explicit export.')
  return size
}

export function supportedMagpieMemory(service: MagpieMemoryService) {
  if (service?.method !== 'magpie-keyword' || service.version !== '0.1.8096' || service.billing !== 'self-hosted-unmetered'
    || typeof service.password !== 'function' || ![service.id, service.account].every(value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,63}$/u.test(value))
    || typeof service.projectId !== 'string' || !/^project-[a-zA-Z0-9_.-]{1,200}$/u.test(service.projectId)
    || typeof service.projectKey !== 'string' || typeof service.endpoint !== 'string'
    || !/^github[.]com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/u.test(service.projectKey)) return false
  try {
    const url = new URL(service.endpoint)
    return (url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1')
      && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/mcp/magpie/memory'
  } catch { return false }
}

async function boundedBody(response: Response, limit: number) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length') ?? 0) > limit) throw unavailable()
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw unavailable()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Only the explicitly configured keyword protocol is enabled. The service has no revision cursor or physical delete tool. */
export class MagpieKeywordMemory {
  private readonly namespace: string
  private readonly recordPrefix: string
  private session?: string
  private identity?: string

  constructor(private readonly service: MagpieMemoryService, private readonly storage: Storage, private readonly instanceId: string) {
    this.namespace = 'ds-sa-' + digest([instanceId, service.id, service.account, service.endpoint, service.projectId, service.projectKey]).slice(0, 24)
    this.recordPrefix = 'magpie-export:' + this.namespace + ':'
  }

  private async secret() {
    const secret = await this.service.password()
    if (typeof secret !== 'string' || secret.length < 16 || this.identity && this.identity !== digest(secret)) throw denied()
    this.identity = digest(secret)
    return secret
  }

  private async rpc(method: string, params: unknown, revalidate?: () => Promise<void>) {
    let response: Response
    const secret = await this.secret()
    const id = randomUUID()
    await revalidate?.()
    try {
      response = await fetch(this.service.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(7000),
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + secret, 'MCP-Protocol-Version': '2024-11-05',
          'X-Magpie-Mcp-Client': 'ds-superagent', 'X-Magpie-Memory-Project-Key': this.service.projectKey,
          ...(this.session ? { 'Mcp-Session-Id': this.session } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })
    } catch { throw unavailable() }
    const body = await boundedBody(response, 256000)
    const session = response.headers.get('Mcp-Session-Id')
    if (session) this.session = session
    let message
    try {
      const lines = body.split(/\r?\n/u).filter(line => line.startsWith('data: '))
      message = JSON.parse(lines.length ? lines.at(-1)!.slice(6) : body)
    } catch { throw unavailable() }
    if (message?.id !== id || message.jsonrpc !== '2.0' || message.error || message.result?.isError || !message.result) throw unavailable()
    return message.result as { protocolVersion?: string; serverInfo?: { name?: string; version?: string }; tools?: { name: string }[];
      structuredContent?: { server?: { name?: string; version?: string }; project?: { key?: string; scope?: string } };
      content?: { type: string; text?: string }[] }
  }

  private tool(name: string, args: Record<string, unknown>, revalidate?: () => Promise<void>) {
    return this.rpc('tools/call', { name, arguments: args }, revalidate)
  }

  async verify() {
    const identity = await fetch(new URL('/v1/magpie/limit', this.service.endpoint), { redirect: 'error', signal: AbortSignal.timeout(7000),
      headers: { authorization: 'Bearer ' + await this.secret() } })
    const info = JSON.parse(await boundedBody(identity, 65536))
    // The verified MCP-only combination is the server's public representation of gateway-key models none.
    if (info?.key !== this.service.account || info.full || !Array.isArray(info.models)
      || info.models.length !== 1 || info.models[0] !== '-') throw denied()
    const { serverInfo, protocolVersion } = await this.rpc('initialize', { protocolVersion: '2024-11-05',
      capabilities: {}, clientInfo: { name: 'ds-superagent', version: '1' } })
    if (protocolVersion !== '2024-11-05' || serverInfo?.name !== 'magpie-memory' || serverInfo.version !== this.service.version) throw unavailable()
    const listed = await this.rpc('tools/list', {})
    if (!['memory_search', 'memory_save', 'memory_forget', 'memory_context'].every(name => listed.tools?.some(tool => tool.name === name))) throw unavailable()
    const current = (await this.tool('memory_context', {})).structuredContent
    if (current?.server?.version !== this.service.version || current.project?.key !== this.service.projectKey
      || current.project.scope !== 'project:' + this.service.projectKey) throw unavailable()
  }

  private async exportsIn(tx: AsyncTx) {
    const page = await tx.scan<ExportRecord>(kind, { after: this.recordPrefix, limit: 50 })
    const rows = page.items.filter(row => row.id.startsWith(this.recordPrefix))
    if (rows.length > 48 || page.cursor?.startsWith(this.recordPrefix)) throw denied()
    return rows
  }

  private async search(revalidate?: () => Promise<void>) {
    // Empty query prevents the service from embedding query text. Search the bounded records locally by keyword.
    const result = await this.tool('memory_search', { scope: 'project', tags: [this.namespace], limit: 50 }, revalidate)
    const text = result.content?.filter(part => part.type === 'text').map(part => part.text ?? '').join('\n') ?? ''
    const lines = text.split(/\r?\n/u).filter(line => line.startsWith('['))
    if (lines.length >= 50) throw denied()
    const found: { id: string; encoded: string }[] = []
    for (const line of lines) {
      const id = /^\[([a-zA-Z0-9_-]{1,100})\]/u.exec(line)?.[1]
      const payload = /DS-SA-MEMORY-v1 ([a-zA-Z0-9_-]+)$/u.exec(line)?.[1]
      if (id && payload && line.includes('this project (' + this.service.projectKey + ')')
        && line.includes('#' + this.namespace + ',')) found.push({ id, encoded: prefix + payload })
    }
    return found
  }

  private async list(scope: string, revalidate?: () => Promise<void>) {
    const found = await this.search(revalidate)
    const expected = await this.storage.transaction(this.instanceId, tx => this.exportsIn(tx))
    const rows: KeywordRow[] = []
    for (const { id, encoded } of found) {
      const known = expected.find(row => row.value.state === 'saved' && row.value.remoteId === id)?.value
      if (!known || digest(encoded) !== known.fingerprint) continue
      const payload = encoded.slice(prefix.length)
      let record: { source: string; revision: number; content: string }
      try { record = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { continue }
      if (record.source !== known.source || record.revision !== known.revision) continue
      rows.push({ scope_key: scope, source: record.source, revision: record.revision, content: record.content })
    }
    return rows
  }

  async run(operation: KeywordOperation, args: (string | number)[], revalidate?: () => Promise<void>): Promise<KeywordRow[]> {
    const scope = String(args[0])
    if (operation === 'delete') throw denied()
    if (operation === 'write') {
      const [, source, revision, content] = args
      const encoded = envelope(args)
      const fingerprint = digest(encoded)
      const key = this.recordPrefix + digest([source, revision])
      const claimed = await commandTransaction(this.storage, this.instanceId, async tx => {
        const prior = await tx.get<ExportRecord>(kind, key)
        if (prior) {
          if (prior.fingerprint !== fingerprint) throw denied()
          return prior
        }
        if ((await this.exportsIn(tx)).length >= 48) throw new CoreError('MEMORY_BUDGET', 'The verified Magpie record limit has been reached.')
        const record: ExportRecord = { source: String(source), revision: Number(revision), fingerprint, state: 'pending' }
        await tx.insert(kind, key, record)
      })
      if (claimed?.state !== 'saved') {
        let id: string | undefined
        if (claimed) {
          // A lost reply permits checking the exact receipt, never a second save.
          const matches = (await this.search(revalidate)).filter(row => row.encoded === encoded)
          if (matches.length !== 1) throw unavailable()
          id = matches[0]?.id
        } else {
          let dispatched = false
          try {
            const result = await this.tool('memory_save', { text: encoded, kind: 'fact', scope: 'project', tags: [this.namespace] }, async () => {
              await revalidate?.()
              dispatched = true
            })
            const text = result.content?.find(part => part.type === 'text')?.text ?? ''
            id = /^(?:Remembered:|Already remembered, merged:) \[([a-zA-Z0-9_-]{1,100})\]/u.exec(text)?.[1]
            if (!text.includes(encoded)) throw unavailable()
          } catch (error) {
            if (!dispatched) await commandTransaction(this.storage, this.instanceId, async tx => {
              const record = await tx.get<ExportRecord>(kind, key)
              if (record?.state === 'pending' && record.fingerprint === fingerprint) await tx.remove(kind, key)
            })
            throw error
          }
        }
        if (!id) throw unavailable()
        await commandTransaction(this.storage, this.instanceId, async tx => {
          const record = await tx.get<ExportRecord>(kind, key)
          if (!record || record.fingerprint !== fingerprint || record.state === 'saved' && record.remoteId !== id) throw denied()
          await tx.replace(kind, key, { ...record, state: 'saved', remoteId: id })
        })
      }
      return (await this.list(scope, revalidate)).filter(row => row.source === source && row.revision === revision && row.content === content)
    }
    const rows = await this.list(scope, revalidate)
    if (operation === 'read') return rows.filter(row => row.source === args[1] && row.revision === args[2])
    const keyword = String(args[1]).toLocaleLowerCase()
    return rows.filter(row => row.content.toLocaleLowerCase().includes(keyword)
      && (args[2] === undefined || Buffer.compare(Buffer.from(row.source), Buffer.from(String(args[2]))) > 0))
      .sort((left, right) => Buffer.compare(Buffer.from(left.source), Buffer.from(right.source)))
  }
}
