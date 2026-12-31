import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import { CoreError } from './model.js'
import { piAgentPackage, piVersion, type PiAccess } from './pi-delegation.js'

const auditedVersion = '0.3.0-rc.1'
const require = createRequire(import.meta.url)
const engines = [
  { id: 'dsh', package: '@deepseek-ai/dsh-agent', provider: undefined },
  { id: 'dsh-sdk', package: '@deepseek-ai/dsh-subagent-dsh-sdk', provider: 'dsh-sdk' },
  { id: 'claude-code', package: '@deepseek-ai/dsh-subagent-claude-code', provider: 'claude-code' },
  { id: 'codex', package: '@deepseek-ai/dsh-subagent-codex', provider: 'codex' },
  { id: 'pi', package: piAgentPackage, provider: 'pi' },
] as const

function packageVersion(name: string): string | undefined {
  try {
    const manifest = require(name + '/package.json') as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch { return undefined }
}

/** Discovery reads only public service descriptors and exported package manifests. */
export function executionEngineStatus(context: Context, versionOf = packageVersion, pi?: PiAccess) {
  const subagents = context.get('subagents') as { getProvider(name: string): { continuable?: true;
    capabilities: { depthLimit: boolean; agentOptions: boolean; agentPreset: boolean; outputSchema: boolean } } | undefined } | undefined
  const apiVersion = versionOf('@deepseek-ai/dsh-subagent') ?? null
  return { platform: process.platform, apiVersion, auditedVersion,
    assessment: { method: 'public-api-inspection', launches: 0 },
    engines: engines.map(engine => {
      const version = versionOf(engine.package) ?? null
      const provider = engine.provider && subagents?.getProvider(engine.provider)
      const native = engine.id === 'dsh'
      const piReady = engine.id === 'pi' && !!pi && !!context.get('llm') && piSupported(pi, versionOf)
      const registered = native ? !!context.get('agents') : !!provider || piReady
      const blockers = []
      if (!version) blockers.push({ code: 'PACKAGE_UNAVAILABLE', message: 'The public package manifest is unavailable in this Host.' })
      if (!registered) blockers.push({ code: 'PROVIDER_UNAVAILABLE', message: 'The required execution service is unavailable in this Host.' })
      if (!native && !piReady) {
        if (apiVersion !== auditedVersion || version !== (engine.id === 'pi' ? piVersion : auditedVersion)) {
          blockers.push({ code: 'UNVERIFIED_API_VERSION', message: 'This package and API combination has no verified product admission.' })
        }
        blockers.push({ code: 'TOOL_SCOPE_UNAVAILABLE', message: 'The public external activation request has no parent-enforced per-run tool allowlist or path grant.' },
          { code: 'USAGE_UNAVAILABLE', message: 'The public external result has no verified per-run usage and budget settlement record.' })
        if (!provider || !provider.capabilities.depthLimit) blockers.push({ code: 'DEPTH_SCOPE_UNAVAILABLE',
          message: 'The provider cannot enforce the remaining delegation depth of this Assignment.' })
        if (engine.id === 'pi') blockers.push({ code: 'AGENT_RUNTIME_UNAVAILABLE',
          message: 'Selecting an llm-pi-ai model does not register a Pi Agent loop, its permissions or recovery.' })
      }
      const delegation = { status: blockers.length ? 'blocked' : 'available', blockers }
      const workerBlockers = [...blockers]
      if (!native) workerBlockers.push({ code: 'WORKER_LIFECYCLE_UNAVAILABLE',
        message: 'Persistent ordered input, questions, reports, cancellation, recovery and external-operation verification have no verified Worker binding.' })
      return { engine: engine.id, package: engine.package, version, registered,
        ...(piReady ? { continuable: false, tools: pi === 'read' ? ['read_file'] : ['read_file', 'write_file'],
          scope: 'worker-leaf', modelSource: 'parent-worker' } : {}),
        ...(provider ? { capabilities: { ...provider.capabilities }, continuable: provider.continuable === true } : {}),
        delegation, worker: { status: workerBlockers.length ? 'blocked' : 'available', blockers: workerBlockers } }
    }) }
}

export function piSupported(access?: PiAccess, versionOf = packageVersion) {
  if (process.platform !== 'linux' || process.arch !== 'x64' || !['read', 'read-write'].includes(access ?? '')) return false
  if (versionOf(piAgentPackage) !== piVersion || versionOf('@deepseek-ai/dsh-llm') !== auditedVersion) return false
  try {
    import.meta.resolve(piAgentPackage)
    import.meta.resolve('@mariozechner/pi-ai')
    return true
  } catch { return false }
}

export function requireNativeDelegation(engine: unknown) {
  if (engine === undefined || engine === 'dsh') return
  if (typeof engine !== 'string' || !engines.some(item => item.id === engine)) {
    throw new CoreError('INVALID_INPUT', 'Choose a documented execution engine.')
  }
  throw new CoreError('UNAVAILABLE', 'This engine has no verified limited-delegation admission. Inspect worker-engine-status for its public API blockers.')
}
