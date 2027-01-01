import { CoreError } from './model.js'
import { canonicalJson } from './commands.js'
import type { ProductGoal, GoalRound } from './product-goals.js'
import { goalBudgetIn } from './usage-budgets.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkIntent } from './work-delegation.js'

export interface GoalStep {
  goalId: string
  revision: number
  roundId: string
  criterionId: string
  intent: MainWorkIntent
  sourceRevision: number
  actorId: string
}

export async function goalActiveIn(tx: AsyncTx, step: GoalStep) {
  const goal = await tx.get<ProductGoal>('product-goal', step.goalId)
  if (!goal || goal.instanceId !== tx.instanceId || goal.id !== step.goalId || goal.revision !== step.revision
    || goal.authorizedBy !== step.actorId || goal.authority !== 'execute' || goal.status !== 'active'
    || goal.stopAt <= Date.now() || goal.roundId !== step.roundId) return false
  const source = await tx.get<{ enabled: boolean; revision?: number }>('product-schedule-source', 'product-schedule-source')
  if (source?.enabled === false || (source?.revision ?? 0) !== step.sourceRevision) return false
  const round = await tx.get<GoalRound>('product-goal-round', step.roundId)
  if (round?.status !== 'scheduled' || round.goalId !== goal.id || round.revision !== step.revision
    || round.criterionId !== step.criterionId || canonicalJson(round.intent) !== canonicalJson(step.intent)) return false
  const budget = await goalBudgetIn(tx, goal.budgetId, goal.id, Date.now())
  return !!budget && (budget.backgroundRemaining.calls ?? 0) > 0
}

export async function workGoalIn(tx: AsyncTx, request: { ticketId?: string | undefined; workItemId?: string | undefined; workBriefId?: string | undefined }) {
  let briefId = request.workBriefId
  if (request.ticketId) briefId = (await tx.get<{ workBriefId: string }>('work-ticket', request.ticketId))?.workBriefId
  if (!briefId && request.workItemId) briefId = (await tx.get<{ workBriefId: string }>('work-item', request.workItemId))?.workBriefId
  if (!briefId) return
  const brief = await tx.get<{ sourceHandoffId?: string }>('work-brief', briefId)
  return brief?.sourceHandoffId ? (await tx.get<{ goal?: GoalStep }>('main-source-handoff', brief.sourceHandoffId))?.goal : undefined
}

export async function assertGoalItemsIn(tx: AsyncTx, step: GoalStep, items: MainWorkIntent[]) {
  const intent = step.intent
  if (!await goalActiveIn(tx, step)) throw new CoreError('EXECUTION_PAUSED', 'This goal version is stopped or waiting.')
  if (items.length !== 1 || items[0]?.goal !== intent.goal || items[0].constraints !== intent.constraints
    || items[0].acceptanceCriteria !== intent.acceptanceCriteria || items[0].attachmentIds?.length
    || items[0].dependsOn?.length || items[0].ref) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Preserve the exact check authorized for this goal round.')
  }
}
