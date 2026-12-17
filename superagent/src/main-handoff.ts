import type { Attention } from './attention.js'
import type { MainBinding, MainSessionRollover } from './main-conversation.js'
import type { Work } from './model.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkHandoff } from './work-delegation.js'
import type { WorkInput } from './work-inputs.js'

export interface PreparedMainFork {
  run: MainBinding
  key: string
  sessionId: string
  throughSeq?: number
  preparedAt?: number
  checkpointAt?: number
  successorAt?: number
}

export interface HandoffCheckpoint {
  reason: 'context' | 'update' | 'adoption' | 'upgrade' | 'source'
  throughSeq?: number
  throughMessage: number
  preparedAt?: number
  checkpointAt?: number
  successorAt?: number
  firstReply?: { sequence: number; createdAt: number }
  failure?: { code: string; createdAt: number }
  references: HandoffReference[]
}

interface HandoffReference {
  workItemId: string
  ticketId: string
  direction: number
  requirementId?: string
  mandateId?: string
  questionId?: string
  answerId?: string
}

async function latestRequirement(tx: AsyncTx, ticket: Work['ticket']) {
  if ((ticket.directionVersion ?? 1) <= 1) return
  const prefix = JSON.stringify(['work-input', ticket.id]) + ':'
  let after = prefix
  for (let page = 0; page < 10; page++) {
    const rows = await tx.scan<WorkInput>('work-input', { after, limit: 100 })
    for (const { id, value } of rows.items) {
      if (!id.startsWith(prefix)) return
      if (value.id === id && value.ticketId === ticket.id && value.instanceId === tx.instanceId
        && value.directionVersion === ticket.directionVersion && value.text) return id
    }
    if (!rows.cursor?.startsWith(prefix)) return
    after = rows.cursor
  }
}

export async function handoffReferences(tx: AsyncTx, handoff: MainWorkHandoff) {
  const references: HandoffReference[] = []
  for (const item of handoff.workIndex) {
    const { ticketId, workItemId } = item
    if (!ticketId) continue
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    if (ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId) continue
    const requirementId = await latestRequirement(tx, ticket)
    const mandate = await tx.get<Work['mandate']>('mandate', ticket.mandateId)
    const head = await tx.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticketId]))
    const attention = head && await tx.get<Attention>('attention', head.attentionId)
    const valid = attention?.ticketId === ticketId && attention.instanceId === tx.instanceId && attention.id === head?.attentionId
    references.push({ ticketId, workItemId, direction: ticket.directionVersion ?? 1,
      ...(requirementId ? { requirementId } : {}),
      ...(mandate?.id === ticket.mandateId && mandate.instanceId === tx.instanceId ? { mandateId: mandate.id } : {}),
      ...(valid && attention.status === 'waiting' && ticket.constraint?.attentionId === attention.id ? { questionId: attention.id } : {}),
      ...(valid && attention.status === 'answered' ? { answerId: attention.id } : {}) })
  }
  return references
}

export type HandoffRecord = Omit<MainSessionRollover, 'unreadInputs'> & {
  checkpoint?: HandoffCheckpoint
  unreadInputs: { id: string; sequence: number; text?: string }[]
}

export async function recordMainProgress(tx: AsyncTx, binding: MainBinding, outcome: { sequence: number } | { code: string }) {
  if (!binding.generation) return
  const id = 'main-session-rollover:' + binding.mainSessionId
  const record = await tx.get<HandoffRecord>('main-session-rollover', id)
  if (!record?.checkpoint || record.checkpoint.firstReply || record.generation !== binding.generation
    || record.mainId !== binding.mainId || record.sessionId !== binding.mainSessionId) return
  const progress = { ...outcome, createdAt: Date.now() }
  const checkpoint = { ...record.checkpoint, ...('code' in progress ? { failure: progress } : { firstReply: progress }) }
  await tx.replace('main-session-rollover', id, { ...record, checkpoint })
}

export async function mainHandoffView(tx: AsyncTx, binding: MainBinding, id: string, offset: number) {
  const record = await tx.get<HandoffRecord>('main-session-rollover', id)
  if (!record || record.id !== id || id !== 'main-session-rollover:' + record.sessionId || record.mainId !== binding.mainId
    || record.generation > binding.generation || record.previousSessionId === record.sessionId) return
  const { checkpoint, workIndex = [], evidenceRefs = [] } = record
  const previous = await tx.get<{ mainId: string; readableThroughSeq?: number }>('main-session-link', record.previousSessionId)
  const throughSeq = checkpoint?.throughSeq ?? (previous?.mainId === binding.mainId ? previous.readableThroughSeq : undefined)
  const checks = []
  for (const reference of checkpoint?.references ?? []) {
    const ticket = await tx.get<Work['ticket']>('ticket', reference.ticketId)
    const valid = ticket?.id === reference.ticketId && ticket.instanceId === tx.instanceId
    const requirement = reference.requirementId && await tx.get<WorkInput>('work-input', reference.requirementId)
    const mandate = reference.mandateId && await tx.get<Work['mandate']>('mandate', reference.mandateId)
    const attentionId = reference.questionId ?? reference.answerId
    const attention = attentionId && await tx.get<Attention>('attention', attentionId)
    const current = attention && attention.id === attentionId && attention.ticketId === reference.ticketId && attention.instanceId === tx.instanceId
    checks.push({ workItemId: reference.workItemId, direction: reference.direction,
      directionCurrent: valid && (ticket.directionVersion ?? 1) === reference.direction,
      ...(reference.requirementId ? { requirementCurrent: Boolean(valid && ticket.directionVersion === reference.direction
        && requirement && requirement.id === reference.requirementId && requirement.instanceId === tx.instanceId
        && requirement.ticketId === reference.ticketId && requirement.directionVersion === reference.direction) } : {}),
      ...(reference.mandateId ? { mandateCurrent: Boolean(valid && ticket.mandateId === reference.mandateId
        && mandate && mandate.id === ticket.mandateId && mandate.instanceId === tx.instanceId && ticket.state === 'open'
        && ticket.constraint?.kind !== 'stopped') } : {}),
      ...(reference.questionId ? { questionCurrent: Boolean(current && valid && ticket.constraint?.attentionId === attention.id && attention.status === 'waiting') } : {}),
      ...(reference.answerId ? { answerCurrent: Boolean(current && attention.status === 'answered') } : {}) })
  }
  const updated = new Set(checks.filter(check => check.direction > 1).map(check => check.workItemId))
  // Only conversation message numbers include the adopted prefix. Native event sequences stay session-relative.
  const reply = checkpoint?.firstReply
  return { generation: record.generation, switchedAt: record.createdAt, reason: checkpoint?.reason,
    throughSeq, throughMessage: checkpoint?.throughMessage === undefined ? undefined : checkpoint.throughMessage + offset, preparedAt: checkpoint?.preparedAt,
    checkpointAt: checkpoint?.checkpointAt, successorAt: checkpoint?.successorAt,
    firstReply: reply && { ...reply, sequence: reply.sequence + offset },
    failure: checkpoint?.failure, queue: record.unreadInputCount,
    queuedSequences: record.unreadInputs?.map(input => input.sequence + offset) ?? [],
    workCount: workIndex.length, goals: workIndex.filter(item => item.goal).length,
    requirements: workIndex.filter(item => !updated.has(item.workItemId) && (item.constraints || item.acceptanceCriteria)).length,
    evidenceCount: evidenceRefs.length, checks }
}
