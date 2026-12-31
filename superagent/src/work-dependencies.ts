import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { activeConversations } from './conversation-organization.js'
import { checkpointBlocker, readyReport, targetStatus, unconfirmedOperation } from './checkpoint-recovery.js'
import { sameEnvironment, type EnvironmentLocation, type ExecutionEnvironment } from './environment.js'
import { isExecutionPaused } from './execution-pauses.js'
import type { MainSessionLink } from './main-conversation.js'
import { navigationScope, type MainConversationIndex } from './main-navigation.js'
import { CoreError, identifier } from './model.js'
import type { Assignment } from './execution.js'
import type { StepInputs } from './native-sessions.js'
import { digest } from './operation-approval.js'
import type { MemoryEntry, WorkAccess } from './product-memory.js'
import { memoryFactCurrentIn, memoryFactScopeIn, memoryWorkCurrentIn, type MemoryFactReference } from './project-index.js'
import { measuredFile, readResultReviewSummary } from './result-review.js'
import type { AsyncTx, Storage } from './storage.js'
import { changedTarget, checkpointBasis, latestWorkCheckpoint, recordWorkCheckpoint, type CheckpointBasis } from './work-checkpoints.js'
import type { MainWorkBrief, MainWorkIntent, MainWorkItem, MainWorkReceipt, WorkRouterSessionState } from './work-delegation.js'
import type { MainFollowUpAttachment, MainFollowUpAttachmentRequest } from './work-inputs.js'

interface Requirement {
  artifact: string
  condition: 'available' | 'verified'
  sha256?: string
}

export interface PlanRequirement extends Requirement { ref: string }
export interface WorkDependency extends Requirement { workItemId: string }
export interface PlanRevisionRequest {
  instanceId: string
  conversationId?: string
  mainId: string
  commandId: string
  workBriefId: string
  expectedRevision: number
  reason: string
  items: { workItemId: string; dependencies: WorkDependency[]; recheck?: boolean }[]
  router?: { sessionId: string; generation: number }
}

export type AttachRevision = (tx: AsyncTx, request: MainFollowUpAttachmentRequest) => Promise<MainFollowUpAttachment>

export interface PlanImpact {
  workItemId: string
  ticketId: string
  scope: 'edited' | 'direct' | 'transitive' | 'independent'
  action: 'retain' | 'pause' | 'recheck' | 'reassign'
  reason: string
  directionVersion: number
  generation?: string
  inputId?: string
}

export interface PlanRevision {
  id: string
  workBriefId: string
  mainId: string
  revision: number
  previousRevision: number
  previousId?: string
  reason: string
  items: PlanRevisionRequest['items']
  impact: PlanImpact[]
  router?: PlanRevisionRequest['router']
  createdAt: number
}

export const planFields = {
  ref: { type: 'string' },
  dependsOn: { type: 'array', items: {
    type: 'object', additionalProperties: false, properties: {
      ref: { type: 'string', required: true }, artifact: { type: 'string', required: true },
      condition: { type: 'string', required: true }, sha256: { type: 'string' },
    },
  } },
} as const

export const planInstructions = ' For explicit prerequisites only, give each upstream item a unique ref. Use dependsOn entries with that ref, the required relative artifact path, condition available or verified, and an optional exact sha256. Items without prerequisites proceed independently.'

function invalid(message: string): never { throw new CoreError('INVALID_INPUT', message) }

function reference(value: unknown) {
  identifier(value, 'work item reference')
  return value.trim()
}

function requirement(value: Record<string, unknown>): Requirement {
  const { artifact, condition, sha256 } = value
  identifier(artifact, 'required artifact')
  if (artifact !== artifact.trim() || /[\\:]/u.test(artifact) || artifact.split('/').some(part => !part || part === '.' || part === '..')) {
    invalid('Select an exact relative artifact path.')
  }
  if (condition !== 'available' && condition !== 'verified') invalid('Choose available or verified for each dependency.')
  if (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(sha256))) invalid('Invalid artifact version.')
  return { artifact, condition, ...(sha256 ? { sha256: sha256.toLowerCase() } : {}) }
}

