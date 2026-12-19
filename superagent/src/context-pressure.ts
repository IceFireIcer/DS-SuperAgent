import { createHash } from 'node:crypto'
import type { ContextCheckpoint } from './context-compaction.js'
import type { ContextEvidenceScope } from './context-evidence.js'
import { defaultContextThresholds, routerHandoffThreshold } from './context-pressure-policy.js'
import { estimateContextTokens, validateContextWindowPolicy, type ContextWindowPlan, type ContextWindowPolicy } from './context-window.js'

export function effectiveContextPolicy(policy: ContextWindowPolicy) {
  const { thresholds } = validateContextWindowPolicy(policy)
  return { thresholds: { ...defaultContextThresholds, ...thresholds }, overrides: Object.keys(thresholds ?? {}),
    routerHandoff: routerHandoffThreshold }
}

export type EffectiveContextPolicy = ReturnType<typeof effectiveContextPolicy>

const validCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const fingerprint = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
const method = 'event-json-utf8-v1'
const summaryKinds = ['local', 'summarized', 'unavailable', 'timeout', 'revoked', 'incompatible'] as const
const retainedFields = ['originalGoal', 'latestRequirement', 'priorRequests', 'constraints', 'permissions', 'acceptanceCriteria',
  'unfinished', 'dependencies', 'questions', 'decisions', 'rejected', 'failedReasons', 'files', 'evidence', 'deliverables'] as const

type Reading = { operation: string; method: string; tokens: number }
type ActionKind = 'reduce' | 'externalize' | 'checkpoint' | 'compact'
type Trigger = 'threshold' | 'input-limit' | 'inline-limit' | 'memory-budget' | 'unknown'
type Outcome = 'applied' | 'skipped' | 'failed'
export type CompressionSkipReason = 'unsettled' | 'does-not-fit' | 'no-reduction' | 'no-safe-replacement' | 'not-applied' | 'live-exchange'
type Reason = CompressionSkipReason | 'stale' | 'persistence' | 'cancelled' | 'denied' | 'failed' | 'exhausted'
type Spill = { id: string; totalBytes: number; at?: number; trigger?: 'input-limit' | 'inline-limit' }
type PressureFailure = { kind: ActionKind; error: unknown; at?: number; trigger?: Trigger; attemptId?: string }

export interface ContextPressureInput {
  policy?: ContextWindowPolicy | undefined
  /** The untrimmed forecast and the actual decision before replacing any history. */
  forecast?: ContextWindowPlan | undefined
  initial?: ContextWindowPlan | undefined
  /** A tool follow-up can be the first step to save a checkpoint. */
  checkpointPlan?: ContextWindowPlan | undefined
  history?: readonly unknown[] | undefined
  checkpoint?: ContextCheckpoint | undefined
  omittedInjections?: number | undefined
  reducedAt?: number
  recallReductions?: { at: number; summaries: number }[]
  skipReason?: CompressionSkipReason | undefined
  skippedAt?: number
  failure?: PressureFailure
  toolFailures?: PressureFailure[]
}

export interface ContextPressureAction {
  id: string
  kind: ActionKind
  status: Outcome
  at: number
  observedTime?: true
  trigger: Trigger
  reason?: Reason
  checkpointId?: string
  range?: { startSeq: number; endSeq: number }
  throughSeq?: number
  evidenceId?: string
  totalBytes?: number
  omittedInjections?: number
  omittedSummaries?: number
  summaryStatus?: ContextCheckpoint['summaryStatus']
  summarySource?: 'checkpoint' | 'selected-notes'
  retained?: string[]
  notes?: string[]
  history?: ReturnType<typeof compareContextHistory>
}

export interface ContextPressureReport {
  id: string
  beforeNext?: boolean
  policy?: EffectiveContextPolicy
  forecast?: { projectedTokens: number; windowTokens: number; pressure: ContextWindowPlan['pressure'] }
  actions: ContextPressureAction[]
}

/** Provider usage and estimates from the request planner can include different categories. Only pair the same replacement. */
export function compareContextHistory(before?: Reading, after?: Reading) {
  const beforeTokens = validCount(before?.tokens) ? before.tokens : undefined
  const afterTokens = validCount(after?.tokens) ? after.tokens : undefined
  const values = { ...(beforeTokens === undefined ? {} : { beforeTokens }), ...(afterTokens === undefined ? {} : { afterTokens }) }
  if (beforeTokens === undefined || afterTokens === undefined) {
    return { ...values, gap: beforeTokens === undefined ? afterTokens === undefined ? 'both' : 'before' : 'after' }
  }
  if (!before?.operation || !after || before.operation !== after.operation) return { ...values, gap: 'operation' }
  if (before.method !== method || after.method !== method) return { ...values, gap: 'method' }
  return { ...values, method, savedTokens: beforeTokens - afterTokens }
}

interface LogEvent {
  type?: string
  seq?: number
  time?: number
  data?: { source?: { kind?: string; checkpointId?: string }; content?: { type?: string; text?: string }[] }
  surfaceOp?: { op?: string; startSeq?: number; endSeq?: number }
  sourceEventSeqs?: number[]
}

