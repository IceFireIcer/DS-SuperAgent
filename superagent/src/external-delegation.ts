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
  { id: 'pi', package: piAgentPackage, provider: undefined },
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
  return { platform: process.platform, arch: process.arch, apiVersion, auditedVersion,
    assessment: { method: 'public-api-inspection', launches: 0 },
    engines: engines.map(engine => {
      const version = versionOf(engine.package) ?? null
      const provider = engine.provider && subagents?.getProvider(engine.provider)
      const native = engine.id === 'dsh'
      const isPi = engine.id === 'pi'
      const piReady = isPi && !!context.get('llm') && piSupported(pi, versionOf)
      const registered = native ? !!context.get('agents') : isPi ? piReady : !!provider
      const blockers = []
      if (!version) blockers.push({ code: 'PACKAGE_UNAVAILABLE', message: 'The public package manifest is unavailable in this Host.' })
      if (!registered && !isPi) blockers.push({ code: 'PROVIDER_UNAVAILABLE', message: 'The required execution service is unavailable in this Host.' })
      if (isPi && !piReady) {
        if (pi !== 'read' && pi !== 'read-write') blockers.push({ code: 'DELEGATION_DISABLED', message: 'The Host has not enabled Pi file delegation.' })
        if (process.platform !== 'linux' || process.arch !== 'x64') blockers.push({ code: 'UNVERIFIED_PLATFORM',
          message: 'Pi delegation has been verified only on Linux x64.' })
        if (version !== piVersion || versionOf('@deepseek-ai/dsh-llm') !== auditedVersion) {
          blockers.push({ code: 'UNVERIFIED_API_VERSION', message: 'Pi requires the verified Agent SDK and DSH model service versions.' })
        }
        if (!context.get('llm') || !piInstalled()) blockers.push({ code: 'AGENT_RUNTIME_UNAVAILABLE',
          message: 'Pi requires the Agent and stream packages and the Worker model service.' })
      } else if (!native && !isPi) {
        if (apiVersion !== auditedVersion || version !== auditedVersion) {
          blockers.push({ code: 'UNVERIFIED_API_VERSION', message: 'This package and API combination has no verified product admission.' })
        }
        blockers.push({ code: 'TOOL_SCOPE_UNAVAILABLE', message: 'The public external activation request has no parent-enforced per-run tool allowlist or path grant.' },
          { code: 'USAGE_UNAVAILABLE', message: 'The public external result has no verified per-run usage and budget settlement record.' })
        if (!provider || !provider.capabilities.depthLimit) blockers.push({ code: 'DEPTH_SCOPE_UNAVAILABLE',
          message: 'The provider cannot enforce the remaining delegation depth of this Assignment.' })
      }
      const delegation = { status: blockers.length ? 'blocked' : 'available', blockers }
      const workerBlockers = [...blockers]
      if (!native) workerBlockers.push({ code: 'WORKER_LIFECYCLE_UNAVAILABLE',
        message: 'A one-shot child cannot receive ordered Worker inputs, own questions and reports, or resume the same Assignment after interruption.' })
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
  return piInstalled()
}

function piInstalled() {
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
