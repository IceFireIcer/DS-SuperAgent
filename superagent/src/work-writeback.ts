import { commandTransaction } from './commands.js'
import type { Deliveries } from './deliveries.js'
import type { ExecutionEnvironment } from './environment.js'
import type { NativeSessions } from './native-sessions.js'
import type { RoleConfigView } from './config.js'
import { CoreError, identifier, type DesktopSource } from './model.js'
import { operationFingerprint } from './operation-approval.js'
import { OperationPolicy, type OperationRequest } from './operation-policy.js'
import { listOperationsIn, observeOperationIn, readOperationIn } from './operation-receipts.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief, MainWorkItem, MainWorkSplit } from './work-delegation.js'
import type { MainRunResult, MainSessionLink } from './main-conversation.js'
import { currentResultIn, targetVersion, type JointPlan } from './work-integration.js'
import { changed, checkBudget, content, digest, git, gitVersion, inherited, readContent, replaceContent,
  repository, safeRelative, same, version, type Content } from './worktree-files.js'
import { loadContent, storeContent } from './worktree-storage.js'
import type { ProductWorktrees, WorktreeBaseline, WorktreeCheckout } from './worktree.js'
import { maxWorkCopyChanges } from './work-copy.js'
import { assertUnoccupiedIn } from './resource-coordination.js'
import { revalidateCandidate, type Verification } from './work-verification.js'

const address = ['instanceId', 'conversationId', 'mainId', 'workBriefId']
const command = [...address, 'commandId']
export const integrationFields = {
  'work-integration-preview': [...command, 'itemIds'],
  'work-integration-read': [...address, 'previewId'],
  'work-integration-apply': [...command, 'previewId', 'expectedVersion', 'mode', 'selection', 'verificationId'],
  'work-integration-undo-preview': [...command, 'previewId', 'itemIds'],
  'work-integration-undo': [...command, 'previewId', 'expectedVersion', 'choice', 'selection'],
  'work-integration-publish': [...command, 'previewId', 'expectedVersion', 'baselineId', 'action', 'message', 'remote', 'branch'],
} as const
export type IntegrationEndpoint = keyof typeof integrationFields
export interface IntegrationAccess {
  instanceId: string
  storage: Storage
  deliveries: Pick<Deliveries, 'list'>
  actor: DesktopSource
  sessions: NativeSessions | undefined
  environments: ExecutionEnvironment[]
  worktrees: ProductWorktrees
  authorize(tx: AsyncTx, brief: MainWorkBrief): Promise<void>
  roles(): Promise<RoleConfigView>
  repair(commandId: string, brief: MainWorkBrief, conversationId: string, text: string): Promise<MainRunResult>
}

export interface Contribution {
  itemId: string
  version: string
  root: string
  path: string
  after: Content
}
export interface Change {
  id: string
  baselineId: string
  path: string
  inherited: Content
  before: Content
  after: Content
  contributions: Contribution[]
  conflict?: 'user' | 'workers'
  retain?: { after: Content; conflict?: 'user' | 'workers' }
}
export interface IntegrationTarget {
  baselineId: string
  environmentId: string
  source: Awaited<ReturnType<typeof repository>>
  index: string
  paths: string[]
  version: string
}
export interface IntegrationPreview {
  id: string
  workBriefId: string
  planRevision: number
  createdAt: number
  command: string
  version: string
  items: { id: string; version: string }[]
  targets: IntegrationTarget[]
  undo?: { originalId: string; direct: string[]; transitive: string[]; requested: string[]; effects: UndoEffect[] }
}
export interface UndoEffect {
  id: string
  itemId: string
  action: string
  state: string
  receipt?: string
  approvalId?: string
  requiredApproval?: 'high-risk'
  compensationReceipt?: string
  compensation: 'separate-approval' | 'verify-outcome' | 'unavailable' | 'compensated'
}
export interface RepairDelegation extends MainRunResult {
  workBriefId: string
}
export interface RepairEvidence {
  workBriefId: string
  messageId: string
  items: { itemId: string; version: string }[]
  files: { baselineId: string; path: string; sha256: string }[]
}
export interface PublishReceipt {
  operationId: string
  action: 'commit' | 'push'
  destination?: string
  commit: string
  result: string
  at: number
  command: string
}
export interface WriteReceipt {
  id: string
  path: string
  baselineId: string
  state: 'writing' | 'written' | 'unknown'
  before: ReturnType<typeof version>
  after: ReturnType<typeof version>
  commandId: string
  action: 'integrate' | 'undo'
  mode: 'review' | 'collaborative' | 'autonomous'
  approval: string
  appliedAt?: number
}

export const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'Open the original Main conversation with its active execution grants.')
export async function integrationBriefIn(tx: AsyncTx, request: Record<string, unknown>, access: IntegrationAccess) {
  for (const key of address) identifier(request[key], key)
  const { actor } = access
  const brief = await tx.get<MainWorkBrief>('work-brief', request.workBriefId as string)
  const link = brief && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
  if (!brief || brief.instanceId !== tx.instanceId || access.instanceId !== request.instanceId || brief.mainId !== request.mainId
    || !actor.allowedActorIds.includes(actor.actorId) || brief.authorization.actorId !== actor.actorId
    || brief.authorization.sourceInstanceId !== actor.sourceInstanceId || (link?.conversationId ?? 'main') !== request.conversationId
    || link && (link.sessionId !== brief.mainSessionId || link.mainId !== brief.mainId)) throw denied()
  await access.authorize(tx, brief)
  const split = await tx.get<MainWorkSplit>('work-split', brief.id)
  if (!split || split.workBriefId !== brief.id) throw denied()
  return { brief, split }
}

export function itemSelection(input: unknown, options: string[]) {
  if (!Array.isArray(input) || !input.length || input.some(id => typeof id !== 'string' || !options.includes(id))
    || new Set(input).size !== input.length) throw new CoreError('INVALID_INPUT', 'Choose distinct members of this accepted plan.')
  return [...input] as string[]
}

