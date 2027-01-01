import { createHash } from 'node:crypto'
import { localReviewNotice, requiresLocalReview, type Attention } from './attention.js'
import type { ClientCapability, ClientIdentity } from './client-access.js'
import { mainPrefix, type MainAddress, type MainBinding } from './main-conversation.js'
import { CoreError, identifier } from './model.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief, MainWorkControl, MainWorkItem, MainWorkReceipt } from './work-delegation.js'

export interface MainQuestionTarget extends MainAddress {
  workItemId: string
  ticketId: string
  attentionId: string
  attentionVersion: number
}

export interface MainAnswerTarget extends MainQuestionTarget {
  commandId: string
  expectedGeneration: string
  expectedDirectionVersion?: number
}

type QuestionControl = { attention?: MainWorkControl['attention']; permissions: { canAnswer: boolean } }

export function restrictLocalQuestions(controls: (QuestionControl | undefined)[]) {
  for (const control of controls) {
    const attention = control?.attention
    if (!control || !attention?.localOnly) continue
    control.permissions.canAnswer = false
    if (attention.status === 'waiting') attention.unavailable = 'permission'
    attention.question = localReviewNotice
    attention.options = []
    delete attention.connectorRequest
    delete attention.profileReview
    delete attention.reason
    delete attention.impact
    delete attention.evidence
    delete attention.answerText
  }
}

// Recheck the enrolled principal inside the transaction, including receipt replays.
async function questionAccess(tx: AsyncTx, client: ClientIdentity | undefined, capability: ClientCapability) {
  if (!client) return true
  const enrolled = await tx.get<ClientIdentity>('client', client.id)
  if (!enrolled || enrolled.revokedAt !== undefined || client.revokedAt !== undefined) {
    throw new CoreError('CLIENT_REVOKED', 'This client no longer has access.')
  }
  const allows = (permission: ClientCapability) => [client, enrolled].every(identity => identity.grants.some(grant =>
    grant.instanceId === tx.instanceId && grant.capabilities.includes(permission)))
  if (!allows(capability)) throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'This client cannot access this question.')
  return allows('command')
}

function readKey(actorId: string, client: ClientIdentity | undefined, id: string, version: number) {
  return createHash('sha256').update(JSON.stringify(['question-read', actorId, client?.id, id, version])).digest('hex')
}

export async function projectQuestionAccess(tx: AsyncTx, controls: (QuestionControl | undefined)[], actorId: string, client?: ClientIdentity) {
  const canWrite = await questionAccess(tx, client, 'read')
  if (client) restrictLocalQuestions(controls)
  for (const control of controls) {
    const attention = control?.attention
    if (!control || !attention) continue
    attention.read = await tx.get('attention-meta', readKey(actorId, client, attention.id, attention.version)) !== undefined
    if (!canWrite) {
      control.permissions.canAnswer = false
      if (attention.status === 'waiting') attention.unavailable ??= 'permission'
    }
  }
}

export async function checkQuestionIn(tx: AsyncTx, target: MainQuestionTarget, client: ClientIdentity | undefined, capability: ClientCapability) {
  await questionAccess(tx, client, capability)
  const conversationId = target.conversationId ?? 'main'
  identifier(conversationId, 'conversationId')
  identifier(target.workItemId, 'workItemId')
  identifier(target.ticketId, 'ticketId')
  identifier(target.attentionId, 'attentionId')
  if (!Number.isSafeInteger(target.attentionVersion) || target.attentionVersion < 1) {
    throw new CoreError('INVALID_INPUT', 'A work answer requires a positive question version.')
  }
  const binding = await tx.get<MainBinding>('main-state', `${mainPrefix(conversationId)}main`)
  const item = await tx.get<MainWorkItem>('work-item', target.workItemId)
  const brief = item && await tx.get<MainWorkBrief>('work-brief', item.workBriefId)
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', target.workItemId)
  const ticketId = receipt?.ticketId ?? (await tx.get<{ ticketId: string }>('work-item-ticket', target.workItemId))?.ticketId
  if (!binding || binding.instanceId !== tx.instanceId || (binding.conversationId ?? 'main') !== conversationId
    || !brief || brief.mainId !== binding.mainId || brief.instanceId !== tx.instanceId || receipt?.status !== 'accepted'
    || receipt.workBriefId !== brief.id || ticketId !== target.ticketId) {
    throw new CoreError('NOT_FOUND', 'The named work card does not match this Main conversation.')
  }
  const attention = await tx.get<Attention>('attention', target.attentionId)
  if (!attention || attention.instanceId !== tx.instanceId || attention.ticketId !== target.ticketId || attention.sequence !== target.attentionVersion) {
    throw new CoreError('ATTENTION_STALE', 'This question version no longer matches the work card.')
  }
  if (client && capability === 'command' && requiresLocalReview(attention)) throw new CoreError('SOURCE_NOT_AUTHORIZED', localReviewNotice)
  return attention
}

export async function markQuestionReadIn(tx: AsyncTx, target: MainQuestionTarget, actorId: string, client?: ClientIdentity) {
  await checkQuestionIn(tx, target, client, 'read')
  const key = readKey(actorId, client, target.attentionId, target.attentionVersion)
  if (!await tx.get('attention-meta', key)) await tx.insert('attention-meta', key, { readAt: Date.now() })
  return { read: true }
}
