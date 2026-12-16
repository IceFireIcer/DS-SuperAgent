import { isRecallTool } from './context-recall.js'
import { isCapabilityResult } from './capability-lifecycle.js'
import { createHash } from 'node:crypto'
import { CoreError, identifier } from './model.js'
import type { NativeTool } from './native-sessions.js'
import type { AsyncTx, Storage } from './storage.js'

export interface ContextEvidenceScope {
  role: 'main' | 'router' | 'worker'
  sessionId: string
  ticketId?: string
  generation?: string | number
}

export type ContextEvidenceAuthorization = (tx: AsyncTx, scope: Readonly<ContextEvidenceScope>, source: string) => boolean | Promise<boolean>
export interface ContextEvidenceRequest { id: string; after?: string; maxBytes?: number }
export interface ContextEvidenceRef {
  id: string
  tool: 'read_context_evidence'
  summary: string
  totalBytes: number
  truncated: true
}

interface EvidenceHeader { source: string; totalBytes: number }

// Base64 also keeps NUL and chunks that split a code point safe in JSONB.
const chunkBytes = 48 * 1024
export const contextPageLimit = 16384
const toolName = 'read_context_evidence'
const summaryBytes = 240
// Escaped quotes and backslashes can double the preview. Control characters are removed before encoding.
export const contextReferenceBytes = 64 + 2 * summaryBytes + Buffer.byteLength(JSON.stringify({
  id: '', tool: toolName, summary: '', totalBytes: Number.MAX_SAFE_INTEGER, truncated: true,
}))

export function contextOffset(after: string | undefined, version: string, totalBytes: number, allowLegacy = false) {
  if (after === undefined) return 0
  const parts = typeof after === 'string' && /^(0|[1-9]\d{0,15})(?::([a-f0-9]{64}))?$/u.exec(after)
  if (!parts || (parts[2] === undefined && !allowLegacy) || (parts[2] !== undefined && parts[2] !== version)) {
    throw new CoreError('CONTEXT_CURSOR_STALE', 'Restart from the first page of this evidence reference.')
  }
  const offset = Number(parts[1])
  if (!Number.isSafeInteger(offset) || offset > totalBytes) throw new CoreError('INVALID_INPUT', 'Use a byte cursor from this context card.')
  return offset
}

/** The buffer starts at offset and includes at least one lookahead byte unless it ends the text. */
export function contextPage(bytes: Buffer, offset: number, maxBytes: number, totalBytes: number, version: string) {
  if (bytes.length && (bytes[0]! & 0xc0) === 0x80) throw new CoreError('INVALID_INPUT', 'Use a cursor at a UTF-8 character boundary.')
  let end = Math.min(bytes.length, maxBytes)
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--
  const truncated = offset + end < totalBytes
  if (!end && truncated) throw new CoreError('INCOMPLETE_STATE', 'The requested evidence page is unavailable.')
  return { text: bytes.toString('utf8', 0, end), pagination: { totalBytes, returnedBytes: end, truncated,
    ...(truncated ? { cursor: `${offset + end}:${version}` } : {}) } }
}

export function contextSummary(text: string, maxBytes = summaryBytes) {
  const prefix = text.slice(0, maxBytes + 1).replace(/[\s\p{Cc}]+/gu, ' ').trim()
  if (text.length <= maxBytes && Buffer.byteLength(prefix) <= maxBytes) return prefix
  let summary = ''
  let remaining = maxBytes - Buffer.byteLength('…')
  for (const character of prefix) {
    remaining -= Buffer.byteLength(character)
    if (remaining < 0 || /\p{Cs}/u.test(character)) break
    summary += character
  }
  return summary + '…'
}

export class ContextEvidence {
  constructor(private readonly storage: Storage, private readonly instanceId: string) {}

  bind(scope: ContextEvidenceScope, authorize: ContextEvidenceAuthorization) {
    identifier(scope.sessionId, 'sessionId')
    if (scope.ticketId !== undefined) identifier(scope.ticketId, 'ticketId')
    if (typeof scope.generation === 'string') identifier(scope.generation, 'generation')
    else if (scope.generation !== undefined && (!Number.isSafeInteger(scope.generation) || scope.generation < 0)) {
      throw new CoreError('INVALID_INPUT', 'A context generation must be an identifier or a nonnegative integer.')
    }
    if (!['main', 'router', 'worker'].includes(scope.role) || typeof authorize !== 'function') {
      throw new CoreError('INVALID_INPUT', 'Context evidence requires a role and a current authorization check.')
    }
    return new BoundContextEvidence(this.storage, this.instanceId, Object.freeze({ ...scope }), authorize)
  }
}

