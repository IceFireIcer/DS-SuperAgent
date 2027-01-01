import { imMainBinding } from './im-main-relay.js'
import type { ImAddress, ImPair } from './im-accounts/types.js'
import { CoreError, type DesktopSource } from './model.js'
import type { ConnectorAuthorizationRequest, ProductConnectors } from './product-connectors/index.js'
import { authorizedScheduleEvent, type ProductSchedule } from './product-schedules.js'
import type { CredentialResourceView, CredentialVault } from './resource-credentials.js'
import type { SourceCenterOptions, SourceCenterSource } from './source-center.js'
import { sourceCenterRows } from './source-center-facts.js'
import { firstSourceReception } from './source-center-reception.js'
import { SourceEvents, type SourceEvent } from './source-events.js'
import { sourceHumanGrant } from './source-ownership.js'
import type { AsyncTx } from './storage.js'

export interface SourceCenterChannels {
  connectors?: Pick<ProductConnectors, 'assertAuthorizationIn'> | undefined
  vault?: Pick<CredentialVault, 'assertReference'> | undefined
  github?: { binding: DesktopSource; owner: string; repo: string; trusted: boolean; available(): boolean } | undefined
  feishu?: { binding: DesktopSource; appId: string; tenantKey: string; legacy: boolean; available(): boolean } | undefined
  authorizeIm?: ((tx: AsyncTx, threadId: string, objectId: string) => Promise<boolean>) | undefined
}

type Host = Pick<SourceCenterOptions, 'storage' | 'clientId' | 'deliveries' | 'conversationIn' | 'canReadTicket'> & { source: DesktopSource }
type Reader = (event: SourceEvent) => Promise<boolean>
const validTime = (time: number) => Number.isSafeInteger(time) && time >= 0 && time <= 8_640_000_000_000_000
const denied = new Set(['SOURCE_SCOPE_DENIED', 'SOURCE_NOT_AUTHORIZED', 'EXECUTION_PAUSED', 'GRANT_DENIED', 'RESOURCE_UNAVAILABLE',
  'RESOURCE_STALE', 'CONNECTOR_VAULT_UNAVAILABLE', 'CREDENTIAL_UNAVAILABLE', 'CREDENTIAL_NOT_FOUND', 'CREDENTIAL_READ_FAILED'])

async function authorized<T>(read: () => Promise<T>) {
  try { return await read() } catch (error) {
    if (error instanceof CoreError && denied.has(error.code)) return undefined
    throw error
  }
}

async function sourceGrant(tx: AsyncTx, sourceInstanceId: string, request: ConnectorAuthorizationRequest, channels: SourceCenterChannels) {
  const { provider } = request
  const selected = await tx.get<{ resourceId: string | null; updatedAt: number }>(`product-${provider}-credential`, sourceInstanceId)
  const since = selected ? selected.updatedAt : 0
  if (!validTime(since)) return
  if (provider === 'feishu' && channels.feishu?.legacy) return selected?.resourceId ? undefined : since
  if (selected && selected.resourceId !== null) {
    if (!channels.vault || !selected.resourceId) return
    const resource = await tx.get<CredentialResourceView & { vaultReference?: string }>('resource-credential', selected.resourceId)
    if (resource?.id !== selected.resourceId || resource.instanceId !== tx.instanceId || resource.status !== 'active' || !resource.vaultReference) return
    const grant = resource.grants.find(({ scope, purposes }) => scope.role === 'main' && purposes.includes('source')
      && scope.sourceInstanceId === sourceInstanceId && scope.workItemId === undefined && scope.environmentId === undefined)
    if (!grant || !validTime(grant.grantedAt)) return
    await channels.vault.assertReference(tx.instanceId, resource.vaultReference)
    return Math.max(since, grant.grantedAt)
  }
  if (!channels.connectors) return
  await channels.connectors.assertAuthorizationIn(tx, request)
  const state = await tx.get<{ connectors: Record<string, { grant?: { authorizedAt: number } }> }>('product-connectors-state', 'main')
  const grant = state?.connectors[provider]?.grant
  if (grant && validTime(grant.authorizedAt)) return Math.max(since, grant.authorizedAt)
}

