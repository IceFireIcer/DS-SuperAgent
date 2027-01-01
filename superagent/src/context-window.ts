import { isRecallTool } from './context-recall.js'
import { isCapabilityResult } from './capability-lifecycle.js'
import type { RequestMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ContextCheckpointInput, ContextCompaction } from './context-compaction.js'
import { contextPageLimit, contextReferenceBytes, type BoundContextEvidence, type ContextEvidenceRef, type ContextEvidenceScope } from './context-evidence.js'
import type { ContextPressureInput } from './context-pressure.js'
import { defaultContextThresholds as initialThresholds } from './context-pressure-policy.js'
import { CoreError } from './model.js'
import type { NativeTool } from './native-sessions.js'

type ContextRole = ContextEvidenceScope['role']
const categories = ['system', 'history', 'task', 'memory', 'tools', 'results', 'output'] as const
export type ContextWeights = Record<typeof categories[number], number>
const initialWeights: Record<ContextRole, ContextWeights> = {
  main: { system: 10, history: 35, task: 15, memory: 15, tools: 5, results: 5, output: 15 },
  router: { system: 10, history: 15, task: 30, memory: 15, tools: 5, results: 10, output: 15 },
  worker: { system: 10, history: 15, task: 20, memory: 10, tools: 10, results: 20, output: 15 },
}
export type ContextPressure = 'normal' | keyof typeof initialThresholds

export interface ContextWindowPolicy {
  /** Relative weights. A phase can override an individual role weight without restating the entire allocation. */
  roles?: Partial<Record<ContextRole, Partial<ContextWeights>>>
  phases?: Record<string, Partial<ContextWeights>>
  thresholds?: Partial<typeof initialThresholds>
  lowFrequencyTools?: readonly string[]
  maxInlineBytes?: number
}

export interface ContextWindowInput {
  role: ContextRole
  windowTokens: number
  phase?: string
  policy?: ContextWindowPolicy
  /** Prior context only. Forecasts are incremental, including any expected output beyond the current input. */
  usedTokens?: number
  nextInputTokens?: number
  nextToolTokens?: number
  nextOutputTokens?: number
  outputCap?: number
}

export function validateContextWindowPolicy(policy: ContextWindowPolicy) {
  const invalid = (message: string): never => { throw new CoreError('INVALID_CONFIG', message) }
  const record = (value: unknown): value is object => !!value && typeof value === 'object' && !Array.isArray(value)
  if (!record(policy) || Object.keys(policy).some(key => !['roles', 'phases', 'thresholds', 'lowFrequencyTools', 'maxInlineBytes'].includes(key))) {
    invalid('Unknown context window policy option.')
  }
  if (policy.roles !== undefined && (!record(policy.roles) || Object.keys(policy.roles).some(role => !Object.hasOwn(initialWeights, role)))) {
    invalid('Use a Main, Router or Worker context policy.')
  }
  if (policy.phases !== undefined && !record(policy.phases)) invalid('Use named phases for context allocations.')
  for (const [name, weights] of [...Object.entries(policy.roles ?? {}), ...Object.entries(policy.phases ?? {})]) {
    if (!name.trim() || !record(weights) || Object.entries(weights).some(([key, value]) => !Object.hasOwn(initialWeights.main, key)
      || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER || (key === 'output' && value === 0))) {
      invalid('Context weights must be finite and nonnegative with a positive output reserve.')
    }
  }
  if (policy.thresholds !== undefined && (!record(policy.thresholds) || Object.keys(policy.thresholds).some(key => !Object.hasOwn(initialThresholds, key)))) {
    invalid('Unknown context pressure threshold.')
  }
  const thresholds = { ...initialThresholds, ...policy.thresholds }
  let previous = 0
  for (const threshold of Object.values(thresholds)) {
    if (!Number.isFinite(threshold) || threshold <= previous || threshold > 1) invalid('Context thresholds must increase from zero to one.')
    previous = threshold
  }
  if (policy.lowFrequencyTools !== undefined && (!Array.isArray(policy.lowFrequencyTools)
    || policy.lowFrequencyTools.some(name => typeof name !== 'string' || !name.trim()))) invalid('Specify low-frequency tools by name.')
  if (policy.maxInlineBytes !== undefined && (!Number.isSafeInteger(policy.maxInlineBytes) || policy.maxInlineBytes < 1)) {
    invalid('The inline byte limit must be a positive integer.')
  }
  return policy
}

