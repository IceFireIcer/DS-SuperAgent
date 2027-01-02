import { skillResourcePath } from './skill-resources.js'
import type { SkillLibrary } from './skill-discovery.js'
import type { Attentions } from './attention.js'
import type { Assignment } from './execution.js'
import type { MainWorkBrief, MainWorkItem } from './work-delegation.js'
import type { WorkerProfile } from './worker-profiles.js'
import type { ProfileResume } from './work-inputs.js'
import type { builtinPlugins } from './builtin-plugin-settings.js'
import { CapabilityLifecycle } from './capability-lifecycle.js'
import { ExtensionInstallations, type ExtensionInstaller } from './extension-installation.js'
import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { authorizationRevision, matches, planCapabilities, policyOf, type Capability, type CapabilityGrant, type ScopeChange,
  type CapabilityRuntimeScope, type CapabilityScope, type CapabilityStatus, type Definition } from './capability-policy.js'
import type { RoleProfile } from './config.js'
import { CoreError, identifier, type Work } from './model.js'
import { worktreeScopeIn } from './worktree.js'
import type { CredentialResourceView, CredentialUse } from './resource-credentials.js'
import type { AsyncTx, Storage } from './storage.js'
import type { WorkRouterSessionState } from './work-delegation.js'
import { readWorkerMcpCatalog, validateMcpCapability, type WorkerMcpBinding, type WorkerMcpConfig } from './worker-mcp-tool.js'
import { selectedWorkerIn } from './worker-profiles.js'
import { mcpHistory } from './mcp-history.js'

export type { CapabilityRuntimeScope, CapabilityStatus } from './capability-policy.js'
export type CapabilityRuntime = Awaited<ReturnType<CapabilityLibrary['runtime']>>
export type PluginInventory = () => ReturnType<typeof builtinPlugins>

interface TurnRecord extends CapabilityScope {
  routerSessionId?: string
  generation?: string
  sessionId?: string
  phase?: string
  turnId: string
  recordedAt: number
  workspaceIds: readonly string[]
  projectIds: readonly string[]
  items: { id: string; version: string; loaded: boolean; reason?: CapabilityStatus['reason']; demand?: CapabilityStatus['demand'] }[]
}
interface Membership { projectIds?: string[]; environmentIds?: string[] }
type StoredCapability = Capability & { scopeChanges?: ScopeChange[] }
interface GrantSnapshot {
  grant: CapabilityGrant
  otherIds: Set<string>
}
type Receipt = { fingerprint: string; result: Capability | { id: string; deleted: true } }
type ExtensionReceipt = { fingerprint: string; result: ExtensionRequest }
function extensionRequestKey(id: string) { return 'extension-request:' + id }
async function extensionReceipt(tx: AsyncTx, id: string) {
  const receipt = await tx.get<ExtensionReceipt>('capability-command', extensionRequestKey(id))
  return receipt?.fingerprint === 'extension-request-record' ? receipt : undefined
}
const appFields = ['instanceId', 'id', 'expectedRevision', 'commandId'] as const
const reviewFields = [...appFields, 'reviewKey'] as const
const extensionRequestFields = ['instanceId', 'commandId', 'candidate', 'purpose', 'environment', 'permissions', 'requiresRestart'] as const
export const capabilityFields = {
  'capability-list': ['instanceId'],
  'capability-resolve': ['instanceId', 'scope'],
  'capability-preview': ['instanceId', 'change'],
  'capability-mcp-history': ['instanceId', 'id', 'workItemId', 'ticketId', 'host', 'limit', 'after'],
  'capability-save': [...appFields, 'name', 'definition'],
  'capability-delete': appFields,
  'capability-approve': [...reviewFields, 'approved'],
  'capability-bind': [...reviewFields, 'scope', 'enabled'],
  'capability-policy': [...reviewFields, 'policy', 'enabled'],
  'capability-select': [...reviewFields, 'workItemId', 'enabled'],
  'capability-request': extensionRequestFields,
  'capability-request-list': ['instanceId'],
  'capability-request-review': [...reviewFields, 'approved'],
  'capability-request-install': appFields,
  'capability-request-verify': appFields,
  'capability-request-enable': appFields,
  'capability-request-stage': [...appFields, 'stage', 'completed'],
} as const

export interface ExtensionRequest {
  work?: { mainId: string; workItemId: string; ticketId: string; actorId: string; attentionId: string; capabilityId: string; revision?: number }
  id: string
  instanceId: string
  revision: number
  candidate: { kind: 'skill' | 'mcp' | 'agent-plugin'; source: string; name: string; version: string; dependencies: string[] }
  purpose: string
  environment: string
  permissions: string[]
  requiresRestart: boolean | null
  decision: 'pending' | 'approved' | 'rejected'
  stages: { installation: 'blocked' | 'pending' | 'complete'; enablement: 'pending' | 'complete'; resourceGrant: 'pending' | 'complete'; actionGrant: 'pending' | 'complete' }
  blocker: string
  createdAt: number
  updatedAt: number
}

function extensionRequest(value: Record<string, unknown>, instanceId: string): ExtensionRequest {
  const candidate = checkedObject(value.candidate, ['kind', 'source', 'name', 'version', 'dependencies'], 'extension candidate')
  if (candidate.kind !== 'skill' && candidate.kind !== 'mcp' && candidate.kind !== 'agent-plugin') throw new CoreError('INVALID_INPUT', 'Choose a Skill, MCP or Agent plugin.')
  if (!Array.isArray(candidate.dependencies)) throw new CoreError('INVALID_INPUT', 'List the candidate dependencies.')
  const dependencies = identifiers(candidate.dependencies, 'extension dependency')
  if (!Array.isArray(value.permissions)) throw new CoreError('INVALID_INPUT', 'List the requested permissions.')
  const permissions = identifiers(value.permissions, 'extension permission')
  if (Buffer.byteLength([...dependencies, ...permissions].join(', ')) > 768) {
    throw new CoreError('INVALID_INPUT', 'Keep extension dependencies and permissions within 768 bytes for review.')
  }
  if (typeof value.requiresRestart !== 'boolean') throw new CoreError('INVALID_INPUT', 'Specify whether enabling the extension requires a restart.')
  const now = Date.now()
  return { id: randomUUID(), instanceId, revision: 1,
    candidate: { kind: candidate.kind, source: text(candidate.source, 'an extension source', 256),
      name: text(candidate.name, 'an extension name', 128), version: text(candidate.version, 'an extension version', 128), dependencies },
    purpose: text(value.purpose, 'an extension purpose', 4096), environment: text(value.environment, 'an execution environment', 512),
    permissions, requiresRestart: value.requiresRestart, decision: 'pending',
    stages: { installation: 'blocked', enablement: 'pending', resourceGrant: 'pending', actionGrant: 'pending' },
    blocker: candidate.kind === 'agent-plugin'
      ? 'Review this exact Profile bundle, then request installation through the public DSH plugin manager.'
      : 'A verified provider install and activation API for this capability is required. The DSH bundle installer accepts Profile bundles only.',
    createdAt: now, updatedAt: now }
}

const catalogLimit = 200
const bindingLimit = 64
type ReviewedAction = 'capability-bind' | 'capability-approve' | 'capability-policy' | 'capability-select'
type VisibleWork = Awaited<ReturnType<typeof import('./work-board.js').authorizedWorkIn>>[number]
type CapabilityWork = (tx: AsyncTx) => Promise<VisibleWork[]>
const reviewedActions = new Set(['capability-bind', 'capability-approve', 'capability-policy', 'capability-select', 'capability-request-review'])
const impactConflict = () => new CoreError('CAPABILITY_REVISION_CONFLICT', 'Access changed. Review the latest impact before confirming.')

