import { createHash } from 'node:crypto'
import { canonicalJson } from './commands.js'
import type { Assignment, ReadyReport } from './execution.js'
import { CoreError, identifier, type Work } from './model.js'
import { referenceFor } from './result-preview.js'
import { readResultReview, type ConfirmResultRequest, type ResultReviewAccess, type ResultReviewAddress } from './result-review.js'
import type { AsyncTx } from './storage.js'
import { boardTicket } from './work-board-facts.js'
import type { MainWorkBrief } from './work-delegation.js'

export type AdjustmentLookup = Omit<ConfirmResultRequest, 'reportId' | 'directionVersion' | 'resultVersion'>
export interface AdjustmentRequest extends ConfirmResultRequest {
  route: 'main' | 'direction' | 'question'
  request: string
  referenceIds: string[]
}

export interface AdjustmentReference { id: string; kind: 'criterion' | 'file' | 'evidence'; label: string }
export interface AdjustmentReceipt extends Omit<AdjustmentRequest, 'referenceIds' | 'workBriefId' | 'workItemId' | 'ticketId'> {
  references: AdjustmentReference[]
  messageId: string
  messageSequence: number
  at: number
  workBriefId?: string
}
interface AdjustmentRecord {
  userId: string
  source: AdjustmentLookup
  fingerprint: string
  receipt: AdjustmentReceipt
}
type Review = NonNullable<Awaited<ReturnType<typeof readResultReview>>>
type Access = ResultReviewAccess & { personal: NonNullable<ResultReviewAccess['personal']> }
const digest = (data: unknown) => createHash('sha256').update(canonicalJson(data)).digest('hex')
const changed = () => new CoreError('WORK_VERSION_CHANGED', 'The result or selected references changed. Review them again.')
const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'Open this result in its authorized Main conversation on the Host.')
const fields = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId'] as const

function prefix(userId: string, target: ResultReviewAddress) {
  return digest([userId, ...fields.map(field => target[field])]) + ':'
}

function keyOf(userId: string, target: AdjustmentLookup) {
  return prefix(userId, target) + digest(target.commandId)
}

async function choices(tx: AsyncTx, review: Review) {
  if (!('version' in review) || !review.version || !review.report || review.summary.restricted) return
  const { report, version, ticketId } = review
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (!ticket || !['open', 'ended'].includes(ticket.state)) return
  const references: AdjustmentReference[] = []
  const add = (kind: AdjustmentReference['kind'], label: string, identity: unknown) => {
    if (label) references.push({ kind, label, id: digest([version, kind, identity, label]) })
  }
  for (const criterion of review.criteria) add('criterion', criterion.text, criterion.id)
  if (report.artifacts.length) {
    const stored = await tx.get<ReadyReport>('report', ticketId)
    const run = await tx.get<Assignment>('assignment', ticketId)
    for (const [index, file] of report.artifacts.entries()) {
      const original = stored?.artifacts?.[index]
      if (!original || !run || !referenceFor(original, run)) continue
      add('file', file.path, [index, file.bytes, file.sha256, original.reference?.environmentFingerprint])
    }
  }
  add('evidence', report.evidence, report.reportId)
  return { route: ticket.state === 'ended' ? 'main' as const : 'direction' as const, references }
}

async function visibleReceipt(tx: AsyncTx, record: AdjustmentRecord, access: Access): Promise<AdjustmentReceipt> {
  const { workBriefId, ...receipt } = record.receipt
  if (!workBriefId) return receipt
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (brief?.id !== workBriefId || brief.instanceId !== tx.instanceId || brief.mainId !== record.source.mainId
    || brief.mainMessageId !== receipt.messageId || record.userId !== access.personal.userId) return receipt
  const split = await tx.get<{ itemIds: string[] }>('work-split', workBriefId)
  for (const id of split?.itemIds ?? [workBriefId]) {
    if (await boardTicket(tx, workBriefId, id, access.canReadTicket)) return record.receipt
  }
  return receipt
}

export async function reviewWithAdjustments(tx: AsyncTx, address: ResultReviewAddress, access: Access) {
  const review = await readResultReview(tx, address, access)
  if (!review || access.remote || review.summary.restricted) return review
  const { userId } = access.personal
  const start = prefix(userId, review)
  const history: AdjustmentReceipt[] = []
  let after = start
  for (;;) {
    const page = await tx.scan<AdjustmentRecord>('work-adjustment', { after, limit: 50 })
    for (const { id, value } of page.items) {
      if (id.startsWith(start) && value.userId === userId && keyOf(userId, value.source) === id) {
        history.push(await visibleReceipt(tx, value, access))
      }
    }
    if (!page.cursor?.startsWith(start) || page.cursor <= after) break
    after = page.cursor
  }
  history.sort((a, b) => b.messageSequence - a.messageSequence)
  return { ...review, adjustment: { ...await choices(tx, review), history } }
}

export async function adjustmentReceipt(tx: AsyncTx, lookup: AdjustmentLookup, access: Access) {
  if (access.remote) throw denied()
  for (const key of [...fields, 'commandId'] as const) identifier(lookup[key], key)
  const { userId } = access.personal
  const record = await tx.get<AdjustmentRecord>('work-adjustment', keyOf(userId, lookup))
  const source = await boardTicket(tx, lookup.workBriefId, lookup.workItemId, access.canReadTicket)
  const brief = await tx.get<MainWorkBrief>('work-brief', lookup.workBriefId)
  if (lookup.instanceId !== tx.instanceId || brief?.mainId !== lookup.mainId || brief.instanceId !== tx.instanceId
    || brief.id !== lookup.workBriefId || source?.ticket?.id !== lookup.ticketId || source.receipt?.status !== 'accepted') throw denied()
  if (!record) return { status: 'missing' as const }
  if (record.userId !== userId || record.source.commandId !== lookup.commandId
    || fields.some(key => lookup[key] !== record.source[key])) throw denied()
  if ('route' in lookup && record.fingerprint !== digest(lookup)) {
    throw new CoreError('IDENTITY_CONFLICT', 'This adjustment identity was already used for a different request.')
  }
  return { status: 'accepted' as const, receipt: await visibleReceipt(tx, record, access) }
}

