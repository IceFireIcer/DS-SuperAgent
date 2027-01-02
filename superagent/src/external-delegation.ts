import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import type { ExtensionInstaller } from './extension-installation.js'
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

interface DelegationContract {
  apiVersion: string | null
  version: string | null
  registered: boolean
  toolScope: boolean
  pathGrant: boolean
  depthLimit: boolean
  usage: boolean
  cancellation: boolean
  resultOwner: boolean
}

interface WorkAuthority {
  authorized: boolean
  remainingDepth: number
  withinBudget: boolean
  settlement: 'complete' | 'pending' | 'unknown'
}

// The settings view checks the contract alone. Work authority belongs to a particular activation.
export function assessExternalDelegation(contract: DelegationContract, work?: WorkAuthority) {
  const blockers = []
  if (!contract.version) blockers.push({ code: 'PACKAGE_UNAVAILABLE', message: 'The public package manifest is unavailable in this Host.' })
  if (!contract.registered) blockers.push({ code: 'PROVIDER_UNAVAILABLE', message: 'The execution provider is unavailable in this Host.' })
  if (contract.apiVersion !== auditedVersion || contract.version !== auditedVersion) {
    blockers.push({ code: 'UNVERIFIED_API_VERSION', message: 'This package and API combination has no verified product admission.' })
  }
  if (!contract.toolScope) blockers.push({ code: 'TOOL_SCOPE_UNAVAILABLE', message: 'The parent cannot enforce a per-run tool allowlist.' })
  if (!contract.pathGrant) blockers.push({ code: 'PATH_SCOPE_UNAVAILABLE', message: 'A starting directory cannot enforce the path grant.' })
  if (!contract.depthLimit) blockers.push({ code: 'DEPTH_SCOPE_UNAVAILABLE', message: 'The provider cannot enforce the remaining delegation depth.' })
  if (!contract.usage) blockers.push({ code: 'USAGE_UNAVAILABLE', message: 'The public result has no verified per-run usage and budget settlement.' })
  if (!contract.cancellation) blockers.push({ code: 'CANCELLATION_UNAVAILABLE', message: 'Activation-scoped cancellation is unavailable.' })
  if (!contract.resultOwner) blockers.push({ code: 'RESULT_OWNER_UNAVAILABLE', message: 'The activation cannot identify its own result.' })
  if (work) {
    if (!work.authorized) blockers.push({ code: 'AUTHORITY_REVOKED', message: 'Work authorization is unavailable.' })
    if (!Number.isSafeInteger(work.remainingDepth) || work.remainingDepth < 1) blockers.push({ code: 'DEPTH_EXHAUSTED', message: 'No delegation depth remains.' })
    if (!work.withinBudget) blockers.push({ code: 'BUDGET_EXCEEDED', message: 'The work exceeds its budget.' })
    if (work.settlement !== 'complete') blockers.push({ code: 'SETTLEMENT_PENDING', message: 'Earlier usage still needs settlement.' })
  }
  return { status: blockers.length ? 'blocked' : 'available', blockers }
}

type Bundle = Awaited<ReturnType<ExtensionInstaller['listBundles']>>[number] & { official?: boolean; readOnlyReason?: string }

export async function inspectExecutionEngines(context: Context, pi?: PiAccess, versionOf = packageVersion) {
  const manager = context.get('pluginManager') as ExtensionInstaller | undefined
  const names = engines.filter(item => item.id === 'claude-code' || item.id === 'codex').map(item => item.package)
  let bundles: Bundle[] = []
  try {
    if (manager?.listBundles) bundles = await manager.listBundles({ names })
  } catch { /* A Host can expose provider registration independently of the profile manager. */ }
  return executionEngineStatus(context, versionOf, pi, bundles)
}

function workerContract(engine: 'claude-code' | 'codex', version: string | null, apiVersion: string | null, managed: boolean) {
  const verified = version === auditedVersion && apiVersion === auditedVersion
  return { engine, version, apiVersion, backend: verified ? 'one-shot' : 'unverified',
    activationStop: managed && verified, assignmentOwner: false, orderedInput: false, questions: false,
    reports: false, durableStop: false, resume: false, generationGuard: false }
}

const workerRequirements = [
  ['assignmentOwner', 'WORKER_OWNER_UNAVAILABLE', 'An activation cannot own a product Assignment.'],
  ['orderedInput', 'WORKER_INPUT_UNAVAILABLE', 'No ordered input or correction inbox for the same Assignment.'],
  ['questions', 'WORKER_QUESTION_UNAVAILABLE', 'No question and answer channel bound to this Worker.'],
  ['reports', 'WORKER_REPORT_UNAVAILABLE', 'A terminal answer has no Worker report or delivery identity.'],
  ['durableStop', 'WORKER_STOP_UNAVAILABLE', 'Stopping one activation does not preserve the human stop across restarts.'],
  ['resume', 'WORKER_RESUME_UNAVAILABLE', 'No Worker session recovery after interruption.'],
  ['generationGuard', 'WORKER_GENERATION_UNAVAILABLE', 'No assignment generation check for late events.'],
] as const

export function assessWorkerLifecycle(contract: Record<typeof workerRequirements[number][0], boolean>) {
  return workerRequirements.filter(([field]) => contract[field] !== true).map(([, code, message]) => ({ code, message }))
}

