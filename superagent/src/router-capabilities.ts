import { createHash } from 'node:crypto'
import { withCapabilityInstructions, type CapabilityLibrary } from './capability-library.js'
import { validateRequiredCapabilities } from './capability-locations.js'
import { restrictedCapabilityPhase } from './capability-policy.js'
import { canonicalJson } from './commands.js'
import type { RoleConfigView, RoleProfile } from './config.js'
import type { Assignment } from './execution.js'
import { CoreError, type Work } from './model.js'
import type { ProductWorkspaces } from './product-workspaces.js'
import type { AsyncTx, Storage } from './storage.js'
import { worktreeScopeIn } from './worktree.js'
import type { EnvironmentLocation } from './environment.js'
import { assertExpectedPairingIn, type MainWorkBrief, type MainWorkItem, type WorkRouterBinding, type WorkRouterSessionState } from './work-delegation.js'

export type RouterCapabilityPhase = 'planning' | 'dispatch' | 'answer' | 'delivery' | 'status' | 'assessment' | 'classification' | 'preparation'

export interface RouterCapabilityRequest {
  storage: Storage
  instanceId: string
  config: RoleConfigView
  library?: CapabilityLibrary | undefined
  workspaces?: Pick<ProductWorkspaces, 'assertCurrentIn' | 'assertPairingIn'> | undefined
  phase: RouterCapabilityPhase
  brief?: MainWorkBrief | undefined
  ticketId?: string | undefined
  workItemId?: string | undefined
  binding?: WorkRouterBinding | undefined
  routerScope?: string | undefined
  budgetTokens?: number | undefined
}

export interface RouterCapabilities extends RoleConfigView {
  routerScope?: string
  injectedSkills?: readonly string[]
  revalidate(): Promise<void>
  revalidateIn(tx: AsyncTx): Promise<void>
}

export function restrictedRouterProfile<T extends Pick<RoleProfile, 'instructions' | 'skills'>>(profile: T): T {
  return { ...profile, instructions: '', skills: [] }
}

interface TicketLink { workBriefId: string; workItemId?: string; ticketId?: string }

async function ticketScope(tx: AsyncTx, ticketId: string) {
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (!ticket || ticket.id !== ticketId || ticket.instanceId !== tx.instanceId || !trigger
    || trigger.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId) {
    throw new CoreError('INCOMPLETE_STATE', 'The Router needs a verified Ticket and original request.')
  }
  const link = await tx.get<TicketLink>('work-ticket', ticketId)
  if (link?.ticketId && link.ticketId !== ticketId) {
    throw new CoreError('INCOMPLETE_STATE', 'The work link belongs to another Ticket.')
  }
  if (link?.workItemId) {
    const item = await tx.get<MainWorkItem>('work-item', link.workItemId)
    const reverse = await tx.get<TicketLink>('work-item-ticket', link.workItemId)
    if (!item || item.id !== link.workItemId || item.workBriefId !== link.workBriefId || reverse?.ticketId !== ticketId
      || reverse.workBriefId && reverse.workBriefId !== link.workBriefId || reverse.workItemId && reverse.workItemId !== item.id) {
      throw new CoreError('INCOMPLETE_STATE', 'The Ticket has no verifiable work item.')
    }
  }
  return { trigger, link, directionVersion: ticket.directionVersion }
}

