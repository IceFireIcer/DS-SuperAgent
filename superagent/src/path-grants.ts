import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { EnvironmentLocation } from './environment.js'
import type { Assignment } from './execution.js'
import { CoreError, identifier, type PathGrant, type PathGrantOperation, type Work } from './model.js'
import { protectedPath } from './path-safety.js'
import type { AsyncTx } from './storage.js'

const pathGrantOperations: readonly PathGrantOperation[] = ['read', 'write', 'search', 'command']
const maxPathGrants = 8
const pathKey = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path

export interface PathGrantBinding {
  ticketId: string
  directionVersion: number
  assignmentId: string
  generation: string
  environment: EnvironmentLocation
  // An empty list means the answer approved nothing. The first matching turn consumes this field.
  pendingApproval?: PathGrant[]
}

export type GrantTrigger = Work['trigger'] & { pathGrantBinding?: PathGrantBinding }

function sameLocation(left: EnvironmentLocation | undefined, right: EnvironmentLocation) {
  return left?.kind === 'local' && right?.kind === 'local' && left.id === right.id && left.root === right.root
    && left.version === right.version && left.fingerprint === right.fingerprint
}

function matchesAssignment(binding: PathGrantBinding, assignment: Assignment) {
  return binding.ticketId === assignment.ticketId && binding.assignmentId === assignment.id
    && binding.generation === assignment.generation && sameLocation(assignment.environment, binding.environment)
}

// Only an answer to a waiting question can retain the preceding direction's still-valid grants.
export function retainedPathGrants(trigger: GrantTrigger, previousDirectionVersion: number, assignment: Assignment | undefined) {
  if (!assignment || assignment.environment?.kind !== 'local' || !trigger.pathGrants?.length
    || trigger.pathGrantVersion !== previousDirectionVersion || trigger.target === 'remote-only'
    || trigger.environmentId && trigger.environmentId !== assignment.environment.id) return
  const binding = trigger.pathGrantBinding
  if (!binding || binding.pendingApproval !== undefined || binding.directionVersion !== previousDirectionVersion
    || !matchesAssignment(binding, assignment)) return
  return normalizePathGrants(trigger.pathGrants)
}

export async function saveTaskPathGrantsIn(tx: AsyncTx, ticketId: string, trigger: GrantTrigger, grants: PathGrant[],
  directionVersion: number, binding?: PathGrantBinding) {
  const next: GrantTrigger = { ...trigger, pathGrantVersion: directionVersion }
  if (grants.length) next.pathGrants = structuredClone(grants)
  else delete next.pathGrants
  if (binding) next.pathGrantBinding = binding
  else delete next.pathGrantBinding
  if (!await tx.replace('trigger', trigger.id, next)) throw new CoreError('INCOMPLETE_STATE', 'The Ticket path grant trigger is missing.')
  const link = await tx.get<{ workBriefId: string }>('work-ticket', ticketId)
  if (!link) return
  const brief = await tx.get<{ pathGrants?: PathGrant[] }>('work-brief', link.workBriefId)
  if (!brief) return
  if (grants.length) brief.pathGrants = structuredClone(grants)
  else delete brief.pathGrants
  await tx.replace('work-brief', link.workBriefId, brief)
}

async function liveGrantTrigger(tx: AsyncTx, assignment: Assignment, original: Work['trigger'], directionVersion?: number) {
  const version = original.pathGrantVersion
  if (!original.pathGrants?.length || version === undefined || !Number.isSafeInteger(version) || version < 1
    || directionVersion !== undefined && directionVersion !== version
    || original.instanceId !== tx.instanceId || assignment.environment?.kind !== 'local') return
  const ticket = await tx.get<Work['ticket']>('ticket', assignment.ticketId)
  if (ticket?.state !== 'open' || ticket.constraint || ticket.id !== assignment.ticketId || ticket.instanceId !== tx.instanceId
    || ticket.triggerId !== original.id || (ticket.directionVersion ?? 1) !== version) return
  const current = await tx.get<Assignment>('assignment', ticket.id)
  if (current?.state !== 'running' || current.ticketId !== ticket.id || current.id !== assignment.id
    || current.generation !== assignment.generation || !sameLocation(current.environment, assignment.environment)) return
  const trigger = await tx.get<GrantTrigger>('trigger', ticket.triggerId)
  if (!trigger?.pathGrants?.length || trigger.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId
    || trigger.pathGrantVersion !== version || trigger.environmentId && trigger.environmentId !== assignment.environment.id
    || trigger.environmentId !== original.environmentId || trigger.target === 'remote-only') return
  // A background wake can reuse a bound direction, but cannot claim a queued follow-up's first turn.
  const binding = trigger.pathGrantBinding
  if (directionVersion === undefined && version > 1
    && (!binding || binding.directionVersion !== version || binding.pendingApproval !== undefined)) return
  return trigger
}

function intersectPathGrants(grants: readonly PathGrant[], allowed: readonly PathGrant[]) {
  const result: PathGrant[] = []
  for (const grant of grants) {
    const match = allowed.find(entry => pathKey(entry.path) === pathKey(grant.path))
    const operations = grant.operations.filter(operation => match?.operations.includes(operation))
    if (operations.length) result.push({ path: grant.path, operations })
  }
  return result
}

