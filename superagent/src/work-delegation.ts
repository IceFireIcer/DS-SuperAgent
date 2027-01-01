import type { ProductWorkspaces, WorkspaceSnapshot } from './product-workspaces.js'
import type { WorkerProfileRef, WorkerSelections } from './worker-profiles.js'
import { ContextEvidence } from './context-evidence.js'
import { linkAdjustment } from './result-adjustment.js'
import { routerHandoffThreshold } from './context-pressure-policy.js'
import { captureRouterCoordination, type RouterCoordination } from './router-handoff.js'
import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier, type DesktopSource, type PathGrant, type RecordKind, type Work } from './model.js'
import type { RoleConfigView } from './config.js'
import type { NativeSessions, NativeTool } from './native-sessions.js'
import type { AsyncTx, Storage } from './storage.js'
import type { Effect, EffectHandler, EffectResult, Effects } from './effects.js'
import type { InputDelivery, MainFollowUpAttachment, MainFollowUpAttachmentRequest, WorkInput, WorkOwnership } from './work-inputs.js'
import type { MainSourceHandoff } from './main-source.js'
import { completedMainUpdateReply, type MainMessage, type MainSessionLink } from './main-conversation.js'
import type { Assignment, ReadyReport, StopState } from './execution.js'
import type { Attention } from './attention.js'
import { isCurrentSourceEvent, type SourceEvent } from './source-events.js'
import { requesterForPolicy } from './source-ownership.js'
import { authorizedScheduleEvent, scheduleSourceEnabled } from './product-schedules.js'
import type { ContextCard, ContextRef, ContextRequest } from './context.js'
import { assertReferenceShape, type EnvironmentAssetReference } from './environment-assets.js'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { resolveProductAttachments } from './product-attachments.js'
import type { ExecutionTarget } from './execution-target.js'
import type { EnvironmentKind, EnvironmentLocation } from './environment.js'
import type { JointAccess } from './work-integration.js'
import { handoffDirectoryIn, handoffPairingIn, loadEnvironmentHandoff, type HandoffBlocker, type VisibleEnvironmentHandoffView } from './environment-handoff.js'
import type { HandoffCopyView } from './work-copy.js'
import type { ExecutionSelectionView } from './execution-target.js'
import { validateRequiredCapabilities, type CapabilityId } from './capability-locations.js'
import type { ProductViewAnswer, ProductViewCard } from './product-views.js'
import { normalizePathGrants } from './path-grants.js'
import { bindJointPlanIn, jointDeliveryBlockedIn } from './work-integration.js'
import { workPlanOptions, validateWorkPlanOptions, type WorkPlanOptions } from './work-plan-options.js'
import type { TemplatePlan } from './work-templates.js'
import { templateBudgetIn } from './usage-budgets.js'
import { assertGoalItemsIn } from './goal-scope.js'
import { planQuestionCurrentIn } from './work-plan-revisions.js'
import { dependencyState, planFields, planInstructions, planReferences, resolvePlanReferences, validatePlan,
  type PlanRequirement, type WorkDependency } from './work-dependencies.js'

export async function assertExpectedPairingIn(tx: AsyncTx, workspaces: Pick<ProductWorkspaces, 'assertPairingIn'> | undefined,
  { environmentId, expectedPairedAt, source, authorization }: Pick<MainWorkBrief, 'environmentId' | 'expectedPairedAt'>
    & { source?: { actorId: string }; authorization?: { actorId: string } }, assignment?: Assignment) {
  // Only an explicit handoff supersedes the original target, including for later generations.
  if (assignment?.environmentHandoffId) {
    const location = assignment.environment
    if (!location || location.kind === 'local' && assignment.expectedPairedAt !== undefined) {
      throw new CoreError('ENVIRONMENT_CHANGED', 'The handoff no longer has its original execution location.')
    }
    if (location.kind === 'local') {
      if (workspaces && !await handoffDirectoryIn(tx, location)) {
        throw new CoreError('ENVIRONMENT_DENIED', 'Restore the authorized handoff directory.')
      }
      return
    }
    const pairing = await handoffPairingIn(tx, location, source?.actorId ?? authorization?.actorId)
    if (!workspaces && assignment.expectedPairedAt === undefined && !pairing) return
    if (!pairing) throw new CoreError('ENVIRONMENT_DENIED', 'Restore the authorized handoff device and directory.')
    const handoff = assignment.expectedPairedAt === undefined ? await loadEnvironmentHandoff(tx, assignment.ticketId) : undefined
    const expected = assignment.expectedPairedAt ?? (handoff?.id === assignment.environmentHandoffId ? handoff.targetPairedAt : undefined)
    const at = handoff?.id === assignment.environmentHandoffId ? handoff.requestedAt : assignment.createdAt
    if (expected === undefined ? !Number.isSafeInteger(at) || pairing.pairedAt > at : pairing.pairedAt !== expected) {
      throw new CoreError('ENVIRONMENT_CHANGED', 'The handoff device was paired again. Review the current work location.')
    }
    return
  }
  if (expectedPairedAt === undefined && assignment?.expectedPairedAt === undefined) return
  if (assignment?.expectedPairedAt !== undefined && assignment.expectedPairedAt !== expectedPairedAt
    || assignment?.environment && (assignment.environment.kind !== 'remote' || assignment.environment.id !== environmentId)) {
    throw new CoreError('ENVIRONMENT_CHANGED', 'The Assignment no longer matches the selected remote device.')
  }
  if (!workspaces || !environmentId || expectedPairedAt === undefined || !Number.isSafeInteger(expectedPairedAt) || expectedPairedAt < 0) {
    throw new CoreError('ENVIRONMENT_DENIED', 'Remote device verification is unavailable.')
  }
  await workspaces.assertPairingIn(tx, environmentId, expectedPairedAt)
}

export interface MainWorkIntent {
  ref?: string
  dependsOn?: PlanRequirement[]
  goal: string
  constraints: string
  acceptanceCriteria: string
  attachmentIds?: string[]
}

export interface MainWorkAttachment {
  id: string
  asset: EnvironmentAssetReference
  image?: ImageAttachmentRef
}

export interface MainWorkBrief extends WorkPlanOptions {
  template?: Pick<TemplatePlan, 'id' | 'revision' | 'budget'>
  workerProfiles?: WorkerSelections
  id: string
  version: 1
  instanceId: string
  mainId: string
  mainSessionId: string
  routerSessionId: string
  mainMessageId: string
  originalUserText: string
  resources?: EnvironmentAssetReference[]
  images?: ImageAttachmentRef[]
  attachments?: MainWorkAttachment[]
  attachmentOwner?: { actorId: string; clientId?: string }
  authorization: { kind: 'authorized-main-actor'; sourceInstanceId: string; actorId: string }
  goal: string
  constraints: string
  acceptanceCriteria: string
  requestedItems?: MainWorkIntent[]
  sourceEventId?: string
  evidence: { kind: 'main-message'; id: string }
  workspace?: WorkspaceSnapshot
  environmentId?: string
  expectedPairedAt?: number
  pathGrants?: PathGrant[]
  target: ExecutionTarget
  capabilities?: CapabilityId[]
  configurationRevision: number
  sourceHandoffId?: string
  createdAt: number
}

export interface MainWorkReceipt {
  version: 1
  workBriefId: string
  workItemId?: string
  status: 'routing' | 'accepted' | 'rejected'
  ticketId?: string
  ticketIds?: string[]
  reason?: string
  nextStep: string
  createdAt: number
}

export interface MainWorkOutcome {
  version: 1
  workBriefId: string
  workItemId?: string
  ticketId: string
  status: 'success' | 'failed' | 'unknown' | 'waiting' | 'stopped' | 'blocked'
  summary: string
  evidence: string
  artifacts: { path: string; bytes: number; sha256: string; reference?: unknown }[]
  view?: ProductViewCard
  reportId?: string
  nextStep: string
  updatedAt: number
}

export type MainWorkStatus = MainWorkReceipt['status'] | MainWorkOutcome['status'] | 'pending' | 'running'
export interface MainWorkUpdate {
  version: 1
  id: string
  workBriefId: string
  workItemId?: string
  ticketId?: string
  status: MainWorkStatus
  owner: 'router' | 'worker' | 'user'
  summary: string
  needsDecision: boolean
  createdAt: number
}
export interface MainWorkNotification {
  mainId: string
  receipt: MainWorkReceipt
  update: MainWorkUpdate
  outcome?: MainWorkOutcome
  followUps?: MainWorkFollowUpView[]
}

type MainResultReply = { text: string } | { sessionId: string; messageId: string; digest: string }

async function isCurrentMainReport(tx: AsyncTx, ticketId: string, reportId: string, allowEnded = false, access?: JointAccess) {
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  const report = await tx.get<ReadyReport>('report', ticketId)
  const assignment = await tx.get<Assignment>('assignment', ticketId)
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  return ticket?.id === ticketId && ticket.instanceId === tx.instanceId && !ticket.constraint
    && (ticket.state === 'open' || allowEnded && ticket.state === 'ended')
    && report?.id === reportId && report.ticketId === ticketId && report.kind === 'ready' && report.directionVersion === ticket.directionVersion
    && assignment?.ticketId === ticketId && report.assignmentId === assignment.id
    && !!assignment.sessionId && report.sessionId === assignment.sessionId
    && intent?.ticketId === ticketId && intent.state === 'ready' && intent.reason === 'ready-report'
    && !(await dependencyState(tx, ticketId)).blocked
    && !await jointDeliveryBlockedIn(tx, ticketId, true, access)
}

/** Resolve only a completed Main reply for this exact current work result. */
export async function mainResultReply(tx: AsyncTx, ticketId: string, reportId: string, allowEnded = false, access?: JointAccess): Promise<MainResultReply | undefined> {
  const link = await tx.get<{ workBriefId: string; workItemId?: string; ticketId?: string }>('work-ticket', ticketId)
  if (!link || link.ticketId !== undefined && link.ticketId !== ticketId || !await isCurrentMainReport(tx, ticketId, reportId, allowEnded, access)) return undefined
  const brief = await tx.get<MainWorkBrief>('work-brief', link.workBriefId)
  const itemId = link.workItemId ?? link.workBriefId
  const update = await tx.get<MainWorkUpdate>('work-update-head', itemId)
  const notification = update && await tx.get<MainWorkNotification>('work-update', update.id)
  if (!brief || brief.id !== link.workBriefId || brief.instanceId !== tx.instanceId || !update || !notification
    || notification.mainId !== brief.mainId || notification.update.id !== update.id || update.status !== 'success'
    || notification.update.status !== 'success' || notification.receipt.status !== 'accepted'
    || notification.outcome?.status !== 'success' || notification.outcome.reportId !== reportId) return undefined
  for (const fact of [update, notification.update, notification.receipt, notification.outcome]) {
    if (fact.ticketId !== ticketId || fact.workBriefId !== brief.id || (fact.workItemId ?? fact.workBriefId) !== itemId) return undefined
  }
  return completedMainUpdateReply(tx, brief, update.id)
}
export interface MainWorkCardBrief extends MainWorkIntent {
  template?: NonNullable<MainWorkBrief['template']>
  workerProfile?: WorkerProfileRef
  id: string
  workItemId: string
  sourceEventId: string
  position: number
  mainMessageId: string
  sourceHandoffId?: string
  planned?: boolean
  requestedItems?: MainWorkIntent[]
  configurationRevision?: number
  workspace?: WorkspaceSnapshot
  environmentId?: string
  expectedPairedAt?: number
  pathGrants?: PathGrant[]
  target: ExecutionTarget
  capabilities?: CapabilityId[]
  directory?: string
  createdAt: number
}
export interface MainWorkCard {
  brief: MainWorkCardBrief
  planConflict?: Pick<MainWorkPlanConflict, 'id' | 'plannedFingerprint' | 'attemptedFingerprint'>
  reviewTarget?: { instanceId: string; mainId: string; conversationId: string }
  receipt: MainWorkReceipt | { status: 'missing'; workBriefId: string; workItemId: string; ticketId?: never; nextStep: string }
  status: MainWorkStatus
  update?: MainWorkUpdate
  outcome?: MainWorkOutcome
  followUps?: MainWorkFollowUpView[]
  control?: MainWorkControl
  executionLocation?: EnvironmentLocation | null
  executionSelection?: ExecutionSelectionView
  progress?: MainWorkProgress
}

export interface MainWorkProgress {
  resources?: import('./resource-coordination.js').ResourceView[]
  running: boolean
  reason: Work['intent']['reason']
  verification: 'evidence' | 'missing' | 'stale'
  report?: { id: string; assignmentId: string; directionVersion: number; createdAt: number }
  deliveries: { id: string; state: import('./deliveries.js').DeliveryState; sequence: number }[]
  deliveryPending: boolean
}

export interface MainWorkHandoff {
  workIndex: {
    workBriefId: string
    workItemId: string
    ticketId?: string
    goal: string
    constraints: string
    acceptanceCriteria: string
    status: MainWorkStatus
    evidenceRefs: ContextRef[]
  }[]
  evidenceRefs: ContextRef[]
}

export interface MainEvidenceRequest {
  workItemId: string
  ref: Omit<ContextRef, 'ticketId'>
  after?: string
  maxBytes?: number
}

export interface MainEvidenceCard extends ContextCard {
  factsBytes: number
  factsTruncated: boolean
}

export interface MainWorkRequest extends WorkPlanOptions {
  template?: NonNullable<MainWorkBrief['template']>
  workerProfiles?: WorkerSelections
  commandId: string
  mainId: string
  mainSessionId: string
  routerSessionId: string
  mainMessageId: string
  originalUserText: string
  resources?: EnvironmentAssetReference[]
  images?: ImageAttachmentRef[]
  attachments?: MainWorkAttachment[]
  attachmentClientId?: string
  items?: MainWorkIntent[]
  goal?: string
  constraints?: string
  acceptanceCriteria?: string
  configurationRevision: number
  workspace?: WorkspaceSnapshot
  environmentId?: string
  expectedPairedAt?: number
  pathGrants?: PathGrant[]
  target?: ExecutionTarget
  capabilities?: CapabilityId[]
  sourceHandoffId?: string
}

export interface MainWorkFollowUpRequest {
  commandId: string
  mainId: string
  mainSessionId: string
  mainMessageId: string
  originalUserText: string
  workItemId: string
  text: string
  reason?: string
  pathGrants?: PathGrant[]
}

export interface MainWorkFollowUp {
  id: string
  version: 1
  instanceId: string
  commandId: string
  authorization: { kind: 'authorized-main-actor'; sourceInstanceId: string; actorId: string }
  mainId: string
  mainSessionId: string
  originalUserText: string
  workBriefId: string
  workItemId: string
  originalSourceEventId: string
  ticketId: string
  text: string
  reason: string
  source: { kind: 'main-message'; id: string }
  routing: 'direct-to-original'
  directionVersion: number
  pathGrants?: PathGrant[]
  attachment: 'attached' | 'waiting' | 'stopped'
  inputId?: string
  ownershipId?: string
  blockedReason?: string
  createdAt: number
}

export type MainWorkFollowUpStatus = 'queued' | 'delivering' | 'persisted' | 'ready' | 'waiting' | 'handed-back' | 'stopped' | 'expired'

export interface MainWorkFollowUpView extends MainWorkFollowUp {
  status: MainWorkFollowUpStatus
  persisted: boolean
  adopted: boolean
  delivery?: InputDelivery
  ownership?: WorkOwnership
  displayReason?: string
}

export interface MainWorkItem extends MainWorkIntent {
  dependencies?: WorkDependency[]
  id: string
  version: 1
  workBriefId: string
  sourceEventId: string
  position: number
  createdAt: number
}

export interface MainWorkSplit {
  revision?: number
  id: string
  version: 1
  workBriefId: string
  sourceEventId: string
  fingerprint: string
  itemIds: string[]
  createdAt: number
}

export interface MainWorkPlanConflict {
  id: string
  version: 1
  workBriefId: string
  sourceEventId: string
  plannedFingerprint: string
  attemptedFingerprint: string
  attemptedItems: MainWorkIntent[]
  message: string
  createdAt: number
}

export interface MainWorkPlanItem extends MainWorkItem {
  receipt: MainWorkReceipt
  status: MainWorkReceipt['status']
  ticketId?: string
}

export interface MainWorkPlan {
  revision: number
  workBriefId: string
  sourceEventId: string
  status: MainWorkReceipt['status'] | 'partial'
  items: MainWorkPlanItem[]
  conflict?: MainWorkPlanConflict
}

interface WorkRouterTurn {
  version: 1
  id: string
  messageId?: string
  workBriefId: string
  routerSessionId: string
  sessionId: string
  generation: number
  phase: 'route' | 'update'
  status: 'pending' | 'completed' | 'failed'
  sourceFactId?: string
  acknowledgedAt?: number
  configurationRevision: number
  contextWindowTokens?: number
  startSeq?: number
  endSeq?: number
  stepCount?: number
  endReason?: string
  handoffReason?: WorkRouterHandoff['reason']
  budget: number
  errorCode?: string
  createdAt: number
  updatedAt: number
}

export interface WorkRouterSessionState {
  version: 1
  routerSessionId: string
  sessionId: string
  generation: number
  pendingHandoffId?: string
  handoffContextId?: string
  updatedAt: number
}

export interface WorkRouterHandoff {
  version: 1
  id: string
  routerSessionId: string
  fromSessionId: string
  sessionId: string
  fromGeneration: number
  generation: number
  reason: 'CONTEXT_WINDOW' | 'MAX_TOKENS'
  phase: 'prepared' | 'active'
  consumedThroughSeq?: number
  sourceTurnId: string
  coordination?: RouterCoordination[]
  context: string
  createdAt: number
  updatedAt: number
}

export interface WorkRouterBinding {
  routerSessionId: string
  sessionId: string
  generation: number
  workBriefId?: string
  handoff?: WorkRouterHandoff
}

export function routerEvidence(storage: Storage, instanceId: string, binding: WorkRouterBinding) {
  return new ContextEvidence(storage, instanceId).bind({ role: 'router', sessionId: binding.sessionId,
    generation: binding.generation }, async tx => {
    const state = await tx.get<WorkRouterSessionState>('work-router-state', binding.routerSessionId)
    return state?.sessionId === binding.sessionId && state.generation === binding.generation && !state.pendingHandoffId
  })
}

export interface MainAttentionAnswerFact {
  version: 1
  id: string
  instanceId: string
  ticketId: string
  workBriefId: string
  workItemId: string
  attentionId: string
  attentionVersion: number
  assignmentId: string
  sessionId: string
  commandId: string
  actorId: string
  answer: string
  inputId: string
  answeredAt: number
}

export interface MainWorkTicketSnapshot {
  ticketId: string
  status: Work['intent']['state'] | 'unknown' | 'waiting-human' | 'stopping' | 'stopped'
  reason: Work['intent']['reason']
  lifecycle: Work['ticket']['state']
  setupCode?: string
  executionLocation?: EnvironmentLocation | null
  executionSelection?: ExecutionSelectionView
  report?: { id: string; result: string; evidence: string; artifacts: MainWorkOutcome['artifacts']; view?: ProductViewCard }
  control?: MainWorkControl
  progress?: MainWorkProgress
}

export interface MainWorkControl {
  workItemId: string
  ticketId: string
  ticketVersion: number
  permissions: { actorId: string; canStop: boolean; canResume: boolean; canRetry: boolean; canAnswer: boolean; canHandoff: boolean }
  assignment?: { id: string; generation: string; sessionId: string; state: 'pending' | 'running' | 'stopping' | 'ended'
    createdAt?: number; revision?: number
    environment?: EnvironmentLocation }
  handoff?: MainWorkHandoffProjection
  attention?: {
    id: string
    version: number
    status: 'waiting' | 'answered' | 'superseded'
    question: string
    profileReview?: import('./attention.js').QuestionContext['profileReview']
    localOnly?: true
    connectorRequest?: import('./attention.js').QuestionContext['connectorRequest']
    options: string[]
    freeText: boolean
    directionVersion?: number
    reason?: string
    impact?: string
    evidence?: string
    read?: boolean
    unavailable?: 'direction' | 'assignment' | 'expired' | 'permission'
    assignmentId: string
    sessionId: string
    answeredAt?: number
    answeredBy?: string
    answerText?: string
    view?: ProductViewCard
    answerView?: ProductViewAnswer
  }
  stop?: {
    id: string
    state: 'stopping' | 'stopped'
    requestedAt: number
    requestedBy: string
    reason: string
    pendingDeviceConfirmation: boolean
    cancellationConfirmedAt?: number
    resumedAt?: number
  }
}