async function pushDestination(root: string, remote: string) {
  const denied = new CoreError('OPERATION_NOT_AUTHORIZED', 'Choose a configured remote with one push destination.')
  const urls = await git(root, ['remote', 'get-url', '--push', '--all', remote]).catch(() => { throw denied })
  const destination = urls.toString('utf8').replace(/\r?\n$/u, '')
  if (!destination || /[\r\n]/u.test(destination)) throw denied
  return destination
}

async function settlePublication(tx: AsyncTx, operation: OperationRequest, receipt: PublishReceipt) {
  const record = await readOperationIn(tx, receipt.operationId)
  if (!record || record.source !== 'policy' || !record.attempts || record.fingerprint !== operationFingerprint(operation)) {
    throw new CoreError('IDENTITY_CONFLICT', 'The Git result does not match the approved operation.')
  }
  await observeOperationIn(tx, record, { state: 'applied', externalReceipt: { kind: 'adapter', digest: digest(receipt) } })
}

async function publish(access: IntegrationAccess, data: Awaited<ReturnType<typeof previewIn>>, payload: Record<string, unknown>) {
  const { preview } = data
  identifier(payload.baselineId, 'baselineId')
  const target = preview.targets.find(row => row.baselineId === payload.baselineId)
  if (!target || preview.undo || payload.action !== 'commit' && payload.action !== 'push') {
    throw new CoreError('INVALID_INPUT', 'Choose one integrated repository and a local commit or remote push.')
  }
  const changes = data.changes.filter(change => change.baselineId === target.baselineId)
  const paths = changes.map(row => row.path).sort()
  if (!paths.length || changes.some(change => change.conflict || data.receipts.get(change.id)?.state !== 'written')) {
    throw new CoreError('WORKTREE_INCOMPLETE', 'Verify all writes for this repository before requesting a commit or push.')
  }
  const { root } = target.source
  const action = payload.action
  const operationId = digest([action, preview.id, preview.version, target.baselineId, payload.commandId])
  const commitKey = 'commit:' + preview.id + ':' + target.baselineId
  const key = action === 'commit' ? commitKey : 'push:' + operationId
  const { committed, prior } = await access.storage.transaction(access.instanceId, async tx => {
    await currentPlan(tx, access, data.brief, data.split, preview)
    const committed = await tx.get<PublishReceipt>('work-integration', commitKey)
    const prior = action === 'commit' ? committed : await tx.get<PublishReceipt>('work-integration', key)
    return { committed, prior }
  })
  const command = digest(payload)
  if (prior && (prior.command !== command || operationId !== prior.operationId || prior.action !== action)) {
    throw new CoreError('IDENTITY_CONFLICT', 'The publication already has a receipt for a different command.')
  }
  const expectedCommit = action === 'commit' ? target.source.commit : committed?.commit
  if (!expectedCommit) throw new CoreError('OPERATION_NOT_AUTHORIZED', 'Review and commit the selected files before requesting a push.')
  let destination: string | undefined
  let args: string[] = []
  if (!prior && action === 'commit') {
    identifier(payload.message, 'commit message')
    if (payload.remote !== undefined || payload.branch !== undefined || committed) {
      throw new CoreError('INVALID_INPUT', 'Request one local commit with a message for the approved files.')
    }
    // Git --only preserves unrelated staged entries, while a staged change on an approved path needs its own decision.
    if ((await git(root, ['diff', '--cached', '--name-only', '-z', '--', ...paths])).length) {
      throw new CoreError('WORKTREE_INDEX_CONFLICT', 'Resolve the existing staged edits on the selected paths before committing.')
    }
    const tracked = new Set((await git(root, ['ls-files', '-z', '--', ...paths])).toString('utf8').split('\0'))
    if (!paths.every(path => tracked.has(path))) throw new CoreError('WORKTREE_UNSUPPORTED', 'Stage new files independently before creating a local commit.')
    args = ['commit', '--only', '-m', payload.message, '--', ...paths]
  } else if (!prior) {
    identifier(payload.remote, 'configured remote'); identifier(payload.branch, 'remote branch')
    if (payload.message !== undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(payload.remote)
      || payload.branch !== target.source.branch || payload.branch === 'HEAD' || payload.branch.startsWith('-')) {
      throw new CoreError('OPERATION_NOT_AUTHORIZED', 'Select a named remote and the separately committed branch for push approval.')
    }
    destination = await pushDestination(root, payload.remote)
    args = ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', '--', destination, expectedCommit + ':refs/heads/' + payload.branch]
  }
  const binding = destination ? { destination: digest(destination) } : prior?.destination ? { destination: prior.destination } : {}
  const operation: OperationRequest = { operationId,
    action, capability: 'git', resource: target.environmentId, risk: 'high', workItemId: changes[0]!.contributions[0]!.itemId,
    params: { previewId: preview.id, version: preview.version, expectedCommit, paths, ...binding,
      message: payload.message ?? null, remote: payload.remote ?? null, branch: payload.branch ?? target.source.branch },
    ...(data.brief.workspace ? { workspaceId: data.brief.workspace.workspaceId, projectId: data.brief.workspace.projectId } : {}) }
  if (prior) {
    // Older hosts could persist a successful Git receipt before the policy transaction committed.
    await commandTransaction(access.storage, access.instanceId, tx => settlePublication(tx, operation, prior))
    return prior
  }
  const validate = async (tx: AsyncTx) => {
    const current = await previewIn(tx, payload, access)
    await currentPlan(tx, access, current.brief, current.split, current.preview)
    const actual = await repository(root)
    if (actual.identity !== target.source.identity || actual.repositoryId !== target.source.repositoryId
      || actual.adminId !== target.source.adminId || actual.branch !== target.source.branch || actual.commit !== expectedCommit) throw changed()
    if (action === 'commit' && await indexVersion(root) !== target.index) throw changed()
    for (const row of changes) {
      await assertUnoccupiedIn(tx, root, row.path)
      if (!same(await readContent(root, row.path), row.after)) throw changed()
    }
    if (destination && await pushDestination(root, payload.remote as string) !== destination) throw changed()
  }
  const operations = new OperationPolicy(access.storage, access.instanceId)
  return operations.execute(operation, async () => {
    await access.storage.transaction(access.instanceId, validate)
    const output = await git(root, args).catch(error => {
      if (action === 'push') throw new CoreError('WORK_COPY_GIT_FAILED', 'Check the remote push outcome before retrying.')
      throw error
    })
    const actual = await repository(root)
    if (action === 'commit' && actual.commit === expectedCommit || action === 'push' && actual.commit !== expectedCommit) throw changed()
    const receipt: PublishReceipt = { operationId, action, ...binding, commit: actual.commit, result: digest(output.toString('base64')), at: Date.now(), command }
    await commandTransaction(access.storage, access.instanceId, async tx => {
      const current = await tx.get<typeof receipt>('work-integration', key)
      if (current && digest(current) !== digest(receipt)) throw changed()
      await settlePublication(tx, operation, receipt)
      if (!current) await tx.insert('work-integration', key, receipt)
    })
    return receipt
  }, validate)
}

