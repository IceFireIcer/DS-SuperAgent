import { createHash } from 'node:crypto'
import type { NativeSessions } from './native-sessions.js'
import type { ProactiveRun } from './proactive.js'
import { priceCall, type ProductUsagePrice } from './product-usage.js'

/** Routing and Worker calls belong to the resulting work, not this preparation. */
export async function preparationUsage(run: ProactiveRun, sessions?: Pick<NativeSessions, 'readUsageSnapshot'>,
  prices: readonly ProductUsagePrice[] = []) {
  if (run.state === 'observed' || !run.isolatedDirectory && !run.modelSteps) return
  const sessionId = `proactive-${createHash('sha256').update(run.id).digest('hex')}`
  const snapshot = await sessions?.readUsageSnapshot(sessionId, { maxEvents: 20_000, calls: true }).catch(() => undefined)
  if (!snapshot || snapshot.status !== 'available') return { status: snapshot?.status ?? 'missing' }
  const seen = new Set<string>()
  const charges = new Map<string, NonNullable<ReturnType<typeof priceCall>>>()
  let reported = 0
  let tokens = 0
  let priced = 0
  for (const call of snapshot.calls ?? []) {
    // A single user message can drive several model calls during a tool loop.
    const id = JSON.stringify([call.provider, call.callId || call.seq])
    if (seen.has(id)) continue
    seen.add(id)
    if (call.usage.reportedCalls) {
      reported++
      tokens += call.usage.totalTokens
    }
    const charge = priceCall(call, prices)
    if (!charge) continue
    priced++
    const key = JSON.stringify([charge.currency, charge.kind, charge.basis])
    const previous = charges.get(key)
    if (previous) previous.amount += charge.amount
    else charges.set(key, charge)
  }
  if (!snapshot.calls?.length) {
    reported = snapshot.usage.reportedCalls
    tokens = snapshot.usage.totalTokens
  }
  const calls = Math.max(seen.size, snapshot.usage.calls, run.modelSteps ?? 0)
  return { status: 'available', calls, reported, ...(reported ? { tokens } : {}),
    unpriced: calls - priced, charges: [...charges.values()] }
}
