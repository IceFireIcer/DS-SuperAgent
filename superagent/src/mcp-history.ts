import { createHash } from 'node:crypto'
import type { Capability } from './capability-policy.js'
import type { Assignment } from './execution.js'
import { CoreError, identifier } from './model.js'
import type { AsyncTx } from './storage.js'
import type { StoredMcpActivity, WorkerMcpCall, WorkerMcpDenial } from './worker-mcp-calls.js'

type WorkRow = Awaited<ReturnType<typeof import('./work-board.js').authorizedWorkIn>>[number]
type Fact = StoredMcpActivity | WorkerMcpCall | WorkerMcpDenial
const kinds = ['worker-mcp-activity', 'worker-mcp-call', 'worker-mcp-denial'] as const
const unavailable = () => new CoreError('NOT_FOUND', 'MCP activity is unavailable.')

// Only display ledger metadata. The request digest, arguments, results, endpoint and credentials stay private.
function project(fact: Fact, row: WorkRow, assignment: Assignment) {
  const source = 'event' in fact ? fact : fact.origin
  const code = fact.code && /^[A-Z][A-Z0-9_]{0,63}$/u.test(fact.code) ? fact.code : undefined
  const version = 'requestId' in fact ? fact.toolVersion : source?.toolVersion
  const id = createHash('sha256').update('requestId' in fact ? fact.requestId : fact.id).digest('hex')
  const base = { id, role: source?.role ?? 'worker', mode: source?.mode ?? 'unknown',
    assignmentId: fact.assignmentId, generation: fact.generation, sessionId: assignment.sessionId, environmentId: fact.environmentId,
    work: { conversationId: row.conversationId, mainId: row.mainId, workBriefId: row.workBriefId, workItemId: row.id, ticketId: fact.ticketId },
    ...(source?.capabilityId ? { capabilityId: source.capabilityId } : {}),
    ...(version && /^[0-9a-f]{64}$/u.test(version) ? { toolVersion: version } : {}),
    ...(fact.toolName ? { toolName: fact.toolName } : {}), ...(fact.serverName ? { serverName: fact.serverName } : {}),
    ...(code ? { code } : {}) }
  if ('requestId' in fact) return { ...base, event: 'called' as const, at: fact.startedAt,
    ...(fact.inputBytes !== undefined ? { inputBytes: fact.inputBytes } : {}),
    ...(fact.resultBytes !== undefined ? { resultBytes: fact.resultBytes } : {}),
    ...(fact.settledAt !== undefined && fact.settledAt >= fact.startedAt ? { elapsedMs: fact.settledAt - fact.startedAt } : {}),
    outcome: fact.state === 'confirmed' ? fact.outcome ?? 'unknown' : 'unknown' }
  if ('deniedAt' in fact) return { ...base, event: 'denied' as const, at: fact.deniedAt }
  return { ...base, event: fact.event, at: fact.at, ...(fact.bytes !== undefined ? { bytes: fact.bytes } : {}),
    ...(fact.tokens !== undefined ? { tokens: fact.tokens } : {}) }
}

export async function mcpHistory(tx: AsyncTx, works: WorkRow[], payload: Record<string, unknown>) {
  const { id, workItemId, ticketId, host, limit = 30, after } = payload
  if (id !== undefined) identifier(id, 'id')
  if (workItemId !== undefined) identifier(workItemId, 'workItemId')
  if (ticketId !== undefined) identifier(ticketId, 'ticketId')
  if ((!workItemId && !id && host !== true) || (ticketId && !workItemId)
    || host !== undefined && (host !== true || !!id)
    || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new CoreError('INVALID_INPUT', 'Choose one MCP service or work item and a valid page size.')
  }
  const selected = id && await tx.get<Capability>('capability-definition', id)
  if (id && (!selected || selected.id !== id || selected.definition.kind !== 'mcp')) throw unavailable()
  const targets = works.filter(work => work.ticketId && (!workItemId || work.id === workItemId) && (!ticketId || work.ticketId === ticketId))
  if (workItemId && !targets.length) throw unavailable()
  const byTicket = new Map(targets.map(work => [work.ticketId!, work]))
  const assignments = new Map<string, Assignment | undefined>()
  const unique = new Map<string, ReturnType<typeof project>>()
  let truncated = false
  let legacy = false
  for (const kind of kinds) {
    const prefix = workItemId ? JSON.stringify([kind, targets[0]!.ticketId]) + ':' : ''
    let cursor = prefix
    for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
      const page = await tx.scan<Fact>(kind, { limit: 100, after: cursor })
      for (const entry of page.items) {
        const fact = entry.value
        const row = byTicket.get(fact.ticketId)
        if (!row || row.id !== fact.workItemId || entry.id !== fact.id || !entry.id.startsWith(JSON.stringify([kind, fact.ticketId]) + ':')) continue
        const origin = 'event' in fact ? fact : fact.origin
        if (!origin) legacy = true
        if (id && origin?.capabilityId !== id || host && origin?.mode !== 'direct') continue
        const key = JSON.stringify(['assignment-history', fact.ticketId]) + ':' + fact.assignmentId
        if (!assignments.has(key)) {
          const assignment = await tx.get<Assignment>('assignment-history', key) ?? await tx.get<Assignment>('assignment', fact.ticketId)
          assignments.set(key, assignment)
        }
        const assignment = assignments.get(key)
        if (!assignment || assignment.ticketId !== fact.ticketId || assignment.id !== fact.assignmentId
          || assignment.generation !== fact.generation || assignment.environment?.id !== fact.environmentId) continue
        const item = project(fact, row, assignment)
        unique.set(item.id, item)
      }
      if (!page.cursor || !page.cursor.startsWith(prefix)) break
      cursor = page.cursor
      if (pageNumber === 99) truncated = true
    }
  }
  const records = [...unique.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
  const start = after === undefined ? 0 : records.findIndex(record => record.id === after) + 1
  if (after !== undefined && !start) throw new CoreError('INVALID_INPUT', 'Refresh MCP activity and try again.')
  const items = records.slice(start, start + limit)
  const calls = records.filter(item => item.event === 'called')
  const schemaTokens = records.reduce((sum, item) => sum + ('tokens' in item ? item.tokens ?? 0 : 0), 0)
  return { items, truncated, legacy, ...(start + limit < records.length ? { cursor: items.at(-1)!.id } : {}),
    summary: { calls: calls.length, successes: calls.filter(item => item.outcome === 'success').length,
      schemaTokens: schemaTokens || null, cost: 'unknown' } }
}