export function planReferences(value: Record<string, unknown>) {
  const ref = value.ref === undefined ? {} : { ref: reference(value.ref) }
  if (value.dependsOn === undefined) return ref
  if (!Array.isArray(value.dependsOn) || value.dependsOn.length > 30) invalid('Invalid work item prerequisites.')
  const seen = new Set<string>()
  const dependsOn = value.dependsOn.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || Object.keys(row).some(key => !['ref', 'artifact', 'condition', 'sha256'].includes(key))) invalid('Invalid plan reference.')
    const dependency = { ref: reference(row.ref), ...requirement(row) }
    const key = canonicalJson([dependency.ref, dependency.artifact])
    if (seen.has(key)) invalid('A required artifact must have one condition.')
    seen.add(key)
    return dependency
  })
  dependsOn.sort((a, b) => canonicalJson(a) < canonicalJson(b) ? -1 : 1)
  return dependsOn.length ? { ...ref, dependsOn } : ref
}

export function validatePlan(items: MainWorkIntent[]) {
  const named = new Map<string, MainWorkIntent>()
  for (const item of items) {
    if (!item.ref) continue
    if (named.has(item.ref)) invalid('Work item references must be unique.')
    named.set(item.ref, item)
  }
  const visiting = new Set<MainWorkIntent>()
  function visit(item: MainWorkIntent) {
    if (visiting.has(item)) invalid('The work plan contains a dependency cycle.')
    visiting.add(item)
    for (const dependency of item.dependsOn ?? []) {
      const upstream = named.get(dependency.ref)
      if (!upstream) invalid('The required work item is missing from this plan.')
      visit(upstream)
    }
    visiting.delete(item)
  }
  items.forEach(visit)
}

export function resolvePlanReferences(items: MainWorkItem[]) {
  const ids = new Map(items.map(item => [item.ref, item.id]))
  for (const item of items) {
    if (item.dependsOn) item.dependencies = item.dependsOn.map(({ ref, ...rest }) => ({ workItemId: ids.get(ref)!, ...rest }))
  }
}

export interface DependencyProof extends WorkDependency {
  ticketId: string
  reportId: string
  directionVersion: number
  generation: string
  targetVersion: string
  resultVersion: string
  sha256: string
  bytes: number
}

export interface ArtifactCheck {
  consumerId: string
  actorId: string
  location: EnvironmentLocation
  proof: DependencyProof
  verification?: string
}

interface DependencyState {
  blocked?: string
  failure?: { checkedAt: number; workItemId: string }
  checks: ArtifactCheck[]
  final?: boolean
}

export interface Subscription {
  kind: 'work' | 'project' | 'memory'
  id: string
  mode: 'reference' | 'interface'
  revision: string
  received?: string
  generation?: string
}

export async function subscriptionVersion(tx: AsyncTx, item: MainWorkItem, brief: MainWorkBrief,
  target: Pick<Subscription, 'kind' | 'id'>) {
  if (target.kind === 'work') {
    const upstream = await linkedItemIn(tx, target.id, brief.authorization)
    if (upstream.item.id === item.id || !item.dependencies?.some(row => row.workItemId === target.id)) return
    const { basis } = upstream
    return digest([basis.directionVersion, basis.targetVersion, basis.assignment?.generation ?? null,
      (await readyReport(tx, basis))?.id ?? null, basis.intent.reason])
  }
  const access = await tx.get<WorkAccess>('product-memory-access', item.id)
  if (!access?.enabled) return
  const workspace = brief.workspace
  const scopes: MemoryFactReference['scope'][] = workspace ? [
    { kind: 'workspace', workspaceId: workspace.workspaceId }, { kind: 'project', projectId: workspace.projectId },
  ] : []
  const reader = { role: 'external' as const, scopes }
  if (target.kind === 'project') {
    const ref = await tx.get<MemoryFactReference>('project-index', target.id)
    if (!ref || ref.id !== target.id || !await memoryFactCurrentIn(tx, ref, Date.now(), reader)) return
    return digest([ref.revision, access.revision])
  }
  const entry = await tx.get<MemoryEntry>('product-memory', target.id)
  if (entry?.id !== target.id || entry.status !== 'active' || !entry.text
    || entry.expiresAt !== undefined && entry.expiresAt <= Date.now()
    || !(entry.scope.kind === 'work' && entry.scope.workItemId === item.id
      || entry.scope.kind === 'shared' && entry.scope.workItemIds.includes(item.id))
    || entry.fact && !await memoryFactCurrentIn(tx, entry.fact, Date.now(), reader)
    || entry.originalFact && !await memoryFactScopeIn(tx, entry.originalFact, reader)) return
  const source = entry.confirmation?.source
  if (entry.workVersion && source?.role === 'worker' && !await memoryWorkCurrentIn(tx, source.workItemId, entry.workVersion)) return
  return digest([entry.revision, access.revision])
}

