import { createHash, randomUUID } from 'node:crypto'
import { capabilityLocations, validateRequiredCapabilities, type CapabilityId, type HostCapabilities } from './capability-locations.js'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier } from './model.js'
import { credentialLike } from './product-memory-import.js'
import type { ProductWorkspaces, WorkspaceSnapshot } from './product-workspaces.js'
import type { AsyncTx, Storage } from './storage.js'
import { templateBudgetIn } from './usage-budgets.js'
import { validateWorkerSelections, type WorkerSelections } from './worker-profiles.js'
import { planReferences, validatePlan } from './work-dependencies.js'
import type { MainWorkIntent } from './work-delegation.js'
import { validateWorkPlanOptions, workPlanOptions, type WorkPlanOptions } from './work-plan-options.js'

export const templateFields = {
  'work-template-list': ['instanceId'],
  'work-template-read': ['instanceId', 'id', 'revision'],
  'work-template-save': ['instanceId', 'commandId', 'id', 'expectedRevision', 'definition'],
  'work-template-preview': ['instanceId', 'template', 'text', 'workerProfiles', 'workspaceId', 'projectId', 'environmentId', 'target'],
} as const
export interface TemplateOrigin { id: string; revision: number }
export interface TemplateSelection extends TemplateOrigin {
  variables: Record<string, string>
  budget: { id: string; revision: number }
  confirmed?: boolean
}
interface TemplateStep extends MainWorkIntent { ref: string; role?: string }
interface TemplateVersion extends TemplateOrigin {
  name: string
  variables: string[]
  steps: TemplateStep[]
  capabilities: CapabilityId[]
  delivery?: NonNullable<WorkPlanOptions['delivery']>
  createdAt: number
}
export interface TemplatePlan extends TemplateOrigin {
  budget: TemplateSelection['budget']
  items: MainWorkIntent[]
  capabilities: CapabilityId[]
  delivery?: NonNullable<WorkPlanOptions['delivery']>
}
const versionKey = (id: string, revision: number) => JSON.stringify([id, revision])
const variablePattern = /[{][{]([a-zA-Z][a-zA-Z0-9_-]{0,63})[}][}]/gu
const invalid = (message: string) => new CoreError('INVALID_INPUT', message)

function fields(value: unknown, allowed: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw invalid('Choose only reusable template fields. Supply the destination and approvals separately at launch.')
  }
  return value as Record<string, unknown>
}
function safeText(value: unknown, limit = 4096) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > limit || credentialLike(value)) {
    throw invalid('Use bounded, nonempty text without credentials in template steps and variables.')
  }
  return value.trim()
}
function definitionOf(raw: unknown) {
  const value = fields(raw, ['name', 'variables', 'steps', 'capabilities', 'delivery'])
  const name = safeText(value.name, 160)
  if (!Array.isArray(value.variables) || value.variables.length > 20 || new Set(value.variables).size !== value.variables.length
    || value.variables.some(key => typeof key !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u.test(key) || key === 'goal')) {
    throw invalid('Declare distinct variable names. The goal is supplied by the destination Main request.')
  }
  const variables = [...value.variables] as string[]
  const used = new Set<string>()
  function pattern(raw: unknown) {
    const text = safeText(raw)
    for (const match of text.matchAll(variablePattern)) {
      if (match[1] !== 'goal' && !variables.includes(match[1]!)) throw invalid('Declare each template variable before using it.')
      used.add(match[1]!)
    }
    if (/[{][{]|[}][}]/u.test(text.replace(variablePattern, ''))) throw invalid('Use two braces around a declared variable name.')
    return text
  }
  if (!Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 4) throw invalid('Choose one to four template steps.')
  const steps = value.steps.map(raw => {
    const step = fields(raw, ['ref', 'role', 'goal', 'constraints', 'acceptanceCriteria', 'dependsOn'])
    const refs = planReferences(step)
    if (!refs.ref || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u.test(refs.ref)) throw invalid('Give each step a unique, local reference.')
    return { ...refs, ref: refs.ref, ...(step.role === undefined ? {} : { role: safeText(step.role, 128) }),
      goal: pattern(step.goal), constraints: pattern(step.constraints), acceptanceCriteria: pattern(step.acceptanceCriteria) }
  })
  if (variables.some(key => !used.has(key))) throw invalid('Use every declared variable in the reusable steps.')
  validatePlan(steps)
  const { delivery } = workPlanOptions(value as WorkPlanOptions)
  if (delivery) validateWorkPlanOptions({ delivery }, steps)
  return { name, variables, steps, capabilities: validateRequiredCapabilities(value.capabilities), ...(delivery ? { delivery } : {}) }
}

async function readIn(tx: AsyncTx, id: unknown, revision?: unknown) {
  identifier(id, 'template id')
  if (revision !== undefined && (!Number.isSafeInteger(revision) || Number(revision) < 1)) throw invalid('Choose an existing template revision.')
  const entry = revision === undefined ? await tx.get<TemplateVersion>('work-template', id)
    : await tx.get<TemplateVersion>('work-template-version', versionKey(id, Number(revision)))
  if (!entry) throw new CoreError('NOT_FOUND', 'The selected template revision is unavailable.')
  return entry
}

