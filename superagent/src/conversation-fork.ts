import { createHash, randomUUID } from 'node:crypto'
import { MessageId } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { commandTransaction } from './commands.js'
import { internalInput, mainPrefix, messageKey, type MainBinding, type MainMessageRecord, type MainSessionLink } from './main-conversation.js'
import { automaticTitle, conversationView, initialConversation, type MainConversationIndex } from './main-navigation.js'
import { mainSourceText } from './main-source-text.js'
import { CoreError, identifier } from './model.js'
import type { NativeSessions } from './native-sessions.js'
import type { AsyncTx, Storage } from './storage.js'

export interface ForkConversation {
  instanceId: string
  conversationId: string
  mainId: string
  scope: string
  commandId: string
  messageId?: string
}

interface ForkPlan {
  fingerprint: string
  parentSession: string
  root: string
  createdAt: number
  binding: MainBinding
  through: string
  digest: string
  published?: boolean
}

interface Turn {
  messageId: string
  replyId: string
  sequence: number
  input: string
  answer: string
  startedAt: number
  endedAt: number
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const changed = () => new CoreError('IDENTITY_CONFLICT', 'The original branch point has changed. Reopen the source conversation.')
const text = (parts: readonly { type: string; text?: string }[]) => parts.flatMap(part => part.type === 'text' ? [part.text ?? ''] : [])

export async function visibleFork(index: MainConversationIndex, lookup: (conversationId: string) => Promise<MainBinding>) {
  if (!index.fork) return index
  const { fork, ...standalone } = index
  try {
    const parent = await lookup(fork.conversationId)
    return parent.mainId === fork.mainId ? index : standalone
  } catch (error) {
    if (error instanceof CoreError && ['SOURCE_NOT_AUTHORIZED', 'NOT_FOUND'].includes(error.code)) return standalone
    throw error
  }
}

async function visibleMessages(tx: AsyncTx, binding: MainBinding) {
  const prefix = mainPrefix(binding.conversationId)
  const messages = new Map<string, MainMessageRecord>()
  let after = prefix + messageKey(0)
  for (;;) {
    const page = await tx.scan<MainMessageRecord>('main-message', { after, limit: 100 })
    for (const { id, value } of page.items) {
      if (id !== prefix + messageKey(value.sequence)) return messages
      if (!value.directionCommand) messages.set(value.id, value)
    }
    if (!page.cursor) return messages
    after = page.cursor
  }
}

// Resolve only visible Main inputs and their settled replies. A recovery turn may have
// a different native input ID. Its control prompt never represents the user's text.
function completedTurns(events: readonly SessionEvent[], messages: Map<string, MainMessageRecord>, adopted?: MainSessionLink) {
  const turns: Turn[] = []
  const inputs = new Map<string, { input: string; startedAt: number }>()
  const replies = new Map<string, { user: MainMessageRecord; reply: MainMessageRecord }>()
  for (const user of messages.values()) {
    if (user.role !== 'user' || user.status !== 'completed') continue
    const reply = messages.get(user.id.startsWith('main-source-message:')
      ? `source-reply:${user.id.slice('main-source-message:'.length)}` : `reply:${user.id}`)
    if (reply?.role === 'main' && reply.status === 'completed') replies.set(reply.replyFrom?.messageId ?? user.id, { user, reply })
  }
  let nativeSequence = 0
  let current: { id: string; adopted: boolean; parts: string[]; replyId?: string } | undefined
  for (const event of events) {
    if (event.type === 'turn/start') current = undefined
    if (event.type === 'user/message') {
      const { id, source, content } = event.data
      const ordinary = Boolean(adopted && source.kind === 'user' && !internalInput.test(id)
        && (adopted.adoptedThroughSeq === undefined || event.seq <= adopted.adoptedThroughSeq))
      if (!ordinary && !messages.has(id) && !replies.has(id)) continue
      const raw = text(content).join('\n')
      const input = id.startsWith('main-source-message:') ? mainSourceText(raw) : raw
      if (input?.trim() && !inputs.has(id)) inputs.set(id, { input, startedAt: event.time })
      current = { id, adopted: ordinary, parts: [] }
      if (ordinary) nativeSequence++
    } else if (current && event.type === 'assistant/message') {
      const parts = text(event.data.message.content)
      if (parts.join('').trim()) {
        current.replyId = event.data.message.id
        current.parts.push(...parts)
        if (current.adopted) nativeSequence++
      }
    } else if (current && event.type === 'turn/end') {
      const { id, parts, replyId } = current
      const pair = replies.get(id)
      const messageId = pair?.user.id ?? id
      const input = inputs.get(messageId)
      if (event.data.reason.kind === 'completed' && input && replyId && (current.adopted || pair)) {
        turns.push({ ...input, messageId, replyId: pair?.reply.id ?? replyId,
          sequence: nativeSequence + (pair?.reply.sequence ?? 0), answer: parts.join('\n'), endedAt: event.time })
      }
      current = undefined
    }
  }
  return { turns, nativeSequence }
}

// DSH needs a protected system head when it resumes a seeded surface. Rebuild the
// surface from plain text, excluding parent instructions, tool calls, streams and grants.
function forkEvents(turns: Turn[], binding: MainBinding, sessions: NativeSessions) {
  const events: SessionEvent[] = []
  const messages: MainMessageRecord[] = []
  const seq = () => SessionSeq(events.length)
  const route = sessions.mainRoute
  if (!route) throw new CoreError('ROLE_NOT_CONFIGURED', 'Main needs its own explicit model route.')
  for (const [index, { input, answer, startedAt, endedAt }] of turns.entries()) {
    const turn = index + 1
    const step = 1
    const id = MessageId(`main-input-${binding.conversationId}-${turn}`)
    events.push({ type: 'turn/start', seq: seq(), time: startedAt, data: { turn } })
    events.push({ type: 'step/start', seq: seq(), time: startedAt, data: { turn, step } })
    if (!index) events.push({ type: 'system/message', seq: seq(), time: startedAt, surfaceOp: 'append',
      data: { turn, step, message: { role: 'system', id: MessageId(`system-${binding.conversationId}`),
        content: [], source: { kind: 'system-prompt', sections: [] } } } })
    events.push({ type: 'user/message', seq: seq(), time: startedAt, surfaceOp: 'append',
      data: { id, role: 'user', content: [{ type: 'text', text: input }], source: { kind: 'user' } } })
    events.push({ type: 'assistant/message', seq: seq(), time: endedAt, surfaceOp: 'append',
      data: { turn, step, stream: [], message: { id: MessageId(`reply:${id}`), role: 'assistant',
        content: [{ type: 'text', text: answer }], source: { kind: 'model', provider: route.provider, model: route.model } } } })
    events.push({ type: 'step/end', seq: seq(), time: endedAt, data: { turn, step } })
    events.push({ type: 'turn/end', seq: seq(), time: endedAt, data: { turn, reason: { kind: 'completed' } } })
    messages.push({ id, role: 'user', sequence: messages.length + 1, createdAt: startedAt,
      status: 'completed', text: '', inputFrom: binding.mainSessionId })
    messages.push({ id: `reply:${id}`, role: 'main', sequence: messages.length + 1, createdAt: endedAt,
      status: 'completed', text: '', replyFrom: { sessionId: binding.mainSessionId, messageId: id } })
  }
  return { events, messages }
}

interface ForkAccess {
  authorize(tx: AsyncTx): Promise<{ binding: MainBinding; root: string }>
  readable(binding: MainBinding): Promise<{ sessionId: string; throughSeq?: number } | undefined>
}

export async function forkConversation(storage: Storage, sessions: NativeSessions, request: ForkConversation, access: ForkAccess) {
  const { instanceId, conversationId, mainId, scope, commandId, messageId } = request
  identifier(commandId, 'commandId')
  identifier(mainId, 'mainId')
  if (messageId !== undefined) identifier(messageId, 'messageId')
  const key = digest([scope, commandId])
  const fingerprint = digest(['fork', conversationId, mainId, messageId])
  const check = async (tx: AsyncTx) => {
    const { binding, root } = await access.authorize(tx)
    if (binding.mainId !== mainId) throw changed()
    const prior = await tx.get<ForkPlan>('main-conversation-command', key)
    if (prior && (prior.fingerprint !== fingerprint || prior.root !== root)) throw changed()
    return { binding, root, prior }
  }
  const receipt = async (tx: AsyncTx, plan: ForkPlan) => {
    const index = await tx.get<MainConversationIndex>('main-conversation', plan.binding.conversationId)
    if (!index || index.mainId !== plan.binding.mainId) throw changed()
    return { status: 'created' as const, conversation: await conversationView(tx, index, scope) }
  }
  const source = await commandTransaction(storage, instanceId, async tx => {
    const current = await check(tx)
    return current.prior?.published ? receipt(tx, current.prior) : current
  })
  if ('status' in source) return source
  const readable = await access.readable(source.binding)
  const events = readable && await sessions.readSessionEvents(readable.sessionId, readable.throughSeq)
  if (!readable || !events) {
    if (source.prior) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'Restore the original conversation and retry the same branch command.')
    return { status: 'unavailable' as const }
  }
  const prepared = await commandTransaction(storage, instanceId, async tx => {
    const { binding, root, prior } = await check(tx)
    if (prior?.published) return receipt(tx, prior)
    if (binding.mainSessionId !== source.binding.mainSessionId || root !== source.root) throw changed()
    const adopted = conversationId.startsWith('session:')
      ? await tx.get<MainSessionLink>('main-session-link', conversationId.slice('session:'.length)) : undefined
    const messages = await visibleMessages(tx, binding)
    const { turns, nativeSequence } = completedTurns(events, messages, adopted)
    const target = prior?.through ?? messageId
    const end = target === undefined ? turns.length - 1 : turns.findIndex(turn => turn.messageId === target || turn.replyId === target)
    const point = turns[end]
    if (!point) {
      if (prior) throw changed()
      const sequence = target && messages.get(target)?.sequence
      const last = sequence ? turns.findLast(turn => turn.sequence < sequence + nativeSequence) : turns.at(-1)
      return { status: 'unavailable' as const, ...(last ? { boundary: { messageId: last.messageId, sequence: last.sequence } } : {}) }
    }
    const prefix = turns.slice(0, end + 1)
    const hash = digest(prefix)
    if (prior && prior.digest !== hash) throw changed()
    const plan: ForkPlan = prior ?? { fingerprint, root, createdAt: Date.now(), parentSession: readable.sessionId,
      through: point.messageId, digest: hash, binding: { instanceId, conversationId: randomUUID(), mainId: `main-${randomUUID()}`,
        mainSessionId: `main-session-${randomUUID()}`, routerSessionId: `router-${randomUUID()}`, generation: 0 } }
    if (!prior) await tx.insert('main-conversation-command', key, plan)
    return { status: 'prepared' as const, plan, prefix, point }
  })
  if (prepared.status !== 'prepared') return prepared
  const { plan, prefix, point } = prepared
  const { binding, createdAt, root } = plan
  const seed = forkEvents(prefix, binding, sessions)
  await sessions.createConversationFork(plan.parentSession, binding.mainSessionId, root, createdAt, seed.events)
  return commandTransaction(storage, instanceId, async tx => {
    const { prior } = await check(tx)
    if (!prior || prior.binding.mainId !== binding.mainId || prior.digest !== plan.digest) throw changed()
    if (prior.published) return receipt(tx, prior)
    const title = automaticTitle(prefix[0]!.input)
    const index: MainConversationIndex = { ...initialConversation(binding, createdAt),
      ...(title ? { title, titleSource: 'automatic' as const } : {}),
      fork: { conversationId, mainId, messageId: point.messageId, replyId: point.replyId, sequence: point.sequence } }
    const base = mainPrefix(binding.conversationId)
    await tx.insert('main-state', base + 'main', { ...binding, sequence: seed.messages.length })
    await tx.insert('main-conversation', binding.conversationId, index)
    await tx.insert('main-session-link', binding.mainSessionId, { sessionId: binding.mainSessionId,
      conversationId: binding.conversationId, mainId: binding.mainId, current: true, adopted: false, createdAt })
    for (const message of seed.messages) await tx.insert('main-message', base + messageKey(message.sequence), message)
    await tx.replace('main-conversation-command', key, { ...plan, published: true })
    return receipt(tx, plan)
  })
}
