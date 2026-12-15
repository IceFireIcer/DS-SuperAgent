import { estimateContextTokens } from './context-window.js'
import type { CapabilityLifetime } from './capability-lifecycle.js'
import { CoreError, identifier } from './model.js'
import type { WorkerMcpConfig } from './worker-mcp-tool.js'

export interface CapabilityScope {
  role: 'main' | 'router' | 'worker'
  workItemId?: string
  environmentId?: string
}

export interface CapabilityRuntimeScope extends CapabilityScope, CapabilityLifetime {
  routerSessionId?: string
  workspaceIds?: readonly string[]
  projectIds?: readonly string[]
  environmentKind?: 'local' | 'remote'
  turnId?: string
  /** Supplied only by the Host from an explicit user action. */
  userSelectedIds?: readonly string[]
  requestedIds?: readonly string[]
  query?: string
}

export interface CapabilityContext extends CapabilityRuntimeScope {
  workspaceIds: readonly string[]
  projectIds: readonly string[]
}

export interface CapabilityPolicy {
  level: 'global' | 'workspace' | 'project' | 'role' | 'work'
  targetId?: string
  mode: 'disabled' | 'auto' | 'always' | 'manual' | 'task'
  workItemId?: string
}

export type Definition = { kind: 'skill'; instructions: string; description?: string; whenToUse?: string; resources?: Record<string, string> }
  | { kind: 'mcp'; tool: WorkerMcpConfig }
  | { kind: 'bundle'; members: string[] }

export interface Capability {
  id: string
  name: string
  revision: number
  definition: Definition
  approved: boolean
  bindings: CapabilityScope[]
  policies?: CapabilityPolicy[]
  selectedWorkItemIds?: string[]
}

export interface CapabilityGrant { grantId: string; resourceRevision: number }

export function policyOf(value: unknown): CapabilityPolicy {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).some(key => !['level', 'targetId', 'mode', 'workItemId'].includes(key))) {
    throw new CoreError('INVALID_INPUT', 'Invalid capability policy fields.')
  }
  const { level, targetId, mode, workItemId } = value as Record<string, unknown>
  if (level !== 'global' && level !== 'workspace' && level !== 'project' && level !== 'role' && level !== 'work') {
    throw new CoreError('INVALID_INPUT', 'Choose a capability policy scope.')
  }
  if (mode !== 'disabled' && mode !== 'auto' && mode !== 'always' && mode !== 'manual' && mode !== 'task') {
    throw new CoreError('INVALID_INPUT', 'Choose a capability loading policy.')
  }
  if (level === 'global' && targetId !== undefined) throw new CoreError('INVALID_INPUT', 'A global policy has no target.')
  if (level !== 'global') identifier(targetId, 'targetId')
  if (level === 'role' && targetId !== 'main' && targetId !== 'router' && targetId !== 'worker') {
    throw new CoreError('INVALID_INPUT', 'Choose Main, Router or Worker.')
  }
  if (mode === 'task') {
    identifier(workItemId, 'workItemId')
    if (level === 'work' && targetId !== workItemId) throw new CoreError('INVALID_INPUT', 'Choose the same work item for this policy.')
  } else if (workItemId !== undefined) throw new CoreError('INVALID_INPUT', 'Only a task policy takes a work item.')
  return { level, mode, ...(typeof targetId === 'string' ? { targetId } : {}),
    ...(typeof workItemId === 'string' ? { workItemId } : {}) }
}

export function matches(binding: CapabilityScope, scope: CapabilityScope) {
  return binding.role === scope.role && (binding.workItemId === undefined || binding.workItemId === scope.workItemId)
    && (binding.environmentId === undefined || binding.environmentId === scope.environmentId)
}

function applies(policy: CapabilityPolicy, context: CapabilityContext) {
  switch (policy.level) {
    case 'global': return true
    case 'workspace': return context.workspaceIds.includes(policy.targetId!)
    case 'project': return context.projectIds.includes(policy.targetId!)
    case 'role': return policy.targetId === context.role
    case 'work': return policy.targetId === context.workItemId
  }
}

