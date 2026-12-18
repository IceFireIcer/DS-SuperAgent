import type { ContextWeights } from './context-window.js'
import { captureContextEvidence, type ContextEvidenceCapture, type ContextEvidenceInput } from './context-usage-evidence.js'
import { priceCall, type ProductUsageCall, type ProductUsagePrice } from './product-usage.js'

export interface ContextUsageSnapshot {
  budgets?: ContextWeights
  projectedTokens?: number
  projectedUsage?: number
  calls: number
  reportedCalls: number
  totalTokens?: number
  costs: Array<NonNullable<ProductUsageCall['cost']> & { calls: number }>
  evidence?: ContextEvidenceCapture
}

const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0

// A provider may report only a total. That can contribute to usage, but cannot be priced by input/output rates.
function readUsage(raw: Record<string, unknown> | undefined) {
  if (!raw) return
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens = 0 } = raw
  if (!count(inputTokens) || !count(outputTokens) || !count(cacheReadTokens) || !count(cacheWriteTokens)) {
    if (count(raw.totalTokens)) return { totalTokens: raw.totalTokens }
    return
  }
  const totalTokens = raw.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
  if (!count(totalTokens)) return
  return { totalTokens, split: { calls: 1, reportedCalls: 1, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    reasoningTokens: count(reasoningTokens) ? reasoningTokens : 0, totalTokens } }
}

/** Freeze the effective allocation and charges at record time. The last request's occupancy lives on the turn itself. */
export function captureContextUsage(input: ContextEvidenceInput, prices: readonly ProductUsagePrice[] = []): ContextUsageSnapshot {
  const { plan, provider, model, startSeq, endSeq } = input
  const snapshot: ContextUsageSnapshot = { calls: 0, reportedCalls: 0, costs: [] }
  const evidence = captureContextEvidence(input)
  if (evidence) snapshot.evidence = evidence
  if (plan) {
    snapshot.budgets = { ...plan.budgets }
    snapshot.projectedTokens = plan.projectedTokens
    snapshot.projectedUsage = plan.projectedUsage
  }
  const seen = new Set<number>()
  for (const event of input.events) {
    const row = event as { type?: string; seq?: number; time?: number; data?: { usage?: Record<string, unknown> } }
    if (row?.type !== 'assistant/message') continue
    const { seq, time } = row
    if (!count(seq) || seq < startSeq || seq > endSeq || seen.has(seq)) continue
    seen.add(seq)
    snapshot.calls++
    const usage = readUsage(row.data?.usage)
    if (!usage) continue
    snapshot.reportedCalls++
    snapshot.totalTokens = (snapshot.totalTokens ?? 0) + usage.totalTokens
    if (!usage.split || !provider || !model || !prices.length) continue
    const charge = priceCall({ seq, provider, model, usage: usage.split,
      ...(count(time) && time > 0 && time <= 253402300799999 ? { at: time } : {}) }, prices)
    if (!charge) continue
    const previous = snapshot.costs.find(cost => cost.currency === charge.currency && cost.basis === charge.basis && cost.kind === charge.kind)
    if (previous) {
      previous.amount += charge.amount
      previous.calls++
    } else snapshot.costs.push({ ...charge, calls: 1 })
  }
  return snapshot
}
