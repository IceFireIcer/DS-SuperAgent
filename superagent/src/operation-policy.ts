import { randomUUID } from 'node:crypto'
import { commandTransaction } from './commands.js'
import { CoreError, identifier } from './model.js'
import type { AsyncTx, Storage } from './storage.js'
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
interface OperationExecution {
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

  async authorizeIn(tx: AsyncTx, input: OperationRequest) {
    if (tx.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This policy belongs to another Instance.')
    const identity = operationIdentity(operationRequestOf(input))
    return evaluate(tx, identity, await records<OperationPolicyRule>(tx, 'policy:'))
  }

  async authorize(input: OperationRequest) {
    return this.storage.transaction(this.instanceId, tx => this.authorizeIn(tx, input))
  }

  request(input: OperationRequest) { return this.authorize(input) }

  async dispatch(endpoint: string, payload: Record<string, unknown> = {}) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This operation policy belongs to another Instance.')
    if (endpoint === 'operation-authorization') return this.authorize(payload.request as OperationRequest)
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
        return endpoint === 'operation-policy-list' ? { policies, approvals: items, layers, highRiskActions } : { approvals: items }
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
      const current = nativeFallback ? undefined : await tx.get<OperationExecution>(kind, key)
      if (current) {
        if (current.fingerprint !== identity.fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This operation ID was reused with different parameters.')
        if (current.state === 'succeeded') throw new CoreError('OPERATION_ALREADY_EXECUTED', 'This operation already has a recorded success.')
        if (current.state === 'running') throw new CoreError('OPERATION_IN_PROGRESS', 'This operation is already running.')
        throw new CoreError('OPERATION_OUTCOME_UNKNOWN', 'Inspect the external operation before retrying.')
      }
      if (auth.decision !== 'allow') {
        // Commit the request before reporting the block to the caller. Throwing inside the transaction would lose it.
        if (auth.configured && !auth.approval) {
          const old = await currentApproval(tx, `exact:${request.operationId}`)
          if (old?.status !== 'blocked' || old.fingerprint !== auth.fingerprint || old.policyRevision !== auth.policyRevision) {
            const record = newApproval(auth, this.now())
            if (auth.decision === 'deny') record.status = 'blocked'
            await storeApproval(tx, record)
          }
        }
        return { state: 'blocked', auth } as const
      }
      if (revalidate) await revalidate(tx, request, auth)
      if (auth.approval && !auth.approval.reusable) {
        await tx.replace(kind, `approval:${auth.approval.id}`, { ...auth.approval, status: 'used', usedAt: this.now() })
      }
      if (nativeFallback) return { state: 'native' } as const
      const execution: OperationExecution = { fingerprint: identity.fingerprint, parameterDigest: identity.parameterDigest,
        policyRevision: auth.policyRevision, ...(auth.approval ? { approvalId: auth.approval.id } : {}), state: 'running', startedAt: this.now() }
      await tx.insert(kind, key, execution)
      return { state: 'reserved', execution } as const
    })
    if (reservation.state === 'blocked') {
      if (reservation.auth.decision === 'deny') throw new CoreError('OPERATION_NOT_AUTHORIZED', explainDenial(reservation.auth))
      throw new CoreError('OPERATION_APPROVAL_REQUIRED', 'Review this request in Operation policies, then retry the same operation.')
    }
    if (reservation.state === 'native') return perform(request)
    const settle = (state: 'succeeded' | 'unknown') => commandTransaction(this.storage, this.instanceId,
      tx => tx.replace(kind, key, { ...reservation.execution, state, settledAt: this.now() }))
    let result: Result
    try { result = await perform(request) }
    catch (error) {
      await settle('unknown').catch(() => {})
      throw error
    }
    if (!await settle('succeeded').catch(() => false)) throw new CoreError('OPERATION_OUTCOME_UNKNOWN', 'The external result could not be recorded.')
    return result
  }
}
