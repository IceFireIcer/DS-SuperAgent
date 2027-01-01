import { randomUUID } from 'node:crypto'
import { commandTransaction } from './commands.js'
import { CoreError, identifier } from './model.js'
import type { AsyncTx, Storage } from './storage.js'
import { claimOperationIn, decideOperationIn, listOperationsIn, observeOperationIn, prepareOperationIn, readOperationIn,
  restoreDispatchIn, type OperationReceipt, type OperationRecoveryDecision } from './operation-receipts.js'
import { digest, highRiskActions, needsFirstConfirmation, operationFingerprint, operationIdentity, operationRequestOf,
  projectApprovalKey, type NormalizedOperationRequest, type OperationApproval, type OperationContext, type OperationDecision,
  type OperationIdentity, type OperationPolicyLevel, type OperationRequest, type OperationRisk } from './operation-approval.js'

export type { NormalizedOperationRequest, OperationApproval, OperationDecision, OperationPolicyLevel, OperationRequest, OperationRisk }
export { operationFingerprint, operationRequestOf }

export const operationFields = {
  'operation-policy-list': ['instanceId'],
  'operation-policy-save': ['instanceId', 'commandId', 'id', 'expectedRevision', 'level', 'targetId', 'capability', 'resource', 'action', 'decision', 'mode', 'risk', 'reusable', 'enabled', 'description'],
  'operation-policy-delete': ['instanceId', 'commandId', 'id', 'expectedRevision'],
  'operation-authorization': ['instanceId', 'request'],
  'operation-approval-list': ['instanceId'],
  'operation-approval-decide': ['instanceId', 'commandId', 'approvalId', 'request', 'approved', 'decision', 'reusable', 'policyRevision', 'fingerprint'],
  'operation-approval-revoke': ['instanceId', 'commandId', 'approvalId'],
  'operation-receipt-list': ['instanceId', 'ticketId'],
  'operation-receipt-decide': ['instanceId', 'commandId', 'operationId', 'expectedRevision', 'decision'],
} as const

export const operationRecordKind = 'operation-policy'
const kind = operationRecordKind
const layers: readonly OperationPolicyLevel[] = ['global', 'workspace', 'project', 'work', 'operation']

export interface OperationPolicyRule {
  id: string
  revision: number
  level: OperationPolicyLevel
  targetId?: string
  capability: string
  resource: string
  action: string
  decision: OperationDecision
  risk: OperationRisk
  reusable: boolean
  enabled: boolean
  description?: string
  updatedAt: number
}

export interface OperationPolicyMatch extends OperationPolicyRule {
  matched: boolean
}

export interface OperationAuthorization extends OperationIdentity {
  configured: boolean
  policyRevision: string
  decision: OperationDecision
  reason: 'allowed-by-policy' | 'approved' | 'no-policy' | 'policy-denied' | 'outside-scope' | 'user-denied'
    | 'approval-required' | 'high-risk-confirmation' | 'first-confirmation' | 'mode-confirmation'
  requiresApproval: boolean
  canReuse: boolean
  rules: OperationPolicyMatch[]
  approval?: OperationApproval
}

type Perform<Result> = (request: NormalizedOperationRequest) => Promise<Result> | Result
type Revalidate = (tx: AsyncTx, request: NormalizedOperationRequest, authorization: OperationAuthorization) => Promise<void> | void
interface CommandReceipt { fingerprint: string; result: unknown }
interface LegacyExecution {
  fingerprint: string
  parameterDigest: string
  policyRevision: string
  approvalId?: string
  state: 'running' | 'succeeded' | 'unknown'
  startedAt: number
  settledAt?: number
}

function text(value: unknown, label: string) {
  identifier(value, label)
  return value
}

