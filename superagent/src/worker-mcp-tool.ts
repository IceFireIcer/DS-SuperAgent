import { createHash } from 'node:crypto'
import { Client, StreamableHTTPClientTransport, type JsonSchemaType, type Tool, type Transport } from '@modelcontextprotocol/client'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv'
import { canonicalJson } from './commands.js'
import { CoreError, identifier } from './model.js'
import type { CredentialUse } from './resource-credentials.js'
import type { NativeTool } from './native-sessions.js'
import type { AsyncTx } from './storage.js'
import type { WorkerMcpCall } from './worker-mcp-calls.js'

/** Only an approved library service may use '*'. The explicit Host binding always names one tool. */
export interface WorkerMcpConfig {
  serverName: string
  toolName: string
  url: string
  resourceId: string
}

export interface WorkerMcpBinding {
  config: WorkerMcpConfig
  credentials: { use<T>(request: CredentialUse, consume: (secret: string) => Promise<T>): Promise<T> }
  revalidate?: (tx: AsyncTx) => Promise<void>
  transport?: (secret: string, signal: AbortSignal) => { transport: Transport; sensitive: string[] }
  readOnly?: boolean
}

export interface WorkerMcpDispatch {
  begin(use: CredentialUse, input: Record<string, unknown>, version: string): Promise<WorkerMcpCall>
  confirm(call: WorkerMcpCall, outcome: 'success' | 'failed', code?: string, resultBytes?: number): Promise<void>
  recordNotDispatched(code: string): Promise<void>
}

const toolNamePattern = /^[A-Za-z0-9_.-]{1,128}$/u

function validateEndpoint(config: WorkerMcpConfig) {
  identifier(config.resourceId, 'resourceId')
  if (typeof config.serverName !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/u.test(config.serverName)) {
    throw new CoreError('INVALID_CONFIG', 'Enter a valid MCP server name.')
  }
  let url: URL
  try { url = new URL(config.url) }
  catch { throw new CoreError('INVALID_CONFIG', 'The approved MCP endpoint is invalid.') }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    || url.username || url.password || url.hash || Buffer.byteLength(config.url) > 2048) {
    throw new CoreError('INVALID_CONFIG', 'The approved MCP endpoint must use HTTPS or local loopback HTTP.')
  }
  return url
}

export function validateMcpCapability(config: WorkerMcpConfig) {
  if (validateEndpoint(config).search) throw new CoreError('INVALID_INPUT', 'Use the credential resource for MCP authentication.')
  if (typeof config.toolName !== 'string' || (config.toolName !== '*' && !toolNamePattern.test(config.toolName))) {
    throw new CoreError('INVALID_CONFIG', 'Enter one MCP tool name or * for the entire service.')
  }
}

export function workerMcpName(config: WorkerMcpConfig) {
  validateEndpoint(config)
  if (typeof config.toolName !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/u.test(config.toolName)) {
    throw new CoreError('INVALID_CONFIG', 'The approved MCP tool needs a bounded server and tool name.')
  }
  return `mcp__${config.serverName}__${config.toolName}`
}

type Scope = () => Promise<CredentialUse>
type RecordResult = (outcome: 'success' | 'failed', output: Record<string, unknown>) => void
export interface McpCatalogEntry { tool: Tool; version: string }

function containsCredential(text: string, sensitive: string[]) {
  return sensitive.some(secret => secret && (text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1))
    || text.includes(encodeURIComponent(secret))))
}

function catalogEntries(tools: Tool[], binding: WorkerMcpBinding, client: Client, sensitive: string[]) {
  const { config } = binding
  const server = client.getServerVersion()
  const seen = new Set<string>()
  const entries: McpCatalogEntry[] = []
  for (const tool of tools) {
    if (binding.readOnly && tool.annotations?.readOnlyHint !== true) continue
    if (config.toolName !== '*' && tool.name !== config.toolName) continue
    if (!toolNamePattern.test(tool.name)) continue
    if (seen.has(tool.name)) throw new CoreError('MCP_TOOL_CONFLICT', 'The MCP server returned a duplicate tool name.')
    seen.add(tool.name)
    const definition = canonicalJson(tool)
    if (containsCredential(definition, sensitive)) continue
    const version = createHash('sha256').update(canonicalJson([server?.name ?? null, server?.version ?? null, definition])).digest('hex')
    entries.push({ tool, version })
  }
  return entries
}

