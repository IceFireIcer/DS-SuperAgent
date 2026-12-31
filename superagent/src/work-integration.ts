import { canonicalJson } from './commands.js'
import { environmentLocation, sameEnvironment, type EnvironmentLocation, type ExecutionEnvironment } from './environment.js'
import type { OperationPolicy, OperationRequest } from './operation-policy.js'
import type { WorkerNodes, WorkerNodeBinding } from './worker-nodes.js'
import { isExecutionPaused } from './execution-pauses.js'
import { checkpointBlocker, targetStatus } from './checkpoint-recovery.js'
import { CoreError, triggerDeliveryTarget, type Work } from './model.js'
import { operationBlockedIn } from './operation-receipts.js'
import { resultReviewVersion } from './result-review.js'
import type { AsyncTx } from './storage.js'
import { checkpointBasis } from './work-checkpoints.js'
import { dependencyState } from './work-dependencies.js'
import type { MainWorkBrief, MainWorkItem } from './work-delegation.js'
import type { ReadyReport } from './execution.js'
import { digest, git, readContent, repository } from './worktree-files.js'
import type { WorktreeBaseline } from './worktree.js'

export interface JointAccess {
  nodes: WorkerNodes | undefined
  environments: readonly ExecutionEnvironment[]
  operations: OperationPolicy | undefined
}

export interface VerificationGrant {
  request: OperationRequest
  configured: boolean
  policyRevision: string
}

export async function environmentEvidence(environment: ExecutionEnvironment, identity: { instanceId: string; actorId: string },
  command = false) {
  const { config } = environment
  environment.authorize(identity)
  const probe = await environment.probe?.(identity)
  if (config.instanceId !== identity.instanceId || !config.allowedActorIds.includes(identity.actorId)
    || !probe?.online || probe.root !== config.root || !config.permissions.includes('read') || !probe.capabilities.includes('read')
    || command && (!config.permissions.includes('command') || !probe.capabilities.includes('command'))) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Recheck the current environment and its access grants.')
  }
  return digest([environmentLocation(environment), config.allowedActorIds, config.permissions, config.commands,
    config.commandNames ?? null, config.allowShell ?? false, config.setup ?? null, probe.version, probe.fingerprint, probe.capabilities])
}

export interface JointPlan {
  workBriefId: string
  joinId: string
  memberIds: string[]
  release?: {
    reviewId: string
    approvalId: string
    version: string
    audience: string
    roots: { baselineId: string; version: string; paths: string[]; environment: string }[]
    nodes?: NodeResultRoot[]
  }
}

export interface NodeResultRoot {
  itemId: string
  ticketId: string
  nodeId: string
  assignmentId: string
  generation: string
  location: EnvironmentLocation
  environment: string
  files: { path: string; bytes: number; sha256: string }[]
}

export async function nodeResultEnvironment(tx: AsyncTx, brief: MainWorkBrief, result: NonNullable<Awaited<ReturnType<typeof currentResultIn>>>,
  nodes: WorkerNodes) {
  const { assignment } = result
  const target = brief.workerNode
  const node = await tx.get<WorkerNodeBinding>('worker-node-event', 'binding:' + result.basis.ticket.id)
  const location = assignment.environment
  if (!target || !node || !assignment.nodeId || !location || location.kind !== 'remote' || assignment.nodeId !== node.nodeId
    || target.endpoint !== node.endpoint || target.nodeId && target.nodeId !== node.nodeId
    || target.candidates && !target.candidates.includes(node.nodeId) || node.projectId !== brief.workspace?.projectId
    || brief.authorization.actorId !== node.actorId || location.id !== node.environmentId || location.root !== node.root
    || location.deviceId !== node.deviceId || location.deviceIncarnation !== node.deviceIncarnation) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Recheck the original node and its result before accepting this combination.')
  }
  const environment = await nodes.assertCurrentIn(tx, node, true)
  if (!sameEnvironment(location, environment)) throw new CoreError('ENVIRONMENT_CHANGED', 'The Worker result changed device or directory.')
  return environment
}