function replacementRange(event: LogEvent) {
  const { startSeq, endSeq } = event.surfaceOp ?? {}
  if (validCount(startSeq) && validCount(endSeq) && startSeq <= endSeq && validCount(event.seq) && endSeq < event.seq) {
    return { startSeq, endSeq }
  }
}

function replacementHistory(event: LogEvent, prior: readonly unknown[], operation: string) {
  const after = event.data && { operation, method, tokens: estimateContextTokens(JSON.stringify(event.data)) }
  const range = replacementRange(event)
  const seqs = event.sourceEventSeqs
  if (!range || !Array.isArray(seqs) || seqs[0] !== range.startSeq || seqs.at(-1) !== range.endSeq
    || seqs.some((seq, index) => !validCount(seq) || index > 0 && seq <= seqs[index - 1]!)) {
    return compareContextHistory(undefined, after)
  }
  const bySequence = new Map<number, LogEvent>()
  for (const item of prior as readonly LogEvent[]) {
    if (!validCount(item?.seq) || item.seq < range.startSeq || item.seq > range.endSeq) continue
    if (bySequence.has(item.seq)) return compareContextHistory(undefined, after)
    bySequence.set(item.seq, item)
  }
  let tokens = 0
  for (const seq of seqs) {
    const item = bySequence.get(seq)
    if (!item?.data || !item.type) return compareContextHistory(undefined, after)
    if (item.type.endsWith('/message') || item.type === 'tool/result') tokens += estimateContextTokens(JSON.stringify(item.data))
  }
  return compareContextHistory({ operation, method, tokens }, after)
}

function retainedSummary(event: LogEvent, checkpoint: ContextCheckpoint | undefined, redact: (text: string) => string) {
  const block = event.data?.content?.[0]
  if (!checkpoint || block?.type !== 'text' || typeof block.text !== 'string') return
  const boundary = block.text.indexOf('\n')
  if (boundary < 0) return
  let payload
  try { payload = JSON.parse(block.text.slice(boundary + 1)) } catch { return }
  if (payload?.originalLog?.sessionId !== checkpoint.sessionId || payload.originalLog.throughSeq !== checkpoint.throughSeq
    || payload.generation !== checkpoint.generation || payload.directionVersion !== checkpoint.directionVersion) return
  const retained = retainedFields.filter(key => {
    const fact = key === 'priorRequests' ? checkpoint.priorRequests : checkpoint.facts?.[key]
    return fact?.length && JSON.stringify(payload[key]) === JSON.stringify(fact)
  })
  if (payload.processNotes === undefined) return { retained, summarySource: 'checkpoint' as const }
  if (checkpoint.summaryStatus !== 'summarized' || !checkpoint.summary?.length
    || JSON.stringify(payload.processNotes) !== JSON.stringify(checkpoint.summary)) return { retained }
  return { retained, summarySource: 'selected-notes' as const, notes: checkpoint.summary.slice(0, 6).map(text => redact(text).slice(0, 2048)) }
}

function failureReason(error: unknown): Reason {
  const { code, name } = (error ?? {}) as { code?: string; name?: string }
  if (code === 'CONTEXT_CHECKPOINT_STALE') return 'stale'
  if (code === 'CONTEXT_WINDOW_EXHAUSTED') return 'exhausted'
  if (code === 'PERSISTENCE_REQUIRED' || code === 'STORAGE_UNAVAILABLE') return 'persistence'
  if (code === 'SOURCE_NOT_AUTHORIZED' || code === 'AUXILIARY_REVOKED') return 'denied'
  if (name === 'AbortError' || code === 'ABORT_ERR') return 'cancelled'
  return 'failed'
}

interface PressureCapture {
  instanceId: string
  turnId: string
  scope: Readonly<ContextEvidenceScope>
  observedAt: number
  startSeq: number
  endSeq: number
  events: readonly unknown[]
  spills: readonly Spill[]
  trace: ContextPressureInput
  checkpointId?: string | undefined
  compacted?: boolean | undefined
  beforeNext?: boolean
  redact: (text: string) => string
}

function validPlan(plan: ContextWindowPlan | undefined, scope: ContextEvidenceScope) {
  return plan?.role === scope.role && validCount(plan.windowTokens) && plan.windowTokens > 0
    && validCount(plan.projectedTokens) ? plan : undefined
}