export async function subscriptionState(tx: AsyncTx, ticketId: string) {
  const key = 'subscriptions:' + ticketId
  const subscriptions = await tx.get<Subscription[]>('work-plan-revision', key) ?? []
  const pending: Subscription[] = []
  if (!subscriptions.length) return { pending, subscriptions, key }
  const basis = await checkpointBasis(tx, ticketId)
  const brief = basis?.item && await tx.get<MainWorkBrief>('work-brief', basis.item.workBriefId)
  if (!basis?.item || !brief || !await authorizedItem(tx, basis, brief.authorization)) return { pending, subscriptions, key, denied: true }
  for (const row of subscriptions) {
    const revision = await subscriptionVersion(tx, basis.item, brief, row).catch(error => {
      if (error instanceof CoreError && ['SOURCE_NOT_AUTHORIZED', 'MEMORY_DENIED', 'NOT_FOUND'].includes(error.code)) return
      throw error
    })
    if (!revision) {
      if (row.mode === 'interface') return { pending, subscriptions, key, denied: true }
      continue
    }
    if (revision !== (row.received ?? row.revision)) pending.push({ ...row, revision })
  }
  return { pending, subscriptions, key }
}

// A notification is acknowledged only by the first real model request that contains it.
export function dependencyInputs(storage: Storage, instanceId: string, assignment: Assignment, inputs: StepInputs): StepInputs {
  const { ticketId, generation, sessionId } = assignment
  let batch: Subscription[] = []
  const current = async (tx: AsyncTx) => {
    const stored = await tx.get<Assignment>('assignment', ticketId)
    const state = await subscriptionState(tx, ticketId)
    if (state.denied || stored?.id !== assignment.id || stored.generation !== generation || stored.sessionId !== sessionId
      || stored.state !== 'running' || batch.some(change => !state.pending.some(row => row.kind === change.kind
        && row.id === change.id && row.mode === 'interface' && row.revision === change.revision))) {
      throw new CoreError('STALE_INPUT', 'The interface revision or its reading permission changed.')
    }
    return state
  }
  return {
    collect: async () => {
      batch = []
      const messages = await inputs.collect()
      const state = await storage.transaction(instanceId, tx => subscriptionState(tx, ticketId))
      batch = state.pending.filter(row => row.mode === 'interface')
      return [...messages, ...batch.map(({ kind, id, revision }) => ({
        id: 'interface-' + digest([ticketId, generation, kind, id, revision]),
        text: 'The subscribed interface changed. Re-read the authorized source before continuing. ' + JSON.stringify({ kind, id, revision }),
      }))]
    },
    validate: async () => {
      await inputs.validate()
      if (batch.length) await storage.transaction(instanceId, current)
    },
    requested: async receipt => {
      await inputs.requested(receipt)
      if (!batch.length) return
      await commandTransaction(storage, instanceId, async tx => {
        const { key, subscriptions } = await current(tx)
        for (const row of subscriptions) {
          const change = batch.find(value => value.id === row.id && value.kind === row.kind)
          if (change) { row.received = change.revision; row.generation = generation }
        }
        await tx.replace('work-plan-revision', key, subscriptions)
      })
      batch = []
    },
  }
}