export async function indexVersion(root: string) {
  return digest((await git(root, ['ls-files', '--stage', '-z'])).toString('base64'))
}

async function workerChanges(baseline: WorktreeBaseline, checkout: WorktreeCheckout, result: NonNullable<Awaited<ReturnType<typeof currentResultIn>>>) {
  const root = checkout.creation!.path
  const facts = await repository(root)
  if (facts.identity !== checkout.identity?.identity || facts.repositoryId !== baseline.source.repositoryId
    || facts.adminId !== checkout.identity.adminId || facts.branch !== checkout.name || facts.commit !== baseline.source.commit) throw changed()
  const changes = await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', baseline.source.commit, '--'])
  const added = await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
  const selected = new Map(baseline.files.map(file => [file.path, file]))
  const paths = new Set([...Buffer.concat([changes, added]).toString('utf8').split('\0').filter(Boolean), ...selected.keys()])
  if (paths.size > maxWorkCopyChanges) throw new CoreError('WORKTREE_UNSUPPORTED', 'The change set exceeds the integration file budget.')
  const contributions: { inherited: Content; source: Contribution }[] = []
  for (const path of paths) {
    safeRelative(path)
    const file = selected.get(path)
    const start = file ? inherited(file) : (await gitVersion(root, path, baseline.source.commit)).file
    const after = await readContent(root, path)
    if (same(start, after)) continue
    const measured = result.report.artifacts.find(row => row.path === path)
    if (measured && (after?.sha256 !== measured.sha256 || Buffer.byteLength(after.data, 'base64') !== measured.bytes)) throw changed()
    contributions.push({ inherited: start, source: { itemId: result.item.id, version: result.version, root, path, after } })
    checkBudget(contributions.flatMap(row => [row.inherited, row.source.after]))
  }
  return contributions
}

// Bound the edit search to one contiguous range per side. Ambiguous overlapping changes stay with Main.
function edit(base: string[], next: string[]) {
  let first = 0
  while (first < base.length && first < next.length && base[first] === next[first]) first++
  let last = base.length, end = next.length
  while (last > first && end > first && base[last - 1] === next[end - 1]) { last--; end-- }
  return { first, last, replacement: next.slice(first, end) }
}

export function mergeFiles(base: Content, left: Content, right: Content): Content | undefined {
  if (same(left, right) || same(base, right)) return left
  if (same(base, left)) return right
  if (!base || !left || !right || base.executable !== left.executable || base.executable !== right.executable) return
  const decode = (value: NonNullable<Content>) => {
    const bytes = Buffer.from(value.data, 'base64')
    if (bytes.includes(0) || bytes.length > 1024 * 1024) return
    const text = bytes.toString('utf8')
    if (Buffer.compare(bytes, Buffer.from(text)) !== 0) return
    return text.split('\n')
  }
  const lines = decode(base), first = decode(left), second = decode(right)
  if (!lines || !first || !second) return
  const [a, b] = [edit(lines, first), edit(lines, second)].sort((x, y) => x.first - y.first)
  if (!a || !b || a.first === b.first || a.last > b.first) return
  const merged = [...lines.slice(0, a.first), ...a.replacement, ...lines.slice(a.last, b.first), ...b.replacement, ...lines.slice(b.last)]
  return content(Buffer.from(merged.join('\n')), base.executable)
}

function retainedChanges(changes: Change[]) {
  return changes.map(({ conflict, ...row }) => row.retain ? { ...row, ...row.retain } : { ...row, ...(conflict ? { conflict } : {}) })
}

export async function previewIn(tx: AsyncTx, payload: Record<string, unknown>, access: IntegrationAccess) {
  const { brief, split } = await integrationBriefIn(tx, payload, access)
  identifier(payload.previewId, 'previewId')
  const preview = await tx.get<IntegrationPreview>('work-integration', payload.previewId)
  if (!preview || preview.workBriefId !== brief.id || preview.id !== payload.previewId) throw denied()
  if (payload.expectedVersion !== undefined && payload.expectedVersion !== preview.version) throw changed()
  const changes = await loadContent<Change[]>(tx, preview.id)
  const receipts = new Map<string, WriteReceipt>()
  for (const change of changes) {
    const receipt = await tx.get<WriteReceipt>('work-integration', 'write:' + preview.id + ':' + change.id)
    if (receipt) receipts.set(change.id, receipt)
  }
  const recorded = preview.undo && await tx.get<string>('work-integration', 'undo-choice:' + preview.id)
  const repair = recorded === 'retain-repair' ? await tx.get<RepairDelegation>('work-integration', 'repair:' + preview.id) : undefined
  return { preview, changes: recorded === 'retain-repair' ? retainedChanges(changes) : changes, receipts, brief, split, repair, recorded }
}