export interface MainWorkHandoffProjection {
  status: string
  owner: 'worker' | 'operator' | 'human' | 'host'
  nextStep: 'prepare' | 'synchronize' | 'verify' | 'handoff' | 'reconcile' | 'continue' | 'resolve'
  blockers: HandoffBlocker[]
  targets: EnvironmentLocation[]
  copy?: HandoffCopyView
  record?: VisibleEnvironmentHandoffView
}

export interface WorkDelegationOptions {
  jointAccess?: JointAccess
  storage: Storage
  instanceId: string
  source: DesktopSource
  sessions: NativeSessions
  effects: Effects
  environmentId: string
  defaultEnvironmentId?: (transaction: AsyncTx) => Promise<string | undefined>
  environmentRoot?: (environmentId: string) => string | undefined
  environmentKind?: (environmentId: string) => EnvironmentKind | undefined
  validateBaselineIn?: (transaction: AsyncTx, baselineId: string, environmentId?: string) => Promise<unknown>
  workspaces?: () => ProductWorkspaces | undefined
  now?: () => number
  createTicket(brief: MainWorkBrief, item: MainWorkItem, binding?: WorkRouterBinding): Promise<{ ticketId: string }>
  readTicket(ticketId: string): Promise<MainWorkTicketSnapshot>
  routerMemory?(binding: WorkRouterBinding, workBriefId: string): NativeTool[]
  routerProfile(brief?: MainWorkBrief, phase?: import('./router-capabilities.js').RouterCapabilityPhase,
    binding?: WorkRouterBinding, ticketId?: string, workItemId?: string): Promise<RoleConfigView & {
      injectedSkills?: readonly string[]; revalidate?: () => Promise<void>; revalidateIn?: (tx: AsyncTx) => Promise<void>
    }>
  recordRouterUse(sessionId: string, config: RoleConfigView): Promise<void>
  notifyMain(notification: MainWorkNotification, signal: AbortSignal, isCurrent: (transaction?: AsyncTx) => Promise<boolean>): Promise<void>
  notifyMainSource(handoff: MainSourceHandoff, signal: AbortSignal): Promise<void>
  authorizeImSource?(tx: AsyncTx, event: SourceEvent): Promise<boolean>
  applyFollowUp(tx: AsyncTx, request: MainFollowUpAttachmentRequest): Promise<MainFollowUpAttachment>
  readContext(request: ContextRequest): Promise<ContextCard>
}

const commandKey = (source: DesktopSource, commandId: string) => createHash('sha256')
  .update(canonicalJson([source.sourceInstanceId, source.actorId, commandId])).digest('hex')
const followUpPrefix = (workItemId: string) => JSON.stringify(['work-follow-up', workItemId])
const followUpKey = (workItemId: string, followUpId: string) => `${followUpPrefix(workItemId)}:${createHash('sha256').update(followUpId).digest('hex')}`
const followUpCardStatus: Record<MainWorkFollowUpStatus, MainWorkStatus> = {
  queued: 'pending', delivering: 'running', persisted: 'running', ready: 'success',
  waiting: 'waiting', 'handed-back': 'waiting', stopped: 'stopped', expired: 'unknown',
}
const routerStepBudget = 8
const routerHandoffContextBytes = 24_576

export async function clearRouterHandoffContext(storage: Storage, instanceId: string, binding?: WorkRouterBinding,
  now: () => number = Date.now) {
  const handoff = binding?.handoff
  if (!binding || !handoff) return
  await storage.transaction(instanceId, async transaction => {
    const state = await transaction.get<WorkRouterSessionState>('work-router-state', binding.routerSessionId)
    if (state?.sessionId !== binding.sessionId || state.generation !== binding.generation
      || state.handoffContextId !== handoff.id) return
    const { handoffContextId: _handoffContextId, ...current } = state
    await transaction.replace('work-router-state', binding.routerSessionId, { ...current, updatedAt: now() })
  })
}

function handoffText(value: string) {
  return JSON.stringify(value)
}

function boundedText(value: unknown, label: string, maximum: number) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > maximum) {
    throw new CoreError('INVALID_INPUT', `${label} must be nonempty and at most ${maximum} bytes.`)
  }
  return value.trim()
}

function workIntents(items: unknown, label = 'Each work item', hasAttachments = false, preserveOrder = false): MainWorkIntent[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > 4) throw new CoreError('INVALID_INPUT', 'A work plan needs between one and four independent work items.')
  const normalized = items.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some(key => !['goal', 'constraints', 'acceptanceCriteria', 'attachmentIds', 'ref', 'dependsOn'].includes(key))) {
      throw new CoreError('INVALID_INPUT', label + ' contains unsupported fields.')
    }
    const value = item as Record<string, unknown>
    const ids = value.attachmentIds
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 10 || new Set(ids).size !== ids.length
      || ids.some(id => typeof id !== 'string'))) throw new CoreError('INVALID_INPUT', 'Select at most ten distinct attachment IDs per work item.')
    if (Array.isArray(ids)) for (const id of ids) identifier(id, 'attachmentId')
    return {
      goal: boundedText(value.goal, `Work item ${index + 1} goal`, 4096),
      constraints: boundedText(value.constraints, `Work item ${index + 1} constraints`, 4096),
      acceptanceCriteria: boundedText(value.acceptanceCriteria, `Work item ${index + 1} acceptance criteria`, 4096),
      ...(Array.isArray(ids) && (hasAttachments || ids.length) ? { attachmentIds: [...ids].sort() } : {}),
      ...planReferences(value),
    }
  })
  validatePlan(normalized)
  const exact = new Set(normalized.map(item => canonicalJson(item)))
  if (exact.size !== normalized.length) throw new CoreError('INVALID_INPUT', 'A work plan cannot contain duplicate work items.')
  // Explicit Worker selections belong to the positions presented by Main.
  if (preserveOrder) return normalized
  return normalized.sort((left, right) => {
    const leftKey = canonicalJson(left)
    const rightKey = canonicalJson(right)
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
  })
}

function requestIntents(request: MainWorkRequest) {
  if (request.items !== undefined) return workIntents(request.items, 'Each work item', !!request.attachments?.length, !!request.workerProfiles || !!request.template)
  return workIntents([{ goal: request.goal, constraints: request.constraints, acceptanceCriteria: request.acceptanceCriteria }])
}

export class WorkDelegation {
  private readonly now: () => number

  constructor(private readonly options: WorkDelegationOptions) { this.now = options.now ?? Date.now }

  private async routerBinding(routerSessionId: string, workBriefId?: string): Promise<WorkRouterBinding> {
    let state = await commandTransaction(this.options.storage, this.options.instanceId, async transaction => {
      const existing = await transaction.get<WorkRouterSessionState>('work-router-state', routerSessionId)
      if (existing) return existing
      const initial: WorkRouterSessionState = { version: 1, routerSessionId, sessionId: routerSessionId, generation: 0, updatedAt: this.now() }
      await transaction.insert('work-router-state', routerSessionId, initial)
      return initial
    })
    if (state.pendingHandoffId) {
      state = await this.activateRouterHandoff(routerSessionId, state.pendingHandoffId)
    }
    const handoff = state.handoffContextId
      ? await this.options.storage.transaction(this.options.instanceId,
        transaction => transaction.get<WorkRouterHandoff>('work-router-handoff', state.handoffContextId!))
      : undefined
    if (state.handoffContextId && (!handoff || handoff.sessionId !== state.sessionId || handoff.generation !== state.generation)) {
      throw new CoreError('INCOMPLETE_STATE', 'The active Router generation is missing its durable handoff checkpoint.')
    }
    return { routerSessionId, sessionId: state.sessionId, generation: state.generation,
      ...(workBriefId ? { workBriefId } : {}), ...(handoff ? { handoff } : {}) }
  }

  async recordExecutionRouterTurn(workBriefId: string, binding: WorkRouterBinding, messageId: string,
    result: Awaited<ReturnType<NativeSessions['run']>>, config: RoleConfigView,
    status: 'completed' | 'failed' = 'completed', error?: unknown) {
    const brief = await this.options.storage.transaction(this.options.instanceId,
      transaction => transaction.get<MainWorkBrief>('work-brief', workBriefId))
    if (!brief || brief.routerSessionId !== binding.routerSessionId) {
      throw new CoreError('INCOMPLETE_STATE', 'The Router notice has no matching logical WorkBrief.')
    }
    const prior = await this.latestRouterTurn(workBriefId, 'update')
    if (result.turnStartSeq !== undefined && result.turnEndSeq !== undefined) {
      if (prior?.sessionId === binding.sessionId && prior.generation === binding.generation
        && prior.startSeq === result.turnStartSeq && prior.endSeq === result.turnEndSeq) return
    }
    const attempt = prior?.status === 'pending' && prior.sessionId === binding.sessionId
      && prior.generation === binding.generation && prior.messageId === messageId
      ? prior : await this.startRouterTurn(brief, 'update', config.revision, binding, undefined, messageId, config.roles.router)
    const reason = await this.routerHandoffReason(result, config.roles.router, attempt.contextWindowTokens)
    await this.finishRouterTurn(attempt, { ...result, status, ...(reason ? { handoffReason: reason } : {}), ...(error ? { error } : {}) })
    if (reason) await this.rotateRouter(brief, binding, attempt, reason)
  }

