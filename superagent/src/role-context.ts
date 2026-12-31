import type { ContextObservationRange, ContextTurnView } from './context-observations.js'
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { isRecallTool } from './context-recall.js'
import { CoreError, type Work } from './model.js'
import type { NativeSessionRequest } from './native-sessions.js'
import { OperationPolicy } from './operation-policy.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief } from './work-delegation.js'
import { observationId } from './work-observations.js'

function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** A configurable provider can change destination without changing its id or model. */
export function contextEndpoint(context: Context, provider: string) {
  const entry = context.get('llm')?.listConfigurableProviders?.().find(item => item.provider === provider)
  if (!entry) return fingerprint([provider])
  const settings = context.get('settings') as { describe(options: { redactSecrets: true }): { ns: string; value?: unknown }[] } | undefined
  let profile = settings?.describe({ redactSecrets: true }).find(section => section.ns === entry.settingsNs)?.value
  for (const key of entry.settingsPath ?? []) {
    profile = profile && typeof profile === 'object' ? (profile as Record<string, unknown>)[key] : undefined
  }
  return fingerprint([provider, entry.settingsNs, entry.settingsPath, entry.defaultBaseURL, profile,
    entry.baseURLEnv?.map(name => process.env[name])])
}

type Material = 'history' | 'memory' | 'attachments' | 'tool-results' | 'summary' | 'tools'
interface SourceScope { workItemId?: string; projectId?: string; workspaceId?: string }
interface Origin { endpoint: string; lastEndpoint?: string; materials: Material[]; scopes?: SourceScope[] }

function materialKinds(request: NativeSessionRequest, history: readonly SessionEvent[]) {
  const kinds = new Set<Material>(['history'])
  if (request.tools.length) kinds.add('tools')
  if (request.injections?.length || request.tools.some(tool => isRecallTool(tool.name))) kinds.add('memory')
  if (request.content?.some(part => part.type !== 'text')) kinds.add('attachments')
  for (const event of history) {
    if (event.type === 'user/message') {
      if (event.data.source.kind === 'superagent-checkpoint') kinds.add('summary')
      if (event.data.content.some(part => part.type !== 'text')) kinds.add('attachments')
    }
    if (event.type === 'system/message' && event.data.message.source.sections?.some(section => section.name === 'superagent-evidence')) kinds.add('memory')
    if (event.type === 'tool/call' && isRecallTool(event.data.name)) kinds.add('memory')
    if (event.type === 'tool/result') {
      kinds.add('tool-results')
      if (event.data.message.content.some(part => part.type !== 'text')) kinds.add('attachments')
    }
  }
  return kinds
}

function denied(kind: Material, target: string) {
  return new CoreError('CONTEXT_TRANSFER_DENIED', 'The destination lacks permission for ' + kind + '. Resume with an authorized endpoint. Target ' + target)
}

async function operationScope(tx: AsyncTx, request: NativeSessionRequest, scope = request.usageScope ?? {}) {
  const ticketId = scope.ticketId ?? request.evidence?.scope.ticketId
  const link = ticketId ? await tx.get<{ workBriefId: string; workItemId?: string }>('work-ticket', ticketId) : undefined
  const briefId = scope.workBriefId ?? link?.workBriefId
  const brief = briefId ? await tx.get<MainWorkBrief>('work-brief', briefId) : undefined
  const ticket = ticketId && await tx.get<Work['ticket']>('ticket', ticketId)
  const trigger = ticket ? await tx.get<Work['trigger']>('trigger', ticket.triggerId) : undefined
  const workspace = brief?.workspace ?? trigger?.workspace
  const workItemId = scope.workItemId ?? link?.workItemId
  const projectId = scope.projectId ?? workspace?.projectId
  const workspaceId = scope.workspaceId ?? workspace?.workspaceId
  return { mainSessionId: brief?.mainSessionId, ...(workItemId ? { workItemId } : {}), ...(projectId ? { projectId } : {}), ...(workspaceId ? { workspaceId } : {}) }
}

/** Preserve the source boundary across restarts, forks, summaries and subsequent transfers. */
export class RoleContextAccess {
  private readonly local = new Map<string, Origin>()
  private readonly policy: OperationPolicy | undefined