export async function authorizedItem(tx: AsyncTx, basis: CheckpointBasis, owner: MainWorkBrief['authorization']) {
  const { item, ticket, split, trigger } = basis
  if (!item || !split || basis.link?.ticketId !== ticket.id || !split.itemIds.includes(item.id)
    || basis.mandate.scope !== item.goal || basis.mandate.strength !== 'explicit'
    || split.sourceEventId !== item.sourceEventId || trigger.eventId !== item.sourceEventId
    || trigger.source.actorId !== owner.actorId || trigger.source.sourceInstanceId !== owner.sourceInstanceId) return
  const brief = await tx.get<MainWorkBrief>('work-brief', item.workBriefId)
  if (!brief || brief.id !== item.workBriefId || brief.instanceId !== tx.instanceId || brief.sourceEventId !== item.sourceEventId
    || brief.authorization?.actorId !== owner.actorId || brief.authorization.sourceInstanceId !== owner.sourceInstanceId
    || brief.authorization.kind !== 'authorized-main-actor' || await targetStatus(tx, trigger)) return
  const origin = await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  const conversationId = origin?.conversationId ?? 'main'
  const conversation = await tx.get<MainConversationIndex>('main-conversation', conversationId)
  if (origin && (origin.mainId !== brief.mainId || origin.sessionId !== brief.mainSessionId)
    || !conversation || conversation.mainId !== brief.mainId
    || !(await activeConversations(tx, await navigationScope(tx, owner.actorId), [conversation])).length) return
  if (brief.isolation) {
    const ref = item.ref
    const { byRef, baselineId } = brief.isolation
    const id = ref && byRef && Object.hasOwn(byRef, ref) ? byRef[ref]! : baselineId
    const baseline = await tx.get<import('./worktree.js').WorktreeBaseline>('worktree-baseline', id)
    const checkout = await tx.get<import('./worktree.js').WorktreeCheckout>('worktree-checkout', digest([id, item.id]))
    if (baseline?.state !== 'active' || baseline.actorId !== owner.actorId || baseline.sourceInstanceId !== owner.sourceInstanceId
      || checkout?.state !== 'ready' || checkout.itemId !== item.id || checkout.environmentId !== trigger.environmentId) return
  }
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', item.id)
  if (receipt?.status !== 'accepted' || receipt.workBriefId !== brief.id || receipt.workItemId !== item.id || receipt.ticketId !== ticket.id) return
  const index = await tx.get<{ ticketId: string; workItemId: string; workBriefId: string }>('work-item-ticket', item.id)
  if (index?.ticketId !== ticket.id || index.workItemId !== item.id || index.workBriefId !== brief.id) return
  return brief
}

export async function linkedItemIn(tx: AsyncTx, itemId: string, authority: MainWorkBrief['authorization']) {
  const index = await tx.get<{ ticketId: string }>('work-item-ticket', itemId)
  const basis = index && await checkpointBasis(tx, index.ticketId)
  const brief = basis && basis.item?.id === itemId && await authorizedItem(tx, basis, authority)
  if (!basis?.item || !brief) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The referenced work needs current, independently granted authority.')
  return { basis, item: basis.item, brief }
}

export async function evaluateRequirement(tx: AsyncTx, consumerId: string, row: WorkDependency, current: CheckpointBasis, brief: MainWorkBrief): Promise<ArtifactCheck | string> {
  const { assignment, ticket, directionVersion, targetVersion } = current
  const report = await readyReport(tx, current)
  if (!report || !assignment?.environment || !assignment.generation || assignment.state !== 'ended'
    || await checkpointBlocker(tx, current) || await isExecutionPaused(tx, { ticketId: ticket.id })) return 'dependency-pending'
  const checkpoint = await latestWorkCheckpoint(tx, ticket.id)
  if (!checkpoint || checkpoint.invalidatedBy || checkpoint.requiresReplan || changedTarget(checkpoint, current)
    || checkpoint.assignmentId !== assignment.id || checkpoint.generation !== assignment.generation) return 'dependency-changed'
  const files = report.artifacts.filter(file => file.path === row.artifact)
  const file = files[0]
  if (!file || files.length !== 1 || !measuredFile(file, assignment)) return 'artifact-missing'
  if (row.sha256 && row.sha256 !== file.sha256) return 'artifact-changed'
  if (await unconfirmedOperation(tx, ticket.id, checkpoint)) return 'operation-unconfirmed'
  const origin = await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  const review = await readResultReviewSummary(tx, { instanceId: tx.instanceId, mainId: brief.mainId,
    conversationId: origin?.conversationId ?? 'main', workBriefId: brief.id, workItemId: row.workItemId,
    ticketId: ticket.id, reportId: report.id, generation: assignment.generation, directionVersion },
  { remote: false, canReadTicket: trigger => trigger.id === current.trigger.id })
  if (!review?.resultVersion || review.verification === 'expired') return 'dependency-changed'
  if (review.verification === 'failed') return 'verification-failed'
  if (row.condition === 'verified' && review.verification !== 'passed') return 'verification-pending'
  return { consumerId, location: assignment.environment, actorId: current.trigger.source.actorId, verification: review.verification,
    proof: { ...row, ticketId: ticket.id, directionVersion, targetVersion, generation: assignment.generation,
      reportId: report.id, resultVersion: review.resultVersion, sha256: file.sha256, bytes: file.bytes } }
}