/** Pin the first local execution of a grant direction, including grants saved before bindings existed. */
export async function bindPathGrantsIn(tx: AsyncTx, assignment: Assignment, original: Work['trigger'],
  directionVersion?: number): Promise<PathGrant[]> {
  const trigger = await liveGrantTrigger(tx, assignment, original, directionVersion)
  if (!trigger || !assignment.environment || !trigger.pathGrantVersion) return []
  const saved = trigger.pathGrantBinding
  if (saved && (saved.directionVersion > trigger.pathGrantVersion || saved.ticketId !== assignment.ticketId
    || !sameLocation(assignment.environment, saved.environment))) return []
  let current = normalizePathGrants(trigger.pathGrants) ?? []
  const previous = saved && !matchesAssignment(saved, assignment) ? saved : undefined
  if (previous) {
    if (previous.directionVersion !== trigger.pathGrantVersion || previous.pendingApproval === undefined) return []
    current = intersectPathGrants(current, previous.pendingApproval)
  }
  // Never prepare an operation added after this turn's trigger was loaded.
  const grants = intersectPathGrants(current, original.pathGrants ?? [])
  if (saved?.pendingApproval === undefined && (!grants.length || saved?.directionVersion === trigger.pathGrantVersion)) return grants
  identifier(assignment.id, 'assignmentId')
  identifier(assignment.generation, 'generation')
  const pathGrantBinding: PathGrantBinding = { ticketId: assignment.ticketId, directionVersion: trigger.pathGrantVersion,
    assignmentId: assignment.id, generation: assignment.generation, environment: structuredClone(assignment.environment) }
  if (previous) {
    await saveTaskPathGrantsIn(tx, assignment.ticketId, trigger, current, trigger.pathGrantVersion, pathGrantBinding)
  } else if (!await tx.replace('trigger', trigger.id, { ...trigger, pathGrantBinding })) return []
  return grants
}

function containsPath(root: string, path: string) {
  const part = relative(root, path)
  return part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part)
}

/** Recheck the exact operation. LocalEnvironment still resolves the file type, links and protected roots. */
export async function assertPathGrantIn(tx: AsyncTx, assignment: Assignment, original: Work['trigger'],
  operation: PathGrantOperation, path: string, directionVersion?: number) {
  if (!isAbsolute(path) || assignment.environment && containsPath(assignment.environment.root, path)) return
  const trigger = await liveGrantTrigger(tx, assignment, original, directionVersion)
  const binding = trigger?.pathGrantBinding
  if (trigger && binding && binding.pendingApproval === undefined
    && binding.directionVersion === trigger.pathGrantVersion && matchesAssignment(binding, assignment)) {
    const covering = trigger.pathGrants?.filter(entry => containsPath(entry.path, path)) ?? []
    // A parent and a nested grant can authorize different operations. Match the same grant in both snapshots.
    if (covering.some(grant => grant.operations.includes(operation) && original.pathGrants?.some(entry =>
      pathKey(entry.path) === pathKey(grant.path) && entry.operations.includes(operation)))) return
    if (covering.length) throw new CoreError('PERMISSION_DENIED', 'The current path grant does not include this operation.')
  }
  throw new CoreError('PATH_DENIED', 'This path is outside the current Ticket, direction or execution authorization.')
}

export function normalizePathGrants(value: unknown): PathGrant[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length < 1 || value.length > maxPathGrants) {
    throw new CoreError('INVALID_INPUT', 'A task needs one to eight explicit path grants.')
  }
  const paths = new Set<string>()
  return Array.from(value, (entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new CoreError('INVALID_INPUT', `Path grant ${index + 1} must be an object.`)
    }
    const record = entry as Record<string, unknown>
    if (Object.keys(record).some(key => key !== 'path' && key !== 'operations')) {
      throw new CoreError('INVALID_INPUT', 'A path grant accepts only a path and operations.')
    }
    if (typeof record.path !== 'string' || !record.path.trim() || Buffer.byteLength(record.path) > 1024
      || /\p{Cc}|\p{Zl}|\p{Zp}/u.test(record.path) || !isAbsolute(record.path) || protectedPath(record.path)) {
      throw new CoreError('INVALID_INPUT', 'A path grant needs one absolute path of at most 1024 bytes.')
    }
    const path = resolve(record.path)
    const key = pathKey(path)
    if (protectedPath(path) || paths.has(key)) {
      throw new CoreError('INVALID_INPUT', 'Path grants cannot repeat paths or include protected locations.')
    }
    paths.add(key)
    const requested = record.operations
    if (!Array.isArray(requested) || requested.length < 1 || requested.length > pathGrantOperations.length
      || Array.from(requested).some(operation => typeof operation !== 'string'
        || !pathGrantOperations.includes(operation as PathGrantOperation))
      || new Set(requested).size !== requested.length) {
      throw new CoreError('INVALID_INPUT', 'Each path grant needs distinct read, write, search or command operations.')
    }
    const operations = pathGrantOperations.filter(operation => requested.includes(operation))
    return { path, operations: [...operations] }
  })
}

export function mergePathGrants(existing: readonly PathGrant[] | undefined, added: readonly PathGrant[]): PathGrant[] {
  const previous = existing?.length ? normalizePathGrants(existing) ?? [] : []
  const additions = added.length ? normalizePathGrants(added) ?? [] : []
  const paths = new Map(previous.map(grant =>
    [pathKey(grant.path), { path: grant.path, operations: new Set(grant.operations) }]))
  for (const grant of additions) {
    const key = pathKey(grant.path)
    const current = paths.get(key)
    const operations = current?.operations ?? new Set<PathGrantOperation>()
    for (const operation of grant.operations) operations.add(operation)
    paths.set(key, { path: current?.path ?? grant.path, operations })
  }
  if (paths.size > maxPathGrants) {
    throw new CoreError('INVALID_INPUT', `A task can have at most ${maxPathGrants} path grants.`)
  }
  return [...paths.values()].map(grant => ({ path: grant.path,
    operations: pathGrantOperations.filter(operation => grant.operations.has(operation)) }))
}
