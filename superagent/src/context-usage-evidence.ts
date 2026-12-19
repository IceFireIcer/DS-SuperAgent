import { createHash } from 'node:crypto'
import type { ContextTurnInput } from './context-observations.js'

export type ContextSourceKind = 'memory' | 'project' | 'external'
export interface ContextReadReceipt {
  kind: ContextSourceKind
  digest: string
  revision?: number
  returnedBytes: number
  totalBytes: number
  complete: boolean
}
export interface ContextEvidenceCapture {
  directionVersion?: number
  reads: ContextReadReceipt[]
  links: { kind: 'report' | 'checkpoint'; digest: string }[]
  configured?: { kind: 'skill' | 'mcp'; name: string }[]
}
export type ContextEvidenceInput = ContextTurnInput
export const contextSourceDigest = (kind: string, id: string) => createHash('sha256').update(JSON.stringify([kind, id])).digest('hex')
const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const name = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/u.test(value)

function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function resultText(data: Record<string, unknown>) {
  const message = object(data.message)
  if (message?.isError === true || data.isError === true) return
  const content = message?.content ?? data.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content) || content.some(part => part?.type !== 'text' || typeof part.text !== 'string')) return
  return content.map(part => part.text).join('')
}

/** Persist successful, paired read receipts without retaining source IDs, arguments or result text. */
export function captureContextEvidence(input: ContextEvidenceInput): ContextEvidenceCapture | undefined {
  const calls = new Map<string, { name: string; seq: number; args: Record<string, unknown> | undefined }>()
  const ambiguous = new Set<string>()
  const results = new Map<string, { seq: number; data: Record<string, unknown> }>()
  const seen = new Set<number>()
  for (const raw of input.events) {
    const event = object(raw)
    if (!event || !count(event.seq) || event.seq < input.startSeq || event.seq > input.endSeq || seen.has(event.seq)) continue
    seen.add(event.seq)
    const data = object(event.data)
    if (!data) continue
    const message = object(data.message)
    const id = message?.toolCallId ?? data.toolCallId ?? data.id ?? data.callId
    if (!name(id)) continue
    if (event.type === 'tool/call' && typeof data.name === 'string'
      && /^(?:read_memory|read_project_index|read_context_evidence|report_ready)(?:_[0-9]+)?$/u.test(data.name)) {
      if (calls.has(id)) ambiguous.add(id)
      if (calls.size < 128) calls.set(id, { name: data.name, seq: event.seq, args: object(data.arguments) })
    } else if (event.type === 'tool/result') {
      if (results.has(id)) ambiguous.add(id)
      if (results.size < 128) results.set(id, { seq: event.seq, data })
    }
  }
  const reads: ContextReadReceipt[] = []
  const links: ContextEvidenceCapture['links'] = []
  for (const link of input.workLinks ?? []) {
    if (name(link.id) && links.length < 128) links.push({ kind: link.kind, digest: contextSourceDigest(link.kind, link.id) })
  }
  for (const [id, call] of calls) {
    const result = results.get(id)
    const text = result && resultText(result.data)
    if (ambiguous.has(id) || text === undefined || !result || result.seq <= call.seq) continue
    if (call.name.startsWith('report_ready')) {
      const report = object(text)
      const reportId = report?.id ?? text
      if (name(reportId)) {
        const digest = contextSourceDigest('report', reportId)
        if (!links.some(link => link.digest === digest)) links.push({ kind: 'report', digest })
      }
      continue
    }
    const body = object(text)
    const pagination = object(body?.pagination)
    if (!body || !name(call.args?.id) || body.id !== call.args.id || typeof body.text !== 'string'
      || !pagination || !count(pagination.returnedBytes) || !count(pagination.totalBytes)
      || pagination.returnedBytes !== Buffer.byteLength(body.text) || pagination.returnedBytes > pagination.totalBytes) continue
    const kind: ContextSourceKind = call.name.startsWith('read_memory') ? 'memory'
      : call.name.startsWith('read_project_index') ? 'project' : 'external'
    if (kind !== 'external' && !count(body.revision)) continue
    reads.push({ kind, digest: contextSourceDigest(kind, body.id), ...(count(body.revision) ? { revision: body.revision } : {}),
      returnedBytes: pagination.returnedBytes, totalBytes: pagination.totalBytes,
      complete: !call.args.after && pagination.truncated === false && pagination.returnedBytes === pagination.totalBytes })
  }
  const configured = input.configuredCapabilities?.filter(item => item.kind === 'skill' || item.kind === 'mcp')
    .slice(0, 128).map(({ kind, name: value }) => ({ kind, name: value }))
  const directionVersion = input.directionVersion
  if (!reads.length && !links.length && configured === undefined && !directionVersion) return
  return { reads, links, ...(configured ? { configured } : {}),
    ...(count(directionVersion) && directionVersion > 0 ? { directionVersion } : {}) }
}
