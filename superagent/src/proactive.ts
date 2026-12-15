import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { commandTransaction } from './commands.js'
import { isExecutionPaused } from './execution-pauses.js'
import { CoreError, identifier, type Work } from './model.js'
import type { OperationRequest } from './operation-policy.js'
import { checkProactiveAction, currentProactiveSource, matchesProactiveRule as matches,
  proactiveSourceGrant, type ProactiveApproval, type ProactiveAuthorization } from './proactive-actions.js'
import { incidentForCandidate, incidentReplyIn, incidentRunView, incidentSources, incidentText,
  proactiveSourceDenied, readIncident, recordIncident, withoutIncidentSource } from './proactive-incidents.js'
import type { ProactiveWorkRecord } from './proactive-work.js'
import { authorizedScheduleEvent, type ScheduledOccurrence } from './product-schedules.js'
import type { AsyncTx, Storage } from './storage.js'
import type { SourceEvent } from './source-events.js'

export type { ProactiveApproval, ProactiveAuthorization } from './proactive-actions.js'
export type ProactiveMode = 'observe' | 'prepare' | 'execute' | 'auto'
export interface ProactiveMatch {
  actorKinds: ('human' | 'bot' | 'ci' | 'system')[]
  addressing: ('direct' | 'mention' | 'ambient')[]
  textPattern?: string
  sourceInstanceIds?: string[]
}
export interface ProactiveBudget {
  maxRuns: number
  windowMs: number
  maxArtifactBytes?: number
  maxConcurrent?: number
  cooldownMs?: number
  retentionMs?: number
}
export interface ProactiveRule {
  id: string
  name: string
  mode: ProactiveMode
  match: ProactiveMatch
  communication: 'silent' | 'notify'
  budget: ProactiveBudget
  scope?: string
  enabled: boolean
}
export interface ProactiveCandidate {
  sourceInstanceId: string
  sourceGrant?: string
  scheduleActorId?: string
  eventId: string
  threadId: string
  objectId: string
  text: string
  authorId: string
  authorKind: 'human' | 'bot' | 'ci' | 'system'
  addressing: 'direct' | 'mention' | 'ambient'
}
export interface ProactiveArtifact { path: string; bytes: number; sha256: string }
export interface ProactivePreparation {
  summary: string
  evidence?: string
  modelSteps?: number
  artifacts?: ProactiveArtifact[]
}
export interface ProactiveBudgetSnapshot extends ProactiveBudget {
  usedRuns: number
  remainingRuns: number
}
export interface ProactiveRun {
  id: string
  instanceId: string
  incidentId?: string
  linkedRunId?: string
  ruleId: string
  ruleRevision: number
  controlRevision?: number
  processingRevision?: number
  eventId: string
  sourceInstanceId: string
  sourceGrant?: string
  scheduleActorId?: string
  threadId?: string
  objectId?: string
  mode: ProactiveMode
  state: 'running' | 'observed' | 'prepared' | 'silent' | 'suppressed' | 'budget-exhausted' | 'failed' | 'stopped'
  text: string
  authorId: string
  authorKind: ProactiveCandidate['authorKind']
  addressing: ProactiveCandidate['addressing']
  communication: ProactiveRule['communication']
  isolatedDirectory?: string
  directoryIdentity?: string
  expiresAt?: number
  cleanedAt?: number
  authorization?: ProactiveAuthorization
  summary?: string
  evidence?: string
  modelSteps?: number
  artifacts?: ProactiveArtifact[]
  budgetSnapshot?: ProactiveBudgetSnapshot
  reason?: string
  createdAt: number
}
interface StoredRules { revision: number; rules: ProactiveRule[]; updatedAt: number }
interface PendingCandidate { id: string; candidate: ProactiveCandidate; ruleRevision: number; controlRevision: number }
export interface ProactiveOptions {
  rootDirectory: string
  prepare?: (request: { runId: string; ruleRevision: number; rule: ProactiveRule; candidate: ProactiveCandidate; incidentId?: string; isolatedDirectory: string; remainingRuns: number }, signal: AbortSignal) => Promise<ProactivePreparation | undefined>
  prepareTimeoutMs?: number
  now?: () => number
  /** Recheck source ownership and durable controls inside the reservation and settlement transactions. */
  guard?: (tx: AsyncTx, candidate: ProactiveCandidate) => Promise<string | undefined>
  pauseSourceInstanceId?: string
  /** Commit the routing intent in the same transaction as the execution authorization. */
  onPrepared?: (tx: AsyncTx, run: ProactiveRun) => Promise<void>
  route?: (runId: string, signal: AbortSignal) => Promise<void>
  sourceAvailable?: (sourceInstanceId: string, sourceActorId: string) => boolean
  authorizeWork?: (tx: AsyncTx, run: ProactiveRun, event: SourceEvent) => Promise<void>
  authorizeAction?: (tx: AsyncTx, request: OperationRequest) => Promise<void>
  onSourceChanged?: (sourceInstanceId: string) => void
}
const ruleKey = 'proactive-rules'
const controlKey = 'proactive-control'
const noticeKey = 'recent'
const pendingPrefix = (sourceId: string) => `${JSON.stringify(['proactive-candidate', sourceId])}:`
const runPrefix = (ruleId: string) => `${JSON.stringify(['proactive-run', ruleId])}:`
const runsPrefix = `${JSON.stringify(['proactive-run']).slice(0, -1)},`
const runIdFor = (ruleId: string, eventId: string) => `${runPrefix(ruleId)}${metric(eventId)}`
const defaultRetentionMs = 7 * 86_400_000
const historyKey = (revision: number) => `${JSON.stringify(['proactive-rule-history'])}:${String(revision).padStart(10, '0')}`
const metric = (value: string) => createHash('sha256').update(value).digest('hex')
const directoryIdentity = (info: { dev: bigint; ino: bigint; birthtimeNs: bigint }) => `${info.dev}:${info.ino}:${info.birthtimeNs}`

