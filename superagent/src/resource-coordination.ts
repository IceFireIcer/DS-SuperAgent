import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { commandTransaction } from './commands.js'
import type { EnvironmentLocation, PreparedEnvironment } from './environment.js'
import type { Assignment } from './execution.js'
import type { Jobs } from './jobs.js'
import { CoreError, type Work } from './model.js'
import type { AsyncTx, Storage } from './storage.js'
import type { SubagentRecord, Subagents } from './subagents.js'

export interface WriteIntent { operation: 'write' | 'command'; path: string; configured?: boolean }

export function writeIntent(tool: string, args: Record<string, string>): WriteIntent | undefined {
  switch (tool) {
    case 'write_file':
    case 'stage_attachment': return { operation: 'write', path: args.path! }
    case 'run_office': return args.operation === 'docx-edit' ? { operation: 'write', path: args.output! } : undefined
    case 'run_command':
    case 'start_command': return { operation: 'command', path: args.path ?? '.', configured: true }
    case 'run_shell':
    case 'start_shell':
    case 'start_terminal': return { operation: 'command', path: args.path ?? '.' }
  }
}

interface Target {
  world: string
  path: string
  identity?: string
  baseline?: string
}

interface Claim extends Target {
  operation?: WriteIntent['operation']
  configured?: boolean
  id: string
  sourceInstanceId: string
  ticketId: string
  assignmentId: string
  generation: string
  runtimeToken: string
  turnId: string
  subagentId?: string
  subagentSessionId?: string
  subagentEnvironmentId?: string
  jobId?: string
  state: 'waiting' | 'writing' | 'held' | 'unknown'
  since: number
  sequence: number
}

export interface ResourceView {
  state: 'waiting' | 'writing' | 'unknown'
  assignmentId: string
  generation: string
  since: number
  jobId?: string
  subagentId?: string
  blockingTicketId?: string
  nextStep?: string
}

interface WriteRequest {
  assignment: Assignment
  turnId: string
  subagentId?: string
  intent: WriteIntent
  bound?: PreparedEnvironment
  signal: AbortSignal
  validate(tx: AsyncTx, waited: boolean): Promise<void>
  recheck(): Promise<void>
}

const prefix = 'resource-write:'
const sequenceKey = 'resource-write-sequence'

const fold = (path: string) => process.platform === 'win32' ? path.toLowerCase().replaceAll('\\', '/') : path

// A new file has no realpath yet. Resolve the longest existing ancestor, including short Windows directory names.
async function physicalPath(path: string): Promise<string> {
  const suffix: string[] = []
  for (;;) {
    try { return resolve(await realpath(path), ...suffix) }
    catch (error) {
      const parent = dirname(path)
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw error
      suffix.unshift(basename(path))
      path = parent
    }
  }
}