function requestImpact(request: ExtensionRequest, approved: unknown) {
  if (request.work) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Answer this request on the original Main work card.')
  if (typeof approved !== 'boolean') throw new CoreError('INVALID_INPUT', 'Choose approval or rejection.')
  const reviewKey = createHash('sha256').update(canonicalJson([request, approved])).digest('hex')
  return { id: request.id, revision: request.revision, request, reviewKey, rows: [] }
}

function accessView(item: Capability, status: CapabilityStatus, restriction?: string) {
  const reason = restriction ?? status.reason
  return { approved: item.approved, enabled: status.enabled, bound: !!status.binding,
    discoverable: !restriction && status.discoverable, wouldLoad: !restriction && status.loaded,
    ...(reason ? { reason } : {}), ...(status.bundleId ? { bundleId: status.bundleId } : {}),
    ...(status.binding ? { binding: status.binding } : {}), ...(status.demand ? { demand: status.demand } : {}),
    ...(item.definition.kind === 'mcp' ? { credential: !!status.credential } : {}) }
}

function impactEffect(before: ReturnType<typeof accessView>, after: ReturnType<typeof accessView>) {
  if (before.discoverable !== after.discoverable) return after.discoverable ? 'added' : 'removed'
  if (before.wouldLoad !== after.wouldLoad) return after.wouldLoad ? 'loading' : 'unloading'
  if (after.reason === 'unknown') return 'unknown'
  return after.discoverable ? 'retained' : 'blocked'
}

function checkedObject(value: unknown, fields: readonly string[], label: string) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).some(key => !fields.includes(key))) throw new CoreError('INVALID_INPUT', `Invalid ${label} fields.`)
  return value as Record<string, unknown>
}

function text(value: unknown, label: string, limit: number) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > limit) {
    throw new CoreError('INVALID_INPUT', `Enter ${label} within the ${limit}-byte limit.`)
  }
  return value.trim()
}

function capabilityNameKey(name: string) {
  return name.trim().normalize('NFKC').toLowerCase()
}

function scopeOf(value: unknown, binding = true): CapabilityScope {
  const { role, workItemId, environmentId } = checkedObject(value, ['role', 'workItemId', 'environmentId'], 'capability scope')
  if (role !== 'main' && role !== 'router' && role !== 'worker') throw new CoreError('INVALID_INPUT', 'Choose Main, Router or Worker.')
  if (binding && role !== 'worker' && (workItemId !== undefined || environmentId !== undefined)) {
    throw new CoreError('INVALID_INPUT', 'Work and Environment selectors are only available for Worker.')
  }
  if (workItemId !== undefined) identifier(workItemId, 'workItemId')
  if (environmentId !== undefined) identifier(environmentId, 'environmentId')
  return { role, ...(workItemId === undefined ? {} : { workItemId }), ...(environmentId === undefined ? {} : { environmentId }) }
}

function identifiers(value: unknown, label: string) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 64 || new Set(value).size !== value.length) {
    throw new CoreError('INVALID_INPUT', `Choose up to 64 distinct ${label}.`)
  }
  for (const id of value) identifier(id, label)
  return [...value] as string[]
}

function runtimeScopeOf(value: unknown, trusted = false): CapabilityRuntimeScope {
  const fields = ['role', 'workItemId', 'environmentId', 'environmentKind', 'turnId', 'budgetTokens', 'requestedIds', 'query', 'workspaceIds', 'projectIds']
  if (trusted) fields.push('userSelectedIds', 'phase', 'generation', 'sessionId', 'routerSessionId')
  const input = checkedObject(value, fields, 'capability runtime scope')
  const { role, workItemId, environmentId, environmentKind, turnId, budgetTokens, query } = input
  const scope: CapabilityRuntimeScope = scopeOf({ role, workItemId, environmentId }, false)
  for (const key of ['phase', 'generation', 'sessionId', 'routerSessionId'] as const) {
    const field = input[key]
    if (field !== undefined) {
      identifier(field, key)
      scope[key] = field
    }
  }
  if (environmentKind !== undefined && environmentKind !== 'local' && environmentKind !== 'remote') {
    throw new CoreError('INVALID_INPUT', 'Choose a local or remote execution environment.')
  }
  if (environmentKind !== undefined) scope.environmentKind = environmentKind
  if (turnId !== undefined) {
    identifier(turnId, 'turnId')
    scope.turnId = turnId
  }
  if (budgetTokens !== undefined) {
    if (typeof budgetTokens !== 'number' || !Number.isSafeInteger(budgetTokens) || budgetTokens < 0) {
      throw new CoreError('INVALID_INPUT', 'Use a nonnegative capability token budget.')
    }
    scope.budgetTokens = budgetTokens
  }
  if (query !== undefined) {
    if (typeof query !== 'string') throw new CoreError('INVALID_INPUT', 'Enter a capability search query.')
    scope.query = query.slice(0, 16384)
  }
  if (input.userSelectedIds !== undefined) scope.userSelectedIds = identifiers(input.userSelectedIds, 'user-selected capability')
  if (input.requestedIds !== undefined) scope.requestedIds = identifiers(input.requestedIds, 'requested capability')
  if (input.workspaceIds !== undefined) scope.workspaceIds = identifiers(input.workspaceIds, 'workspace')
  if (input.projectIds !== undefined) scope.projectIds = identifiers(input.projectIds, 'project')
  return scope
}

function definitionOf(value: unknown): Definition {
  if (!value || typeof value !== 'object' || !('kind' in value)) throw new CoreError('INVALID_INPUT', 'Choose a capability kind.')
  if (value.kind === 'skill') {
    const { instructions, description, whenToUse, resources } = checkedObject(value,
      ['kind', 'instructions', 'description', 'whenToUse', 'resources'], 'skill')
    const definition: Extract<Definition, { kind: 'skill' }> = { kind: 'skill', instructions: text(instructions, 'skill instructions', 16384) }
    if (description !== undefined) definition.description = text(description, 'skill description', 512)
    if (whenToUse !== undefined) definition.whenToUse = text(whenToUse, 'skill use case', 512)
    if (resources !== undefined) {
      if (!resources || typeof resources !== 'object' || Array.isArray(resources) || Object.keys(resources).length > 64
        || Buffer.byteLength(JSON.stringify(resources)) > 262144) throw new CoreError('INVALID_INPUT', 'Provide up to 64 bounded skill resources.')
      definition.resources = Object.fromEntries(Object.entries(resources).map(([path, content]) => {
        if (typeof content !== 'string') throw new CoreError('INVALID_INPUT', 'Skill resources must contain text.')
        return [skillResourcePath(path), content]
      }))
    }
    return definition
  }
  if (value.kind === 'mcp') {
    const { tool } = checkedObject(value, ['kind', 'tool'], 'MCP capability')
    const { serverName, toolName, url, resourceId } = checkedObject(tool, ['serverName', 'toolName', 'url', 'resourceId'], 'MCP tool')
    if (typeof serverName !== 'string' || typeof toolName !== 'string' || typeof url !== 'string') {
      throw new CoreError('INVALID_INPUT', 'Enter the MCP server name, tool name and endpoint.')
    }
    identifier(resourceId, 'resourceId')
    const config = { serverName, toolName, url, resourceId }
    validateMcpCapability(config)
    if (new URL(url).search) throw new CoreError('INVALID_INPUT', 'Use a credential resource for authentication instead of URL parameters.')
    return { kind: 'mcp', tool: config }
  }
  if (value.kind === 'bundle') {
    const { members } = checkedObject(value, ['kind', 'members'], 'capability bundle')
    if (!Array.isArray(members) || !members.length || members.length > 16 || new Set(members).size !== members.length) {
      throw new CoreError('INVALID_INPUT', 'Choose up to 16 distinct bundle members.')
    }
    for (const member of members) identifier(member, 'member')
    return { kind: 'bundle', members }
  }
  throw new CoreError('INVALID_INPUT', 'Choose a skill, MCP tool or bundle.')
}

function mcpScope(scope: CapabilityScope) {
  return scope.role === 'worker' && scope.workItemId !== undefined && scope.environmentId !== undefined
}