async function readScope(tx: AsyncTx, request: RouterCapabilityRequest) {
  const { instanceId, binding, ticketId, phase } = request
  if (tx.instanceId !== instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Router belongs to another Instance.')
  const ticket = ticketId ? await ticketScope(tx, ticketId) : undefined
  const trigger = ticket?.trigger
  const link = ticket?.link
  const briefId = ticket ? link?.workBriefId : request.brief?.id ?? binding?.workBriefId
  const brief = briefId ? await tx.get<MainWorkBrief>('work-brief', briefId) : undefined
  // A single-item receipt written before work splitting used the brief ID as the item ID.
  const workItemId = link?.workItemId ?? link?.workBriefId
  if (briefId && (!brief || brief.instanceId !== instanceId || brief.id !== briefId)
    || request.brief && (request.brief.instanceId !== instanceId || request.brief.id !== briefId)
    || request.workItemId && request.workItemId !== workItemId
    || binding?.workBriefId && binding.workBriefId !== briefId
    || binding && binding.routerSessionId !== brief?.routerSessionId) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Router request does not match the accepted work.')
  }
  if (binding) {
    const state = await tx.get<WorkRouterSessionState>('work-router-state', binding.routerSessionId)
    if (!state || state.pendingHandoffId || state.sessionId !== binding.sessionId || state.generation !== binding.generation) {
      throw new CoreError('STALE_ROUTER', 'This Router generation no longer has scheduling authority.')
    }
  }
  const child = brief?.isolation && trigger && workItemId ? await worktreeScopeIn(tx, brief, workItemId, trigger) : undefined
  if (brief && trigger && (brief.authorization.actorId !== trigger.source.actorId
    || brief.authorization.sourceInstanceId !== trigger.source.sourceInstanceId
    || brief.expectedPairedAt !== trigger.expectedPairedAt
    || canonicalJson(brief.workerNode ?? null) !== canonicalJson(trigger.workerNode ?? null)
    || (child?.checkout.environmentId ?? brief.environmentId) !== trigger.environmentId || (brief.target ?? 'local-only') !== (trigger.target ?? 'local-only')
    || canonicalJson(brief.workspace ?? null) !== canonicalJson(trigger.workspace ?? null)
    || canonicalJson(brief.capabilities ?? []) !== canonicalJson(trigger.capabilities ?? []))) {
    throw new CoreError('GRANT_DENIED', 'The Ticket and the accepted work have different execution constraints.')
  }
  const workspace = brief?.workspace ?? trigger?.workspace
  // Dispatch checks the requested target. Answer and delivery follow the current Assignment after a handoff.
  const assigned = ticketId && phase !== 'dispatch' ? await tx.get<Assignment>('assignment', ticketId) : undefined
  if (assigned && assigned.ticketId !== ticketId) {
    throw new CoreError('INCOMPLETE_STATE', 'The Assignment belongs to another Ticket.')
  }
  await assertExpectedPairingIn(tx, request.workspaces, brief ?? trigger ?? {}, assigned)
  const location: EnvironmentLocation | undefined = assigned?.environment ?? (child ? { id: child.checkout.environmentId,
    kind: 'local', root: child.creation.path } : workspace?.environment)
  if (child && (location?.id !== child.checkout.environmentId || location.root !== child.creation.path)) {
    throw new CoreError('WORKTREE_CHANGED', 'The Router needs the original authorized worktree.')
  }
  const environmentId = location?.id ?? brief?.environmentId ?? trigger?.environmentId
  const target = trigger?.target ?? brief?.target ?? 'local-only'
  if (location && (target === 'local-only' && location.kind !== 'local'
    || target === 'remote-only' && location.kind !== 'remote')) {
    throw new CoreError('ENVIRONMENT_DENIED', 'The Assignment does not match the accepted execution target.')
  }
  if (workspace) {
    if (!request.workspaces || workspace.environmentId !== (brief ?? trigger)?.environmentId || !child && (workspace.environmentId !== environmentId
      || location?.kind !== workspace.environment.kind || location.root !== workspace.environment.root
      || location.deviceId !== workspace.environment.deviceId || location.deviceIncarnation !== workspace.environment.deviceIncarnation)) {
      throw new CoreError('ENVIRONMENT_DENIED', 'The Router needs the authorized project environment.')
    }
    await request.workspaces.assertCurrentIn(tx, workspace)
  }
  const environmentKind = location?.kind ?? (target === 'auto' ? undefined : target === 'remote-only' ? 'remote' : 'local')
  const requiredCapabilities = validateRequiredCapabilities(trigger?.capabilities ?? brief?.capabilities)
  const identity = { workBriefId: briefId, workItemId, environmentId, environmentKind, target, requiredCapabilities,
    workspaceId: workspace?.workspaceId, projectId: workspace?.projectId } as const
  const authority = canonicalJson([brief?.mainId ?? null, brief?.routerSessionId ?? null, brief?.authorization ?? null,
    trigger?.source ?? null, trigger?.id ?? null, ticket?.directionVersion ?? null, trigger?.pathGrantVersion ?? null,
    trigger?.pathGrants ?? brief?.pathGrants ?? [], workspace ?? null, location ?? null, assigned?.generation ?? null,
    brief?.expectedPairedAt ?? trigger?.expectedPairedAt ?? null])
  return { identity, authority }
}

