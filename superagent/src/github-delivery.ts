import type { OperationAuthorization, OperationPolicy, OperationRequest } from './operation-policy.js'
import { claimOperationIn, observeOperationIn, prepareOperationIn, readOperationIn, restoreDispatchIn, type OperationReceipt } from './operation-receipts.js'
import { digest, operationFingerprint } from './operation-approval.js'
import type { MainWorkBrief } from './work-delegation.js'
import { createHash } from 'node:crypto'
import { commandTransaction } from './commands.js'
import { CoreError, identifier, type Work } from './model.js'
import type { Delivery, DeliveryChannel, DeliveryContext, DeliveryResult, DeliveryView } from './deliveries.js'
import type { AsyncTx, Storage } from './storage.js'

export interface GitHubReplySource { sourceInstanceId: string; host: string; owner: string; repo: string; actorId: string }
export interface GitHubComment { id: string; url: string; body: string; authorId: string }
export interface GitHubReplyRequest { host: string; owner: string; repo: string; signal: AbortSignal }
export interface GitHubReplyTransport {
  getActor(request: GitHubReplyRequest): Promise<string>
  getTarget(request: GitHubReplyRequest & { objectId: string }): Promise<{ number: number; url: string }>
  listComments(request: GitHubReplyRequest & { number: number; page: number }): Promise<{ items: GitHubComment[]; hasMore: boolean }>
  createComment(request: GitHubReplyRequest & { number: number; body: string }): Promise<GitHubComment>
}
export interface GitHubPlatformReceipt {
  messageId: string
  url: string
  sourceInstanceId: string
  threadId: string
  marker: string
  recordedAt: number
}
export interface GitHubDeliveryChannelOptions { storage: Storage; instanceId: string; sources: GitHubReplySource[]; operations?: () => OperationPolicy }
interface Dispatch { fingerprint: string; state: 'posting' | 'sent'; receipt?: GitHubPlatformReceipt }

export function isGitHubDeliveryComment(body: string | undefined) {
  return typeof body === 'string' && /\n\n<!-- ds-superagent:[a-f0-9]{64} -->$/u.test(body)
}

const receiptKey = (idempotencyKey: string) => `github-outbound:${createHash('sha256').update(idempotencyKey).digest('hex')}`

function outboundMarker(instanceId: string, idempotencyKey: string) {
  return `<!-- ds-superagent:${digest([instanceId, idempotencyKey])} -->`
}

function outboundFingerprint(delivery: Delivery, body: string) {
  return digest([delivery.id, delivery.purpose, delivery.destination, body])
}

export async function readGitHubDeliveryReceipt(tx: AsyncTx, idempotencyKey: string, delivery?: Delivery) {
  const dispatch = await tx.get<Dispatch>('work-command', receiptKey(idempotencyKey))
  if (dispatch?.state !== 'sent' || !dispatch.receipt) return
  const marker = outboundMarker(tx.instanceId, idempotencyKey)
  if (dispatch.receipt.marker !== marker) return
  if (delivery && (delivery.instanceId !== tx.instanceId || dispatch.fingerprint !== outboundFingerprint(delivery, `${delivery.text}\n\n${marker}`))) return
  return dispatch.receipt
}

async function operationScopeIn(tx: AsyncTx, ticketId: string) {
  const link = await tx.get<{ workBriefId: string; workItemId?: string }>('work-ticket', ticketId)
  const brief = link ? await tx.get<MainWorkBrief>('work-brief', link.workBriefId) : undefined
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  const workspace = brief?.workspace ?? trigger?.workspace
  return { ...(link?.workItemId ? { workItemId: link.workItemId } : {}),
    ...(workspace ? { workspaceId: workspace.workspaceId, projectId: workspace.projectId } : {}) }
}

function matchesComment(source: GitHubReplySource, number: number, id: string, url: string) {
  const base = `https://${source.host}/${source.owner}/${source.repo}`
  return /^[1-9]\d*$/u.test(id) && ['issues', 'pull'].some(path => url === `${base}/${path}/${number}#issuecomment-${id}`)
}

/** GitHub has no POST idempotency key. Persist the intent first and only reconcile uncertain sends; never blindly repost. */
export class GitHubDeliveryChannel implements DeliveryChannel {
  private readonly sources: GitHubReplySource[]
  constructor(private readonly transport: GitHubReplyTransport | (() => GitHubReplyTransport), private readonly options: GitHubDeliveryChannelOptions) {
    identifier(options.instanceId, 'instanceId')
    this.sources = structuredClone(options.sources)
    if (!this.sources.length || new Set(this.sources.map(source => source.sourceInstanceId)).size !== this.sources.length) {
      throw new CoreError('INVALID_CONFIG', 'Configure unique, explicitly permitted GitHub reply sources.')
    }
    for (const source of this.sources) {
      identifier(source.sourceInstanceId, 'sourceInstanceId'); identifier(source.actorId, 'GitHub posting actor')
      if (!/^[a-zA-Z0-9.-]+$/u.test(source.host) || !/^[a-zA-Z0-9_-]+$/u.test(source.owner) || !/^[a-zA-Z0-9_.-]+$/u.test(source.repo)) {
        throw new CoreError('INVALID_CONFIG', 'GitHub reply sources need an explicit host, owner and repository.')
      }
    }
  }