function turnKey(scope: CapabilityScope) {
  return createHash('sha256').update(canonicalJson([scope.role, scope.workItemId ?? null])).digest('hex')
}

function authorizationVersion(status: CapabilityStatus, revisions: ReadonlyMap<string, number>) {
  // A bundle and a credential can both be revoked and re-granted without editing the member itself.
  return createHash('sha256').update(canonicalJson([revisions.get(status.id) ?? status.revision, status.binding ?? null, status.bundleId ?? null,
    status.bundleId ? revisions.get(status.bundleId) ?? status.bundleRevision ?? null : null, status.credential ?? null, status.policies])).digest('hex')
}

async function workScope(tx: AsyncTx, scope: CapabilityRuntimeScope) {
  if (!scope.workItemId) return scope
  const item = await tx.get<{ workBriefId: string }>('work-item', scope.workItemId)
  if (!item) return scope
  const brief = await tx.get<MainWorkBrief>('work-brief', item.workBriefId)
  const link = await tx.get<{ ticketId: string }>('work-item-ticket', scope.workItemId)
  // Dispatch starts before the Assignment. Resolve its checkout through the same verified Ticket as the Router.
  const dispatch = scope.role === 'router' && scope.phase === 'dispatch'
  const assignment = link && !dispatch ? await tx.get<Assignment>('assignment', link.ticketId) : undefined
  let environmentId = assignment?.environment?.id ?? brief?.environmentId
  if (brief?.isolation) {
    const ticket = link && await tx.get<Work['ticket']>('ticket', link.ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!trigger) throw new CoreError('WORKTREE_DENIED', 'The isolated work item has no accepted Ticket.')
    const { checkout } = await worktreeScopeIn(tx, brief, scope.workItemId, trigger)
    if (assignment && assignment.environment?.id !== checkout.environmentId) {
      throw new CoreError('WORKTREE_DENIED', 'The Worker no longer owns its isolated directory.')
    }
    environmentId = checkout.environmentId
  }
  if (scope.role === 'worker' && link && (scope.generation && scope.generation !== assignment?.generation || scope.sessionId && scope.sessionId !== assignment?.sessionId)) {
    throw new CoreError('STALE_ASSIGNMENT', 'The capability belongs to an earlier Worker generation.')
  }
  if ((scope.environmentId && environmentId && scope.environmentId !== environmentId)
    || (scope.environmentKind && assignment?.environment?.kind && scope.environmentKind !== assignment.environment.kind)) {
    throw new CoreError('ENVIRONMENT_DENIED', 'The work uses a different execution environment.')
  }
  return { ...scope, ...(environmentId ? { environmentId } : {}),
    ...(assignment?.environment?.kind ? { environmentKind: assignment.environment.kind } : {}),
    ...(scope.role === 'worker' && assignment?.generation ? { generation: assignment.generation } : {}),
    ...(scope.role === 'worker' && assignment?.sessionId ? { sessionId: assignment.sessionId } : {}),
    ...(brief?.workspace ? { workspaceIds: [brief.workspace.workspaceId], projectIds: [brief.workspace.projectId] } : {}) }
}

async function currentSession(tx: AsyncTx, turn: TurnRecord, context: CapabilityRuntimeScope) {
  if (turn.role === 'router' && turn.routerSessionId) {
    const state = await tx.get<WorkRouterSessionState>('work-router-state', turn.routerSessionId)
    return !!state && !state.pendingHandoffId && state.sessionId === turn.sessionId && String(state.generation) === turn.generation
  }
  return (!turn.generation || turn.generation === context.generation) && (!turn.sessionId || turn.sessionId === context.sessionId)
}

async function memberships(tx: AsyncTx, scope: CapabilityRuntimeScope) {
  const projectIds = new Set(scope.projectIds)
  const workspaceIds = new Set(scope.workspaceIds)
  // Older work has only a directory. All matching links may contribute restrictions.
  if (scope.environmentId && (!projectIds.size || !workspaceIds.size)) {
    const inferProjects = !projectIds.size
    let after: string | undefined = 'project-'
    while (after) {
      const page: { items: { id: string; value: Membership }[]; cursor?: string } =
        await tx.scan<Membership>('workspace-registry', { limit: 100, after })
      for (const { id, value } of page.items) {
        if (inferProjects && value.environmentIds?.includes(scope.environmentId)) projectIds.add(id)
        if (value.projectIds?.some(project => projectIds.has(project))) workspaceIds.add(id)
      }
      after = page.cursor
    }
  }
  return { workspaceIds: [...workspaceIds], projectIds: [...projectIds] }
}

export class CapabilityLibrary {
  private readonly installations: ExtensionInstallations
  constructor(private readonly storage: Storage, private readonly instanceId: string,
    private readonly assertHost: (tx: AsyncTx) => Promise<void>, private readonly credentials?: WorkerMcpBinding['credentials'],
    private readonly inventory?: PluginInventory, manager: () => ExtensionInstaller | undefined = () => undefined,
    private readonly visibleWork?: CapabilityWork) {
    this.installations = new ExtensionInstallations(storage, instanceId, assertHost, manager)
  }

  private async catalog(tx: AsyncTx) {
    const rows: StoredCapability[] = []
    let after: string | undefined
    do {
      const page = await tx.scan<StoredCapability>('capability-definition', { limit: 100, ...(after ? { after } : {}) })
      rows.push(...page.items.map(item => item.value))
      after = page.cursor
      if (rows.length > catalogLimit) throw new CoreError('CAPABILITY_BUDGET', 'The capability library exceeds its size limit.')
    } while (after)
    return rows
  }

  private async toolGrant(tx: AsyncTx, tool: WorkerMcpConfig, scope: CapabilityScope, previous?: GrantSnapshot) {
    if (!this.credentials || !mcpScope(scope)) return undefined
    const resource = await tx.get<CredentialResourceView>('resource-credential', tool.resourceId)
    if (resource?.status !== 'active' || resource.instanceId !== this.instanceId) return undefined
    const applies = (candidate: CredentialResourceView['grants'][number]) => candidate.purposes.includes('tool')
      && candidate.scope.sourceInstanceId === undefined && (candidate.scope.workItemId || candidate.scope.environmentId)
      && matches(candidate.scope, scope)
    const grant = resource.grants.find(applies)
    if (!grant) return
    const otherIds = new Set(resource.grants.filter(candidate => !applies(candidate)).map(candidate => candidate.id))
    let resourceRevision = resource.revision
    // Each grant addition or removal consumes one resource revision. Any unaccounted change may be a rotation.
    if (previous?.grant.grantId === grant.id) {
      const added = [...otherIds].filter(id => !previous.otherIds.has(id)).length
      const removed = [...previous.otherIds].filter(id => !otherIds.has(id)).length
      if (previous.grant.resourceRevision + added + removed === resource.revision) resourceRevision = previous.grant.resourceRevision
    }
    return { grant: { grantId: grant.id, resourceRevision }, otherIds }
  }

  private async plan(tx: AsyncTx, request: CapabilityRuntimeScope, previous?: ReadonlyMap<string, GrantSnapshot>, profile?: WorkerProfile,
    replacement?: StoredCapability[]) {
    const stored = replacement ?? await this.catalog(tx)
    const scope = await workScope(tx, request)
    const context = { ...scope, ...await memberships(tx, scope) }
    if (profile) context.userSelectedIds = stored.filter(({ id, definition }) =>
      definition.kind === 'skill' && profile.skills.includes(id) || definition.kind === 'mcp' && profile.mcp.includes(id)).map(item => item.id)
    const revisions = new Map<string, number>()
    const catalog = stored.map(({ scopeChanges = [], ...item }) => {
      revisions.set(item.id, authorizationRevision(item.revision, scopeChanges, context))
      return item
    })
    const grants = new Map<string, CapabilityGrant>()
    const snapshots = new Map<string, GrantSnapshot>()
    for (const item of catalog) {
      if (item.definition.kind !== 'mcp' || scope.environmentKind !== 'local') continue
      const snapshot = await this.toolGrant(tx, item.definition.tool, scope, previous?.get(item.id))
      if (snapshot) {
        grants.set(item.id, snapshot.grant)
        snapshots.set(item.id, snapshot)
      }
    }
    const plan = planCapabilities(catalog, context, grants)
    const versions = new Map(plan.statuses.map(status => [status.id, authorizationVersion(status, revisions)]))
    return { catalog, context, versions, snapshots, ...plan }
  }