/** Resolve one immutable role snapshot. Only the authority, never the role configuration, is re-read mid-turn. */
export async function resolveRouterCapabilities(options: RouterCapabilityRequest): Promise<RouterCapabilities> {
  const { storage, instanceId, phase, library, routerScope, budgetTokens } = options
  const config = structuredClone(options.config)
  const binding = options.binding && structuredClone(options.binding)
  const request = { ...options, binding, brief: options.brief && structuredClone(options.brief) }
  const restricted = restrictedCapabilityPhase(phase)
  if (!restricted && !options.ticketId && !options.brief && !binding?.workBriefId) {
    throw new CoreError('INCOMPLETE_STATE', 'A Router work turn requires its accepted brief or Ticket.')
  }
  const initial = await storage.transaction(instanceId, tx => readScope(tx, request))
  const { identity } = initial
  const context = restricted ? undefined : await library?.runtime({ role: 'router', phase,
    ...(binding ? { routerSessionId: binding.routerSessionId, sessionId: binding.sessionId, generation: String(binding.generation) } : {}),
    ...(identity.workItemId ? { workItemId: identity.workItemId } : {}),
    ...(identity.workspaceId ? { workspaceIds: [identity.workspaceId] } : {}),
    ...(identity.projectId ? { projectIds: [identity.projectId] } : {}),
    ...(identity.environmentId ? { environmentId: identity.environmentId } : {}),
    ...(identity.environmentKind ? { environmentKind: identity.environmentKind } : {}),
    ...(budgetTokens === undefined ? {} : { budgetTokens }),
  })
  const revalidateIn = async (tx: AsyncTx) => {
    const current = await readScope(tx, request)
    if (initial.authority !== current.authority || JSON.stringify(identity) !== JSON.stringify(current.identity)) {
      throw new CoreError('GRANT_DENIED', 'The Router work scope changed before the next call.')
    }
    await context?.revalidateIn(tx)
  }
  const revalidate = async () => {
    await storage.transaction(instanceId, revalidateIn)
    await context?.recordLoaded()
  }
  // Unlinked notices already carry the Ticket ID in each message and may share a system prompt.
  const details = { role: 'router', phase, ...identity, ticketId: routerScope && !identity.workBriefId ? undefined : options.ticketId,
    generation: binding?.generation, configurationRevision: config.revision, capabilityVersion: context?.loadedVersion }
  const router = restricted ? restrictedRouterProfile(config.roles.router)
    : withCapabilityInstructions(config.roles.router, [`Router scope ${JSON.stringify(details)}`, ...context?.instructions ?? []])
  const batch = routerScope && !restricted ? createHash('sha256').update(canonicalJson([routerScope, config.revision,
    router.model, router.instructions, router.skills, binding?.routerSessionId ?? null])).digest('hex') : undefined
  return { ...config, roles: { ...config.roles, router }, ...(batch ? { routerScope: batch } : {}),
    ...(context ? { injectedSkills: context.injectedSkills } : {}), revalidate, revalidateIn }
}