export async function prepareAdjustment(tx: AsyncTx, request: AdjustmentRequest, access: Access) {
  if (access.remote) throw denied()
  const { referenceIds, route, commandId, request: note, conversationId, mainId, instanceId, workBriefId, workItemId, ticketId } = request
  if (typeof note !== 'string' || !note.trim() || !Array.isArray(referenceIds) || !referenceIds.length
    || new Set(referenceIds).size !== referenceIds.length || !Number.isSafeInteger(request.directionVersion)
    || !request.reportId || !request.resultVersion) throw changed()
  const review = await readResultReview(tx, request, access)
  if (!review || !('version' in review) || !review.version || !review.generation) throw changed()
  const selection = await choices(tx, review)
  if (!selection || route !== 'question' && route !== selection.route) throw changed()
  const references = selection.references.filter(row => referenceIds.includes(row.id))
  if (references.length !== referenceIds.length) throw changed()
  const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (!brief || brief.mainId !== mainId || brief.instanceId !== tx.instanceId) throw denied()
  const { directionVersion, resultVersion, reportId } = review.version
  const source = { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId, commandId }
  const userId = access.personal.userId
  const id = keyOf(userId, source)
  const purpose = route === 'question' ? 'Answer this question about the result without starting work.'
    : route === 'main' ? 'Start linked work to adjust the completed result.' : 'Adjust this work item.'
  const text = [purpose, note.trim(), `Work ${workItemId} · Ticket ${ticketId} · Direction v${directionVersion}`,
    `Report ${reportId} · Result ${resultVersion}`, ...references.map(row => `[${row.kind}] ${row.label}`)].join('\n')
  if (Buffer.byteLength(text) > 32768) throw new CoreError('INVALID_INPUT', 'Shorten the request or choose fewer references.')
  const message = { instanceId, conversationId, commandId: 'result-adjustment:' + digest(id), text }
  const target = brief.workspace?.target ?? brief.target
  const environmentId = brief.workspace?.environmentId ?? brief.environmentId
  const expectedPairedAt = brief.workspace?.pairedAt ?? brief.expectedPairedAt
  const input = { ...message, ...(target && { target }), ...(environmentId && { environmentId }),
    ...(brief.workspace && { workspaceId: brief.workspace.workspaceId, projectId: brief.workspace.projectId }),
    ...(expectedPairedAt !== undefined && { expectedPairedAt }) }
  const direction = { ...message, ticketId, workItemId, expectedTicketVersion: directionVersion, expectedGeneration: review.generation }
  const receipt = { instanceId, conversationId, mainId, route, commandId, request: note.trim(), references,
    directionVersion, reportId, resultVersion }
  return { id, input, direction, source, userId, receipt, fingerprint: digest(request) }
}

export async function recordAdjustment(tx: AsyncTx, prepared: Awaited<ReturnType<typeof prepareAdjustment>>,
  request: AdjustmentRequest, access: Access, messageId: string, messageSequence: number) {
  const current = await prepareAdjustment(tx, request, access)
  if (digest(prepared) !== digest(current)) throw changed()
  const { id, userId, source, fingerprint, receipt } = current
  await tx.insert<AdjustmentRecord>('work-adjustment', id, { userId, source, fingerprint,
    receipt: { ...receipt, messageId, messageSequence, at: Date.now() } })
  await tx.insert('work-adjustment-message', messageId, { id })
}

// A queued request is only a Main input until Main actually creates a WorkBrief.
export async function linkAdjustment(tx: AsyncTx, brief: MainWorkBrief) {
  const index = await tx.get<{ id: string }>('work-adjustment-message', brief.mainMessageId)
  if (!index) return
  const row = await tx.get<AdjustmentRecord>('work-adjustment', index.id)
  if (!row || row.source.mainId !== brief.mainId || row.source.instanceId !== brief.instanceId
    || row.receipt.messageId !== brief.mainMessageId || row.receipt.route !== 'main') throw denied()
  if (row.receipt.workBriefId && row.receipt.workBriefId !== brief.id) throw changed()
  await tx.replace('work-adjustment', index.id, { ...row, receipt: { ...row.receipt, workBriefId: brief.id } })
}

export async function adjustmentOrigin(tx: AsyncTx, detail: ResultReviewAddress & { messageId?: string }, access: Access) {
  if (access.remote || !detail.messageId) return
  const index = await tx.get<{ id: string }>('work-adjustment-message', detail.messageId)
  if (!index) return
  const row = await tx.get<AdjustmentRecord>('work-adjustment', index.id)
  if (!row || row.userId !== access.personal.userId || row.receipt.workBriefId !== detail.workBriefId
    || row.source.conversationId !== detail.conversationId || row.source.mainId !== detail.mainId
    || row.receipt.messageId !== detail.messageId || row.receipt.route !== 'main') return
  const { workBriefId, workItemId, ticketId } = row.source
  const original = await boardTicket(tx, workBriefId, workItemId, access.canReadTicket)
  const sourceBrief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
  if (original?.ticket?.id !== ticketId || sourceBrief?.mainId !== detail.mainId || sourceBrief.instanceId !== tx.instanceId) return
  const { directionVersion, resultVersion, reportId } = row.receipt
  return { workBriefId, workItemId, ticketId, conversationId: detail.conversationId, directionVersion, resultVersion, reportId }
}