/** Project immutable request facts only. Never persist a raw prompt, model output, tool value or error message. */
export function captureContextPressure(input: PressureCapture): ContextPressureReport {
  const { trace, scope, observedAt, turnId, beforeNext } = input
  const forecast = validPlan(trace.forecast, scope)
  const initial = validPlan(trace.initial, scope)
  const checkpointPlan = validPlan(trace.checkpointPlan, scope) ?? initial
  const checkpoint = trace.checkpoint
  const saved = checkpoint && checkpoint.instanceId === input.instanceId && checkpoint.role === scope.role
    && checkpoint.sessionId === scope.sessionId && checkpoint.generation === scope.generation && checkpoint.ticketId === scope.ticketId
    && digest(checkpoint.id) && (!input.checkpointId || checkpoint.id === input.checkpointId) ? checkpoint : undefined
  const checkpointId = saved?.id ?? (!checkpoint && digest(input.checkpointId) ? input.checkpointId : undefined)
  const failure = trace.failure
  const id = fingerprint([turnId, beforeNext, checkpointId, failure?.kind, failure?.attemptId ?? failure?.at,
    failure && failureReason(failure.error)])
  const actions: ContextPressureAction[] = []
  const action = (kind: ActionKind, status: Outcome, trigger: Trigger, at: number | undefined, details: Partial<ContextPressureAction>) => {
    const key = fingerprint([id, kind, status, details.evidenceId, actions.length])
    const time = validCount(at) ? { at } : { at: observedAt, observedTime: true as const }
    actions.push({ id: key, kind, status, ...time, trigger, ...details })
  }
  if (!beforeNext && validCount(trace.omittedInjections) && trace.omittedInjections > 0) {
    const trigger = forecast ? forecast.reduce ? 'threshold' : 'memory-budget' : 'unknown'
    action('reduce', 'applied', trigger, trace.reducedAt, { omittedInjections: trace.omittedInjections })
  }
  for (const reduction of trace.recallReductions ?? []) {
    if (validCount(reduction.summaries) && reduction.summaries > 0) {
      action('reduce', 'applied', 'threshold', reduction.at, { omittedSummaries: reduction.summaries })
    }
  }
  const seen = new Set<string>()
  for (const spill of input.spills) {
    if (!digest(spill.id) || seen.has(spill.id) || !validCount(spill.totalBytes)) continue
    seen.add(spill.id)
    action('externalize', 'applied', spill.trigger ?? 'unknown', spill.at,
      { evidenceId: spill.id, totalBytes: spill.totalBytes })
  }
  const trigger = checkpointPlan?.exhausted ? 'input-limit' : checkpointPlan?.checkpoint ? 'threshold' : 'unknown'
  const link = checkpointId ? { checkpointId } : {}
  if (checkpointId) {
    action('checkpoint', 'applied', trigger, saved?.createdAt, { ...link,
      ...(validCount(saved?.throughSeq) ? { throughSeq: saved.throughSeq } : {}),
      ...(saved && summaryKinds.includes(saved.summaryStatus) ? { summaryStatus: saved.summaryStatus } : {}) })
  }
  for (const item of trace.toolFailures ?? []) {
    action(item.kind, 'failed', item.trigger ?? 'unknown', item.at, { reason: failureReason(item.error) })
  }
  if (failure?.kind === 'compact' && failureReason(failure.error) === 'exhausted' && trace.skipReason && saved) {
    action('compact', 'skipped', trigger, trace.skippedAt, { ...link, reason: trace.skipReason })
  } else if (failure) {
    action(failure.kind, 'failed', failure.trigger ?? trigger, failure.at,
      { ...link, reason: failureReason(failure.error) })
  }
  if (failure?.kind !== 'compact') {
    const replacements = (input.events as readonly LogEvent[]).filter(event => event?.type === 'user/message'
      && validCount(event.seq) && event.seq >= input.startSeq && event.seq <= input.endSeq && event.surfaceOp?.op === 'replace'
      && event.data?.source?.kind === 'superagent-checkpoint' && checkpointId && event.data.source.checkpointId === checkpointId)
    const replacement = replacements.length === 1 ? replacements[0] : undefined
    const range = replacement && replacementRange(replacement)
    if (replacement && range && input.compacted !== false) {
      const operation = fingerprint([id, replacement.seq, range])
      action('compact', 'applied', trigger, replacement.time, { ...link,
        range, ...retainedSummary(replacement, saved, input.redact),
        history: replacementHistory(replacement, trace.history ?? [], operation) })
    } else if (input.compacted === false && saved && (trace.skipReason || initial?.compact || initial?.exhausted)) {
      action('compact', 'skipped', trigger, trace.skippedAt, { ...link, reason: trace.skipReason ?? 'no-safe-replacement' })
    }
  }
  return { id, ...(beforeNext ? { beforeNext } : {}), ...(trace.policy ? { policy: effectiveContextPolicy(trace.policy) } : {}),
    ...(forecast ? { forecast: { projectedTokens: forecast.projectedTokens, windowTokens: forecast.windowTokens,
      pressure: forecast.pressure } } : {}), actions }
}

export function pressureView(report: ContextPressureReport, evidence: ReadonlySet<string>, checkpoints: ReadonlySet<string>) {
  const actions = report.actions.map(({ checkpointId, evidenceId, notes, retained, ...item }) => {
    const authorized = checkpointId && checkpoints.has(checkpointId)
    return { ...item, ...(authorized ? { checkpointId, ...(notes ? { notes } : {}), ...(retained ? { retained } : {}) } : {}),
      ...(evidenceId && evidence.has(evidenceId) ? { evidenceId } : {}) }
  })
  return { ...report, actions }
}
