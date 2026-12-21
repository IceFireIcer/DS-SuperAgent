import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { canonicalJson, commandTransaction } from './commands.js'
import { RoleConfigStore, type RoleConfigView } from './config.js'
import { CoreError } from './model.js'
import type { AsyncTx, Storage } from './storage.js'
import type { createProductProviders } from './product-providers.js'

const official = 'deepseek-official'
const roles = ['main', 'router', 'worker'] as const
const purposes = ['classification', 'summary', 'embedding'] as const
type Auxiliary = {
  revision: number; source?: 'main' | 'custom'; provider?: string; model?: string
  checkedRoute?: string; checkId?: string; routeNonce?: string
}
interface Recovery {
  identity: string
  provider: string
  target: string
  api: string
  models: { id: string }[]
  supported?: string[]
  reason?: string
}
type Receipt = { identity: string; provider: string; revision: number }
type Providers = ReturnType<typeof createProductProviders>

function stale() {
  return new CoreError('CONFIG_REVISION_CONFLICT', 'The gateway or its model bindings changed. Refresh and try again.')
}

async function bindings(tx: AsyncTx, view: RoleConfigView) {
  const affected: { name: string; model: string; effort?: string }[] = []
  for (const role of roles) {
    const model = view.roles[role]?.model
    if (model?.provider === official && model.model !== 'unconfigured') affected.push({ name: role, model: model.model, ...(model.effort ? { effort: model.effort } : {}) })
  }
  const auxiliary = new Map<string, Auxiliary>()
  for (const purpose of purposes) {
    const config = await tx.get<Auxiliary>('auxiliary-model', purpose)
    if (!config) continue
    const target = config.source === 'main' ? view.roles.main?.model : config
    if (target?.provider !== official || !target.model || target.model === 'unconfigured') continue
    affected.push({ name: purpose, model: target.model })
    auxiliary.set(purpose, config)
  }
  const stamp = canonicalJson([view.revision, affected, [...auxiliary]])
  return { affected, auxiliary, stamp }
}

export function createGatewayRecovery(context: Context, providers: Providers, storage: Storage, instanceId: string,
  readRoles: () => Promise<RoleConfigView>) {
  if (process.env.DS_SUPERAGENT_APP !== '1') return
  const raw = context.get('launchEnvironment')?.get('DS_SUPERAGENT_GATEWAY_RECOVERY')?.value
  if (!raw) return
  const plan = JSON.parse(raw) as Recovery
  const receiptKey = JSON.stringify(['desktop-gateway-recovery-v1', plan.identity])
  const complete = (globalThis as typeof globalThis & { [key: symbol]: ((required?: string[]) => void) | undefined })[Symbol.for('ds-superagent.gateway-recovery')]
  let released = false
  let running: Promise<void> | undefined

  async function snapshot() {
    const view = await readRoles()
    const state = await storage.transaction(instanceId, async tx => ({
      receipt: await tx.get<Receipt>('work-command', receiptKey), ...await bindings(tx, view),
    }))
    const revision = providers.gatewayRevision(plan)
    const token = createHash('sha256').update(canonicalJson([plan.identity, plan.provider, state.stamp, revision])).digest('hex')
    return { ...state, view, revision, token }
  }

  async function finish(receipt: Receipt) {
    const view = await readRoles()
    if (view.revision < receipt.revision || receipt.identity !== plan.identity || receipt.provider !== plan.provider) throw stale()
    const current = await storage.transaction(instanceId, tx => bindings(tx, view))
    if (current.affected.length) throw stale()
    providers.gatewayRevision(plan)
    if (!complete) throw stale()
    try { complete() } catch { throw new CoreError('INVALID_CONFIG', 'Check the original gateway settings and retry.') }
    released = true
  }

  async function status() {
    if (plan.reason) return { reason: plan.reason }
    if (released) return { provider: plan.provider, restored: true }
    try {
      const state = await snapshot()
      if (state.receipt) {
        await finish(state.receipt)
        return { provider: plan.provider, restored: true }
      }
      if (plan.supported && state.affected.some(item => !plan.supported!.includes(item.model))) {
        complete?.(state.affected.map(item => item.model))
        return { provider: plan.provider, reason: 'Restart the app to include the saved role and auxiliary models in gateway verification.' }
      }
      return { provider: plan.provider, token: state.token, affected: state.affected }
    } catch {
      return { provider: plan.provider, reason: 'Check the original gateway settings and retry.' }
    }
  }

  async function restore(token: unknown) {
    if (plan.reason || typeof token !== 'string') throw stale()
    const before = await snapshot()
    if (before.receipt) return finish(before.receipt)
    if (before.token !== token) throw stale()
    const models = new Set(before.affected.map(item => item.model))
    if (!models.size) for (const model of plan.models) models.add(model.id)
    for (const model of models) {
      if (providers.gatewayRevision(plan) !== before.revision) throw stale()
      await providers.checkProviderModel({ provider: plan.provider, model, revision: before.revision })
      const efforts = before.affected.filter(item => item.model === model && item.effort)
      if (efforts.length) {
        const info = await context.get('llm')!.resolveModelInfo(plan.provider, model)
        if (efforts.some(item => !info?.reasoning?.efforts?.some(effort => effort.id === item.effort))) {
          throw new CoreError('MODEL_NOT_FOUND', 'The gateway does not support the saved thinking level.')
        }
      }
    }
    const store = new RoleConfigStore(storage, instanceId, before.view.roles)
    const receipt = await commandTransaction(storage, instanceId, async tx => {
      const prior = await tx.get<Receipt>('work-command', receiptKey)
      if (prior) return prior
      const current = await bindings(tx, before.view)
      const saved = await tx.get<{ revision: number }>('role-config', 'role-config')
      if ((saved?.revision ?? 1) !== before.view.revision || current.stamp !== before.stamp
        || providers.gatewayRevision(plan) !== before.revision) throw stale()
      const next = structuredClone(before.view.roles)
      let changed = false
      for (const role of roles) {
        const model = next[role]?.model
        if (model?.provider !== official || model.model === 'unconfigured') continue
        model.provider = plan.provider
        changed = true
      }
      const result = changed ? await store.write(tx, before.view.revision, next) : before.view
      // RoleConfigStore invalidates followers. Custom approvals also belong to the old destination.
      for (const [purpose, config] of current.auxiliary) {
        if (config.source === 'main') continue
        config.provider = plan.provider
        config.revision++
        delete config.routeNonce
        delete config.checkedRoute
        delete config.checkId
        await tx.replace('auxiliary-model', purpose, config)
      }
      const record = { identity: plan.identity, provider: plan.provider, revision: result.revision }
      await tx.insert('work-command', receiptKey, record)
      return record
    })
    await finish(receipt)
  }

  return { status, restore(token: unknown) {
    if (running) throw stale()
    running = restore(token).finally(() => { running = undefined })
    return running
  } }
}
