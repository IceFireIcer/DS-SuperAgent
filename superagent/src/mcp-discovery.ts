import { randomUUID } from 'node:crypto'
import type { BrowserWork } from './browser-resources.js'
import type { CapabilityLifecycle } from './capability-lifecycle.js'
import { canonicalJson } from './commands.js'
import { estimateContextTokens } from './context-window.js'
import { CoreError } from './model.js'
import type { NativeTool } from './native-sessions.js'
import type { CredentialUse } from './resource-credentials.js'
import type { McpActivity, McpOrigin, WorkerMcpCalls } from './worker-mcp-calls.js'
import { executeWorkerMcp, readWorkerMcpCatalog, validateMcpCapability,
  type McpCatalogEntry, type WorkerMcpBinding } from './worker-mcp-tool.js'

interface DiscoveryHooks {
  role?: 'worker' | 'subagent'
  lifecycle?: CapabilityLifecycle | undefined
  beforeStep?(): void
  selected?(binding: WorkerMcpBinding, toolName: string): Promise<void>
  record?(tool: string, outcome: 'success' | 'failed', output: Record<string, unknown>): void
}

interface Service extends WorkerMcpBinding {
  id?: string
  original: WorkerMcpBinding
}

interface Choice {
  handle: string
  binding: Service
  toolName: string
  version: string
  active: boolean
}

function summary({ handle, binding, toolName }: Choice) {
  return { handle, serverName: binding.config.serverName, toolName }
}