  private async reviewedChange(tx: AsyncTx, current: StoredCapability, action: ReviewedAction, payload: Record<string, unknown>) {
    const result = { ...current, revision: current.revision + 1 }
    delete result.scopeChanges
    let change: ScopeChange | undefined
    if (action === 'capability-approve') {
      if (typeof payload.approved !== 'boolean') throw new CoreError('INVALID_INPUT', 'Choose approval or revocation.')
      result.approved = payload.approved
      if (!payload.approved) delete result.selectedWorkItemIds
    } else if (action === 'capability-select') {
      const { workItemId, enabled } = payload
      identifier(workItemId, 'workItemId')
      if (typeof enabled !== 'boolean') throw new CoreError('INVALID_INPUT', 'Choose whether to select this capability.')
      if (enabled && !await tx.get('work-item', workItemId)) throw new CoreError('NOT_FOUND', 'Choose an existing work item.')
      const selected = (result.selectedWorkItemIds ?? []).filter(work => work !== workItemId)
      if (enabled) selected.push(workItemId)
      if (selected.length > bindingLimit) throw new CoreError('CAPABILITY_BUDGET', 'This capability has too many selected work items.')
      result.selectedWorkItemIds = selected
      change = { revision: result.revision, workItemId }
    } else if (action === 'capability-policy') {
      const policy = policyOf(payload.policy)
      if (typeof payload.enabled !== 'boolean') throw new CoreError('INVALID_INPUT', 'Choose whether to enable the capability policy.')
      const workId = policy.level === 'work' ? policy.targetId : policy.workItemId
      if (payload.enabled && workId && !await tx.get('work-item', workId)) throw new CoreError('NOT_FOUND', 'Choose an existing work item.')
      if (payload.enabled && (policy.level === 'workspace' || policy.level === 'project')
        && (!policy.targetId?.startsWith(`${policy.level}-`) || !await tx.get('workspace-registry', policy.targetId))) {
        throw new CoreError('NOT_FOUND', 'Choose an existing workspace or project.')
      }
      const next = (result.policies ?? []).filter(candidate => payload.enabled
        ? candidate.level !== policy.level || candidate.targetId !== policy.targetId
        : canonicalJson(candidate) !== canonicalJson(policy))
      if (payload.enabled) next.push(policy)
      if (next.length > 32) throw new CoreError('CAPABILITY_BUDGET', 'A capability can have at most 32 policies.')
      result.policies = next
      // A work-level task policy changes the allow-list for every other work item as well.
      if (policy.level !== 'work' || policy.mode !== 'task' && !current?.policies?.some(previous =>
        previous.level === 'work' && previous.targetId === policy.targetId && previous.mode === 'task')) {
        change = { revision: result.revision, policy }
      }
    } else {
      const scope = scopeOf(payload.scope)
      if (typeof payload.enabled !== 'boolean') throw new CoreError('INVALID_INPUT', 'Choose whether to bind the capability.')
      if (payload.enabled && result.definition.kind === 'mcp'
        && (scope.role !== 'worker' || !(scope.workItemId || scope.environmentId))) {
        throw new CoreError('INVALID_INPUT', 'Bind MCP to a Worker work item or Environment.')
      }
      const key = canonicalJson(scope)
      result.bindings = result.bindings.filter(binding => canonicalJson(binding) !== key)
      if (payload.enabled) result.bindings.push(scope)
      change = { revision: result.revision, binding: scope }
      if (result.bindings.length > bindingLimit) throw new CoreError('CAPABILITY_BUDGET', 'This capability has too many bindings.')
    }
    return { result, change }
  }

  private async impact(tx: AsyncTx, current: Capability, result: Capability, change?: ScopeChange) {
    const binding = change && 'binding' in change ? change.binding : undefined
    const works = this.visibleWork ? await this.visibleWork(tx) : []
    const newTargets = (result.selectedWorkItemIds ?? []).filter(id => !current.selectedWorkItemIds?.includes(id))
    for (const policy of result.policies ?? []) {
      if (current.policies?.some(previous => canonicalJson(previous) === canonicalJson(policy))) continue
      const target = policy.level === 'work' ? policy.targetId : policy.workItemId
      if (target) newTargets.push(target)
    }
    if (newTargets.some(id => !works.some(work => work.id === id))) throw new CoreError('NOT_FOUND', 'Choose an existing work item.')
    const catalog = await this.catalog(tx)
    const next = catalog.map(item => item.id === result.id ? result : item)
    const roles: CapabilityScope['role'][] = binding ? [binding.role]
      : current.definition.kind === 'mcp' ? ['worker'] : ['main', 'router', 'worker']
    const rows = []
    const basis = createHash('sha256').update(canonicalJson([this.instanceId, result, change ?? null]))
    const affected = new Set([result.id, ...(result.definition.kind === 'bundle' ? result.definition.members : [])])
    for (const role of roles) {
      const targets: Array<VisibleWork | undefined> = role === 'main' ? []
        : works.filter(work => !binding?.workItemId || binding.workItemId === work.id)
      if (binding?.workItemId && !targets.length && result.bindings.some(value => canonicalJson(value) === canonicalJson(binding))) {
        throw new CoreError('NOT_FOUND', 'Choose an existing work item.')
      }
      if (!targets.length || role === 'router') targets.unshift(undefined)
      for (const target of targets) {
        const scope: CapabilityScope = target ? { role, workItemId: target.id } : binding ?? { role }
        const ticketId = target?.ticketId
        const ticket = ticketId ? await tx.get<Work['ticket']>('ticket', ticketId) : undefined
        const assignment = ticketId ? await tx.get<Assignment>('assignment', ticketId) : undefined
        const profile = role === 'worker' && target ? await selectedWorkerIn(tx, target.id) : undefined
        const last = await tx.get<TurnRecord>('capability-turn', turnKey(scope))
        const request = !target && last && role !== 'worker' ? { ...scope, workspaceIds: last.workspaceIds,
          projectIds: last.projectIds, ...(last.environmentId ? { environmentId: last.environmentId } : {}) } : scope
        let beforePlan
        try { beforePlan = await this.plan(tx, request, undefined, profile?.profile, catalog) }
        catch (error) {
          if (!(error instanceof CoreError) || !['ENVIRONMENT_DENIED', 'WORKTREE_DENIED', 'STALE_ASSIGNMENT'].includes(error.code)) throw error
          rows.push({ scope, effect: 'unknown', before: { reason: 'unknown' }, after: { reason: 'unknown' } })
          basis.update(canonicalJson([scope, error.code]))
          continue
        }
        const { context, snapshots, statuses, versions } = beforePlan
        const grants = new Map([...snapshots].map(([id, snapshot]) => [id, snapshot.grant]))
        const updated = planCapabilities(next, context, grants)
        const environmentId = context.environmentId
        const mismatch = binding?.environmentId && environmentId && binding.environmentId !== environmentId
        const unknown = role === 'worker' && (!target || !assignment || !ticket || !!binding?.environmentId && !environmentId)
        const inactive = ticket && (ticket.state !== 'open' || ticket.constraint || assignment?.state === 'stopping' || assignment?.state === 'ended')
        const restriction = mismatch ? 'mismatch' : unknown ? 'unknown' : inactive ? 'work-authorization' : undefined
        const active = last && last.environmentId === environmentId && await currentSession(tx, last, context)
          && canonicalJson([last.workspaceIds, last.projectIds]) === canonicalJson([context.workspaceIds, context.projectIds])
        basis.update(JSON.stringify([scope, target?.mainId, target?.workBriefId, ticketId, ticket?.directionVersion, ticket?.constraint,
          assignment?.id, assignment?.generation, assignment?.sessionId, assignment?.state, context, profile?.revision]))
        for (const [index, item] of catalog.entries()) {
          const old = statuses[index]!
          const fresh = updated.statuses[index]!
          if (!affected.has(item.id) && old.discoverable === fresh.discoverable && old.loaded === fresh.loaded
            && old.reason === fresh.reason && old.bundleId === fresh.bundleId) continue
          const recorded = active && last?.items.find(entry => entry.id === item.id)
          const activated = !!recorded && recorded.version === versions.get(item.id) && recorded.loaded && old.discoverable
          const before = accessView(item, old, restriction)
          const after = accessView(next[index]!, fresh, restriction)
          const row = { scope: { ...scope, ...(environmentId ? { environmentId } : {}) },
            ...(target ? { goal: target.goal.slice(0, 160) } : {}), id: item.id, name: item.name,
            before, after, activated, effect: impactEffect(before, after) }
          basis.update(canonicalJson([row, versions.get(item.id)]))
          rows.push(row)
        }
      }
    }
    return { id: current.id, revision: current.revision, rows, reviewKey: basis.digest('hex') }
  }

