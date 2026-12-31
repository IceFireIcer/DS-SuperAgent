import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { checkpointBlocker, readyReport, targetStatus, unconfirmedOperation } from './checkpoint-recovery.js'
import { sameEnvironment, type EnvironmentLocation, type ExecutionEnvironment } from './environment.js'
import { isExecutionPaused } from './execution-pauses.js'
import type { MainSessionLink } from './main-conversation.js'
import { CoreError, identifier } from './model.js'
import { measuredFile, readResultReviewSummary } from './result-review.js'
import type { AsyncTx, Storage } from './storage.js'
import { changedTarget, checkpointBasis, latestWorkCheckpoint, type CheckpointBasis } from './work-checkpoints.js'
import type { MainWorkBrief, MainWorkIntent, MainWorkItem, MainWorkReceipt } from './work-delegation.js'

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
  items: { workItemId: string; dependencies: WorkDependency[] }[]
}

export interface PlanRevision {
  id: string
  workBriefId: string
  mainId: string
  revision: number
  previousRevision: number
  reason: string
  items: PlanRevisionRequest['items']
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

interface DependencyProof extends WorkDependency {
  ticketId: string
  reportId: string
  directionVersion: number
  generation: string
  targetVersion: string
  resultVersion: string
  sha256: string
  bytes: number
}

interface ArtifactCheck {
  consumerId: string
  actorId: string
  location: EnvironmentLocation
  proof: DependencyProof
}

interface DependencyState {
  blocked?: string
  checks: ArtifactCheck[]
}

async function authorizedItem(tx: AsyncTx, basis: CheckpointBasis, owner: MainWorkBrief['authorization']) {
  const { item, ticket, split, trigger } = basis
  if (!item || !split || basis.link?.ticketId !== ticket.id || !split.itemIds.includes(item.id)
    || split.sourceEventId !== item.sourceEventId || trigger.eventId !== item.sourceEventId
    || trigger.source.actorId !== owner.actorId || trigger.source.sourceInstanceId !== owner.sourceInstanceId) return
  const brief = await tx.get<MainWorkBrief>('work-brief', item.workBriefId)
  if (!brief || brief.id !== item.workBriefId || brief.instanceId !== tx.instanceId || brief.sourceEventId !== item.sourceEventId
    || brief.authorization?.actorId !== owner.actorId || brief.authorization.sourceInstanceId !== owner.sourceInstanceId
    || brief.authorization.kind !== 'authorized-main-actor' || await targetStatus(tx, trigger)) return
  const receipt = await tx.get<MainWorkReceipt>('work-receipt', item.id)
  if (receipt?.status !== 'accepted' || receipt.workBriefId !== brief.id || receipt.workItemId !== item.id || receipt.ticketId !== ticket.id) return
  const index = await tx.get<{ ticketId: string; workItemId: string; workBriefId: string }>('work-item-ticket', item.id)
  if (index?.ticketId !== ticket.id || index.workItemId !== item.id || index.workBriefId !== brief.id) return
  return brief
}

async function evaluateRequirement(tx: AsyncTx, consumerId: string, row: WorkDependency, current: CheckpointBasis, brief: MainWorkBrief): Promise<ArtifactCheck | string> {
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
  return { consumerId, location: assignment.environment, actorId: current.trigger.source.actorId,
    proof: { ...row, ticketId: ticket.id, directionVersion, targetVersion, generation: assignment.generation,
      reportId: report.id, resultVersion: review.resultVersion, sha256: file.sha256, bytes: file.bytes } }
}

// Traverse persisted item links, including predecessors outside the selected board page.
export async function dependencyState(tx: AsyncTx, ticketId: string): Promise<DependencyState> {
  const checks: ArtifactCheck[] = []
  const link = await tx.get<{ workItemId?: string; workBriefId: string }>('work-ticket', ticketId)
  if (!link?.workItemId) return { checks }
  const item = await tx.get<MainWorkItem>('work-item', link.workItemId)
  if (!item?.dependencies?.length) return { checks }
  const owner = (await tx.get<MainWorkBrief>('work-brief', link.workBriefId))?.authorization
  if (!owner) return { blocked: 'dependency-unavailable', checks }
  const visited = new Set<string>()
  const active = new Set<string>()
  async function visit(basis: CheckpointBasis, authority: MainWorkBrief['authorization']): Promise<string | undefined> {
    const id = basis.ticket.id
    if (active.has(id)) return 'dependency-cycle'
    if (visited.has(id)) return
    if (!await authorizedItem(tx, basis, authority)) return 'dependency-unavailable'
    active.add(id)
    const direct: DependencyProof[] = []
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
      if (typeof result === 'string') return result
      direct.push(result.proof)
      checks.push(result)
    }
    const pinned = await tx.get<DependencyProof[]>('work-dependency-release', id)
    if (pinned && canonicalJson(pinned) !== canonicalJson(direct)) return 'dependency-changed'
    visited.add(id)
    active.delete(id)
  }
  try {
    const basis = await checkpointBasis(tx, ticketId)
    const blocked = basis ? await visit(basis, owner) : 'dependency-unavailable'
    return blocked ? { blocked, checks: [] } : { checks }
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

export async function assertDependencies(tx: AsyncTx, ticketId: string, observed?: DependencyState) {
  const current = await dependencyState(tx, ticketId)
  if (current.blocked || observed && canonicalJson(current.checks) !== canonicalJson(observed.checks)) {
    throw new CoreError('EXECUTION_PAUSED', 'Recheck the required upstream artifact and its verification before continuing.')
  }
}

export async function pinDependencies(tx: AsyncTx, ticketId: string, observed: DependencyState) {
  await assertDependencies(tx, ticketId, observed)
  if (!observed.checks.length) return []
  const direct = observed.checks.filter(row => row.consumerId === ticketId).map(row => row.proof)
  if (!await tx.get('work-dependency-release', ticketId)) await tx.insert('work-dependency-release', ticketId, direct)
  return [...new Set(direct.map(row => row.ticketId))]
}

function normalizeRevision(request: PlanRevisionRequest) {
  if (!request || Object.keys(request).some(key => !['instanceId', 'conversationId', 'mainId', 'commandId', 'workBriefId',
    'expectedRevision', 'reason', 'items'].includes(key))) invalid('Unknown plan revision fields.')
  for (const name of ['mainId', 'commandId', 'workBriefId'] as const) identifier(request[name], name)
  if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1 || typeof request.reason !== 'string'
    || !request.reason.trim() || Buffer.byteLength(request.reason) > 4096
    || !Array.isArray(request.items) || !request.items.length || request.items.length > 4) invalid('Invalid plan revision.')
  const seen = new Set<string>()
  const items = request.items.map(row => {
    if (!row || Object.keys(row).some(key => !['workItemId', 'dependencies'].includes(key))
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
    return { workItemId: row.workItemId, dependencies }
  }).sort((a, b) => a.workItemId < b.workItemId ? -1 : 1)
  return { ...request, reason: request.reason.trim(), items }
}

export async function revisePlan(storage: Storage, input: PlanRevisionRequest, authority: MainWorkBrief['authorization'],
  authorize: (tx: AsyncTx, request: PlanRevisionRequest) => Promise<void>) {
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
    const edits = new Map(request.items.map(row => [row.workItemId, row.dependencies]))
    if (request.items.some(row => !split.itemIds.includes(row.workItemId))) invalid('The revised item is outside this plan.')
    const visiting = new Set<string>()
    const checked = new Set<string>()
    async function check(itemId: string) {
      if (visiting.has(itemId)) throw new CoreError('DEPENDENCY_CYCLE', 'These dependencies would create a cycle.')
      if (checked.has(itemId)) return
      if (checked.size > 10_000) throw new CoreError('PLAN_BUDGET', 'The dependency graph exceeds its validation budget.')
      const index = await tx.get<{ ticketId: string }>('work-item-ticket', itemId)
      const basis = index && await checkpointBasis(tx, index.ticketId)
      if (!basis || basis.item?.id !== itemId || !await authorizedItem(tx, basis, authority)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The referenced work needs current, independently granted authority.')
      }
      visiting.add(itemId)
      for (const row of edits.get(itemId) ?? basis.item.dependencies ?? []) await check(row.workItemId)
      visiting.delete(itemId)
      checked.add(itemId)
    }
    for (const id of split.itemIds) await check(id)
    const revision = (split.revision ?? 1) + 1
    const decision: PlanRevision = { id: randomUUID(), mainId: brief.mainId, workBriefId: brief.id,
      revision, previousRevision: revision - 1, reason: request.reason, items: request.items, createdAt: Date.now() }
    for (const { workItemId, dependencies } of request.items) {
      const item = (await tx.get<MainWorkItem>('work-item', workItemId))!
      if (canonicalJson(item.dependencies ?? []) === canonicalJson(dependencies)) continue
      await tx.replace('work-item', workItemId, { ...item, dependencies })
    }
    await tx.replace('work-split', brief.id, { ...split, revision })
    await tx.insert('work-plan-revision', decision.id, decision)
    await tx.insert('work-plan-command', key, { fingerprint, value: decision })
    return decision
  })
}