function allocate(windowTokens: number, role: ContextRole, phase: string, policy: ContextWindowPolicy) {
  const base = initialWeights[role]
  // On tool follow-ups, reserve more of the optional recall allocation for fresh evidence.
  const transfer = phase === 'followup' ? base.memory / 2 : 0
  const weights = { ...base, memory: base.memory - transfer, results: base.results + transfer,
    ...policy.roles?.[role], ...(policy.phases && Object.hasOwn(policy.phases, phase) ? policy.phases[phase] : {}) }
  const total = categories.reduce((sum, name) => sum + weights[name], 0)
  const budgets = { ...weights }
  let remaining = windowTokens
  for (const name of categories) {
    budgets[name] = Math.floor(windowTokens * weights[name] / total)
    remaining -= budgets[name]
  }
  // Credit fractional tokens to the reserve, including on very small windows.
  budgets.output += remaining
  return budgets
}

export function planContextWindow(input: ContextWindowInput) {
  const { role, phase = 'initial', windowTokens, policy = {}, usedTokens = 0,
    nextInputTokens = 0, nextToolTokens = 0, nextOutputTokens = 0 } = input
  const inputTokens = usedTokens + nextInputTokens + nextToolTokens
  const projectedTokens = inputTokens + nextOutputTokens
  if (!Object.hasOwn(initialWeights, role) || !Number.isSafeInteger(windowTokens) || windowTokens < 1
    || typeof phase !== 'string' || !phase.trim()
    || [usedTokens, nextInputTokens, nextToolTokens, nextOutputTokens, projectedTokens].some(count => !Number.isSafeInteger(count) || count < 0)) {
    throw new CoreError('INVALID_INPUT', 'Use a role, phase, positive model window and nonnegative token counts.')
  }
  validateContextWindowPolicy(policy)
  const thresholds = { ...initialThresholds, ...policy.thresholds }
  const budgets = allocate(windowTokens, role, phase, policy)
  if (input.outputCap !== undefined && (!Number.isSafeInteger(input.outputCap) || input.outputCap < 1)) {
    throw new CoreError('INVALID_INPUT', 'Choose a positive output limit for the selected model.')
  }
  const outputTokens = Math.min(input.outputCap ?? Infinity, Math.max(1, budgets.output, nextOutputTokens))
  const inputLimit = Math.max(0, windowTokens - outputTokens)
  const remainingTokens = Math.max(0, inputLimit - inputTokens)
  const projectedUsage = projectedTokens / windowTokens
  const reduce = projectedUsage >= thresholds.reduce
  const externalize = projectedUsage >= thresholds.externalize
  const checkpoint = projectedUsage >= thresholds.checkpoint
  const compact = projectedUsage >= thresholds.compact
  const pressure: ContextPressure = compact ? 'compact' : checkpoint ? 'checkpoint' : externalize ? 'externalize' : reduce ? 'reduce' : 'normal'
  return { role, phase, windowTokens, budgets, usedTokens, inputTokens, projectedTokens, projectedUsage, outputTokens, inputLimit,
    remainingTokens, pressure, reduce, externalize, checkpoint, compact, exhausted: inputLimit === 0 || inputTokens > inputLimit }
}

export type ContextWindowPlan = ReturnType<typeof planContextWindow>

/** Only a settled turn can yield ownership. A provider output cap alone says nothing about input pressure. */
export function shouldRolloverContext(turnEvents: readonly unknown[], plan?: ContextWindowPlan, policy?: ContextWindowPolicy) {
  if (!plan) return false
  const events = turnEvents as readonly SessionEvent[]
  const boundary = events.findLast(event => event.type === 'turn/start' || event.type === 'turn/end')
  if (boundary?.type !== 'turn/end' || !['stop', 'max-tokens'].includes(boundary.data.reason.kind)) return false
  const last = events.findLast(event => event.type === 'assistant/message' && event.data.turn === boundary.data.turn)
  const usage = last?.type === 'assistant/message' ? last.data.usage : undefined
  if (!usage) return plan.compact || plan.exhausted
  const total = usage.totalTokens ?? usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  if (!Number.isSafeInteger(total) || total <= 0) return plan.compact || plan.exhausted
  return total >= Math.ceil(plan.windowTokens * (policy?.thresholds?.compact ?? initialThresholds.compact))
}

/** Approximation for text and JSON before the provider reports its own token usage. */
export function estimateContextTokens(text: string) {
  return Math.ceil(Buffer.byteLength(text) / 3)
}