  private async preview(tx: AsyncTx, value: unknown) {
    const action = (value as { endpoint?: string } | null)?.endpoint as ReviewedAction | 'capability-request-review'
    if (!reviewedActions.has(action)) throw new CoreError('INVALID_INPUT', 'Choose a capability access change.')
    const fields = capabilityFields[action].filter(field => field !== 'commandId' && field !== 'instanceId' && field !== 'reviewKey')
    const payload = checkedObject(value, ['endpoint', ...fields], 'access change')
    identifier(payload.id, 'id')
    if (action === 'capability-request-review') {
      const record = await extensionReceipt(tx, payload.id)
      if (!record || record.result.id !== payload.id || record.result.instanceId !== this.instanceId
        || record.result.revision !== payload.expectedRevision) throw impactConflict()
      return requestImpact(record.result, payload.approved)
    }
    const current = await tx.get<StoredCapability>('capability-definition', payload.id)
    if (!current || current.id !== payload.id) throw new CoreError('NOT_FOUND', 'This capability was deleted.')
    if (current.revision !== payload.expectedRevision) throw impactConflict()
    const { result, change } = await this.reviewedChange(tx, current, action, payload)
    return this.impact(tx, current, result, change)
  }

  async availableIn(tx: AsyncTx, request: CapabilityRuntimeScope) {
    const { catalog, statuses } = await this.plan(tx, request)
    const available = new Set(statuses.filter(status => status.discoverable).map(status => status.id))
    return catalog.flatMap(({ id, definition, name }) => definition.kind !== 'bundle' && available.has(id)
      ? [{ kind: definition.kind, name }] : [])
  }

  private async reviewedStages(tx: AsyncTx, request: ExtensionRequest): Promise<ExtensionRequest> {
    const { work, candidate } = request
    if (!work || request.decision !== 'approved' || request.stages.installation !== 'complete'
      || candidate.kind === 'agent-plugin' || candidate.source !== 'Local capability library') return request
    const { capabilityId, workItemId, ticketId } = work
    const link = await tx.get<{ ticketId: string }>('work-item-ticket', workItemId)
    const assignment = await tx.get<Assignment>('assignment', ticketId)
    const current = await tx.get<Capability>('capability-definition', capabilityId)
    if (!current || current.revision !== work.revision || current.definition.kind !== candidate.kind || current.name !== candidate.name
      || link?.ticketId !== ticketId || !assignment || (assignment.environment?.id ?? 'No working directory') !== request.environment) {
      return { ...request, blocker: 'Review the current capability version and work environment before using this request.' }
    }
    // Read the same plan as the Worker. The review itself cannot bind a tool or grant a credential.
    let status: CapabilityStatus | undefined
    try {
      const { statuses } = await this.plan(tx, { role: 'worker', workItemId, userSelectedIds: [capabilityId] })
      status = statuses.find(item => item.id === capabilityId)
    } catch (error) {
      if (error instanceof CoreError && error.code === 'WORKTREE_DENIED') return { ...request, blocker: 'Restore the original work environment.' }
      throw error
    }
    if (!status) return request
    const resource = !!status.binding && (candidate.kind === 'skill' || !!status.credential)
    const permitted = resource && status.enabled && status.authorized && status.discoverable
    const stages: ExtensionRequest['stages'] = { ...request.stages, enablement: status.enabled ? 'complete' : 'pending',
      resourceGrant: resource ? 'complete' : 'pending', actionGrant: permitted ? 'complete' : 'pending' }
    const availability = ['connection', 'missing tool'].includes(request.blocker) ? request.blocker : ''
    return { ...request, stages, blocker: permitted ? availability : status.reason ?? request.blocker }
  }