export type ScopeChange = { revision: number } & ({ binding: CapabilityScope } | { workItemId: string } | { policy: CapabilityPolicy })

/** Walk back only consecutive edits known to affect a different scope. Unknown revisions invalidate the handle. */
export function authorizationRevision(revision: number, changes: readonly ScopeChange[], context: CapabilityContext) {
  for (const change of changes) {
    if (change.revision !== revision) break
    if ('binding' in change && matches(change.binding, context)) break
    if ('workItemId' in change && change.workItemId === context.workItemId) break
    if ('policy' in change && applies(change.policy, context)) break
    revision--
  }
  return revision
}

function evaluate(item: Capability, context: CapabilityContext) {
  const policies = item.policies ?? []
  const active = policies.filter(policy => applies(policy, context))
  // Work-level task entries form one allow-list. A task restriction on any wider scope must also match.
  const tasks = policies.filter(policy => policy.level === 'work' && policy.mode === 'task')
  const outsideTasks = tasks.length > 0 && !tasks.some(policy => policy.workItemId === context.workItemId)
  if (outsideTasks) active.push(...tasks)
  const selected = context.userSelectedIds?.includes(item.id)
    || context.workItemId !== undefined && item.selectedWorkItemIds?.includes(context.workItemId)
  const requested = context.requestedIds?.includes(item.id) || context.query?.toLowerCase().includes(item.name.toLowerCase())
  const disabled = active.some(policy => policy.mode === 'disabled')
  const wrongWork = active.some(policy => policy.mode === 'task' && policy.workItemId !== context.workItemId)
  const manual = active.some(policy => policy.mode === 'manual')
  const always = active.some(policy => policy.mode === 'always')
  const task = active.some(policy => policy.mode === 'task')
  const reason = disabled ? 'disabled' : wrongWork ? 'different-work' : manual && !selected ? 'manual' : undefined
  // Before policies existed, explicitly bound capabilities were loaded on every matching turn.
  const legacy = item.policies === undefined && item.bindings.some(binding => matches(binding, context))
  const demand = selected ? 'user' : always ? 'always' : task ? 'task' : requested || legacy ? 'requested' : undefined
  return { policies: active, enabled: !disabled && !wrongWork, reason, demand } as const
}

type Blocker = 'disabled' | 'different-work' | 'manual' | 'approval' | 'binding' | 'environment' | 'credential' | 'phase'
  | 'budget' | 'tool-limit' | 'members' | 'partial' | 'on-demand'

export interface CapabilityStatus {
  id: string
  revision: number
  installed: true
  enabled: boolean
  authorized: boolean
  discoverable: boolean
  loaded: boolean
  policies: CapabilityPolicy[]
  binding?: CapabilityScope
  bundleId?: string
  bundleRevision?: number
  credential?: CapabilityGrant
  demand?: 'user' | 'always' | 'task' | 'requested' | 'bundle'
  reason?: Blocker
}

export function restrictedCapabilityPhase(phase?: string) {
  return phase === 'status' || phase === 'assessment' || phase === 'classification' || phase === 'preparation'
}

function initialStatus(item: Capability, context: CapabilityContext, grants: ReadonlyMap<string, CapabilityGrant>): CapabilityStatus {
  const { policies, enabled, demand, reason } = evaluate(item, context)
  const binding = item.bindings.find(candidate => matches(candidate, context))
  const credential = grants.get(item.id)
  const tool = item.definition.kind === 'mcp'
  const localWorker = context.role === 'worker' && context.environmentKind === 'local' && context.environmentId && context.workItemId
  const denied = !item.approved ? 'approval' : tool && !localWorker ? 'environment' : tool && !credential ? 'credential'
    : !binding ? 'binding' : undefined
  const blocker = reason ?? (restrictedCapabilityPhase(context.phase) ? 'phase' : denied)
  return { id: item.id, revision: item.revision, policies, installed: true, enabled, authorized: !denied,
    discoverable: !blocker, loaded: false, ...(blocker ? { reason: blocker } : {}), ...(demand ? { demand } : {}),
    ...(binding ? { binding } : {}), ...(credential ? { credential } : {}) }
}

