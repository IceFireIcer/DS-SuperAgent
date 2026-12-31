import { CoreError } from './model.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkIntent } from './work-delegation.js'

export interface GoalStep {
  goalId: string
  revision: number
  roundId: string
  criterionId: string
  intent: MainWorkIntent
}

export async function goalActiveIn(tx: AsyncTx, step: GoalStep) {
  const goal = await tx.get<{ instanceId: string; id: string; revision: number; status: string; roundId?: string }>('product-goal', step.goalId)
  return goal?.instanceId === tx.instanceId && goal.id === step.goalId && goal.revision === step.revision
    && goal.status === 'active' && goal.roundId === step.roundId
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
