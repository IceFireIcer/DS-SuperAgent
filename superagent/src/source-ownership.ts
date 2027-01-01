import { requiresLocalReview, type Attention, type Attentions } from './attention.js'
import { imViewChoices } from './im/view-choices.js'
import { parseImViewForm } from './im/view-form.js'
import { validateProductViewAnswer } from './product-views.js'
import type { ImAddress } from './im-accounts/types.js'
import { feishuQuestionCode } from './feishu-delivery.js'
import type { DesktopSource, IntakePolicy, Source, Work } from './model.js'
import { isCurrentSourceEvent, type SourceEvent } from './source-events.js'
import type { AsyncTx } from './storage.js'
import type { ThreadSubscription, WorkInputs } from './work-inputs.js'

export type ImSourceAuthority = (tx: AsyncTx, event: SourceEvent) => Promise<boolean>

// IM policy authorizes the receiving account. Its live pairing authorizes each chat participant.
export function requesterForPolicy(event: Pick<SourceEvent, 'source' | 'authorId'>) {
  return event.source.kind === 'im' ? event.source.actorId : event.authorId
}

export async function sameImRequester(tx: AsyncTx, event: SourceEvent, originalId: string) {
  if (event.source.kind !== 'im') return true
  const read = (id: string) => tx.get<{ threadId: string; address: ImAddress }>('im-main-address', id)
  const original = await read(originalId)
  const reply = await read(event.objectId)
  if (!original || !reply || original.threadId !== event.threadId || reply.threadId !== event.threadId) return false
  const a = original.address, b = reply.address
  return a.accountId === b.accountId && a.platform === b.platform && a.pairId === b.pairId && a.senderId === b.senderId
    && a.conversationId === b.conversationId && a.tenantKey === b.tenantKey && a.threadId === b.threadId
}

export type SourceControl = { kind: 'answer'; code: string; text: string } | { kind: 'stop'; ticketId?: string }

/** Reserve a coded reply for the question resolver even when the question has expired. */
export function sourceControl(event: SourceEvent): SourceControl | undefined {
  if (event.authorKind !== 'human' || event.type === 'deleted') return undefined
  const { kind } = event.source
  if (kind !== 'feishu' && kind !== 'im' && kind !== 'github') return undefined
  let text = event.text?.trim() ?? ''
  if (kind === 'feishu' && event.addressing === 'mention') text = text.replace(/^@_user_\d+\s+/u, '')
  if (kind !== 'github') {
    const card = kind === 'im' && /^!card[ \t]+([a-f0-9]{16})(?=\s|$)([\s\S]*)$/iu.exec(text)
    if (card) return { kind: 'answer', code: card[1]!.toLowerCase(), text: card[2]!.trimStart() || ' ' }
    const answer = /^Q-([a-f0-9]{16}):([\s\S]*)$/iu.exec(text)
    if (answer) return { kind: 'answer', code: answer[1]!.toLowerCase(), text: answer[2]!.trim() }
  }
  const stop = /^\/stop(?:[ \t]+(\S+))?$/iu.exec(text)
  if (stop && event.addressing !== 'ambient') return { kind: 'stop', ...(stop[1] ? { ticketId: stop[1] } : {}) }
  return undefined
}

export function feishuQuestionAnswer(event: SourceEvent) {
  if (event.source.kind !== 'feishu') return undefined
  const control = sourceControl(event)
  if (control?.kind === 'answer' && control.text) return { code: control.code, text: control.text }
  return undefined
}

export function ticketReceivesSource(trigger: Work['trigger'], source: Source) {
  // A Main-created Ticket executes on the desktop but subscribes as the original receiving account.
  const receiver = trigger.deliveryOrigin?.source ?? trigger.source
  return receiver.kind === source.kind && receiver.sourceInstanceId === source.sourceInstanceId && receiver.actorId === source.actorId
}

export type SourceAttentions = Pick<Attentions, 'current' | 'answer'>