function validateRule(rule: ProactiveRule) {
  if (!rule || Object.keys(rule).some(key => !['id', 'name', 'mode', 'match', 'communication', 'budget', 'scope', 'enabled'].includes(key))) {
    throw new CoreError('INVALID_CONFIG', 'A proactive rule accepts id, name, mode, match, communication, budget, scope and enabled only.')
  }
  identifier(rule.id, 'proactive rule id')
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(rule.id)) throw new CoreError('INVALID_CONFIG', 'A proactive rule ID must be a lowercase slug used as a directory name.')
  if (typeof rule.name !== 'string' || !rule.name.trim() || Buffer.byteLength(rule.name) > 128) throw new CoreError('INVALID_CONFIG', 'A proactive rule needs a bounded name.')
  if (!['observe', 'auto', 'prepare', 'execute'].includes(rule.mode)) throw new CoreError('INVALID_CONFIG', 'Choose observe, prepare or execute.')
  if (!rule.match || Object.keys(rule.match).some(key => !['actorKinds', 'addressing', 'textPattern', 'sourceInstanceIds'].includes(key))) throw new CoreError('INVALID_CONFIG', 'A proactive match accepts actor kinds, addressing, text pattern and source instances only.')
  if (rule.match.sourceInstanceIds !== undefined && (!Array.isArray(rule.match.sourceInstanceIds) || !rule.match.sourceInstanceIds.length
    || rule.match.sourceInstanceIds.length > 20 || new Set(rule.match.sourceInstanceIds).size !== rule.match.sourceInstanceIds.length)) {
    throw new CoreError('INVALID_CONFIG', 'A proactive match needs distinct, bounded source instances.')
  }
  for (const source of rule.match.sourceInstanceIds ?? []) identifier(source, 'proactive source instance')
  if (!Array.isArray(rule.match.actorKinds) || !rule.match.actorKinds.length || rule.match.actorKinds.some(kind => !['human', 'bot', 'ci', 'system'].includes(kind))) throw new CoreError('INVALID_CONFIG', 'A proactive match needs supported actor kinds.')
  if (!Array.isArray(rule.match.addressing) || !rule.match.addressing.length || rule.match.addressing.some(kind => !['direct', 'mention', 'ambient'].includes(kind))) throw new CoreError('INVALID_CONFIG', 'A proactive match needs supported addressing kinds.')
  if (rule.mode === 'execute' && (rule.match.sourceInstanceIds?.length !== 1 || rule.match.addressing.includes('ambient'))) {
    throw new CoreError('INVALID_CONFIG', 'Execution requires one exact source and addressed events.')
  }
  if (rule.match.textPattern !== undefined) {
    if (typeof rule.match.textPattern !== 'string' || !rule.match.textPattern || Buffer.byteLength(rule.match.textPattern) > 512) throw new CoreError('INVALID_CONFIG', 'A proactive text pattern must be bounded.')
    try { new RegExp(rule.match.textPattern, 'iu') } catch { throw new CoreError('INVALID_CONFIG', 'The proactive text pattern is not a valid regular expression.') }
  }
  if (rule.communication !== 'silent' && rule.communication !== 'notify') throw new CoreError('INVALID_CONFIG', 'A proactive rule communicates silently or with a notify.')
  if (rule.scope !== undefined && (typeof rule.scope !== 'string' || !rule.scope.trim() || Buffer.byteLength(rule.scope) > 4096)) {
    throw new CoreError('INVALID_CONFIG', 'A proactive scope must be bounded text.')
  }
  if (!rule.budget || Object.keys(rule.budget).some(key => !['maxRuns', 'windowMs', 'maxArtifactBytes', 'maxConcurrent', 'cooldownMs', 'retentionMs'].includes(key))
    || !Number.isInteger(rule.budget.maxRuns) || rule.budget.maxRuns < 1 || rule.budget.maxRuns > 100
    || !Number.isInteger(rule.budget.windowMs) || rule.budget.windowMs < 1000 || rule.budget.windowMs > 30 * 86400000) {
    throw new CoreError('INVALID_CONFIG', 'A proactive budget needs 1–100 runs within a 1 s–30 day window.')
  }
  if (rule.budget.maxArtifactBytes !== undefined && (!Number.isInteger(rule.budget.maxArtifactBytes)
    || rule.budget.maxArtifactBytes < 1024 || rule.budget.maxArtifactBytes > 10 * 1024 * 1024)) {
    throw new CoreError('INVALID_CONFIG', 'A proactive artifact budget must be 1 KB–10 MB.')
  }
  const { maxConcurrent, cooldownMs, retentionMs } = rule.budget
  if (maxConcurrent !== undefined && (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 100)
    || cooldownMs !== undefined && (!Number.isInteger(cooldownMs) || cooldownMs < 0 || cooldownMs > 30 * 86_400_000)
    || retentionMs !== undefined && (!Number.isInteger(retentionMs) || retentionMs < 1 || retentionMs > 30 * 86_400_000)) {
    throw new CoreError('INVALID_CONFIG', 'Choose 1–100 concurrent runs and bounded cooldown and retention periods of up to 30 days.')
  }
  if (typeof rule.enabled !== 'boolean') throw new CoreError('INVALID_CONFIG', 'A proactive rule enabled flag must be boolean.')
}

