import { CoreError, identifier, type DesktopSource, type IntakePolicy } from './model.js'
import type { Storage } from './storage.js'
import type { Engine } from './engine.js'
import { GitHubSource, type GitHubEvent } from './channels.js'
import { GitHubCliTransport, type GitHubCliTransportOptions } from './github-api.js'
import { isGitHubDeliveryComment } from './github-delivery.js'
import { GitHubPoller, type ChannelHealth, type GitHubTransport } from './pollers.js'
import { recordSourceEcho } from './source-events.js'

export interface GitHubRuntimeOptions {
  storage: Storage
  instanceId: string
  owner: string
  repo: string
  actorId: string
  allowedActorIds: string[]
  selfActorIds?: string[]
  postingActorId?: string
  intake?: IntakePolicy
  transport?: GitHubTransport
  cli?: GitHubCliTransportOptions
  intervalMs?: number
  maxBackoffMs?: number
  pollTimeoutMs?: number
}

class GitHubRuntimeSource extends GitHubSource {
  constructor(private readonly options: GitHubRuntimeOptions, engine: Engine) {
    const { storage, instanceId, owner, repo, postingActorId, selfActorIds } = options
    super(storage, instanceId, engine, { owner, repo, mainIntake: true,
      ...(postingActorId === undefined ? {} : { postingActorId }), ...(selfActorIds ? { selfActorIds } : {}) })
  }

  override async receive(event: GitHubEvent) {
    const { storage, instanceId, actorId, owner, repo, selfActorIds, postingActorId } = this.options
    if (event.repo !== `${owner}/${repo}` || !Number.isSafeInteger(event.number) || event.number < 1) {
      throw new CoreError('SOURCE_SCOPE_DENIED', 'The GitHub event is outside the configured repository scope.')
    }
    const sequence = /^(?:0|[1-9][0-9]{0,39})$/u.test(event.cursor)
    if (!sequence && !Number.isFinite(Date.parse(event.updatedAt))) {
      throw new CoreError('INVALID_INPUT', 'A GitHub observation needs a native sequence or update time.')
    }
    if (selfActorIds?.includes(event.authorId) || event.kind === 'comment' && event.authorId === postingActorId && isGitHubDeliveryComment(event.body)) {
      const objectId = event.kind === 'issue' ? `issue:${event.number}` : event.kind === 'pull_request' ? `pr:${event.number}`
        : `pr:${event.number}:${event.kind}:${event.id}`
      // The parent receiver advances the cursor when it suppresses an echo. Commit the reason first.
      await recordSourceEcho(storage, instanceId, `github:${event.deliveryId}`, {
        source: { kind: 'github', sourceInstanceId: this.sourceInstanceId, actorId }, threadId: `${this.sourceInstanceId}#${event.number}`, objectId,
        type: event.action === 'deleted' ? 'deleted' : event.action === 'edited' || event.action === 'synchronize' ? 'edited' : 'created',
        version: { order: sequence ? 'sequence' : 'opaque', value: event.cursor }, authorId: event.authorId,
        authorKind: event.authorKind ?? (event.authorId.endsWith('[bot]') ? 'bot' : 'human'),
        addressing: event.kind === 'review' || event.kind === 'comment' ? 'mention' : 'direct',
      })
    }
    if (event.kind === 'ci') return super.receive({ ...event, authorKind: 'ci' })
    if (event.action === 'closed' || event.action === 'merged' || event.action === 'synchronize') {
      return super.receive({ ...event, authorKind: 'system' })
    }
    return super.receive(event)
  }
}

/** One trusted repository receiver; CI and bot observations share its native source identity. */
export class GitHubRuntime {
  readonly sourceBinding: DesktopSource
  private readonly options: GitHubRuntimeOptions
  private poller: GitHubPoller | undefined
  private stopped = false

  constructor(options: GitHubRuntimeOptions) {
    identifier(options.instanceId, 'instanceId'); identifier(options.actorId, 'actorId')
    if (!/^[a-zA-Z0-9-]{1,100}$/u.test(options.owner) || !/^[a-zA-Z0-9_.-]{1,100}$/u.test(options.repo)
      || options.repo === '.' || options.repo === '..' || !Array.isArray(options.allowedActorIds)
      || !options.allowedActorIds.includes(options.actorId) || options.selfActorIds?.some(id => typeof id !== 'string' || !id)
      || options.postingActorId !== undefined && (typeof options.postingActorId !== 'string' || !/^[a-zA-Z0-9-]{1,39}(?:\[bot\])?$/u.test(options.postingActorId))) {
      throw new CoreError('INVALID_CONFIG', 'A GitHub receiver needs an explicit repository and receiving actor.')
    }
    for (const id of [...options.allowedActorIds, ...(options.selfActorIds ?? [])]) identifier(id, 'nativeActorId')
    if (options.transport && options.cli) throw new CoreError('INVALID_CONFIG', 'Choose one GitHub transport.')
    this.options = options
    const sourceInstanceId = `github:${options.owner}/${options.repo}`
    const intake = options.intake ? { ...options.intake, allowedRequesterIds: [...options.intake.allowedRequesterIds] }
      : { mode: 'auto' as const, maxBatchSize: 5, maxAttempts: 1, timeoutMs: 5000,
        allowedRequesterIds: [], allowedBotActorIds: [], rules: [] }
    this.sourceBinding = { kind: 'github', sourceInstanceId, actorId: options.actorId,
      allowedActorIds: [...options.allowedActorIds], allowedThreadPrefixes: [`${sourceInstanceId}#`],
      versionOrder: 'sequence', intake }
  }

  bind(engine: Engine) {
    if (this.poller) throw new CoreError('RUNTIME_ACTIVE', 'The GitHub runtime is already bound.')
    const { owner, repo } = this.options
    const source = new GitHubRuntimeSource(this.options, engine)
    this.poller = new GitHubPoller(source, this.options.transport ?? new GitHubCliTransport(this.options.cli), owner, repo, {
      intervalMs: this.options.intervalMs ?? 60_000,
      ...(this.options.maxBackoffMs === undefined ? {} : { maxBackoffMs: this.options.maxBackoffMs }),
      ...(this.options.pollTimeoutMs === undefined ? {} : { pollTimeoutMs: this.options.pollTimeoutMs }),
    })
  }

  start() {
    if (!this.poller) throw new CoreError('INVALID_CONFIG', 'Bind the GitHub runtime before starting it.')
    this.stopped = false
    return this.poller.start()
  }

  stop() { this.stopped = true; return this.poller?.stop() ?? Promise.resolve() }

  health(): ChannelHealth {
    const state = this.poller?.health() ?? { state: 'idle', passes: 0 }
    return this.stopped ? { ...state, state: 'stopped' } : state
  }
}