export class BoundContextEvidence {
  private readonly prefix: string

  constructor(private readonly storage: Storage, private readonly instanceId: string,
    readonly scope: Readonly<ContextEvidenceScope>, private readonly authorize: ContextEvidenceAuthorization) {
    const identity = [instanceId, scope.role, scope.sessionId, scope.ticketId ?? null, scope.generation ?? null]
    this.prefix = createHash('sha256').update(JSON.stringify(identity)).digest('hex') + ':'
  }

  async hasReferences() {
    return this.storage.transaction(this.instanceId, async tx => {
      const prefix = `ref:${this.prefix}`
      let after = prefix
      const denied = new Set<string>()
      for (;;) {
        const page = await tx.scan<EvidenceHeader>('context-evidence', { after, limit: 32 })
        for (const item of page.items) {
          if (!item.id.startsWith(prefix)) return false
          const { source } = item.value
          if (denied.has(source) || isRecallTool(source) || isCapabilityResult(source)) continue
          if (await this.authorize(tx, this.scope, source) === true) return true
          denied.add(source)
        }
        if (!page.cursor || !page.cursor.startsWith(prefix)) return false
        after = page.cursor
      }
    })
  }

  async store(text: string, source = 'tool-result'): Promise<ContextEvidenceRef> {
    identifier(source, 'source')
    const bytes = Buffer.from(text)
    const id = createHash('sha256').update(this.prefix).update(JSON.stringify(source)).update(bytes).digest('hex')
    const key = `ref:${this.prefix}${id}`
    await this.storage.transaction(this.instanceId, async tx => {
      await this.check(tx, source)
      if (await tx.get<EvidenceHeader>('context-evidence', key)) return
      await tx.insert('context-evidence', key, { source, totalBytes: bytes.length })
      for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
        const data = bytes.toString('base64', offset, Math.min(bytes.length, offset + chunkBytes))
        await tx.insert('context-evidence', `data:${this.prefix}${id}:${offset}`, { data })
      }
    })
    return { id, tool: toolName, summary: contextSummary(text), totalBytes: bytes.length, truncated: true }
  }

  async read(request: ContextEvidenceRequest) {
    const { id, after, maxBytes = 4096 } = request
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id) || !Number.isInteger(maxBytes) || maxBytes < 4 || maxBytes > contextPageLimit) {
      throw new CoreError('INVALID_INPUT', 'Use a context evidence ID and a page size from 4 to 16384 bytes.')
    }
    const key = `ref:${this.prefix}${id}`
    return this.storage.transaction(this.instanceId, async tx => {
      const header = await tx.get<EvidenceHeader>('context-evidence', key)
      if (!header || isRecallTool(header.source) || isCapabilityResult(header.source)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This context evidence is unavailable to the current Session.')
      }
      await this.check(tx, header.source)
      const { totalBytes } = header
      const offset = contextOffset(after, id, totalBytes)
      const start = offset - offset % chunkBytes
      const chunks: Buffer[] = []
      for (let pos = start; pos < Math.min(totalBytes, offset + maxBytes + 1); pos += chunkBytes) {
        const chunk = await tx.get<{ data: string }>('context-evidence', `data:${this.prefix}${id}:${pos}`)
        const bytes = Buffer.from(chunk?.data ?? '', 'base64')
        if (bytes.length !== Math.min(chunkBytes, totalBytes - pos)) throw new CoreError('INCOMPLETE_STATE', 'A context evidence chunk is missing.')
        chunks.push(bytes)
      }
      return { id, ...contextPage(Buffer.concat(chunks).subarray(offset - start), offset, maxBytes, totalBytes, id) }
    })
  }

  current(tx: AsyncTx) { return this.authorize(tx, this.scope, 'checkpoint') }

  private async check(tx: AsyncTx, source: string) {
    if (await this.authorize(tx, this.scope, source) !== true) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This context evidence is unavailable to the current Session.')
    }
  }

  readonly tool: NativeTool = {
    name: toolName,
    description: 'Read original evidence by id. Start with empty after, then pass pagination.cursor. maxBytes is 4–16384.',
    parameters: { id: { type: 'string', required: true }, after: { type: 'string' }, maxBytes: { type: 'string' } },
    execute: async (args, signal) => {
      signal.throwIfAborted()
      const page = await this.read({ id: args.id, ...(args.after ? { after: args.after } : {}),
        ...(args.maxBytes ? { maxBytes: Number(args.maxBytes) } : {}) })
      signal.throwIfAborted()
      return JSON.stringify(page)
    },
  }
}