export class Proactive {
  private readonly prepare: ProactiveOptions['prepare']
  private readonly timeoutMs: number
  private readonly now: () => number
  private readonly rootDirectory: string
  private readonly guard: ProactiveOptions['guard']
  private readonly onPrepared: ProactiveOptions['onPrepared']
  private readonly pauseSourceInstanceId: string | undefined
  private readonly controllers = new Map<string, AbortController>()
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly options: ProactiveOptions) {
    if (!options?.rootDirectory || !isAbsolute(options.rootDirectory)) throw new CoreError('INVALID_CONFIG', 'A proactive root directory must be explicit and absolute.')
    this.rootDirectory = options.rootDirectory
    this.prepare = options.prepare
    this.guard = options.guard
    this.onPrepared = options.onPrepared
    this.pauseSourceInstanceId = options.pauseSourceInstanceId
    this.timeoutMs = options.prepareTimeoutMs ?? 10000
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 60000) throw new CoreError('INVALID_CONFIG', 'The proactive preparation timeout must be 100–60000 ms.')
    this.now = options.now ?? Date.now
  }

  async rules(): Promise<{ revision: number; rules: ProactiveRule[] }> {
    const stored = await this.storage.transaction(this.instanceId, tx => tx.get<StoredRules>('proactive-rule', ruleKey))
    return stored ? { revision: stored.revision, rules: stored.rules } : { revision: 1, rules: [] }
  }

  async control(): Promise<{ paused: boolean; revision: number }> {
    return await this.storage.transaction(this.instanceId, tx => tx.get<{ paused: boolean; revision: number }>('proactive-control', controlKey))
      ?? { paused: false, revision: 1 }
  }

  async enqueueScheduled(tx: AsyncTx, event: SourceEvent, actorId: string): Promise<Partial<ScheduledOccurrence>> {
    const schedule = await authorizedScheduleEvent(tx, event, actorId, 'proactive')
    const candidate: ProactiveCandidate = { sourceInstanceId: event.source.sourceInstanceId, eventId: event.id,
      threadId: event.threadId, objectId: event.objectId, text: schedule.text, authorId: event.authorId,
      authorKind: event.authorKind, addressing: event.addressing, scheduleActorId: actorId }
    const proactiveRunIds = await this.queueCandidate(tx, candidate, this.pauseSourceInstanceId ?? 'product-desktop')
    if (!proactiveRunIds) return { status: 'blocked', reason: 'PROACTIVE_PAUSED' }
    if (!proactiveRunIds.length) return { status: 'blocked', reason: 'NO_PROACTIVE_RULE' }
    return { status: 'accepted', proactiveRunIds }
  }

  async enqueue(tx: AsyncTx, candidate: ProactiveCandidate) {
    await this.queueCandidate(tx, candidate, candidate.sourceInstanceId)
  }

  private async queueCandidate(tx: AsyncTx, candidate: ProactiveCandidate, queue: string) {
    const rules = await tx.get<StoredRules>('proactive-rule', ruleKey)
    const control = await tx.get<{ paused: boolean; revision: number }>('proactive-control', controlKey)
    if (control?.paused || this.pauseSourceInstanceId && (await tx.get<{ paused: boolean }>('processing-state',
      JSON.stringify(['processing-state', this.pauseSourceInstanceId])))?.paused) return
    const matched = rules?.rules.filter(rule => matches(rule, candidate))
    if (!rules || !matched?.length) return []
    const sourceGrant = await proactiveSourceGrant(tx, candidate.sourceInstanceId)
    if (sourceGrant === null) return []
    if (sourceGrant) candidate = { ...candidate, sourceGrant }
    const id = `${pendingPrefix(queue)}${metric(candidate.eventId)}`
    if (!await tx.get('proactive-candidate', id)) await tx.insert('proactive-candidate', id, {
      id, candidate, ruleRevision: rules.revision, controlRevision: control?.revision ?? 1 } satisfies PendingCandidate)
    return matched.map(rule => runIdFor(rule.id, candidate.eventId))
  }

  async pending(sourceInstanceId: string, limit = 25): Promise<PendingCandidate[]> {
    const prefix = pendingPrefix(sourceInstanceId)
    return this.storage.transaction(this.instanceId, async tx => {
      const page = await tx.scan<PendingCandidate>('proactive-candidate', { limit, after: prefix })
      return page.items.filter(item => item.id.startsWith(prefix)).map(item => item.value)
    })
  }

  async completePending(id: string) {
    return this.storage.transaction(this.instanceId, tx => tx.remove('proactive-candidate', id))
  }

  async discardPending(sourceInstanceId: string) {
    const prefix = pendingPrefix(sourceInstanceId)
    return this.storage.transaction(this.instanceId, async tx => {
      let cursor = prefix
      for (;;) {
        const page = await tx.scan('proactive-candidate', { limit: 100, after: cursor })
        const items = page.items.filter(item => item.id.startsWith(prefix))
        for (const item of items) await tx.remove('proactive-candidate', item.id)
        if (!page.cursor || !page.cursor.startsWith(prefix)) return
        cursor = page.cursor
      }
    })
  }

  async setPaused(command: { commandId: string; paused: boolean }) {
    identifier(command?.commandId, 'commandId')
    if (typeof command.paused !== 'boolean') throw new CoreError('INVALID_INPUT', 'A proactive pause needs a boolean value.')
    const fingerprint = metric(JSON.stringify(['proactive-pause-v1', command.paused]))
    const control = await this.storage.transaction(this.instanceId, async tx => {
      const key = `proactive-pause:${command.commandId}`
      const prior = await tx.get<{ fingerprint: string; control: { paused: boolean; revision: number } }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The pause command changed its value.')
        return prior.control
      }
      const current = await tx.get<{ paused: boolean; revision: number }>('proactive-control', controlKey)
      const next = { paused: command.paused, revision: (current?.revision ?? 1) + 1 }
      if (!await tx.replace('proactive-control', controlKey, next)) await tx.insert('proactive-control', controlKey, next)
      if (command.paused) for (const run of await this.scanRuns(tx, runsPrefix)) {
        if (run.state === 'running') await tx.replace('proactive-run', run.id, { ...run, state: 'suppressed', reason: 'PROACTIVE_PAUSED' })
      }
      await tx.insert('work-command', key, { fingerprint, control: next })
      return next
    })
    if (control.paused) for (const controller of this.controllers.values()) controller.abort()
    return control
  }

  async setRules(transaction: AsyncTx, expectedRevision: number, rules: ProactiveRule[]): Promise<{ revision: number; rules: ProactiveRule[] }> {
    if (!Array.isArray(rules) || rules.length > 50) throw new CoreError('INVALID_CONFIG', 'At most fifty proactive rules are supported.')
    if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw new CoreError('INVALID_CONFIG', 'Proactive rule IDs must be unique.')
    for (const rule of rules) validateRule(rule)
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new CoreError('INVALID_CONFIG', 'A positive proactive rule revision is required.')
    const current = await transaction.get<StoredRules>('proactive-rule', ruleKey)
    if ((current?.revision ?? 1) !== expectedRevision) throw new CoreError('CONFIG_REVISION_CONFLICT', 'The proactive rules changed after this update was prepared.')
    const next: StoredRules = { revision: (current?.revision ?? 1) + 1, rules: structuredClone(rules), updatedAt: this.now() }
    for (const run of await this.scanRuns(transaction, runsPrefix)) {
      if (run.state === 'running' || run.state === 'prepared') {
        await transaction.replace('proactive-run', run.id, { ...run, state: 'suppressed', reason: 'RULE_CHANGED' })
      }
    }
    if (!await transaction.replace('proactive-rule', ruleKey, next)) await transaction.insert('proactive-rule', ruleKey, next)
    await transaction.insert('proactive-rule-history', historyKey(next.revision), next)
    return { revision: next.revision, rules: next.rules }
  }

  private async blockedReason(tx: AsyncTx, candidate: ProactiveCandidate) {
    const grant = await proactiveSourceGrant(tx, candidate.sourceInstanceId)
    if (grant === null || grant !== candidate.sourceGrant) return 'SOURCE_NOT_AUTHORIZED'
    if (candidate.scheduleActorId !== undefined) {
      const event = await tx.get<SourceEvent>('source-event', candidate.eventId)
      if (!event || event.source.sourceInstanceId !== candidate.sourceInstanceId || event.text !== candidate.text
        || event.threadId !== candidate.threadId || event.objectId !== candidate.objectId || event.authorId !== candidate.authorId
        || event.authorKind !== candidate.authorKind || event.addressing !== candidate.addressing) return 'SOURCE_NOT_CURRENT'
      try { await authorizedScheduleEvent(tx, event, candidate.scheduleActorId, 'proactive') }
      catch (error) {
        if (error instanceof CoreError && error.code === 'SOURCE_NOT_AUTHORIZED') return error.code
        throw error
      }
    }
    return this.guard?.(tx, candidate)
  }

  private async preparationBlocked(tx: AsyncTx, run: ProactiveRun, candidate: ProactiveCandidate, rules: StoredRules) {
    if (!run.incidentId) return this.blockedReason(tx, candidate)
    if (run.eventId !== candidate.eventId || run.sourceInstanceId !== candidate.sourceInstanceId) return 'SOURCE_NOT_CURRENT'
    if (await isExecutionPaused(tx, { background: true })) return 'PROCESSING_PAUSED'
    for await (const current of incidentSources(tx, run, rules, this.options)) {
      // The receiving Engine's guard is bound to its own source. Other adapters have their own live grants.
      if (current.event.id !== run.eventId) return
      const reason = await this.guard?.(tx, { ...candidate, text: current.event.text! })
      if (!reason || !['SOURCE_STOPPED', 'SOURCE_NOT_CURRENT', 'SOURCE_NOT_AUTHORIZED', 'WORK_ALREADY_OWNED'].includes(reason)) return reason
    }
    return 'SOURCE_NOT_AUTHORIZED'
  }

  async evaluate(candidate: ProactiveCandidate, revisionOverride?: number, controlRevision?: number): Promise<ProactiveRun[]> {
    if (typeof candidate.authorId !== 'string' || !candidate.authorId) throw new CoreError('INVALID_INPUT', 'A proactive candidate needs an author ID.')
    const configured = await this.rules()
    if (revisionOverride !== undefined && revisionOverride !== configured.revision) return []
    if (controlRevision !== undefined && controlRevision !== (await this.control()).revision) return []
    const revision = revisionOverride ?? configured.revision
    const runs: ProactiveRun[] = []
    for (const rule of configured.rules) {
      if (!matches(rule, candidate)) continue
      const reserved = await this.storage.transaction(this.instanceId, async tx => {
        const id = runIdFor(rule.id, candidate.eventId)
        const replay = await tx.get<ProactiveRun>('proactive-run', id)
        if (replay) return { replay: await incidentRunView(tx, replay, this.options) }
        const control = await tx.get<{ paused: boolean; revision: number }>('proactive-control', controlKey)
        const processing = this.pauseSourceInstanceId ? await tx.get<{ paused: boolean; revision: number }>('processing-state',
          JSON.stringify(['processing-state', this.pauseSourceInstanceId])) : undefined
        const base: ProactiveRun = { id, instanceId: this.instanceId, ruleId: rule.id, ruleRevision: revision, eventId: candidate.eventId,
          sourceInstanceId: candidate.sourceInstanceId, threadId: candidate.threadId, objectId: candidate.objectId,
          ...(candidate.sourceGrant ? { sourceGrant: candidate.sourceGrant } : {}),
          ...(candidate.scheduleActorId ? { scheduleActorId: candidate.scheduleActorId } : {}),
          mode: rule.mode, state: 'running', text: candidate.text.slice(0, 4096), authorId: candidate.authorId,
          authorKind: candidate.authorKind, addressing: candidate.addressing, communication: rule.communication,
          controlRevision: control?.revision ?? 1, processingRevision: processing?.revision ?? 0, createdAt: this.now() }
        const blocked = control?.paused || processing?.paused ? 'PROCESSING_PAUSED'
          : controlRevision !== undefined && controlRevision !== base.controlRevision ? 'PROACTIVE_PAUSED'
          : (await tx.get<StoredRules>('proactive-rule', ruleKey))?.revision !== configured.revision
          ? 'RULE_CHANGED' : await this.blockedReason(tx, candidate)
        if (blocked) {
          const event = await tx.get<SourceEvent>('source-event', candidate.eventId)
          const visible = event?.incident ? withoutIncidentSource(base) : base
          return { run: await this.insert(tx, { ...visible, state: 'suppressed', reason: blocked }) }
        }
        let observation: Awaited<ReturnType<typeof incidentForCandidate>>
        try {
          observation = await incidentForCandidate(tx, candidate, rule)
          if (observation) {
            base.incidentId = observation.id
            base.text = incidentText(observation.facts)
            if (this.options.sourceAvailable && !this.options.sourceAvailable(base.sourceInstanceId, observation.event.source.actorId)) {
              throw new CoreError('SOURCE_STOPPED', 'The source adapter is unavailable.')
            }
            await this.options.authorizeWork?.(tx, base, observation.event)
          }
        } catch (error) {
          if (!proactiveSourceDenied(error)) throw error
          return { run: await this.insert(tx, { ...withoutIncidentSource(base), state: 'suppressed', reason: error.code }) }
        }
        if (rule.mode === 'observe' || observation?.record?.runId) {
          if (observation) {
            const link = await recordIncident(tx, observation, base, false)
            if (link.runId) base.linkedRunId = link.runId
          }
          return { run: await this.insert(tx, { ...base, state: 'observed', ...(base.linkedRunId ? { reason: 'INCIDENT_LINKED' } : {}) }) }
        }
        const { reason, used } = await this.reservationUsage(tx, rule, candidate, base.createdAt, base.incidentId)
        if (observation) await recordIncident(tx, observation, base, !reason && used < rule.budget.maxRuns)
        if (reason) return { run: await this.insert(tx, { ...base, state: 'suppressed', reason }) }
        if (used >= rule.budget.maxRuns) {
          return { run: await this.insert(tx, { ...base, state: 'budget-exhausted',
            budgetSnapshot: { ...rule.budget, usedRuns: used, remainingRuns: 0 },
            reason: `${used}/${rule.budget.maxRuns} runs used in the declared window.` }) }
        }
        return { run: await this.insert(tx, { ...base, state: 'running', isolatedDirectory: this.isolatedDirectory(rule.id, candidate.eventId),
          budgetSnapshot: { ...rule.budget, usedRuns: used + 1, remainingRuns: rule.budget.maxRuns - used - 1 } }),
          remaining: rule.budget.maxRuns - used }
      })
      if ('replay' in reserved) { runs.push(reserved.replay!); continue }
      if (reserved.run!.state !== 'running') { runs.push(reserved.run!); continue }
      const base = reserved.run!
      let final: ProactiveRun
      const controller = new AbortController()
      this.controllers.set(base.id, controller)
      if (!this.prepare) final = { ...base, state: 'silent', reason: 'NO_PREPARATION_ADAPTER' }
      else {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await this.createDirectory(base)
          await this.assertCurrent(candidate, revision, base.id)
          controller.signal.throwIfAborted()
          const prepared = await Promise.race([
            this.prepare({ runId: base.id, ruleRevision: revision, rule, candidate: base.incidentId ? { ...candidate, text: base.text } : candidate,
              ...(base.incidentId ? { incidentId: base.incidentId } : {}), isolatedDirectory: base.isolatedDirectory!,
              remainingRuns: reserved.remaining! }, controller.signal),
            new Promise<undefined>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(undefined) }, this.timeoutMs) }),
          ])
          if (!prepared?.summary?.trim()) final = { ...base, state: 'silent', reason: controller.signal.aborted ? 'PREPARATION_TIMED_OUT' : 'NO_USEFUL_RESULT' }
          else {
            const directory = await this.checkedDirectory(base)
            const artifacts = prepared.artifacts ? await this.verifyArtifacts(directory, prepared.artifacts,
              rule.budget.maxArtifactBytes ?? 5 * 1024 * 1024) : undefined
            if (prepared.evidence !== undefined && (typeof prepared.evidence !== 'string' || Buffer.byteLength(prepared.evidence) > 4096)
              || prepared.modelSteps !== undefined && (!Number.isInteger(prepared.modelSteps) || prepared.modelSteps < 0 || prepared.modelSteps > 100)) {
              throw new CoreError('INVALID_INPUT', 'Preparation evidence and model steps must be bounded.')
            }
            final = { ...base, state: 'prepared', summary: prepared.summary.slice(0, 4096),
              ...(prepared.evidence ? { evidence: prepared.evidence } : {}),
              ...(prepared.modelSteps === undefined ? {} : { modelSteps: prepared.modelSteps }), ...(artifacts ? { artifacts } : {}) }
          }
        } catch (error) {
          final = { ...base, state: 'failed', reason: error instanceof CoreError ? error.code : 'PREPARATION_FAILED' }
        } finally { if (timer) clearTimeout(timer) }
      }
      this.controllers.delete(base.id)
      const settled = await this.storage.transaction(this.instanceId, async tx => {
        const current = await tx.get<ProactiveRun>('proactive-run', base.id)
        if (!current || current.state !== 'running') return incidentRunView(tx, current ?? final, this.options)
        const rules = await tx.get<StoredRules>('proactive-rule', ruleKey)
        const control = await tx.get<{ paused: boolean; revision: number }>('proactive-control', controlKey)
        const processing = this.pauseSourceInstanceId ? await tx.get<{ paused: boolean; revision: number }>('processing-state',
          JSON.stringify(['processing-state', this.pauseSourceInstanceId])) : undefined
        const blocked = control?.paused || processing?.paused ? 'PROCESSING_PAUSED'
          : (control?.revision ?? 1) !== base.controlRevision || (processing?.revision ?? 0) !== base.processingRevision
            ? 'CONTROL_CHANGED' : rules?.revision !== base.ruleRevision ? 'RULE_CHANGED' : await this.preparationBlocked(tx, base, candidate, rules)
        const result: ProactiveRun = blocked ? { ...base, state: 'suppressed', reason: blocked } : final
        result.expiresAt = this.now() + (rule.budget.retentionMs ?? defaultRetentionMs)
        if (result.state === 'prepared' && result.mode === 'execute') {
          try {
            const { fingerprint } = await this.authorizeIn(tx, result, rule, configured)
            if (!this.onPrepared) throw new CoreError('PROACTIVE_REVOKED', 'The work router is unavailable.')
            result.authorization = { kind: 'rule', action: 'establish-ticket', fingerprint, authorizedAt: this.now() }
          } catch (error) {
            if (!proactiveSourceDenied(error)) throw error
            result.reason = error.code
          }
        }
        await tx.replace('proactive-run', result.id, result)
        if (result.authorization) await this.onPrepared!(tx, result)
        if (result.state === 'prepared' && result.communication === 'notify') {
          const previous = await tx.get<string[]>('proactive-notice', noticeKey) ?? []
          const ids = [result.id, ...previous.filter(id => id !== result.id)].slice(0, 10)
          if (!await tx.replace('proactive-notice', noticeKey, ids)) await tx.insert('proactive-notice', noticeKey, ids)
        }
        return incidentRunView(tx, result, this.options)
      })
      runs.push(settled)
    }
    return runs
  }

  private async reservationUsage(tx: AsyncTx, rule: ProactiveRule, candidate: ProactiveCandidate, now: number, incidentId?: string) {
    if (candidate.addressing === 'ambient') return { used: 0, reason: 'AMBIENT' }
    const { windowMs, cooldownMs = 0, maxConcurrent = 1 } = rule.budget
    const history = await this.scanRuns(tx, runPrefix(rule.id))
    const charged = history.filter(run => run.isolatedDirectory || run.cleanedAt !== undefined
      || ['running', 'prepared', 'silent', 'failed'].includes(run.state))
    const recent = charged.filter(run => run.createdAt > now - windowMs)
    const used = recent.length
    if (!incidentId && (candidate.authorKind === 'bot' || candidate.authorKind === 'ci') && recent.some(run =>
      !run.incidentId && run.sourceInstanceId === candidate.sourceInstanceId && run.threadId === candidate.threadId && run.text === candidate.text)) {
      return { used, reason: 'REPEATED_ECHO' }
    }
    if (charged.filter(run => run.state === 'running').length >= maxConcurrent) return { used, reason: 'CONCURRENCY_LIMIT' }
    if (cooldownMs && charged.some(run => run.createdAt > now - cooldownMs)) return { used, reason: 'COOLDOWN' }
    return { used }
  }

  private isolatedDirectory(ruleId: string, eventId: string) {
    const directory = join(this.rootDirectory, ruleId, metric(eventId))
    const inside = relative(resolve(this.rootDirectory), resolve(directory))
    if (!inside || inside.startsWith('..') || isAbsolute(inside) || inside.split(sep).includes('..')) {
      throw new CoreError('INVALID_CONFIG', 'A proactive rule directory escapes its root.')
    }
    return directory
  }

  private async createDirectory(run: ProactiveRun) {
    const directory = run.isolatedDirectory!
    const parent = dirname(directory)
    await mkdir(this.rootDirectory, { recursive: true })
    if ((await lstat(this.rootDirectory)).isSymbolicLink()) throw new CoreError('ENVIRONMENT_DENIED', 'The preparation root must be a directory.')
    await mkdir(parent, { recursive: true })
    if ((await lstat(parent)).isSymbolicLink() || relative(await realpath(this.rootDirectory), await realpath(parent)) !== run.ruleId) {
      throw new CoreError('ENVIRONMENT_DENIED', 'The preparation rule directory is outside the configured root.')
    }
    // A pre-existing leaf may contain files from a different run. Never adopt it.
    await mkdir(directory)
    const identity = directoryIdentity(await lstat(directory, { bigint: true }))
    run.directoryIdentity = identity
    await this.storage.transaction(this.instanceId, async tx => {
      const current = await tx.get<ProactiveRun>('proactive-run', run.id)
      if (current) await tx.replace('proactive-run', run.id, { ...current, directoryIdentity: identity })
    })
  }

  private async checkedDirectory(run: ProactiveRun) {
    const directory = this.isolatedDirectory(run.ruleId, run.eventId)
    const info = await lstat(directory, { bigint: true })
    if (run.instanceId !== this.instanceId || run.id !== runIdFor(run.ruleId, run.eventId)
      || run.isolatedDirectory !== directory || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(run.ruleId)
      || (await lstat(this.rootDirectory)).isSymbolicLink() || (await lstat(dirname(directory))).isSymbolicLink()
      || !info.isDirectory() || run.directoryIdentity && run.directoryIdentity !== directoryIdentity(info)
      || relative(await realpath(this.rootDirectory), await realpath(directory)) !== join(run.ruleId, metric(run.eventId))) {
      throw new CoreError('ENVIRONMENT_DENIED', 'The isolated preparation directory changed.')
    }
    return directory
  }

  private expired(run: ProactiveRun, now: number) {
    return now >= (run.expiresAt ?? run.createdAt + (run.budgetSnapshot?.retentionMs ?? defaultRetentionMs))
  }

  async cleanupExpired(): Promise<number> {
    const now = this.now()
    const runs = await this.storage.transaction(this.instanceId, tx => this.scanRuns(tx, runsPrefix))
    const expired = runs.filter(run => run.directoryIdentity && run.isolatedDirectory
      && run.state !== 'running' && this.expired(run, now))
    let cleaned = 0
    for (const item of expired) {
      const run = await this.storage.transaction(this.instanceId, async tx => {
        const current = await tx.get<ProactiveRun>('proactive-run', item.id)
        if (!current?.isolatedDirectory || current.directoryIdentity !== item.directoryIdentity
          || current.state === 'running' || !this.expired(current, now)) return
        const work = await tx.get<ProactiveWorkRecord>('proactive-work', item.id)
        if (work?.status === 'accepted') {
          if (!work.ticketId) return
          const ticket = await tx.get<Work['ticket']>('ticket', work.ticketId)
          const assignment = await tx.get<{ state: string }>('assignment', work.ticketId)
          if (!ticket || ticket.state === 'open' && ticket.constraint?.kind !== 'stopped'
            || assignment && assignment.state !== 'ended') return
        }
        // Invalidate approvals before releasing the transaction for filesystem work.
        if (current.state === 'prepared') {
          current.state = 'suppressed'
          current.reason = 'PREPARATION_EXPIRED'
          await tx.replace('proactive-run', current.id, current)
        }
        return current
      })
      if (!run) continue
      try {
        const directory = await this.checkedDirectory(run)
        await rm(directory, { recursive: true, force: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue
      }
      const changed = await this.storage.transaction(this.instanceId, async tx => {
        const current = await tx.get<ProactiveRun>('proactive-run', run.id)
        if (!current?.isolatedDirectory || current.directoryIdentity !== run.directoryIdentity) return false
        delete current.isolatedDirectory
        delete current.directoryIdentity
        current.cleanedAt = now
        return tx.replace('proactive-run', current.id, current)
      })
      if (changed) cleaned++
    }
    return cleaned
  }

  async listRuns(ruleId?: string): Promise<ProactiveRun[]> {
    const prefix = ruleId ? runPrefix(ruleId) : runsPrefix
    return this.storage.transaction(this.instanceId, async tx => {
      const runs = await this.scanRuns(tx, prefix)
      const visible = []
      for (const run of runs) visible.push(run.incidentId ? await incidentRunView(tx, run, this.options) : run)
      return visible.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    })
  }

  async getRun(id: string): Promise<ProactiveRun | undefined> {
    identifier(id, 'proactive run ID')
    return this.storage.transaction(this.instanceId, async tx => {
      const run = await tx.get<ProactiveRun>('proactive-run', id)
      return run && incidentRunView(tx, run, this.options)
    })
  }

  async readIncident(runId: string) {
    identifier(runId, 'proactive run ID')
    return this.storage.transaction(this.instanceId, async tx => {
      const run = await tx.get<ProactiveRun>('proactive-run', runId)
      if (run?.incidentId) return readIncident(tx, run, this.options)
    })
  }

  async incidentReplyIn(tx: AsyncTx, runId: string, eventId: string) {
    identifier(runId, 'proactive run ID')
    if (tx.instanceId !== this.instanceId || typeof eventId !== 'string' || !eventId || Buffer.byteLength(eventId) > 8192) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Select an original observation from this Instance.')
    }
    const { reservation } = await this.assertPreparedIn(tx, runId)
    return incidentReplyIn(tx, reservation, eventId, this.options)
  }

  async incidentReply(runId: string, eventId: string) {
    return this.storage.transaction(this.instanceId, tx => this.incidentReplyIn(tx, runId, eventId))
  }

  private async authorizeIn(tx: AsyncTx, run: ProactiveRun, rule: ProactiveRule,
    rules: { revision: number; rules: ProactiveRule[] }, approvingActor?: string) {
    if (run.incidentId) {
      const actor = run.authorization?.kind === 'approval' ? run.authorization.actorId : approvingActor
      for await (const current of incidentSources(tx, run, rules, this.options)) {
        if (current.run.scheduleActorId && actor && actor !== current.run.scheduleActorId) continue
        const fingerprint = await checkProactiveAction(tx, current.run, current.rule, current.event, this.options, run)
        return { ...current, fingerprint }
      }
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'No current source authorizes this incident.')
    }
    const event = await currentProactiveSource(tx, run)
    if (!matches(rule, { ...event, eventId: event.id, sourceInstanceId: event.source.sourceInstanceId, text: event.text! })) {
      throw new CoreError('PROACTIVE_REVOKED', 'This source event is outside the current rule.')
    }
    const fingerprint = await checkProactiveAction(tx, run, rule, event, this.options)
    return { run, rule, event, fingerprint }
  }

  private async reviewIn(tx: AsyncTx, runId: string) {
    const run = await tx.get<ProactiveRun>('proactive-run', runId)
    const rules = await tx.get<StoredRules>('proactive-rule', ruleKey)
    const rule = rules?.rules.find(item => item.id === run?.ruleId)
    if (!run || run.instanceId !== this.instanceId || run.mode === 'observe' || run.state !== 'prepared'
      || !run.isolatedDirectory || !rule?.enabled || rule.mode !== run.mode || rules?.revision !== run.ruleRevision
      || rule.match.sourceInstanceIds?.length !== 1 || rule.match.sourceInstanceIds[0] !== run.sourceInstanceId
      || run.cleanedAt !== undefined || run.addressing === 'ambient') {
      throw new CoreError('PROACTIVE_REVOKED', 'The preparation requires a current rule for the exact source.')
    }
    const work = await tx.get<ProactiveWorkRecord>('proactive-work', run.id)
    if (work?.status !== 'accepted' && this.expired(run, this.now())) {
      throw new CoreError('PROACTIVE_REVOKED', 'This preparation has expired.')
    }
    const control = await tx.get<{ paused: boolean; revision: number }>('proactive-control', controlKey)
    const processing = this.pauseSourceInstanceId ? await tx.get<{ paused: boolean; revision: number }>('processing-state',
      JSON.stringify(['processing-state', this.pauseSourceInstanceId])) : undefined
    if (control?.paused || (control?.revision ?? 1) !== run.controlRevision || processing?.paused
      || (processing?.revision ?? 0) !== run.processingRevision) {
      throw new CoreError('PROACTIVE_PAUSED', 'The preparation control changed or processing is paused.')
    }
    if (work?.status !== 'accepted') {
      const directory = await this.checkedDirectory(run)
      if (run.artifacts?.length) await this.verifyArtifacts(directory, run.artifacts, rule.budget.maxArtifactBytes ?? 5 * 1024 * 1024)
    }
    return { run, rule, rules }
  }

  async approve(command: ProactiveApproval, actorId: string): Promise<ProactiveRun> {
    identifier(actorId, 'approving actor')
    identifier(command?.commandId, 'commandId')
    identifier(command.runId, 'proactive run ID')
    if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 1
      || Object.keys(command).some(key => !['commandId', 'runId', 'expectedRevision'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Approve one preparation at its reviewed rule revision.')
    }
    const { runId, expectedRevision, commandId } = command
    const key = `proactive-approve:${commandId}`
    const identity = metric(JSON.stringify([actorId, runId, expectedRevision]))
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ identity: string }>('work-command', key)
      if (prior) {
        if (prior.identity !== identity) throw new CoreError('IDENTITY_CONFLICT', 'The approval changed its actor, result or rule revision.')
        const run = await tx.get<ProactiveRun>('proactive-run', runId)
        if (!run) throw new CoreError('INCOMPLETE_STATE', 'The approved preparation is missing.')
        return incidentRunView(tx, run, this.options)
      }
      const { run, rule, rules } = await this.reviewIn(tx, runId)
      if (run.ruleRevision !== expectedRevision) throw new CoreError('CONFIG_REVISION_CONFLICT', 'Review the current rule before approving this preparation.')
      if (run.scheduleActorId !== undefined && actorId !== run.scheduleActorId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the schedule owner can approve this preparation.')
      }
      if (!this.onPrepared) throw new CoreError('PROACTIVE_REVOKED', 'The work router is unavailable.')
      const { fingerprint } = await this.authorizeIn(tx, run, rule, rules, actorId)
      if (!run.authorization) {
        run.authorization = { kind: 'approval', action: 'establish-ticket', actorId, commandId, fingerprint, authorizedAt: this.now() }
        delete run.reason
        await tx.replace('proactive-run', run.id, run)
        await this.onPrepared(tx, run)
      }
      await tx.insert('work-command', key, { identity, runId })
      return incidentRunView(tx, run, this.options)
    })
  }

  async assertPreparedIn(tx: AsyncTx, runId: string) {
    const { run: reservation, rule: originalRule, rules } = await this.reviewIn(tx, runId)
    if (!reservation.authorization) throw new CoreError('PROACTIVE_REVOKED', 'Approve the prepared result before establishing work.')
    const { run, rule, event } = await this.authorizeIn(tx, reservation, originalRule, rules)
    return { run, rule, event, reservation }
  }

  async recentNotices(): Promise<ProactiveRun[]> {
    return this.storage.transaction(this.instanceId, async tx => {
      const ids = await tx.get<string[]>('proactive-notice', noticeKey) ?? []
      const runs = await Promise.all(ids.map(id => tx.get<ProactiveRun>('proactive-run', id)))
      const visible = []
      for (const run of runs) {
        if (run?.state !== 'prepared' || run.communication !== 'notify') continue
        const current = await incidentRunView(tx, run, this.options)
        if (current.sourceInstanceId && current.communication === 'notify') visible.push(current)
      }
      return visible
    })
  }

  async readArtifact(runId: string, path: string, offset = 0, maxBytes = 8192) {
    identifier(runId, 'proactive run ID')
    const run = await this.storage.transaction(this.instanceId, async tx => {
      const stored = await tx.get<ProactiveRun>('proactive-run', runId)
      if (stored?.incidentId && !(await incidentRunView(tx, stored, this.options)).sourceInstanceId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This preparation has no current source.')
      }
      return stored
    })
    const artifact = run?.artifacts?.find(item => item.path === path)
    if (!artifact || !run?.isolatedDirectory || !['prepared', 'suppressed', 'stopped'].includes(run.state)) {
      throw new CoreError('NOT_FOUND', 'This preparation has no verified artifact at that path.')
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > artifact.bytes || !Number.isInteger(maxBytes)
      || maxBytes < 1 || maxBytes > 8192) throw new CoreError('INVALID_INPUT', 'Use a bounded artifact page.')
    const base = await realpath(await this.checkedDirectory(run))
    const target = await realpath(resolve(base, path))
    const inside = relative(base, target)
    if (inside !== path.split('/').join(sep) || !inside || inside.startsWith('..') || isAbsolute(inside)) {
      throw new CoreError('ARTIFACT_UNVERIFIED', 'The artifact is no longer inside its preparation directory.')
    }
    const info = await stat(target)
    if (!info.isFile() || info.size !== artifact.bytes) {
      throw new CoreError('ARTIFACT_UNVERIFIED', 'The artifact changed since it was prepared.')
    }
    const bytes = await readFile(target)
    if (createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) {
      throw new CoreError('ARTIFACT_UNVERIFIED', 'The artifact changed since it was prepared.')
    }
    const next = Math.min(offset + maxBytes, bytes.length)
    return { runId, path, text: bytes.subarray(offset, next).toString('utf8'), nextOffset: next,
      hasMore: next < bytes.length, bytes: artifact.bytes, sha256: artifact.sha256 }
  }

  async recoverInterrupted(): Promise<number> {
    return this.storage.transaction(this.instanceId, async tx => {
      let recovered = 0
      for (const run of await this.scanRuns(tx, runsPrefix)) {
        if (run.state !== 'running') continue
        await tx.replace('proactive-run', run.id, { ...run, state: 'failed', reason: 'HOST_RESTART' })
        recovered++
      }
      return recovered
    })
  }

  abortActive() { for (const controller of this.controllers.values()) controller.abort() }

  /** A source can stop before its runtime health changes. Exclude it while checking the other observations. */
  async abortSource(sourceInstanceId: string) {
    if (!this.controllers.size) return
    const active = [...this.controllers]
    const grants = { ...this.options, sourceAvailable: (id: string, actor: string) =>
      id !== sourceInstanceId && (this.options.sourceAvailable?.(id, actor) ?? true) }
    const abort = await this.storage.transaction(this.instanceId, async tx => {
      const rules = await tx.get<StoredRules>('proactive-rule', ruleKey)
      const revoked: AbortController[] = []
      for (const [id, controller] of active) {
        const run = await tx.get<ProactiveRun>('proactive-run', id)
        if (!run || run.state !== 'running') continue
        if (run.incidentId && rules) {
          const live = await incidentSources(tx, run, rules, grants).next()
          if (!live.done) continue
        } else if (run.sourceInstanceId !== sourceInstanceId) continue
        // A late preparation can ignore cancellation or finish while the runtime is still reporting healthy.
        await tx.replace('proactive-run', id, { ...run, state: 'suppressed', reason: 'SOURCE_STOPPED' })
        revoked.push(controller)
      }
      return revoked
    })
    for (const controller of abort) controller.abort()
  }

  async stop(command: { commandId: string; runId: string; reason: string }): Promise<ProactiveRun> {
    identifier(command?.commandId, 'commandId'); identifier(command?.runId, 'proactive run ID')
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2048) {
      throw new CoreError('INVALID_INPUT', 'Stopping a preparation needs a bounded reason.')
    }
    const key = `proactive-stop:${command.commandId}`
    const fingerprint = metric(JSON.stringify([command.runId, command.reason]))
    const run = await this.storage.transaction(this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string; runId: string }>('work-command', key)
      if (prior?.fingerprint !== undefined && prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The stop command changed its target.')
      const current = await tx.get<ProactiveRun>('proactive-run', prior?.runId ?? command.runId)
      if (!current) throw new CoreError('NOT_FOUND', 'The preparation does not exist.')
      if (!prior) await tx.insert('work-command', key, { fingerprint, runId: command.runId })
      if (current.state !== 'running' && current.state !== 'prepared') return incidentRunView(tx, current, this.options)
      const stopped: ProactiveRun = { ...current, state: 'stopped', reason: command.reason }
      await tx.replace('proactive-run', current.id, stopped)
      return incidentRunView(tx, stopped, this.options)
    })
    this.controllers.get(run.id)?.abort()
    return run
  }

  async assertCurrent(candidate: ProactiveCandidate, ruleRevision: number, runId: string) {
    const blocked = await this.storage.transaction(this.instanceId, async tx => {
      const run = await tx.get<ProactiveRun>('proactive-run', runId)
      if (run?.state !== 'running') return 'PREPARATION_STOPPED'
      const rules = await tx.get<StoredRules>('proactive-rule', ruleKey)
      if (rules?.revision !== ruleRevision || run.ruleRevision !== ruleRevision) return 'RULE_CHANGED'
      const control = await tx.get<{ paused: boolean; revision: number }>('proactive-control', controlKey)
      if (control?.paused || (control?.revision ?? 1) !== run.controlRevision) return 'PROACTIVE_PAUSED'
      if (this.pauseSourceInstanceId) {
        const processing = await tx.get<{ paused: boolean; revision: number }>('processing-state',
          JSON.stringify(['processing-state', this.pauseSourceInstanceId]))
        if (processing?.paused || (processing?.revision ?? 0) !== run.processingRevision) return 'PROCESSING_PAUSED'
      }
      return this.preparationBlocked(tx, run, candidate, rules)
    })
    if (blocked) throw new CoreError(blocked, 'This preparation no longer has a current authorization.')
  }

  private async verifyArtifacts(directory: string, artifacts: ProactiveArtifact[], maxBytes: number) {
    if (!Array.isArray(artifacts) || artifacts.length > 20) throw new CoreError('ARTIFACT_UNVERIFIED', 'A preparation reports at most 20 artifacts.')
    // Resolve symlinks before comparing so an artifact cannot point outside the isolated directory.
    const base = await realpath(directory)
    const verified: ProactiveArtifact[] = []
    let total = 0
    for (const artifact of artifacts) {
      if (!artifact || typeof artifact.path !== 'string' || !artifact.path.trim() || Buffer.byteLength(artifact.path) > 1024
        || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0
        || typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(artifact.sha256)) {
        throw new CoreError('ARTIFACT_UNVERIFIED', 'A preparation reported an invalid artifact descriptor.')
      }
      let target: string, info: Awaited<ReturnType<typeof stat>>
      try {
        target = await realpath(resolve(directory, artifact.path))
        info = await stat(target)
      } catch {
        throw new CoreError('ARTIFACT_UNVERIFIED', 'An artifact does not exist inside the isolated directory.')
      }
      const inside = relative(base, target)
      if (!inside || inside.startsWith('..') || isAbsolute(inside) || !info.isFile()) {
        throw new CoreError('ARTIFACT_UNVERIFIED', 'An artifact escapes the isolated directory.')
      }
      if (info.size !== artifact.bytes) throw new CoreError('ARTIFACT_UNVERIFIED', 'An artifact size does not match its descriptor.')
      const digest = createHash('sha256').update(await readFile(target)).digest('hex')
      if (digest !== artifact.sha256) throw new CoreError('ARTIFACT_UNVERIFIED', 'An artifact digest does not match its descriptor.')
      total += artifact.bytes
      if (total > maxBytes) throw new CoreError('ARTIFACT_BUDGET', 'The prepared artifacts exceed the declared byte budget.')
      verified.push({ path: inside.split(sep).join('/'), bytes: artifact.bytes, sha256: artifact.sha256 })
    }
    return verified
  }

  private async scanRuns(tx: AsyncTx, prefix: string) {
    const items: ProactiveRun[] = []
    let cursor = prefix
    for (;;) {
      const page = await tx.scan<ProactiveRun>('proactive-run', { limit: 100, after: cursor })
      for (const item of page.items) {
        if (!item.id.startsWith(prefix)) return items
        items.push(item.value)
      }
      if (!page.cursor || !page.cursor.startsWith(prefix)) return items
      cursor = page.cursor
    }
  }

  private async insert(tx: AsyncTx, run: ProactiveRun) {
    await tx.insert('proactive-run', run.id, run)
    return run
  }

}