export function requireSpace(plan: ContextWindowPlan, reference?: ContextEvidenceRef, checkpointId?: string,
  tools?: { tokens: number; evidenceReader: boolean }) {
  if (plan.exhausted) {
    const detail = tools?.tokens ? ` Required tools${tools.evidenceReader ? ', including the evidence reader,' : ''} use ${tools.tokens} input tokens.` : ''
    const message = `The ${plan.role} context needs ${plan.inputTokens} input tokens with ${plan.outputTokens} reserved for output in a ${plan.windowTokens}-token window.${detail} Resume from the saved progress after freeing context.`
    throw Object.assign(new CoreError('CONTEXT_WINDOW_EXHAUSTED', message), { plan, ...(reference ? { evidenceId: reference.id } : {}),
      ...(checkpointId ? { checkpointId } : {}) })
  }
}

interface RequestOptions extends ContextWindowInput {
  system?: string
  sessionId?: string
  tools: readonly NativeTool[]
  evidence?: BoundContextEvidence
}

function checkEvidence({ evidence, role, sessionId, tools }: RequestOptions) {
  if (!evidence) return
  if (evidence.scope.role !== role || sessionId !== undefined && evidence.scope.sessionId !== sessionId) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Bind context evidence to the requesting role and Session.')
  }
  if (tools.some(tool => tool.name === evidence.tool.name)) {
    throw new CoreError('INVALID_CONFIG', 'Context evidence requires a dedicated reader tool.')
  }
}

function toolTokens(tools: readonly NativeTool[]) {
  return tools.reduce((sum, { name, description, parameters }) => sum + estimateContextTokens(JSON.stringify({ name, description, parameters })), 0)
}

function resultLimit(plan: ContextWindowPlan, policy?: ContextWindowPolicy) {
  const tokens = plan.externalize ? Math.floor(plan.budgets.results / 2) : plan.budgets.results
  return Math.min(tokens * 3, policy?.maxInlineBytes ?? contextPageLimit)
}

function lowFrequencyTool(tool: NativeTool, policy?: ContextWindowPolicy) {
  if (!policy?.lowFrequencyTools && tool.name === 'list_skills' && tool.parameters.query) return false
  return (policy?.lowFrequencyTools ?? ['list_skills', 'propose_memory']).includes(tool.name)
}

/** Prepare uncommitted messages only. The DSH loop's logged history is immutable. */
export async function prepareContextRequest(options: RequestOptions & { messages: readonly RequestMessage[] }) {
  checkEvidence(options)
  const { messages, system = '', evidence } = options
  const base = (options.nextInputTokens ?? 0) + estimateContextTokens(system)
  const size = (message: RequestMessage) => estimateContextTokens(JSON.stringify(message.content))
  const forecast = planContextWindow({ ...options, nextInputTokens: base + toolTokens(options.tools)
    + messages.reduce((sum, message) => sum + size(message), 0) })
  const tools = options.tools.filter(tool => !forecast.externalize || !lowFrequencyTool(tool, options.policy))
  const selected: RequestMessage[] = []
  const toolNames = new Map<string, string>()
  let memory = 0
  let results = 0
  let needsReader = !!evidence && await evidence.hasReferences()
  for (const message of messages) {
    const source = message.source
    if (message.role === 'user' && source && 'form' in source && ['recall', 'catalog'].includes(String(source.form))) {
      if (forecast.reduce || memory + size(message) > forecast.budgets.memory) continue
      memory += size(message)
    }
    if (message.role === 'assistant') {
      for (const block of message.content) if (block.type === 'tool-call') toolNames.set(block.id, block.name)
    }
    if (message.role === 'tool' && evidence && message.content.every(block => block.type === 'text')) {
      const text = message.content.map(block => block.type === 'text' ? block.text : '').join('')
      const name = toolNames.get(message.toolCallId)
      const bytes = Buffer.byteLength(text)
      if (name !== evidence.tool.name && results + bytes > resultLimit(forecast, options.policy)) {
        const ref = JSON.stringify(await evidence.store(text, name))
        selected.push({ ...message, content: [{ type: 'text', text: ref }] })
        results += Buffer.byteLength(ref)
        needsReader = true
        continue
      }
      results += bytes
    }
    selected.push(message)
  }
  if (needsReader && evidence) tools.push(evidence.tool)
  const plan = planContextWindow({ ...options, nextInputTokens: base + toolTokens(tools) + selected.reduce((sum, message) => sum + size(message), 0) })
  requireSpace(plan)
  return { messages: selected, tools, plan, forecast }
}