function parseRule(payload: Record<string, unknown>, current: OperationPolicyRule | undefined, id: string, now: number): OperationPolicyRule {
  const level = payload.level as OperationPolicyLevel
  if (!layers.includes(level)) throw new CoreError('INVALID_INPUT', 'Choose a valid operation policy level.')
  const targetId = payload.targetId === undefined ? undefined : text(payload.targetId, 'targetId')
  if ((level === 'global') !== (targetId === undefined)) throw new CoreError('INVALID_INPUT', 'Provide a scope ID only for a scoped rule.')
  const decision = payload.decision ?? payload.mode
  if (decision !== 'allow' && decision !== 'confirm' && decision !== 'deny') throw new CoreError('INVALID_INPUT', 'Choose allow, confirm or deny.')
  const risk = payload.risk ?? current?.risk ?? 'low'
  if (risk !== 'low' && risk !== 'medium' && risk !== 'high') throw new CoreError('INVALID_INPUT', 'Choose low, medium or high risk.')
  const capability = text(payload.capability, 'capability')
  const resource = text(payload.resource, 'resource')
  const action = text(payload.action, 'action')
  const description = payload.description === undefined ? current?.description : payload.description === '' ? '' : text(payload.description, 'description')
  const reusable = payload.reusable === undefined ? current?.reusable ?? false : payload.reusable
  const enabled = payload.enabled === undefined ? current?.enabled ?? true : payload.enabled
  if (typeof reusable !== 'boolean' || typeof enabled !== 'boolean') throw new CoreError('INVALID_INPUT', 'Invalid policy switches.')
  if (reusable && (level !== 'project' || capability === '*' || resource === '*' || !needsFirstConfirmation(action)
    || risk === 'high' || decision === 'deny')) {
    throw new CoreError('INVALID_INPUT', 'Reuse requires an exact project rule for a comment or push.')
  }
  return { id, revision: (current?.revision ?? 0) + 1, level, ...(targetId ? { targetId } : {}), capability, resource, action,
    decision, risk, reusable, enabled, ...(description ? { description } : {}), updatedAt: now }
}

async function records<T>(tx: AsyncTx, prefix: string) {
  const result: T[] = []
  let after: string | undefined = prefix
  while (after) {
    const page: { items: { id: string; value: T }[]; cursor?: string } = await tx.scan<T>(kind, { after, limit: 100 })
    for (const item of page.items) {
      if (!item.id.startsWith(prefix)) return result
      result.push(item.value)
    }
    after = page.cursor
  }
  return result
}

function scopeId(request: OperationContext, level: OperationPolicyLevel) {
  switch (level) {
    case 'global': return undefined
    case 'workspace': return request.workspaceId
    case 'project': return request.projectId
    case 'work': return request.workItemId
    case 'operation': return request.operationId
  }
}

function scopeKey(level: OperationPolicyLevel, targetId?: string) {
  return `scope:${level}:${targetId ?? ''}`
}

// Keep a revision even after removal, so deleting and recreating a restriction cannot revive an old approval.
async function touchScope(tx: AsyncTx, rule: OperationPolicyRule) {
  const key = scopeKey(rule.level, rule.targetId)
  const revision = randomUUID()
  if (!await tx.replace(kind, key, revision)) await tx.insert(kind, key, revision)
}