/** Discovery reads only public service descriptors and exported package manifests. */
export function executionEngineStatus(context: Context, versionOf = packageVersion, pi?: PiAccess, bundles: Bundle[] = []) {
  const subagents = context.get('subagents') as { startActivation?: unknown; getProvider(name: string): { continuable?: true;
    capabilities?: { depthLimit: boolean; agentOptions: boolean; agentPreset: boolean; outputSchema: boolean } } | undefined } | undefined
  const apiVersion = versionOf('@deepseek-ai/dsh-subagent') ?? null
  return { platform: process.platform, arch: process.arch, apiVersion, auditedVersion,
    assessment: { method: 'public-api-inspection', launches: 0 },
    engines: engines.map(engine => {
      const bundle = bundles.find(row => row.name === engine.package)
      const version = bundle ? bundle.availability === 'missing' ? null : bundle.version ?? null : versionOf(engine.package) ?? null
      const provider = engine.provider && subagents?.getProvider?.(engine.provider)
      const native = engine.id === 'dsh'
      const isPi = engine.id === 'pi'
      const piReady = isPi && !!context.get('llm') && piSupported(pi, versionOf)
      const registered = native ? !!context.get('agents') : isPi ? piReady : !!provider
      const managed = typeof subagents?.startActivation === 'function' && apiVersion === auditedVersion && registered
      // SubagentActivation has a child id, result and dispose(). The pinned request accepts cwd,
      // and SubagentResult has no per-activation usage. A provider cannot extend that shared contract.
      const contract = { version, apiVersion, registered, toolScope: false, pathGrant: false,
        depthLimit: provider?.capabilities?.depthLimit === true, usage: false, cancellation: managed, resultOwner: managed }
      const external = !native && !isPi
      const blockers = external ? assessExternalDelegation(contract).blockers : []
      if (!external && !version) blockers.push({ code: 'PACKAGE_UNAVAILABLE', message: 'The public package manifest is unavailable in this Host.' })
      if (!registered && native) blockers.push({ code: 'PROVIDER_UNAVAILABLE', message: 'The required execution service is unavailable in this Host.' })
      if (bundle?.error) blockers.push({ code: 'CONFIGURATION_INVALID', message: 'The Host could not apply this engine bundle.' })
      if (bundle && !bundle.enabled) blockers.push({ code: 'DELEGATION_DISABLED', message: 'The profile has this engine bundle disabled.' })
      if (isPi && !piReady) {
        if (pi !== 'read' && pi !== 'read-write') blockers.push({ code: 'DELEGATION_DISABLED', message: 'The Host has not enabled Pi file delegation.' })
        if (process.platform !== 'linux' || process.arch !== 'x64') blockers.push({ code: 'UNVERIFIED_PLATFORM',
          message: 'Pi delegation has been verified only on Linux x64.' })
        if (version !== piVersion || versionOf('@deepseek-ai/dsh-llm') !== auditedVersion) {
          blockers.push({ code: 'UNVERIFIED_API_VERSION', message: 'Pi requires the verified Agent SDK and DSH model service versions.' })
        }
        if (!context.get('llm') || !piInstalled()) blockers.push({ code: 'AGENT_RUNTIME_UNAVAILABLE',
          message: 'Pi requires the Agent and stream packages and the Worker model service.' })
      }
      const delegation = { status: blockers.length ? 'blocked' : 'available', blockers }
      const workerEvidence = engine.id === 'claude-code' || engine.id === 'codex'
        ? workerContract(engine.id, version, apiVersion, managed) : undefined
      const workerBlockers = [...blockers]
      if (workerEvidence) workerBlockers.push(...assessWorkerLifecycle(workerEvidence))
      else if (!native) workerBlockers.push({ code: 'WORKER_LIFECYCLE_UNAVAILABLE',
        message: 'A one-shot child cannot receive ordered Worker inputs, own questions and reports, or resume the same Assignment after interruption.' })
      return { engine: engine.id, package: engine.package, version, registered,
        ...(piReady ? { continuable: false, tools: pi === 'read' ? ['read_file'] : ['read_file', 'write_file'],
          scope: 'worker-leaf', modelSource: 'parent-worker' } : {}),
        ...(external ? { contract, installation: bundle?.availability ?? (version ? 'manifest' : 'unknown'),
          ...(workerEvidence ? { workerEvidence } : {}),
          configuration: { enabled: bundle?.enabled ?? null, invalid: bundle ? Boolean(bundle.error) : null,
            editable: bundle?.official === true && bundle.availability !== 'missing' && !bundle.readOnlyReason && !!version,
            account: 'unknown', model: 'unknown', permissionMode: 'unknown' } } : {}),
        ...(provider ? { capabilities: { depthLimit: contract.depthLimit, agentOptions: provider.capabilities?.agentOptions === true,
          agentPreset: provider.capabilities?.agentPreset === true, outputSchema: provider.capabilities?.outputSchema === true },
          continuable: provider.continuable === true } : {}),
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
  if (engine === 'codex' || engine === 'claude-code') {
    throw new CoreError('UNAVAILABLE', engine + ' lacks verified per-run tool and path limits and usage settlement. Inspect worker-engine-status.')
  }
  throw new CoreError('UNAVAILABLE', 'This engine has no verified limited-delegation admission. Inspect worker-engine-status for its public API blockers.')
}