  async runtime(request: CapabilityRuntimeScope, profile?: WorkerProfile) {
    const scope = runtimeScopeOf(request, true)
    const initial = await this.storage.transaction(this.instanceId, tx => this.plan(tx, scope, undefined, profile))
    const { role, workItemId, environmentId, workspaceIds, projectIds, generation, sessionId } = initial.context
    const turn: TurnRecord = { role, workspaceIds, projectIds, turnId: scope.turnId ?? randomUUID(), recordedAt: Date.now(),
      ...(scope.routerSessionId ? { routerSessionId: scope.routerSessionId } : {}),
      ...(workItemId ? { workItemId } : {}), ...(environmentId ? { environmentId } : {}),
      ...(generation ? { generation } : {}), ...(sessionId ? { sessionId } : {}),
      ...(scope.phase ? { phase: scope.phase } : {}),
      items: initial.statuses.map(status => ({ id: status.id, loaded: status.loaded, version: initial.versions.get(status.id)!,
        ...(status.reason ? { reason: status.reason } : {}), ...(status.demand ? { demand: status.demand } : {}) })) }
    const visible = new Set(initial.statuses.filter(status => status.discoverable).map(status => status.id))
    const candidates = initial.catalog.filter(item => visible.has(item.id))
    const expected = initial.loaded.map(item => item.id)
    const managed = role === 'worker' && !!(scope.phase || scope.generation || scope.sessionId)
    const injected = initial.loaded.flatMap(item => item.definition.kind === 'skill' ? [{ id: item.id, name: item.name,
      text: item.definition.instructions, persistent: initial.statuses.find(status => status.id === item.id)?.demand !== 'requested' }] : [])
    const lifecycle: CapabilityLifecycle = new CapabilityLifecycle(initial.context, injected, () => revalidate())
    const check = async (tx: AsyncTx, id?: string) => {
      lifecycle.assertCurrent()
      await this.assertHost(tx)
      if (!initial.catalog.length && !id) return
      const current = await this.plan(tx, scope, initial.snapshots, profile)
      lifecycle.assertCurrent()
      if (current.context.generation !== generation || current.context.sessionId !== sessionId) {
        throw new CoreError('STALE_ASSIGNMENT', 'The Worker session or generation changed during this turn.')
      }
      if (current.context.environmentId !== environmentId || current.context.environmentKind !== initial.context.environmentKind) {
        throw new CoreError('ENVIRONMENT_DENIED', 'The execution environment changed during this turn.')
      }
      const active = new Set(current.statuses.filter(status => status.discoverable).map(status => status.id))
      for (const candidate of visible) {
        if (active.has(candidate) && current.versions.get(candidate) === initial.versions.get(candidate)) continue
        visible.delete(candidate)
        lifecycle.revoke(candidate)
      }
      if (id ? !visible.has(id) : !managed && expected.some(key => !visible.has(key))) {
        throw new CoreError('GRANT_DENIED', 'The capability or its authorization changed before the next call.')
      }
    }
    const revalidateIn = (tx: AsyncTx) => check(tx)
    const revalidate = (): Promise<void> => this.storage.transaction(this.instanceId, revalidateIn)
    let recorded = false
    const recordLoaded = async () => {
      if (recorded || !turn.items.length) return
      await this.storage.transaction(this.instanceId, async tx => {
        await check(tx)
        const key = turnKey(turn)
        const last = await tx.get<TurnRecord>('capability-turn', key)
        if (last && last.recordedAt > turn.recordedAt) return
        if (last) await tx.replace('capability-turn', key, turn)
        else await tx.insert('capability-turn', key, turn)
      })
      recorded = true
    }
    const items = initial.loaded
    const instructions = items.flatMap(item => item.definition.kind === 'skill' ? [item.definition.instructions] : [])
    const injectedSkills = injected.map(item => item.name)
    const markLoaded = async (id: string, version?: string) => {
      const item = turn.items.find(entry => entry.id === id)
      if (!item || !visible.has(id) || version !== undefined && item.version !== version) throw new CoreError('GRANT_DENIED', 'This capability is unavailable.')
      await this.storage.transaction(this.instanceId, tx => check(tx, id))
      if (!item.loaded) {
        item.loaded = true
        item.demand = 'requested'
        delete item.reason
        recorded = false
        await recordLoaded()
      }
    }
    const skills = candidates.filter(item => item.definition.kind === 'skill')
    const skillLibrary: SkillLibrary | undefined = skills.length ? {
      list: () => this.storage.transaction(this.instanceId, async tx => {
        await check(tx)
        return skills.flatMap(({ id, definition, name }) => {
          const version = initial.versions.get(id)
          if (!version || !visible.has(id) || definition.kind !== 'skill') return []
          const { description, whenToUse } = definition
          return [{ id, version, name, ...(description ? { description } : {}), ...(whenToUse ? { whenToUse } : {}) }]
        })
      }),
      read: async (id, version) => {
        const item = skills.find(skill => skill.id === id)
        if (item?.definition.kind !== 'skill' || !version) throw new CoreError('GRANT_DENIED', 'This skill is unavailable.')
        await markLoaded(id, version)
        return structuredClone(item.definition)
      },
    } : undefined
    const available = candidates.flatMap(item => {
      if (item.definition.kind !== 'mcp' || !this.credentials) return []
      const tool = Object.freeze({ ...item.definition.tool })
      const credentials = this.credentials
      const id = item.id
      const authorize = () => this.storage.transaction(this.instanceId, tx => check(tx, id))
      return [{ id, name: item.name, config: tool, revalidate: (tx: AsyncTx) => check(tx, id), credentials: { use: async <Result>(use: CredentialUse,
        consume: (secret: string) => Promise<Result>) => {
        if (use.instanceId !== this.instanceId || use.resourceId !== tool.resourceId || use.purpose !== 'tool'
          || use.sourceInstanceId !== undefined || !matches(turn, use) || !mcpScope(use)) {
          throw new CoreError('GRANT_DENIED', 'The MCP request is outside the current execution scope.')
        }
        await authorize()
        return credentials.use(use, async secret => {
          await authorize()
          return consume(secret)
        })
      } } }]
    })
    const bindings = available.filter(binding => items.some(item => item.id === binding.id))
    const selected = async (binding: WorkerMcpBinding) => {
      const match = available.find(item => item.credentials === binding.credentials)
      if (!match) throw new CoreError('GRANT_DENIED', 'Choose a currently authorized MCP service.')
      await markLoaded(match.id)
    }
    const loadedVersion = createHash('sha256').update(canonicalJson(expected.map(id => [id, initial.versions.get(id)]))).digest('hex')
    return { lifecycle, instructions, injectedSkills, bindings, available, selected, skills: skillLibrary, statuses: initial.statuses, loaded: items,
      turnId: turn.turnId, loadedVersion, revalidate, revalidateIn, recordLoaded }
  }

  async profile(profile: RoleProfile, scope: CapabilityRuntimeScope) {
    const { instructions } = await this.runtime(scope)
    return withCapabilityInstructions(profile, instructions)
  }


  async inspectProfile(profile: WorkerProfile, runtime: CapabilityRuntime, workItemId: string, environmentId: string | undefined,
    assertCurrent: () => Promise<void>) {
    const unavailable = new Map<string, string>()
    const plugins = profile.agentPlugins?.length ? await this.inventory?.().catch(() => undefined) : undefined
    if (environmentId) {
      const signal = AbortSignal.timeout(10000)
      await Promise.all(runtime.bindings.filter(binding => profile.mcp.includes(binding.id)).map(async binding => {
        const scope = async () => {
          await assertCurrent()
          return { instanceId: this.instanceId, workItemId, environmentId, resourceId: binding.config.resourceId,
            role: 'worker' as const, purpose: 'tool' as const }
        }
        try {
          const tools = await readWorkerMcpCatalog(binding, scope, signal)
          if (!tools.length) unavailable.set(binding.id, 'missing tool')
        } catch {
          unavailable.set(binding.id, 'connection')
        }
      }))
    }
    return { plugins, unavailable }
  }