export async function bindJointPlanIn(tx: AsyncTx, brief: MainWorkBrief, items: MainWorkItem[]) {
  if (!brief.delivery) return
  const byRef = new Map(items.filter(item => item.ref).map(item => [item.ref, item.id]))
  const memberIds = brief.delivery.memberRefs.map(ref => byRef.get(ref))
  const joinId = byRef.get(brief.delivery.joinRef)
  if (!joinId || memberIds.some(id => !id) || new Set([...memberIds, joinId]).size !== memberIds.length + 1) {
    throw new CoreError('INVALID_INPUT', 'Choose distinct accepted members and one joining item.')
  }
  const plan: JointPlan = { workBriefId: brief.id, joinId, memberIds: memberIds as string[] }
  const existing = await tx.get<JointPlan>('work-joint', brief.id)
  if (!existing) await tx.insert('work-joint', brief.id, plan)
  else if (existing.joinId !== joinId || canonicalJson(existing.memberIds) !== canonicalJson(memberIds)) {
    throw new CoreError('IDENTITY_CONFLICT', 'The accepted joint delivery plan changed.')
  }
}

export async function currentResultIn(tx: AsyncTx, brief: MainWorkBrief, itemId: string) {
  const link = await tx.get<{ ticketId: string; workBriefId: string; workItemId: string }>('work-item-ticket', itemId)
  const basis = link && await checkpointBasis(tx, link.ticketId)
  if (!link || link.workBriefId !== brief.id || link.workItemId !== itemId || basis?.item?.id !== itemId
    || basis.item.workBriefId !== brief.id || basis.ticket.constraint || basis.trigger.eventId !== brief.sourceEventId
    || basis.trigger.source.actorId !== brief.authorization.actorId || basis.trigger.source.sourceInstanceId !== brief.authorization.sourceInstanceId
    || basis.assignment?.state !== 'ended' || basis.intent.reason !== 'ready-report' || basis.intent.state !== 'ready'
    || await checkpointBlocker(tx, basis) || await targetStatus(tx, basis.trigger)
    || await isExecutionPaused(tx, { ticketId: link.ticketId }) || await operationBlockedIn(tx, link.ticketId)) return
  if ((await dependencyState(tx, link.ticketId)).blocked) return
  if (brief.isolation) {
    const { byRef, baselineId } = brief.isolation
    const ref = basis.item.ref
    const id = ref && byRef && Object.hasOwn(byRef, ref) ? byRef[ref]! : baselineId
    const baseline = await tx.get<WorktreeBaseline>('worktree-baseline', id)
    const checkout = await tx.get<import('./worktree.js').WorktreeCheckout>('worktree-checkout', digest([id, itemId]))
    if (baseline?.state !== 'active' || baseline.actorId !== brief.authorization.actorId || baseline.sourceInstanceId !== brief.authorization.sourceInstanceId
      || checkout?.state !== 'ready' || checkout.environmentId !== basis.assignment.environment?.id || checkout.creation?.path !== basis.assignment.environment.root) return
  }
  const report = await tx.get<ReadyReport>('report', link.ticketId)
  if (!report || report.kind !== 'ready' || report.ticketId !== link.ticketId || report.assignmentId !== basis.assignment.id
    || report.directionVersion !== basis.directionVersion || report.sessionId !== basis.assignment.sessionId) return
  const version = digest([basis.targetVersion, basis.directionVersion, basis.assignment.generation,
    basis.assignment.environment ?? null, report.id, resultReviewVersion(report), basis.item.acceptanceCriteria])
  return { basis, report, version, item: basis.item, assignment: basis.assignment }
}

export async function jointVersionIn(tx: AsyncTx, brief: MainWorkBrief, plan: JointPlan) {
  const versions: string[] = []
  for (const itemId of [...plan.memberIds, plan.joinId]) {
    const proof = await currentResultIn(tx, brief, itemId)
    if (!proof) return
    versions.push(proof.version)
  }
  return digest([brief.id, brief.mainId, brief.authorization, versions])
}