  async recoverContextHandoffs() {
    const { states, turns } = await this.options.storage.transaction(this.options.instanceId, async transaction => {
      const states: WorkRouterSessionState[] = []
      let cursor: string | undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page: { items: { id: string; value: WorkRouterSessionState }[]; cursor?: string } = await transaction.scan<WorkRouterSessionState>(
          'work-router-state', { limit: 100, ...(cursor ? { after: cursor } : {}) })
        states.push(...page.items.map(item => item.value))
        if (!page.cursor) break
        cursor = page.cursor
        if (pageCount === 9) throw new CoreError('ROUTER_HANDOFF_BUDGET', 'Router state recovery exceeds its 1000-owner budget.')
      }
      const turns: WorkRouterTurn[] = []
      cursor = undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page: { items: { id: string; value: WorkRouterTurn }[]; cursor?: string } = await transaction.scan<WorkRouterTurn>(
          'work-router-turn', { limit: 100, ...(cursor ? { after: cursor } : {}) })
        turns.push(...page.items.map(item => item.value))
        if (!page.cursor) break
        cursor = page.cursor
        if (pageCount === 9) throw new CoreError('ROUTER_HANDOFF_BUDGET', 'Router turn recovery exceeds its 1000-record budget.')
      }
      return { states, turns }
    })
    for (const state of states) {
      if (state.pendingHandoffId) {
        await this.activateRouterHandoff(state.routerSessionId, state.pendingHandoffId)
        continue
      }
      const stateTurns = turns.filter(candidate => candidate.routerSessionId === state.routerSessionId
        && candidate.generation === state.generation && candidate.sessionId === state.sessionId)
        .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id))
      let turn = stateTurns.find(candidate => candidate.handoffReason)
      let reason = turn?.handoffReason
      if (!turn) {
        turn = stateTurns.find(candidate => candidate.status === 'pending')
        if (turn) {
          const result = await this.persistedRouterTurnResult(turn)
          if (result) {
            const config = await this.options.routerProfile()
            reason = await this.routerHandoffReason(result, config.roles.router, turn.contextWindowTokens)
            await this.finishRouterTurn(turn, { ...result, status: 'completed', ...(reason ? { handoffReason: reason } : {}) })
          }
        }
      }
      if (!turn || !reason) continue
      const brief = await this.options.storage.transaction(this.options.instanceId,
        transaction => transaction.get<MainWorkBrief>('work-brief', turn.workBriefId))
      if (!brief) throw new CoreError('INCOMPLETE_STATE', 'A Router handoff turn is missing its durable WorkBrief.')
      await this.rotateRouter(brief, { routerSessionId: state.routerSessionId, sessionId: state.sessionId,
        generation: state.generation, workBriefId: brief.id }, turn, reason)
    }
  }

  private async persistedRouterTurnResult(turn: WorkRouterTurn): Promise<Awaited<ReturnType<NativeSessions['run']>> | undefined> {
    if (!turn.messageId) return undefined
    const events = await this.options.sessions.readSessionEvents(turn.sessionId)
    if (!events) return undefined
    const messageIndex = events.findIndex(event => event.type === 'user/message'
      && (event.data as { id?: string }).id === turn.messageId)
    if (messageIndex < 0) return undefined
    let endIndex = -1
    for (let index = messageIndex + 1; index < events.length; index++) {
      if (events[index]!.type === 'user/message') return undefined
      if (events[index]!.type === 'turn/end') {
        endIndex = index
        break
      }
    }
    if (endIndex < 0) return undefined
    const turnEvents = events.slice(messageIndex, endIndex + 1)
    const startSeq = Number((turnEvents[0] as { seq?: unknown } | undefined)?.seq)
    const endSeq = Number((turnEvents.at(-1) as { seq?: unknown } | undefined)?.seq)
    return { sessionId: turn.sessionId, status: 'completed', events: turnEvents,
      ...(Number.isSafeInteger(startSeq) ? { turnStartSeq: startSeq } : {}),
      ...(Number.isSafeInteger(endSeq) ? { turnEndSeq: endSeq } : {}), stepCount: turn.stepCount ?? 0 }
  }

  private async activateRouterHandoff(routerSessionId: string, handoffId: string) {
    return commandTransaction(this.options.storage, this.options.instanceId, async transaction => {
      const state = await transaction.get<WorkRouterSessionState>('work-router-state', routerSessionId)
      const handoff = await transaction.get<WorkRouterHandoff>('work-router-handoff', handoffId)
      if (!state || !handoff || handoff.routerSessionId !== routerSessionId) {
        throw new CoreError('INCOMPLETE_STATE', 'The prepared Router handoff is missing its durable owner or checkpoint.')
      }
      if (state.sessionId === handoff.sessionId && state.generation === handoff.generation) {
        if (handoff.phase === 'active' && state.handoffContextId === handoff.id) return state
        const { pendingHandoffId: _pending, ...current } = state
        const active: WorkRouterSessionState = { ...current, handoffContextId: handoff.id, updatedAt: this.now() }
        await transaction.replace('work-router-state', routerSessionId, active)
        await transaction.replace('work-router-handoff', handoff.id, { ...handoff, phase: 'active', updatedAt: this.now() })
        return active
      }
      if (state.pendingHandoffId !== handoff.id || state.sessionId !== handoff.fromSessionId
        || state.generation !== handoff.fromGeneration) {
        throw new CoreError('STALE_ROUTER', 'A prepared Router handoff no longer owns the current logical generation.')
      }
      const { pendingHandoffId: _pending, ...current } = state
      const next: WorkRouterSessionState = { ...current, sessionId: handoff.sessionId, generation: handoff.generation,
        handoffContextId: handoff.id, updatedAt: this.now() }
      await transaction.replace('work-router-state', routerSessionId, next)
      await transaction.replace('work-router-handoff', handoff.id, { ...handoff, phase: 'active', updatedAt: this.now() })
      return next
    })
  }

  private async rotateRouter(brief: MainWorkBrief, binding: WorkRouterBinding, turn: WorkRouterTurn,
    reason: WorkRouterHandoff['reason']): Promise<WorkRouterHandoff | undefined> {
    const handoffId = `${JSON.stringify(['work-router-handoff', binding.routerSessionId])}:${String(binding.generation + 1).padStart(10, '0')}`
    const handoff = await commandTransaction(this.options.storage, this.options.instanceId, async transaction => {
      const state = await transaction.get<WorkRouterSessionState>('work-router-state', binding.routerSessionId)
      if (!state || state.sessionId !== binding.sessionId || state.generation !== binding.generation) return undefined
      if (state.pendingHandoffId) {
        const pending = await transaction.get<WorkRouterHandoff>('work-router-handoff', state.pendingHandoffId)
        if (!pending || pending.fromSessionId !== state.sessionId || pending.fromGeneration !== state.generation) {
          throw new CoreError('INCOMPLETE_STATE', 'The pending Router handoff no longer matches its owner generation.')
        }
        return pending
      }
      const prior = await transaction.get<WorkRouterHandoff>('work-router-handoff', handoffId)
      if (prior) {
        await transaction.replace('work-router-state', binding.routerSessionId, { ...state, pendingHandoffId: prior.id, updatedAt: this.now() })
        return prior
      }
      const context = await this.routerHandoffContext(transaction, brief.routerSessionId, {
        fromSessionId: binding.sessionId, fromGeneration: binding.generation, generation: binding.generation + 1,
        reason, ...(turn.endSeq === undefined ? {} : { sourceSeq: turn.endSeq }), sourceTurnId: turn.id,
      })
      const prepared: WorkRouterHandoff = { version: 1, id: handoffId, routerSessionId: binding.routerSessionId,
        fromSessionId: binding.sessionId, sessionId: `router-${randomUUID()}`, fromGeneration: binding.generation,
        generation: binding.generation + 1, reason, phase: 'prepared', ...(turn.endSeq === undefined ? {} : { consumedThroughSeq: turn.endSeq }),
        sourceTurnId: turn.id, context, coordination: await captureRouterCoordination(transaction, brief.routerSessionId),
        createdAt: this.now(), updatedAt: this.now() }
      await transaction.insert('work-router-handoff', prepared.id, prepared)
      await transaction.replace('work-router-state', binding.routerSessionId, { ...state, pendingHandoffId: prepared.id, updatedAt: this.now() })
      return prepared
    })
    if (!handoff) return undefined
    await this.activateRouterHandoff(binding.routerSessionId, handoff.id)
    return handoff
  }

  private async scanRouterHandoffRecords<T>(transaction: AsyncTx, kind: RecordKind, label: string) {
    const records: T[] = []
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<T>(kind, { limit: 100, ...(cursor ? { after: cursor } : {}) })
      records.push(...page.items.map(item => item.value))
      if (!page.cursor) return records
      cursor = page.cursor
      if (pageCount === 9) throw new CoreError('ROUTER_HANDOFF_BUDGET', `${label} exceeds its 1000-record handoff budget.`)
    }
    return records
  }

  private async routerHandoffBriefLines(transaction: AsyncTx, brief: MainWorkBrief, briefAnswers: MainAttentionAnswerFact[],
    acknowledgedFacts: Set<string>) {
    const receipt = await transaction.get<MainWorkReceipt>('work-receipt', brief.id)
    const split = await transaction.get<MainWorkSplit>('work-split', brief.id)
    const lines = [
      `WorkBrief ${brief.id}; Main ${brief.mainId}; Main Session ${brief.mainSessionId}; message ${brief.mainMessageId}; source ${brief.sourceEventId ?? brief.evidence.id}.`,
      `Authorization: ${brief.authorization.sourceInstanceId}/${brief.authorization.actorId}; target ${brief.target}; Environment ${brief.environmentId ?? 'default'}; capabilities ${(brief.capabilities ?? []).join(', ') || 'none'}; path grants ${canonicalJson(brief.pathGrants ?? [])}.`,
      `Goal: ${handoffText(brief.goal)}; constraints: ${handoffText(brief.constraints)}; acceptance: ${handoffText(brief.acceptanceCriteria)}.`,
      `Receipt: ${receipt?.status ?? 'missing'}; plan item order and stable IDs follow.`,
    ]
    let active = receipt?.status === 'routing' || !split || briefAnswers.some(fact => !acknowledgedFacts.has(fact.id))
    lines.push(...briefAnswers.map(fact => `  Attention answer fact ${fact.id} for ${fact.attentionId} v${fact.attentionVersion}; ${acknowledgedFacts.has(fact.id) ? 'consumed' : 'pending'}; answer ${handoffText(fact.answer)}.`))
    for (const [position, itemId] of (split?.itemIds ?? []).entries()) {
      const item = await transaction.get<MainWorkItem>('work-item', itemId)
      const itemReceipt = await transaction.get<MainWorkReceipt>('work-receipt', itemId)
      const ticketIndex = await transaction.get<{ ticketId: string }>('work-item-ticket', itemId)
      const ticketId = itemReceipt?.ticketId ?? ticketIndex?.ticketId
      const ticket = ticketId ? await transaction.get<Work['ticket']>('ticket', ticketId) : undefined
      const intent = ticketId ? await transaction.get<Work['intent']>('intent', ticketId) : undefined
      const mandate = ticket ? await transaction.get<Work['mandate']>('mandate', ticket.mandateId) : undefined
      const assignment = ticketId ? await transaction.get<Assignment>('assignment', ticketId) : undefined
      const report = ticketId ? await transaction.get<ReadyReport>('report', ticketId) : undefined
      const outcome = await transaction.get<{ status?: string; summary?: string; evidence?: string; updatedAt?: number }>('work-outcome', itemId)
      const updateHead = await transaction.get<{ id: string }>('work-update-head', itemId)
      const update = updateHead ? await transaction.get<MainWorkUpdate>('work-update', updateHead.id) : undefined
      const attentionHead = ticketId ? await transaction.get<{ attentionId: string }>('attention-head', JSON.stringify(['attention-head', ticketId])) : undefined
      const attention = attentionHead ? await transaction.get<Attention>('attention', attentionHead.attentionId) : undefined
      const stopHead = ticketId ? await transaction.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId])) : undefined
      const stop = stopHead ? await transaction.get<StopState>('stop-state', stopHead.stopId) : undefined
      const itemActive = itemReceipt?.status === 'routing' || intent?.state === 'pending' || intent?.state === 'running'
        || attention?.status === 'waiting' || stop?.state === 'stopping' || report !== undefined && update === undefined
      active ||= itemActive
      lines.push(`  Ordered plan item ${position + 1}: ${itemId}; goal ${handoffText(item?.goal ?? 'missing')}; constraints ${handoffText(item?.constraints ?? 'missing')}; acceptance ${handoffText(item?.acceptanceCriteria ?? 'missing')}; receipt ${itemReceipt?.status ?? 'missing'}; Ticket ${ticketId ?? 'not established'}.`)
      if (ticketId) {
        lines.push(`    Mandate ${ticket?.mandateId ?? 'missing'} with scope ${handoffText(mandate?.scope ?? 'missing')}; execution ${assignment?.state ?? intent?.reason ?? 'pending'}; Assignment ${assignment?.id ?? 'none'} generation ${assignment?.generation ?? 'none'} Session ${assignment?.sessionId ?? 'none'}; Environment ${assignment?.environment?.id ?? brief.environmentId ?? 'default'}.`)
        if (attention) lines.push(`    Attention ${attention.id} v${attention.sequence} ${attention.status}; question ${handoffText(attention.question)}; answer ${handoffText(attention.answerText ?? 'unanswered')}.`)
        if (stop) lines.push(`    Stop ${stop.id} ${stop.state}; reason ${handoffText(stop.reason)}; confirmed ${stop.cancellationConfirmedAt ?? 'pending'}.`)
        if (intent?.failure) lines.push(`    Failure ${intent.failure.code ?? 'unknown'}: ${handoffText(intent.failure.message)}; Assignment ${intent.failure.assignmentId}.`)
        if (report) lines.push(`    Report ${report.id} ${report.kind}; result ${handoffText(report.result)}; evidence ${handoffText(report.evidence)}; artifacts ${canonicalJson(report.artifacts.map(artifact => artifact.path))}; Main update ${update?.id ?? 'not yet consumed'}.`)
        else if (outcome) lines.push(`    Outcome ${outcome.status ?? 'unknown'}: ${handoffText(outcome.summary ?? '')}; evidence ${handoffText(outcome.evidence ?? '')}; updated ${outcome.updatedAt ?? 'unknown'}; Main update ${update?.id ?? 'not yet consumed'}.`)
      }
    }
    return { active, lines }
  }

  private async routerHandoffContext(transaction: AsyncTx, routerSessionId: string, metadata: {
    fromSessionId: string; fromGeneration: number; generation: number; reason: WorkRouterHandoff['reason'];
    sourceSeq?: number; sourceTurnId: string
  }) {
    const briefs = (await this.scanRouterHandoffRecords<MainWorkBrief>(transaction, 'work-brief', 'The logical Router work index'))
      .filter(brief => brief.routerSessionId === routerSessionId)
    const workBriefIds = new Set(briefs.map(brief => brief.id))
    const turns = (await this.scanRouterHandoffRecords<WorkRouterTurn>(transaction, 'work-router-turn', 'Router consumption history'))
      .filter(turn => turn.routerSessionId === routerSessionId || !turn.routerSessionId && workBriefIds.has(turn.workBriefId))
    const acknowledgedFacts = new Set(turns.filter(turn => turn.sourceFactId && turn.acknowledgedAt !== undefined)
      .map(turn => turn.sourceFactId!))
    const answerFacts = (await this.scanRouterHandoffRecords<MainAttentionAnswerFact>(transaction, 'work-attention-answer', 'Router answer facts'))
      .filter(fact => workBriefIds.has(fact.workBriefId))
    const detailed: { active: boolean; createdAt: number; lines: string[] }[] = []
    for (const brief of briefs.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))) {
      const briefAnswers = answerFacts.filter(fact => fact.workBriefId === brief.id)
      const entry = await this.routerHandoffBriefLines(transaction, brief, briefAnswers, acknowledgedFacts)
      detailed.push({ ...entry, createdAt: brief.createdAt })
    }
    const activeEntries = detailed.filter(entry => entry.active)
    const completedEntries = detailed.filter(entry => !entry.active)
    const historicalEntries = completedEntries.slice(-20)
    const requiredLines = [
      `Router context handoff from generation ${metadata.fromGeneration} to ${metadata.generation}.`,
      `Logical Router ${routerSessionId}; predecessor Session ${metadata.fromSessionId}; reason ${metadata.reason}.`,
      `Consumption cursor: turn ${metadata.sourceTurnId}; Session sequence ${metadata.sourceSeq ?? 'not reported'}. Original Session histories and Engine records remain addressable; this is a bounded checkpoint, not copied history.`,
      'Keep accepted targets, explicit dependencies, authority, constraints, Assignments, questions, stops, failures, evidence and Main delivery state unchanged. List order is for display only.',
      ...activeEntries.flatMap(entry => entry.lines),
    ]
    let context = ''
    for (const line of requiredLines) {
      const next = `${context}${context ? '\n' : ''}${line}`
      if (Buffer.byteLength(next) > routerHandoffContextBytes) {
        throw new CoreError('ROUTER_HANDOFF_BUDGET', 'The active Router checkpoint exceeds its 24 KiB handoff budget.')
      }
      context = next
    }
    if (historicalEntries.length) {
      const references = `Completed work references (latest ${historicalEntries.length} of ${completedEntries.length}): ${historicalEntries.map(entry =>
        entry.lines[0]!.replace(/^WorkBrief /u, '')).join(' | ')}`
      const next = `${context}\n${references}`
      if (Buffer.byteLength(next) <= routerHandoffContextBytes) context = next
    }
    if (completedEntries.length > historicalEntries.length) {
      const note = `Additional completed work remains addressable in the durable Engine index (${completedEntries.length - historicalEntries.length} older references).`
      if (Buffer.byteLength(`${context}\n${note}`) <= routerHandoffContextBytes) context += `\n${note}`
    }
    return context
  }

  private async assertRouterGeneration(transaction: AsyncTx, binding: WorkRouterBinding) {
    const state = await transaction.get<WorkRouterSessionState>('work-router-state', binding.routerSessionId)
    if (!state || state.sessionId !== binding.sessionId || state.generation !== binding.generation || state.pendingHandoffId) {
      throw new CoreError('STALE_ROUTER', 'This Router generation no longer has scheduling authority.')
    }
  }

  private async routerInputConsumed(workBriefId: string, factId: string) {
    const prefix = `${JSON.stringify(['work-router-turn', workBriefId])}:`
    return this.options.storage.transaction(this.options.instanceId, async transaction => {
      let cursor: string | undefined = prefix.slice(0, -1)
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page: { items: { id: string; value: WorkRouterTurn }[]; cursor?: string } = await transaction.scan<WorkRouterTurn>(
          'work-router-turn', { limit: 100, ...(cursor ? { after: cursor } : {}) })
        for (const item of page.items) {
          if (!item.id.startsWith(prefix)) return false
          if (item.value.sourceFactId === factId && item.value.acknowledgedAt !== undefined) return true
        }
        if (!page.cursor) return false
        cursor = page.cursor
        if (pageCount === 9) throw new CoreError('ROUTER_BUDGET', 'The Router input consumption scan exceeded its 1000-turn budget.')
      }
      return false
    })
  }

  private async acknowledgeRouterInput(turn: WorkRouterTurn, factId: string, revalidateIn?: (tx: AsyncTx) => Promise<void>) {
    await this.options.storage.transaction(this.options.instanceId, async transaction => {
      await revalidateIn?.(transaction)
      const brief = await transaction.get<MainWorkBrief>('work-brief', turn.workBriefId)
      if (!brief) throw new CoreError('INCOMPLETE_STATE', 'The Router answer owner brief is missing.')
      await this.assertRouterGeneration(transaction, { routerSessionId: brief.routerSessionId,
        sessionId: turn.sessionId, generation: turn.generation })
      const current = await transaction.get<WorkRouterTurn>('work-router-turn', turn.id)
      if (!current || current.sourceFactId !== factId) throw new CoreError('INCOMPLETE_STATE', 'The Router answer consumption record is missing.')
      if (current.acknowledgedAt !== undefined) return
      await transaction.replace('work-router-turn', turn.id, { ...current, acknowledgedAt: this.now(), updatedAt: this.now() })
    })
  }

  private async routerHandoffReason(result: Awaited<ReturnType<NativeSessions['run']>>,
    profile: RoleConfigView['roles']['router'], savedContextWindow?: number) {
    const endSeq = result.turnEndSeq
    const events = result.events as { type?: string; seq?: unknown; data?: { reason?: { kind?: unknown }; usage?: Record<string, unknown> } }[]
    const turnEnd = events.findLast(event => event.type === 'turn/end' && (endSeq === undefined || Number(event.seq) === endSeq))
    if (turnEnd?.data?.reason?.kind === 'max-tokens') return 'MAX_TOKENS' as const
    const window = savedContextWindow ?? await this.options.sessions.resolveContextWindow(profile.model)
    if (!window) return undefined
    let peak = 0
    for (const event of events) {
      const sequence = Number(event.seq)
      if (event.type !== 'assistant/message' || !event.data?.usage
        || result.turnStartSeq !== undefined && sequence < result.turnStartSeq
        || endSeq !== undefined && sequence > endSeq) continue
      const usage = event.data.usage
      const values = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
        .map(key => usage[key]).filter(value => Number.isSafeInteger(value) && Number(value) >= 0).map(Number)
      if (values.length) peak = Math.max(peak, Number.isSafeInteger(usage.totalTokens) ? Number(usage.totalTokens) : values.reduce((sum, value) => sum + value, 0))
    }
    return peak >= Math.ceil(window * routerHandoffThreshold) ? 'CONTEXT_WINDOW' as const : undefined
  }

  async create(request: MainWorkRequest) {
    if (!request || Object.keys(request).some(key => !['commandId', 'mainId', 'mainSessionId', 'routerSessionId', 'mainMessageId', 'originalUserText',
      'items', 'goal', 'constraints', 'acceptanceCriteria', 'configurationRevision', 'sourceHandoffId', 'workspace', 'environmentId', 'expectedPairedAt', 'pathGrants', 'target', 'capabilities',
      'resources', 'images', 'attachments', 'attachmentClientId', 'workerProfiles', 'template', 'delivery', 'isolation', 'workerNode'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A Main delegation accepts only its source and independent work items.')
    }
    if (request.items !== undefined && (request.goal !== undefined || request.constraints !== undefined || request.acceptanceCriteria !== undefined)) {
      throw new CoreError('INVALID_INPUT', 'Use either a work items array or one legacy goal, not both.')
    }
    identifier(request.commandId, 'commandId'); identifier(request.mainId, 'mainId'); identifier(request.mainSessionId, 'mainSessionId')
    identifier(request.routerSessionId, 'routerSessionId'); identifier(request.mainMessageId, 'mainMessageId')
    if (request.environmentId !== undefined) identifier(request.environmentId, 'environmentId')
    const { expectedPairedAt } = request
    if (expectedPairedAt !== undefined && (!Number.isSafeInteger(expectedPairedAt) || expectedPairedAt < 0
      || !request.environmentId || request.target !== 'remote-only')) {
      throw new CoreError('INVALID_INPUT', 'A pairing time requires an explicit remote Environment and a nonnegative integer.')
    }
    if (request.target !== undefined && !['local-only', 'remote-only', 'auto'].includes(request.target)) {
      throw new CoreError('INVALID_INPUT', 'A delegation target is local-only, remote-only or auto.')
    }
    const capabilities = validateRequiredCapabilities(request.capabilities)
    const pathGrants = normalizePathGrants(request.pathGrants)
    if (pathGrants?.length && request.sourceHandoffId !== undefined) {
      throw new CoreError('INVALID_INPUT', 'Cross-directory access requires an explicit desktop Main request, not a source handoff.')
    }
    if (request.sourceHandoffId !== undefined) identifier(request.sourceHandoffId, 'sourceHandoffId')
    if (request.attachmentClientId !== undefined) identifier(request.attachmentClientId, 'attachmentClientId')
    if (!this.options.source.allowedActorIds.includes(this.options.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot delegate work in the Main Instance.')
    identifier(this.options.environmentId, 'environmentId')
    if (!Number.isSafeInteger(request.configurationRevision) || request.configurationRevision < 1) throw new CoreError('INVALID_INPUT', 'A delegation needs its Main role configuration revision.')
    if (request.resources !== undefined && (!Array.isArray(request.resources) || request.resources.length < 1 || request.resources.length > 10)) {
      throw new CoreError('INVALID_INPUT', 'A work request needs at most ten original resources.')
    }
    const resources = request.resources?.map(reference => { assertReferenceShape(reference); return structuredClone(reference) })
    if (request.images !== undefined && (!Array.isArray(request.images) || request.images.length > 10
      || request.images.some(image => !image || typeof image !== 'object' || typeof image.attachmentId !== 'string'
        || !Number.isSafeInteger(image.bytes) || image.bytes < 1
        || !Number.isSafeInteger(image.width) || image.width < 1
        || !Number.isSafeInteger(image.height) || image.height < 1
        || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image.mediaType)))) {
      throw new CoreError('INVALID_INPUT', 'A work image needs a bounded durable attachment reference.')
    }
    const images = request.images?.map(image => structuredClone(image))
    if (images?.length && (!resources?.length || images.length > resources.length)) {
      throw new CoreError('INVALID_INPUT', 'Work images need their matching Environment resources.')
    }
    if (request.attachments !== undefined && (resources || images)) throw new CoreError('INVALID_INPUT', 'Use one attachment catalog for a work request.')
    if (request.attachments !== undefined && (!Array.isArray(request.attachments) || !request.attachments.length || request.attachments.length > 10)) {
      throw new CoreError('INVALID_INPUT', 'A work request needs at most ten admitted attachments.')
    }
    const attachments = request.attachments?.map(attachment => {
      if (!attachment || typeof attachment !== 'object' || Object.keys(attachment).some(key => !['id', 'asset', 'image'].includes(key))) {
        throw new CoreError('INVALID_INPUT', 'The attachment catalog is malformed.')
      }
      identifier(attachment.id, 'attachmentId')
      assertReferenceShape(attachment.asset)
      if (attachment.asset.kind !== 'attachment') throw new CoreError('INVALID_INPUT', 'A work attachment needs an admitted file reference.')
      if (attachment.image !== undefined && (!attachment.image || typeof attachment.image.attachmentId !== 'string'
        || !Number.isSafeInteger(attachment.image.bytes) || attachment.image.bytes < 1
        || !Number.isSafeInteger(attachment.image.width) || attachment.image.width < 1
        || !Number.isSafeInteger(attachment.image.height) || attachment.image.height < 1
        || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(attachment.image.mediaType))) {
        throw new CoreError('INVALID_INPUT', 'A work image needs a bounded durable attachment reference.')
      }
      return structuredClone(attachment)
    })
    if (attachments && new Set(attachments.map(attachment => attachment.id)).size !== attachments.length) {
      throw new CoreError('INVALID_INPUT', 'The attachment catalog contains duplicate IDs.')
    }
    const originalUserText = request.originalUserText
    if (typeof originalUserText !== 'string' || Buffer.byteLength(originalUserText) > 32768
      || !originalUserText.trim() && !resources?.length && !attachments?.length) {
      throw new CoreError('INVALID_INPUT', 'The original Main request needs text or authorized attachments within the message limit.')
    }
    const planOptions = workPlanOptions(request)
    let requestedItems = requestIntents(request)
    validateWorkPlanOptions(planOptions, requestedItems)
    if (request.sourceHandoffId && Object.keys(planOptions).length) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Select worktree and joint delivery options in the original Main request.')
    }
    if (request.workerProfiles && (request.workerProfiles.length > requestedItems.length || request.sourceHandoffId)) {
      throw new CoreError('INVALID_INPUT', 'Each selected Worker Profile needs its own item in the original Main request.')
    }
    if (attachments?.length) {
      if (requestedItems.length === 1 && requestedItems[0]!.attachmentIds === undefined) {
        requestedItems = [{ ...requestedItems[0]!, attachmentIds: attachments.map(attachment => attachment.id).sort() }]
      }
      if (requestedItems.some(item => item.attachmentIds === undefined)
        || attachments.some(attachment => !requestedItems.some(item => item.attachmentIds!.includes(attachment.id)))
        || requestedItems.some(item => item.attachmentIds!.some(id => !attachments.some(attachment => attachment.id === id)))) {
        throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'Assign every attached resource explicitly to authorized work items.')
      }
    } else if (requestedItems.some(item => item.attachmentIds?.length)) {
      throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'A work item cannot claim attachments absent from the original request.')
    }
    if (resources?.length && requestedItems.length !== 1) {
      throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'Older attached work grants one work item only.')
    }
    const single = requestedItems.length === 1 ? requestedItems[0] : undefined
    const goal = single?.goal ?? `${requestedItems.length} independent work items from one Main request.`
    const constraints = single?.constraints ?? 'Each item has its own constraints.'
    const acceptanceCriteria = single?.acceptanceCriteria ?? 'Each item has its own observable acceptance criteria.'
    const key = commandKey(this.options.source, request.commandId)
    const result = await commandTransaction(this.options.storage, this.options.instanceId, async transaction => {
      const existing = await transaction.get<{ fingerprint: string; workBriefId: string }>('work-brief-command', key)
      const oldBrief = existing ? await transaction.get<MainWorkBrief>('work-brief', existing.workBriefId) : undefined
      if (existing && (!oldBrief || oldBrief.id !== existing.workBriefId || oldBrief.instanceId !== this.options.instanceId)) {
        throw new CoreError('INCOMPLETE_STATE', 'The accepted WorkBrief is missing.')
      }
      const sourceHandoff = request.sourceHandoffId
        ? await transaction.get<MainSourceHandoff>('main-source-handoff', request.sourceHandoffId) : undefined
      const sourceEnvironmentKind = sourceHandoff?.environmentId
        ? this.options.environmentKind?.(sourceHandoff.environmentId) : undefined
      const target = request.target ?? oldBrief?.target ?? (sourceEnvironmentKind === 'remote' ? 'remote-only' : 'local-only')
      const explicitEnvironmentId = request.environmentId ?? oldBrief?.environmentId ?? sourceHandoff?.environmentId
      const defaultEnvironmentId = target === 'local-only'
        ? await this.options.defaultEnvironmentId?.(transaction)
          ?? (this.options.environmentId === 'unconfigured' ? undefined : this.options.environmentId) : undefined
      const environmentId = explicitEnvironmentId ?? defaultEnvironmentId
      if (environmentId && this.options.environmentRoot && !this.options.environmentRoot(environmentId)) {
        throw new CoreError('ENVIRONMENT_DENIED', 'The selected work directory is no longer authorized for this Instance.')
      }
      const environmentKind = environmentId
        ? this.options.environmentKind?.(environmentId)
          ?? (environmentId === this.options.environmentId ? 'local' as const : undefined) : undefined
      const mismatchedTarget = environmentId && environmentKind && target !== 'auto'
        && (target === 'local-only' && environmentKind !== 'local'
          || target === 'remote-only' && environmentKind !== 'remote')
      if (mismatchedTarget) {
        throw new CoreError('ENVIRONMENT_DENIED', 'The selected Environment does not match the work target.')
      }
      if (planOptions.workerNode && (target !== 'remote-only' || request.capabilities?.length || request.pathGrants?.length
        || attachments?.length || resources?.length || request.images?.length || request.template || planOptions.isolation)) {
        throw new CoreError('ENVIRONMENT_DENIED', 'Choose a registered remote Worker for a text task with its own device permissions.')
      }
      if (planOptions.isolation && (target !== 'local-only' || environmentKind !== 'local' || !environmentId
        || attachments?.length || resources?.length || pathGrants?.length)) {
        throw new CoreError('ENVIRONMENT_DENIED', 'Use a local repository baseline and select the files to include in the isolated checkout.')
      }
      if (pathGrants?.length && environmentKind !== 'local') {
        throw new CoreError('ENVIRONMENT_DENIED', 'Path grants apply only to an explicit local execution Environment.')
      }
      if ((resources?.length || attachments?.length) && !environmentId) {
        throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'Attached work needs one exact local or remote Environment.')
      }
      if (resources?.some(reference => reference.environmentId !== environmentId)
        || attachments?.some(attachment => attachment.asset.environmentId !== environmentId)) {
        throw new CoreError('ENVIRONMENT_DENIED', 'The attached resources belong to a different work directory.')
      }
      // Older requests without attachments could have persisted an explicit empty list per item.
      const priorItems = oldBrief?.requestedItems
      const fingerprintItems = !attachments && !oldBrief?.attachments && priorItems?.some(item => item.attachmentIds?.length === 0)
        && canonicalJson(workIntents(priorItems, 'Each work item', false, !!request.workerProfiles)) === canonicalJson(requestedItems) ? priorItems : requestedItems
      const briefInput = [this.options.instanceId, request.mainId,
        request.mainSessionId, request.routerSessionId, request.mainMessageId, originalUserText, fingerprintItems,
        ...(request.workerProfiles ? [{ workerProfiles: request.workerProfiles }] : []),
        ...(request.template ? [{ template: request.template }] : []),
        ...(Object.keys(planOptions).length ? [planOptions] : []),
        environmentId ?? null, target, capabilities, request.configurationRevision, request.sourceHandoffId ?? null, resources ?? [], images ?? [],
        ...(attachments ? [attachments] : []), ...(request.attachmentClientId ? [request.attachmentClientId] : []),
        ...(request.workspace ? [request.workspace] : []), ...(pathGrants?.length ? [pathGrants] : []),
        ...(expectedPairedAt !== undefined ? [{ expectedPairedAt }] : [])]
      const fingerprint = createHash('sha256').update(canonicalJson(['main-work-brief-v3', ...briefInput])).digest('hex')
      if (existing && oldBrief) {
        if (oldBrief.mainId !== request.mainId || oldBrief.mainMessageId !== request.mainMessageId) {
          throw new CoreError('IDENTITY_CONFLICT', 'This delegation identity belongs to another Main request.')
        }
        if (existing.fingerprint !== fingerprint) {
          const formerItems = requestedItems.map(({ attachmentIds: _ids, ...item }) => item)
          const formerResources = attachments?.map(attachment => attachment.asset) ?? resources ?? []
          const formerImages = attachments?.flatMap(attachment => attachment.image ? [attachment.image] : []) ?? images ?? []
          const formerFingerprint = createHash('sha256').update(canonicalJson(['main-work-brief-v3', this.options.instanceId,
            request.mainId, request.mainSessionId, request.routerSessionId, request.mainMessageId,
            originalUserText.trim(), formerItems, environmentId ?? null, target, capabilities, request.configurationRevision,
            request.sourceHandoffId ?? null, formerResources, formerImages])).digest('hex')
          const legacyFingerprint = createHash('sha256').update(canonicalJson(['main-work-brief-v2', this.options.instanceId,
            request.mainId, request.mainSessionId, request.routerSessionId, request.mainMessageId,
            originalUserText.trim(), formerItems, environmentId ?? null, request.configurationRevision,
            request.sourceHandoffId ?? null, formerResources, formerImages])).digest('hex')
          if (expectedPairedAt !== undefined || oldBrief?.expectedPairedAt !== undefined
            || request.workerNode || oldBrief?.workerNode || request.delivery || oldBrief?.delivery || request.isolation || oldBrief?.isolation
            || request.workerProfiles || oldBrief?.workerProfiles || request.workspace || oldBrief?.workspace || requestedItems.length !== 1 || oldBrief?.attachments
            || pathGrants?.length && !oldBrief?.pathGrants
            || existing.fingerprint !== formerFingerprint && existing.fingerprint !== legacyFingerprint) {
            return { conflict: await this.recordConflict(transaction, oldBrief, existing.fingerprint, fingerprint, requestedItems,
              'Main submitted different work for the same request. The original delegation was retained.') }
          }
        }
        return oldBrief
      }
      await assertExpectedPairingIn(transaction, this.options.workspaces?.(), request)
      if (planOptions.isolation) {
        if (!this.options.validateBaselineIn) throw new CoreError('WORKTREE_UNAVAILABLE', 'Enable worktrees or queue writes in the authorized directory.')
        await this.options.validateBaselineIn(transaction, planOptions.isolation.baselineId, environmentId)
        for (const id of new Set(Object.values(planOptions.isolation.byRef ?? {}))) {
          await this.options.validateBaselineIn(transaction, id)
        }
      }
      const id = randomUUID()
      if (request.sourceHandoffId) {
        if (!sourceHandoff || sourceHandoff.instanceId !== this.options.instanceId || sourceHandoff.mainId !== request.mainId
          || !['pending', 'presented'].includes(sourceHandoff.state)) {
          throw new CoreError('NOT_FOUND', 'The Main source handoff is unavailable or belongs to another Main.')
        }
        const sourceEvent = await transaction.get<SourceEvent>('source-event', sourceHandoff.sourceEventId)
        const policy = await transaction.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state',
          JSON.stringify(['policy-state', sourceHandoff.sourceInstanceId]))
        const scheduled = sourceEvent?.source.kind === 'schedule'
          ? await authorizedScheduleEvent(transaction, sourceEvent, this.options.source.actorId, 'main').catch(() => undefined) : undefined
        if (scheduled?.goal) {
          if (capabilities.length || !sourceHandoff.goal || scheduled.goal.roundId !== sourceHandoff.goal.roundId) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'A goal check cannot expand its original authority.')
          }
          await assertGoalItemsIn(transaction, scheduled.goal, requestedItems)
        }
        if (!sourceEvent || !await isCurrentSourceEvent(transaction, sourceEvent) || sourceEvent.authorId !== sourceHandoff.authorId || sourceEvent.source.sourceInstanceId !== sourceHandoff.sourceInstanceId
          || (sourceEvent.source.kind === 'schedule' ? !scheduled : !policy?.configuration.allowedRequesterIds.includes(requesterForPolicy(sourceEvent)))
          || sourceEvent.source.kind === 'im' && !await this.options.authorizeImSource?.(transaction, sourceEvent)) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Main source handoff is no longer current and authorized.')
        }
        if (attachments?.length && !sourceHandoff.attachments?.length) {
          throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'The source request did not grant these attachments.')
        }
        if (sourceHandoff.attachments?.length && (request.attachmentClientId || environmentId !== sourceHandoff.environmentId
          || sourceEvent.source.actorId !== sourceHandoff.sourceActorId || canonicalJson(sourceEvent.attachments) !== canonicalJson(sourceHandoff.attachments)
          || canonicalJson(attachments) !== canonicalJson(sourceHandoff.attachments.map(({ id, asset, content }) => ({ id, asset,
            ...(content.type === 'image' ? { image: content.attachment } : {}) }))))) {
          throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'The work must retain its exact original source attachments and Environment.')
        }
      }
      if (attachments) await this.checkAttachments(transaction, attachments, environmentId!, sourceHandoff?.sourceActorId ?? this.options.source.actorId,
        request.attachmentClientId)
      if (request.template) {
        const balance = request.workspace && await templateBudgetIn(transaction, request.template.budget, request.workspace)
        if (!balance || Object.values(balance.remaining).some(value => value === 0)) {
          throw new CoreError('TEMPLATE_REQUIREMENTS', 'The reviewed template budget changed or is exhausted.')
        }
      }
      const brief: MainWorkBrief = { id, version: 1, instanceId: this.options.instanceId,
        ...(request.template ? { template: request.template } : {}),
        ...(request.workerProfiles ? { workerProfiles: request.workerProfiles } : {}), ...planOptions,
        mainId: request.mainId, mainSessionId: request.mainSessionId, routerSessionId: request.routerSessionId,
        mainMessageId: request.mainMessageId, originalUserText, ...(resources ? { resources } : {}), ...(images ? { images } : {}),
        ...(attachments ? { attachments, attachmentOwner: { actorId: sourceHandoff?.sourceActorId ?? this.options.source.actorId,
          ...(request.attachmentClientId ? { clientId: request.attachmentClientId } : {}) } } : {}),
        authorization: { kind: 'authorized-main-actor', sourceInstanceId: this.options.source.sourceInstanceId, actorId: this.options.source.actorId },
        goal, constraints, acceptanceCriteria, requestedItems, sourceEventId: `main-work-source:${id}`,
        evidence: { kind: 'main-message', id: request.mainMessageId }, target, ...(capabilities.length ? { capabilities } : {}),
        ...(request.workspace ? { workspace: structuredClone(request.workspace) } : {}),
        ...(expectedPairedAt !== undefined ? { expectedPairedAt } : {}),
        ...(environmentId ? { environmentId } : {}), ...(pathGrants?.length ? { pathGrants } : {}),
        configurationRevision: request.configurationRevision, ...(sourceHandoff ? { sourceHandoffId: sourceHandoff.id } : {}), createdAt: this.now() }
      const receipt: MainWorkReceipt = { version: 1, workBriefId: brief.id, status: 'routing',
        nextStep: 'Router is deciding the independent work items.', createdAt: this.now() }
      await transaction.insert('work-brief', brief.id, brief)
      await linkAdjustment(transaction, brief)
      if (sourceHandoff) await transaction.replace('main-source-handoff', sourceHandoff.id,
        { ...sourceHandoff, state: 'delegated', workBriefId: brief.id, updatedAt: this.now() })
      await transaction.insert('work-receipt', brief.id, receipt)
      await transaction.insert('work-brief-command', key, { fingerprint, workBriefId: brief.id })
      await this.options.effects.enqueue(transaction, { key: brief.id, stream: 'notice', scope: brief.mainId,
        payload: { type: 'main-work-brief', workBriefId: brief.id } })
      return brief
    })
    // Commit the conflict evidence before rejecting the caller's attempt.
    if ('conflict' in result) {
      const { conflict } = result
      throw Object.assign(new CoreError('IDENTITY_CONFLICT',
        `${conflict.message} Work brief ${conflict.workBriefId}, conflict ${conflict.id}.`), { conflict })
    }
    return result
  }

  async route(workBriefId: string, signal: AbortSignal) {
    identifier(workBriefId, 'workBriefId')
    const brief = await this.options.storage.transaction(this.options.instanceId, async transaction => {
      const stored = await transaction.get<MainWorkBrief>('work-brief', workBriefId)
      if (!stored || stored.instanceId !== this.options.instanceId) throw new CoreError('NOT_FOUND', 'The Main WorkBrief does not exist in this Instance.')
      return stored
    })
    const priorSplit = await this.readSplit(workBriefId)
    if (priorSplit) {
      const binding = await this.routerBinding(brief.routerSessionId, brief.id)
      return this.establishPlan(brief, priorSplit.items, signal, binding)
    }
    const existing = await this.itemReceipt(workBriefId)
    if (existing?.status === 'accepted' || existing?.status === 'rejected') {
      await this.publishUpdate(brief, this.legacyItem(brief), existing)
      return
    }

    const routerBrief = { ...brief,
      ...(brief.attachments?.length ? { attachments: brief.attachments.map(({ id, asset, image }) => ({
        id, name: asset.name, kind: image ? 'image' : 'file',
      })) } : {}),
    }
    let routerBinding: WorkRouterBinding | undefined
    let validatePlan: ((tx: AsyncTx) => Promise<void>) | undefined
    const tool: NativeTool = {
      name: 'establish_work_plan',
      description: 'Establish each missing Ticket for this authorized WorkBrief. Each item gets a durable Engine identity, Mandate, acceptance criteria and delivery. Repeating the same plan reuses it. A different plan for this brief is a target conflict.',
      parameters: {
        items: {
          type: 'array', required: true, items: {
            type: 'object', additionalProperties: false,
            properties: {
              goal: { type: 'string', required: true },
              constraints: { type: 'string', required: true },
              acceptanceCriteria: { type: 'string', required: true },
              attachmentIds: { type: 'array', items: { type: 'string' } },
              ...planFields,
            },
          },
        },
      },
      execute: async (args, callSignal) => {
        callSignal.throwIfAborted()
        if (!routerBinding) throw new CoreError('STALE_ROUTER', 'The Router turn has no active generation binding.')
        const items = workIntents(args.items, 'Router work item', !!brief.attachments?.length, !!brief.workerProfiles || !!brief.template)
        const decision = await this.persistSplit(brief, items, routerBinding, validatePlan)
        await this.establishPlan(decision.brief, decision.items, callSignal, routerBinding)
        return JSON.stringify(await this.plan(brief.mainId, brief.id))
      },
    }
    let handoffs = 0
    while (true) {
      signal.throwIfAborted()
      const binding = await this.routerBinding(brief.routerSessionId, brief.id)
      const previousAttempt = await this.latestRouterTurn(brief.id, 'route')
      if (previousAttempt?.sessionId === binding.sessionId && previousAttempt.generation === binding.generation
        && previousAttempt.handoffReason) {
        await this.rotateRouter(brief, binding, previousAttempt, previousAttempt.handoffReason)
        const splitAfterHandoff = await this.readSplit(brief.id)
        if (splitAfterHandoff) {
          const successor = await this.routerBinding(brief.routerSessionId, brief.id)
          return this.establishPlan(brief, splitAfterHandoff.items, signal, successor)
        }
        handoffs++
        if (handoffs > 3) throw new CoreError('ROUTER_CONTEXT_EXHAUSTED', 'The Router could not establish a durable plan after three bounded context handoffs.')
        continue
      }
      const resumePreviousAttempt = previousAttempt?.messageId && previousAttempt.sessionId === binding.sessionId
        ? (await this.options.sessions.hasMessage(binding.sessionId, previousAttempt.messageId)).found : false
      const planInstruction = resumePreviousAttempt
        ? 'Continue the existing Router plan for this accepted WorkBrief. The previous Router turn has no durable plan receipt. Keep the original request unchanged and call establish_work_plan once to persist only the missing plan.'
        : brief.attachments?.length ? 'Confirm requestedItems and their attachmentIds verbatim. Changing the grant is rejected.'
          : 'Decide the work items for this versioned Main WorkBrief. Preserve explicit prerequisites.' + planInstructions
      const config = await this.options.routerProfile(brief, 'planning', binding)
      const attempt = await this.startRouterTurn(brief, 'route', config.revision, binding, undefined, undefined, config.roles.router)
      routerBinding = binding
      validatePlan = config.revalidateIn
      let result: Awaited<ReturnType<NativeSessions['run']>>
      let handoffReason: WorkRouterHandoff['reason'] | undefined
      try {
        result = await this.options.sessions.run({ sessionId: binding.sessionId, role: 'router', signal,
          stepBudget: routerStepBudget,
          checkpoint: { facts: { originalGoal: brief.goal, constraints: [brief.constraints],
            permissions: [brief.target ?? 'local-only'], acceptanceCriteria: [brief.acceptanceCriteria] } },
          phase: 'planning', evidence: routerEvidence(this.options.storage, this.options.instanceId, binding),
          ...(binding.workBriefId ? { usageScope: { workBriefId: binding.workBriefId } } : {}),
          ...(attempt.messageId ? { messageId: attempt.messageId } : {}),
          onBeforeModel: async () => {
            await this.options.storage.transaction(this.options.instanceId, transaction => this.assertRouterGeneration(transaction, binding))
            await this.options.recordRouterUse(binding.sessionId, config)
          },
          ...(config.revalidate ? { revalidate: config.revalidate } : {}),
          ...(config.injectedSkills ? { injectedSkills: config.injectedSkills } : {}),
          profile: structuredClone(config.roles.router),
          text: `${binding.handoff ? `${binding.handoff.context}\n\n` : ''}${planInstruction}${brief.workerProfiles ? ' Confirm requestedItems exactly as ordered to preserve per-item Worker Profiles.' : ''} Preserve the original source event. Call establish_work_plan once. After receiving its durable receipt, acknowledge it and finish the turn.\n${JSON.stringify(routerBrief)}`,
          tools: [tool, ...this.options.routerMemory?.(binding, brief.id) ?? []] })
        handoffReason = await this.routerHandoffReason(result, config.roles.router, attempt.contextWindowTokens)
        await this.finishRouterTurn(attempt, { ...result, status: 'completed', ...(handoffReason ? { handoffReason } : {}) })
      } catch (error) {
        await this.finishRouterTurn(attempt, { status: 'failed', error }).catch(() => {})
        throw error
      }
      await clearRouterHandoffContext(this.options.storage, this.options.instanceId, binding, this.now)
      const reason = handoffReason
      if (!reason) break
      const handoff = await this.rotateRouter(brief, binding, attempt, reason)
      if (!handoff) {
        const current = await this.routerBinding(brief.routerSessionId, brief.id)
        if (current.generation === binding.generation) throw new CoreError('STALE_ROUTER', 'The Router generation changed before its handoff could be committed.')
      }
      const splitAfterHandoff = await this.readSplit(brief.id)
      if (splitAfterHandoff) {
        const successor = await this.routerBinding(brief.routerSessionId, brief.id)
        return this.establishPlan(brief, splitAfterHandoff.items, signal, successor)
      }
      handoffs++
      if (handoffs > 3) throw new CoreError('ROUTER_CONTEXT_EXHAUSTED', 'The Router could not establish a durable plan after three bounded context handoffs.')
    }
    const split = await this.readSplit(brief.id)
    if (!split) throw new CoreError('ROUTER_NOTICE_UNHANDLED', 'Router did not establish a durable work plan.')
    const receipts = await Promise.all(split.items.map(item => this.itemReceipt(item.id)))
    if (receipts.some(receipt => !receipt || receipt.status === 'routing')) {
      throw new CoreError('ROUTER_NOTICE_UNHANDLED', 'Router left part of the authorized work plan unestablished.')
    }
  }

  async plan(mainId: string, workBriefId: string): Promise<MainWorkPlan> {
    identifier(mainId, 'mainId'); identifier(workBriefId, 'workBriefId')
    return this.options.storage.transaction(this.options.instanceId, async tx => {
      const { brief, split, items, conflict } = await this.readPlanIn(tx, workBriefId)
      if (!brief || brief.mainId !== mainId || brief.instanceId !== tx.instanceId) {
        throw new CoreError('NOT_FOUND', 'This WorkBrief is not available in the current Main Instance.')
      }
      if (!split) throw new CoreError('WORK_PLAN_PENDING', 'Router has not established the work plan yet.')
      const planItems = await Promise.all(items.map(async item => {
        const receipt = await this.cardReceipt(tx, brief, item)
        if (!receipt) throw new CoreError('INCOMPLETE_STATE', 'A work plan item receipt is missing.')
        return { ...item, receipt, status: receipt.status, ...(receipt.ticketId ? { ticketId: receipt.ticketId } : {}) }
      }))
      const status = planItems.every(item => item.status === 'accepted') ? 'accepted'
        : planItems.every(item => item.status === 'rejected') ? 'rejected'
          : planItems.every(item => item.status === 'routing') ? 'routing' : 'partial'
      return { workBriefId, sourceEventId: split.sourceEventId, revision: split.revision ?? 1, status, items: planItems, ...(conflict ? { conflict } : {}) }
    })
  }

  handlers(base: Record<'notice' | 'relay', EffectHandler>, routeProactive?: (runId: string, signal: AbortSignal) => Promise<void>): Record<'notice' | 'relay', EffectHandler> {
    const execute = async (effect: Effect, context: { idempotencyKey: string; signal: AbortSignal }, handler: EffectHandler): Promise<EffectResult> => {
      try {
        if (effect.payload.type === 'main-source-handoff') {
          const handoff = await this.options.storage.transaction(this.options.instanceId, async tx => {
            const current = await tx.get<MainSourceHandoff>('main-source-handoff', String(effect.payload.handoffId))
            if (!current) throw new CoreError('INCOMPLETE_STATE', 'The Main source handoff is missing.')
            if (current.state !== 'pending' && current.state !== 'presented') return undefined
            const sourceEvent = await tx.get<SourceEvent>('source-event', current.sourceEventId)
            const policy = await tx.get<{ configuration: { allowedRequesterIds: string[] } }>('policy-state',
              JSON.stringify(['policy-state', current.sourceInstanceId]))
            const sourcePaused = sourceEvent?.source.kind === 'schedule' && !await scheduleSourceEnabled(tx, sourceEvent)
            const scheduled = sourceEvent?.source.kind === 'schedule'
              && !sourcePaused ? await authorizedScheduleEvent(tx, sourceEvent, this.options.source.actorId, 'main').catch(() => undefined) : undefined
            const staleReason = !sourceEvent ? 'SOURCE_EVENT_MISSING'
              : !await isCurrentSourceEvent(tx, sourceEvent) ? 'SOURCE_EVENT_SUPERSEDED'
              : sourceEvent.authorId !== current.authorId || sourceEvent.source.sourceInstanceId !== current.sourceInstanceId ? 'SOURCE_ACTOR_CHANGED'
                : sourcePaused ? 'SCHEDULE_SOURCE_CLOSED'
                  : sourceEvent.source.kind === 'im' && !await this.options.authorizeImSource?.(tx, sourceEvent) ? 'IM_PAIR_REVOKED'
                  : sourceEvent.type === 'deleted' || sourceEvent.addressing === 'ambient'
                    || (sourceEvent.source.kind === 'schedule' ? !scheduled : sourceEvent.authorKind !== 'human') ? 'SOURCE_NOT_AUTHORIZED'
                    : scheduled ? undefined : !policy ? 'SOURCE_POLICY_MISSING'
                      : !policy.configuration.allowedRequesterIds.includes(requesterForPolicy(sourceEvent)) ? 'SOURCE_ACTOR_NOT_ALLOWED' : undefined
            let attachmentReason: string | undefined
            if (!staleReason && current.attachments?.length) {
              if (!current.environmentId || !current.sourceActorId) attachmentReason = 'ATTACHMENT_ENVIRONMENT_MISSING'
              else try {
                await resolveProductAttachments(tx, { instanceId: this.options.instanceId, actorId: current.sourceActorId!,
                  environmentId: current.environmentId, ids: current.attachments.map(attachment => attachment.id), expected: current.attachments })
              } catch (error) {
                if (!(error instanceof CoreError)) throw error
                attachmentReason = error.code
              }
            }
            if (staleReason || attachmentReason) {
              await tx.replace('main-source-handoff', current.id, { ...current, state: 'discarded', lastError: staleReason ?? attachmentReason, updatedAt: this.now() })
              return undefined
            }
            return current
          })
          if (handoff) await this.options.notifyMainSource(handoff, context.signal)
        } else if (effect.payload.type === 'proactive-work' && routeProactive) await routeProactive(String(effect.payload.runId), context.signal)
        else if (effect.payload.type === 'main-work-brief') await this.route(String(effect.payload.workBriefId), context.signal)
        else if (effect.payload.type === 'main-work-update') {
          const notification = await this.options.storage.transaction(this.options.instanceId,
            tx => tx.get<MainWorkNotification>('work-update', String(effect.payload.updateId)))
          if (!notification) throw new CoreError('INCOMPLETE_STATE', 'The Router work update is missing.')
          await this.options.notifyMain(notification, context.signal, transaction => this.isCurrent(notification, transaction))
        } else if (effect.payload.type === 'work-attention-answer') {
          await this.routeAttentionAnswer(String(effect.payload.factId), context.signal)
        } else {
          const result = await handler.execute(effect, context)
          if ((result.type === 'success' || result.type === 'defer' && effect.payload.type === 'report-ready')
            && typeof effect.payload.ticketId === 'string') await this.refreshTicket(effect.payload.ticketId, context.signal)
          return result
        }
        return { type: 'success' }
      } catch (error) {
        if (error instanceof CoreError && ['MAIN_BUSY', 'EXECUTION_PAUSED'].includes(error.code)) return { type: 'defer', reason: error.message }
        if (error instanceof CoreError && error.code === 'SOURCE_STOPPED' && effect.payload.type === 'proactive-work') return { type: 'defer', reason: error.message }
        if (error instanceof CoreError && error.code === 'MAIN_SOURCE_ROLLOVER') return { type: 'transient', reason: error.message }
        if (error instanceof CoreError && (error.code === 'MAIN_UPDATE_FAILED' || error.code === 'MAIN_SOURCE_FAILED')) {
          return { type: effect.state === 'unknown' ? 'not-applied' : 'transient', reason: error.message }
        }
        if (error instanceof CoreError && error.code === 'MAIN_UPDATE_INTERRUPTED') return { type: 'transient', reason: error.message }
        if (error instanceof CoreError && ['ROUTER_NOTICE_UNHANDLED', 'ROUTER_HANDOFF_PENDING', 'STALE_ROUTER'].includes(error.code)) {
          return { type: 'transient', reason: error.message }
        }
        throw error
      }
    }
    const wrap = (handler: EffectHandler): EffectHandler => ({
      execute: (effect, context) => execute(effect, context, handler),
      reconcile: (effect, context) => execute(effect, context, { ...handler, execute: handler.reconcile ?? handler.execute }),
      ...(handler.batch ? { batch: { ...handler.batch, execute: async (effects, context) => {
        const results = await handler.batch!.execute(effects, context)
        return Promise.all(results.map(async (result, index) => {
          const ticketId = effects[index]?.payload.ticketId
          if (result.type !== 'success' && !(result.type === 'defer' && effects[index]?.payload.type === 'report-ready')
            || typeof ticketId !== 'string') return result
          try { await this.refreshTicket(ticketId, context.signal); return result }
          catch { return { type: 'transient', reason: 'The bounded Main work update could not be recorded yet.' } }
        }))
      } } } : {}),
    })
    return { notice: wrap(base.notice), relay: wrap(base.relay) }
  }

  private async routeAttentionAnswer(factId: string, signal: AbortSignal) {
    identifier(factId, 'factId')
    const fact = await this.options.storage.transaction(this.options.instanceId,
      tx => tx.get<MainAttentionAnswerFact>('work-attention-answer', factId))
    if (!fact) throw new CoreError('NOT_FOUND', 'The Attention answer fact is missing.')
    const brief = await this.options.storage.transaction(this.options.instanceId,
      tx => tx.get<MainWorkBrief>('work-brief', fact.workBriefId))
    if (!brief || brief.instanceId !== this.options.instanceId) throw new CoreError('NOT_FOUND', 'The Attention answer Router brief is missing.')
    for (let handoffs = 0; handoffs <= 3; handoffs++) {
      const binding = await this.routerBinding(brief.routerSessionId, brief.id)
      const config = await this.options.routerProfile(brief, 'answer', binding, fact.ticketId, fact.workItemId)
      const previousAttempt = await this.latestRouterTurn(brief.id, 'update')
      if (previousAttempt?.sourceFactId === fact.id && previousAttempt.sessionId === binding.sessionId
        && previousAttempt.generation === binding.generation && previousAttempt.handoffReason) {
        await this.rotateRouter(brief, binding, previousAttempt, previousAttempt.handoffReason)
        if (await this.routerInputConsumed(brief.id, fact.id)) return
        continue
      }
      if (await this.routerInputConsumed(brief.id, fact.id)) return
      const resumePreviousAttempt = previousAttempt?.sourceFactId === fact.id && previousAttempt.sessionId === binding.sessionId
        && previousAttempt.generation === binding.generation && previousAttempt.status === 'pending' && previousAttempt.messageId
        ? (await this.options.sessions.hasMessage(binding.sessionId, previousAttempt.messageId)).found : false
      const attempt = await this.startRouterTurn(brief, 'update', config.revision, binding, fact.id, undefined, config.roles.router)
      let acknowledged = false
      let result: Awaited<ReturnType<NativeSessions['run']>>
      let handoffReason: WorkRouterHandoff['reason'] | undefined
      try {
        result = await this.options.sessions.run({ role: 'router', sessionId: binding.sessionId, signal,
          ...(config.revalidate ? { revalidate: config.revalidate } : {}),
          ...(config.injectedSkills ? { injectedSkills: config.injectedSkills } : {}),
          profile: structuredClone(config.roles.router), stepBudget: 2,
          phase: 'answer', evidence: routerEvidence(this.options.storage, this.options.instanceId, binding),
          ...(binding.workBriefId ? { usageScope: { workBriefId: binding.workBriefId } } : {}),
          ...(attempt.messageId ? { messageId: attempt.messageId } : {}),
          onBeforeModel: async () => {
            await this.options.storage.transaction(this.options.instanceId, transaction => this.assertRouterGeneration(transaction, binding))
            await this.options.recordRouterUse(binding.sessionId, config)
          },
          text: `${binding.handoff ? `${binding.handoff.context}\n\n` : ''}${resumePreviousAttempt
            ? 'Continue the existing Router turn. The authorized human answer is already present in this Session; acknowledge that durable fact once without repeating or changing it.'
            : `Record this authorized human answer as a durable Router fact. Do not alter the user's choice.\n${JSON.stringify(fact)}`}`,
          tools: [{ name: 'acknowledge_attention_answer', description: 'Acknowledge the supplied authorized Attention answer fact.',
            parameters: {}, execute: async () => {
              await this.acknowledgeRouterInput(attempt, fact.id, config.revalidateIn)
              acknowledged = true
              return 'Attention answer fact acknowledged.'
            } }] })
        handoffReason = await this.routerHandoffReason(result, config.roles.router, attempt.contextWindowTokens)
        await this.finishRouterTurn(attempt, { ...result, status: acknowledged ? 'completed' : 'failed',
          ...(handoffReason ? { handoffReason } : {}) })
      } catch (error) {
        await this.finishRouterTurn(attempt, { status: 'failed', error }).catch(() => {})
        throw error
      }
      await clearRouterHandoffContext(this.options.storage, this.options.instanceId, binding, this.now)
      if (handoffReason) {
        await this.rotateRouter(brief, binding, attempt, handoffReason)
        if (acknowledged) return
        continue
      }
      if (!acknowledged) throw new CoreError('ROUTER_NOTICE_UNHANDLED', 'Router did not acknowledge the Attention answer fact.')
      return
    }
    throw new CoreError('ROUTER_CONTEXT_EXHAUSTED', 'The Router could not consume an authorized answer after three bounded context handoffs.')
  }

  private async recordConflict(tx: AsyncTx, brief: MainWorkBrief, plannedFingerprint: string, attemptedFingerprint: string,
    attemptedItems: MainWorkIntent[], message: string) {
    const id = createHash('sha256').update(canonicalJson(['main-work-plan-conflict-v1', brief.id, plannedFingerprint, attemptedFingerprint])).digest('hex')
    let conflict = await tx.get<MainWorkPlanConflict>('work-plan-conflict', id)
    if (!conflict) {
      conflict = { id, version: 1, workBriefId: brief.id, sourceEventId: brief.sourceEventId ?? `main-work-source:${brief.id}`,
        plannedFingerprint, attemptedFingerprint, attemptedItems: structuredClone(attemptedItems), message, createdAt: this.now() }
      await tx.insert('work-plan-conflict', id, conflict)
    }
    if (!await tx.replace('work-plan-conflict-head', brief.id, { conflictId: id })) {
      await tx.insert('work-plan-conflict-head', brief.id, { conflictId: id })
    }
    return conflict
  }

  private async persistSplit(brief: MainWorkBrief, suggestions: MainWorkIntent[], binding: WorkRouterBinding,
    revalidateIn?: (tx: AsyncTx) => Promise<void>) {
    validateWorkPlanOptions(brief, suggestions)
    if ((brief.template || brief.delivery || brief.isolation || brief.workerNode || brief.requestedItems?.some(item => item.dependsOn))
      && canonicalJson(suggestions) !== canonicalJson(brief.requestedItems)) {
      throw new CoreError('INVALID_INPUT', 'Preserve the explicit prerequisites and work items agreed with Main.')
    }
    if (brief.workerProfiles && canonicalJson(suggestions) !== canonicalJson(brief.requestedItems)) {
      throw new CoreError('INVALID_INPUT', 'Keep the ordered Main work items with their selected Worker Profiles.')
    }
    if (brief.attachments?.length && canonicalJson(suggestions) !== canonicalJson(brief.requestedItems)) {
      throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'Router must confirm each Main-authorized work item and its exact attachment IDs.')
    }
    if (brief.resources?.length && suggestions.length !== 1) {
      throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'This attached request grants resources to one work item only.')
    }
    const sourceEventId = brief.sourceEventId ?? `main-work-source:${brief.id}`
    const fingerprint = createHash('sha256').update(canonicalJson(['main-work-split-v1', brief.id, sourceEventId, suggestions])).digest('hex')
    return commandTransaction(this.options.storage, this.options.instanceId, async tx => {
      await this.assertRouterGeneration(tx, binding)
      await revalidateIn?.(tx)
      if (brief.sourceHandoffId) {
        const handoff = await tx.get<MainSourceHandoff>('main-source-handoff', brief.sourceHandoffId)
        if (handoff?.goal) await assertGoalItemsIn(tx, handoff.goal, suggestions)
      }
      const prior = await tx.get<MainWorkSplit>('work-split', brief.id)
      const persistedSourceEventId = prior?.sourceEventId ?? sourceEventId
      const normalizedBrief: MainWorkBrief = brief.sourceEventId === persistedSourceEventId ? brief
        : { ...brief, sourceEventId: persistedSourceEventId }
      if (!brief.sourceEventId) await tx.replace('work-brief', brief.id, normalizedBrief)
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          await this.recordConflict(tx, normalizedBrief, prior.fingerprint, fingerprint, suggestions,
            'Router suggested a different target decision for an already established WorkBrief. The existing item identities are retained. Use a new Main request for a new decision.')
        }
        return { ...await this.readSplitIn(tx, prior), brief: normalizedBrief }
      }
      const items: MainWorkItem[] = suggestions.map((item, position) => ({ id: randomUUID(), version: 1,
        workBriefId: brief.id, sourceEventId: persistedSourceEventId, position, ...item, createdAt: this.now() }))
      resolvePlanReferences(items)
      await bindJointPlanIn(tx, normalizedBrief, items)
      const split: MainWorkSplit = { id: brief.id, version: 1, revision: 1, workBriefId: brief.id, sourceEventId: persistedSourceEventId,
        fingerprint, itemIds: items.map(item => item.id), createdAt: this.now() }
      for (const item of items) {
        await tx.insert('work-item', item.id, item)
        const selection = brief.workerProfiles?.[item.position]
        if (selection) await tx.insert('worker-profile-selection', item.id, selection)
        const receipt: MainWorkReceipt = { version: 1, workBriefId: brief.id, workItemId: item.id, status: 'routing',
          nextStep: 'Router is establishing this work item.', createdAt: this.now() }
        await tx.insert('work-receipt', item.id, receipt)
      }
      await tx.insert('work-split', brief.id, split)
      await this.syncPlanReceipt(tx, normalizedBrief, items)
      return { split, items, brief: normalizedBrief }
    })
  }

  private async establishPlan(brief: MainWorkBrief, items: MainWorkItem[], signal: AbortSignal, binding?: WorkRouterBinding) {
    for (const item of items) {
      signal.throwIfAborted()
      const receipt = await this.options.storage.transaction(this.options.instanceId, async tx => {
        if (binding) await this.assertRouterGeneration(tx, binding)
        return this.cardReceipt(tx, brief, item)
      })
      if (!receipt || receipt.workBriefId !== brief.id || receipt.workItemId !== item.id || item.workBriefId !== brief.id) {
        throw new CoreError('INCOMPLETE_STATE', 'The saved plan has no matching work item receipt.')
      }
      if (receipt.status === 'routing' && receipt.ticketId) await this.acceptItem(brief, item, receipt.ticketId, binding)
      else if (receipt.status === 'routing') await this.establishItem(brief, item, signal, binding)
      else await this.publishUpdate(brief, item, receipt, undefined, [], binding)
    }
  }

  private async establishItem(brief: MainWorkBrief, item: MainWorkItem, signal: AbortSignal, binding?: WorkRouterBinding) {
    signal.throwIfAborted()
    let ticket: { ticketId: string }
    try {
      if (brief.attachments?.length) {
        if (!brief.environmentId) throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'Attached work has no exact Environment.')
        const granted = brief.attachments.filter(attachment => item.attachmentIds?.includes(attachment.id))
        if (!item.attachmentIds || granted.length !== item.attachmentIds.length) {
          throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'The work item has no valid attachment grant.')
        }
        const environmentId = brief.environmentId
        await this.options.storage.transaction(this.options.instanceId, tx =>
          this.checkAttachments(tx, granted, environmentId,
            brief.attachmentOwner?.actorId ?? this.options.source.actorId, brief.attachmentOwner?.clientId))
      }
      ticket = await this.options.createTicket(brief, item, binding)
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof CoreError) || ['COMMIT_UNKNOWN', 'STORAGE_UNAVAILABLE', 'STORAGE_CLOSED', 'QUEUE_FULL', 'LOCK_TIMEOUT',
        'RETRY_EXHAUSTED', 'HOST_LEASE_LOST', 'STALE_ROUTER', 'PROCESSING_PAUSED', 'EXECUTION_PAUSED'].includes(error.code)) throw error
      const receipt = await this.options.storage.transaction(this.options.instanceId, async tx => {
        if (binding) await this.assertRouterGeneration(tx, binding)
        const current = await this.cardReceipt(tx, brief, item)
        if (!current) throw new CoreError('INCOMPLETE_STATE', 'The work item receipt is missing.')
        if (current.status !== 'routing' || current.ticketId) return current
        const rejected: MainWorkReceipt = { version: 1, workBriefId: brief.id, workItemId: item.id, status: 'rejected', reason: error.code,
          nextStep: 'No Ticket was established for this item. Resolve the stated blocker before a new decision.', createdAt: this.now() }
        await tx.replace('work-receipt', item.id, rejected)
        await this.syncPlanReceiptByBriefIn(tx, brief)
        return rejected
      })
      if (receipt.ticketId) return this.acceptItem(brief, item, receipt.ticketId, binding)
      await this.publishUpdate(brief, item, receipt, undefined, [], binding)
      return receipt
    }
    return this.acceptItem(brief, item, ticket.ticketId, binding)
  }

  private async checkAttachments(tx: AsyncTx, attachments: MainWorkAttachment[], environmentId: string, actorId: string, clientId?: string) {
    const admitted = await resolveProductAttachments(tx, { instanceId: this.options.instanceId, actorId, environmentId,
      ...(clientId ? { clientId } : {}), ids: attachments.map(attachment => attachment.id) })
    for (let index = 0; index < attachments.length; index++) {
      const expected = attachments[index]!
      const actual = admitted.attachments[index]!
      if (canonicalJson(expected.asset) !== canonicalJson(actual.asset)
        || canonicalJson(expected.image ?? null) !== canonicalJson(actual.content.type === 'image' ? actual.content.attachment : null)) {
        throw new CoreError('REFERENCE_STALE', 'The work attachment no longer matches its original admission.')
      }
    }
  }

  private async acceptItem(brief: MainWorkBrief, item: MainWorkItem, ticketId: string, binding?: WorkRouterBinding) {
    const receipt = await this.options.storage.transaction(this.options.instanceId, async tx => {
      if (binding) await this.assertRouterGeneration(tx, binding)
      const stored = await tx.get<MainWorkReceipt>('work-receipt', item.id)
      if (!stored || stored.workBriefId !== brief.id || (stored.workItemId ?? brief.id) !== item.id || item.workBriefId !== brief.id) {
        throw new CoreError('INCOMPLETE_STATE', 'The Ticket has no matching work item receipt.')
      }
      const link = { workBriefId: brief.id, workItemId: item.id, ticketId }
      const forward = await tx.get<typeof link>('work-item-ticket', item.id)
      const back = await tx.get<typeof link>('work-ticket', ticketId)
      const matches = (index: typeof link) => index.workBriefId === brief.id && index.workItemId === item.id && index.ticketId === ticketId
      if (stored.status === 'rejected' || stored.ticketId && stored.ticketId !== ticketId
        || forward && !matches(forward) || back && !matches(back)) {
        throw new CoreError('IDENTITY_CONFLICT', 'The Ticket and work item have conflicting receipts.')
      }
      if (!back) await tx.insert('work-ticket', ticketId, link)
      if (!forward) await tx.insert('work-item-ticket', item.id, link)
      if (stored.status === 'accepted' && stored.ticketId) return stored
      const accepted: MainWorkReceipt = { version: 1, workBriefId: brief.id, workItemId: item.id, status: 'accepted', ticketId,
        nextStep: 'The Worker must complete this item and verify its acceptance criteria.', createdAt: this.now() }
      await tx.replace('work-receipt', item.id, accepted)
      await this.syncPlanReceiptByBriefIn(tx, brief)
      return accepted
    })
    await this.publishUpdate(brief, item, receipt, undefined, [], binding)
    return receipt
  }

  private async syncPlanReceiptByBriefIn(tx: AsyncTx, brief: MainWorkBrief) {
    const split = await tx.get<MainWorkSplit>('work-split', brief.id)
    if (!split) return
    const { items } = await this.readSplitIn(tx, split)
    await this.syncPlanReceipt(tx, brief, items)
  }

  private async syncPlanReceipt(tx: AsyncTx, brief: MainWorkBrief, items: MainWorkItem[]) {
    const prior = await tx.get<MainWorkReceipt>('work-receipt', brief.id)
    const receipts = await Promise.all(items.map(item => tx.get<MainWorkReceipt>('work-receipt', item.id)))
    const tickets = receipts.filter((receipt): receipt is MainWorkReceipt => !!receipt?.ticketId)
    const status = receipts.length > 0 && receipts.every(receipt => receipt?.status === 'accepted') ? 'accepted'
      : receipts.length > 0 && receipts.every(receipt => receipt?.status === 'rejected') ? 'rejected' : 'routing'
    const receipt: MainWorkReceipt = { version: 1, workBriefId: brief.id, status,
      ...(tickets.length ? { ticketIds: tickets.map(receipt => receipt.ticketId!) } : {}),
      nextStep: status === 'routing' ? 'Router is establishing the remaining independent work items.' : 'The independent work items have separate receipts below.',
      createdAt: prior?.createdAt ?? this.now() }
    if (prior) await tx.replace('work-receipt', brief.id, receipt)
    else await tx.insert('work-receipt', brief.id, receipt)
  }

  private async readPlanIn(tx: AsyncTx, workBriefId: string) {
    const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
    if (!brief) return { brief: undefined, split: undefined, items: [] as MainWorkItem[], conflict: undefined }
    const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
    const head = await tx.get<{ conflictId: string }>('work-plan-conflict-head', workBriefId)
    const conflict = head ? await tx.get<MainWorkPlanConflict>('work-plan-conflict', head.conflictId) : undefined
    if (brief.id !== workBriefId || split && (split.workBriefId !== workBriefId || brief.sourceEventId && split.sourceEventId !== brief.sourceEventId)
      || conflict && (conflict.workBriefId !== workBriefId || conflict.id !== head?.conflictId)) {
      throw new CoreError('INCOMPLETE_STATE', 'The saved plan does not match this WorkBrief.')
    }
    const items = split ? (await this.readSplitIn(tx, split)).items : []
    return { brief, split, items, conflict }
  }

  private readPlan(workBriefId: string) {
    return this.options.storage.transaction(this.options.instanceId, tx => this.readPlanIn(tx, workBriefId))
  }

  private async readSplit(workBriefId: string) {
    const plan = await this.readPlan(workBriefId)
    return plan.split ? { ...plan.split, items: plan.items } : undefined
  }

  private async readSplitIn(tx: AsyncTx, split: MainWorkSplit) {
    const items = await Promise.all(split.itemIds.map(async id => {
      const item = await tx.get<MainWorkItem>('work-item', id)
      if (!item || item.id !== id || item.workBriefId !== split.workBriefId || item.sourceEventId !== split.sourceEventId) {
        throw new CoreError('INCOMPLETE_STATE', 'The durable work plan is missing a matching decided item.')
      }
      return item
    }))
    return { split, items: items.sort((left, right) => left.position - right.position) }
  }

  private itemReceipt(itemId: string) {
    return this.options.storage.transaction(this.options.instanceId, tx => tx.get<MainWorkReceipt>('work-receipt', itemId))
  }

  private async isCurrent(notification: MainWorkNotification, transaction?: AsyncTx) {
    if (notification.update.id.startsWith('plan-question:')) {
      const check = (tx: AsyncTx) => planQuestionCurrentIn(tx, notification)
      return transaction ? check(transaction) : this.options.storage.transaction(this.options.instanceId, check)
    }
    if (notification.outcome?.status !== 'success') return true
    const { ticketId } = notification.receipt
    const { reportId } = notification.outcome
    if (!ticketId || !reportId) return false
    const check = (tx: AsyncTx) => isCurrentMainReport(tx, ticketId, reportId, false, this.options.jointAccess)
    if (transaction) return check(transaction)
    return this.options.storage.transaction(this.options.instanceId, check)
  }

  private async refreshTicket(ticketId: string, signal: AbortSignal) {
    const source = await this.options.storage.transaction(this.options.instanceId, async tx => {
      const index = await tx.get<{ workBriefId: string; workItemId?: string; ticketId?: string }>('work-ticket', ticketId)
      if (!index) return undefined
      const brief = await tx.get<MainWorkBrief>('work-brief', index.workBriefId)
      if (!brief || brief.id !== index.workBriefId || brief.instanceId !== tx.instanceId || index.ticketId && index.ticketId !== ticketId) return undefined
      const item = index.workItemId && index.workItemId !== brief.id
        ? await tx.get<MainWorkItem>('work-item', index.workItemId) : this.legacyItem(brief)
      if (!item || item.id !== (index.workItemId ?? brief.id) || item.workBriefId !== brief.id) return undefined
      const receipt = await this.cardReceipt(tx, brief, item)
      if (!receipt || receipt.ticketId !== ticketId) return undefined
      return { brief, item, receipt }
    })
    if (!source) return
    const snapshot = await this.options.readTicket(ticketId)
    const followUps = await this.options.storage.transaction(this.options.instanceId,
      transaction => this.followUpsForItem(transaction, source.item))
    const latestFollowUp = followUps.at(-1)
    const outcome = this.outcome(source.brief.id, source.item.id, snapshot, latestFollowUp)
    if (!outcome && latestFollowUp?.status !== 'handed-back') return
    const receipt = source.receipt.status === 'accepted' ? source.receipt
      : await this.acceptItem(source.brief, source.item, ticketId)
    const updateId = this.updateId(source.brief.id, source.item.id, receipt, outcome, followUps)
    if (await this.options.storage.transaction(this.options.instanceId, tx => tx.get('work-update', updateId))) return
    let recorded = false
    for (let handoffs = 0; handoffs <= 3 && !recorded; handoffs++) {
      const binding = await this.routerBinding(source.brief.routerSessionId, source.brief.id)
      const config = await this.options.routerProfile(source.brief, 'delivery', binding, ticketId, source.item.id)
      const attempt = await this.startRouterTurn(source.brief, 'update', config.revision, binding, undefined, undefined, config.roles.router)
      let result: Awaited<ReturnType<NativeSessions['run']>>
      let handoffReason: WorkRouterHandoff['reason'] | undefined
      try {
        result = await this.options.sessions.run({ role: 'router', sessionId: binding.sessionId, signal,
          ...(config.revalidate ? { revalidate: config.revalidate } : {}),
          ...(config.injectedSkills ? { injectedSkills: config.injectedSkills } : {}),
          profile: structuredClone(config.roles.router),
          stepBudget: routerStepBudget,
          phase: 'delivery', evidence: routerEvidence(this.options.storage, this.options.instanceId, binding),
          ...(binding.workBriefId ? { usageScope: { workBriefId: binding.workBriefId } } : {}),
          onBeforeModel: async () => {
            await this.options.storage.transaction(this.options.instanceId, transaction => this.assertRouterGeneration(transaction, binding))
            await this.options.recordRouterUse(binding.sessionId, config)
          },
          text: `${binding.handoff ? `${binding.handoff.context}\n\n` : ''}Return this bounded, verified work item state to Main. Call record_work_update once now for this notification, then finish the turn. Keep its source, stable item identity and follow-up delivery facts; no Worker transcript is included.\n${JSON.stringify({
            workBriefId: source.brief.id, workItemId: source.item.id, receipt, outcome, followUps,
          })}`,
          tools: [{ name: 'record_work_update', description: 'Record the supplied work status and evidence exactly and notify Main once.', parameters: {},
            execute: async () => { await this.publishUpdate(source.brief, source.item, receipt, outcome, followUps, binding, config.revalidateIn); recorded = true; return 'The bounded work update is queued for Main.' } }] })
        handoffReason = await this.routerHandoffReason(result, config.roles.router, attempt.contextWindowTokens)
        await this.finishRouterTurn(attempt, { ...result, status: recorded ? 'completed' : 'failed',
          ...(handoffReason ? { handoffReason } : {}) })
      } catch (error) {
        await this.finishRouterTurn(attempt, { status: 'failed', error }).catch(() => {})
        throw error
      }
      await clearRouterHandoffContext(this.options.storage, this.options.instanceId, binding, this.now)
      if (handoffReason) await this.rotateRouter(source.brief, binding, attempt, handoffReason)
      if (!recorded && !handoffReason) throw new CoreError('ROUTER_NOTICE_UNHANDLED', 'Router did not record the bounded work result.')
    }
    if (!recorded) throw new CoreError('ROUTER_NOTICE_UNHANDLED', 'Router did not record the bounded work result.')
  }

  private updateId(workBriefId: string, workItemId: string, receipt: MainWorkReceipt, outcome?: MainWorkOutcome,
    followUps: MainWorkFollowUpView[] = []) {
    const { updatedAt: _time, ...facts } = outcome ?? {}
    const followUpFacts = followUps.map(followUp => ({ id: followUp.id, status: followUp.status,
      persisted: followUp.persisted, adopted: followUp.adopted, delivery: followUp.delivery?.outcome ?? null,
      ownership: followUp.ownership?.state ?? null, reason: followUp.ownership?.reason ?? followUp.blockedReason ?? null }))
    return createHash('sha256').update(canonicalJson([workBriefId, workItemId, receipt, facts, followUpFacts])).digest('hex')
  }

  private async startRouterTurn(brief: MainWorkBrief, phase: WorkRouterTurn['phase'], configurationRevision: number,
    binding: WorkRouterBinding, sourceFactId?: string, messageId?: string, profile?: RoleConfigView['roles']['router']) {
    const prefix = `${JSON.stringify(['work-router-turn', brief.id])}:`
    const id = `${prefix}${randomUUID()}`
    const contextWindowTokens = profile ? await this.options.sessions.resolveContextWindow(profile.model) : undefined
    const turn: WorkRouterTurn = { version: 1, id, messageId: messageId ?? `work-router-turn:${id}`, workBriefId: brief.id,
      routerSessionId: binding.routerSessionId, sessionId: binding.sessionId, generation: binding.generation, phase, status: 'pending',
      ...(sourceFactId ? { sourceFactId } : {}), configurationRevision,
      ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }), budget: routerStepBudget,
      createdAt: this.now(), updatedAt: this.now() }
    await commandTransaction(this.options.storage, this.options.instanceId, async transaction => {
      await this.assertRouterGeneration(transaction, binding)
      await transaction.insert('work-router-turn', id, turn)
    })
    return turn
  }

  private async latestRouterTurn(workBriefId: string, phase: WorkRouterTurn['phase']) {
    const prefix = `${JSON.stringify(['work-router-turn', workBriefId])}:`
    return this.options.storage.transaction(this.options.instanceId, async transaction => {
      let cursor: string | undefined = prefix.slice(0, -1)
      let latest: WorkRouterTurn | undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page: { items: { id: string; value: WorkRouterTurn }[]; cursor?: string } = await transaction.scan<WorkRouterTurn>(
          'work-router-turn', { limit: 100, ...(cursor ? { after: cursor } : {}) })
        for (const item of page.items) {
          if (!item.id.startsWith(prefix)) return latest
          if (item.value.phase === phase && (!latest || item.value.createdAt > latest.createdAt)) latest = item.value
        }
        if (!page.cursor) return latest
        cursor = page.cursor
      }
      throw new CoreError('ROUTER_BUDGET', 'The Router observation scan exceeded its 1000-record budget.')
    })
  }

  private finishRouterTurn(turn: WorkRouterTurn, result: { status: 'completed' | 'failed'; sessionId?: string
    turnStartSeq?: number; turnEndSeq?: number; stepCount?: number; events?: readonly unknown[];
    handoffReason?: WorkRouterHandoff['reason']; error?: unknown }) {
    const failure = result.error && typeof result.error === 'object' ? result.error as { code?: unknown } : undefined
    const events = result.events as { type?: string; seq?: unknown; data?: { reason?: { kind?: unknown } } }[] | undefined
    const turnEnd = events?.findLast(event => event.type === 'turn/end'
      && (result.turnEndSeq === undefined || Number(event.seq) === result.turnEndSeq))
    const endReason = typeof turnEnd?.data?.reason?.kind === 'string' ? turnEnd.data.reason.kind : undefined
    return this.options.storage.transaction(this.options.instanceId, async transaction => {
      const current = await transaction.get<WorkRouterTurn>('work-router-turn', turn.id)
      if (!current) {
        throw new CoreError('INCOMPLETE_STATE', 'The Router observation attempt disappeared before completion.')
      }
      const state = await transaction.get<WorkRouterSessionState>('work-router-state', turn.routerSessionId ?? '')
      const stale = !state || state.sessionId !== turn.sessionId || state.generation !== turn.generation || !!state.pendingHandoffId
      const finished: WorkRouterTurn = { ...current, status: stale ? 'failed' : result.status,
        ...(result.sessionId ? { sessionId: result.sessionId } : {}),
        ...(result.turnStartSeq === undefined ? {} : { startSeq: result.turnStartSeq }),
        ...(result.turnEndSeq === undefined ? {} : { endSeq: result.turnEndSeq }),
        ...(result.stepCount === undefined ? {} : { stepCount: result.stepCount }),
        ...(endReason ? { endReason } : {}),
        ...(result.handoffReason ? { handoffReason: result.handoffReason } : {}),
        ...(stale ? { errorCode: 'STALE_ROUTER' }
          : result.status === 'failed' && typeof failure?.code === 'string' ? { errorCode: failure.code } : {}),
        updatedAt: this.now() }
      await transaction.replace('work-router-turn', turn.id, finished)
    })
  }

  private async publishUpdate(brief: MainWorkBrief, item: MainWorkItem, receipt: MainWorkReceipt, outcome?: MainWorkOutcome,
    followUps: MainWorkFollowUpView[] = [], binding?: WorkRouterBinding, revalidateIn?: (tx: AsyncTx) => Promise<void>) {
    return commandTransaction(this.options.storage, this.options.instanceId, async tx => {
      if (binding) await this.assertRouterGeneration(tx, binding)
      await revalidateIn?.(tx)
      const id = this.updateId(brief.id, item.id, receipt, outcome, followUps)
      if (await tx.get('work-update', id)) return
      if (!outcome && !followUps.length && await tx.get('work-update-head', item.id)) return
      if (outcome?.status === 'success' && (!outcome.reportId || !await isCurrentMainReport(tx, outcome.ticketId, outcome.reportId, false, this.options.jointAccess))) return
      const latestFollowUp = followUps.at(-1)
      const followUpHandback = latestFollowUp?.status === 'handed-back'
      const status = outcome?.status ?? (followUpHandback ? 'waiting' : receipt.status)
      const update: MainWorkUpdate = { version: 1, id, workBriefId: brief.id, workItemId: item.id, ...(receipt.ticketId ? { ticketId: receipt.ticketId } : {}),
        status, owner: outcome ? (['waiting', 'blocked', 'unknown'].includes(outcome.status) ? 'user' : 'router') : followUpHandback ? 'user' : 'router',
        summary: outcome?.summary ?? (followUpHandback && latestFollowUp
          ? `Worker handed back the follow-up: ${latestFollowUp.ownership?.reason ?? 'This direction is outside the original work.'}`
          : status === 'accepted' ? 'Router accepted this independent work item.' : 'Router declined this independent work item.'),
        needsDecision: ['waiting', 'blocked', 'unknown', 'rejected'].includes(status), createdAt: this.now() }
      const notification: MainWorkNotification = { mainId: brief.mainId, receipt, update, ...(outcome ? { outcome } : {}),
        ...(followUps.length ? { followUps } : {}) }
      await tx.insert('work-update', id, notification)
      if (!await tx.replace('work-update-head', item.id, update)) await tx.insert('work-update-head', item.id, update)
      if (outcome && !await tx.replace('work-outcome', item.id, outcome)) await tx.insert('work-outcome', item.id, outcome)
      await this.options.effects.enqueue(tx, { key: id, stream: 'notice', scope: `main:${brief.mainId}`, payload: { type: 'main-work-update', updateId: id } })
    })
  }

  async historyUpdate(tx: AsyncTx, mainId: string, updateId: string) {
    const notice = await tx.get<MainWorkNotification>('work-update', updateId)
    if (notice?.mainId !== mainId || notice.update?.id !== updateId || !notice.receipt) return undefined
    const { update, receipt, outcome } = notice
    const { workBriefId, workItemId, ticketId } = update
    const itemId = workItemId ?? workBriefId
    if (!workBriefId || !itemId || receipt.workBriefId !== workBriefId || (receipt.workItemId ?? workBriefId) !== itemId
      || receipt.ticketId !== ticketId || outcome && (outcome.workBriefId !== workBriefId || (outcome.workItemId ?? workBriefId) !== itemId
        || outcome.ticketId !== ticketId || outcome.status !== update.status)) return undefined
    // A sibling item can have an internally consistent receipt and the same Main reply text.
    if (updateId.startsWith('plan-question:')) {
      if (!await planQuestionCurrentIn(tx, notice)) return undefined
    } else if (this.updateId(workBriefId, itemId, receipt, outcome, notice.followUps) !== updateId) return undefined
    const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
    if (brief?.id !== workBriefId || brief.mainId !== mainId || brief.instanceId !== tx.instanceId) return undefined
    const split = await tx.get<MainWorkSplit>('work-split', workBriefId)
    const item = split ? await tx.get<MainWorkItem>('work-item', itemId) : this.legacyItem(brief)
    if (item?.id !== itemId || item.workBriefId !== workBriefId
      || split && (split.workBriefId !== workBriefId || !split.itemIds.includes(itemId))) return undefined
    const stored = await this.cardReceipt(tx, brief, item)
    if (!stored || stored.status !== receipt.status || stored.ticketId !== ticketId) return undefined
    if (receipt.status === 'rejected') {
      if (ticketId || update.status !== 'rejected' || outcome) return undefined
    } else {
      if (receipt.status !== 'accepted' || !ticketId) return undefined
      type Link = { workBriefId: string; workItemId?: string; ticketId?: string }
      const back = await tx.get<Link>('work-ticket', ticketId)
      if (back?.workBriefId !== workBriefId || (back.workItemId ?? workBriefId) !== itemId
        || (split || back.ticketId !== undefined) && back.ticketId !== ticketId) return undefined
      if (split) {
        const forward = await tx.get<Link>('work-item-ticket', itemId)
        if (forward?.workBriefId !== workBriefId || forward.workItemId !== itemId || forward.ticketId !== ticketId) return undefined
      }
      if (update.status === 'success' && (!outcome?.reportId || !await isCurrentMainReport(tx, ticketId, outcome.reportId, true, this.options.jointAccess))) return undefined
    }
    return { brief, workUpdate: { workBriefId, updateId, ...(workItemId ? { workItemId } : {}) } }
  }

  async list(mainId: string, messages: MainMessage[] = []): Promise<MainWorkCard[]> {
    identifier(mainId, 'mainId')
    const briefs: MainWorkBrief[] = []
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await this.options.storage.transaction(this.options.instanceId,
        transaction => transaction.scan<MainWorkBrief>('work-brief', { limit: 100, ...(cursor === undefined ? {} : { after: cursor }) }))
      briefs.push(...page.items.map(item => item.value).filter(brief => brief.mainId === mainId && brief.instanceId === this.options.instanceId))
      if (page.cursor === undefined) break
      cursor = page.cursor
      if (pageCount === 9) throw new CoreError('WORK_LIST_BUDGET', 'The Main work list exceeds its 1000-record read budget.')
    }
    const visible = new Set(messages.map(message => message.id))
    const updates = new Set(messages.map(message => message.workUpdate?.workBriefId))
    // Page by whole delegations. A single split can straddle the old 20-item cutoff.
    const recent = briefs.sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id))
      .filter((brief, index) => index < 20 || visible.has(brief.mainMessageId) || visible.has(`reply:${brief.mainMessageId}`)
        || updates.has(brief.id) || brief.sourceHandoffId && visible.has(`source-reply:${brief.sourceHandoffId}`))
    const sources = await Promise.all(recent.map(async brief => {
      const { split, items, conflict } = await this.readPlan(brief.id)
      return (split ? items : [this.legacyItem(brief)]).map(item => ({ brief, item, conflict }))
    }))
    const cards = await Promise.all(sources.flat().map(async ({ brief, item, conflict }) => {
      const card = await this.card(brief, item)
      if (card && item.position === 0 && conflict) {
        const { id, plannedFingerprint, attemptedFingerprint } = conflict
        card.planConflict = { id, plannedFingerprint, attemptedFingerprint }
      }
      return card
    }))
    return cards.filter((card): card is MainWorkCard => !!card)
      .sort((left, right) => left.brief.createdAt - right.brief.createdAt || left.brief.id.localeCompare(right.brief.id)
        || left.brief.position - right.brief.position)
  }

  async boardPage(mainId: string, options: { after?: string; limit?: number }) {
    const limit = options.limit ?? 25
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new CoreError('INVALID_INPUT', 'The Work board page size is between 1 and 50.')
    }
    if (options.after !== undefined) identifier(options.after, 'after')
    const page = await this.options.storage.transaction(this.options.instanceId,
      transaction => transaction.scan<MainWorkBrief>('work-brief', { ...options, limit }))
    const items: MainWorkCard[] = []
    for (const { value: brief } of page.items) {
      if (brief.mainId !== mainId || brief.instanceId !== this.options.instanceId) continue
      const split = await this.readSplit(brief.id)
      for (const item of split?.items ?? [this.legacyItem(brief)]) {
        const card = await this.card(brief, item)
        if (card) items.push(card)
      }
    }
    return { items, cursor: page.cursor }
  }

  async handoff(mainId: string): Promise<MainWorkHandoff> {
    identifier(mainId, 'mainId')
    const briefs: MainWorkBrief[] = []
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await this.options.storage.transaction(this.options.instanceId,
        transaction => transaction.scan<MainWorkBrief>('work-brief', { limit: 100, ...(cursor === undefined ? {} : { after: cursor }) }))
      briefs.push(...page.items.map(item => item.value).filter(brief => brief.mainId === mainId))
      if (page.cursor === undefined) break
      cursor = page.cursor
      if (pageCount === 9) throw new CoreError('WORK_HANDOFF_BUDGET', 'The Main handoff exceeds its 1000-WorkBrief budget.')
    }
    const refs = new Map<string, ContextRef>()
    const workIndex: MainWorkHandoff['workIndex'] = []
    for (const brief of briefs.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))) {
      const split = await this.readSplit(brief.id)
      const items = split?.items ?? [this.legacyItem(brief)]
      for (const item of items) {
        if (workIndex.length >= 1000) throw new CoreError('WORK_HANDOFF_BUDGET', 'The Main handoff exceeds its 1000-work-item budget.')
        const receipt = await this.itemReceipt(item.id)
          ?? await this.options.storage.transaction(this.options.instanceId, tx => tx.get<MainWorkReceipt>('work-receipt', brief.id))
        if (!receipt) throw new CoreError('INCOMPLETE_STATE', 'A Main work receipt is missing during handoff.')
        const projection = await this.options.storage.transaction(this.options.instanceId, async tx => {
          const ticketId = receipt.ticketId
          return {
            update: await tx.get<MainWorkUpdate>('work-update-head', item.id),
            outcome: await tx.get<MainWorkOutcome>('work-outcome', item.id),
            ticket: ticketId ? await tx.get<Work['ticket']>('ticket', ticketId) : undefined,
            intent: ticketId ? await tx.get<Work['intent']>('intent', ticketId) : undefined,
            setup: ticketId ? await tx.get<{ state?: string }>('setup', ticketId) : undefined,
          }
        })
        const ticketId = receipt.ticketId
        const status: MainWorkStatus = projection.ticket?.constraint?.kind === 'stopped' ? 'stopped'
          : projection.ticket?.constraint?.kind === 'waiting-human' ? 'waiting'
            : projection.setup?.state === 'failed' ? 'blocked'
              : projection.intent?.reason === 'recovery-blocked' || projection.intent?.reason === 'recovery-exhausted' ? 'unknown'
                : projection.outcome?.status ?? projection.update?.status ?? receipt.status
        const evidenceRefs: ContextRef[] = ticketId ? [
          { kind: 'ticket', ticketId },
          { kind: 'trigger', ticketId },
          ...(projection.outcome?.reportId ? [{ kind: 'report' as const, ticketId, id: projection.outcome.reportId }] : []),
          ...(status === 'waiting' ? [{ kind: 'attention' as const, ticketId }] : []),
        ] : []
        for (const ref of evidenceRefs) refs.set(canonicalJson(ref), structuredClone(ref))
        workIndex.push({
          workBriefId: brief.id,
          workItemId: item.id,
          ...(ticketId ? { ticketId } : {}),
          goal: item.goal,
          constraints: item.constraints,
          acceptanceCriteria: item.acceptanceCriteria,
          status,
          evidenceRefs,
        })
      }
    }
    return { workIndex, evidenceRefs: [...refs.values()] }
  }

  async evidence(mainId: string, request: MainEvidenceRequest): Promise<MainEvidenceCard> {
    if (!request || Object.keys(request).some(key => !['workItemId', 'ref', 'after', 'maxBytes'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Main evidence accepts one workItemId, reference and bounded page only.')
    }
    identifier(mainId, 'mainId')
    identifier(request.workItemId, 'workItemId')
    const receipt = await this.options.storage.transaction(this.options.instanceId, async tx => {
      const item = await tx.get<MainWorkItem>('work-item', request.workItemId)
      const brief = await tx.get<MainWorkBrief>('work-brief', item?.workBriefId ?? request.workItemId)
      if (!brief || brief.mainId !== mainId || brief.instanceId !== this.options.instanceId
        || !item && await tx.get('work-split', brief.id)) {
        throw new CoreError('NOT_FOUND', 'The requested Main work item is unavailable.')
      }
      return this.cardReceipt(tx, brief, item ?? this.legacyItem(brief))
    })
    if (!receipt || receipt.status !== 'accepted' || !receipt.ticketId) {
      throw new CoreError('WORK_NOT_ACCEPTED', 'Evidence is available only after the Router accepts this work item.')
    }
    const card = await this.options.readContext({
      ticketId: receipt.ticketId,
      ref: { ...request.ref, ticketId: receipt.ticketId },
      ...(request.after === undefined ? {} : { after: request.after }),
      ...(request.maxBytes === undefined ? {} : { maxBytes: request.maxBytes }),
    })
    const originalBytes = Buffer.byteLength(JSON.stringify(card.facts))
    if (originalBytes <= 4096) return { ...card, factsBytes: originalBytes, factsTruncated: false }
    const facts: Record<string, unknown> = {}
    const entries = Object.entries(card.facts)
    for (const [key, value] of entries.slice(0, 7)) {
      const encoded = JSON.stringify(value)
      const bytes = Buffer.byteLength(encoded)
      facts[key] = bytes <= 512 ? value : {
        kind: 'truncated-fact',
        type: Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value,
        ...(Array.isArray(value) ? { count: value.length } : {}),
        bytes,
        preview: encoded.slice(0, 96),
      }
    }
    if (entries.length > 7) facts.truncatedKeys = {
      keys: entries.slice(7, 27).map(([key]) => key),
      omitted: Math.max(0, entries.length - 27),
    }
    const boundedBytes = Buffer.byteLength(JSON.stringify(facts))
    if (boundedBytes > 4096) {
      const fallback = { truncated: true, originalBytes }
      return { ...card, facts: fallback, factsBytes: Buffer.byteLength(JSON.stringify(fallback)), factsTruncated: true }
    }
    return { ...card, facts, factsBytes: boundedBytes, factsTruncated: true }
  }

  async detail(mainId: string, workItemId: string) {
    identifier(workItemId, 'workItemId')
    const { brief, item } = await this.options.storage.transaction(this.options.instanceId, async tx => {
      const record = await tx.get<MainWorkItem>('work-item', workItemId)
      const briefId = record?.workBriefId ?? workItemId
      const brief = await tx.get<MainWorkBrief>('work-brief', briefId)
      const split = await tx.get<MainWorkSplit>('work-split', briefId)
      if (!brief || brief.id !== briefId || brief.instanceId !== tx.instanceId || brief.mainId !== mainId
        || split && (split.workBriefId !== briefId || !split.itemIds.includes(workItemId) || record?.id !== workItemId)
        || !split && workItemId !== brief.id) {
        throw new CoreError('NOT_FOUND', 'This work item is unavailable in the selected conversation.')
      }
      return { brief, item: record ?? this.legacyItem(brief) }
    })
    const card = await this.card(brief, item)
    if (!card) throw new CoreError('NOT_FOUND', 'This work item is unavailable in the selected conversation.')
    return { card, briefGoal: brief.goal }
  }

  async query(mainId: string, selector: { workBriefId?: string; workItemId?: string }) {
    identifier(mainId, 'mainId')
    if (!selector.workBriefId && !selector.workItemId || selector.workBriefId && selector.workItemId) {
      throw new CoreError('INVALID_INPUT', 'Query one work item or one WorkBrief.')
    }
    if (selector.workItemId) {
      identifier(selector.workItemId, 'workItemId')
      const { brief, item } = await this.options.storage.transaction(this.options.instanceId, async tx => {
        const id = selector.workItemId!
        const item = await tx.get<MainWorkItem>('work-item', id)
        const brief = await tx.get<MainWorkBrief>('work-brief', item?.workBriefId ?? id)
        if (!item && brief?.id === id && !await tx.get('work-split', id)) return { item: this.legacyItem(brief), brief }
        return { item, brief }
      })
      if (!item || !brief || brief.mainId !== mainId || brief.instanceId !== this.options.instanceId) {
        throw new CoreError('NOT_FOUND', 'This work item is not available in the current Main Instance.')
      }
      return this.card(brief, item)
    }
    const briefId = selector.workBriefId!
    identifier(briefId, 'workBriefId')
    const { brief, split } = await this.readPlan(briefId)
    if (!brief || brief.mainId !== mainId || brief.instanceId !== this.options.instanceId) {
      throw new CoreError('NOT_FOUND', 'This work item is not available in the current Main Instance.')
    }
    if (split) return this.plan(mainId, briefId)
    const receipt = await this.options.storage.transaction(this.options.instanceId, tx => tx.get<MainWorkReceipt>('work-receipt', brief.id))
    if (!receipt) throw new CoreError('INCOMPLETE_STATE', 'The Main WorkReceipt is missing.')
    return this.card(brief, this.legacyItem(brief))
  }

  async followUp(request: MainWorkFollowUpRequest): Promise<MainWorkFollowUpView> {
    return commandTransaction(this.options.storage, this.options.instanceId,
      transaction => this.followUpIn(transaction, request))
  }

  async followUpIn(transaction: AsyncTx, request: MainWorkFollowUpRequest,
    origin?: { sequence: number; ticketId: string }): Promise<MainWorkFollowUpView> {
    if (!request || Object.keys(request).some(key => !['commandId', 'mainId', 'mainSessionId', 'mainMessageId',
      'originalUserText', 'workItemId', 'text', 'reason', 'pathGrants'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A Main follow-up accepts only its source and one exact work item.')
    }
    identifier(request.commandId, 'commandId')
    identifier(request.mainId, 'mainId')
    identifier(request.mainSessionId, 'mainSessionId')
    identifier(request.mainMessageId, 'mainMessageId')
    identifier(request.workItemId, 'workItemId')
    if (!this.options.source.allowedActorIds.includes(this.options.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot follow up Main work.')
    }
    const originalUserText = boundedText(request.originalUserText, 'The Main follow-up source text', 32768)
    const text = boundedText(request.text, 'The Main follow-up direction', 32768)
    const reason = request.reason === undefined ? 'The user explicitly directed this work item from its Main conversation.'
      : boundedText(request.reason, 'The Main follow-up reason', 2048)
    const pathGrants = normalizePathGrants(request.pathGrants)
    const key = commandKey(this.options.source, request.commandId)
    await this.verifyFollowUpSource(transaction, request, originalUserText, origin?.sequence)
    const { item, brief, ticketId } = await this.followUpTarget(transaction, request)
    if (pathGrants?.length && brief.environmentId && this.options.environmentKind?.(brief.environmentId) !== 'local') {
      throw new CoreError('ENVIRONMENT_DENIED', 'Path grants apply only to a local work item.')
    }
    if (origin && ticketId !== origin.ticketId) {
      throw new CoreError('TICKET_VERSION_CONFLICT', 'The accepted Ticket changed. Refresh the Work board.')
    }
    const fingerprint = this.followUpFingerprint(request, originalUserText, item, ticketId, text, reason, pathGrants)
    const prior = await transaction.get<{ fingerprint: string; followUpId: string }>('work-follow-up-command', key)
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new CoreError('IDENTITY_CONFLICT', 'This Main follow-up identity was already used for different direction.')
      }
      const record = await transaction.get<MainWorkFollowUp>('work-follow-up', followUpKey(item.id, prior.followUpId))
      if (!record) throw new CoreError('INCOMPLETE_STATE', 'The accepted Main follow-up is missing.')
      return this.followUpView(transaction, record)
    }
    const assignment = await transaction.get<Assignment>('assignment', ticketId)
    await assertExpectedPairingIn(transaction, this.options.workspaces?.(), brief, assignment)
    const followUpId = randomUUID()
    const attachment = await this.options.applyFollowUp(transaction, {
      ticketId, followUpId, text, authorId: this.options.source.actorId, reason, ...(pathGrants ? { pathGrants } : {}),
    })
    const record = this.followUpRecord(followUpId, request, originalUserText, item, brief, ticketId, text, reason, attachment, pathGrants)
    await transaction.insert('work-follow-up', followUpKey(item.id, record.id), record)
    await transaction.insert('work-follow-up-command', key, { fingerprint, followUpId: record.id })
    return this.followUpView(transaction, record)
  }

  async recordAttentionAnswer(event: { ticketId: string; attentionId: string; attentionVersion: number;
    assignmentId: string; sessionId: string; commandId: string; actorId: string; answer: string; answeredAt: number; inputId: string }) {
    return commandTransaction(this.options.storage, this.options.instanceId,
      tx => this.recordAttentionAnswerIn(tx, event))
  }

  async recordAttentionAnswerIn(tx: AsyncTx, event: { ticketId: string; attentionId: string; attentionVersion: number;
    assignmentId: string; sessionId: string; commandId: string; actorId: string; answer: string; answeredAt: number; inputId: string }) {
    const index = await tx.get<{ workBriefId: string; workItemId: string }>('work-ticket', event.ticketId)
    if (!index?.workItemId) return undefined
    const brief = await tx.get<MainWorkBrief>('work-brief', index.workBriefId)
    const item = await tx.get<MainWorkItem>('work-item', index.workItemId)
    const receipt = await tx.get<MainWorkReceipt>('work-receipt', index.workItemId)
    if (!brief || !item || receipt?.status !== 'accepted' || receipt.ticketId !== event.ticketId) return undefined
    const id = createHash('sha256').update(canonicalJson(['main-attention-answer-v1', this.options.instanceId,
      event.ticketId, event.attentionId, event.attentionVersion, event.commandId])).digest('hex')
    const existing = await tx.get<MainAttentionAnswerFact>('work-attention-answer', id)
    if (existing) return existing
    const fact: MainAttentionAnswerFact = {
      version: 1,
      id,
      instanceId: this.options.instanceId,
      ticketId: event.ticketId,
      workBriefId: brief.id,
      workItemId: item.id,
      attentionId: event.attentionId,
      attentionVersion: event.attentionVersion,
      assignmentId: event.assignmentId,
      sessionId: event.sessionId,
      commandId: event.commandId,
      actorId: event.actorId,
      answer: event.answer.slice(0, 2048),
      inputId: event.inputId,
      answeredAt: event.answeredAt,
    }
    const update: MainWorkUpdate = {
      version: 1,
      id,
      workBriefId: brief.id,
      workItemId: item.id,
      ticketId: event.ticketId,
      status: 'running',
      owner: 'user',
      summary: `Authorized answer v${event.attentionVersion} was recorded for ${event.attentionId}; the same Worker Assignment continues.`,
      needsDecision: false,
      createdAt: event.answeredAt,
    }
    const notification: MainWorkNotification = { mainId: brief.mainId, receipt, update }
    await tx.insert('work-attention-answer', id, fact)
    await tx.insert('work-update', id, notification)
    if (!await tx.replace('work-update-head', item.id, update)) await tx.insert('work-update-head', item.id, update)
    await this.options.effects.enqueue(tx, { key: `attention-router:${id}`, stream: 'notice', scope: `router:${event.ticketId}`,
      payload: { type: 'work-attention-answer', factId: id, ticketId: event.ticketId } })
    return fact
  }

  private async verifyFollowUpSource(transaction: AsyncTx, request: MainWorkFollowUpRequest, originalUserText: string, sequence?: number) {
    const mainState = await transaction.get<{ mainId: string; mainSessionId: string }>('main-state', 'main')
    if (mainState?.mainId !== request.mainId || mainState.mainSessionId !== request.mainSessionId) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Main follow-up source does not belong to the current Main conversation.')
    }
    type SourceMessage = { id: string; role: 'user' | 'main'; text: string; directionCommand?: string }
    let sourceMessage = sequence === undefined ? undefined
      : await transaction.get<SourceMessage>('main-message', String(sequence).padStart(16, '0'))
    let cursor: string | undefined
    for (let pageCount = 0; sequence === undefined && pageCount < 10; pageCount++) {
      const page = await transaction.scan<SourceMessage>('main-message',
        { limit: 100, ...(cursor === undefined ? {} : { after: cursor }) })
      sourceMessage = page.items.find(entry => entry.value.id === request.mainMessageId)?.value
      if (sourceMessage || !page.cursor) break
      cursor = page.cursor
      if (pageCount === 9) throw new CoreError('MAIN_HISTORY_BUDGET', 'The Main follow-up source scan exceeded its 1000-message budget.')
    }
    if (sourceMessage?.id !== request.mainMessageId || sourceMessage.role !== 'user'
      || !await this.matchesFollowUpSource(transaction, sourceMessage, originalUserText)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'A Main follow-up must cite the exact current Main user message.')
    }
  }

  private async matchesFollowUpSource(tx: AsyncTx, message: { id: string; text: string; directionCommand?: string }, text: string) {
    if (message.text) return message.text.trim() === text
    if (message.directionCommand) {
      const direction = await tx.get<{ receipt: MainWorkFollowUpView }>('main-work-direction', message.directionCommand)
      return direction?.receipt.source.id === message.id && direction.receipt.originalUserText === text
    }
    if (message.id.startsWith('main-source-message:')) {
      const handoff = await tx.get<MainSourceHandoff>('main-source-handoff', message.id.slice('main-source-message:'.length))
      return handoff?.text.trim() === text
    }
    const link = await tx.get<{ commandKey: string }>('main-message-command', message.id)
    const command = link && await tx.get<{ messageId: string; text?: string; inputDigest?: string }>('main-command', link.commandKey)
    return command?.messageId === message.id && (command.inputDigest
      ? createHash('sha256').update(text).digest('hex') === command.inputDigest : command.text?.trim() === text)
  }

  private async followUpTarget(transaction: AsyncTx, request: MainWorkFollowUpRequest) {
    const item = await transaction.get<MainWorkItem>('work-item', request.workItemId)
    const brief = item ? await transaction.get<MainWorkBrief>('work-brief', item.workBriefId) : undefined
    if (!item || !brief || brief.mainId !== request.mainId || brief.instanceId !== this.options.instanceId) {
      throw new CoreError('NOT_FOUND', 'The named work item is not available in the current Main Instance.')
    }
    const receipt = await transaction.get<MainWorkReceipt>('work-receipt', item.id)
      ?? await transaction.get<MainWorkReceipt>('work-receipt', brief.id)
    const ticketIndex = await transaction.get<{ ticketId: string }>('work-item-ticket', item.id)
    const ticketId = receipt?.status === 'accepted' ? receipt.ticketId ?? ticketIndex?.ticketId : undefined
    if (!receipt || receipt.status !== 'accepted' || !ticketId) {
      throw new CoreError('WORK_NOT_ACCEPTED', 'Only accepted, established work can receive a Main follow-up.')
    }
    return { item, brief, ticketId }
  }

  private followUpFingerprint(request: MainWorkFollowUpRequest, originalUserText: string, item: MainWorkItem,
    ticketId: string, text: string, reason: string, pathGrants?: PathGrant[]) {
    return createHash('sha256').update(canonicalJson([pathGrants ? 'main-work-follow-up-v2' : 'main-work-follow-up-v1', this.options.instanceId,
      request.mainId, request.mainSessionId, request.mainMessageId, originalUserText, item.id, item.workBriefId,
      item.sourceEventId, ticketId, text, reason, ...(pathGrants ? [pathGrants] : [])])).digest('hex')
  }

  private followUpRecord(followUpId: string, request: MainWorkFollowUpRequest, originalUserText: string, item: MainWorkItem,
    brief: MainWorkBrief, ticketId: string, text: string, reason: string, attachment: MainFollowUpAttachment,
    pathGrants?: PathGrant[]): MainWorkFollowUp {
    return {
      id: followUpId,
      version: 1,
      instanceId: this.options.instanceId,
      commandId: request.commandId,
      authorization: { kind: 'authorized-main-actor', sourceInstanceId: this.options.source.sourceInstanceId,
        actorId: this.options.source.actorId },
      mainId: brief.mainId,
      mainSessionId: request.mainSessionId,
      originalUserText,
      workBriefId: brief.id,
      workItemId: item.id,
      originalSourceEventId: item.sourceEventId,
      ticketId,
      text,
      reason,
      source: { kind: 'main-message', id: request.mainMessageId },
      routing: 'direct-to-original',
      directionVersion: attachment.directionVersion,
      ...(pathGrants ? { pathGrants: structuredClone(pathGrants) } : {}),
      attachment: attachment.status,
      ...(attachment.inputId ? { inputId: attachment.inputId } : {}),
      ...(attachment.ownershipId ? { ownershipId: attachment.ownershipId } : {}),
      ...(attachment.reason ? { blockedReason: attachment.reason } : {}),
      createdAt: this.now(),
    }
  }

  private async followUpView(transaction: AsyncTx, record: MainWorkFollowUp): Promise<MainWorkFollowUpView> {
    const input = record.inputId ? await transaction.get<WorkInput>('work-input', record.inputId) : undefined
    const ownership = record.ownershipId
      ? await transaction.get<WorkOwnership>('work-ownership', record.ownershipId)
      : undefined
    const delivery = input?.delivery
    const completed = delivery?.completedAt !== undefined
    const status: MainWorkFollowUpStatus = record.attachment === 'stopped' ? 'stopped'
      : record.attachment === 'waiting' ? 'waiting'
        : delivery?.exhaustedAt !== undefined ? 'expired'
          : completed && delivery.outcome === 'ready' ? 'ready'
            : completed && delivery.outcome === 'attention' ? 'waiting'
              : completed && delivery?.outcome === 'handback' || ownership?.state === 'handed-back' ? 'handed-back'
                : delivery?.persistedAt !== undefined ? 'persisted'
                  : delivery?.claimedAt !== undefined ? 'delivering'
                    : 'queued'
    return {
      ...record,
      status,
      persisted: delivery?.persistedAt !== undefined,
      adopted: completed && (delivery.outcome === 'ready' || delivery.outcome === 'attention'),
      ...(delivery ? { delivery: structuredClone(delivery) } : {}),
      ...(ownership ? { ownership: structuredClone(ownership) } : {}),
      ...(ownership?.reason || record.blockedReason
        ? { displayReason: ownership?.reason ?? record.blockedReason } : {}),
    }
  }

  private async followUpsForItem(transaction: AsyncTx, item: MainWorkItem): Promise<MainWorkFollowUpView[]> {
    const records = await this.readFollowUpsForItem(transaction, item.id)
    const views: MainWorkFollowUpView[] = []
    for (const record of records.sort((left, right) => left.createdAt - right.createdAt).slice(-10)) {
      views.push(await this.followUpView(transaction, record))
    }
    return views
  }

  private async readFollowUpsForItem(transaction: AsyncTx, workItemId: string): Promise<MainWorkFollowUp[]> {
    const prefix = followUpPrefix(workItemId)
    const records: MainWorkFollowUp[] = []
    let cursor = prefix
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<MainWorkFollowUp>('work-follow-up', { limit: 100, after: cursor })
      for (const entry of page.items) {
        if (!entry.id.startsWith(prefix)) return records
        const record = entry.value
        records.push(record)
      }
      if (!page.cursor || !page.cursor.startsWith(prefix)) break
      cursor = page.cursor
      if (pageCount === 9) throw new CoreError('WORK_FOLLOW_UP_BUDGET', 'The Main follow-up list exceeds its 1000-record budget.')
    }
    return records
  }

  private async cardReceipt(tx: AsyncTx, brief: MainWorkBrief, item: MainWorkItem) {
    const receipt = await tx.get<MainWorkReceipt>('work-receipt', item.id)
    if (!receipt || receipt.workBriefId !== brief.id || (receipt.workItemId ?? brief.id) !== item.id) return undefined
    if (receipt.status === 'rejected' || item.id === brief.id) return receipt
    // Ticket creation commits both indexes before the Router can finish the receipt.
    type Link = { workBriefId: string; workItemId: string; ticketId: string }
    const link = await tx.get<Link>('work-item-ticket', item.id)
    if (!link) {
      // A pre-split single item can have just its accepted receipt.
      if (receipt.ticketId && await tx.get('work-split', brief.id)) return undefined
      return receipt
    }
    if (link.workBriefId !== brief.id || link.workItemId !== item.id || !link.ticketId
      || receipt.ticketId && receipt.ticketId !== link.ticketId) return undefined
    const back = await tx.get<Link>('work-ticket', link.ticketId)
    if (back?.workBriefId !== brief.id || back.workItemId !== item.id || back.ticketId !== link.ticketId) return undefined
    return receipt.ticketId ? receipt : { ...receipt, ticketId: link.ticketId }
  }

  private async card(brief: MainWorkBrief, item: MainWorkItem): Promise<MainWorkCard | undefined> {
    if (item.workBriefId !== brief.id) return undefined
    const cardBrief: MainWorkCardBrief = { id: brief.id, workItemId: item.id, sourceEventId: item.sourceEventId,
      position: item.position, mainMessageId: brief.mainMessageId, goal: item.goal, constraints: item.constraints, acceptanceCriteria: item.acceptanceCriteria,
      planned: item.id !== brief.id,
      ...(brief.workerProfiles?.[item.position] ? { workerProfile: brief.workerProfiles[item.position]! } : {}),
      ...(brief.template ? { template: brief.template } : {}),
      ...(brief.sourceHandoffId ? { sourceHandoffId: brief.sourceHandoffId } : {}),
      ...(item.position === 0 ? { requestedItems: brief.requestedItems ?? [{ goal: brief.goal, constraints: brief.constraints,
        acceptanceCriteria: brief.acceptanceCriteria }] } : {}),
      ...(item.attachmentIds ? { attachmentIds: item.attachmentIds } : {}),
      configurationRevision: brief.configurationRevision, target: brief.target ?? 'local-only',
      ...(brief.capabilities ? { capabilities: [...brief.capabilities] } : {}),
      ...(brief.pathGrants?.length ? { pathGrants: structuredClone(brief.pathGrants) } : {}),
      ...(brief.environmentId ? { environmentId: brief.environmentId } : {}),
      ...(brief.expectedPairedAt !== undefined ? { expectedPairedAt: brief.expectedPairedAt } : {}),
      ...(brief.workspace ? { workspace: structuredClone(brief.workspace), directory: brief.workspace.directory }
        : brief.environmentId && this.options.environmentRoot?.(brief.environmentId)
        ? { directory: this.options.environmentRoot(brief.environmentId)! } : {}),
      createdAt: brief.createdAt }
    const projection = await this.options.storage.transaction(this.options.instanceId, async tx => {
      const receipt = await this.cardReceipt(tx, brief, item)
      if (!receipt) return undefined
      const origin = receipt.status === 'accepted' && brief.mainSessionId
        ? await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId) : undefined
      const reviewTarget = !origin || origin.mainId === brief.mainId && origin.sessionId === brief.mainSessionId
        ? { instanceId: brief.instanceId, mainId: brief.mainId, conversationId: origin?.conversationId ?? 'main' } : undefined
      const update = await tx.get<MainWorkUpdate>('work-update-head', item.id)
      const answer = update?.owner === 'user' && update.status === 'running'
        ? await tx.get<MainAttentionAnswerFact>('work-attention-answer', update.id) : undefined
      return { receipt, reviewTarget, update, answer,
        outcome: await tx.get<MainWorkOutcome>('work-outcome', item.id), followUps: await this.followUpsForItem(tx, item) }
    })
    if (!projection) return { brief: cardBrief, status: 'unknown',
      receipt: { status: 'missing', workBriefId: brief.id, workItemId: item.id, nextStep: 'Work receipt unavailable.' } }
    const { receipt } = projection
    const followUps = projection.followUps.length ? { followUps: projection.followUps } : {}
    if (!receipt.ticketId || receipt.status !== 'accepted') return { brief: cardBrief, receipt, status: receipt.status,
      ...(projection.update ? { update: projection.update } : {}), ...followUps }
    const snapshot = await this.options.readTicket(receipt.ticketId)
    const latestFollowUp = projection.followUps.at(-1)
    const current = this.outcome(brief.id, item.id, snapshot, latestFollowUp)
    const persisted = !!current && projection.outcome?.status === current.status && projection.outcome.reportId === current.reportId
      && projection.outcome.ticketId === receipt.ticketId && projection.outcome.workBriefId === brief.id
      && (projection.outcome.workItemId ?? brief.id) === item.id && projection.outcome.evidence === current.evidence
    let outcome = persisted ? projection.outcome : current
    if (outcome?.status === 'success' && brief.delivery && await this.options.storage.transaction(this.options.instanceId,
      tx => jointDeliveryBlockedIn(tx, receipt.ticketId!))) {
      outcome = { ...outcome, status: 'waiting', summary: 'The branch has reported its result. Joint delivery is awaiting verification.',
        nextStep: 'Review the written combination and authorize the joining Ticket.' }
    }
    const snapshotStatus = this.status(snapshot)
    const { answer } = projection
    const question = snapshot.control?.attention
    const answered = answer && snapshotStatus === 'pending' && question?.status === 'answered'
      && question.id === answer.attentionId && question.version === answer.attentionVersion
      && question.assignmentId === answer.assignmentId && question.sessionId === answer.sessionId
      && snapshot.control?.assignment?.id === answer.assignmentId && answer.ticketId === receipt.ticketId
      && answer.workItemId === item.id && answer.workBriefId === brief.id
    const update = persisted || !current && (answered || projection.update?.status === 'accepted' || projection.update?.status === snapshotStatus
      || latestFollowUp?.status === 'handed-back' && projection.update?.status === 'waiting') ? projection.update : undefined
    const authoritative = ['stopped', 'waiting', 'blocked', 'unknown'].includes(snapshotStatus)
    const phase = authoritative ? snapshotStatus
      : latestFollowUp ? followUpCardStatus[latestFollowUp.status]
        : outcome?.status ?? (snapshotStatus === 'success' ? 'unknown' : snapshotStatus)
    const status = phase === 'running' && snapshot.progress?.running === false ? 'pending' : phase
    return { brief: cardBrief, receipt, status,
      ...(update ? { update } : {}), ...(outcome ? { outcome } : {}), ...followUps,
      ...(snapshot.progress ? { progress: snapshot.progress } : {}),
      ...(snapshot.progress?.report && projection.reviewTarget ? { reviewTarget: projection.reviewTarget } : {}),
      ...(snapshot.executionLocation === undefined ? {} : { executionLocation: snapshot.executionLocation }),
      ...(snapshot.executionSelection ? { executionSelection: snapshot.executionSelection } : {}),
      ...(snapshot.control ? { control: { ...snapshot.control, workItemId: item.id } } : {}) }
  }

  private legacyItem(brief: MainWorkBrief): MainWorkItem {
    return { id: brief.id, version: 1, workBriefId: brief.id, sourceEventId: brief.sourceEventId ?? `legacy-main-source:${brief.id}`,
      position: 0, goal: brief.goal, constraints: brief.constraints, acceptanceCriteria: brief.acceptanceCriteria, createdAt: brief.createdAt }
  }

  private status(snapshot: MainWorkTicketSnapshot): MainWorkStatus {
    if (snapshot.setupCode) return 'blocked'
    if (snapshot.status === 'waiting-human') return 'waiting'
    if (snapshot.status === 'stopped' || snapshot.status === 'stopping') return 'stopped'
    // A target retry commits the pending Assignment before the Worker refreshes the previous intent.
    if (snapshot.reason === 'environment-waiting' && !snapshot.control?.assignment) return 'blocked'
    if (snapshot.reason === 'recovery-blocked' || snapshot.reason === 'recovery-exhausted') return 'unknown'
    if (snapshot.status === 'unknown') return 'unknown'
    if (snapshot.status === 'ready' && snapshot.report) return 'success'
    if (snapshot.reason === 'worker-idle' || snapshot.reason === 'worker-failed' || snapshot.lifecycle === 'ended') return 'failed'
    if (snapshot.status === 'ready') return 'unknown'
    return snapshot.status
  }

  private outcome(workBriefId: string, workItemId: string, snapshot: MainWorkTicketSnapshot,
    latestFollowUp?: MainWorkFollowUpView): MainWorkOutcome | undefined {
    const report = snapshot.report
    const status = this.status(snapshot)
    if (latestFollowUp?.status === 'handed-back' && latestFollowUp.directionVersion === snapshot.control?.ticketVersion) {
      const delivery = latestFollowUp.delivery
      const idleAfterHandback = status === 'failed' && snapshot.lifecycle === 'open' && snapshot.reason === 'worker-idle'
        && delivery?.outcome === 'handback' && delivery.assignmentId === snapshot.control.assignment?.id
      if (status === 'success' || idleAfterHandback) return undefined
    }
    if (report && status === 'success') return { version: 1, workBriefId, workItemId, ticketId: snapshot.ticketId, status: 'success',
      summary: report.result.slice(0, 2048), evidence: report.evidence.slice(0, 2048),
      artifacts: report.artifacts.slice(0, 10).map(({ path, bytes, sha256, reference }) => ({ path, bytes, sha256, ...(reference === undefined ? {} : { reference }) })),
      ...(report.view ? { view: structuredClone(report.view) } : {}),
      reportId: report.id, nextStep: 'Review the verified result and artifact references.', updatedAt: this.now() }
    if (status === 'blocked' && snapshot.reason === 'environment-waiting' && !snapshot.setupCode) {
      const selection = snapshot.executionSelection
      const reason = selection?.ticketId === snapshot.ticketId && selection.status === 'waiting' ? selection.reason : undefined
      return { version: 1, workBriefId, workItemId, ticketId: snapshot.ticketId, status,
        summary: 'Waiting for an execution environment', evidence: reason?.slice(0, 2048) || 'Waiting for an eligible Environment',
        nextStep: 'Check the execution target and retry when it is available.', artifacts: [], updatedAt: this.now() }
    }
    const details = {
      blocked: ['The Worker could not prepare the configured local workspace.', `Setup status: ${snapshot.setupCode ?? snapshot.reason}.`, 'Resolve the workspace blocker before retrying.'],
      waiting: ['The Worker is waiting for an authorized answer.', 'See the work question attached to this Ticket.', 'Answer the current work question.'],
      stopped: ['This work is stopped or stopping.', 'No completion is inferred from a stop request.', 'Check the confirmed stop state before resuming.'],
      unknown: ['The work result could not be confirmed.', 'No current verified result can be accepted.', 'Reconcile the original work before retrying.'],
      failed: ['The Worker ended without a verified result.', 'No ready report was recorded for the current Assignment.', 'Review the failure before deciding whether to retry.'],
    } as const
    if (!(status in details)) return undefined
    const [summary, evidence, nextStep] = details[status as keyof typeof details]
    return { version: 1, workBriefId, workItemId, ticketId: snapshot.ticketId, status: status as keyof typeof details,
      summary, evidence, nextStep, artifacts: [], updatedAt: this.now() }
  }
}
