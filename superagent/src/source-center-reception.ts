import { createHash } from 'node:crypto'
import { CoreError } from './model.js'
import type { SourceEvent, SourceReceipt } from './source-events.js'
import type { AsyncTx } from './storage.js'

export interface SourceCenterReception {
  version: 1
  eventId: string
  commandKey: string
  receivedAt: number
  first: boolean
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const sourceCenterReceptionPrefix = (eventId: string) => `source-center-reception:${hash(eventId)}:`

export function sourceCommandMatches(event: SourceEvent, commandKey: string) {
  try {
    const identity = JSON.parse(commandKey)
    return Array.isArray(identity) && identity.length === 3 && identity[0] === event.source.sourceInstanceId
      && identity[1] === event.source.actorId && typeof identity[2] === 'string'
  } catch { return false }
}

export async function firstSourceReception(tx: AsyncTx, event: SourceEvent) {
  const first = await tx.get<SourceCenterReception>('source-command', `${sourceCenterReceptionPrefix(event.id)}first`)
  if (!first?.first || first.version !== 1 || first.eventId !== event.id || event.instanceId !== tx.instanceId
    || !Number.isSafeInteger(first.receivedAt) || first.receivedAt < 0 || first.receivedAt > 8_640_000_000_000_000
    || !sourceCommandMatches(event, first.commandKey)) return
  const command = await tx.get<{ receipt?: SourceReceipt }>('source-command', first.commandKey)
  if (command?.receipt?.status === 'recorded' && command.receipt.eventId === event.id) return first.receivedAt
}

/** Call after inserting the source-command receipt, in that same transaction. */
export async function recordSourceCenterReception(tx: AsyncTx, eventId: string, commandKey: string, receivedAt: number, first = true) {
  const event = await tx.get<SourceEvent>('source-event', eventId)
  const command = await tx.get<{ receipt: SourceReceipt }>('source-command', commandKey)
  if (!event || event.id !== eventId || event.instanceId !== tx.instanceId || command?.receipt.status !== 'recorded'
    || command.receipt.eventId !== eventId || !sourceCommandMatches(event, commandKey)
    || !Number.isSafeInteger(receivedAt) || receivedAt < 0 || receivedAt > 8_640_000_000_000_000) {
    throw new CoreError('INCOMPLETE_STATE', 'A source reception must match its committed event and command receipt.')
  }
  const key = `${sourceCenterReceptionPrefix(eventId)}${first ? 'first' : hash(commandKey)}`
  const prior = await tx.get<SourceCenterReception>('source-command', key)
  if (prior) {
    if (prior.eventId !== eventId || prior.commandKey !== commandKey || prior.version !== 1) {
      throw new CoreError('IDENTITY_CONFLICT', 'The source reception belongs to another event.')
    }
    return prior
  }
  const record: SourceCenterReception = { version: 1, eventId, commandKey, receivedAt, first }
  await tx.insert('source-command', key, record)
  return record
}