// Traverse persisted item links, including predecessors outside the selected board page.
export async function dependencyState(tx: AsyncTx, ticketId: string, final = false): Promise<DependencyState> {
  const checks: ArtifactCheck[] = []
  const link = await tx.get<{ workItemId?: string; workBriefId: string }>('work-ticket', ticketId)
  if (!link?.workItemId) return { checks }
  const item = await tx.get<MainWorkItem>('work-item', link.workItemId)
  if (await tx.get('work-plan-revision', 'hold:' + ticketId)) return { blocked: 'plan-decision-pending', checks }
  if (!item) {
    // Early single-Ticket delegations have a receipt and a link but no split or item record.
    if (await tx.get('work-split', link.workBriefId) || await tx.get('work-dependency-release', ticketId)
      || await tx.get('work-plan-revision', 'subscriptions:' + ticketId)) return { blocked: 'dependency-unavailable', checks }
    return { checks }
  }
  const subscriptions = await subscriptionState(tx, ticketId)
  if (subscriptions.denied) return { blocked: 'subscription-revoked', checks }
  if (subscriptions.pending.some(row => row.mode === 'interface')
    && (final || (await tx.get<Assignment>('assignment', ticketId))?.state === 'ended')) {
    return { blocked: 'interface-changed', checks }
  }
  if (!item.dependencies?.length) return { checks }
  const owner = (await tx.get<MainWorkBrief>('work-brief', link.workBriefId))?.authorization
  if (!owner) return { blocked: 'dependency-unavailable', checks }
  const visited = new Set<string>()
  const active = new Set<string>()
  let failure: DependencyState['failure']
  async function visit(basis: CheckpointBasis, authority: MainWorkBrief['authorization']): Promise<string | undefined> {
    const id = basis.ticket.id
    if (active.has(id)) return 'dependency-cycle'
    if (visited.has(id)) return
    if (!await authorizedItem(tx, basis, authority)) return 'dependency-unavailable'
    if (id !== ticketId) {
      const upstream = await subscriptionState(tx, id)
      if (await tx.get('work-plan-revision', 'hold:' + id) || upstream.denied
        || upstream.pending.some(row => row.mode === 'interface')) return 'dependency-unavailable'
    }
    active.add(id)
    const direct: DependencyProof[] = []
    const pinned = await tx.get<DependencyProof[]>('work-dependency-release', id)
    for (const row of basis.item?.dependencies ?? []) {
      const parent = await tx.get<{ ticketId: string }>('work-item-ticket', row.workItemId)
      if (!parent) return 'dependency-pending'
      const current = await checkpointBasis(tx, parent.ticketId)
      if (!current || current.item?.id !== row.workItemId) return 'dependency-unavailable'
      const brief = await authorizedItem(tx, current, authority)
      if (!brief) return 'dependency-unavailable'
      const blocked = await visit(current, authority)
      if (blocked) return blocked
      const result = await evaluateRequirement(tx, id, row, current, brief)
      if (result === 'verification-failed') {
        const checked = await latestWorkCheckpoint(tx, current.ticket.id)
        if (checked) failure = { checkedAt: checked.createdAt, workItemId: row.workItemId }
      }
      if (typeof result === 'string') return result
      direct.push(result.proof)
      checks.push(result)
    }
    if (pinned && canonicalJson(pinned) !== canonicalJson(direct)) return 'dependency-changed'
    visited.add(id)
    active.delete(id)
  }
  try {
    const basis = await checkpointBasis(tx, ticketId)
    const blocked = basis ? await visit(basis, owner) : 'dependency-unavailable'
    return blocked ? { blocked, checks: [], ...(failure ? { failure } : {}) } : { checks }
  } catch (error) {
    if (error instanceof CoreError && ['NOT_FOUND', 'WORK_VERSION_CHANGED', 'MCP_OUTCOME_UNKNOWN', 'INSTANCE_NOT_AUTHORIZED'].includes(error.code)) {
      return { blocked: 'dependency-unavailable', checks: [] }
    }
    throw error
  }
}

