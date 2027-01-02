import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import type { RoleConfig } from './config.js'
import type { UsageBudgets } from './usage-budgets.js'

const auditedVersion = '0.3.0-rc.1'
const require = createRequire(import.meta.url)
const roles = ['ordinary', 'main', 'router', 'worker', 'classic', 'external'] as const
type Role = typeof roles[number]
interface Route { provider: string; model: string }
interface Runtime {
  language?: string
  isolation?: string
  sandboxMode?: string
  timeout?: { defaultMs: number; maxMs: number }
  resolve?: unknown
  run?: unknown
}
interface InspectableContext { get(name: string): unknown }
interface Agent { ctx?: InspectableContext; model?: { current(): Route | undefined } }
interface Use { role: string; sessionId: string }
interface Budget { level: string; targetId?: string; remaining: Partial<Record<string, number>> }
interface HostEvidence {
  runner?: string | undefined
  enforcement?: string | undefined
  preference?: false | undefined
  budgets?: Budget[] | undefined
}

function packageVersion(name: string) {
  try {
    const { version } = require(name + '/package.json') as { version?: unknown }
    return typeof version === 'string' ? version : undefined
  } catch { return undefined }
}

function inspectRuntime(context: InspectableContext, versionOf: typeof packageVersion, agent?: Agent) {
  const runtime = context.get('ptcRuntime') as Runtime | undefined
  const tools = context.get('tools') as { get(name: string, scope?: Agent): { name: string } | undefined } | undefined
  let entryAvailable = false
  try { entryAvailable = tools?.get('run_code', agent)?.name === 'run_code' }
  catch { /* An unloaded selected root fails discovery until its original provider returns. */ }
  const version = versionOf('@deepseek-ai/dsh-ptc-runtime') ?? null
  const execution = typeof runtime?.resolve === 'function' && typeof runtime?.run === 'function'
  const mode = runtime?.sandboxMode
  return { available: Boolean(runtime), hostVersion: versionOf('@deepseek-ai/dsh') ?? null, version,
    registryVersion: versionOf('@deepseek-ai/dsh-tool-registry-ptc') ?? null, entryAvailable, execution,
    cancellation: execution && version === auditedVersion,
    language: runtime?.language === 'typescript' ? runtime.language : null,
    isolation: typeof runtime?.isolation === 'string' && /^[a-z-]{1,32}$/u.test(runtime.isolation) ? runtime.isolation : null,
    sandboxMode: mode === 'read-only' || mode === 'workspace-write' || mode === 'danger-full-access' ? mode : null,
    bounded: Number.isFinite(runtime?.timeout?.maxMs) && Number(runtime?.timeout?.maxMs) > 0 }
}

type CodeModeContract = ReturnType<typeof inspectRuntime> & Pick<HostEvidence, 'preference' | 'enforcement'> & {
  live: boolean; roleVerified: boolean; modelVerified: boolean; taskIsolation: boolean; productAuthority: boolean
  withinBudget: boolean | undefined
}

export function assessCodeMode(input: CodeModeContract) {
  const blockers = []
  if (input.preference === false) blockers.push({ code: 'CODE_MODE_DISABLED' })
  if (input.hostVersion !== auditedVersion || input.version !== auditedVersion || input.registryVersion !== auditedVersion) {
    blockers.push({ code: 'UNVERIFIED_API_VERSION' })
  }
  if (!input.available || !input.execution || input.language !== 'typescript') blockers.push({ code: 'CODE_MODE_RUNTIME_UNAVAILABLE' })
  if (!input.entryAvailable) blockers.push({ code: 'CODE_MODE_ENTRY_UNAVAILABLE' })
  if (!input.cancellation) blockers.push({ code: 'CANCELLATION_UNAVAILABLE' })
  if (!input.bounded) blockers.push({ code: 'CODE_MODE_LIMIT_UNAVAILABLE' })
  if (input.enforcement !== 'full' || !input.sandboxMode || input.sandboxMode === 'danger-full-access') {
    blockers.push({ code: 'CODE_MODE_ISOLATION_UNVERIFIED' })
  }
  if (!input.taskIsolation) blockers.push({ code: 'CODE_MODE_TASK_ISOLATION_UNAVAILABLE' })
  if (!input.live) blockers.push({ code: 'CODE_MODE_SESSION_UNVERIFIED' })
  if (!input.modelVerified) blockers.push({ code: 'CODE_MODE_MODEL_UNVERIFIED' })
  if (!input.roleVerified) blockers.push({ code: 'ROLE_CODE_MODE_UNVERIFIED' })
  if (!input.productAuthority) blockers.push({ code: 'PRODUCT_CODE_MODE_UNVERIFIED' })
  if (input.withinBudget === false) blockers.push({ code: 'CODE_MODE_BUDGET_EXCEEDED' })
  if (input.withinBudget === undefined) blockers.push({ code: 'CODE_MODE_BUDGET_UNVERIFIED' })
  return { status: blockers.length ? 'blocked' : 'available', blockers }
}

