import type { Context } from '@deepseek-ai/cordis'
import { CoreError } from './model.js'

interface InventoryRow {
  entryId: string | null
  moduleName: string
  enabled: boolean | 'conditional'
  fiberPhase: 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null
  approved?: unknown
  scope?: unknown
}

interface Inventory {
  entries: InventoryRow[]
  managementAvailable?: boolean
  agentPresets?: { id: string; rows: InventoryRow[] }[]
}

function entriesOf({ entries, agentPresets, managementAvailable }: Inventory) {
  const result = []
  const hostScope = agentPresets || typeof managementAvailable === 'boolean' ? 'Host' : undefined
  const groups = [{ rows: entries, id: undefined }, ...agentPresets ?? []]
  for (const { id: preset, rows } of groups) {
    for (const row of rows) {
      const { entryId, moduleName, enabled, fiberPhase, approved } = row
      if (moduleName !== 'ds-superagent' && !/^@deepseek-ai\/[\w.-]+$/.test(moduleName)) continue
      if (!preset && !entryId) continue
      const reported = typeof row.scope === 'string' && /^[\p{L}\p{N} ._-]{1,128}$/u.test(row.scope) && row.scope.trim()
      const scope = reported || (preset ? `Agent preset · ${preset}` : hostScope)
      // A preset can reference an unloaded module. Its approval is independent of the Host loader's switch.
      result.push({ id: preset ? `${preset}/${entryId ?? moduleName}` : entryId!, name: moduleName, enabled, phase: fiberPhase,
        ...(typeof approved === 'boolean' ? { approved } : {}),
        ...(scope ? { scope: enabled === 'conditional' ? `${scope} (conditional)` : scope } : {}) })
    }
  }
  return result
}

export async function builtinPlugins(context: Context) {
  const connection = context.get('connection') as { browserPeer?: { signal?: AbortSignal } } | undefined
  const peer = connection?.browserPeer
  const gateway = context.get('typertGateway') as {
    invoke(request: { namespace: string; method: string; args: Record<string, never>; peer: object }): Promise<Inventory>
  } | undefined
  const unavailable = () => new CoreError('UNAVAILABLE', 'The Host does not expose its plugin inventory.')
  if (!gateway || !peer || peer.signal?.aborted) throw unavailable()
  try {
    const snapshot = await gateway.invoke({ namespace: 'pluginInventory', method: 'list', args: {}, peer })
    if (connection?.browserPeer !== peer || peer.signal?.aborted) throw unavailable()
    return { entries: entriesOf(snapshot),
      ...(typeof snapshot.managementAvailable === 'boolean' ? { managementAvailable: snapshot.managementAvailable } : {}) }
  } catch {
    throw unavailable()
  }
}