function applyBundle(bundle: CapabilityStatus, member: CapabilityStatus, hasOwnBindings: boolean) {
  // A bundle may supply a binding, but never supplies a missing approval, credential or explicit manual selection.
  if (!bundle.discoverable || !bundle.binding || (!member.discoverable && (member.reason !== 'binding' || hasOwnBindings))) return
  if (member.discoverable && (member.demand || !bundle.demand)) return
  member.binding = bundle.binding
  member.bundleId = bundle.id
  member.bundleRevision = bundle.revision
  member.authorized = true
  member.discoverable = true
  delete member.reason
  if (!member.demand && bundle.demand) member.demand = 'bundle'
}

export function planCapabilities(catalog: readonly Capability[], context: CapabilityContext,
  grants: ReadonlyMap<string, CapabilityGrant> = new Map()) {
  let remaining = context.budgetTokens ?? 32768
  if (!Number.isSafeInteger(remaining) || remaining < 0) throw new CoreError('INVALID_INPUT', 'Enter a nonnegative capability token budget.')
  const statuses = catalog.map(item => initialStatus(item, context, grants))
  const byId = new Map(statuses.map(status => [status.id, status]))
  const leaves = new Map(catalog.filter(item => item.definition.kind !== 'bundle').map(item => [item.id, item]))
  const bundles = new Map<CapabilityStatus, Array<CapabilityStatus | undefined>>()
  for (const item of catalog) {
    if (item.definition.kind !== 'bundle') continue
    const bundle = byId.get(item.id)!
    const members = item.definition.members.map(id => leaves.has(id) ? byId.get(id) : undefined)
    bundles.set(bundle, members)
    for (const member of members) if (member) applyBundle(bundle, member, leaves.get(member.id)!.bindings.length > 0)
  }

  let instructionBytes = 0
  let toolCount = 0
  const loaded: Capability[] = []
  const priority = (item: Capability) => {
    const demand = byId.get(item.id)!.demand
    return demand === 'user' ? 0 : demand === 'requested' ? 2 : 1
  }
  for (const item of catalog.toSorted((left, right) => priority(left) - priority(right))) {
    const definition = item.definition
    const status = byId.get(item.id)!
    if (definition.kind === 'bundle' || !status.discoverable) continue
    if (!status.demand) {
      status.reason = 'on-demand'
      continue
    }
    if (definition.kind === 'mcp' && toolCount >= 8) {
      status.reason = 'tool-limit'
      continue
    }
    const text = definition.kind === 'skill' ? `\n\n${definition.instructions}`
      : JSON.stringify({ serverName: definition.tool.serverName, toolName: definition.tool.toolName })
    const tokens = estimateContextTokens(text) + (definition.kind === 'mcp' ? 96 : 0)
    const bytes = definition.kind === 'skill' ? Buffer.byteLength(text) : 0
    if (tokens > remaining || instructionBytes + bytes > 32768) {
      status.reason = 'budget'
      continue
    }
    remaining -= tokens
    instructionBytes += bytes
    if (definition.kind === 'mcp') toolCount++
    status.loaded = true
    loaded.push(item)
  }
  for (const [bundle, members] of bundles) {
    if (!bundle.discoverable) continue
    bundle.loaded = members.some(member => member?.loaded && (bundle.demand || member.bundleId === bundle.id))
    if (!members.some(member => member?.discoverable)) {
      bundle.discoverable = false
      bundle.reason = 'members'
    } else if (members.some(member => !member?.discoverable || bundle.demand && !member.loaded)) bundle.reason = 'partial'
    else if (!bundle.loaded) bundle.reason = 'on-demand'
  }
  return { loaded, statuses, remainingTokens: remaining, instructionBytes, toolCount }
}