function previewView({ preview, changes, receipts }: Pick<Awaited<ReturnType<typeof previewIn>>, 'preview' | 'changes' | 'receipts'>) {
  return { ...preview, changes: changes.map(row => ({ id: row.id, baselineId: row.baselineId, path: row.path,
    inherited: version(row.inherited), before: version(row.before), after: version(row.after),
    contributors: row.contributions.map(source => ({ itemId: source.itemId, version: source.version, file: version(source.after) })),
    overlap: row.contributions.length > 1, ...(row.conflict ? { conflict: row.conflict } : {}),
    ...(row.retain ? { retain: { ...row.retain, after: version(row.retain.after) } } : {}),
    ...(receipts.has(row.id) ? { receipt: receipts.get(row.id) } : {}) })) }
}

async function preview(access: IntegrationAccess, payload: Record<string, unknown>) {
  const { storage, instanceId } = access
  const id = digest(['integration-v1', payload.workBriefId, payload.commandId])
  const command = digest(payload)
  const prior = await storage.transaction(instanceId, async tx => {
    if (!await tx.get('work-integration', id)) return
    const stored = await previewIn(tx, { ...payload, previewId: id }, access)
    if (stored.preview.command !== command) throw new CoreError('IDENTITY_CONFLICT', 'A preview command cannot change its selection.')
    return previewView(stored)
  })
  if (prior) return prior
  const { split, brief, members } = await storage.transaction(instanceId, async tx => {
    const { brief, split } = await integrationBriefIn(tx, payload, access)
    if (!brief.isolation) throw new CoreError('WORKTREE_REQUIRED', 'Choose a plan with an isolated checkout for each contributor.')
    const joint = await tx.get<JointPlan>('work-joint', brief.id)
    const ids = itemSelection(payload.itemIds ?? joint?.memberIds ?? split.itemIds, split.itemIds)
    const members = []
    for (const itemId of ids) {
      const result = await currentResultIn(tx, brief, itemId)
      if (!result) throw new CoreError('WORKTREE_RESULT_PENDING', 'Wait for each selected Worker to submit the current result.')
      const { ref } = result.item
      const { byRef, baselineId: defaultId } = brief.isolation
      const baselineId = ref && byRef && Object.hasOwn(byRef, ref) ? byRef[ref]! : defaultId
      const baseline = await access.worktrees.validateIn(tx, baselineId)
      const checkout = await tx.get<WorktreeCheckout>('worktree-checkout', digest([baselineId, itemId]))
      if (checkout?.state !== 'ready' || !checkout.creation || checkout.environmentId !== result.assignment.environment?.id) throw changed()
      members.push({ baseline, checkout, result })
    }
    return { split, brief, members }
  })
  const changes = new Map<string, Change>()
  const targets = new Map<string, IntegrationTarget>()
  for (const { baseline, checkout, result } of members) {
    const source = await repository(baseline.source.root)
    if (source.identity !== baseline.source.identity || source.adminId !== baseline.source.adminId
      || source.repositoryId !== baseline.source.repositoryId) throw changed()
    let target = targets.get(baseline.id)
    if (!target) {
      if ([...targets.values()].some(row => row.source.identity === source.identity)) {
        throw new CoreError('WORKTREE_CHANGED', 'Contributors to one checkout must use one baseline.')
      }
      target = { baselineId: baseline.id, environmentId: baseline.environmentId, source,
        index: await indexVersion(source.root), paths: [], version: '' }
      targets.set(baseline.id, target)
    }
    for (const entry of await workerChanges(baseline, checkout, result)) {
      const { path, after } = entry.source
      const key = digest([baseline.id, path])
      const existing = changes.get(key)
      if (existing) {
        const joined = mergeFiles(existing.inherited, existing.after, after)
        if (joined === undefined) existing.conflict = 'workers'
        else existing.after = joined
        existing.contributions.push(entry.source)
      } else {
        const before = await readContent(source.root, path)
        changes.set(key, { id: key, baselineId: baseline.id, path, inherited: entry.inherited,
          before, after, contributions: [entry.source] })
        target.paths.push(path)
      }
    }
  }
  await storage.transaction(instanceId, async tx => {
    const previousPreviews = new Map<string, Preview>()
    for (const change of changes.values()) {
      let start = change.inherited
      const previousId = await tx.get<string>('work-integration', 'integrated:' + brief.id + ':' + change.id)
      if (previousId && change.contributions.length === 1) {
        const previous = previousPreviews.get(previousId) ?? await previewIn(tx, { ...payload, previewId: previousId }, access)
        previousPreviews.set(previousId, previous)
        const row = previous.changes.find(row => row.id === change.id)
        if (!previous.preview.undo && row?.contributions.length === 1 && previous.receipts.get(change.id)?.state === 'written'
          && row.contributions[0]?.itemId === change.contributions[0]?.itemId) start = row.contributions[0]!.after
      }
      const merged = mergeFiles(start, change.before, change.after)
      if (merged === undefined) change.conflict = 'user'
      else change.after = merged
    }
  })
  for (const row of targets.values()) {
    row.paths.sort()
    row.version = await targetVersion(row.source.root, row.paths)
  }
  const items = members.map(({ result }) => ({ id: result.item.id, version: result.version }))
  const data = [...changes.values()]
  const plan: IntegrationPreview = { id, workBriefId: brief.id, items, command, planRevision: split.revision ?? 1,
    targets: [...targets.values()], createdAt: Date.now(), version: digest([command, data, [...targets.values()], items]) }
  return savePreview(access, payload, plan, data)
}