export async function targetVersion(root: string, paths: string[]) {
  const index = (await git(root, ['ls-files', '--stage', '-z'])).toString('base64')
  const files = []
  for (const path of paths) {
    const file = await readContent(root, path)
    files.push([path, file?.sha256 ?? null, file?.executable ?? null])
  }
  return digest([await repository(root), index, files])
}

// A reference to a different delegation never turns that producer into a member of this delivery.
export async function jointDeliveryBlockedIn(tx: AsyncTx, ticketId: string, inspectFiles = false, access?: JointAccess) {
  const link = await tx.get<{ workBriefId: string; workItemId: string }>('work-ticket', ticketId)
  if (!link) return false
  const plan = await tx.get<JointPlan>('work-joint', link.workBriefId)
  if (!plan) return false
  if (plan.memberIds.includes(link.workItemId)) return true
  if (plan.joinId !== link.workItemId) return false
  const release = plan.release
  if (!release) return true
  const brief = await tx.get<MainWorkBrief>('work-brief', link.workBriefId)
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!brief?.delivery || !trigger || digest(triggerDeliveryTarget(trigger)) !== release.audience
    || await jointVersionIn(tx, brief, plan) !== release.version) return true
  const review = await tx.get<{ passed: boolean; jointVersion?: string; grants?: VerificationGrant[] }>('work-verification', release.reviewId)
  if (!review?.passed || review.jointVersion !== release.version) return true
  const identity = { instanceId: tx.instanceId, actorId: brief.authorization.actorId }
  if (inspectFiles) {
    if (!access?.operations || !review.grants?.length) return true
    for (const grant of review.grants) {
      const auth = await access.operations.authorizeIn(tx, grant.request)
      if (auth.configured !== grant.configured || auth.policyRevision !== grant.policyRevision
        || auth.configured && auth.decision === 'deny') return true
    }
  }
  if (brief.workerNode) {
    if (!release.nodes?.length || release.nodes.length !== plan.memberIds.length + 1
      || new Set(release.nodes.map(row => row.itemId)).size !== release.nodes.length || release.roots.length) return true
    try {
      for (const root of release.nodes) {
        if (![...plan.memberIds, plan.joinId].includes(root.itemId)) return true
        const result = await currentResultIn(tx, brief, root.itemId)
        const assignment = result?.assignment
        if (!result || !assignment || root.ticketId !== result.basis.ticket.id || root.assignmentId !== assignment.id
          || root.generation !== assignment.generation || root.nodeId !== assignment.nodeId
          || canonicalJson(root.location) !== canonicalJson(assignment.environment)
          || canonicalJson(root.files) !== canonicalJson(result.report.artifacts.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })))) return true
        if (inspectFiles) {
          if (!access?.nodes) return true
          const environment = await nodeResultEnvironment(tx, brief, result, access.nodes)
          if (!environment.inspectArtifact || await environmentEvidence(environment, identity) !== root.environment) return true
          for (const file of root.files) {
            const actual = await environment.inspectArtifact(identity, file.path)
            if (actual.sha256 !== file.sha256 || actual.bytes !== file.bytes) return true
          }
        }
      }
    } catch { return true }
  }
  for (const root of release.roots) {
    const baseline = await tx.get<WorktreeBaseline>('worktree-baseline', root.baselineId)
    if (baseline?.state !== 'active' || baseline.actorId !== brief.authorization.actorId
      || baseline.sourceInstanceId !== brief.authorization.sourceInstanceId) return true
    if (inspectFiles) {
      const environment = access?.environments.find(row => row.kind === 'local' && row.config.id === baseline.environmentId
        && row.config.root === baseline.source.root)
      if (!environment || await environmentEvidence(environment, identity, true).catch(() => undefined) !== root.environment
        || await targetVersion(baseline.source.root, root.paths).catch(() => undefined) !== root.version) return true
    }
  }
  return false
}
