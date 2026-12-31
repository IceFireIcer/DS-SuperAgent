import { randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { environmentCommandNames, sameEnvironment, type ExecutionEnvironment } from './environment.js'
import { WorkerNodes } from './worker-nodes.js'
import { CoreError, identifier, triggerDeliveryTarget } from './model.js'
import { OperationPolicy } from './operation-policy.js'
import { currentResultIn, environmentEvidence, jointVersionIn, nodeResultEnvironment, targetVersion,
  type JointPlan, type NodeResultRoot, type VerificationGrant } from './work-integration.js'
import { checkVersions, currentPlan, denied, integrationBriefIn, itemSelection, previewIn, repairEvidenceIn,
  type Change, type IntegrationAccess, type RepairEvidence } from './work-writeback.js'
import { changed, digest, safeRelative, same } from './worktree-files.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief } from './work-delegation.js'

const address = ['instanceId', 'conversationId', 'mainId', 'workBriefId']
export const verificationFields = {
  'work-verify': [...address, 'commandId', 'itemIds', 'kind', 'checks', 'previewId', 'expectedVersion', 'phase'],
  'work-verify-read': [...address, 'verificationId'],
  'work-joint-release': [...address, 'commandId', 'verificationId', 'expectedVersion'],
} as const
export type VerificationEndpoint = keyof typeof verificationFields
type Result = NonNullable<Awaited<ReturnType<typeof currentResultIn>>>
type Category = 'query' | 'document' | 'code' | 'refactor' | 'joint' | 'repair'
interface FileCheck { kind: 'source' | 'structure' | 'content'; path: string; expected: string; itemId: string }
interface CommandCheck { kind: 'build' | 'test' | 'static' | 'integration'; command: string; itemId: string }
type Check = FileCheck | CommandCheck
interface ReviewSource { kind: 'source'; path: string; itemId: string }
interface VerificationClaim { owner: string; command: string; state: 'running' | 'unknown' }
interface Observation {
  itemId: string
  kind: Check['kind']
  evidence: string
  passed: boolean
  exitCode?: number | null
}
interface ObjectVersion {
  itemId: string
  version: string
  environment: string
  permissions: string
  files: { path: string; sha256: string; bytes: number }[]
}
export interface Verification {
  id: string
  workBriefId: string
  command: string
  kind: Category
  phase: 'candidate' | 'written'
  previewId?: string
  previewVersion?: string
  checks: Check[]
  objects: ObjectVersion[]
  grants: VerificationGrant[]
  observations: Observation[]
  passed: boolean
  evidenceVersion: string
  reviewer?: { routerSessionId: string; sessionId: string; reason: string; accepted: boolean; workerModel: string }
  jointVersion?: string
  repair?: RepairEvidence
  roots: NonNullable<JointPlan['release']>['roots']
  nodes?: NodeResultRoot[]
  createdAt: number
  reusedFrom?: string
  replaced?: string
  reason?: string
}

const needed: Record<Category, Check['kind'][]> = {
  query: ['source'], document: ['structure', 'content'], code: ['build', 'test', 'static'],
  refactor: ['build', 'test', 'static'], joint: ['integration'], repair: ['integration'],
}

function assessChecks(input: unknown, kind: unknown, ids: string[]) {
  if (typeof kind !== 'string' || !Object.hasOwn(needed, kind) || !Array.isArray(input) || !input.length || input.length > 20) {
    throw new CoreError('VERIFICATION_REQUIRED', 'Choose a bounded set of reproducible checks matching the work and its acceptance criteria.')
  }
  const category = kind as Category
  const checks: Check[] = input.map(check => {
    if (!check || typeof check !== 'object' || !ids.includes(check.itemId) || !needed[category].includes(check.kind)) throw denied()
    const file = ['source', 'structure', 'content'].includes(check.kind)
    const fields = file ? ['kind', 'itemId', 'path', 'expected'] : ['kind', 'itemId', 'command']
    if (Object.keys(check).some(key => !fields.includes(key))) throw denied()
    if (file) {
      safeRelative(check.path)
      identifier(check.expected, 'expected content')
      return { kind: check.kind, itemId: check.itemId, path: check.path, expected: check.expected }
    }
    identifier(check.command, 'verification command')
    return { kind: check.kind, itemId: check.itemId, command: check.command }
  })
  for (const id of category === 'joint' || category === 'repair' ? [checks[0]!.itemId] : ids) {
    const selected = checks.filter(check => check.itemId === id)
    if (needed[category].some(kind => !selected.some(row => row.kind === kind))) {
      throw new CoreError('VERIFICATION_REQUIRED', 'Review all required checks for this result: ' + needed[category].join(', ') + '.')
    }
  }
  return { checks, category }
}

async function itemResults(tx: AsyncTx, brief: MainWorkBrief, ids: string[]) {
  const results: Result[] = []
  for (const id of ids) {
    const result = await currentResultIn(tx, brief, id)
    if (!result || !result.item.acceptanceCriteria.trim() || !result.assignment.environment) {
      throw new CoreError('VERIFICATION_REQUIRED', 'The current assignment, report, acceptance scope or environment is unavailable.')
    }
    results.push(result)
  }
  return results
}

function objectEnvironment(access: IntegrationAccess, result: Result, override?: string) {
  const environment = access.environments.find(row => override ? row.config.id === override : sameEnvironment(result.assignment.environment, row))
  if (!environment || !environment.config.permissions.includes('read')
    || environment.kind === 'remote' && !result.assignment.nodeId) throw denied()
  environment.authorize({ actorId: access.actor.actorId, instanceId: access.instanceId })
  return environment
}

function verificationRequest(brief: MainWorkBrief, result: Result, check: Check | ReviewSource, environment: ExecutionEnvironment,
  verificationId: string, environmentVersion: string) {
  const { assignment } = result
  return { operationId: digest(['verification', verificationId, check]), capability: 'work-verification',
    resource: environment.config.id, action: check.kind, workItemId: result.item.id, ticketId: result.basis.ticket.id,
    assignmentId: assignment.id, generation: assignment.generation,
    ...(brief.workspace ? { workspaceId: brief.workspace.workspaceId, projectId: brief.workspace.projectId } : {}),
    ...(environment.deviceId ? { deviceId: environment.deviceId } : {}),
    params: { version: result.version, check: digest(check), environment: environmentVersion } }
}

async function observe(access: IntegrationAccess, brief: MainWorkBrief, results: Result[], checks: Check[]) {
  const identity = { instanceId: access.instanceId, actorId: access.actor.actorId }
  const versions: ObjectVersion[] = []
  for (const result of results) {
    const environment = objectEnvironment(access, result)
    if (environment.kind === 'remote') await access.storage.transaction(access.instanceId, tx =>
      nodeResultEnvironment(tx, brief, result, new WorkerNodes(access.storage, access.instanceId, access.actor.actorId, access.environments)))
    if (!environment.inspectArtifact) throw denied()
    const fingerprint = await environmentEvidence(environment, identity)
    const files = []
    const paths = new Set([...result.report.artifacts.map(artifact => artifact.path),
      ...checks.flatMap(row => row.itemId === result.item.id && 'path' in row ? [row.path] : [])])
    if (!paths.size) throw new CoreError('VERIFICATION_REQUIRED', 'Attach the original source or measured candidate files to reproduce this check.')
    for (const path of paths) {
      safeRelative(path)
      const measured = await environment.inspectArtifact(identity, path)
      const recorded = result.report.artifacts.find(artifact => artifact.path === path)
      if (!measured.sha256 || measured.path !== path || recorded && (recorded.sha256 !== measured.sha256 || recorded.bytes !== measured.bytes)) {
        throw new CoreError('VERIFICATION_STALE', 'The measured file changed. Request a current candidate from its author.')
      }
      files.push({ path, bytes: measured.bytes, sha256: measured.sha256 })
    }
    const permissions = digest([environment.config.allowedActorIds, environment.config.permissions])
    versions.push({ itemId: result.item.id, version: result.version, environment: fingerprint, files, permissions })
  }
  return versions
}

async function executeCheck(access: IntegrationAccess, result: Result, check: Check, environment: ExecutionEnvironment,
  candidates?: Change[]) {
  const identity = { instanceId: access.instanceId, actorId: access.actor.actorId }
  if (environment.config.setup) throw new CoreError('VERIFICATION_REQUIRED', 'Use a reviewer environment that can reproduce checks without repeating setup.')
  const base = { itemId: result.item.id, kind: check.kind }
  const contributions = candidates?.filter(row => row.contributions.some(source => source.itemId === result.item.id))
  if ('path' in check) {
    const candidate = contributions?.find(row => row.path === check.path)
    if (candidate && (candidate.conflict || !candidate.after)) {
      throw new CoreError('VERIFICATION_REQUIRED', 'Resolve the conflict or select a readable candidate before checking it.')
    }
    const file = candidate?.after ? { text: new TextDecoder('utf8', { fatal: true }).decode(Buffer.from(candidate.after.data, 'base64')) }
      : await (await environment.prepare(identity)).invoke('read_file', { path: check.path })
    const text = typeof file.text === 'string' ? file.text : ''
    const passed = check.kind === 'structure' ? text.split('\n').some(line => line.trim() === check.expected) : text.includes(check.expected)
    return { ...base, passed, evidence: digest([check.path, text]) }
  }
  if (contributions?.some(row => row.conflict || row.contributions.some(source => source.itemId === result.item.id && !same(row.after, source.after)))) {
    throw new CoreError('VERIFICATION_REQUIRED', 'The Worker checkout differs from this merge. Reproduce the command on an exact candidate.')
  }
  const scope = await environment.prepare(identity)
  if (!environment.config.permissions.includes('command')) throw denied()
  const configured = environmentCommandNames(environment).includes(check.command)
  if (!configured && !environment.config.allowShell) throw new CoreError('VERIFICATION_REQUIRED', 'Choose a command enabled in the exact execution environment.')
  const observed = configured ? await scope.invoke('run_command', { name: check.command })
    : await scope.invoke('run_shell', { command: check.command })
  const exitCode = typeof observed.exitCode === 'number' ? observed.exitCode : null
  return { ...base, passed: exitCode === 0 && observed.cancelled !== true, exitCode,
    evidence: digest([check.command, exitCode, observed.stdout ?? null, observed.stderr ?? null]) }
}

async function independentReview(access: IntegrationAccess, prepared: Awaited<ReturnType<typeof prepareVerification>>,
  observations: Observation[]) {
  const { brief, results, checks, roles, sources, operations } = prepared
  const { sessions } = access
  if (!sessions || !roles) throw new CoreError('WORKER_NOT_ENABLED', 'An independent reviewer requires a Router and a separate native Worker session.')
  const routerSessionId = 'router-review-' + randomUUID(), sessionId = 'worker-review-' + randomUUID()
  const scope = results.map(result => ({ version: result.version, itemId: result.item.id, criteria: result.item.acceptanceCriteria,
    sources: result.report.artifacts.map(file => file.path), evidence: result.report.evidence }))
  let dispatched = false
  await sessions.run({ sessionId: routerSessionId, role: 'router', profile: roles.roles.router, phase: 'review',
    text: 'Delegate this exact independent review to a different Worker session with assign_reviewer. ' + JSON.stringify({ scope, checks }),
    usageScope: { workBriefId: brief.id }, stepBudget: 3,
    tools: [{ name: 'assign_reviewer', description: 'Dispatch the scoped independent reviewer once.', parameters: {},
      execute: async () => { dispatched = true; return sessionId } }] })
  if (!dispatched) throw new CoreError('VERIFICATION_REQUIRED', 'Router has not assigned the independent reviewer.')
  const inspected = new Set<string>()
  let decision: Verification['reviewer']
  await sessions.run({ sessionId, role: 'worker', profile: roles.roles.worker, phase: 'review',
    text: 'Independently inspect every candidate with review_file. Check the actual reproductions against the accepted criteria. Use conclude_review once. '
      + JSON.stringify({ scope, checks, observations }), usageScope: { workBriefId: brief.id }, stepBudget: 20,
    tools: [{ name: 'review_file', description: 'Read one exact versioned candidate and its current evidence.',
      parameters: { itemId: { type: 'string', required: true }, path: { type: 'string', required: true } },
      execute: async args => {
        const source = sources.find(row => row.result.item.id === args.itemId && row.path === args.path)
        if (!source) throw denied()
        const { environment, result, request, policyRevision, fingerprint } = source
        const identity = { instanceId: access.instanceId, actorId: access.actor.actorId }
        const observed = await operations.enforceConfigured(request, async () => {
          const bound = await environment.prepare(identity)
          return bound.invoke('read_file', { path: source.path })
        }, async (tx, _request, auth) => {
          await access.authorize(tx, brief)
          const current = await currentResultIn(tx, brief, result.item.id)
          if (current?.version !== result.version || auth.policyRevision !== policyRevision
            || await environmentEvidence(environment, identity) !== fingerprint) throw changed()
        })
        inspected.add(canonicalJson([args.itemId, args.path]))
        return JSON.stringify(observed)
      } }, { name: 'conclude_review', description: 'Give a version-specific decision and the reason after inspecting all candidate files.',
      parameters: { accepted: { type: 'boolean', required: true }, reason: { type: 'string', required: true } },
      execute: async args => {
        if (decision || typeof args.accepted !== 'boolean' || !scope.every(row => row.sources.length
          && row.sources.every(path => inspected.has(canonicalJson([row.itemId, path]))))) throw denied()
        identifier(args.reason, 'review reason')
        decision = { sessionId, routerSessionId, accepted: args.accepted, reason: args.reason, workerModel: roles.roles.worker.model.model }
        return 'Recorded.'
      } }] })
  if (!decision) throw new CoreError('VERIFICATION_REQUIRED', 'The reviewer did not inspect all candidates and provide a decision.')
  return decision
}

async function prepareVerification(access: IntegrationAccess, payload: Record<string, unknown>, verificationId?: string) {
  const { brief, results, checks, category, jointVersion, preview, repair } = await access.storage.transaction(access.instanceId, async tx => {
    const { brief, split } = await integrationBriefIn(tx, payload, access)
    const plan = await tx.get<JointPlan>('work-joint', brief.id)
    const ids = itemSelection(payload.itemIds, split.itemIds)
    const { checks, category } = assessChecks(payload.checks, payload.kind, ids)
    const results = await itemResults(tx, brief, ids)
    let jointVersion: string | undefined
    if (category === 'joint') {
      if (!plan || !plan.memberIds.every(id => ids.includes(id)) || plan.memberIds.length !== ids.length) throw denied()
      jointVersion = await jointVersionIn(tx, brief, plan)
      if (!jointVersion) throw new CoreError('VERIFICATION_REQUIRED', 'Wait for both branch reports and the joining Ticket.')
    }
    const preview = payload.previewId ? await previewIn(tx, payload, access) : undefined
    if (preview) {
      if (preview.preview.version !== payload.expectedVersion || !ids.every(id => preview.preview.items.some(item => item.id === id))) throw changed()
      await currentPlan(tx, access, brief, split, preview.preview)
    }
    const nodeWritten = payload.phase === 'written' && !!brief.workerNode && !preview
    if (nodeWritten && (category !== 'joint' || results.some(row => !row.assignment.nodeId || row.assignment.environment?.kind !== 'remote'))) {
      throw new CoreError('VERIFICATION_REQUIRED', 'Check the exact reported combination on its authorized Worker nodes.')
    }
    if (payload.phase === 'written' && !preview && !nodeWritten || payload.phase !== 'candidate' && payload.phase !== 'written') {
      throw new CoreError('VERIFICATION_REQUIRED', 'Choose a candidate or the exact written combination to validate.')
    }
    if (category === 'repair' && !preview) throw denied()
    const repair = category === 'repair' && preview ? await repairEvidenceIn(tx, access, payload, preview, ids) : undefined
    return { brief, results, checks, category, jointVersion, preview, repair }
  })
  const id = verificationId ?? digest(['work-verify', brief.id, payload.commandId])
  const identity = { instanceId: access.instanceId, actorId: access.actor.actorId }
  const roots: Verification['roots'] = []
  if (preview && payload.phase === 'written') {
    if (!repair && preview.changes.some(row => preview.receipts.get(row.id)?.state !== 'written')) {
      throw new CoreError('WORKTREE_INCOMPLETE', 'Verify every selected write and resolve pending effects before integration testing.')
    }
    for (const target of repair?.targets ?? preview.preview.targets) {
      const baselineId = target.baselineId
      const world = access.environments.find(row => row.kind === 'local' && row.config.id === target.environmentId
        && row.config.root === target.source.root)
      if (!world) throw denied()
      const environment = await environmentEvidence(world, identity, true)
      roots.push({ baselineId, environment, paths: target.paths, version: await targetVersion(target.source.root, target.paths) })
    }
  } else if (preview) await checkVersions(preview)
  const objects = await observe(access, brief, results, checks)
  let nodes: NodeResultRoot[] | undefined
  if (brief.workerNode && category === 'joint' && !preview && payload.phase === 'written') {
    const join = await access.storage.transaction(access.instanceId, async tx => {
      const plan = await tx.get<JointPlan>('work-joint', brief.id)
      if (!plan) throw denied()
      return (await itemResults(tx, brief, [plan.joinId]))[0]!
    })
    const all = [...results, join]
    const measured = [...objects, ...await observe(access, brief, [join], [])]
    nodes = all.map((result, index) => ({ itemId: result.item.id, ticketId: result.basis.ticket.id,
      nodeId: result.assignment.nodeId!, assignmentId: result.assignment.id, generation: result.assignment.generation,
      location: result.assignment.environment!, environment: measured[index]!.environment, files: measured[index]!.files }))
    if (nodes.some(row => !row.nodeId || row.nodeId !== join.assignment.nodeId || row.location.kind !== 'remote'
      || !row.files.length || row.environment !== measured[0]!.environment)) throw denied()
  }
  const operations = new OperationPolicy(access.storage, access.instanceId)
  const grants: VerificationGrant[] = []
  const tasks = []
  for (const check of checks) {
    const result = results.find(row => row.item.id === check.itemId)!
    const change = preview?.changes.find(row => row.contributions.some(source => source.itemId === result.item.id))
    const target = payload.phase === 'written' && change ? preview?.preview.targets.find(row => row.baselineId === change.baselineId) : undefined
    if (payload.phase === 'written' && !target && !nodes) throw changed()
    const environment = objectEnvironment(access, result, target?.environmentId)
    const fingerprint = target ? roots.find(row => row.baselineId === target.baselineId)?.environment
      : objects.find(row => row.itemId === check.itemId)?.environment
    if (!fingerprint || environment.config.setup || 'command' in check && !environment.config.permissions.includes('command')) throw denied()
    const request = verificationRequest(brief, result, check, environment, id, fingerprint)
    const auth = await operations.authorize(request)
    if (auth.configured && auth.decision === 'deny') throw denied()
    grants.push({ request, configured: auth.configured, policyRevision: auth.policyRevision })
    tasks.push({ result, check, environment, request, fingerprint, policyRevision: auth.policyRevision })
  }
  const roles = category === 'refactor' ? await access.roles() : undefined
  const sources = []
  if (roles) {
    for (const result of results) {
      const environment = objectEnvironment(access, result)
      const fingerprint = objects.find(row => row.itemId === result.item.id)!.environment
      for (const { path } of result.report.artifacts) {
        const request = verificationRequest(brief, result, { kind: 'source', path, itemId: result.item.id }, environment, id, fingerprint)
        const auth = await operations.authorize(request)
        if (auth.configured && auth.decision === 'deny') throw denied()
        grants.push({ request, configured: auth.configured, policyRevision: auth.policyRevision })
        sources.push({ result, environment, path, request, policyRevision: auth.policyRevision, fingerprint })
      }
    }
  }
  const evidenceVersion = digest([brief.authorization, category, payload.phase, checks, objects, jointVersion ?? null, roots,
    grants.map(({ request, configured, policyRevision }) => [request.resource, configured, policyRevision]),
    roles ? [roles.revision, roles.roles.router, roles.roles.worker] : null,
    preview?.preview.version ?? null, ...(nodes ? [nodes] : []), ...(repair ? [repair.evidence] : [])])
  return { id, brief, results, checks, category, jointVersion, preview, roots, objects, evidenceVersion, grants, tasks, operations, roles, sources,
    ...(nodes ? { nodes } : {}), ...(repair ? { repair: repair.evidence } : {}) }
}

export async function revalidateCandidate(access: IntegrationAccess, payload: Record<string, unknown>, record: Verification, chosen: Change[]) {
  const items = record.objects.map(row => row.itemId)
  if (record.kind === 'joint' || !record.observations?.length || record.observations.some(row => !row.passed || !row.evidence)
    || chosen.some(row => row.contributions.some(source => !items.includes(source.itemId)
      || !record.checks.some(check => check.itemId === source.itemId && (!('path' in check) || check.path === row.path))))) {
    throw new CoreError('VERIFICATION_REQUIRED', 'Check every selected contributor and candidate file before automatic writeback.')
  }
  const current = await prepareVerification(access, { ...payload, kind: record.kind, checks: record.checks,
    ...(record.previewId ? { previewId: record.previewId, expectedVersion: record.previewVersion } : {}),
    phase: 'candidate', itemIds: items }, record.id)
  if (current.evidenceVersion !== record.evidenceVersion) throw changed()
}

function cause(prior: Verification, next: Awaited<ReturnType<typeof prepareVerification>>) {
  if (!prior.passed || !prior.observations?.length || !prior.evidenceVersion) return 'evidence-missing-or-failed'
  if (digest(next.checks) !== digest(prior.checks)) return 'criteria-changed'
  if (next.objects.some((row, index) => row.environment !== prior.objects[index]?.environment
    || row.permissions !== prior.objects[index]?.permissions)
    || next.roots.some((root, index) => root.environment !== prior.roots?.[index]?.environment)
    || next.grants.some((grant, index) => grant.policyRevision !== prior.grants?.[index]?.policyRevision)) return 'environment-or-grant-changed'
  if (digest(next.roots) !== digest(prior.roots)) return 'written-version-changed'
  return 'candidate-or-direction-changed'
}

async function verify(access: IntegrationAccess, payload: Record<string, unknown>) {
  const prepared = await prepareVerification(access, payload)
  const { id, brief, category, results, evidenceVersion, operations } = prepared
  const command = digest(payload)
  const cache = 'latest:' + digest([brief.id, category, payload.phase, results.map(result => result.item.id).sort()])
  const claimKey = 'claim:' + id
  const owner = randomUUID()
  const reservation = await commandTransaction(access.storage, access.instanceId, async tx => {
    const existing = await tx.get<Verification>('work-verification', id)
    const claim = await tx.get<VerificationClaim>('work-verification', claimKey)
    if (existing && existing.command !== command || claim && claim.command !== command) {
      throw new CoreError('IDENTITY_CONFLICT', 'This verification command is bound to another scope.')
    }
    if (existing) {
      if (existing.evidenceVersion !== evidenceVersion) throw changed()
      return { existing }
    }
    if (claim?.state === 'unknown') throw new CoreError('OPERATION_OUTCOME_UNKNOWN', 'Confirm the interrupted verification before starting a new check.')
    if (claim && claim.owner !== owner) throw new CoreError('OPERATION_IN_PROGRESS', 'This verification already started. Check its original receipt.')
    let needsApproval = false
    let approved = false
    for (const { request, policyRevision } of prepared.grants) {
      const auth = await operations.requestIn(tx, request)
      if (auth.policyRevision !== policyRevision) throw changed()
      if (auth.configured && auth.decision === 'deny') throw denied()
      needsApproval ||= auth.configured && auth.decision === 'confirm'
      approved ||= !!auth.approval
    }
    if (needsApproval) return { needsApproval }
    const key = await tx.get<string>('work-verification', cache)
    if (!claim) await tx.insert('work-verification', claimKey, { owner, command, state: 'running' } satisfies VerificationClaim)
    return { prior: key && !approved ? await tx.get<Verification>('work-verification', key) : undefined }
  })
  if (reservation.existing) return reservation.existing
  if (reservation.needsApproval) throw new CoreError('OPERATION_APPROVAL_REQUIRED', 'Review the exact checks, then retry the same verification.')
  try {
    return await finishVerification(access, payload, prepared, command, cache, reservation.prior)
  } catch (error) {
    await commandTransaction(access.storage, access.instanceId, async tx => {
      const claim = await tx.get<VerificationClaim>('work-verification', claimKey)
      if (claim?.owner === owner) await tx.replace('work-verification', claimKey, { ...claim, state: 'unknown' })
    }).catch(() => {})
    throw error
  }
}

async function finishVerification(access: IntegrationAccess, payload: Record<string, unknown>,
  prepared: Awaited<ReturnType<typeof prepareVerification>>, command: string, cache: string, prior: Verification | undefined) {
  const { id, brief, category, checks, objects, roots, evidenceVersion, jointVersion, preview, nodes, tasks, operations } = prepared
  const reusable = prior?.passed && prior.evidenceVersion === evidenceVersion && prior.observations?.length === checks.length
    && prior.observations.every(row => row.passed && !!row.evidence)
    && (category !== 'refactor' || prior.reviewer?.accepted && prior.reviewer.sessionId && prior.reviewer.routerSessionId)
  const observations: Observation[] = []
  let reviewer: Verification['reviewer']
  if (reusable) {
    observations.push(...prior.observations)
    reviewer = prior.reviewer
  } else {
    for (const { result, check, environment, request, fingerprint, policyRevision } of tasks) {
      const observed = await operations.enforceConfigured(request, () => executeCheck(access, result, check, environment,
        payload.phase === 'candidate' ? preview?.changes : undefined), async (tx, _scope, auth) => {
        await integrationBriefIn(tx, payload, access)
        const current = await currentResultIn(tx, brief, result.item.id)
        if (current?.version !== result.version || auth.policyRevision !== policyRevision
          || await environmentEvidence(environment, { actorId: access.actor.actorId, instanceId: access.instanceId }, 'command' in check) !== fingerprint) throw changed()
      })
      observations.push(observed)
    }
    if (category === 'refactor') reviewer = await independentReview(access, prepared, observations)
  }
  if ((await prepareVerification(access, payload)).evidenceVersion !== evidenceVersion) throw changed()
  const passed = observations.every(row => row.passed) && (category !== 'refactor' || reviewer?.accepted === true)
  const record: Verification = { id, workBriefId: brief.id, command, kind: category, phase: payload.phase as Verification['phase'],
    checks, objects, grants: prepared.grants, roots, observations, passed, evidenceVersion, createdAt: Date.now(), ...(reviewer ? { reviewer } : {}),
    ...(prepared.repair ? { repair: prepared.repair } : {}),
    ...(nodes ? { nodes } : {}),
    ...(preview ? { previewId: preview.preview.id, previewVersion: preview.preview.version } : {}),
    ...(jointVersion ? { jointVersion } : {}), ...(reusable ? { reusedFrom: prior.id } : prior ? { replaced: prior.id, reason: cause(prior, prepared) } : {}) }
  return commandTransaction(access.storage, access.instanceId, async tx => {
    const { brief } = await integrationBriefIn(tx, payload, access)
    const current = await itemResults(tx, brief, objects.map(row => row.itemId))
    if (current.some((result, index) => result.version !== objects[index]?.version)) throw changed()
    const existing = await tx.get<Verification>('work-verification', id)
    if (existing) {
      if (existing.command !== command || existing.evidenceVersion !== evidenceVersion) throw changed()
      return existing
    }
    await tx.insert('work-verification', id, record)
    await tx.remove('work-verification', 'claim:' + id)
    if (preview && prepared.repair) {
      const key = 'repair:' + preview.preview.id
      if (!await tx.replace('work-verification', key, id)) await tx.insert('work-verification', key, id)
    }
    if (preview && payload.phase === 'candidate') {
      const key = 'preview:' + preview.preview.id
      if (!await tx.replace('work-verification', key, id)) await tx.insert('work-verification', key, id)
    }
    if (!await tx.replace('work-verification', cache, id)) await tx.insert('work-verification', cache, id)
    if (category === 'joint') {
      const plan = await tx.get<JointPlan>('work-joint', brief.id)
      if (!plan || await jointVersionIn(tx, brief, plan) !== jointVersion) throw changed()
      if (plan.release?.reviewId !== id) {
        const { release: _release, ...pending } = plan
        await tx.replace('work-joint', brief.id, pending)
      }
    }
    return record
  })
}

export async function dispatchVerification(access: IntegrationAccess, endpoint: VerificationEndpoint, payload: Record<string, unknown>) {
  if (endpoint !== 'work-verify-read') identifier(payload.commandId, 'commandId')
  if (endpoint === 'work-verify') return verify(access, payload)
  identifier(payload.verificationId, 'verificationId')
  const record = await access.storage.transaction(access.instanceId, async tx => {
    const { brief } = await integrationBriefIn(tx, payload, access)
    const verification = await tx.get<Verification>('work-verification', payload.verificationId as string)
    if (!verification || verification.workBriefId !== brief.id) throw denied()
    return verification
  })
  if (endpoint === 'work-verify-read') return record
  if (record.phase !== 'written' || record.kind !== 'joint' || !record.passed || !record.jointVersion || !record.previewId && !record.nodes?.length
    || payload.expectedVersion !== record.evidenceVersion) throw new CoreError('VERIFICATION_REQUIRED', 'Approve a passing check of the current written combination.')
  const inputs = { ...payload, kind: record.kind, itemIds: record.objects.map(row => row.itemId), checks: record.checks,
    previewId: record.previewId, expectedVersion: record.previewVersion, phase: record.phase }
  const checked = await prepareVerification(access, inputs, record.id)
  if (checked.evidenceVersion !== record.evidenceVersion) throw changed()
  return commandTransaction(access.storage, access.instanceId, async tx => {
    const { brief } = await integrationBriefIn(tx, payload, access)
    const plan = await tx.get<JointPlan>('work-joint', brief.id)
    const join = plan && await currentResultIn(tx, brief, plan.joinId)
    if (!plan || !join || !record.jointVersion || await jointVersionIn(tx, brief, plan) !== record.jointVersion) throw changed()
    const cache = 'latest:' + digest([brief.id, record.kind, record.phase, inputs.itemIds.sort()])
    if (await tx.get<string>('work-verification', cache) !== record.id) throw changed()
    const audience = digest(triggerDeliveryTarget(join.basis.trigger))
    const release = { reviewId: record.id, approvalId: payload.commandId as string, version: record.jointVersion, audience, roots: record.roots,
      ...(record.nodes ? { nodes: record.nodes } : {}) }
    if (plan.release && plan.release.reviewId !== record.id) throw changed()
    if (!plan.release) await tx.replace('work-joint', brief.id, { ...plan, release })
    return { status: 'approved', ticketId: join.basis.ticket.id, ...plan.release ?? release }
  })
}