async function evaluate(tx: AsyncTx, identity: OperationIdentity, policies: OperationPolicyRule[]): Promise<OperationAuthorization> {
  const { request } = identity
  const applicable = policies.filter(rule => rule.enabled && rule.targetId === scopeId(request, rule.level))
  const rules: OperationPolicyMatch[] = []
  const authorization: OperationAuthorization = { ...identity, configured: applicable.length > 0, policyRevision: digest([]), rules,
    decision: 'deny', reason: 'no-policy', requiresApproval: false, canReuse: false }
  if (!authorization.configured) return authorization
  const revisions: string[] = []
  let outside = false
  for (const level of layers) {
    const targetId = scopeId(request, level)
    if (level !== 'global' && !targetId) continue
    const version = await tx.get<string>(kind, scopeKey(level, targetId))
    if (version) revisions.push(version)
    const scoped = applicable.filter(rule => rule.level === level)
    const matching = scoped.filter(rule => (rule.capability === '*' || rule.capability === request.capability)
      && (rule.resource === '*' || rule.resource === request.resource) && (rule.action === '*' || rule.action === request.action))
    const grants = scoped.filter(rule => rule.decision !== 'deny')
    if (grants.length && !matching.some(rule => rule.decision !== 'deny')) {
      outside = true
      rules.push(...grants.map(rule => ({ ...rule, matched: false })))
    }
    rules.push(...matching.map(rule => ({ ...rule, matched: true })))
  }
  authorization.policyRevision = digest(revisions)
  const denied = rules.some(rule => rule.decision === 'deny')
  const highRisk = request.risk === 'high' || rules.some(rule => rule.risk === 'high')
  const modeConfirm = request.mode === 'review' || (request.mode === 'collaborative'
    && (request.risk === 'medium' || rules.some(rule => rule.risk === 'medium')))
  const first = needsFirstConfirmation(request.action)
  const confirm = rules.some(rule => rule.decision === 'confirm')
  if (denied) return { ...authorization, reason: 'policy-denied' }
  if (outside) return { ...authorization, reason: 'outside-scope' }
  if (!rules.length) return authorization
  const canReuse = first && !highRisk && !modeConfirm && rules.some(rule => rule.level === 'project' && rule.reusable)
    && rules.every(rule => rule.decision !== 'confirm' || rule.reusable)
  const exact = await currentApproval(tx, `exact:${request.operationId}`)
  const current = exact?.fingerprint === identity.fingerprint && exact.policyRevision === authorization.policyRevision ? exact : undefined
  if (current?.status === 'denied') return { ...authorization, reason: 'user-denied', approval: current }
  if (!highRisk && !modeConfirm && !first && !confirm) return { ...authorization, decision: 'allow', reason: 'allowed-by-policy' }
  const approval = current ?? (canReuse ? await reusableApproval(tx, identity) : undefined)
  if (approval?.status === 'approved' && approval.policyRevision === authorization.policyRevision) {
    return { ...authorization, decision: 'allow', reason: 'approved', approval, canReuse }
  }
  const reason = highRisk ? 'high-risk-confirmation' : modeConfirm ? 'mode-confirmation' : confirm ? 'approval-required' : 'first-confirmation'
  return { ...authorization, decision: 'confirm', reason, requiresApproval: true, canReuse,
    ...(current?.status === 'pending' ? { approval: current } : {}) }
}

async function currentApproval(tx: AsyncTx, key: string) {
  const id = await tx.get<string>(kind, key)
  return id ? tx.get<OperationApproval>(kind, `approval:${id}`) : undefined
}

async function reusableApproval(tx: AsyncTx, identity: OperationIdentity) {
  const key = projectApprovalKey(identity)
  const approval = await currentApproval(tx, key)
  if (!approval?.reusable || projectApprovalKey(approval) !== key) return
  // A changed request can supersede the source approval without touching this reuse index.
  if (await tx.get<string>(kind, `exact:${approval.operationId}`) === approval.id) return approval
}

async function storeApproval(tx: AsyncTx, approval: OperationApproval) {
  const key = `approval:${approval.id}`
  if (!await tx.replace(kind, key, approval)) await tx.insert(kind, key, approval)
  const keys = [`exact:${approval.operationId}`]
  if (approval.reusable) keys.push(projectApprovalKey(approval))
  for (const index of keys) {
    if (!await tx.replace(kind, index, approval.id)) await tx.insert(kind, index, approval.id)
  }
}

function newApproval(auth: OperationAuthorization, now: number): OperationApproval {
  return { id: randomUUID(), operationId: auth.request.operationId, request: auth.request, parameterDigest: auth.parameterDigest,
    fingerprint: auth.fingerprint, policyRevision: auth.policyRevision, status: 'pending', reusable: false, createdAt: now }
}

function explainDenial(auth: OperationAuthorization) {
  const rule = auth.rules.find(item => item.decision === 'deny') ?? auth.rules.find(item => !item.matched)
  if (rule) return `Blocked by ${rule.level} policy ${rule.id} (${rule.capability} / ${rule.resource} / ${rule.action}).`
  return auth.reason === 'user-denied' ? 'This operation was declined.' : 'No policy grants this operation.'
}