  constructor(private readonly storage?: Storage, private readonly instanceId?: string) {
    if (storage && instanceId) this.policy = new OperationPolicy(storage, instanceId)
  }

  bind(request: NativeSessionRequest, history: readonly SessionEvent[], provider: string, endpoint: string, queuedEndpoint: string, parent?: string) {
    const key = (id: string) => 'endpoint:' + fingerprint(id)
    const id = key(request.sessionId)
    const kinds = materialKinds(request, history)
    const prior = history.findLast(event => event.type === 'request/context')
    const unbound = history.some(event => event.type === 'user/message' || event.type === 'assistant/message')
      && (endpoint !== fingerprint([provider]) || !!prior && prior.data.provider !== provider)
    const check = async (tx: AsyncTx | undefined, target: string, phase: 'prepare' | 'dispatch' | 'summary') => {
      const read = (key: string) => tx ? tx.get<Origin>('context-evidence', key) : this.local.get(key)
      const saved = await read(id)
      const origin = saved ?? (parent ? await read(key(parent)) : undefined)
      const scopes = new Map<string, SourceScope>()
      const remember = (scope: SourceScope) => scopes.set(fingerprint(scope), scope)
      let foreign = queuedEndpoint !== target || (!origin && unbound)
      const inherit = (source: Origin | undefined) => {
        if (!source) return
        foreign ||= source.endpoint !== target
        for (const kind of source.materials) kinds.add(kind)
        // Older records have no scoped grant. Only a global rule may authorize those materials.
        for (const scope of source.scopes ?? [{}]) remember(scope)
      }
      inherit(origin)
      if (tx) {
        for (const input of [request.usageScope, ...request.additionalScopes ?? []]) {
          const { mainSessionId, ...scope } = await operationScope(tx, request, input)
          remember(scope)
          if (mainSessionId && mainSessionId !== request.sessionId) inherit(await read(key(mainSessionId)))
        }
      }
      if (foreign && (!tx || !this.policy)) throw denied('history', target)
      if (tx && this.policy) {
        // Process notes can reveal their sources even before a checkpoint exists.
        const required = phase === 'summary' ? new Set(kinds).add('summary') : kinds
        for (const scope of scopes.values()) for (const kind of required) {
          const auth = await this.policy.authorizeIn(tx, { ...scope, capability: 'model-context', resource: target, action: kind,
            operationId: fingerprint([request.role, request.sessionId, target, kind, scope]) })
          const explicit = auth.rules.some(rule => rule.matched && rule.capability === 'model-context' && rule.resource === target)
          const restricted = auth.rules.some(rule => rule.matched || rule.capability === 'model-context' && rule.resource === target)
          if (foreign && !explicit || (foreign || restricted) && auth.decision !== 'allow') throw denied(kind, target)
        }
      }
      // Mixed provenance still needs permission on every send. Track the last actual destination separately
      // so an unchanged endpoint can keep its authorized tool history across restarts.
      if (phase !== 'dispatch') return !!origin && (origin.lastEndpoint ?? origin.endpoint) !== target
      const next = { endpoint: foreign ? 'mixed' : endpoint, ...(foreign ? { lastEndpoint: endpoint } : {}),
        materials: [...kinds], scopes: [...scopes.values()] }
      if (saved?.endpoint === next.endpoint && saved.lastEndpoint === next.lastEndpoint
        && saved.materials.length === next.materials.length && saved.scopes?.length === next.scopes.length) return
      if (!tx) this.local.set(id, next)
      else if (saved) await tx.replace('context-evidence', id, next)
      else await tx.insert('context-evidence', id, next)
    }
    return {
      kinds,
      verify: (dispatch = false) => {
        const phase = dispatch ? 'dispatch' : 'prepare'
        return this.storage && this.instanceId
          ? this.storage.transaction(this.instanceId, tx => check(tx, endpoint, phase)) : check(undefined, endpoint, phase)
      },
      canSummarize: async (tx: AsyncTx, target: string) => {
        try { await check(tx, target, 'summary'); return true }
        catch (error) {
          if (error instanceof CoreError && error.code === 'CONTEXT_TRANSFER_DENIED') return false
          throw error
        }
      },
    }
  }
}