export async function verifyDependencyFiles(state: DependencyState, environments: readonly ExecutionEnvironment[], instanceId: string) {
  if (state.blocked) return false
  const signal = AbortSignal.timeout(10_000)
  for (const { actorId, location, proof } of state.checks) {
    const world = environments.find(environment => sameEnvironment(location, environment))
    if (!world || !world.config.permissions.includes('read')) return false
    const identity = { actorId, instanceId }
    try {
      world.authorize(identity)
      const probe = await world.probe?.(identity, signal)
      if (!probe?.online || !probe.capabilities.includes('read') || probe.root !== location.root
        || probe.fingerprint !== location.fingerprint || probe.version !== location.version) return false
      const file = world.inspectArtifact ? await world.inspectArtifact(identity, proof.artifact, signal)
        : !world.config.setup && await (await world.prepare(identity, signal)).artifact(proof.artifact, signal)
      if (!file || file.path !== proof.artifact || file.sha256 !== proof.sha256 || file.bytes !== proof.bytes) return false
      world.authorize(identity)
    } catch { return false }
  }
  return true
}

export async function measureDependencies(storage: Storage, instanceId: string, environments: readonly ExecutionEnvironment[], ticketId: string) {
  const observed = await storage.transaction(instanceId, tx => dependencyState(tx, ticketId, true))
  if (!await verifyDependencyFiles(observed, environments, instanceId)) {
    throw new CoreError('EXECUTION_PAUSED', 'Waiting for upstream evidence. ' + (observed.blocked ?? 'artifact-unavailable'))
  }
  return { ...observed, final: true }
}

export async function assertDependencies(tx: AsyncTx, ticketId: string, observed?: DependencyState) {
  const current = await dependencyState(tx, ticketId, observed?.final)
  if (current.blocked || observed && canonicalJson(current.checks) !== canonicalJson(observed.checks)) {
    throw new CoreError('EXECUTION_PAUSED', 'Recheck the required upstream artifact. ' + (current.blocked ?? 'dependency-changed'))
  }
}

export async function pinDependencies(tx: AsyncTx, ticketId: string, observed: DependencyState) {
  await assertDependencies(tx, ticketId, observed)
  if (!observed.checks.length) return []
  const direct = observed.checks.filter(row => row.consumerId === ticketId).map(row => row.proof)
  if (!await tx.get('work-dependency-release', ticketId)) await tx.insert('work-dependency-release', ticketId, direct)
  return [...new Set(direct.map(row => row.ticketId))]
}

export function normalizeRevision(request: PlanRevisionRequest) {
  if (!request || Object.keys(request).some(key => !['instanceId', 'conversationId', 'mainId', 'commandId', 'workBriefId',
    'expectedRevision', 'reason', 'items', 'router'].includes(key))) invalid('Unknown plan revision fields.')
  for (const name of ['mainId', 'commandId', 'workBriefId'] as const) identifier(request[name], name)
  if (request.router !== undefined) {
    if (!request.router || Object.keys(request.router).some(field => !['sessionId', 'generation'].includes(field))
      || !Number.isSafeInteger(request.router.generation) || request.router.generation < 0) invalid('Invalid Router identity.')
    identifier(request.router.sessionId, 'router session')
  }
  if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1 || typeof request.reason !== 'string'
    || !request.reason.trim() || Buffer.byteLength(request.reason) > 4096
    || !Array.isArray(request.items) || !request.items.length || request.items.length > 4) invalid('Invalid plan revision.')
  const seen = new Set<string>()
  const items = request.items.map(row => {
    if (!row || Object.keys(row).some(key => !['workItemId', 'dependencies', 'recheck'].includes(key))
      || row.recheck !== undefined && typeof row.recheck !== 'boolean'
      || !Array.isArray(row.dependencies) || row.dependencies.length > 30) invalid('Invalid work item revision.')
    identifier(row.workItemId, 'workItemId')
    if (seen.has(row.workItemId)) invalid('Each work item must appear once.')
    seen.add(row.workItemId)
    const distinct = new Set<string>()
    const dependencies = row.dependencies.map(dependency => {
      if (!dependency || Object.keys(dependency).some(key => !['workItemId', 'artifact', 'condition', 'sha256'].includes(key))) invalid('Invalid dependency.')
      identifier(dependency.workItemId, 'upstream workItemId')
      const key = canonicalJson([dependency.workItemId, dependency.artifact])
      if (distinct.has(key)) invalid('Duplicate required artifact.')
      distinct.add(key)
      return { workItemId: dependency.workItemId, ...requirement(dependency as unknown as Record<string, unknown>) }
    }).sort((a, b) => canonicalJson(a) < canonicalJson(b) ? -1 : 1)
    return { workItemId: row.workItemId, dependencies, ...(row.recheck ? { recheck: true } : {}) }
  }).sort((a, b) => a.workItemId < b.workItemId ? -1 : 1)
  return { ...request, reason: request.reason.trim(), items }
}

