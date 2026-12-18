import { projectRouterItem, readRouterPlans } from './router-observation.js'
import type { AsyncTx } from './storage.js'

export interface RouterCoordination {
  workBriefId: string
  mainId: string
  sourceEventId?: string
  planning: boolean
  items: {
    workItemId: string
    status: string
    ticketId?: string
    directionVersion?: number
    assignmentId?: string
    requiresReplan?: boolean
    awaitingUpdate?: boolean
    dependencies: { ticketId?: string; status: string; requiredVersion?: number; currentVersion?: number }[]
  }[]
}

// The model checkpoint is shared across delegations. Keep a separate, bounded index without prompts or user text.
export async function captureRouterCoordination(tx: AsyncTx, routerSessionId: string) {
  const { plans, tickets } = await readRouterPlans(tx,
    (brief, id) => brief.id === id && brief.instanceId === tx.instanceId
      && brief.routerSessionId === routerSessionId && (!brief.workspace || brief.workspace.instanceId === tx.instanceId),
    trigger => trigger.instanceId === tx.instanceId)
  const snapshots: RouterCoordination[] = []
  for (const { brief, rows, parent } of plans.sort((a, b) => b.brief.createdAt - a.brief.createdAt)) {
    const items: RouterCoordination['items'] = []
    for (const row of rows) {
      const item = await projectRouterItem(tx, brief, row, tickets, false)
      items.push({ workItemId: row.id, status: item.status,
        ...(item.ticketId && item.directionVersion !== undefined ? { ticketId: item.ticketId, directionVersion: item.directionVersion } : {}),
        ...(item.assignment ? { assignmentId: item.assignment.id } : {}),
        ...(item.requiresReplan ? { requiresReplan: true } : {}),
        ...(item.awaitingUpdate ? { awaitingUpdate: true } : {}),
        dependencies: item.dependencies.map(dependency => {
          const { status } = dependency
          if (!('ticketId' in dependency) || !dependency.ticketId) return { status }
          const { ticketId, requiredVersion, currentVersion } = dependency
          return { status, ticketId, currentVersion, ...(requiredVersion === undefined ? {} : { requiredVersion }) }
        }) })
    }
    snapshots.push({ workBriefId: brief.id, mainId: brief.mainId,
      ...(brief.sourceEventId ? { sourceEventId: brief.sourceEventId } : {}),
      planning: !items.length && (!parent || parent.status === 'routing'), items })
  }
  // Leave room in the 128 KiB record for the escaped 24 KiB model checkpoint and its metadata.
  const active = (entry: RouterCoordination) => entry.planning || entry.items.some(item =>
    !['ended', 'rejected', 'stopped', 'reported'].includes(item.status) || item.requiresReplan || item.awaitingUpdate)
  const result = []
  let remaining = 48 * 1024
  for (const entry of snapshots.sort((a, b) => Number(active(b)) - Number(active(a)))) {
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1
    if (bytes > remaining) continue
    result.push(entry)
    remaining -= bytes
  }
  return result
}
