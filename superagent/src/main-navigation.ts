import { createHash } from 'node:crypto'
import type { ClientIdentity } from './client-access.js'
import type { MainBinding } from './main-conversation.js'
import { CoreError, identifier } from './model.js'
import type { PhoneSettings } from './product-phone.js'
import type { AsyncTx } from './storage.js'

export interface MainConversationIndex {
  conversationId: string
  mainId: string
  title: string
  titleSource?: 'placeholder' | 'automatic' | 'manual'
  revision?: number
  fork?: { conversationId: string; mainId: string; messageId: string; replyId: string; sequence: number }
  createdAt: number
  updatedAt: number
  lastReplySequence?: number
  projectId?: string
}

export interface ConversationQuery { instanceId: string; after?: string; limit?: number; collection?: 'archived' | 'trash' }

export interface RenameConversation {
  instanceId: string
  conversationId: string
  mainId: string
  scope: string
  commandId: string
  expectedRevision: number
  title: string
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const placeholder = (title: string) => !title.trim() || ['Main conversation', 'New conversation'].includes(title.trim())
const digest = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

const invalidPage = () => new CoreError('INVALID_INPUT', 'Refresh the conversation list and try again.')

// A name is editable and may be shared by many conversations. Page by activity and durable identity.
export type ConversationPosition = [section: number, position: number, time: number, id: string]
export function conversationPage(items: MainConversationIndex[], scope: string, query: ConversationQuery,
  position: (item: MainConversationIndex) => ConversationPosition) {
  const { after, limit = 100 } = query
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalidPage()
  const compare = (a: ConversationPosition, b: ConversationPosition) => a[0] - b[0] || a[1] - b[1] || b[2] - a[2]
    || (a[3] === b[3] ? 0 : a[3] < b[3] ? -1 : 1)
  let cursor: ConversationPosition | undefined
  if (after !== undefined) {
    if (typeof after !== 'string' || after.length > 2048) throw invalidPage()
    let value: unknown
    try { value = JSON.parse(Buffer.from(after, 'base64url').toString('utf8')) } catch { throw invalidPage() }
    if (!Array.isArray(value) || value[0] !== scope) throw invalidPage()
    const key = value.length === 3 ? [0, 0, value[1], value[2]] : value.slice(1)
    if (key.length !== 4 || !key.slice(0, 3).every(Number.isSafeInteger) || typeof key[3] !== 'string') throw invalidPage()
    cursor = key as ConversationPosition
  }
  const sorted = items.map(item => ({ item, key: position(item) }))
    .filter(row => !cursor || compare(row.key, cursor) > 0).sort((a, b) => compare(a.key, b.key))
  const page = sorted.slice(0, limit)
  const last = page.at(-1)
  return { items: page.map(row => row.item), ...(last && limit < sorted.length ? {
    cursor: Buffer.from(JSON.stringify([scope, ...last.key])).toString('base64url'),
  } : {}) }
}

function clippedTitle(text: string) {
  let count = 0
  for (const { index } of segmenter.segment(text)) {
    if (++count > 128) return text.slice(0, index).trimEnd()
  }
  return text
}

export function automaticTitle(text: string) {
  const paragraphs = text.replace(/\r\n?/gu, '\n').split(/\n\s*\n|\u2029/gu)
  for (const paragraph of paragraphs) {
    const title = paragraph.replace(/\s+/gu, ' ').trim()
    if (/[\p{L}\p{N}\p{S}]/u.test(title)) return clippedTitle(title)
  }
  return undefined
}

export function initialConversation(binding: MainBinding, createdAt = Date.now()): MainConversationIndex {
  return { conversationId: binding.conversationId, mainId: binding.mainId, createdAt, updatedAt: createdAt,
    title: 'New conversation', titleSource: 'placeholder', revision: 0 }
}

export function needsTitleUpgrade(index: MainConversationIndex) {
  return !index.titleSource && placeholder(index.title)
}

// The shared index only contains the original name or a title derived from authorized history.
// A personal rename lives separately, so a late input or upgrade cannot overwrite it.
export async function recordMainInput(tx: AsyncTx, binding: MainBinding, text: string, updatedAt: number, projectId?: string) {
  const index = await tx.get<MainConversationIndex>('main-conversation', binding.conversationId)
  if (!index || index.mainId !== binding.mainId) return
  const title = index.titleSource === 'placeholder' ? automaticTitle(text) : undefined
  await tx.replace('main-conversation', binding.conversationId, { ...index, updatedAt, ...(projectId ? { projectId } : {}),
    ...(title ? { title, titleSource: 'automatic', revision: (index.revision ?? 0) + 1 } : {}) })
}

export async function recordMainActivity(tx: AsyncTx, binding: MainBinding, replySequence?: number) {
  const index = await tx.get<MainConversationIndex>('main-conversation', binding.conversationId)
  if (!index || index.mainId !== binding.mainId) return
  await tx.replace('main-conversation', binding.conversationId, { ...index, updatedAt: Date.now(),
    ...(replySequence === undefined ? {} : { lastReplySequence: replySequence }) })
}

// Paired phones have a dedicated Main grant, separate from client navigation credentials.
export async function phoneMainScope(tx: AsyncTx, clientId: string, write: boolean,
  expected?: { identityKey: string; pairedAt: number }) {
  const link = await tx.get<PhoneSettings>('phone-link-settings', 'link')
  const phone = link?.on && link.phones.find(device => 'phone:' + device.deviceId === clientId)
  if (!phone || write && !phone.command || expected && (phone.identityKey !== expected.identityKey || phone.pairedAt !== expected.pairedAt)) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The phone is no longer authorized for this operation.')
  }
  return digest([tx.instanceId, clientId, phone.identityKey, phone.pairedAt])
}