  async requestMissingIn(tx: AsyncTx, attentions: Attentions, assignment: Assignment, workItemId: string,
    profile: WorkerProfile, runtime: CapabilityRuntime, permissions: readonly string[], resume: ProfileResume,
    inspection: Awaited<ReturnType<CapabilityLibrary['inspectProfile']>>) {
    const item = await tx.get<MainWorkItem>('work-item', workItemId)
    const brief = item && await tx.get<MainWorkBrief>('work-brief', item.workBriefId)
    const link = await tx.get<{ workItemId?: string }>('work-ticket', assignment.ticketId)
    if (!item || !brief || link?.workItemId !== workItemId || brief.instanceId !== this.instanceId) {
      throw new CoreError('STALE_ASSIGNMENT', 'The selected profile needs its original Main work item.')
    }
    const { ticketId, sessionId } = assignment
    const owner = { ticketId, assignmentId: assignment.id, sessionId, freeText: false }
    const { environment } = resume
    const reviewed = new Set(resume.decisions.map(item => item.key))
    const missing = profile.requiredActions?.filter(action => !assignment.environment || !permissions.includes(action)) ?? []
    if (missing.length && !reviewed.has('permissions')) {
      await attentions.ask(tx, { ...owner, question: 'This Worker Profile needs additional directory permissions.',
        profileReview: { type: 'permissions' }, profileStep: { resume, key: 'permissions' },
        reason: environment, evidence: missing.join(', '), options: ['Continue with available permissions only'] })
      return true
    }
    const needs = [
      ...profile.skills.map(id => ({ id, kind: 'skill' as const })),
      ...profile.mcp.map(id => ({ id, kind: 'mcp' as const })),
      ...(profile.agentPlugins ?? []).map(id => ({ id, kind: 'agent-plugin' as const })),
    ]
    for (const { id, kind } of needs) {
      const key = kind + ':' + id
      if (reviewed.has(key)) continue
      const profileStep = { resume, key }
      const status = runtime.statuses.find(row => row.id === id)
      const current = await tx.get<Capability>('capability-definition', id)
      if (current?.revision !== status?.revision) throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The Worker capability changed.')
      if (current?.definition.kind === kind && status?.loaded && (kind === 'skill'
        || runtime.bindings.some(row => row.id === id) && !inspection.unavailable.has(id))) continue
      const configured = (await extensionReceipt(tx, id))?.result
      // Only locally reviewed catalog entries can supply metadata for an uninstalled extension.
      const approved = !current && !configured?.work && configured?.decision === 'approved' && configured.candidate.kind === kind
        && configured.environment === environment ? configured : undefined
      const plugin = kind === 'agent-plugin' && inspection.plugins?.entries.find(row => row.id === id || row.name === approved?.candidate.name)
      if (plugin && plugin.enabled === true && plugin.phase === 'active' && plugin.approved !== false) continue
      if (!current && !approved && !plugin) {
        await attentions.ask(tx, { ...owner, profileStep, question: 'This Worker Profile needs a verified capability source.',
          profileReview: { type: 'source' },
          reason: configured?.environment && configured.environment !== environment ? 'environment' : 'unverified source',
          evidence: [kind, id, environment].join(' · '), options: ['Continue with available permissions only'] })
        return true
      }
      const candidate = approved?.candidate ?? { kind, source: plugin ? 'DSH' : 'Local capability library', name: plugin ? plugin.name : current?.name ?? id,
        version: current ? 'revision ' + current.revision : 'unverified', dependencies: kind === 'mcp' ? ['MCP server'] : [] }
      const wrongEnvironment = current?.bindings.some(binding => binding.role === 'worker' && binding.environmentId
        && binding.environmentId !== assignment.environment?.id)
      const reason = plugin ? plugin.approved === false ? 'approval' : 'disabled'
        : !current ? kind === 'agent-plugin' && !inspection.plugins ? 'unavailable' : 'missing'
        : current.definition.kind !== kind ? 'different capability kind'
        : status?.reason === 'binding' && wrongEnvironment ? 'environment' : inspection.unavailable.get(id) ?? status?.reason ?? 'unavailable'
      const required = approved?.permissions ?? (kind === 'mcp' ? ['tool credential', 'Worker binding'] : ['Worker binding'])
      const restart = approved ? approved.requiresRestart ? 'yes' : 'no' : 'unverified'
      const evidence = [candidate.source, candidate.version, 'Dependencies · ' + (candidate.dependencies.join(', ') || 'none'),
        'Environment · ' + environment, 'Permissions · ' + (required.join(', ') || 'none'), 'Restart · ' + restart].join('\n')
      const attention = await attentions.ask(tx, { ...owner, profileStep, question: 'Review ' + kind + ' · ' + candidate.name,
        profileReview: { type: 'capability', ...candidate, environment, permissions: required, requiresRestart: approved?.requiresRestart ?? null },
        reason, evidence, impact: 'Approval records this request only. Continue using available tools until the capability is verified.',
        options: ['Request this capability', 'Decline for this work'] })
      const record = extensionRequest({ candidate, purpose: item.goal, environment, permissions: required,
        requiresRestart: approved?.requiresRestart ?? false }, this.instanceId)
      record.work = { mainId: brief.mainId, workItemId, ticketId, attentionId: attention.id, actorId: attention.destination.actorId,
        capabilityId: id, ...(current || approved ? { revision: current?.revision ?? approved!.revision } : {}) }
      record.blocker = reason
      if (current || plugin) {
        record.stages.installation = 'complete'
        record.requiresRestart = approved?.requiresRestart ?? null
      }
      await tx.insert('capability-command', extensionRequestKey(record.id), { fingerprint: 'extension-request-record', result: record })
      await tx.insert('attention-meta', 'capability:' + attention.id, record.id)
      return true
    }
    return false
  }

  async answerRequestIn(tx: AsyncTx, attentionId: string, workItemId: string | undefined, answer: string) {
    const id = await tx.get<string>('attention-meta', 'capability:' + attentionId)
    if (!id) return
    const key = extensionRequestKey(id)
    const receipt = await extensionReceipt(tx, id)
    const request = receipt?.result
    if (!request?.work || request.work.workItemId !== workItemId || request.work.attentionId !== attentionId || request.decision !== 'pending') {
      throw new CoreError('ATTENTION_STALE', 'Answer the original capability request from its Main work card.')
    }
    if (answer === 'Request this capability' && request.stages.installation === 'complete' && request.candidate.kind !== 'agent-plugin') {
      const current = await tx.get<Capability>('capability-definition', request.work.capabilityId)
      if (!current || current.revision !== request.work.revision || current.definition.kind !== request.candidate.kind) {
        throw new CoreError('ATTENTION_STALE', 'The installed capability changed since this review was opened.')
      }
    } else if (answer === 'Request this capability' && (request.stages.installation !== 'complete' || request.work.revision !== undefined)) {
      const catalog = await extensionReceipt(tx, request.work.capabilityId)
      if (!catalog || catalog.result.work || catalog.result.decision !== 'approved' || catalog.result.environment !== request.environment
        || catalog.result.revision !== request.work.revision
        || canonicalJson(catalog.result.candidate) !== canonicalJson(request.candidate)) {
        throw new CoreError('GRANT_DENIED', 'The reviewed extension source is no longer approved.')
      }
    }
    request.decision = answer === 'Request this capability' ? 'approved' : 'rejected'
    request.revision++
    request.updatedAt = Date.now()
    await tx.replace('capability-command', key, receipt)
  }