  deliver(delivery: DeliveryView, context: DeliveryContext): Promise<DeliveryResult> { return this.send(delivery, context, context.inspectOnly === true) }
  reconcile(delivery: DeliveryView, context: DeliveryContext): Promise<DeliveryResult> { return this.send(delivery, context, true) }

  async getReceipt(idempotencyKey: string): Promise<GitHubPlatformReceipt | undefined> {
    identifier(idempotencyKey, 'idempotencyKey')
    return this.options.storage.transaction(this.options.instanceId, tx => readGitHubDeliveryReceipt(tx, idempotencyKey))
  }

  private async send(delivery: DeliveryView, context: DeliveryContext, reconcile: boolean): Promise<DeliveryResult> {
    const source = this.sources.find(candidate => candidate.sourceInstanceId === delivery.destination.sourceInstanceId)
    if (!source || delivery.instanceId !== this.options.instanceId) return { type: 'permanent', reason: 'DESTINATION_DENIED: no grant for this Instance and GitHub source.' }
    const native = /^(?:pr|issue):([1-9]\d*)(?::(?:comment|review):[1-9]\d*)?$/u.exec(delivery.destination.eventId)
    const number = Number(native?.[1])
    if (!native || !Number.isSafeInteger(number) || delivery.destination.threadId !== `${source.sourceInstanceId}#${number}`) {
      return { type: 'permanent', reason: 'DESTINATION_MISMATCH: the native object and Thread must identify the same permitted discussion.' }
    }
    const marker = outboundMarker(this.options.instanceId, context.idempotencyKey)
    const body = `${delivery.text}\n\n${marker}`
    if (Buffer.byteLength(body) > 60000) return { type: 'permanent', reason: 'MESSAGE_TOO_LARGE: the full GitHub reply exceeds the declared 60000-byte budget.' }
    const fingerprint = outboundFingerprint(delivery, body)
    const key = receiptKey(context.idempotencyKey)
    const { storage, instanceId } = this.options
    const operations = this.options.operations?.()
    const prepared = await commandTransaction(storage, instanceId, async tx => {
      const previous = await tx.get<Dispatch>('work-command', key)
      if (previous && previous.fingerprint !== fingerprint) return
      // A later report reuses its Ticket's result slot. Keep the original policy ID for the first generation.
      const first = await readOperationIn(tx, delivery.id)
      const successor = first?.source === 'github' && first.ticketId === delivery.ticketId && first.generation !== delivery.effectGeneration
      const operationId = successor ? `github:${digest([delivery.id, delivery.effectId, delivery.effectGeneration])}` : delivery.id
      const existing = successor ? await readOperationIn(tx, operationId) : first
      if (context.inspectOnly && !previous && !existing) return { untracked: true }
      const scope = await operationScopeIn(tx, delivery.ticketId)
      const input: OperationRequest = { operationId, capability: 'github', action: 'comment',
        resource: `${source.owner}/${source.repo}`, params: { destination: delivery.destination, body, actorId: source.actorId, host: source.host },
        ticketId: delivery.ticketId, generation: delivery.effectGeneration, ...scope }
      const inspecting = reconcile || !!previous || !!existing && existing.state !== 'not-applied'
      const auth = inspecting ? await operations?.authorizeIn(tx, input) : await operations?.requestIn(tx, input)
      let operation = await prepareOperationIn(tx, input, { source: 'github', actorId: source.actorId,
        targetId: delivery.destination.threadId!, deliveryId: delivery.id, effectId: delivery.effectId }, auth)
      if (previous && !existing) operation = await restoreDispatchIn(tx, operation)
      const receipt = previous?.receipt
      if (receipt && previous?.state === 'sent' && receipt.marker === marker && receipt.sourceInstanceId === source.sourceInstanceId
        && receipt.threadId === delivery.destination.threadId && matchesComment(source, number, receipt.messageId, receipt.url)) {
        operation = await observeOperationIn(tx, operation, { state: 'applied', externalReceipt: { kind: 'github', messageId: receipt.messageId } })
        return { operation, input, scope, confirmed: true as const }
      }
      if (operation.state === 'not-applied' && (previous || reconcile && !existing
        || operation.attempts > 0 && operation.lastVerifiedAttempt !== operation.attempts)) {
        // An absent legacy marker alone cannot disprove a send.
        operation = await observeOperationIn(tx, operation, { state: 'unknown' })
      }
      const mayHavePosted = !!previous || operation.state !== 'not-applied'
      const canInspect = operations && auth ? await operations.canInspectIn(tx, operation, auth) : !operation.policyRevision
      const decision = auth?.configured ? auth.decision : operation.policyRevision ? 'deny' : 'allow'
      return { operation, input, scope, confirmed: false as const, mayHavePosted, canInspect, decision }
    }).catch(error => {
      if (error instanceof CoreError && error.code === 'IDENTITY_CONFLICT') return undefined
      throw error
    })
    if (!prepared) return { type: 'permanent', reason: 'IDENTITY_CONFLICT: this outbound identity was used for different content or destination.' }
    if ('untracked' in prepared) return { type: 'unknown', reason: 'GITHUB_RECEIPT_UNAVAILABLE' }
    if (prepared.confirmed) return { type: 'success' }
    const { input, mayHavePosted } = prepared
    let { operation } = prepared
    if (operation.decision === 'hold' || operation.decision === 'stop') return { type: 'defer', reason: 'OPERATION_BLOCKED' }
    if (!mayHavePosted) {
      // This exact generation has a journal and no dispatch intent, or a verified refusal removed it atomically.
      if (reconcile) return { type: 'not-applied', reason: 'GITHUB_POST_NOT_STARTED' }
      if (prepared.decision === 'deny') return { type: 'permanent', reason: 'OPERATION_NOT_AUTHORIZED' }
      if (prepared.decision === 'confirm') return { type: 'defer', reason: 'OPERATION_APPROVAL_REQUIRED' }
    }
    const request = { host: source.host, owner: source.owner, repo: source.repo, number, signal: context.signal }
    let claimedHere = false
    const unknown = async (reason: string): Promise<DeliveryResult> => {
      const latest = await commandTransaction(storage, instanceId, tx => observeOperationIn(tx, operation, { state: 'unknown' }))
      if (latest.state === 'applied' && latest.externalReceipt?.kind === 'github') {
        const receipt = await storage.transaction(instanceId, tx => readGitHubDeliveryReceipt(tx, context.idempotencyKey, delivery))
        if (receipt?.messageId === latest.externalReceipt.messageId && matchesComment(source, number, receipt.messageId, receipt.url)) {
          return { type: 'success' }
        }
      }
      return { type: 'unknown', reason }
    }
    try {
      context.signal.throwIfAborted()
      if (mayHavePosted && !prepared.canInspect) return unknown('OPERATION_NOT_AUTHORIZED')
      const transport = typeof this.transport === 'function' ? this.transport() : this.transport
      if (await transport.getActor(request) !== source.actorId) {
        if (mayHavePosted) return unknown('GITHUB_ACTOR_MISMATCH')
        return { type: 'permanent', reason: 'GITHUB_ACTOR_MISMATCH: the authenticated account is not the configured posting actor.' }
      }
      if (!mayHavePosted) {
        const target = await transport.getTarget({ ...request, objectId: delivery.destination.eventId })
        if (target.number !== number) return { type: 'permanent', reason: 'DESTINATION_MISMATCH: native GitHub evidence points at a different discussion.' }
      }
      const matches: GitHubComment[] = []
      for (let page = 1; page <= 10; page++) {
        context.signal.throwIfAborted()
        const result = await transport.listComments({ ...request, page })
        for (const comment of result.items) if (comment.body.includes(marker)) {
          if (comment.authorId !== source.actorId || comment.body !== body) {
            return unknown('MARKER_CONFLICT: a marker without the exact authenticated author and body is not a receipt.')
          }
          matches.push(comment)
        }
        if (!result.hasMore) break
        if (page === 10) return unknown('RECONCILIATION_BUDGET: the marker scan exceeded 1000 comments.')
      }
      if (matches.length > 1) return unknown('MARKER_CONFLICT: more than one platform message has this outbound identity.')
      if (matches[0]) return await this.record(key, fingerprint, source, number, marker, matches[0], operation)
      if (reconcile || mayHavePosted) return unknown('GITHUB_OUTCOME_UNKNOWN: no exact platform receipt was found.')
      const claim = async (tx: AsyncTx, auth?: OperationAuthorization) => {
        context.signal.throwIfAborted()
        await context.revalidate?.(tx)
        const scope = await operationScopeIn(tx, delivery.ticketId)
        if (digest(scope) !== digest(prepared.scope) || operationFingerprint(input) !== prepared.operation.fingerprint) {
          throw new CoreError('DELIVERY_STALE', 'The delivery or its work and project scope changed during verification.')
        }
        if (await tx.get<Dispatch>('work-command', key)) throw new CoreError('OPERATION_IN_PROGRESS', 'Check the original outbound identity.')
        operation = await claimOperationIn(tx, prepared.operation, auth)
        await tx.insert<Dispatch>('work-command', key, { fingerprint, state: 'posting' })
        context.signal.throwIfAborted()
      }
      const post = async (): Promise<DeliveryResult> => {
        claimedHere = true
        context.signal.throwIfAborted()
        const posted = await transport.createComment({ ...request, body })
        if (posted.body !== body || posted.authorId !== source.actorId) return unknown('GITHUB_RECEIPT_INVALID: check the expected body and posting actor.')
        return await this.record(key, fingerprint, source, number, marker, posted, operation)
      }
      if (operations) return await operations.enforceConfigured(input, post, (tx, _request, auth) => claim(tx, auth))
      await commandTransaction(storage, instanceId, tx => claim(tx))
      return await post()
    } catch (error) {
      const code = error instanceof CoreError ? error.code : ''
      const refused = ['GRANT_DENIED', 'RESOURCE_UNAVAILABLE', 'RESOURCE_STALE', 'GITHUB_HTTP_401', 'GITHUB_HTTP_403',
        'GITHUB_HTTP_404', 'GITHUB_HTTP_410', 'GITHUB_HTTP_422'].includes(code)
      if (claimedHere && refused) {
        const rejected = await commandTransaction(storage, instanceId, async tx => {
          const current = await tx.get<Dispatch>('work-command', key)
          if (current?.fingerprint !== fingerprint || current.state !== 'posting') return false
          const next = await observeOperationIn(tx, operation, { state: 'not-applied' })
          if (next.state !== 'not-applied' || next.lastVerifiedAttempt !== operation.attempts) return false
          await tx.remove('work-command', key)
          return true
        })
        return rejected ? { type: 'permanent', reason: code } : unknown('GITHUB_OUTCOME_UNKNOWN')
      }
      if (claimedHere || mayHavePosted) return unknown(refused ? code : 'GITHUB_OUTCOME_UNKNOWN: inspect the original outbound marker before any retry.')
      if (refused || ['INVALID_INPUT', 'IDENTITY_CONFLICT', 'OPERATION_NOT_AUTHORIZED', 'OPERATION_RETRY_EXHAUSTED',
        'TICKET_STOPPED', 'DELIVERY_STALE'].includes(code)) return { type: 'permanent', reason: code }
      if (code === 'OPERATION_BLOCKED' || code === 'OPERATION_APPROVAL_REQUIRED') return { type: 'defer', reason: code }
      if (code.startsWith('OPERATION_') || code === 'COMMIT_UNKNOWN') return unknown('GITHUB_OUTCOME_UNKNOWN')
      return { type: 'transient', reason: /^GITHUB_HTTP_\d{3}$/u.test(code) ? code : 'GITHUB_PREFLIGHT_TRANSIENT' }
    }
  }

