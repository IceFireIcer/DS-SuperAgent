import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { ClientEvent } from './client-access.js'
import { commandTransaction } from './commands.js'
import { CoreError, identifier } from './model.js'
import { digest, returnAccess } from './return-summary-facts.js'
import type { AsyncTx } from './storage.js'
import type { readWorkBoard, WorkBoardRequest } from './work-board.js'

type Filter = 'since' | 'today' | '24h' | 'all'
interface Address { instanceId: string; conversationId: string; scope: WorkBoardRequest['scope'] }
export interface ReturnSummaryRequest extends Address {
  filter?: Filter
  timeZone?: string
  snapshot?: string
  after?: string
  limit?: number
}

export interface ActivityCursorRequest extends Address {
  snapshot: string
  commandId: string
  receipts: string[]
}

export type ReturnSummaryOptions = Pick<Parameters<typeof readWorkBoard>[1],
  'storage' | 'actorId' | 'clientId' | 'sourceInstanceId' | 'conversationIn' | 'canReadTicket' | 'personal'> & {
    /** Supplied by the authenticated host, never by the request. */
    userId?: string | undefined
    now?: () => number
  }

interface Snapshot { position: number; startRevision: number; syncedAt: number; timeZone: string }
interface Receipt { seq: number; version: string }
type Access = Awaited<ReturnType<typeof returnAccess>>
type Change = NonNullable<Awaited<ReturnType<Access['resolve']>>>
type ReadBlock = Record<number, number>

const invalid = () => new CoreError('INVALID_INPUT', 'Check the activity scope, time filter and page.')
const stale = () => new CoreError('RETURN_SCOPE_CHANGED', 'Refresh changes for the current access scope.')
const eventId = (seq: number) => String(seq).padStart(12, '0')
const headId = (reader: string) => `head:${reader}`
const blockId = (reader: string, seq: number) => `seen:${reader}:${Math.floor((seq - 1) / 256)}`

function validateAddress(request: Address, options: ReturnSummaryOptions) {
  if (!request || !['conversation', 'project', 'all'].includes(request.scope) || Object.hasOwn(request, 'userId')) throw invalid()
  identifier(request.instanceId, 'instanceId')
  identifier(request.conversationId, 'conversationId')
  if (options.userId !== undefined) identifier(options.userId, 'userId')
}

function calendar(timeZone: string) {
  if (typeof timeZone !== 'string' || !timeZone || timeZone.length > 80) throw invalid()
  try { return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }) }
  catch { throw invalid() }
}

// Only the host can issue a snapshot, a continuation or a receipt for a projected journal entry.
async function tokens(tx: AsyncTx, visibility: string) {
  let key = await tx.get<string>('activity-cursor', 'signing-key')
  if (!key) {
    key = randomBytes(32).toString('base64url')
    await tx.insert('activity-cursor', 'signing-key', key)
  }
  const sign = (value: string, ...context: unknown[]) => createHmac('sha256', key)
    .update(JSON.stringify([visibility, ...context, value])).digest('base64url')
  function seal(value: number | Snapshot | Receipt, ...context: unknown[]) {
    const encoded = Buffer.from(JSON.stringify(value)).toString('base64url')
    return `${encoded}.${sign(encoded, ...context)}`
  }
  function open<T>(token: string, ...context: unknown[]): T {
    identifier(token, 'activity token')
    const [encoded, signature, extra] = token.split('.')
    if (!encoded || !signature || extra !== undefined) throw invalid()
    const actual = Buffer.from(signature)
    const expected = Buffer.from(sign(encoded, ...context))
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw stale()
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T
  }
  return { seal, open }
}