type Measurement = ContextTurnView['remaining']
type Turn = Pick<ContextTurnView, 'id' | 'startSeq' | 'endSeq' | 'observedAt' | 'provider' | 'model'
  | 'windowTokens' | 'reserveTokens' | 'input' | 'output' | 'remaining'>

export type RoleContextReading = Measurement & {
  generation?: string
  turnId?: string
  startSeq?: number
  endSeq?: number
  observedAt?: number
  provider?: string
  model?: string
  windowTokens?: number
  previousWindowTokens?: number
  reserveTokens?: number
  input?: Measurement
  output?: Measurement
  workBriefId?: string
  briefTitle?: string
  observationId?: string
}

const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0

function reading(value: Measurement): Measurement {
  return (value?.kind === 'actual' || value?.kind === 'estimated') && count(value.tokens)
    ? { kind: value.kind, tokens: value.tokens } : { kind: 'unavailable' }
}

// Keep the retained request's window and accounting together. The currently configured route may have changed.
export function roleContextReading(turn: Turn, generation?: string | number, routerBriefId?: string): RoleContextReading {
  const remaining = reading(turn.remaining)
  const windowTokens = turn.windowTokens
  const validWindow = count(windowTokens) && windowTokens > 0
  return {
    ...(validWindow && remaining.kind !== 'unavailable' && remaining.tokens <= windowTokens
      ? remaining : { kind: 'unavailable' as const }),
    turnId: turn.id, startSeq: turn.startSeq, endSeq: turn.endSeq, observedAt: turn.observedAt,
    ...(generation === undefined ? {} : { generation: String(generation) }),
    ...(turn.provider ? { provider: turn.provider } : {}), ...(turn.model ? { model: turn.model } : {}),
    ...(validWindow ? { windowTokens } : {}), ...(count(turn.reserveTokens) ? { reserveTokens: turn.reserveTokens } : {}),
    input: reading(turn.input), output: reading(turn.output),
    ...(routerBriefId ? { workBriefId: routerBriefId,
      observationId: observationId({ version: 1, role: 'router', workBriefId: routerBriefId }) } : {}),
  }
}

interface RouterTurn {
  workBriefId: string
  routerSessionId?: string
  sessionId: string
  generation?: number
  status: string
  startSeq?: number
  endSeq?: number
}

// Earlier dispatch and delivery requests stored only the physical Router Session. Match the exact
// completed range recorded by delegation, never the most recent brief on the shared Session.
export function routerContextOwner(tx: AsyncTx, mainId: string, routerSessionId: string, range: ContextObservationRange) {
  const owners = new Map<string, string | null>()
  const loaded = new Set<string>()
  async function load(prefix: string) {
    let after = prefix
    for (let page = 0; page < 10; page++) {
      const result = await tx.scan<RouterTurn>('work-router-turn', { after, limit: 100 })
      for (const { id, value } of result.items) {
        if (!id.startsWith(prefix)) return
        if (!value.workBriefId || !id.startsWith(`${JSON.stringify(['work-router-turn', value.workBriefId])}:`)
          || value.routerSessionId && value.routerSessionId !== routerSessionId || value.sessionId !== range.sessionId
          || value.generation !== range.generation || !['completed', 'failed'].includes(value.status)
          || !count(value.startSeq) || !count(value.endSeq)) continue
        const key = `${value.startSeq}:${value.endSeq}`
        const previous = owners.get(key)
        owners.set(key, previous === undefined || previous === value.workBriefId ? value.workBriefId : null)
      }
      if (!result.cursor?.startsWith(prefix)) return
      after = result.cursor
    }
  }
  return async (turn: Pick<Turn, 'startSeq' | 'endSeq'> & { workBriefId?: string }) => {
    const prefix = turn.workBriefId ? `${JSON.stringify(['work-router-turn', turn.workBriefId])}:` : ''
    if (!loaded.has('') && !loaded.has(prefix)) {
      await load(prefix)
      loaded.add(prefix)
    }
    const id = owners.get(`${turn.startSeq}:${turn.endSeq}`)
    if (!id || turn.workBriefId && id !== turn.workBriefId) return
    const brief = await tx.get<MainWorkBrief>('work-brief', id)
    if (brief?.id === id && brief.instanceId === tx.instanceId && brief.mainId === mainId
      && brief.routerSessionId === routerSessionId) return brief
  }
}