  private async record(key: string, fingerprint: string, source: GitHubReplySource, number: number, marker: string,
    comment: GitHubComment, operation: OperationReceipt): Promise<DeliveryResult> {
    if (!matchesComment(source, number, comment.id, comment.url)) {
      await commandTransaction(this.options.storage, this.options.instanceId, tx => observeOperationIn(tx, operation, { state: 'unknown' }))
      return { type: 'unknown', reason: 'GITHUB_RECEIPT_INVALID: missing or mismatched native platform identity.' }
    }
    const receipt: GitHubPlatformReceipt = { messageId: comment.id, url: comment.url, sourceInstanceId: source.sourceInstanceId,
      threadId: `${source.sourceInstanceId}#${number}`, marker, recordedAt: Date.now() }
    await commandTransaction(this.options.storage, this.options.instanceId, async tx => {
      const prior = await tx.get<Dispatch>('work-command', key)
      if (prior && prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The outbound identity changed during reconciliation.')
      const confirmed = await observeOperationIn(tx, operation, { state: 'applied', externalReceipt: { kind: 'github', messageId: comment.id } })
      if (confirmed.state !== 'applied') throw new CoreError('IDENTITY_CONFLICT', 'The original dispatch changed during reconciliation.')
      if (prior?.state === 'sent' && prior.receipt?.messageId === receipt.messageId && prior.receipt.url === receipt.url
        && prior.receipt.marker === marker && prior.receipt.threadId === receipt.threadId && prior.receipt.sourceInstanceId === receipt.sourceInstanceId) return
      const record: Dispatch = { fingerprint, state: 'sent', receipt }
      if (!await tx.replace('work-command', key, record)) await tx.insert('work-command', key, record)
    })
    return { type: 'success' }
  }
}
