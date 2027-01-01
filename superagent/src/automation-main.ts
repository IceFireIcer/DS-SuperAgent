import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { isExecutionPaused } from './execution-pauses.js'
import { mainPrefix, messageKey, type MainBinding, type MainMessageRecord, type MainSessionLink } from './main-conversation.js'
import { automaticTitle, initialConversation, recordMainActivity, type MainConversationIndex } from './main-navigation.js'
import { CoreError, type Work } from './model.js'
import type { NativeSessions } from './native-sessions.js'
import type { AutomationTarget, ProductWorkspaces, WorkspaceSnapshot } from './product-workspaces.js'
import type { AsyncTx, Storage } from './storage.js'
import type { MainWorkBrief, MainWorkItem, MainWorkReceipt, MainWorkSplit } from './work-delegation.js'

export interface AutomationOwner extends AutomationTarget {
  conversationId: string
  mainId: string
  routerSessionId: string
  projectId: string
  environmentId: string
}

export interface AutomationState extends MainBinding {
  automation: { workspace: WorkspaceSnapshot; goalId?: string }
  sequence: number
}

export type AutomationGuard = (tx: AsyncTx) => Promise<boolean>

function digest(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function automationConversationId(instanceId: string, target: AutomationTarget) {
  return `automation:${digest([instanceId, target.workspaceId, target.goalId ?? null])}`
}

export function directoryWait(error: unknown) {
  return error instanceof CoreError && ['AUTOMATION_DIRECTORY_REQUIRED', 'ENVIRONMENT_DENIED', 'ENVIRONMENT_CHANGED',
    'SETUP_FAILED', 'ENVIRONMENT_UNAVAILABLE', 'MAIN_SESSION_UNAVAILABLE'].includes(error.code)
}

function ownerOf(state: AutomationState): AutomationOwner {
  const { workspace, goalId } = state.automation
  return { workspaceId: workspace.workspaceId, projectId: workspace.projectId, environmentId: workspace.environmentId,
    ...(goalId && { goalId }), conversationId: state.conversationId, mainId: state.mainId, routerSessionId: state.routerSessionId }
}

export async function automationStateIn(tx: AsyncTx, target: AutomationTarget, actorId: string) {
  const conversationId = automationConversationId(tx.instanceId, target)
  const state = await tx.get<AutomationState>('main-state', mainPrefix(conversationId) + 'main')
  if (!state) return
  const workspace = state.automation?.workspace
  const link = await tx.get<MainSessionLink>('main-session-link', state.mainSessionId)
  const index = await tx.get<MainConversationIndex>('main-conversation', conversationId)
  if (state.instanceId !== tx.instanceId || state.conversationId !== conversationId || index?.mainId !== state.mainId
    || !link?.current || link.mainId !== state.mainId || link.conversationId !== conversationId || link.adopted
    || workspace?.automationActorId !== actorId || workspace.workspaceId !== target.workspaceId || state.automation.goalId !== target.goalId
    || target.projectId && target.projectId !== workspace.projectId || target.environmentId && target.environmentId !== workspace.environmentId) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This automation belongs to a different Main or directory.')
  }
  return state
}

export async function requireAutomationIn(tx: AsyncTx, owner: AutomationOwner, actorId: string, workspaces?: ProductWorkspaces) {
  const state = await automationStateIn(tx, owner, actorId)
  if (!workspaces || !state || state.mainId !== owner.mainId || state.routerSessionId !== owner.routerSessionId
    || state.conversationId !== owner.conversationId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The automation owner changed.')
  await workspaces.assertCurrentIn(tx, state.automation.workspace)
  return state
}

/** Called under the desktop Main registry lock. Native persistence cannot share the Engine transaction. */
export async function ensureAutomation(storage: Storage, instanceId: string, actorId: string, target: AutomationTarget,
  workspaces: ProductWorkspaces, sessions: NativeSessions, guard: AutomationGuard) {
  const conversationId = automationConversationId(instanceId, target)
  const plan = await commandTransaction(storage, instanceId, async tx => {
    if (!await guard(tx)) return
    const current = await automationStateIn(tx, target, actorId)
    const workspace = current?.automation.workspace ?? await workspaces.automationIn(tx, target, actorId)
    if (current) await workspaces.assertCurrentIn(tx, workspace)
    if (await isExecutionPaused(tx, { background: true, projectId: workspace.projectId })) {
      throw new CoreError('EXECUTION_PAUSED', 'The project or background work is paused.')
    }
    if (current) return { current }
    // Reserve a stable native ID before flush so discovery cannot adopt it after an interrupted creation.
    const sessionId = `main-session-${digest([conversationId, actorId, workspace.directory]).slice(0, 32)}`
    const prior = await tx.get<MainSessionLink>('main-session-link', sessionId)
    if (prior && (prior.conversationId !== conversationId || prior.current || prior.adopted)) {
      throw new CoreError('IDENTITY_CONFLICT', 'This Session already belongs to a different conversation.')
    }
    const mainId = prior?.mainId ?? `main-${randomUUID()}`
    if (!prior) await tx.insert('main-session-link', sessionId, { sessionId, mainId, conversationId,
      current: false, adopted: false, createdAt: Date.now() })
    return { workspace, sessionId, mainId }
  })
  if (!plan) return
  if (plan.current) return ownerOf(plan.current)
  const { sessionId, workspace, mainId } = plan
  if (await sessions.createMainSession(workspace.directory, sessionId) !== sessionId) {
    throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'The automation Session was not persisted at its reserved identity.')
  }
  return commandTransaction(storage, instanceId, async tx => {
    if (!await guard(tx)) return
    const existing = await automationStateIn(tx, target, actorId)
    if (existing) return ownerOf(existing)
    const link = await tx.get<MainSessionLink>('main-session-link', sessionId)
    if (!link || link.mainId !== mainId || link.conversationId !== conversationId || link.current || link.adopted) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The automation Session reservation changed.')
    }
    await workspaces.assertCurrentIn(tx, workspace)
    if (await isExecutionPaused(tx, { background: true, projectId: workspace.projectId })) {
      throw new CoreError('EXECUTION_PAUSED', 'The project or background work is paused.')
    }
    const state: AutomationState = { instanceId, conversationId, mainId, mainSessionId: sessionId,
      routerSessionId: `router-${randomUUID()}`, sequence: 0, generation: 0,
      automation: { workspace, ...(target.goalId && { goalId: target.goalId }) } }
    const title = automaticTitle(`Automation · ${workspace.workspaceName}${target.goalId ? ' · ' + target.goalId : ''}`)
    await tx.insert('main-state', mainPrefix(conversationId) + 'main', state)
    await tx.insert('main-conversation', conversationId, { ...initialConversation(state), projectId: workspace.projectId,
      title: title ?? 'Automation', titleSource: 'automatic', automation: ownerOf(state) })
    await tx.replace('main-session-link', sessionId, { ...link, current: true })
    return ownerOf(state)
  })
}