// Readers belong to this transaction and are rebuilt for the final audience check.
export function createSourceCenterAccess(host: Host, channels: SourceCenterChannels): SourceCenterOptions {
  const { source, storage, ...options } = host
  const { actorId, sourceInstanceId } = source
  const readers = new WeakMap<AsyncTx, Map<string, Reader>>()
  async function sources(tx: AsyncTx) {
    const available: SourceCenterSource[] = []
    const current = new Map<string, Reader>()
    readers.set(tx, current)
    if (!source.allowedActorIds.includes(actorId)) return available
    async function bind(binding: DesktopSource, name: string, since: number | undefined) {
      if (since === undefined || !binding.allowedActorIds.includes(binding.actorId)
        || !binding.allowedThreadPrefixes?.length && !binding.allowedThreadIds?.length) return
      const receiver = new SourceEvents(storage, tx.instanceId, binding)
      const id = binding.sourceInstanceId
      const grant = await sourceHumanGrant(tx, binding, id)
      available.push({ id, kind: receiver.kind, name })
      current.set(id, async event => {
        if (!receiver.belongsToSource(event) || grant.selfActorIds?.includes(event.authorId)
          || event.authorKind === 'human' && !grant.allowedRequesterIds.includes(receiver.kind === 'im' ? actorId : event.authorId)
          || event.authorKind !== 'human' && event.authorId === binding.actorId) return false
        receiver.authorizeThread(event.threadId)
        if (since > 0 && (await firstSourceReception(tx, event) ?? -1) < since) return false
        if (receiver.kind !== 'im') return true
        const route = await tx.get<{ threadId: string; address: ImAddress }>('im-main-address', event.objectId)
        const group = route?.address?.chatType === 'group'
        return route?.threadId === event.threadId && event.authorKind === 'human'
          && (group ? event.authorId === route.address.senderId : event.authorId === actorId && event.addressing !== 'mention')
          && !!await channels.authorizeIm?.(tx, event.threadId, event.objectId)
      })
    }
    if ((source.kind ?? 'desktop') === 'desktop') await bind(source, 'Desktop', 0)
    const { github, feishu } = channels
    if (github?.binding.kind === 'github' && github.available()) {
      const since = github.trusted ? 0 : await authorized(() => sourceGrant(tx, github.binding.sourceInstanceId,
        { provider: 'github', owner: github.owner, repo: github.repo, purpose: 'source' }, channels))
      await bind(github.binding, `GitHub · ${github.owner}/${github.repo}`, since)
    }
    if (feishu?.binding.kind === 'feishu' && feishu.available()) {
      const since = await authorized(() => sourceGrant(tx, feishu.binding.sourceInstanceId,
        { provider: 'feishu', appId: feishu.appId, tenantKey: feishu.tenantKey, purpose: 'source' }, channels))
      await bind(feishu.binding, 'Feishu', since)
    }
    if (channels.authorizeIm) {
      const accounts = await sourceCenterRows<{ removing?: boolean; paused?: boolean; accountId?: string; pair?: ImPair; pairs?: ImPair[] }>(tx, 'product-im-account')
      if (accounts.rows.some(({ value }) => !value.removing && !value.paused && value.accountId && (value.pair?.pairId || value.pairs?.length))) {
        await bind(imMainBinding(actorId), 'Paired IM', 0)
      }
    }
    const rules = await sourceCenterRows<ProductSchedule>(tx, 'product-schedule')
    for (const { id, value: rule } of rules.rows) {
      if (id !== JSON.stringify(['product-schedule', rule.ruleId]) || rule.instanceId !== tx.instanceId
        || rule.authorizedBy !== actorId || rule.status === 'cancelled') continue
      const key = rule.ruleId.startsWith('task-') ? 'product-task-source' : 'product-schedule-source'
      if ((await tx.get<{ enabled: boolean }>('product-schedule-source', key))?.enabled === false) continue
      const scheduleId = `schedule:${rule.ruleId}`
      available.push({ id: scheduleId, kind: 'schedule', name: rule.title })
      current.set(scheduleId, async event => !!await authorizedScheduleEvent(tx, event, actorId, rule.target.kind))
    }
    return available
  }
  async function canReadEvent(tx: AsyncTx, event: SourceEvent) {
    if (event.instanceId !== tx.instanceId) return false
    const read = readers.get(tx)?.get(event.source.sourceInstanceId)
    return !!read && !!await authorized(() => read(event))
  }
  return { ...options, storage, actorId, sourceInstanceId, sources, canReadEvent }
}