function budgetAvailable(role: Role, budgets?: Budget[]) {
  if (!budgets) return undefined
  const purpose = role === 'worker' ? 'execution' : role === 'router' ? 'planning' : 'conversation'
  return !budgets.some(rule => (rule.level === 'global' || rule.level === 'purpose' && rule.targetId === purpose)
    && Object.values(rule.remaining).some(value => value === 0))
}

export function codeModeStatus(context: Context, configured: RoleConfig, uses: readonly Use[] = [], versionOf = packageVersion,
  evidence: HostEvidence = {}) {
  const agents = context.get('agents') as { get(id: string): Agent | undefined } | undefined
  const runtime = inspectRuntime(context, versionOf)
  return { auditedVersion, assessment: { method: 'public-api-inspection', launches: 0 },
    runtime: { ...runtime, runner: evidence.runner ?? null, enforcement: evidence.enforcement ?? null },
    roles: roles.map(role => {
      const saved = role === 'main' || role === 'router' || role === 'worker' ? configured[role]?.model : undefined
      const use = uses.find(item => item.role === role)
      const agent = use && agents?.get(use.sessionId)
      const selection = agent?.model?.current()
      const current = agent?.ctx ? inspectRuntime(agent.ctx, versionOf, agent) : runtime
      // DSH's file-effect policy cannot attest that program reads, network and subprocesses stay
      // inside an Assignment. No model advertises that guarantee through its route metadata.
      const admission = assessCodeMode({ ...current, preference: evidence.preference, enforcement: evidence.enforcement,
        live: !!selection, modelVerified: false, taskIsolation: false, productAuthority: false, roleVerified: false,
        withinBudget: budgetAvailable(role, evidence.budgets) })
      return { role, ...admission, entryAvailable: agent ? current.entryAvailable : null,
        preference: evidence.preference === false ? 'disabled' : 'unknown',
        ...(saved ? { configuredModel: { provider: saved.provider, model: saved.model } } : {}),
        ...(selection ? { model: { provider: selection.provider, model: selection.model }, sessionId: use?.sessionId } : {}),
        source: agent ? 'live-session' : saved ? 'saved-role' : 'unverified-session' }
    }) }
}

export async function inspectCodeMode(context: Context, configured: RoleConfig, uses: readonly Use[], budgets: Pick<UsageBudgets, 'list'>,
  versionOf = packageVersion) {
  const manager = context.get('pluginManager') as { listPlugins(): Promise<{ moduleName: string; enabled: unknown }[]> } | undefined
  const [sandbox, plugins, usage] = await Promise.allSettled([
    Promise.resolve().then(() => context.get('sandbox')?.describe()),
    Promise.resolve().then(() => manager?.listPlugins()),
    Promise.resolve().then(() => budgets.list()),
  ])
  const backend = sandbox.status === 'fulfilled' ? sandbox.value : undefined
  const disabled = plugins.status === 'fulfilled' && plugins.value?.some(item => item.enabled === false
    && ['@deepseek-ai/dsh-tool-registry-ptc', '@deepseek-ai/dsh-ptc-runtime-node'].includes(item.moduleName))
  return codeModeStatus(context, configured, uses, versionOf, {
    runner: backend?.runner, enforcement: backend?.enforcement, preference: disabled ? false : undefined,
    budgets: usage.status === 'fulfilled' ? usage.value.budgets : undefined,
  })
}