/** The code identifies one current question. The original recipient and source still authorize the reply. */
export async function answerSourceQuestion(tx: AsyncTx, event: SourceEvent, answer: Extract<SourceControl, { kind: 'answer' }>,
  workers: ThreadSubscription[], attentions: SourceAttentions, inputs: Pick<WorkInputs, 'ownershipsForEventInTransaction'>) {
  if (!answer.text) return undefined
  let match: Attention | undefined
  for (const subscription of workers) {
    const question = await attentions.current(tx, subscription.ticketId)
    if (!question || question.status !== 'waiting' || requiresLocalReview(question) || question.view && event.source.kind !== 'im' || question.instanceId !== tx.instanceId
      || question.ticketId !== subscription.ticketId || question.destination.sourceInstanceId !== event.source.sourceInstanceId
      || question.destination.threadId !== event.threadId || question.destination.actorId !== event.authorId
      || question.destination.eventId === event.objectId || feishuQuestionCode(question.id) !== answer.code) continue
    if (match) return undefined
    match = question
  }
  if (!match || !await sameImRequester(tx, event, match.destination.eventId)) return undefined
  const ticket = await tx.get<Work['ticket']>('ticket', match.ticketId)
  if (ticket?.constraint?.kind !== 'waiting-human' || ticket.constraint.attentionId !== match.id) return undefined
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!trigger || !ticketReceivesSource(trigger, event.source)) return undefined
  if (match.questionSourceEventId) {
    const question = await tx.get<SourceEvent>('source-event', match.questionSourceEventId)
    if (!question || !await isCurrentSourceEvent(tx, question) || !ticketReceivesSource(trigger, question.source)
      || question.threadId !== event.threadId || question.objectId !== match.destination.eventId
      || question.authorId !== event.authorId) return undefined
    if (trigger.deliveryOrigin ? question.id !== trigger.deliveryOrigin.sourceEventId
      : question.objectId !== trigger.eventId || question.threadId !== trigger.threadId) {
      const ownerships = await inputs.ownershipsForEventInTransaction(tx, question.id)
      if (!ownerships.some(owner => owner.ticketId === ticket.id && owner.state === 'owned')) return undefined
    }
  }
  const assignment = await tx.get<{ id: string; generation: string; sessionId: string }>('assignment', ticket.id)
  if (assignment && (assignment.id !== match.assignmentId || assignment.sessionId !== match.sessionId)) return undefined
  let text = answer.text
  let submitted: ReturnType<typeof validateProductViewAnswer> | undefined
  if (event.source.kind === 'im') {
    const index = /^[1-9]\d*$/u.test(text) ? Number(text) - 1 : undefined
    if (match.view) {
      const choices = imViewChoices(match.view.view)
      const choice = choices.length ? choices[index ?? -1] : parseImViewForm(match.view.view, text)
      if (!choice || 'error' in choice) return undefined
      submitted = validateProductViewAnswer(match.view, choice.action, choice.values)
      text = submitted.text
    } else if (index !== undefined && match.options.length) {
      text = match.options[index] ?? (match.freeText !== false ? text : '')
    }
    if (!text.trim() || match.freeText === false && !match.options.includes(text)) return undefined
  }
  const { input } = await attentions.answer(tx, { ticketId: ticket.id, attentionId: match.id, text,
    ...(submitted && { viewAnswer: submitted.answer }), ...(assignment && { expectedGeneration: assignment.generation }),
    commandId: `source-answer:${event.id}`, actorId: event.authorId, sourceEventId: event.id, expectedVersion: match.sequence })
  return input.ticketId
}

export type HumanGrant = Pick<IntakePolicy, 'allowedRequesterIds' | 'selfActorIds'>

/** Read the policy in the same transaction as the input. Another Engine can have updated it. */
export async function sourceHumanGrant(tx: AsyncTx, source: DesktopSource, sourceInstanceId: string): Promise<HumanGrant> {
  const stored = await tx.get<{ configuration: HumanGrant }>('policy-state', JSON.stringify(['policy-state', sourceInstanceId]))
  if (stored) return stored.configuration
  if (sourceInstanceId !== source.sourceInstanceId) return { allowedRequesterIds: [] }
  return source.intake ?? { allowedRequesterIds: source.allowedActorIds }
}

export async function humanInputDenial(tx: AsyncTx, event: SourceEvent, grant: HumanGrant, authorizeIm?: ImSourceAuthority) {
  if (grant.selfActorIds?.includes(event.authorId)) return 'SOURCE_SELF_MESSAGE'
  if (event.authorKind !== 'human' || !grant.allowedRequesterIds.includes(requesterForPolicy(event))) {
    return 'ACTOR_NOT_ALLOWED'
  }
  if (event.source.kind === 'im' && (event.addressing !== 'direct'
    || !await authorizeIm?.(tx, event))) return 'IM_AUDIENCE_CHANGED'
  return undefined
}