/** A fresh connection pins the selection to this server's current definition and credential. */
async function withCatalog<Result>(binding: WorkerMcpBinding, scope: Scope, signal: AbortSignal,
  consume: (entries: McpCatalogEntry[], client: Client, current: CredentialUse, sensitive: string[]) => Promise<Result>) {
  signal.throwIfAborted()
  const use = await scope()
  let failureCode: string | undefined
  try {
    return await binding.credentials.use(use, async secret => {
      const client = new Client({ name: 'ds-superagent-worker', version: '0.0.0' },
        { versionNegotiation: { mode: 'auto' }, inputRequired: { autoFulfill: false } })
      try {
        signal.throwIfAborted()
        const custom = binding.transport?.(secret, signal)
        const sensitive = custom?.sensitive ?? [secret]
        const transport = custom?.transport ?? new StreamableHTTPClientTransport(new URL(binding.config.url), {
          requestInit: { headers: { Authorization: `Bearer ${secret}` } },
          fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
        })
        await client.connect(transport, { signal, timeout: 10000 })
        const listing = await client.listTools(undefined, { signal, timeout: 10000 })
        const entries = catalogEntries(listing.tools, binding, client, sensitive)
        const current = await scope()
        if (canonicalJson(current) !== canonicalJson(use)) throw new CoreError('STALE_ASSIGNMENT', 'The MCP work scope changed.')
        return await binding.credentials.use(current, async currentSecret => {
          if (currentSecret !== secret) {
            failureCode = 'RESOURCE_STALE'
            throw new CoreError(failureCode, 'The MCP credential changed during discovery.')
          }
          signal.throwIfAborted()
          try { return await consume(entries, client, current, sensitive) }
          catch (error) {
            // The credential adapter scrubs consumer errors. Keep only our own typed failures.
            if (error instanceof CoreError) failureCode = error.code
            throw error
          }
        })
      } catch (error) {
        if (error instanceof CoreError) failureCode ??= error.code
        throw error
      } finally { await client.close().catch(() => {}) }
    })
  } catch (error) {
    if (signal.aborted) throw new CoreError('TICKET_BLOCKED', 'The Worker turn was stopped.')
    const code = failureCode ?? (error instanceof CoreError ? error.code : 'MCP_TOOL_UNAVAILABLE')
    throw new CoreError(code, 'The approved MCP service could not complete this request.')
  }
}

export function readWorkerMcpCatalog(binding: WorkerMcpBinding, scope: Scope, signal: AbortSignal) {
  validateMcpCapability(binding.config)
  return withCatalog(binding, scope, signal, async entries => entries)
}

function parseInput(value: unknown) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 8192) {
    throw new CoreError('INVALID_INPUT', 'MCP input must be a bounded JSON object.')
  }
  let input: unknown
  try { input = JSON.parse(value) }
  catch { throw new CoreError('INVALID_INPUT', 'MCP input must be a JSON object.') }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CoreError('INVALID_INPUT', 'MCP input must be a JSON object.')
  return input as Record<string, unknown>
}

function validateInput(entry: McpCatalogEntry, version: string, input: Record<string, unknown>) {
  if (entry.version !== version) throw new CoreError('MCP_TOOL_STALE', 'The MCP tool definition changed. Search again.')
  let valid: boolean
  try {
    const validate = new AjvJsonSchemaValidator().getValidator(entry.tool.inputSchema as JsonSchemaType)
    valid = validate(input).valid
  } catch { throw new CoreError('MCP_SCHEMA_UNSUPPORTED', 'The selected MCP input schema cannot be validated.') }
  if (!valid) throw new CoreError('INVALID_INPUT', 'The arguments do not match the selected MCP input schema.')
}