/** The handles belong to one Worker turn or one child. Only a description activates a tool. */
export function workerMcpDiscoveryTools(bindings: readonly (WorkerMcpBinding & { id?: string })[], workScope: () => Promise<BrowserWork>,
  calls: WorkerMcpCalls, hooks: DiscoveryHooks = {}): NativeTool[] {
  if (!bindings.length) return []
  const services = bindings.map(binding => {
    validateMcpCapability(binding.config)
    // Keep the library's binding identity for selection records and pin the endpoint for this turn.
    return { ...binding, original: binding, config: Object.freeze({ ...binding.config }) }
  })
  const choices = new Map<string, Choice>()
  const { lifecycle } = hooks
  const origin = (binding?: Service): McpOrigin => ({ mode: 'discovery', role: hooks.role ?? 'worker',
    ...(binding?.id ? { capabilityId: binding.id } : {}) })
  const fact = (choice: Choice) => ({ ...origin(choice.binding), serverName: choice.binding.config.serverName,
    toolName: choice.toolName, toolVersion: choice.version })
  function remove(handle: string) {
    lifecycle?.release(handle)
    choices.delete(handle)
  }
  lifecycle?.onBoundary(() => {
    for (const [handle, choice] of choices) if (!choice.active) choices.delete(handle)
  })
  let owner: BrowserWork | undefined

  async function work() {
    lifecycle?.assertCurrent()
    const current = await workScope()
    owner ??= { ...current }
    if (canonicalJson(current) !== canonicalJson(owner)) {
      for (const handle of choices.keys()) remove(handle)
      throw new CoreError('STALE_ASSIGNMENT', 'The MCP selection belongs to an earlier Worker assignment.')
    }
    return owner
  }

  const scope = (binding: WorkerMcpBinding) => async (): Promise<CredentialUse> => {
    const { instanceId, workItemId, environmentId } = await work()
    return { instanceId, workItemId, environmentId, resourceId: binding.config.resourceId, role: 'worker', purpose: 'tool' }
  }

  async function refresh(binding: WorkerMcpBinding, signal: AbortSignal) {
    let entries: McpCatalogEntry[] = []
    try {
      entries = await readWorkerMcpCatalog(binding, scope(binding), signal)
      return entries
    } finally {
      const versions = new Map(entries.map(entry => [entry.tool.name, entry.version]))
      for (const [handle, choice] of choices) {
        if (choice.binding === binding && versions.get(choice.toolName) !== choice.version) remove(handle)
      }
    }
  }

  async function list(query: unknown, activeOnly: boolean, signal: AbortSignal) {
    const epoch = lifecycle?.epoch
    if (typeof query !== 'string' || Buffer.byteLength(query) > 512) throw new CoreError('INVALID_INPUT', 'Enter a short MCP search query.')
    const phrase = query.toLowerCase().trim()
    const terms = phrase.split(/\s+/u)
    const active = [...choices.values()].filter(choice => choice.active)
    const targets = activeOnly ? [...new Set(active.map(choice => choice.binding))] : services
    const results = await Promise.allSettled(targets.map(binding => refresh(binding, signal)))
    signal.throwIfAborted()
    await work()
    lifecycle?.assertCurrent(epoch)
    const unavailable = results.filter(result => result.status === 'rejected').length
    if (activeOnly) return { tools: active.filter(choice => choices.has(choice.handle)).map(summary), unavailable }
    if (unavailable === targets.length && results[0]?.status === 'rejected') throw results[0].reason
    const matches: Array<{ binding: Service; entry: McpCatalogEntry }> = []
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') continue
      const binding = targets[index]!
      if (binding.id && lifecycle && !lifecycle.allowed(binding.id)) continue
      for (const entry of result.value) {
        const text = `${binding.config.serverName} ${entry.tool.name} ${entry.tool.description ?? ''}`.toLowerCase()
        if (entry.tool.name.toLowerCase() === phrase) matches.unshift({ binding, entry })
        else if (terms.every(term => text.includes(term))) matches.push({ binding, entry })
      }
    }
    const tools: (ReturnType<typeof summary> & { description: string })[] = []
    for (const { binding, entry } of matches) {
      const previous = [...choices.values()].find(choice => choice.binding === binding && choice.toolName === entry.tool.name
        && choice.version === entry.version)
      const choice = previous ?? { binding, handle: randomUUID(), toolName: entry.tool.name, version: entry.version, active: false }
      const match = { ...summary(choice), description: entry.tool.description?.slice(0, 240) ?? '' }
      if (lifecycle && estimateContextTokens(JSON.stringify({ tools: [...tools, match], unavailable, truncated: false })) > lifecycle.availableTokens) continue
      choices.set(choice.handle, choice)
      tools.push(match)
      if (tools.length === 12) break
    }
    if (matches.length && !tools.length) throw new CoreError('CAPABILITY_BUDGET', 'The MCP search results exceed the current window.')
    const facts: McpActivity[] = tools.map(tool => ({ ...fact(choices.get(tool.handle)!), event: 'searched' }))
    if (owner) await calls.activity(owner, facts)
    return { tools, unavailable, truncated: matches.length > tools.length }
  }

  function lookup(handle: unknown) {
    const choice = typeof handle === 'string' && choices.get(handle)
    if (!choice) throw new CoreError('MCP_TOOL_STALE', 'Search this turn for a current MCP tool handle.')
    return choice
  }

  async function describe(handle: unknown, signal: AbortSignal) {
    const epoch = lifecycle?.epoch
    const choice = lookup(handle)
    const entries = await refresh(choice.binding, signal)
    const entry = entries.find(item => item.tool.name === choice.toolName && item.version === choice.version)
    if (!entry || !choices.has(choice.handle)) throw new CoreError('MCP_TOOL_STALE', 'The MCP tool changed. Search again.')
    const description = { ...summary(choice), inputSchema: entry.tool.inputSchema }
    const text = JSON.stringify(description)
    if (Buffer.byteLength(text) > 32768) {
      throw new CoreError('MCP_SCHEMA_UNSUPPORTED', 'The selected tool definition exceeds the MCP description budget.')
    }
    const tokens = estimateContextTokens(text)
    if (lifecycle && tokens > lifecycle.availableTokens) throw new CoreError('CAPABILITY_BUDGET', 'The MCP schema exceeds the current window.')
    signal.throwIfAborted()
    lifecycle?.assertCurrent(epoch)
    await hooks.selected?.(choice.binding.original, choice.toolName)
    signal.throwIfAborted()
    lifecycle?.assertCurrent(epoch)
    if (!choices.has(choice.handle)) throw new CoreError('MCP_TOOL_STALE', 'The MCP selection expired.')
    lifecycle?.activate(choice.handle, { kind: 'mcp', name: `${choice.binding.config.serverName}/${choice.toolName}`, tokens,
      ...(choice.binding.id ? { capabilityId: choice.binding.id } : {}), release: () => choices.delete(choice.handle) })
    choice.active = true
    if (owner) await calls.activity(owner, [{ ...fact(choice), event: 'activated', bytes: Buffer.byteLength(text), tokens }])
    return description
  }

  async function invoke(choice: Choice, input: unknown, signal: AbortSignal,
    record: (outcome: 'success' | 'failed', output: Record<string, unknown>) => void) {
    if (!choice.active) throw new CoreError('MCP_TOOL_NOT_SELECTED', 'Use mcp_describe before calling this tool.')
    const epoch = lifecycle?.epoch
    const { ticketId, assignmentId, generation } = await work()
    const assignment = { id: assignmentId, generation }
    const { binding, version, toolName } = choice
    const config = { ...binding.config, toolName }
    return executeWorkerMcp({ ...binding, config }, scope(binding), (outcome, output) => {
      if (outcome === 'success') lifecycle?.touch(choice.handle)
      if (outcome === 'failed' && output.state !== 'confirmed' && output.code !== 'INVALID_INPUT') remove(choice.handle)
      record(outcome, { serverName: config.serverName, toolName, toolVersion: version, ...output })
    }, {
      begin: (use, args) => calls.begin(ticketId, assignment, use, config, args, {
        toolVersion: version, origin: origin(binding),
        revalidate: async tx => {
          await binding.revalidate?.(tx)
          signal.throwIfAborted()
          lifecycle?.assertCurrent(epoch)
          if (!choices.has(choice.handle)) throw new CoreError('MCP_TOOL_STALE', 'The MCP selection expired.')
        },
      }),
      confirm: (call, outcome, code, resultBytes) => calls.confirm(call, outcome, code, resultBytes),
      recordNotDispatched: code => calls.recordNotDispatched(ticketId, assignment, config, code, { ...origin(binding), toolVersion: version }),
    }, input, signal, version)
  }

  function tool(name: string, description: string, parameters: NativeTool['parameters']): NativeTool {
    return { name, description, parameters, execute: async (args, signal) => {
      const selectedChoice = typeof args.handle === 'string' ? choices.get(args.handle) : undefined
      let recorded = false
      const record = (outcome: 'success' | 'failed', output: Record<string, unknown>) => {
        recorded = true
        hooks.record?.(name, outcome, output)
      }
      try {
        signal.throwIfAborted()
        await work()
        hooks.beforeStep?.()
        if (name === 'mcp_call') return await invoke(lookup(args.handle), args.input, signal, record)
        if (name === 'mcp_describe') {
          const selected = await describe(args.handle, signal)
          record('success', { serverName: selected.serverName, toolName: selected.toolName })
          return JSON.stringify(selected)
        }
        const result = await list(args.query ?? '', name === 'mcp_list_active', signal)
        record('success', { count: result.tools.length, unavailable: result.unavailable })
        return JSON.stringify(result)
      } catch (error) {
        const code = error instanceof CoreError ? error.code : signal.aborted ? 'TICKET_BLOCKED' : 'MCP_TOOL_UNAVAILABLE'
        if (!recorded) {
          record('failed', { code })
          const service = name === 'mcp_search' && services.length === 1 ? services[0] : undefined
          const target = selectedChoice ? fact(selectedChoice) : origin(service)
          if (owner) await calls.activity(owner, [{ ...target, event: 'failed', code }]).catch(() => {})
        }
        if (error instanceof CoreError) throw error
        throw new CoreError(code, 'The MCP service is unavailable for this work.')
      }
    } }
  }

  const handle = { type: 'string', required: true } as const
  return [
    tool('mcp_search', 'Search authorized MCP tools by name or description. Narrow the query if results are truncated.',
      { query: { type: 'string' } }),
    tool('mcp_describe', 'Select one mcp_search handle and read its input schema for this turn.', { handle }),
    tool('mcp_call', 'Call a selected mcp_describe handle with a JSON object encoded as the input string.', { handle, input: { type: 'string', required: true } }),
    tool('mcp_list_active', 'List selected MCP tools still available to this Worker in this turn.', {}),
  ]
}