export class OperationPolicy {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly now: () => number = Date.now) {}

  onPendingApproval?: () => void

  async pendingApprovalIn(tx: AsyncTx, id: string) {
    if (tx.instanceId !== this.instanceId) return
    const pending = await tx.get<OperationApproval>(kind, 'approval:' + id)
    if (pending?.status !== 'pending' || pending.id !== id) return
    const auth = await evaluate(tx, pending, await records<OperationPolicyRule>(tx, 'policy:'))
    if (auth.decision === 'confirm' && auth.approval?.id === id) return { pending, rules: auth.rules }
  }

  async decideOnceIn(tx: AsyncTx, pending: OperationApproval, approved: boolean) {
    if (tx.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The approval belongs to another Instance.')
    return this.decide(tx, { approvalId: pending.id, fingerprint: pending.fingerprint,
      policyRevision: pending.policyRevision, approved, reusable: false })
  }

  async authorizeIn(tx: AsyncTx, input: OperationRequest) {
    if (tx.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This policy belongs to another Instance.')
    const identity = operationIdentity(operationRequestOf(input))
    return evaluate(tx, identity, await records<OperationPolicyRule>(tx, 'policy:'))
  }

  async authorize(input: OperationRequest) {
    return this.storage.transaction(this.instanceId, tx => this.authorizeIn(tx, input))
  }

  request(input: OperationRequest) { return this.authorize(input) }

  async requestIn(tx: AsyncTx, input: OperationRequest) {
    const auth = await this.authorizeIn(tx, input)
    if (auth.configured && auth.decision !== 'allow') await this.recordBlockedIn(tx, auth)
    return auth
  }

  private async recordBlockedIn(tx: AsyncTx, auth: OperationAuthorization) {
    if (!auth.configured || auth.approval) return
    const old = await currentApproval(tx, `exact:${auth.request.operationId}`)
    if (old?.status === 'blocked' && old.fingerprint === auth.fingerprint && old.policyRevision === auth.policyRevision) return
    const record = newApproval(auth, this.now())
    if (auth.decision === 'deny') record.status = 'blocked'
    await storeApproval(tx, record)
    const { ticketId, generation } = record.request
    if (record.status === 'pending' && ticketId && generation) {
      const ticket = await tx.get<{ triggerId: string }>('ticket', ticketId)
      const trigger = ticket && await tx.get<import('./model.js').Work['trigger']>('trigger', ticket.triggerId)
      if (trigger?.deliveryOrigin?.source.kind === 'im') await tx.insert(kind, 'im-send:' + record.id, record.id)
    }
  }

  async canInspectIn(tx: AsyncTx, record: OperationReceipt, auth: OperationAuthorization) {
    if (tx.instanceId !== this.instanceId || record.fingerprint !== auth.fingerprint) return false
    if (!auth.configured) return record.source === 'github' && !record.policyRevision
    if (auth.decision === 'deny' || record.policyRevision && auth.policyRevision !== record.policyRevision) return false
    if (auth.decision === 'allow') return true
    // A one-time approval has been consumed by the original dispatch. It can still identify a read-only lookup.
    if (!record.approvalId) return false
    const approval = await tx.get<OperationApproval>(kind, `approval:${record.approvalId}`)
    return approval?.status === 'used' && approval.fingerprint === record.fingerprint && approval.policyRevision === record.policyRevision
  }

  async dispatch(endpoint: string, payload: Record<string, unknown> = {}) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This operation policy belongs to another Instance.')
    if (endpoint === 'operation-authorization') return this.authorize(payload.request as OperationRequest)
    if (endpoint === 'operation-receipt-list') {
      const ticketId = payload.ticketId === undefined ? undefined : text(payload.ticketId, 'ticketId')
      return this.storage.transaction(this.instanceId, async tx => ({ receipts: await listOperationsIn(tx, ticketId) }))
    }
    if (endpoint === 'operation-policy-list' || endpoint === 'operation-approval-list') {
      return this.storage.transaction(this.instanceId, async tx => {
        const policies = await records<OperationPolicyRule>(tx, 'policy:')
        const approvals = await records<OperationApproval>(tx, 'approval:')
        const items = []
        for (const approval of approvals.toSorted((a, b) => b.createdAt - a.createdAt)) {
          if (approval.status !== 'pending' && approval.status !== 'approved' && approval.status !== 'blocked') {
            items.push(approval)
            continue
          }
          const { request, parameterDigest, fingerprint } = approval
          const auth = await evaluate(tx, { request, parameterDigest, fingerprint }, policies)
          const stale = approval.policyRevision !== auth.policyRevision || await tx.get<string>(kind, `exact:${approval.operationId}`) !== approval.id
          items.push({ ...approval, stale, rules: auth.rules, decision: auth.decision, reason: auth.reason, canReuse: auth.canReuse })
        }
        return endpoint === 'operation-policy-list'
          ? { policies, approvals: items, layers, highRiskActions, receipts: await listOperationsIn(tx) } : { approvals: items }
      })
    }
    const commandId = text(payload.commandId, 'commandId')
    const command = structuredClone(payload)
    const fingerprint = digest([endpoint, command])
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const key = `command:${commandId}`
      const previous = await tx.get<CommandReceipt>(kind, key)
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This operation command ID was already used for different input.')
        return previous.result
      }
      let result: unknown
      switch (endpoint) {
        case 'operation-policy-save':
        case 'operation-policy-delete':
          result = await this.changeRule(tx, command, endpoint === 'operation-policy-delete')
          break
        case 'operation-approval-decide':
          result = await this.decide(tx, command)
          break
        case 'operation-approval-revoke':
          result = await this.revoke(tx, command)
          break
        case 'operation-receipt-decide':
          if (typeof command.expectedRevision !== 'number' || !Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 1) {
            throw new CoreError('INVALID_INPUT', 'Review the current operation revision before making a decision.')
          }
          result = await decideOperationIn(tx, text(command.operationId, 'operationId'),
            command.decision as OperationRecoveryDecision, command.expectedRevision)
          break
        default: throw new CoreError('INVALID_INPUT', 'Unknown operation policy endpoint.')
      }
      await tx.insert(kind, key, { fingerprint, result } satisfies CommandReceipt)
      return result
    })
  }

  private async changeRule(tx: AsyncTx, payload: Record<string, unknown>, remove: boolean) {
    const id = !remove && payload.id === undefined ? randomUUID() : text(payload.id, 'id')
    const key = `policy:${id}`
    const current = await tx.get<OperationPolicyRule>(kind, key)
    if (payload.expectedRevision !== (current?.revision ?? 0) || (remove && !current)) {
      throw new CoreError('CONFIG_REVISION_CONFLICT', 'This operation policy changed. Reload before saving.')
    }
    if (remove && current) {
      await tx.remove(kind, key)
      await touchScope(tx, current)
      return { id, deleted: true }
    }
    const rule = parseRule(payload, current, id, this.now())
    if (current) {
      await tx.replace(kind, key, rule)
      if (current.level !== rule.level || current.targetId !== rule.targetId) await touchScope(tx, current)
    } else await tx.insert(kind, key, rule)
    await touchScope(tx, rule)
    return rule
  }

  private async decide(tx: AsyncTx, payload: Record<string, unknown>) {
    const approved = payload.approved ?? (payload.decision === 'approve' ? true : payload.decision === 'deny' ? false : undefined)
    if (typeof approved !== 'boolean' || (payload.reusable !== undefined && typeof payload.reusable !== 'boolean')) {
      throw new CoreError('INVALID_INPUT', 'Choose approve or decline.')
    }
    const pending = payload.approvalId === undefined ? undefined : await tx.get<OperationApproval>(kind, `approval:${text(payload.approvalId, 'approvalId')}`)
    if (payload.approvalId !== undefined && pending?.status !== 'pending') throw new CoreError('OPERATION_APPROVAL_STALE', 'Reload this operation request.')
    const identity = pending ? { request: pending.request, fingerprint: pending.fingerprint, parameterDigest: pending.parameterDigest }
      : operationIdentity(operationRequestOf(payload.request))
    const auth = await evaluate(tx, identity, await records<OperationPolicyRule>(tx, 'policy:'))
    if ((pending && (auth.approval?.id !== pending.id || payload.request !== undefined))
      || (payload.policyRevision !== undefined && payload.policyRevision !== auth.policyRevision)
      || (payload.fingerprint !== undefined && payload.fingerprint !== auth.fingerprint)) {
      throw new CoreError('OPERATION_APPROVAL_STALE', 'The operation or policy changed. Review the current request.')
    }
    if (approved && auth.decision === 'deny') throw new CoreError('OPERATION_NOT_AUTHORIZED', explainDenial(auth))
    if (approved && auth.decision !== 'confirm') throw new CoreError('OPERATION_APPROVAL_STALE', 'This operation already has authorization.')
    const approval: OperationApproval = { ...(auth.approval?.status === 'pending' ? auth.approval : newApproval(auth, this.now())),
      status: approved ? 'approved' : 'denied', reusable: approved && auth.canReuse && payload.reusable !== false, decidedAt: this.now() }
    await storeApproval(tx, approval)
    return { approval, authorization: { ...auth, approval, decision: approved ? 'allow' : 'deny',
      requiresApproval: false, reason: approved ? 'approved' : 'user-denied' } }
  }

  private async revoke(tx: AsyncTx, payload: Record<string, unknown>) {
    const key = `approval:${text(payload.approvalId, 'approvalId')}`
    const current = await tx.get<OperationApproval>(kind, key)
    if (!current) throw new CoreError('NOT_FOUND', 'This exact operation approval does not exist.')
    if (current.status === 'revoked') return current
    if (current.status !== 'approved') throw new CoreError('OPERATION_APPROVAL_STALE', 'Only a current approval can be revoked.')
    const result: OperationApproval = { ...current, status: 'revoked', revokedAt: this.now() }
    await tx.replace(kind, key, result)
    return result
  }

  execute<Result>(input: OperationRequest, perform: Perform<Result>, revalidate?: Revalidate) {
    return this.run(input, perform, revalidate, false)
  }

  async reconcile(input: OperationRequest, inspect: Perform<{ type: 'success'; receipt: unknown } | { type: 'unknown' | 'not-applied' }>,
    revalidate?: Revalidate) {
    const request = operationRequestOf(input)
    const fingerprint = operationFingerprint(request)
    const original = await commandTransaction(this.storage, this.instanceId, async tx => {
      let record = await readOperationIn(tx, request.operationId)
      if (!record) {
        const legacy = await tx.get<LegacyExecution>(kind, `execution:${request.operationId}`)
        if (legacy?.fingerprint === fingerprint && (legacy.state === 'unknown' || legacy.state === 'running')) {
          record = await restoreDispatchIn(tx, await prepareOperationIn(tx, request, { source: 'policy' }), legacy)
        }
      }
      if (!record || record.source !== 'policy' || record.fingerprint !== fingerprint) {
        throw new CoreError('IDENTITY_CONFLICT', 'Check the original operation with the same parameters and target.')
      }
      if (record.state === 'running' || record.state === 'not-applied' && record.attempts && record.lastVerifiedAttempt !== record.attempts) {
        return observeOperationIn(tx, record, { state: 'unknown' })
      }
      return record
    })
    if (original.state !== 'unknown') return original
    await this.storage.transaction(this.instanceId, async tx => {
      const current = await readOperationIn(tx, request.operationId)
      if (current?.revision !== original.revision || current.decision === 'stop' || current.decision === 'hold') {
        throw new CoreError('OPERATION_BLOCKED', 'The operation changed, is on hold or was stopped.')
      }
      const auth = await this.authorizeIn(tx, request)
      if (!await this.canInspectIn(tx, current, auth)) {
        throw new CoreError('OPERATION_NOT_AUTHORIZED', 'The original policy no longer covers this operation.')
      }
      if (revalidate) await revalidate(tx, request, auth)
    })
    let observation: Parameters<typeof observeOperationIn>[2] = { state: 'unknown' }
    try {
      const result = await inspect(request)
      if (result?.type === 'success' && result.receipt != null) {
        observation = { state: 'applied', externalReceipt: { kind: 'adapter', digest: digest(result.receipt) } }
      } else if (result?.type === 'not-applied') observation = { state: 'not-applied' }
    } catch {
      // A failed inspection is inconclusive. The provider's error may include private response data.
    }
    return commandTransaction(this.storage, this.instanceId, tx => observeOperationIn(tx, original, observation))
  }

  enforceConfigured<Result>(input: OperationRequest, perform: Perform<Result>, revalidate?: Revalidate) {
    return this.run(input, perform, revalidate, true)
  }

  private async run<Result>(input: OperationRequest, perform: Perform<Result>, revalidate: Revalidate | undefined, nativeFallback: boolean) {
    const request = operationRequestOf(input)
    const identity = operationIdentity(request)
    const key = `execution:${request.operationId}`
    const reservation = await commandTransaction(this.storage, this.instanceId, async tx => {
      const policies = await records<OperationPolicyRule>(tx, 'policy:')
      const auth = await evaluate(tx, identity, policies)
      if (nativeFallback && !auth.configured) {
        if (revalidate) await revalidate(tx, request, { ...auth, decision: 'allow' })
        return { state: 'native' } as const
      }
      // Native tools own their execution history. The same read or test can legitimately run again.
      const current = nativeFallback ? undefined : await readOperationIn(tx, request.operationId) ?? await tx.get<LegacyExecution>(kind, key)
      if (current) {
        if (current.fingerprint !== identity.fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This operation ID was reused with different parameters.')
        if (current.state === 'succeeded' || current.state === 'applied') throw new CoreError('OPERATION_ALREADY_EXECUTED', 'This operation already has a recorded success.')
        if (current.state === 'running') throw new CoreError('OPERATION_IN_PROGRESS', 'This operation is already running.')
        if (current.state !== 'not-applied') throw new CoreError('OPERATION_OUTCOME_UNKNOWN', 'Inspect the external operation before retrying.')
      }
      if (auth.decision !== 'allow') {
        // Commit the request before reporting the block to the caller. Throwing inside the transaction would lose it.
        await this.recordBlockedIn(tx, auth)
        return { state: 'blocked', auth } as const
      }
      if (revalidate) await revalidate(tx, request, auth)
      if (auth.approval && !auth.approval.reusable) {
        await tx.replace(kind, `approval:${auth.approval.id}`, { ...auth.approval, status: 'used', usedAt: this.now() })
      }
      if (nativeFallback) return { state: 'native' } as const
      const prepared = await prepareOperationIn(tx, request, { source: 'policy' })
      const execution = await claimOperationIn(tx, prepared, auth)
      return { state: 'reserved', execution } as const
    })
    if (reservation.state === 'blocked') {
      if (reservation.auth.decision === 'deny') throw new CoreError('OPERATION_NOT_AUTHORIZED', explainDenial(reservation.auth))
      if (request.ticketId && request.generation) this.onPendingApproval?.()
      throw new CoreError('OPERATION_APPROVAL_REQUIRED', 'Review this request in Operation policies, then retry the same operation.')
    }
    if (reservation.state === 'native') return perform(request)
    const settle = (outcome: Parameters<typeof observeOperationIn>[2]) => commandTransaction(this.storage, this.instanceId,
      tx => observeOperationIn(tx, reservation.execution, outcome))
    let result: Result
    try { result = await perform(request) }
    catch (error) {
      await settle({ state: 'unknown' }).catch(() => {})
      throw error
    }
    const type = result && typeof result === 'object' && 'type' in result ? result.type : undefined
    try {
      if (type === 'not-applied') await settle({ state: 'not-applied' })
      else if (type === 'unknown' || type === 'transient' || type === 'permanent') await settle({ state: 'unknown' })
      else await settle({ state: 'applied', externalReceipt: { kind: 'adapter', digest: digest(result ?? null) } })
    } catch {
      await settle({ state: 'unknown' }).catch(() => {})
      throw new CoreError('OPERATION_OUTCOME_UNKNOWN', 'The external result could not be recorded.')
    }
    return result
  }
}