export async function previewTemplateIn(tx: AsyncTx, selection: TemplateSelection, text: string,
  workspace: WorkspaceSnapshot | undefined, workerProfiles: WorkerSelections | undefined, host?: HostCapabilities) {
  fields(selection, ['id', 'revision', 'variables', 'budget', 'confirmed'])
  if (selection.revision === undefined) throw invalid('Choose an exact template revision.')
  const entry = await readIn(tx, selection.id, selection.revision)
  const gaps: string[] = []
  const variables = fields(selection.variables ?? {}, entry.variables)
  if (!text?.trim()) gaps.push('goal')
  if (!workspace) gaps.push('project-environment')
  for (const key of entry.variables) if (!variables[key]) gaps.push('variable:' + key)
  const budget = selection.budget
  if (budget) fields(budget, ['id', 'revision'])
  const balance = budget && workspace ? await templateBudgetIn(tx, budget, workspace) : undefined
  if (!balance) gaps.push('budget')
  else if (Object.values(balance.remaining).some(value => value === 0)) gaps.push('budget-exhausted')
  if (workerProfiles) {
    try { await validateWorkerSelections(tx, workerProfiles) }
    catch (error) {
      if (!(error instanceof CoreError)) throw error
      gaps.push('worker-profiles')
    }
    if (workerProfiles.length > entry.steps.length) gaps.push('worker-profiles')
  }
  for (const [index, step] of entry.steps.entries()) {
    if (step.role && !workerProfiles?.[index]) gaps.push('role:' + step.ref)
  }
  for (const item of capabilityLocations(host)) {
    if (!entry.capabilities.includes(item.id)) continue
    if (workspace?.target === 'remote-only' || item.local.support === 'unavailable') gaps.push('capability:' + item.id)
  }
  const render = (pattern: string) => safeText(pattern.replace(variablePattern, (original, key) => {
    const value = key === 'goal' ? text : variables[key]
    return value ? safeText(value) : original
  }))
  const items = entry.steps.map(({ role: _role, ...step }) => ({ ...step,
    goal: render(step.goal), constraints: render(step.constraints), acceptanceCriteria: render(step.acceptanceCriteria) }))
  const plan: TemplatePlan = { id: entry.id, revision: entry.revision, budget, items, capabilities: entry.capabilities,
    ...(entry.delivery ? { delivery: entry.delivery } : {}) }
  return { template: entry, plan, gaps, ...(balance ? { balance } : {}) }
}

export class WorkTemplates {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly workspaces: ProductWorkspaces,
    private readonly host: HostCapabilities) {}

  async dispatch(endpoint: keyof typeof templateFields, payload: Record<string, unknown>) {
    fields(payload, templateFields[endpoint])
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Templates are scoped to the authorized Instance.')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      if (endpoint === 'work-template-list') {
        const entries: TemplateVersion[] = []
        let after: string | undefined
        do {
          const page = await tx.scan<TemplateVersion>('work-template', { limit: 100, ...(after ? { after } : {}) })
          entries.push(...page.items.map(item => item.value))
          after = page.cursor
        } while (after)
        return entries
      }
      if (endpoint === 'work-template-read') return readIn(tx, payload.id, payload.revision)
      if (endpoint === 'work-template-preview') {
        let workspace: WorkspaceSnapshot | undefined
        const { workspaceId, projectId, environmentId, target } = payload
        if (workspaceId && projectId && environmentId && (target === 'local-only' || target === 'remote-only')) {
          try {
            workspace = await this.workspaces.resolveIn(tx, { workspaceId: String(workspaceId), projectId: String(projectId),
              environmentId: String(environmentId), target })
          } catch (error) {
            if (!(error instanceof CoreError) || !['ENVIRONMENT_DENIED', 'ENVIRONMENT_CHANGED'].includes(error.code)) throw error
          }
        }
        return previewTemplateIn(tx, payload.template as TemplateSelection, payload.text as string, workspace,
          payload.workerProfiles as WorkerSelections, this.host)
      }
      const { commandId, expectedRevision } = payload
      identifier(commandId, 'commandId')
      const fingerprint = createHash('sha256').update(canonicalJson(payload)).digest('hex')
      const prior = await tx.get<{ fingerprint: string; result: TemplateVersion }>('work-template-command', commandId)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This template command has different input.')
        return prior.result
      }
      const id = payload.id ?? randomUUID()
      identifier(id, 'template id')
      const current = await tx.get<TemplateVersion>('work-template', id)
      if ((current?.revision ?? 0) !== expectedRevision) throw new CoreError('CONFIG_REVISION_CONFLICT', 'Reload the latest template before saving.')
      const result = { ...definitionOf(payload.definition), id, revision: Number(expectedRevision) + 1, createdAt: Date.now() }
      if (current) await tx.replace('work-template', id, result)
      else await tx.insert('work-template', id, result)
      await tx.insert('work-template-version', versionKey(id, result.revision), result)
      await tx.insert('work-template-command', commandId, { fingerprint, result })
      return result
    })
  }
}