async function savePreview(access: IntegrationAccess, payload: Record<string, unknown>, plan: IntegrationPreview, data: Change[]) {
  return commandTransaction(access.storage, access.instanceId, async tx => {
    const { brief, split } = await integrationBriefIn(tx, payload, access)
    await currentPlan(tx, access, brief, split, plan)
    const prior = await tx.get<IntegrationPreview>('work-integration', plan.id)
    if (prior && prior.command !== plan.command) throw new CoreError('IDENTITY_CONFLICT', 'The preview command was reused.')
    if (!prior) {
      await storeContent(tx, plan.id, data)
      await tx.insert('work-integration', plan.id, plan)
    }
    return previewView(await previewIn(tx, { ...payload, previewId: plan.id }, access))
  })
}

export async function currentPlan(tx: AsyncTx, access: IntegrationAccess, brief: MainWorkBrief, split: MainWorkSplit, plan: IntegrationPreview) {
  if ((split.revision ?? 1) !== plan.planRevision) throw changed()
  for (const item of plan.items) {
    if ((await currentResultIn(tx, brief, item.id))?.version !== item.version) throw changed()
  }
  for (const row of plan.targets) await access.worktrees.validateIn(tx, row.baselineId, row.environmentId)
}

type Preview = Awaited<ReturnType<typeof previewIn>>

export async function checkVersions(data: Preview, written = false) {
  for (const target of data.preview.targets) {
    const root = target.source.root
    if (digest(await repository(root)) !== digest(target.source) || await indexVersion(root) !== target.index) throw changed()
    for (const row of data.changes) {
      if (row.baselineId !== target.baselineId) continue
      const receipt = data.receipts.get(row.id)
      const actual = await readContent(root, row.path)
      if (receipt?.state === 'written') {
        if (!same(actual, row.after)) throw changed()
      } else if (written || !same(actual, row.before) && (!receipt || !same(actual, row.after))) throw changed()
      if (!data.preview.undo) {
        for (const contribution of row.contributions) {
          if (!same(await readContent(contribution.root, row.path), contribution.after)) throw changed()
        }
      }
    }
  }
}

async function applyChanges(access: IntegrationAccess, payload: Record<string, unknown>, data: Preview,
  selected: Change[], mode: WriteReceipt['mode']) {
  const operations = new OperationPolicy(access.storage, access.instanceId)
  const { preview } = data
  const commandId = payload.commandId as string
  const results = []
  for (const row of selected) {
    const target = preview.targets.find(target => target.baselineId === row.baselineId)!
    const { root } = target.source
    const key = 'write:' + preview.id + ':' + row.id
    const request: OperationRequest = {
      operationId: digest([preview.id, row.id, mode, preview.version]), capability: 'work-integration',
      action: preview.undo ? 'undo' : 'write', resource: target.environmentId, mode, risk: 'low',
      workItemId: row.contributions[0]!.itemId, params: { previewId: preview.id, version: preview.version, path: row.path,
        before: version(row.before), after: version(row.after) },
      ...(data.brief.workspace ? { workspaceId: data.brief.workspace.workspaceId, projectId: data.brief.workspace.projectId } : {}),
    }
    const initial = await access.storage.transaction(access.instanceId, async tx => {
      const latest = await previewIn(tx, payload, access)
      await currentPlan(tx, access, latest.brief, latest.split, latest.preview)
      return latest
    })
    await checkVersions(initial)
    const prior = initial.receipts.get(row.id)
    if (prior?.state === 'written') { results.push(prior); continue }
    const file = await readContent(root, row.path)
    const reconciled = prior && same(file, row.after)
    if (prior && !reconciled && !same(file, row.before)) throw changed()
    if (prior && prior.mode !== mode) throw new CoreError('IDENTITY_CONFLICT', 'Review the previous write outcome before switching modes.')
    const authorize = async (tx: AsyncTx) => {
      const { brief, split } = await integrationBriefIn(tx, payload, access)
      await currentPlan(tx, access, brief, split, preview)
      await assertUnoccupiedIn(tx, root, row.path)
      if (digest(await repository(root)) !== digest(target.source) || await indexVersion(root) !== target.index) throw changed()
    }
    if (!reconciled) {
      const authorizeWrite = async (tx: AsyncTx, approval: string) => {
        await authorize(tx)
        const latest = await tx.get<WriteReceipt>('work-integration', key)
        if (latest?.state === 'written' || (!prior && latest)) throw new CoreError('RESOURCE_CONFLICT', 'An earlier write needs reconciliation first.')
        const receipt: WriteReceipt = { id: row.id, path: row.path, baselineId: row.baselineId, state: 'writing',
          before: version(row.before), after: version(row.after), commandId, action: preview.undo ? 'undo' : 'integrate', mode, approval }
        if (latest) await tx.replace('work-integration', key, receipt)
        else await tx.insert('work-integration', key, receipt)
      }
      const write = async () => {
        await access.storage.transaction(access.instanceId, authorize)
        await replaceContent(root, row.path, row.before, row.after)
        if (!same(await readContent(root, row.path), row.after)) throw changed()
        return { path: row.path, written: version(row.after) }
      }
      const auth = await operations.authorize(request)
      if (mode === 'review' && !auth.configured) {
        await commandTransaction(access.storage, access.instanceId, tx => authorizeWrite(tx, 'main:' + commandId))
        await write()
      } else {
        await operations.execute(request, write, (tx, _request, authorization) => authorizeWrite(tx, authorization.approval?.id ?? authorization.policyRevision))
      }
    }
    const receipt = await commandTransaction(access.storage, access.instanceId, async tx => {
      const active = await tx.get<WriteReceipt>('work-integration', key)
      if (!active || !same(await readContent(root, row.path), row.after)) throw changed()
      const written: WriteReceipt = { ...active, state: 'written', appliedAt: active.appliedAt ?? Date.now() }
      await tx.replace('work-integration', key, written)
      const current = 'integrated:' + data.brief.id + ':' + row.id
      if (preview.undo) await tx.remove('work-integration', current)
      else if (!await tx.replace('work-integration', current, preview.id)) await tx.insert('work-integration', current, preview.id)
      return written
    })
    results.push(receipt)
  }
  return results
}

