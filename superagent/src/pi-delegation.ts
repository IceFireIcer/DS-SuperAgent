import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createToolResultMessage, MessageId, ReasoningEffortId, ToolCallId,
  type Message, type TokenUsage, type ToolSchema } from '@deepseek-ai/dsh-llm'
import { parameterSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools'
import { estimateContextTokens } from './context-window.js'
import { CoreError, identifier } from './model.js'
import { sessionUsage, type SessionTokenUsage } from './native-sessions.js'
import type { ProductUsageCall } from './product-usage.js'
import type { SubagentRecord, SubagentScope } from './subagents.js'
import type { UsageBudgets } from './usage-budgets.js'
import { digest } from './operation-approval.js'

// Only the public Agent and stream interfaces are required; the deployment supplies the optional SDK.
interface PiStream {
  push(event: object): void
  end(): void
}
interface PiAgent {
  prompt(text: string): Promise<void>
  waitForIdle(): Promise<void>
  abort(): void
  subscribe(handler: (event: { type: string }) => void): () => void
}
interface PiSdk {
  Agent: new (options: object) => PiAgent
  createAssistantMessageEventStream(): PiStream
}

export const piAgentPackage = '@mariozechner/pi-agent-core'
export const piVersion = '0.73.1'
export type PiAccess = 'read' | 'read-write'

export interface PiOperation {
  id: string
  tool: 'read_file' | 'write_file'
  parameterDigest: string
  startedAt: number
  state: 'pending' | 'completed' | 'failed'
  endedAt?: number
  resultDigest?: string
}

const failed = () => new CoreError('SUBAGENT_FAILED', 'Pi could not finish the delegated subtask.')
const scopeChanged = () => new CoreError('STALE_ASSIGNMENT', 'The Worker no longer authorizes this Pi subtask.')

/** The Pi loop sees only bounded file tools and a model transport owned by the original DSH Worker. */
export class PiDelegation {
  private readonly messages: Message[]
  private readonly tools: ToolSchema[]
  private readonly pending = new Set<string>()
  private readonly seen = new Set<string>()
  private readonly calls: { type: 'assistant/message'; data: { usage?: TokenUsage } }[] = []
  readonly usageCalls: ProductUsageCall[] = []
  readonly operations: PiOperation[] = []
  private readonly controller = new AbortController()
  private readonly running = new Set<Promise<void>>()
  private readonly system = 'Complete the delegated text task within the supplied file tools. Return evidence to the parent Worker.'
  private agent?: PiAgent
  private answer?: string
  private incomplete = false
  private unsettled = false
  private end = false

  constructor(private readonly context: Context, private readonly record: SubagentRecord & { messageId: string; deadlineAt: number },
    private readonly scope: SubagentScope, private readonly guard: () => Promise<void>, private readonly budgets: UsageBudgets | undefined,
    private readonly persist: (usageCalls: ProductUsageCall[], operations: PiOperation[], usage: SessionTokenUsage) => Promise<void>) {
    this.messages = [{ id: MessageId(record.messageId), role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: record.task }] }]
    this.tools = scope.tools.map(tool => ({ name: tool.name, description: tool.description,
      parameters: { ...parameterSchemaSpecToJsonSchema(tool.parameters), additionalProperties: false } }))
  }

  private async check() {
    this.controller.signal.throwIfAborted()
    await this.guard()
    await this.scope.checkDestination?.(this.messages.some(message => message.role === 'tool'))
    this.controller.signal.throwIfAborted()
  }

  private async invoke(name: string, id: string, args: Record<string, unknown>) {
    const selected = this.scope.tools.find(tool => tool.name === name)
    if (this.unsettled || this.incomplete || name !== 'read_file' && name !== 'write_file'
      || !selected || !this.pending.delete(id) || typeof args.path !== 'string'
      || name === 'write_file' && typeof args.text !== 'string' || Object.keys(args).some(key => key !== 'path' && !(key === 'text' && name === 'write_file'))) {
      this.incomplete = true
      throw failed()
    }
    await this.check()
    const operation: PiOperation = { id: digest([this.record.sessionId, id]), tool: name,
      parameterDigest: digest(args), startedAt: Date.now(), state: 'pending' }
    this.operations.push(operation)
    try {
      await this.persist(this.usageCalls, this.operations, this.usage)
      await this.check()
      // A failed write may have reached the workspace before the tool lost its acknowledgement.
      this.unsettled = name === 'write_file'
      const output = await selected.execute(args, this.controller.signal)
      Object.assign(operation, { state: 'completed', endedAt: Date.now(), resultDigest: digest(output) })
      await this.persist(this.usageCalls, this.operations, this.usage)
      this.unsettled = false
      await this.check()
      const content = [{ type: 'text' as const, text: output }]
      this.messages.push(createToolResultMessage({ callId: ToolCallId(id), content, isError: false }))
      return { content, details: {} }
    } catch (error) {
      this.incomplete = true
      if (!this.unsettled && operation.state === 'pending') {
        Object.assign(operation, { state: 'failed', endedAt: Date.now() })
        await this.persist(this.usageCalls, this.operations, this.usage)
      }
      throw error
    }
  }

  private async generate(signal: AbortSignal, stream: PiStream) {
    if (this.pending.size || this.incomplete || this.unsettled || this.calls.length >= 24) throw failed()
    const { provider, model, effort } = this.scope.model
    const { ticketId, messageId, sessionId, deadlineAt } = this.record
    await this.check()
    const prepared = await this.context.llm.prepareCall({ provider, model, maxTokens: 4096,
      ...(effort ? { reasoningEffort: ReasoningEffortId(effort) } : {}) }, signal)
    if (prepared.config.provider !== provider || prepared.config.model !== model
      || prepared.inputModalities && !prepared.inputModalities.includes('text')) throw scopeChanged()
    const requestId = randomUUID()
    const reservation = await this.budgets?.reserve({ requestId, ticketId, messageId, sessionId, piChildId: this.record.id,
      role: 'subagent', purpose: 'delegation', lane: 'foreground', provider, model,
      inputTokens: estimateContextTokens(JSON.stringify([this.system, this.messages, this.tools])),
      outputTokens: prepared.config.maxTokens ?? 4096, durationMs: Math.max(1, deadlineAt - Date.now()) })
    try { await this.check(); signal.throwIfAborted() }
    catch (error) { await this.budgets?.cancel(reservation); throw error }
    const call = new BlockAssembler()
    const started = Date.now()
    let finished = false
    try {
      const response = prepared.stream({ ...prepared.config, messages: this.messages, tools: this.tools, system: this.system, signal })
      for await (const chunk of response) {
        call.push(chunk)
        if (chunk.type === 'finish') { finished = true; break }
      }
    } finally {
      const entry = { type: 'assistant/message' as const, data: call.usage ? { usage: call.usage } : {} }
      this.calls.push(entry)
      const usage = sessionUsage([entry])
      const elapsedMs = Math.max(0, Date.now() - started)
      this.usageCalls.push({ seq: this.calls.length, at: started, elapsedMs, callId: requestId, messageId, provider, model, usage })
      this.unsettled = true
      await this.persist(this.usageCalls, this.operations, this.usage)
      await this.budgets?.settle(reservation, call.usage ? usage : undefined, elapsedMs)
      this.unsettled = false
    }
    await this.check()
    if (!finished || call.finish.kind !== 'stop' && call.finish.kind !== 'tool-calls') throw failed()
    const assistant = call.message({ provider, model })
    const blocks = []
    for (const block of assistant.content) {
      if (block.type === 'text') blocks.push({ type: 'text' as const, text: block.text })
      if (block.type !== 'tool-call') continue
      identifier(block.id, 'tool call id')
      if (!this.tools.some(tool => tool.name === block.name) || this.seen.has(block.id)
        || call.finish.kind !== 'tool-calls' || this.seen.size >= 24) throw failed()
      this.seen.add(block.id)
      this.pending.add(block.id)
      blocks.push({ type: 'toolCall' as const, id: block.id, name: block.name, arguments: JSON.parse(block.arguments) })
    }
    if (call.finish.kind === 'tool-calls' && !this.pending.size) throw failed()
    if (call.finish.kind === 'stop') this.answer = blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    this.messages.push(assistant)
    const usage = this.usageCalls.at(-1)!.usage
    const output = { role: 'assistant', api: 'dsh', provider, model, timestamp: started,
      content: blocks, stopReason: this.pending.size ? 'toolUse' : 'stop',
      usage: { input: usage.inputTokens, output: usage.outputTokens, cacheRead: usage.cacheReadTokens,
        cacheWrite: usage.cacheWriteTokens, totalTokens: usage.totalTokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
    stream.push({ type: 'start', partial: output })
    for (const [contentIndex, block] of blocks.entries()) {
      if (block.type === 'text') {
        stream.push({ type: 'text_start', contentIndex, partial: output })
        stream.push({ type: 'text_delta', contentIndex, delta: block.text, partial: output })
        stream.push({ type: 'text_end', contentIndex, content: block.text, partial: output })
      } else {
        stream.push({ type: 'toolcall_start', contentIndex, partial: output })
        stream.push({ type: 'toolcall_delta', contentIndex, delta: JSON.stringify(block.arguments), partial: output })
        stream.push({ type: 'toolcall_end', contentIndex, toolCall: block, partial: output })
      }
    }
    stream.push({ type: 'done', reason: output.stopReason, message: output })
  }

  private stream(sdk: PiSdk, signal?: AbortSignal) {
    const stream = sdk.createAssistantMessageEventStream()
    const active = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal
    const work = this.generate(active, stream).catch(() => {
      this.incomplete = true
      const reason = active.aborted ? 'aborted' : 'error'
      stream.push({ type: 'error', reason, error: { role: 'assistant', api: 'dsh', provider: this.scope.model.provider,
        model: this.scope.model.model, timestamp: Date.now(), content: [], stopReason: reason, errorMessage: 'The delegated model request stopped.' } })
    }).finally(() => { stream.end(); this.running.delete(work) })
    this.running.add(work)
    return stream
  }

  get usage(): SessionTokenUsage { return sessionUsage(this.calls) }
  get pendingOperation() { return this.unsettled }

  stop() {
    this.controller.abort()
    this.agent?.abort()
  }

  async run() {
    const aiPackage = '@mariozechner/pi-ai'
    const [core, ai] = await Promise.all([import(piAgentPackage), import(aiPackage)])
    const sdk: PiSdk = { Agent: core.Agent, createAssistantMessageEventStream: ai.createAssistantMessageEventStream }
    if (typeof sdk.Agent !== 'function' || typeof sdk.createAssistantMessageEventStream !== 'function') throw failed()
    await this.check()
    const { provider, model } = this.scope.model
    const tools = this.tools.map(tool => ({ ...tool, label: tool.name,
      execute: (id: string, args: Record<string, unknown>) => this.invoke(tool.name, id, args) }))
    this.agent = new sdk.Agent({ sessionId: this.record.sessionId, toolExecution: 'sequential',
      initialState: { systemPrompt: this.system, tools,
        model: { id: model, name: model, provider, api: 'dsh', input: ['text'], reasoning: false, baseUrl: '',
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, maxTokens: 4096 } },
      streamFn: (_selected: unknown, _context: unknown, options?: { signal?: AbortSignal }) => this.stream(sdk, options?.signal) })
    const unsubscribe = this.agent.subscribe(event => { if (event.type === 'agent_end') this.end = true })
    try {
      await this.agent.prompt(this.record.task)
      await this.agent.waitForIdle()
      await this.check()
      if (!this.end || this.incomplete || this.pending.size || !this.answer?.trim()) throw failed()
      return this.answer
    } finally {
      unsubscribe()
      await Promise.allSettled(this.running)
    }
  }
}