// A revision is infrequent. Scan the authorized graph here, never on the board's display page or a hot Worker path.
export async function affectedItemsIn(tx: AsyncTx, authority: MainWorkBrief['authorization'], roots: string[], retain: string[] = []) {
  const reverse = new Map<string, Set<string>>()
  let after: string | undefined
  do {
    const page = await tx.scan<MainWorkItem>('work-item', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value } of page.items) {
      for (const edge of value.dependencies ?? []) {
        let children = reverse.get(edge.workItemId)
        if (!children) reverse.set(edge.workItemId, children = new Set())
        children.add(id)
      }
    }
    after = page.cursor
  } while (after)
  const scopes = new Map<string, PlanImpact['scope']>()
  for (const id of roots) scopes.set(id, 'edited')
  for (const [id, scope] of scopes) {
    for (const child of reverse.get(id) ?? []) {
      if (!scopes.has(child)) scopes.set(child, scope === 'edited' ? 'direct' : 'transitive')
    }
  }
  for (const id of retain) if (!scopes.has(id)) scopes.set(id, 'independent')
  const affected = []
  for (const [id, scope] of scopes) {
    const result = await linkedItemIn(tx, id, authority).catch(error => {
      if (scope !== 'edited' && scope !== 'independent' && error instanceof CoreError && error.code === 'SOURCE_NOT_AUTHORIZED') return
      throw error
    })
    if (result) affected.push({ ...result, scope })
  }
  return affected
}

export async function recheckIn(tx: AsyncTx, current: Awaited<ReturnType<typeof linkedItemIn>>, reason: string,
  attach: AttachRevision, revisionId: string) {
  const { basis, item, brief } = current
  const ticketId = basis.ticket.id
  const receipt = await attach(tx, { ticketId, followUpId: digest([revisionId, item.id]), authorId: brief.authorization.actorId,
    text: 'Recheck the current interface and the work that depends on it. ' + reason,
    reason: 'An authorized plan revision requires a new check of this branch.' })
  if (receipt.status === 'attached') {
    const ids = []
    for (const row of item.dependencies ?? []) {
      const index = await tx.get<{ ticketId: string }>('work-item-ticket', row.workItemId)
      if (!index) throw new CoreError('WORK_PLAN_PENDING', 'Wait for every upstream Ticket before continuing.')
      ids.push(index.ticketId)
    }
    await tx.remove('work-dependency-release', ticketId)
    await recordWorkCheckpoint(tx, { ticketId, stage: 'plan', eventId: 'revision:' + revisionId,
      expectedDirectionVersion: receipt.directionVersion, reason, dependencies: ids,
      decision: 'Retain the original work and verify its revised prerequisites.' })
  }
  return receipt
}

export async function currentRouterIn(tx: AsyncTx, brief: MainWorkBrief, expected?: PlanRevisionRequest['router']) {
  const state = await tx.get<WorkRouterSessionState>('work-router-state', brief.routerSessionId)
  if (!state || state.routerSessionId !== brief.routerSessionId || state.pendingHandoffId
    || expected && (expected.sessionId !== state.sessionId || expected.generation !== state.generation)) {
    throw new CoreError('STALE_ROUTER', 'Read the plan with the current Router before submitting a revision.')
  }
  return { sessionId: state.sessionId, generation: state.generation }
}

export async function validateRevisionIn(tx: AsyncTx, itemIds: string[], authority: MainWorkBrief['authorization'], request: PlanRevisionRequest) {
  const edits = new Map(request.items.map(row => [row.workItemId, row.dependencies]))
  if (request.items.some(row => !itemIds.includes(row.workItemId))) invalid('The revised item is outside this plan.')
  const visiting = new Set<string>()
  const checked = new Set<string>()
  async function check(itemId: string) {
    if (visiting.has(itemId)) throw new CoreError('DEPENDENCY_CYCLE', 'These dependencies would create a cycle.')
    if (checked.has(itemId)) return
    if (checked.size + visiting.size >= 10_000) throw new CoreError('PLAN_BUDGET', 'The dependency graph exceeds its validation budget.')
    const { item } = await linkedItemIn(tx, itemId, authority)
    visiting.add(itemId)
    for (const row of edits.get(itemId) ?? item.dependencies ?? []) await check(row.workItemId)
    visiting.delete(itemId)
    checked.add(itemId)
  }
  for (const id of itemIds) await check(id)
}