async function session(tx: AsyncTx, request: ReturnSummaryRequest, options: ReturnSummaryOptions) {
  const access = await returnAccess(tx, request, options)
  const { seal, open } = await tokens(tx, access.visibility)
  const position = (await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0
  const revision = (await tx.get<{ revision: number }>('activity-cursor', headId(access.reader)))?.revision ?? 0
  const snapshot = request.snapshot ?? seal({ position, startRevision: revision,
    syncedAt: (options.now ?? Date.now)(), timeZone: request.timeZone ?? 'UTC' }, 'snapshot')
  const frame = open<Snapshot>(snapshot, 'snapshot')
  if (frame.position > position || frame.startRevision > revision) throw stale()
  if (request.timeZone !== undefined && request.timeZone !== frame.timeZone) throw invalid()
  const blocks = new Map<string, ReadBlock>()
  async function reads(seq: number) {
    const id = blockId(access.reader, seq)
    let block = blocks.get(id)
    if (!block) {
      block = await tx.get<ReadBlock>('activity-cursor', id) ?? {}
      blocks.set(id, block)
    }
    return block
  }
  return { access, seal, open, snapshot, frame, reads, blocks, revision, hasNewer: position > frame.position }
}

function eventVersion(event: ClientEvent, change: Change) {
  return digest([event.key, event.at, event.kind, event.data, change.work, change.kind, change.detail])
}

export async function readReturnSummary(request: ReturnSummaryRequest, options: ReturnSummaryOptions) {
  validateAddress(request, options)
  const { filter = 'since', limit = 12 } = request
  if (!['since', 'today', '24h', 'all'].includes(filter) || !Number.isSafeInteger(limit) || limit < 1 || limit > 20
    || request.after !== undefined && !request.snapshot) throw invalid()
  if (request.snapshot !== undefined) identifier(request.snapshot, 'snapshot')
  if (request.timeZone !== undefined) calendar(request.timeZone)
  return options.storage.transaction(request.instanceId, async tx => {
    const { access, snapshot, frame, seal, open, reads, hasNewer } = await session(tx, request, options)
    const day = filter === 'today' ? calendar(frame.timeZone) : undefined
    const today = day?.format(frame.syncedAt)
    const items: (Change & { id: string; read: boolean; receipt: string })[] = []
    let through = request.after === undefined ? 0 : open<number>(request.after, 'page', snapshot, filter)
    let gap = false
    // Bound sparse scans too. A page continuation is independent of the personal read position.
    for (let batch = 0; batch < 3 && through < frame.position && items.length < limit; batch++) {
      const page = await tx.scan<ClientEvent>('client-event', {
        limit: Math.min(100, frame.position - through), ...(through ? { after: eventId(through) } : {}),
      })
      if (!page.items.length) gap = true
      for (const { id, value: event } of page.items) {
        if (id !== eventId(through + 1) || event?.seq !== through + 1 || !event.key || !Number.isSafeInteger(event.at)
          || event.at < 0 || event.at > 8.64e15) {
          gap = true
          break
        }
        through = event.seq
        if (day && day.format(event.at) !== today || filter === '24h' && (event.at < frame.syncedAt - 86_400_000 || event.at > frame.syncedAt)) continue
        const firstRead = (await reads(through))[through]
        if (filter === 'since' && firstRead !== undefined && firstRead <= frame.startRevision) continue
        const change = await access.resolve(event)
        if (!change) continue
        items.push({ ...change, id: digest([tx.instanceId, event.key]), read: firstRead !== undefined,
          receipt: seal({ seq: through, version: eventVersion(event, change) }, 'read', snapshot) })
        if (items.length === limit) break
      }
      if (gap) break
    }
    await access.verify()
    return { ...access.address, ...frame, snapshot, filter, items, hasNewer, gap,
      ...(through < frame.position ? { cursor: seal(through, 'page', snapshot, filter) } : {}) }
  })
}

async function save(tx: AsyncTx, id: string, value: object) {
  if (!await tx.replace('activity-cursor', id, value)) await tx.insert('activity-cursor', id, value)
}

export async function markReturnSummaryRead(request: ActivityCursorRequest, options: ReturnSummaryOptions) {
  validateAddress(request, options)
  const { snapshot, commandId, receipts } = request
  identifier(snapshot, 'snapshot')
  identifier(commandId, 'commandId')
  if (!Array.isArray(receipts) || !receipts.length || receipts.length > 20 || new Set(receipts).size !== receipts.length) throw invalid()
  for (const receipt of receipts) identifier(receipt, 'receipt')
  return commandTransaction(options.storage, request.instanceId, async tx => {
    const { access, frame, open, reads, blocks, revision } = await session(tx, request, options)
    const command = `command:${digest([access.principal, commandId])}`
    const fingerprint = digest([snapshot, receipts])
    const prior = await tx.get<{ fingerprint: string; revision: number }>('activity-cursor', command)
    if (prior && prior.fingerprint !== fingerprint) throw new CoreError('COMMAND_CONFLICT', 'This command identifies another read range.')
    const changed = new Set<string>()
    for (const receipt of receipts) {
      const { seq, version } = open<Receipt>(receipt, 'read', snapshot)
      if (!Number.isSafeInteger(seq) || seq < 1 || seq > frame.position) throw invalid()
      const event = await tx.get<ClientEvent>('client-event', eventId(seq))
      if (!event || event.seq !== seq) throw stale()
      const change = await access.resolve(event)
      if (!change || eventVersion(event, change) !== version) throw stale()
      const block = await reads(seq)
      // Keep the first revision, so another device reading a later page cannot close earlier gaps
      // or move a change out of an already open snapshot.
      if (block[seq] === undefined) {
        block[seq] = revision + 1
        changed.add(blockId(access.reader, seq))
      }
    }
    const next = prior?.revision ?? (changed.size ? revision + 1 : revision)
    if (!prior) {
      for (const id of changed) await save(tx, id, blocks.get(id)!)
      if (changed.size) await save(tx, headId(access.reader), { revision: next })
      await tx.insert('activity-cursor', command, { fingerprint, revision: next })
    }
    await access.verify()
    return { ...access.address, snapshot, commandId, receipts, revision: next }
  })
}