export async function recordAutomationActivity(tx: AsyncTx, state: AutomationState, id: string, text: string) {
  const prefix = mainPrefix(state.conversationId)
  const sequence = state.sequence + 1
  await tx.insert<MainMessageRecord>('main-message', prefix + messageKey(sequence), { id, sequence, role: 'system',
    text, status: 'completed', createdAt: Date.now() })
  await tx.replace('main-state', prefix + 'main', { ...state, sequence })
  await recordMainActivity(tx, state)
}

/** The proactive Router has already decided this one item. Link it without dispatching it a second time. */
export async function linkAutomationTicketIn(tx: AsyncTx, state: AutomationState, trigger: Work['trigger'], ticketId: string,
  scope: string, configurationRevision: number) {
  const createdAt = Date.now()
  const workBriefId = randomUUID()
  const workItemId = randomUUID()
  const mainMessageId = `automation-ticket:${ticketId}`
  const sourceEventId = trigger.eventId
  const text = `Accepted isolated work: ${scope}\nWork item: ${workItemId}\nTicket: ${ticketId}`
  const intent = { goal: scope, constraints: 'Use the isolated preparation directory only. No external delivery.',
    acceptanceCriteria: 'Report the verified result and its supporting evidence.' }
  const brief: MainWorkBrief = { id: workBriefId, version: 1, instanceId: tx.instanceId, mainId: state.mainId,
    mainSessionId: state.mainSessionId, routerSessionId: state.routerSessionId, mainMessageId, originalUserText: text,
    authorization: { kind: 'authorized-main-actor', sourceInstanceId: trigger.source.sourceInstanceId, actorId: trigger.source.actorId },
    ...intent, requestedItems: [intent], sourceEventId, evidence: { kind: 'main-message', id: mainMessageId },
    target: 'local-only', ...(trigger.environmentId && { environmentId: trigger.environmentId }), configurationRevision, createdAt }
  const item: MainWorkItem = { id: workItemId, version: 1, workBriefId, sourceEventId, position: 0, ...intent, createdAt }
  const fingerprint = createHash('sha256').update(canonicalJson(['main-work-split-v1', workBriefId, sourceEventId, [intent]])).digest('hex')
  const split: MainWorkSplit = { id: workBriefId, version: 1, workBriefId, sourceEventId, itemIds: [workItemId], fingerprint, createdAt }
  const receipt: MainWorkReceipt = { version: 1, workBriefId, status: 'accepted', createdAt,
    nextStep: 'The Worker must verify the isolated work and report its result.' }
  const link = { workBriefId, workItemId, ticketId }
  await tx.insert('work-brief', workBriefId, brief)
  await tx.insert('work-item', workItemId, item)
  await tx.insert('work-split', workBriefId, split)
  await tx.insert('work-receipt', workBriefId, { ...receipt, ticketIds: [ticketId] })
  await tx.insert('work-receipt', workItemId, { ...receipt, workItemId, ticketId })
  await tx.insert('work-ticket', ticketId, link)
  await tx.insert('work-item-ticket', workItemId, link)
  await recordAutomationActivity(tx, state, mainMessageId, text)
  return link
}