async function commandScope(root: string, cwd: string) {
  const part = relative(root, cwd)
  const base = part === '..' || part.startsWith('..' + sep) || isAbsolute(part) ? cwd : root
  // A worktree's .git is a file. Never collapse linked checkouts onto their common Git administration directory.
  for (let current = base; ; current = dirname(current)) {
    try {
      await lstat(join(current, '.git'))
      return current
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (current === dirname(current)) return base
  }
}

export async function writeTarget(location: EnvironmentLocation, intent: WriteIntent, bound?: PreparedEnvironment,
  signal?: AbortSignal): Promise<Target> {
  const { operation, path } = intent
  if (!path || typeof path !== 'string' || path.includes('\0') || Buffer.byteLength(path) > 1024 || path.split(/[\\/]/u).includes('..')) {
    throw new CoreError('PATH_DENIED', 'Use a bounded path in the authorized working directory.')
  }
  const root = bound?.cwd ?? location.root
  if (location.kind === 'remote') {
    // The device owns path resolution. Never probe a device path on the Host.
    const windows = !root.startsWith('/') && win32.isAbsolute(root)
    const paths = windows ? win32 : posix
    const target = paths.resolve(root, operation === 'command' ? '.' : path)
    return { world: 'device:' + location.deviceId, path: windows ? target.toLowerCase().replaceAll('\\', '/') : target }
  }
  const actual = bound?.resolveWriteTarget ? await bound.resolveWriteTarget(path, operation, signal) : resolve(root, path)
  try {
    const resolved = await physicalPath(actual)
    const target = operation === 'command' ? await commandScope(await realpath(root), resolved) : resolved
    const info = await stat(target, { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    const key = { world: 'local', path: fold(target) }
    if (!info) return { ...key, baseline: 'missing' }
    const identity = [info.dev, info.ino, info.birthtimeNs].join(':')
    return { ...key, ...(info.ino ? { identity } : {}),
      baseline: operation === 'command' ? identity : [identity, info.size, info.mtimeNs, info.ctimeNs].join(':') }
  } catch {
    throw new CoreError('RESOURCE_UNAVAILABLE', 'The physical write target could not be verified.')
  }
}

function overlaps(left: Target, right: Target) {
  if (left.world !== right.world) return false
  if (left.identity && left.identity === right.identity) return true
  const contains = (a: string, b: string) => a === b || b.startsWith(a.endsWith('/') ? a : a + '/')
  return contains(left.path, right.path) || contains(right.path, left.path)
}

function sameWriter(left: Claim, right: Claim) {
  return left.ticketId === right.ticketId && left.assignmentId === right.assignmentId && left.generation === right.generation
    && left.runtimeToken === right.runtimeToken && left.subagentId === right.subagentId
}

type ActiveClaim = Claim & { runningJob?: boolean }

function blocker(claims: ActiveClaim[], request: Claim) {
  const conflicts = claims.filter(other => other.id !== request.id && overlaps(request, other))
  const owner = conflicts.find(other => {
    if (other.state === 'waiting') return false
    if (other.state !== 'held') return true
    // A Worker can start its other configured jobs and verify the result while its preview stays live.
    // Every job keeps its own reservation against file edits, shell commands and other writers.
    if (other.jobId) return !(other.runningJob && other.configured && request.configured && !request.subagentId
      && other.operation === 'command' && request.operation === 'command'
      && other.turnId === request.turnId && sameWriter(other, request)
      && other.path === request.path && other.baseline && other.baseline === request.baseline)
    if (sameWriter(other, request)) return false
    // Two independent file writers can both need the checkout next. Let only the earlier
    // command proceed. Keep both file reservations and verify the waiting writer's output again.
    const queuedUpgrade = request.operation === 'command' && !request.subagentId && !other.subagentId
      && other.world === 'local' && other.baseline && conflicts.some(waiter => waiter.state === 'waiting'
        && waiter.operation === 'command' && waiter.path === request.path && waiter.sequence > request.sequence
        && waiter.turnId === other.turnId && sameWriter(waiter, other))
    return !queuedUpgrade
  })
  if (owner) return owner
  // A writer must be able to finish validation before a waiter for its own output can advance.
  return conflicts.find(earlier => earlier.state === 'waiting' && earlier.sequence < request.sequence
    && !claims.some(held => held.state === 'held' && sameWriter(held, request) && overlaps(held, earlier)))
}

// Independent writers can request one another's files or upgrade to a checkout-wide command.
function closesCycle(claims: Claim[], request: Claim, owner: Claim) {
  const pending = [owner]
  const visited = new Set<string>()
  while (pending.length) {
    const writer = pending.pop()!
    if (visited.has(writer.id)) continue
    visited.add(writer.id)
    for (const waiter of claims) {
      if (waiter.state !== 'waiting' || !sameWriter(waiter, writer)) continue
      const next = blocker(claims, waiter)
      if (!next) continue
      if (sameWriter(next, request)) return true
      pending.push(next)
    }
  }
  return false
}

async function claimsIn(tx: AsyncTx) {
  const claims: Claim[] = []
  let after = prefix
  for (;;) {
    const page = await tx.scan<Claim>('work-command', { after, limit: 100 })
    for (const entry of page.items) {
      if (!entry.id.startsWith(prefix)) break
      claims.push(entry.value)
    }
    if (!page.cursor?.startsWith(prefix)) break
    after = page.cursor
  }
  return claims.sort((a, b) => a.sequence - b.sequence)
}

export async function assertUnoccupiedIn(tx: AsyncTx, root: string, path: string) {
  const target = await writeTarget({ id: 'work-integration', root, kind: 'local' }, { operation: 'write', path })
  if ((await claimsIn(tx)).some(claim => overlaps(claim, target))) {
    throw new CoreError('RESOURCE_CONFLICT', 'Wait for the earlier writer to finish, then review the current target and index.')
  }
}

async function visibleBlocker(tx: AsyncTx, trigger: Work['trigger'], ticketId: string) {
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const other = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  return other && trigger.source.kind === other.source.kind && trigger.source.actorId === other.source.actorId
    && trigger.source.sourceInstanceId === other.source.sourceInstanceId && trigger.workspace?.projectId === other.workspace?.projectId
    && trigger.workspace?.workspaceId === other.workspace?.workspaceId ? ticketId : undefined
}

export class WriteResources {
  private readonly active = new AsyncLocalStorage<string>()
  private readonly closing = new AbortController()

  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly sourceInstanceId: string,
    private readonly runtimeToken: string, private readonly jobs?: Jobs, private readonly subagents?: Subagents) {}

  close() { this.closing.abort() }

  // Bind the claim inside the durable launch transaction, before a process can outlive the Worker turn.
  async bindJobIn(tx: AsyncTx, jobId: string) {
    const id = this.active.getStore()
    const claim = id && await tx.get<Claim>('work-command', id)
    if (!claim || claim.state !== 'writing') throw new CoreError('STALE_ASSIGNMENT', 'The command lost its write reservation.')
    await tx.replace('work-command', claim.id, { ...claim, jobId, state: 'held' })
  }

  private async reconcile(tx: AsyncTx, recover = false) {
    const active: ActiveClaim[] = []
    for (const claim of await claimsIn(tx)) {
      const ownSource = claim.sourceInstanceId === this.sourceInstanceId
      const prior = recover && ownSource && claim.runtimeToken !== this.runtimeToken
      let remove = false
      let unknown = false
      if (claim.jobId) {
        const job = await this.jobs?.getRaw(tx, claim.ticketId, claim.jobId)
        remove = job?.state === 'exited' || job?.state === 'cancelled' || job?.state === 'unknown' && job.remote?.rangeSettled === true
        if (!remove && job?.state === 'unknown') {
          const preview = await tx.get<{ state: string }>('preview', JSON.stringify(['preview', claim.ticketId]) + ':' + claim.jobId)
          remove = preview?.state === 'resolved'
        }
        unknown = !job || job.state === 'unknown' || ownSource && job.runtimeToken !== this.jobs?.runtimeToken
        // Only Jobs can adopt a live range. Follow that exact job across a Host takeover and reassignment.
        if (ownSource && job && !remove && !unknown && job.assignmentId && job.generation
          && (claim.assignmentId !== job.assignmentId || claim.generation !== job.generation || claim.runtimeToken !== this.runtimeToken)) {
          const adopted = { ...claim, assignmentId: job.assignmentId, generation: job.generation, runtimeToken: this.runtimeToken }
          await tx.replace('work-command', claim.id, adopted)
          active.push(adopted)
          continue
        }
        if (ownSource && !unknown && job?.state === 'running' && job.background && job.environmentKind === 'local'
          && job.assignmentId === claim.assignmentId && job.generation === claim.generation && this.jobs?.hasLiveRange(claim.jobId)) {
          active.push({ ...claim, runningJob: true })
          continue
        }
      } else if (claim.subagentId && claim.state === 'held') {
        // A bounded history page may no longer include this child. Reconcile by its exact identity.
        const child = prior && this.subagents ? await this.subagents.get(tx, claim.ticketId, claim.subagentId)
          : await tx.get<SubagentRecord>('subagent', JSON.stringify(['subagent', claim.ticketId]) + ':' + claim.subagentId)
        const identityMatches = !!child && child.id === claim.subagentId && child.ticketId === claim.ticketId
          && child.assignmentId === claim.assignmentId && child.generation === claim.generation
          && (!claim.subagentSessionId || child.sessionId === claim.subagentSessionId)
          && (!claim.subagentEnvironmentId || child.environmentId === claim.subagentEnvironmentId)
        remove = identityMatches && child.phase === 'settled' && ['cancelled', 'completed', 'failed'].includes(child.state)
          && child.cleanupConfirmedAt !== undefined && child.cleanupConfirmedAt >= child.startedAt
          && child.finishedAt !== undefined && child.finishedAt >= child.cleanupConfirmedAt
        unknown = !identityMatches || child.state !== 'running' && child.state !== 'cancelling' || child.phase === 'cleanup'
      } else if (prior) {
        remove = claim.state === 'waiting' || claim.state === 'held'
        unknown = claim.state === 'writing'
      }
      if (remove) {
        await tx.remove('work-command', claim.id)
        continue
      }
      if (unknown && claim.state === 'writing') await tx.replace('work-command', claim.id, { ...claim, state: 'unknown' })
      active.push(unknown ? { ...claim, state: 'unknown' } : claim)
    }
    return active
  }

  async recover() {
    await commandTransaction(this.storage, this.instanceId, async tx => { await this.reconcile(tx, true) })
  }

  async viewIn(tx: AsyncTx, ticketId: string, trigger: Work['trigger']): Promise<ResourceView[]> {
    const claims = await this.reconcile(tx)
    const views: ResourceView[] = []
    for (const claim of claims) {
      if (claim.ticketId !== ticketId) continue
      const owner = claim.state === 'waiting' && blocker(claims, claim)
      const blockingTicketId = owner && await visibleBlocker(tx, trigger, owner.ticketId)
      const unconfirmed = claim.state === 'unknown' || owner && owner.state === 'unknown'
      const nextStep = unconfirmed ? 'Confirm the previous writer has stopped before continuing.'
        : claim.state === 'waiting' ? 'Wait for the earlier write, then recheck the baseline, permissions and pauses.' : undefined
      views.push({ state: claim.state === 'held' ? 'writing' : claim.state, assignmentId: claim.assignmentId,
        generation: claim.generation, since: claim.since, ...(claim.jobId ? { jobId: claim.jobId } : {}),
        ...(claim.subagentId ? { subagentId: claim.subagentId } : {}), ...(blockingTicketId ? { blockingTicketId } : {}),
        ...(nextStep ? { nextStep } : {}) })
    }
    return views
  }

  async pendingIn(tx: AsyncTx, ticketId: string) {
    return (await this.reconcile(tx)).some(claim => claim.ticketId === ticketId && (claim.state === 'writing' || claim.state === 'unknown'))
  }

  async finishTurn(turnId: string) {
    await commandTransaction(this.storage, this.instanceId, async tx => {
      for (const claim of await claimsIn(tx)) {
        if (claim.turnId === turnId && !claim.jobId && !claim.subagentId && (claim.state === 'held' || claim.state === 'waiting')) {
          await tx.remove('work-command', claim.id)
        }
      }
    })
  }

  private async acquire(tx: AsyncTx, request: WriteRequest, target: Target, id: string, waited: boolean) {
    const claims = await this.reconcile(tx)
    let claim = claims.find(item => item.id === id)
    if (!claim) {
      if (waited) throw new CoreError('STALE_ASSIGNMENT', 'The queued write is no longer current.')
      await request.validate(tx, false)
      const sequence = (await tx.get<number>('work-command', sequenceKey) ?? 0) + 1
      if (!await tx.replace('work-command', sequenceKey, sequence)) await tx.insert('work-command', sequenceKey, sequence)
      const { assignment, turnId, subagentId } = request
      const child = subagentId ? await tx.get<SubagentRecord>('subagent', JSON.stringify(['subagent', assignment.ticketId]) + ':' + subagentId) : undefined
      if (subagentId && (child?.id !== subagentId || child.state !== 'running' || !child.sessionId || child.ticketId !== assignment.ticketId
        || child.assignmentId !== assignment.id || child.generation !== assignment.generation || child.environmentId !== assignment.environment?.id)) {
        throw new CoreError('SUBAGENT_CANCELLED', 'The delegated writer has no current running child Session.')
      }
      claim = { ...target, operation: request.intent.operation, ...(request.intent.configured ? { configured: true } : {}),
        id, sequence, turnId, state: 'waiting', since: Date.now(), runtimeToken: this.runtimeToken,
        sourceInstanceId: this.sourceInstanceId, ticketId: assignment.ticketId, assignmentId: assignment.id,
        generation: assignment.generation, ...(child ? { subagentId: child.id, subagentSessionId: child.sessionId,
          subagentEnvironmentId: child.environmentId } : {}) }
      await tx.insert('work-command', id, claim)
    }
    if (claim.state === 'writing') return true
    if (claim.state !== 'waiting') throw new CoreError('STALE_ASSIGNMENT', 'The write reservation is no longer available.')
    if (!waited) claims.push(claim)
    const owner = blocker(claims, claim)
    if (owner) {
      if (closesCycle(claims, claim, owner)) {
        throw new CoreError('RESOURCE_CONFLICT', 'Finish this turn before retrying the overlapping write.')
      }
      return false
    }
    if (waited) {
      await request.validate(tx, true)
      if (claim.operation === 'command' && claim.world === 'local') {
        for (const held of claims) {
          if (held.state !== 'held' || held.jobId || held.turnId !== claim.turnId || !sameWriter(held, claim)) continue
          const current = await writeTarget(request.assignment.environment!, { operation: 'write', path: held.path })
          if (held.path !== current.path || !held.baseline || held.baseline !== current.baseline) {
            throw new CoreError('RESOURCE_BASELINE_CHANGED', 'An earlier command changed this output. Read it again before verification.')
          }
        }
      }
    }
    await tx.replace('work-command', id, { ...claim, state: 'writing' })
    return true
  }

  async run<T>(request: WriteRequest, perform: () => Promise<T>): Promise<T> {
    const signal = AbortSignal.any([request.signal, this.closing.signal])
    const inspect = () => writeTarget(request.assignment.environment!, request.intent, request.bound, signal)
    signal.throwIfAborted()
    const target = await inspect()
    const id = prefix + randomUUID()
    let waited = false
    let completed = false
    let unknown = false
    try {
      while (!await commandTransaction(this.storage, this.instanceId, tx => this.acquire(tx, request, target, id, waited))) {
        waited = true
        await delay(100, undefined, { signal })
      }
      if (waited) {
        await request.recheck()
        const current = await inspect()
        if (!target.baseline || target.path !== current.path || target.world !== current.world || target.baseline !== current.baseline) {
          throw new CoreError('RESOURCE_BASELINE_CHANGED', 'The target changed while queued. Read the current version before retrying.')
        }
        await this.storage.transaction(this.instanceId, tx => request.validate(tx, true))
      }
      signal.throwIfAborted()
      try {
        const result = await this.active.run(id, perform)
        completed = true
        return result
      } catch (error) {
        unknown = error instanceof CoreError && ['COMMAND_UNKNOWN', 'COMMIT_UNKNOWN', 'UNKNOWN_OUTCOME', 'DEVICE_UNAVAILABLE',
          'DEVICE_FAILED', 'DEVICE_AUTH_FAILED', 'COMMAND_ABORTED', 'OPERATION_OUTCOME_UNKNOWN'].includes(error.code)
        throw error
      }
    } finally {
      const written = completed && request.intent.operation === 'write' ? await inspect().catch(() => undefined) : undefined
      await commandTransaction(this.storage, this.instanceId, async tx => {
        const claim = await tx.get<Claim>('work-command', id)
        if (!claim || claim.jobId) return
        if (unknown || completed && request.intent.operation === 'write') {
          await tx.replace('work-command', id, { ...claim, baseline: written?.baseline, state: unknown ? 'unknown' : 'held' })
        } else await tx.remove('work-command', id)
      })
    }
  }
}