export function undoVersion(row: Change, before: Content, remove: ReadonlySet<string>) {
  let retained = row.before
  for (const contribution of row.contributions) {
    if (remove.has(contribution.itemId)) continue
    const merged = mergeFiles(row.inherited, retained, contribution.after)
    if (merged === undefined) return { after: before, conflict: 'workers' as const }
    retained = merged
  }
  const after = mergeFiles(row.after, before, retained)
  return after === undefined ? { after: before, conflict: 'user' as const } : { after }
}

export async function undoEffects(tx: AsyncTx, access: IntegrationAccess, affected: Set<string>) {
  const effects: UndoEffect[] = []
  const tickets = new Map<string, string>()
  for (const itemId of affected) {
    const link = await tx.get<{ ticketId: string }>('work-item-ticket', itemId)
    if (!link) throw changed()
    tickets.set(link.ticketId, itemId)
    for (const message of await access.deliveries.list(tx, link.ticketId)) {
      if (message.state !== 'sent' && message.state !== 'unknown') continue
      effects.push({ id: message.id, itemId, action: 'message', state: message.state,
        ...(message.state === 'sent' ? { receipt: message.platformReceipt?.messageId ?? message.effectId } : {}),
        compensation: message.state === 'unknown' ? 'verify-outcome' : 'unavailable' })
    }
  }
  const operations = await listOperationsIn(tx)
  for (const operation of operations) {
    const itemId = operation.ticketId ? tickets.get(operation.ticketId) : operation.request.workItemId
    const action = operation.request.action
    if (!itemId || !affected.has(itemId) || ['work-integration', 'work-verification'].includes(operation.request.capability)
      || operation.request.action === 'compensate') continue
    const receipt = operation.externalReceipt
    const settled = operations.find(other => other.request.action === 'compensate' && other.approvalId && other.state === 'applied'
      && other.request.resource === operation.operationId && other.request.workItemId === itemId && other.request.risk === 'high')
    const available = ['deploy', 'deploy-production', 'production-deploy', 'publish', 'release', 'publish-pr', 'commit', 'push'].includes(action)
    effects.push({ id: operation.operationId, itemId, action, state: operation.state,
      ...(operation.approvalId ? { approvalId: operation.approvalId } : {}),
      ...(available ? { requiredApproval: 'high-risk' as const } : {}),
      ...(settled?.externalReceipt?.kind === 'adapter' ? { compensationReceipt: settled.externalReceipt.digest } : {}),
      ...(receipt ? { receipt: receipt.kind === 'github' ? receipt.messageId : receipt.kind === 'adapter' ? receipt.digest : receipt.jobId } : {}),
      compensation: settled?.externalReceipt?.kind === 'adapter' ? 'compensated'
        : operation.state === 'unknown' || operation.state === 'running' ? 'verify-outcome'
        : operation.state === 'applied' && available ? 'separate-approval' : 'unavailable' })
  }
  return effects
}

async function undoPreview(access: IntegrationAccess, payload: Record<string, unknown>, data: Preview) {
  if (data.preview.undo) throw new CoreError('INVALID_INPUT', 'Choose an applied integration to preview its undo.')
  const requested = itemSelection(payload.itemIds ?? data.preview.items.map(item => item.id), data.preview.items.map(item => item.id))
  const dependents = await access.storage.transaction(access.instanceId, async tx => {
    const plan = []
    for (const id of data.split.itemIds) {
      const item = await tx.get<MainWorkItem>('work-item', id)
      if (!item) throw changed()
      plan.push(item)
    }
    return undoImpact(plan, requested)
  })
  const affected = new Set([...requested, ...dependents.direct, ...dependents.transitive])
  const deltas: Change[] = []
  const targets: IntegrationTarget[] = []
  for (const target of data.preview.targets) {
    const source = await repository(target.source.root)
    const paths = []
    for (const row of data.changes) {
      if (target.baselineId !== row.baselineId || data.receipts.get(row.id)?.state !== 'written'
        || !row.contributions.some(item => affected.has(item.itemId))) continue
      const before = await readContent(source.root, row.path)
      const cascade = undoVersion(row, before, affected)
      const retain = undoVersion(row, before, new Set(requested))
      deltas.push({ ...row, before, ...cascade, retain })
      paths.push(row.path)
    }
    if (paths.length) targets.push({ ...target, source, paths, index: await indexVersion(source.root), version: await targetVersion(source.root, paths) })
  }
  const effects = await access.storage.transaction(access.instanceId, tx => undoEffects(tx, access, affected))
  const undo = { originalId: data.preview.id, requested, ...dependents, effects }
  const id = digest(['undo', data.preview.id, payload.commandId])
  const plan: IntegrationPreview = { ...data.preview, id, undo, targets, planRevision: data.split.revision ?? 1,
    command: digest(payload), version: digest([id, targets, undo, deltas]), createdAt: Date.now() }
  const { expectedVersion: _version, ...input } = payload
  return savePreview(access, input, plan, deltas)
}

export function undoImpact(items: MainWorkItem[], requested: string[]) {
  const affected = new Set(requested)
  const direct: string[] = [], transitive: string[] = []
  for (;;) {
    const next = items.filter(item => !affected.has(item.id) && item.dependencies?.some(row => affected.has(row.workItemId)))
    if (!next.length) break
    const phase = direct.length ? transitive : direct
    for (const item of next) { phase.push(item.id); affected.add(item.id) }
  }
  return { direct, transitive }
}