export async function revisePlan(storage: Storage, input: PlanRevisionRequest, authority: MainWorkBrief['authorization'],
  authorize: (tx: AsyncTx, request: PlanRevisionRequest) => Promise<void>, attach?: AttachRevision) {
  const request = normalizeRevision(input)
  const key = createHash('sha256').update(canonicalJson([authority, request.commandId])).digest('hex')
  const fingerprint = createHash('sha256').update(canonicalJson(request)).digest('hex')
  return commandTransaction(storage, request.instanceId, async tx => {
    await authorize(tx, request)
    const brief = await tx.get<MainWorkBrief>('work-brief', request.workBriefId)
    if (!brief || brief.instanceId !== tx.instanceId || brief.mainId !== request.mainId
      || canonicalJson(brief.authorization) !== canonicalJson(authority)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The plan is unavailable to this Main.')
    const prior = await tx.get<{ fingerprint: string; value: PlanRevision }>('work-plan-command', key)
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This plan command changed.')
      return prior.value
    }
    const split = await tx.get<import('./work-delegation.js').MainWorkSplit>('work-split', brief.id)
    if (!split || split.workBriefId !== brief.id) throw new CoreError('WORK_PLAN_PENDING', 'The plan is still being established.')
    if ((split.revision ?? 1) !== request.expectedRevision) throw new CoreError('PLAN_REVISION_CONFLICT', 'The plan changed. Read the current revision first.')
    const router = await currentRouterIn(tx, brief, request.router)
    await validateRevisionIn(tx, split.itemIds, authority, request)
    const revision = (split.revision ?? 1) + 1
    const previousId = await tx.get<string>('work-plan-revision', 'current:' + brief.id)
    const decision: PlanRevision = { id: randomUUID(), mainId: brief.mainId, workBriefId: brief.id, router,
      ...(previousId ? { previousId } : {}),
      revision, previousRevision: revision - 1, reason: request.reason, items: request.items, impact: [], createdAt: Date.now() }
    const changed = []
    for (const { workItemId, dependencies, recheck } of request.items) {
      const item = (await tx.get<MainWorkItem>('work-item', workItemId))!
      if (!recheck && canonicalJson(item.dependencies ?? []) === canonicalJson(dependencies)) continue
      changed.push(workItemId)
      await tx.replace('work-item', workItemId, { ...item, dependencies })
    }
    await tx.replace('work-split', brief.id, { ...split, revision })
    const affected = await affectedItemsIn(tx, authority, changed, split.itemIds)
    for (const row of affected) {
      const { basis, item, scope } = row
      const ticketId = basis.ticket.id
      const fact = { workItemId: item.id, ticketId, scope, directionVersion: basis.directionVersion,
        ...(basis.assignment ? { generation: basis.assignment.generation } : {}) }
      if (scope === 'independent') {
        decision.impact.push({ ...fact, action: 'retain', reason: 'The changed evidence is outside this branch.' })
        continue
      }
      if (await tx.get('work-plan-revision', 'hold:' + ticketId)) {
        throw new CoreError('PLAN_DECISION_PENDING', 'Resolve the outstanding interface conflict before revising its plan.')
      }
      if (row.brief.id !== brief.id) {
        decision.impact.push({ ...fact, action: 'pause', reason: 'The downstream Router must revise its own authorized plan.' })
        continue
      }
      if (!basis.assignment) {
        decision.impact.push({ ...fact, action: 'pause', reason: 'Check the revised prerequisites before first dispatch.' })
        continue
      }
      if (!attach) throw new CoreError('WORK_PLAN_PENDING', 'The Host must admit the revised direction on the original Ticket.')
      const result = await recheckIn(tx, row, request.reason, attach, decision.id)
      decision.impact.push({ ...fact, action: result.status !== 'attached' ? 'pause'
        : basis.assignment.state === 'ended' ? 'reassign' : 'recheck', directionVersion: result.directionVersion,
        reason: result.reason ?? request.reason, ...(result.inputId ? { inputId: result.inputId } : {}) })
    }
    await tx.insert('work-plan-revision', decision.id, decision)
    if (!await tx.replace('work-plan-revision', 'current:' + brief.id, decision.id)) {
      await tx.insert('work-plan-revision', 'current:' + brief.id, decision.id)
    }
    await tx.insert('work-plan-command', key, { fingerprint, value: decision })
    return decision
  })
}