export interface NativeContextInput extends RequestOptions {
  text: string
  compaction?: ContextCompaction
  checkpoint?: ContextCheckpointInput
  /** Per execution, so a rejected preflight can still report the decisions it made. */
  pressureTrace?: ContextPressureInput | undefined
  /** Optional recall in descending order of relevance. User instructions always belong in text. */
  injections?: readonly string[]
}

/** Use before registering the Session tools. Account for results before DSH appends them to its immutable log. */
export async function prepareNativeContext(options: NativeContextInput) {
  checkEvidence(options)
  const { role, evidence, policy, windowTokens, injections = [], pressureTrace: trace } = options
  let readerActive = !!evidence && await evidence.hasReferences()
  const readerCost = evidence ? toolTokens([evidence.tool]) : 0
  const base = (options.nextInputTokens ?? 0) + estimateContextTokens(options.system ?? '')
  const forecast = planContextWindow({ ...options, nextInputTokens: base + toolTokens(options.tools) + (readerActive ? readerCost : 0)
    + estimateContextTokens([options.text, ...injections].join('\n\n')) })
  const active = options.tools.filter(tool => !forecast.externalize || !lowFrequencyTool(tool, policy))
  let text = options.text
  let memory = 0
  let included = 0
  for (const injection of injections) {
    const cost = estimateContextTokens(`\n\n${injection}`)
    if (forecast.reduce || memory + cost > forecast.budgets.memory) break
    memory += cost
    included++
    text += `\n\n${injection}`
  }
  if (trace && included < injections.length) {
    trace.omittedInjections = injections.length - included
    trace.reducedAt = Date.now()
  }
  const predictedResult = options.nextToolTokens ?? 0
  const predictSpill = evidence && predictedResult * 3 > resultLimit(forecast, policy)
  // Forecast a bounded reference and the reader schema in place of a raw result that cannot be sent inline.
  const nextToolTokens = predictSpill ? Math.ceil(contextReferenceBytes / 3) + (readerActive ? 0 : readerCost) : predictedResult
  const schemaTokens = toolTokens(active) + (readerActive ? readerCost : 0)
  const budget = { ...options, nextToolTokens, nextInputTokens: base + schemaTokens + estimateContextTokens(text) }
  const initial = planContextWindow(budget)
  if (trace) {
    trace.forecast = forecast
    trace.initial = initial
  }
  const { compaction, checkpoint, sessionId } = options
  const scope = evidence?.scope
  if (scope && (checkpoint?.generation !== undefined && checkpoint.generation !== scope.generation
    || checkpoint?.ticketId !== undefined && checkpoint.ticketId !== scope.ticketId)) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Bind the checkpoint to the current Session generation and Ticket.')
  }
  const prepared = compaction && sessionId && (checkpoint?.rebuild || initial.checkpoint || initial.exhausted)
    ? await compaction.prepare({ ...scope, ...checkpoint, sessionId, role, text: options.text, plan: initial }).catch(error => {
      if (trace) trace.failure = { kind: 'checkpoint', error, at: Date.now() }
      throw error
    }) : undefined
  if (trace && prepared) {
    trace.checkpoint = prepared.checkpoint
    trace.checkpointPlan = initial
    if (prepared.skipReason) {
      trace.skipReason = prepared.skipReason
      trace.skippedAt = Date.now()
    }
  }
  if (checkpoint?.rebuild && !prepared?.applyCompaction) {
    throw Object.assign(new CoreError('CONTEXT_REBUILD_REQUIRED', 'The previous exchange cannot be safely replaced. Resume from the saved progress with a compatible model.'),
      { checkpointId: prepared?.checkpoint.id })
  }
  const plan = prepared?.applyCompaction ? planContextWindow({ ...budget, usedTokens: prepared.historyTokens }) : initial
  requireSpace(plan, undefined, prepared?.checkpoint.id, { tokens: schemaTokens, evidenceReader: readerActive })
  let occupied = plan.inputTokens - nextToolTokens
  let resultBytes = 0
  const spills: { id: string; source: string; totalBytes: number; at: number; trigger: 'input-limit' | 'inline-limit' }[] = []
  let latest = plan
  let externalize = forecast.externalize
  const phase = !options.phase || options.phase === 'initial' ? 'followup' : options.phase
  const followup = (tokens: number) => planContextWindow({ role, windowTokens, phase, usedTokens: occupied,
    nextToolTokens: tokens, nextOutputTokens: plan.outputTokens, outputCap: plan.outputTokens, ...(policy ? { policy } : {}) })

  let saved = prepared?.checkpoint
  let saving: Promise<void> | undefined
  function failedToolAction(kind: 'checkpoint' | 'externalize', next: ContextWindowPlan, error: unknown) {
    if (!trace) return
    const failures = trace.toolFailures ??= []
    const trigger = next.exhausted ? 'input-limit' : kind === 'checkpoint' ? 'threshold' : 'inline-limit'
    if (failures.length < 64) failures.push({ kind, trigger, error, at: Date.now() })
  }
  async function account(value: string, extraTokens = 0, reference?: ContextEvidenceRef) {
    const next = followup(estimateContextTokens(value) + extraTokens)
    latest = next
    // A live step can save progress but cannot replace either half of an unfinished tool exchange.
    if (!saved && !saving && compaction && sessionId && (next.checkpoint || next.exhausted)) {
      const facts = { ...checkpoint?.facts }
      if (reference) facts.evidence = [...(facts.evidence ?? []), reference.id]
      saving = compaction.prepare({ ...scope, ...checkpoint, sessionId, role, text: options.text, plan: next,
        facts, allowForward: false }).then(result => {
        saved = result.checkpoint
        if (!trace) return
        trace.checkpointPlan = next
        trace.checkpoint = saved
        if (next.compact || next.exhausted) {
          trace.skipReason = 'live-exchange'
          trace.skippedAt = Date.now()
        }
      }, error => {
        failedToolAction('checkpoint', next, error)
        throw error
      })
    }
    if (!next.exhausted) occupied = next.inputTokens
    resultBytes += Buffer.byteLength(value)
    externalize ||= next.externalize
    if (saving) await saving
    requireSpace(next, reference, saved?.id)
    return value
  }

  const tools: NativeTool[] = active.map(tool => ({ ...tool, execute: async (args, signal, agent) => {
    const value = await tool.execute(args, signal, agent)
    const next = followup(estimateContextTokens(value))
    externalize ||= next.externalize
    const inline = resultBytes + Buffer.byteLength(value) <= resultLimit(next, policy)
    if (!evidence || isRecallTool(tool.name) || isCapabilityResult(tool.name) || (!next.exhausted && inline)) return account(value)
    const ref = await evidence.store(value, tool.name).catch(error => {
      failedToolAction('externalize', next, error)
      throw error
    })
    if (spills.length < 64) spills.push({ id: ref.id, source: tool.name, totalBytes: ref.totalBytes,
      at: Date.now(), trigger: next.exhausted ? 'input-limit' : 'inline-limit' })
    const charge = readerActive ? 0 : readerCost
    readerActive = true
    return account(JSON.stringify(ref), charge, ref)
  } }))
  if (evidence) {
    tools.push({ ...evidence.tool, execute: async (args, signal, agent) => {
      const requested = args.maxBytes ? Number(args.maxBytes) : 4096
      if (!Number.isInteger(requested) || requested < 4 || requested > contextPageLimit) {
        throw new CoreError('INVALID_INPUT', 'Choose an evidence page between 4 and 16384 bytes.')
      }
      // A page is already original evidence. Never replace it with a reference to another page.
      const availableBytes = followup(0).remainingTokens * 3
      let maxBytes = Math.max(4, Math.min(requested, availableBytes))
      for (;;) {
        const value = await evidence.tool.execute({ ...args, maxBytes: String(maxBytes) }, signal, agent)
        if (Buffer.byteLength(value) <= availableBytes || maxBytes === 4) return account(value)
        maxBytes = Math.max(4, Math.floor(maxBytes / 2))
      }
    } })
  }
  function when(tool: NativeTool) {
    if (tool.name === evidence?.tool.name) return readerActive
    return !externalize || !lowFrequencyTool(tool, policy)
  }
  return { text, tools, when, plan, forecast, spills, currentPlan: () => latest,
    estimates: () => ({ system: estimateContextTokens(options.system ?? ''), task: estimateContextTokens(options.text),
      history: prepared?.applyCompaction ? prepared.historyTokens : options.usedTokens ?? 0,
      memory, results: Math.ceil(resultBytes / 3), tools: toolTokens(tools.filter(when)), output: latest.outputTokens }),
    get checkpoint() { return saved }, applyCompaction: prepared?.applyCompaction }
}