export async function executeWorkerMcp(binding: WorkerMcpBinding, scope: Scope, record: RecordResult,
  dispatch: WorkerMcpDispatch, rawInput: unknown, signal: AbortSignal, version?: string) {
  let confirmedOutcome: 'success' | 'failed' | undefined
  let call: WorkerMcpCall | undefined
  try {
    signal.throwIfAborted()
    const input = parseInput(rawInput)
    const output = await withCatalog(binding, scope, signal, async (entries, client, current, sensitive) => {
      const approved = entries.find(entry => entry.tool.name === binding.config.toolName)
      if (!approved) throw new CoreError('MCP_TOOL_UNAVAILABLE', 'The approved MCP tool is unavailable.')
      if (version !== undefined) validateInput(approved, version, input)
      call = await dispatch.begin(current, input, approved.version)
      const result = await client.callTool({ name: approved.tool.name, arguments: input,
        _meta: { 'com.ds-superagent/requestId': call.requestId } }, { signal, timeout: 15000, toolDefinition: approved.tool })
      const text = Array.isArray(result.content) && result.content.every(block => block.type === 'text' && typeof block.text === 'string')
        ? result.content.map(block => block.type === 'text' ? block.text : '').join('\n') : undefined
      const code = result.isError ? 'MCP_TOOL_FAILED'
        : text === undefined || Buffer.byteLength(text) > 8192 || containsCredential(text, sensitive) ? 'MCP_RESULT_UNSUPPORTED' : undefined
      if (code) {
        await dispatch.confirm(call, 'failed', code)
        confirmedOutcome = 'failed'
        throw new CoreError(code, 'The approved MCP tool failed or returned unsupported content.')
      }
      await dispatch.confirm(call, 'success', undefined, Buffer.byteLength(text!))
      confirmedOutcome = 'success'
      signal.throwIfAborted()
      return text!
    })
    record('success', { text: output, requestId: call!.requestId, state: 'confirmed', outcome: 'success' })
    return output
  } catch (error) {
    const reason = error instanceof CoreError ? error.code : signal.aborted ? 'TICKET_BLOCKED' : 'MCP_TOOL_FAILED'
    const unknown = !confirmedOutcome && (call !== undefined || reason === 'COMMIT_UNKNOWN' || reason === 'MCP_OUTCOME_UNKNOWN')
    const code = unknown ? 'MCP_OUTCOME_UNKNOWN' : reason
    const state = confirmedOutcome ? 'confirmed' : unknown ? 'unknown' : 'not-dispatched'
    let evidenceRecorded = true
    if (state === 'not-dispatched') {
      try { await dispatch.recordNotDispatched(code) }
      catch { evidenceRecorded = false }
    }
    record('failed', { code, state, outcome: confirmedOutcome ?? (unknown ? 'unknown' : 'failed'),
      ...(evidenceRecorded ? {} : { evidence: 'not-recorded' }), ...(call ? { requestId: call.requestId } : {}) })
    throw new CoreError(code, confirmedOutcome
      ? 'The approved MCP request was confirmed; review its outcome before continuing.'
      : evidenceRecorded
        ? 'The approved MCP tool was not confirmed; check its tool fact before retrying.'
        : 'The approved MCP tool was not dispatched, but its denial fact could not be recorded; inspect Host storage before retrying.')
  }
}

export function workerMcpTool(binding: WorkerMcpBinding, scope: Scope, record: RecordResult, dispatch: WorkerMcpDispatch): NativeTool {
  return {
    name: workerMcpName(binding.config),
    description: `Call the approved ${binding.config.serverName} MCP tool ${binding.config.toolName} for this work. Supply a JSON object as input.`,
    parameters: { input: { type: 'string', required: true } },
    execute: (args, signal) => executeWorkerMcp(binding, scope, record, dispatch, args.input, signal),
  }
}