  async dispatch(endpoint: string, payload: Record<string, unknown>, summaryOnly = false) {
    if (!Object.hasOwn(capabilityFields, endpoint)) throw new CoreError('UNAVAILABLE', 'This capability action is unavailable.')
    const action = endpoint as keyof typeof capabilityFields
    checkedObject(payload, capabilityFields[action], 'capability request')
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The capability belongs to another Instance.')
    if (action.startsWith('capability-request') && summaryOnly) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Extension requests require the local product window.')
    }
    if (action === 'capability-request-install') return this.installations.dispatch('install', payload)
    if (action === 'capability-request-verify') return this.installations.dispatch('verify', payload)
    if (action === 'capability-request-enable') return this.installations.dispatch('enable', payload)
    if (action === 'capability-request-list') {
      return this.storage.transaction(this.instanceId, async tx => {
        const requests: ExtensionRequest[] = []
        let after: string | undefined
        do {
          const page = await tx.scan<ExtensionReceipt>('capability-command', { limit: 100, ...(after ? { after } : {}) })
          for (const { value } of page.items) {
            if (value.fingerprint === 'extension-request-record') requests.push(await this.reviewedStages(tx, value.result))
          }
          after = page.cursor
        } while (after)
        return { requests: requests.sort((a, b) => b.createdAt - a.createdAt) }
      })
    }
    if (action === 'capability-request' || action === 'capability-request-review' || action === 'capability-request-stage') {
      const { commandId, expectedRevision, id } = payload
      identifier(commandId, 'commandId')
      const create = action === 'capability-request'
      if (!create) identifier(id, 'id')
      if (create ? expectedRevision !== undefined : typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw new CoreError('INVALID_INPUT', 'An expected extension request revision is required for updates.')
      }
      const fingerprint = createHash('sha256').update(canonicalJson([action, payload])).digest('hex')
      return commandTransaction(this.storage, this.instanceId, async tx => {
        await this.assertHost(tx)
        const prior = await tx.get<Receipt>('capability-command', commandId)
        if (prior) {
          if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The command ID has different extension request input.')
          return prior.result
        }
        const stored = create ? undefined : await extensionReceipt(tx, id as string)
        const current = stored?.result
        if (current?.work) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Answer this request on the original Main work card.')
        if (!create && !current) throw new CoreError('NOT_FOUND', 'This extension request was deleted.')
        if (current && current.revision !== expectedRevision) throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The extension request changed. Reload it before saving.')
        let result: ExtensionRequest
        if (create) result = extensionRequest(payload, this.instanceId)
        else {
          result = { ...current!, revision: current!.revision + 1, updatedAt: Date.now(), stages: { ...current!.stages } }
          if (action === 'capability-request-review') {
            if (typeof payload.approved !== 'boolean') throw new CoreError('INVALID_INPUT', 'Choose approval or rejection.')
            if (payload.reviewKey !== undefined && requestImpact(current!, payload.approved).reviewKey !== payload.reviewKey) throw impactConflict()
            result.decision = payload.approved ? 'approved' : 'rejected'
          } else {
            if (payload.completed !== true || !['enablement', 'resourceGrant', 'actionGrant'].includes(String(payload.stage))) {
              throw new CoreError('INVALID_INPUT', 'Choose a supported extension stage to record as complete.')
            }
            if (result.decision !== 'approved') throw new CoreError('GRANT_DENIED', 'Review the extension request before recording a stage.')
            if (result.stages.installation !== 'complete') throw new CoreError('UNAVAILABLE', result.blocker)
            throw new CoreError('GRANT_DENIED', 'Verify enablement through the provider. Use the resource and action permission settings for additional grants.')
          }
        }
        if (create) await tx.insert('capability-command', extensionRequestKey(result.id), { fingerprint: 'extension-request-record', result } satisfies ExtensionReceipt)
        else await tx.replace('capability-command', extensionRequestKey(result.id), { fingerprint: 'extension-request-record', result } satisfies ExtensionReceipt)
        const receipt: ExtensionReceipt = { fingerprint, result }
        await tx.insert('capability-command', commandId, receipt)
        return result
      })
    }
    if (action === 'capability-list' || action === 'capability-resolve') {
      const scope = action === 'capability-resolve' ? runtimeScopeOf(payload.scope) : undefined
      return this.storage.transaction(this.instanceId, async tx => {
        const last = scope && !summaryOnly ? await tx.get<TurnRecord>('capability-turn', turnKey(scope)) : undefined
        // Main and Router settings can inspect the last turn without knowing its workspace snapshot.
        const inspectLast = scope && last && scope.role !== 'worker' && !scope.workItemId && !scope.environmentId
          && !scope.workspaceIds && !scope.projectIds && (!scope.turnId || scope.turnId === last.turnId)
        const request = inspectLast && last ? { ...scope, role: last.role, workspaceIds: last.workspaceIds,
          projectIds: last.projectIds, ...(last.environmentId ? { environmentId: last.environmentId } : {}) } : scope
        const planned = request ? await this.plan(tx, request) : undefined
        const visible = new Set(planned?.statuses.filter(status => status.discoverable).map(status => status.id))
        const items = planned ? planned.catalog.filter(item => item.definition.kind !== 'bundle' && visible.has(item.id))
          : (await this.catalog(tx)).map(({ scopeChanges: _changes, ...item }) => item)
        if (summaryOnly) return { items: items.map(({ id, name, revision, definition, approved }) =>
          ({ id, name, revision, kind: definition.kind, approved })) }
        if (!planned) return { items }
        const { context } = planned
        const turn = last && (!context.turnId || context.turnId === last.turnId) && last.environmentId === context.environmentId
          && await currentSession(tx, last, context)
          && canonicalJson([last.workspaceIds, last.projectIds]) === canonicalJson([context.workspaceIds, context.projectIds])
          ? last : undefined
        const records = new Map(turn?.items.map(item => [item.id, item]))
        const statuses = planned.statuses.map(status => {
          const recorded = records.get(status.id)
          const { loaded: wouldLoad, reason, demand, ...state } = status
          if (!turn || !recorded || !status.discoverable || recorded.version !== planned.versions.get(status.id)) {
            return { ...state, wouldLoad, loaded: false, ...(reason ? { reason } : {}), ...(demand ? { demand } : {}) }
          }
          return { ...state, wouldLoad, loaded: recorded.loaded, turnId: turn.turnId,
            ...(recorded.reason ? { reason: recorded.reason } : {}), ...(recorded.demand ? { demand: recorded.demand } : {}) }
        })
        return { items, statuses, workspaceIds: context.workspaceIds, projectIds: context.projectIds,
          ...(context.environmentId ? { environmentId: context.environmentId } : {}), ...(turn ? { turnId: turn.turnId } : {}) }
      })
    }
    if (summaryOnly) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Capability administration requires the local product window.')
    if (action === 'capability-mcp-history') return this.storage.transaction(this.instanceId, async tx => {
      await this.assertHost(tx)
      if (!this.visibleWork) throw new CoreError('UNAVAILABLE', 'MCP activity is unavailable.')
      return mcpHistory(tx, await this.visibleWork(tx), payload)
    })
    if (action === 'capability-preview') return this.storage.transaction(this.instanceId, async tx => {
      await this.assertHost(tx)
      return this.preview(tx, payload.change)
    })
    const { id, commandId, expectedRevision } = payload
    identifier(commandId, 'commandId')
    const create = action === 'capability-save' && id === undefined
    if (!create) identifier(id, 'id')
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CoreError('INVALID_INPUT', 'An expected capability revision is required.')
    }
    const fingerprint = createHash('sha256').update(canonicalJson([action, payload])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      await this.assertHost(tx)
      const prior = await tx.get<Receipt>('capability-command', commandId)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The command ID has different capability input.')
        return prior.result
      }
      const stored = create ? undefined : await tx.get<StoredCapability>('capability-definition', id as string)
      const current: StoredCapability | undefined = stored && { ...stored }
      if (current) delete current.scopeChanges
      if (!create && !current) throw new CoreError('NOT_FOUND', 'This capability was deleted.')
      if ((current?.revision ?? 0) !== expectedRevision) {
        throw new CoreError('CAPABILITY_REVISION_CONFLICT', 'The capability changed. Reload it before saving.')
      }
      let result: Receipt['result']
      let change: ScopeChange | undefined
      if (action === 'capability-save') {
        const definition = definitionOf(payload.definition)
        if (definition.kind === 'bundle') {
          for (const member of definition.members) {
            const entry = await tx.get<Capability>('capability-definition', member)
            if (!entry || entry.id === current?.id || entry.definition.kind === 'bundle') {
              throw new CoreError('INVALID_INPUT', 'A bundle can contain existing skills and MCP tools.')
            }
          }
        }
        if (definition.kind === 'mcp' && (await tx.get<CredentialResourceView>('resource-credential', definition.tool.resourceId))?.status !== 'active') {
          throw new CoreError('RESOURCE_UNAVAILABLE', 'Choose an active credential resource.')
        }
        const name = text(payload.name, 'a capability name', 128)
        const key = capabilityNameKey(name)
        // The instance write lock covers the scan and save. Legacy duplicates can still be edited in place.
        if (!current || capabilityNameKey(current.name) !== key) {
          const catalog = await this.catalog(tx)
          if (create && catalog.length >= catalogLimit) throw new CoreError('CAPABILITY_BUDGET', 'The capability library is full.')
          if (catalog.some(item => item.id !== current?.id && capabilityNameKey(item.name) === key)) {
            throw new CoreError('INVALID_INPUT', 'A capability with this name already exists.')
          }
        }
        result = { id: current?.id ?? randomUUID(), name, revision: expectedRevision + 1,
          definition, approved: false, bindings: current?.bindings ?? [], policies: current?.policies ?? [] }
      } else if (action === 'capability-delete') {
        await tx.remove('capability-definition', current!.id)
        result = { id: current!.id, deleted: true }
      } else {
        const edit = await this.reviewedChange(tx, current!, action, payload)
        result = edit.result
        change = edit.change
        if (payload.reviewKey !== undefined) {
          const preview = await this.impact(tx, current!, result, change)
          if (preview.reviewKey !== payload.reviewKey) throw impactConflict()
        }
      }
      if (!('deleted' in result)) {
        if (create) await tx.insert('capability-definition', result.id, result)
        else await tx.replace('capability-definition', result.id, change
          ? { ...result, scopeChanges: [change, ...(stored?.scopeChanges ?? [])].slice(0, bindingLimit) } : result)
      }
      await tx.insert('capability-command', commandId, { fingerprint, result } satisfies Receipt)
      return result
    })
  }
}

export function withCapabilityInstructions(profile: RoleProfile, instructions: string[]) {
  return instructions.length ? { ...profile, instructions: [profile.instructions, ...instructions].filter(Boolean).join('\n\n') } : profile
}