export async function navigationScope(tx: AsyncTx, actorId: string, clientId?: string, write = false) {
  if (clientId !== undefined) {
    const client = await tx.get<ClientIdentity>('client', clientId)
    if (!client || client.revokedAt !== undefined) throw new CoreError('CLIENT_REVOKED', 'This client credential was revoked.')
    const grant = client.grants.find(item => item.instanceId === tx.instanceId)
    if (!grant?.capabilities.includes('read') || write && !grant.capabilities.includes('command')) {
      throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'This client cannot manage these conversations.')
    }
  }
  const owner = await tx.get<MainBinding>('main-state', 'main')
  return digest([tx.instanceId, owner?.mainId, actorId, clientId])
}

interface PersonalTitle { title: string; revision: number }
export async function conversationView(tx: AsyncTx, index: MainConversationIndex, scope: string) {
  const personal = await tx.get<PersonalTitle>('main-conversation-title', digest([scope, index.mainId]))
  const titleSource = personal ? 'manual' as const : index.titleSource ?? (placeholder(index.title) ? 'placeholder' as const : 'manual' as const)
  const { projectId: _project, lastReplySequence: _sequence, ...metadata } = index
  return { ...metadata, title: personal?.title ?? index.title, titleSource, revision: personal?.revision ?? index.revision ?? 0 }
}

export async function renameConversationIn(tx: AsyncTx, request: RenameConversation, scope: string, index: MainConversationIndex) {
  identifier(request.commandId, 'commandId')
  identifier(request.mainId, 'mainId')
  if (scope !== request.scope) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The conversation belongs to a different account or Host.')
  const { conversationId, mainId, expectedRevision, title } = request
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || typeof title !== 'string' || !title.trim()
    || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(title) || clippedTitle(title) !== title) {
    throw new CoreError('INVALID_INPUT', 'Use a single line of up to 128 characters.')
  }
  if (index.mainId !== mainId) throw new CoreError('NOT_FOUND', 'The Main conversation is unavailable.')
  const current = await conversationView(tx, index, scope)
  const key = digest([scope, request.commandId])
  const fingerprint = digest([conversationId, mainId, expectedRevision, title])
  const prior = await tx.get<{ fingerprint: string; revision: number }>('main-conversation-command', key)
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This rename command was already used.')
    return { status: 'saved' as const, conversation: current, savedRevision: prior.revision }
  }
  if (current.revision !== expectedRevision) return { status: 'conflict' as const, conversation: current }
  const revision = current.revision + 1
  const id = digest([scope, mainId])
  if (!await tx.replace('main-conversation-title', id, { title, revision })) {
    await tx.insert('main-conversation-title', id, { title, revision })
  }
  await tx.insert('main-conversation-command', key, { fingerprint, revision })
  return { status: 'saved' as const, savedRevision: revision, conversation: { ...current, title, titleSource: 'manual' as const, revision } }
}