async function delegateRepair(access: IntegrationAccess, data: Preview, conversationId: string) {
  if (data.repair) return data.repair
  const { id, undo } = data.preview
  const retained = [...undo!.direct, ...undo!.transitive]
  const result = await access.repair('repair-' + id, data.brief, conversationId,
    'Repair retained work items ' + retained.join(', ') + ' after undo ' + id + '. Recheck the resulting combination.')
  return commandTransaction(access.storage, access.instanceId, async tx => {
    const previous = await tx.get<RepairDelegation>('work-integration', 'repair:' + id)
    if (previous) return previous
    const key = digest([access.actor.sourceInstanceId, access.actor.actorId, 'main-work:' + result.messageId])
    const link = await tx.get<{ workBriefId: string }>('work-brief-command', key)
    const brief = link && await tx.get<MainWorkBrief>('work-brief', link.workBriefId)
    if (!brief) throw new CoreError('WORKTREE_RESULT_PENDING', 'Ask Main to delegate the retained work before checking the repaired combination.')
    if (brief.mainId !== data.brief.mainId || brief.mainMessageId !== result.messageId || brief.environmentId !== data.brief.environmentId
      || digest(brief.authorization) !== digest(data.brief.authorization)) throw denied()
    const repair: RepairDelegation = { ...result, workBriefId: brief.id }
    await tx.insert('work-integration', 'repair:' + id, repair)
    return repair
  })
}

export async function repairEvidenceIn(tx: AsyncTx, access: IntegrationAccess, payload: Record<string, unknown>, data: Preview, ids: string[]) {
  const { repair, preview: { undo } } = data
  if (!repair || !undo || payload.phase !== 'written') throw new CoreError('VERIFICATION_REQUIRED', 'Choose a completed repair of retained work.')
  const retained = [...undo.direct, ...undo.transitive]
  if (ids.length !== retained.length || retained.some(id => !ids.includes(id))) throw denied()
  const original = await previewIn(tx, { ...payload, previewId: undo.originalId, expectedVersion: undefined }, access)
  await currentPlan(tx, access, original.brief, original.split, original.preview)
  const targets = original.preview.targets.map(target => ({ ...target, paths: original.changes
    .filter(row => row.baselineId === target.baselineId && original.receipts.get(row.id)?.state === 'written').map(row => row.path) }))
  for (const row of data.changes) {
    const target = targets.find(target => target.baselineId === row.baselineId)
    if (!target || !target.paths.includes(row.path) || row.conflict) throw changed()
    if (row.contributions.some(source => undo.requested.includes(source.itemId))
      && (data.receipts.get(row.id)?.state !== 'written' || !same(await readContent(target.source.root, row.path), row.after))) throw changed()
  }
  const { brief, split } = await integrationBriefIn(tx, { ...payload, workBriefId: repair.workBriefId }, access)
  if (brief.mainMessageId !== repair.messageId || !split.itemIds.length) throw denied()
  const evidence: RepairEvidence = { workBriefId: brief.id, messageId: repair.messageId, items: [], files: [] }
  for (const itemId of split.itemIds) {
    const result = await currentResultIn(tx, brief, itemId)
    if (!result?.report.artifacts.length) throw new CoreError('VERIFICATION_REQUIRED', 'Wait for a current report with measured repair files.')
    const location = result.assignment.environment
    const target = targets.find(row => row.environmentId === location?.id && row.source.root === location.root)
    if (!target) throw denied()
    evidence.items.push({ itemId, version: result.version })
    for (const file of result.report.artifacts) {
      const actual = await readContent(target.source.root, file.path)
      if (actual?.sha256 !== file.sha256 || Buffer.byteLength(actual.data, 'base64') !== file.bytes) {
        throw new CoreError('VERIFICATION_STALE', 'The repaired file changed. Request a current report before rechecking.')
      }
      if (!target.paths.includes(file.path)) target.paths.push(file.path)
      evidence.files.push({ baselineId: target.baselineId, path: file.path, sha256: actual.sha256 })
    }
  }
  for (const target of targets) target.paths.sort()
  return { evidence, targets: targets.filter(row => row.paths.length) }
}

async function resolveConflict(access: IntegrationAccess, payload: Record<string, unknown>, data: Preview, row: Change) {
  const { sessions } = access
  if (!sessions || row.conflict !== 'workers' || !same(row.before, row.inherited)) return
  const target = data.preview.targets.find(target => row.baselineId === target.baselineId)!
  const operation: OperationRequest = { operationId: digest(['resolve-conflict', data.preview.id, row.id]),
    capability: 'work-integration', action: 'resolve-conflict', resource: target.environmentId, mode: 'autonomous',
    workItemId: row.contributions[0]!.itemId, params: { path: row.path, version: data.preview.version },
    ...(data.brief.workspace ? { workspaceId: data.brief.workspace.workspaceId, projectId: data.brief.workspace.projectId } : {}) }
  const decode = (file: Content) => {
    if (!file) return null
    if (file.data.length > 64000) throw new CoreError('WORKTREE_UNSUPPORTED', 'Review this large conflict with Main.')
    return new TextDecoder('utf8', { fatal: true }).decode(Buffer.from(file.data, 'base64'))
  }
  const operations = new OperationPolicy(access.storage, access.instanceId)
  const key = 'conflict:' + operation.operationId
  const prior = await access.storage.transaction(access.instanceId, tx => tx.get<{ id: string; version: string }>('work-integration', key))
  if (prior) return prior
  return operations.execute(operation, async () => {
    const roles = await access.roles()
    const sessionId = 'worker-integration-' + operation.operationId
    let resolution: Content | undefined
    await sessions.run({ sessionId, role: 'worker', phase: 'integration', profile: roles.roles.worker,
      text: 'Resolve only the ordinary Worker conflict below. Preserve the original intent and all compatible edits. Submit a complete replacement using resolve_file. '
        + JSON.stringify({ path: row.path, acceptance: data.brief.acceptanceCriteria, original: decode(row.inherited),
          contributions: row.contributions.map(source => ({ item: source.itemId, text: decode(source.after) })) }),
      usageScope: { workBriefId: data.brief.id }, stepBudget: 3,
      tools: [{ name: 'resolve_file', description: 'Propose a merged version for independent verification. This does not write the user directory.',
        parameters: { text: { type: 'string', required: true } }, execute: async args => {
          if (resolution || typeof args.text !== 'string' || Buffer.byteLength(args.text) > 65536) throw denied()
          resolution = content(Buffer.from(args.text), row.before?.executable ?? false)
          return 'Recorded.'
        } }] })
    if (!resolution) throw new CoreError('VERIFICATION_REQUIRED', 'Review the unresolved conflict with Main.')
    const { conflict: _conflict, ...base } = row
    const changes = data.changes.map(change => change.id === row.id ? { ...base, after: resolution! } : change)
    const plan = { ...data.preview, id: digest([key, sessionId]), version: digest([data.preview.version, row.id, resolution]),
      command: digest(payload), createdAt: Date.now() }
    const { expectedVersion: _version, ...request } = payload
    await savePreview(access, request, plan, changes)
    const proposal = { id: plan.id, version: plan.version, sessionId, path: row.path, status: 'awaiting-verification' }
    await commandTransaction(access.storage, access.instanceId, async tx => {
      if (!await tx.get('work-integration', key)) await tx.insert('work-integration', key, proposal)
    })
    return proposal
  }, async tx => {
    const latest = await previewIn(tx, payload, access)
    await currentPlan(tx, access, latest.brief, latest.split, latest.preview)
    await checkVersions(latest)
  })
}

