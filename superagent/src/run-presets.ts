import type { RoleConfig, RoleConfigView, RoleModel } from './config.js'
import { validateRoleConfig } from './config.js'
import { CoreError, identifier } from './model.js'
import { resolveRoleModels } from './role-models.js'
import type { AsyncTx } from './storage.js'
import { executionBudgetIn, type UsageBudgetRule, type UsageBudgets } from './usage-budgets.js'

export const runPresetModes = ['low-cost', 'balanced', 'high-performance', 'autonomous'] as const
type Mode = typeof runPresetModes[number]
type Role = 'main' | 'router' | 'worker'
type Target = RoleModel & { modelSource?: 'main' | 'custom' }
export interface RunPresetDraft {
  mode: Mode
  targets?: Partial<Record<Role, Target>>
  calls?: number
  concurrency?: number
  inputTokens?: number
  outputTokens?: number
}
export interface RunPresetApplication {
  mode: Mode
  revision: number
  budget: { id: string; revision: number }
  appliedAt: number
}
export interface RunPresetSave {
  commandId: string
  expectedRevision: number
  expectedBudgetRevision: number
  draft: RunPresetDraft
}
export const runPresetFields = {
  'preset-run-preview': ['instanceId', 'draft'],
  'preset-run-apply': ['instanceId', 'commandId', 'expectedRevision', 'expectedBudgetRevision', 'draft'],
} as const

const defaults: Record<Mode, { calls: number; concurrency: number }> = {
  'low-cost': { calls: 20, concurrency: 1 },
  balanced: { calls: 80, concurrency: 2 },
  'high-performance': { calls: 200, concurrency: 4 },
  autonomous: { calls: 100, concurrency: 2 },
}
const invalid = () => new CoreError('INVALID_PRESET', 'Choose a supported preset, role destination and positive request limits.')

export interface RunPresetModel extends RoleModel { contextWindow?: number; outputTokens?: number }

function normalizeDraft(raw: RunPresetDraft) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !runPresetModes.includes(raw.mode)
    || Object.keys(raw).some(key => !['mode', 'targets', 'calls', 'concurrency', 'inputTokens', 'outputTokens'].includes(key))) throw invalid()
  if (raw.targets !== undefined && (!raw.targets || typeof raw.targets !== 'object' || Array.isArray(raw.targets)
    || Object.keys(raw.targets).some(key => !['main', 'router', 'worker'].includes(key)))) throw invalid()
  for (const key of ['calls', 'concurrency', 'inputTokens', 'outputTokens'] as const) {
    const value = raw[key]
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > (key === 'concurrency' ? 20 : 10_000_000))) throw invalid()
  }
  return structuredClone(raw)
}

function selectedRoles(roles: RoleConfig, draft: RunPresetDraft) {
  const result = structuredClone(roles)
  for (const role of ['main', 'router', 'worker'] as const) {
    const target = draft.targets?.[role]
    const profile = result[role]
    if (target === undefined) continue
    if (!target || !profile || typeof target !== 'object' || Array.isArray(target)
      || Object.keys(target).some(key => !['model', 'provider', 'effort', 'modelSource'].includes(key))
      || role === 'main' && target.modelSource !== undefined) throw invalid()
    const { modelSource, ...model } = target
    identifier(model.provider, 'provider')
    identifier(model.model, 'model')
    profile.model = model
    if (role !== 'main') profile.modelSource = modelSource ?? 'custom'
  }
  const resolved = resolveRoleModels(result)
  validateRoleConfig(resolved)
  return resolved
}

export async function runPresetPreview(current: RoleConfigView, draftInput: RunPresetDraft,
  catalog: readonly RunPresetModel[], budgets: UsageBudgets, slots: number) {
  const draft = normalizeDraft(draftInput)
  const roles = selectedRoles(current.roles, draft)
  const { budgets: rules } = await budgets.list()
  const execution = rules.find(rule => rule.level === 'purpose' && rule.targetId === 'execution' && rule.period === 'day')
  const limits = defaults[draft.mode]
  const requested = { calls: draft.calls ?? limits.calls, concurrency: draft.concurrency ?? limits.concurrency }
  const upper = rules.filter(rule => rule.level === 'global' || rule.level === 'foreground'
    || rule.level === 'purpose' && rule.targetId === 'execution')
  const restrictions = upper.map(({ id, revision, level, period, currency, limits, remaining }) => ({ id, revision, level, period, currency, limits, remaining }))
  const cap = (key: 'calls' | 'concurrency') => Math.min(requested[key], ...upper.map(rule => rule.limits[key] ?? Infinity))
  const effective = { calls: cap('calls'), concurrency: Math.min(slots, cap('concurrency')) }
  const targets = []
  const inputTokens = draft.inputTokens ?? 2048
  const outputTokens = draft.outputTokens ?? 1024
  for (const role of ['main', 'router', 'worker'] as const) {
    const profile = roles[role]
    if (!profile) continue
    const { provider, model } = profile.model
    const match = catalog.find(target => target.provider === provider && target.model === model)
    const available = !!match
    const quote = available ? await budgets.preview({ requestId: 'preset-preview:' + role,
      role, provider, model, lane: 'foreground', purpose: role === 'main' ? 'conversation' : role === 'router' ? 'planning' : 'execution',
      inputTokens, outputTokens, durationMs: 60_000 }) : undefined
    targets.push({ role, provider, model, ...(profile.model.effort ? { effort: profile.model.effort } : {}),
      selectedBy: draft.targets?.[role] ? 'user' : 'current-role',
      ...(match?.contextWindow !== undefined ? { contextWindow: match.contextWindow } : {}),
      source: profile.modelSource === 'main' ? 'main' : 'custom', available,
      ...(quote?.cost ? { estimated: quote.cost } : { missingPrice: true }), ...(quote?.pressure ? { pressure: quote.pressure } : {}) })
  }
  return { draft, revision: current.revision, roles, targets, estimate: { inputTokens, outputTokens },
    budget: { id: execution?.id ?? 'run-preset-execution', expectedRevision: execution?.revision ?? 0,
      period: 'day' as const, level: 'purpose' as const, targetId: 'execution', requested, effective, restrictions,
      ...(execution ? { existing: execution.limits } : {}), hostWorkerSlots: slots },
    automation: { scope: draft.mode === 'autonomous' ? 'enabled-rules-only' : 'existing-rules',
      requiresAuthorization: ['enable-rule', 'grant-resources', 'high-risk-action'] } }
}

export async function applyRunBudgetIn(tx: AsyncTx, prepared: Awaited<ReturnType<typeof runPresetPreview>>,
  expectedRevision: number): Promise<UsageBudgetRule> {
  const { id, effective, expectedRevision: previewRevision } = prepared.budget
  if (expectedRevision !== previewRevision) throw new CoreError('CONFIG_REVISION_CONFLICT', 'The execution budget changed. Refresh this draft before saving.')
  if (effective.calls < 1 || effective.concurrency < 1) throw new CoreError('USAGE_BUDGET_EXCEEDED', 'An existing budget blocks all execution requests.')
  if (prepared.targets.some(target => !target.available)) throw new CoreError('PRESET_UNAVAILABLE', 'Choose models available in the current provider catalog.')
  return executionBudgetIn(tx, id, expectedRevision, effective)
}