export async function dispatchIntegration(access: IntegrationAccess, endpoint: IntegrationEndpoint, payload: Record<string, unknown>) {
  if (payload.instanceId !== access.instanceId) throw denied()
  if (endpoint !== 'work-integration-read') identifier(payload.commandId, 'commandId')
  if (endpoint === 'work-integration-preview') return preview(access, payload)
  let data = await access.storage.transaction(access.instanceId, tx => previewIn(tx, payload, access))
  if (endpoint === 'work-integration-read') {
    if (!data.repair) return previewView(data)
    const verificationId = await access.storage.transaction(access.instanceId, tx =>
      tx.get<string>('work-verification', 'repair:' + data.preview.id))
    return { ...previewView(data), repair: { ...data.repair, ...(verificationId ? { verificationId } : {}) } }
  }
  if (endpoint === 'work-integration-undo-preview') return undoPreview(access, payload, data)
  if (payload.expectedVersion !== data.preview.version) throw changed()
  if (endpoint === 'work-integration-publish') return publish(access, data, payload)
  if (endpoint === 'work-integration-undo' && payload.choice === 'cancel') {
    return { state: 'cancelled', previewId: data.preview.id }
  }
  const undo = data.preview.undo
  if (endpoint === 'work-integration-undo' && (!undo || !['cascade', 'retain-repair'].includes(String(payload.choice)))
    || undo && endpoint !== 'work-integration-undo') throw new CoreError('INVALID_INPUT', 'Select a current undo preview and choose its scope.')
  if (undo && payload.choice === 'retain-repair') {
    data = { ...data, changes: retainedChanges(data.changes) }
  }
  const mode = undo ? 'review' : payload.mode
  if (mode !== 'review' && mode !== 'collaborative' && mode !== 'autonomous') throw new CoreError('INVALID_INPUT', 'Choose a current integration mode.')
  if (mode === 'autonomous') {
    const conflict = data.changes.find(row => row.conflict === 'workers')
    if (conflict) {
      const proposal = await resolveConflict(access, payload, data, conflict)
      if (proposal) return proposal
    }
  }
  const eligible = data.changes.filter(row => !row.conflict && (!undo || payload.choice === 'cascade'
    || row.contributions.some(item => undo.requested.includes(item.itemId))))
  if (!eligible.length) return { status: 'waiting-main', reason: 'Review unresolved user edits or missing contributions.', previewId: data.preview.id }
  const selected = itemSelection(payload.selection ?? (mode === 'review' ? undefined : eligible.map(item => item.id)), eligible.map(item => item.id))
  const chosen = eligible.filter(change => selected.includes(change.id))
  // A repaired file may legitimately differ from the undo snapshot. Replaying a completed choice only reads its receipts.
  const replay = undo && data.recorded === payload.choice && eligible.every(row => data.receipts.get(row.id)?.state === 'written')
  if (!undo) {
    const prior = await access.storage.transaction(access.instanceId, async tx => {
      const id = await tx.get<string>('work-verification', 'preview:' + data.preview.id)
      return id && await tx.get<Verification>('work-verification', id)
    })
    if (prior && (!prior.passed || prior.previewVersion !== data.preview.version || prior.phase !== 'candidate')
      || mode !== 'review' && !prior || payload.verificationId && (!prior || payload.verificationId !== prior.id)) {
      throw new CoreError('VERIFICATION_REQUIRED', 'Review the failed or missing candidate checks with Main before writing these files.')
    }
    if (prior && mode !== 'review') await revalidateCandidate(access, payload, prior, chosen)
  } else {
    if (!replay) await checkVersions(data)
    await commandTransaction(access.storage, access.instanceId, async tx => {
      const { brief, split } = await integrationBriefIn(tx, payload, access)
      await currentPlan(tx, access, brief, split, data.preview)
      const key = 'undo-choice:' + data.preview.id
      const current = await tx.get<string>('work-integration', key)
      if (current && current !== payload.choice) throw changed()
      if (!current) await tx.insert('work-integration', key, payload.choice)
    })
  }
  const receipts = replay ? chosen.map(row => data.receipts.get(row.id)!) : await applyChanges(access, payload, data, chosen, mode)
  const waiting = data.changes.filter(row => row.conflict).map(row => ({ path: row.path, reason: row.conflict }))
  const repair = undo && payload.choice === 'retain-repair' && [...undo.direct, ...undo.transitive].length && !waiting.length
    && eligible.every(row => selected.includes(row.id) || data.receipts.get(row.id)?.state === 'written')
    ? await delegateRepair(access, data, payload.conversationId as string)
    : undefined
  return { previewId: data.preview.id, mode, receipts, waiting, ...(repair ? { repair } : {}), ...(undo ? { effects: undo.effects } : {}),
    status: waiting.length ? 'waiting-main' : 'awaiting-verification', commit: 'separate-approval', push: 'separate-approval' }
}
