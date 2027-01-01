import { handoffReferences, mainHandoffView, recordMainProgress, type HandoffCheckpoint, type HandoffRecord,
  type PreparedMainFork } from './main-handoff.js'
import type { WorkspaceSnapshot, WorkspaceSelection } from './product-workspaces.js'
import { validateWorkerSelections, type WorkerSelections } from './worker-profiles.js'
import type { AutomationOwner, AutomationState } from './automation-main.js'
import { isExecutionPaused } from './execution-pauses.js'
import { ContextEvidence } from './context-evidence.js'
import { createHash, randomUUID } from 'node:crypto'
import type { AdmittedPromptContentPart, FileAttachmentRef, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier, type DesktopSource, type RecordKind, type Work } from './model.js'
import type { NativeSessions, NativeTool, StepInputs, StepReceipt } from './native-sessions.js'
import type { AsyncTx, Storage } from './storage.js'
import type { RoleProfile } from './config.js'
import type { ContextRef } from './context.js'
import { planFields, planInstructions, planReferences } from './work-dependencies.js'
import { workPlanOptions, type WorkPlanOptions } from './work-plan-options.js'
import { previewTemplateIn, type TemplateSelection, type TemplatePlan } from './work-templates.js'
import type { MainWorkCard, MainWorkFollowUpView, MainWorkHandoff, MainWorkIntent, MainWorkNotification, WorkDelegation } from './work-delegation.js'
import type { MainSourceHandoff, MainSourceView } from './main-source.js'
import { authorizedScheduleEvent } from './product-schedules.js'
import type { MainWorkBrief, MainWorkItem, MainWorkReceipt } from './work-delegation.js'
import { assertWorkDirectionIn, workDirectionFingerprint, type WorkDirectionCommand } from './work-direction.js'
import { automaticTitle, initialConversation, navigationScope, needsTitleUpgrade, phoneMainScope, recordMainActivity, recordMainInput, type MainConversationIndex } from './main-navigation.js'
import { mainSourceText } from './main-source-text.js'
import type { ProductAttachments, ProductAttachmentView } from './product-attachments.js'
import { resolveProductAttachments } from './product-attachments.js'
import { isCurrentSourceEvent, type SourceEvent } from './source-events.js'
import type { EnvironmentAssetReference } from './environment-assets.js'
import type { Effect, EffectRequest } from './effects.js'
import type { ExecutionTarget } from './execution-target.js'
import { validateRequiredCapabilities } from './capability-locations.js'
import { sanitizeSecrets } from './sanitize.js'
import { redactObservationText } from './context-observations.js'
import { protectedResults } from './work-observations.js'

export interface MainBinding { instanceId: string; conversationId: string; mainId: string; mainSessionId: string; routerSessionId: string; generation: number }
type ForkTiming = Pick<HandoffCheckpoint, 'preparedAt' | 'checkpointAt' | 'successorAt'>
interface MainState extends MainBinding { sequence: number; activeCommand?: string; automation?: AutomationState['automation'] }
export type MainMessageStatus = 'queued' | 'running' | 'stopping' | 'stopped' | 'completed' | 'interrupted' | 'failed'
export interface MainExternalSource {
  kind: 'github' | 'feishu' | 'schedule' | 'im'
  sourceInstanceId: string
  eventId: string
  objectId: string
  threadId: string
  authorId: string
  reference: string
}
export type MainMessageSource = MainExternalSource | { kind: 'client'; clientId: string }
export interface MainMessage {
  correction?: MainCorrection
  id: string
  sequence: number
  role: 'user' | 'main' | 'system'
  text: string
  createdAt: number
  status: MainMessageStatus
  error?: string
  errorMessage?: string
  source?: MainMessageSource
  handoff?: Awaited<ReturnType<typeof mainHandoffView>>
  workUpdate?: { workBriefId: string; workItemId?: string; updateId: string }
  details?: { kind: 'tool' | 'reasoning'; text: string; truncated: boolean; workBriefId?: string }[]
  attachments?: ProductAttachmentView[]
  nativeAttachments?: Extract<AdmittedPromptContentPart, { type: 'file' | 'image' }>[]
}
export interface MainMessageRecord extends MainMessage {
  inputFrom?: string
  directionCommand?: string
  replyFrom?: { sessionId: string; messageId: string }
}
export interface MainTurnStop {
  id: string
  version: 1
  instanceId: string
  commandId: string
  commandKey: string
  messageId: string
  status: 'stopping' | 'stopped'
  confirmation?: 'runtime-cancelled' | 'turn-ended' | 'host-restart'
  requestedAt: number
  confirmedAt?: number
}
export interface MainTurnView { messageId: string; status: 'running' | 'stopping' | 'stopped'; stop?: MainTurnStop }
export interface MainCorrection {
  replyTo: string
  inputId?: string
  mode: 'pending' | 'same-turn' | 'followup'
  firstRequest?: StepReceipt
}
interface MainCommand extends WorkPlanOptions {
  template?: TemplatePlan
  fingerprint: string
  workerProfiles?: WorkerSelections
  asyncAcceptance?: true
  messageId: string
  userSequence: number
  text?: string
  inputDigest?: string
  environmentId?: string | null
  expectedPairedAt?: number
  workspace?: WorkspaceSnapshot
  target?: ExecutionTarget
  content?: AdmittedPromptContentPart[]
  assets?: EnvironmentAssetReference[]
  attachmentIds?: string[]
  clientId?: string
  phoneScope?: string
  nativeRequestId?: SessionRequestId
  mode?: 'queue' | 'steer' | 'correct'
  correction?: MainCorrection
  correctionKeys?: string[]
  status: MainMessage['status']
  replySequence?: number
  attempts?: number
  updatedAt?: number
  error?: string
  run?: { attempts: number; messageId: string; sessionId: string; generation: number; startedAt: number }
}
interface MainUpdateCommand {
  attempt: number
  state: 'running' | 'failed' | 'completed' | 'discarded' | 'interrupted'
  messageId: string
  sequence?: number
  replyDigest?: string
  updatedAt?: number
  error?: string
  run?: { sessionId: string; generation: number }
}
interface MainSourceCommand {
  state: 'running' | 'failed' | 'completed'
  handoffId: string
  messageId: string
  turnMessageId: string
  userSequence: number
  sessionId: string
  sessionGeneration: number
  attempt: number
}
interface MainSourceRollover {
  id: string
  version: 1
  instanceId: string
  mainId: string
  handoffId: string
  sourceCommandKey: string
  previousSessionId: string
  sessionId: string
  previousGeneration: number
  sessionGeneration: number
  previousTurnMessageId: string
  turnMessageId: string
  attempt: number
  reason: 'CONTEXT_WINDOW'
  createdAt: number
}
export interface MainActiveCommand {
  key: string
  userSequence: number
  status: 'queued' | 'running' | 'stopping'
}
interface MainHealthHead {
  queuedInputs: number
  failedInputs: number
  lastStatus?: MainMessage['status']
  errorCode?: string
  errorMessage?: string
  updatedAt: number
}
export interface MainHealth {
  state: 'ready' | 'running' | 'degraded'
  queuedInputs: number
  failedInputs: number
  updatedAt: number
  errorCode?: string
  errorMessage?: string
}
export interface MainAddress { instanceId: string; conversationId?: string }
export interface MainInputAddress extends MainAddress { commandId: string; clientId?: string }
export interface MainSend extends MainInputAddress, WorkPlanOptions { workspaceId?: string; projectId?: string; text: string; environmentId?: string; expectedPairedAt?: number; target?: ExecutionTarget;
  template?: TemplateSelection
  workerProfiles?: WorkerSelections
  work?: Pick<WorkDirectionCommand, 'workItemId' | 'ticketId' | 'expectedTicketVersion' | 'expectedGeneration'>
  attachments?: string[]; nativeRequestId?: SessionRequestId; mode?: MainCommand['mode']; replyTo?: string }
export interface MainWorkDirection extends MainAddress {
  commandId: string
  workItemId: string
  ticketId: string
  text: string
  clientId?: string
}
export interface MainSessionRollover {
  id: string
  mainId: string
  previousSessionId: string
  sessionId: string
  generation: number
  forked: boolean
  workIndex: MainWorkHandoff['workIndex']
  evidenceRefs: ContextRef[]
  unreadInputs: { id: string; sequence: number; text: string }[]
  unreadInputCount: number
  unreadInputsTruncated: boolean
  createdAt: number
}
type MainSessionRolloverRecord = HandoffRecord
export interface MainPage extends MainBinding {
  messages: MainMessage[]
  health: MainHealth
  cursor?: number
  works?: MainWorkCard[]
  activeTurn?: MainTurnView
  sources?: MainSourceView[]
  journalPosition?: number
  mainRollover?: MainSessionRollover
}
export interface MainRunResult extends MainBinding { messageId: string; status: MainMessage['status'] }

interface QueuedMainRun {
  binding: MainBinding
  key: string
  text: string
  userSequence: number
  mode?: MainCommand['mode']
  resolve: (result: MainRunResult) => void
  reject: (error: unknown) => void
}
interface MainEventBlock { type: string; text?: string; attachment?: FileAttachmentRef | ImageAttachmentRef }
interface MainEvent { type: string; seq?: number; time?: number; data: { id?: string; title?: string; messageSeqs?: number[]; source?: { kind?: string }; content?: MainEventBlock[];
  message?: { id?: string; content?: MainEventBlock[] };
  reason?: { kind?: string; error?: { code?: string; message?: string }; reason?: { kind?: string; reason?: string } } } }
const eventText = (content: { type: string; text?: string }[] | undefined) =>
  (content ?? []).filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
const eventAttachments = (content: readonly MainEventBlock[] | undefined) =>
  (content ?? []).flatMap(block => (block.type === 'file' || block.type === 'image') && block.attachment
    ? [{ type: block.type, attachment: block.attachment } as Extract<AdmittedPromptContentPart, { type: 'file' | 'image' }>]
    : [])

export const internalInput = /^(?:main-input-|main-update:|main-continue:|main-source-message:|main-source-recovery:)/u

function adoptedTitle(sessionId: string, events: readonly MainEvent[]) {
  const named = events.findLast(event => event.type === 'session/title' && event.data.source?.kind === 'user')
  const name = named?.data.title
  // A product Session can survive a crash between native creation and registration. Only its initial marker is synthetic.
  const initial = name === 'Main' && sessionId.startsWith('main-session-') && named?.data.messageSeqs?.length === 0
    && named === events.find(event => event.type === 'session/title' || event.type === 'user/message')
  if (name?.trim() && !initial) {
    return { title: name, titleSource: 'manual' as const }
  }
  for (const { type, data } of events) {
    if (type !== 'user/message' || data.source?.kind !== 'user' || !data.id || internalInput.test(data.id)) continue
    const title = automaticTitle(eventText(data.content))
    if (title) return { title, titleSource: 'automatic' as const }
  }
  return undefined
}

function visibleTools(events: readonly MainEvent[]) {
  const names = new Map<number, string>()
  protectedResults(events, names)
  return names
}

function delegatedBrief(text: string) {
  try {
    const result = JSON.parse(text)
    if (typeof result?.brief?.id === 'string' && result.receipt?.workBriefId === result.brief.id) return result.brief.id as string
  } catch { /* A failed tool call can return plain text. Keep it in the original turn. */ }
  return undefined
}

function mainDetails(events: readonly MainEvent[], tools: Map<number, string>) {
  const details: NonNullable<MainMessage['details']> = []
  let remaining = 8192
  for (const event of events) {
    const tool = event.type === 'tool/result'
    const name = tool && event.seq !== undefined ? tools.get(event.seq) : undefined
    if (tool ? !name : event.type !== 'assistant/message') continue
    const content = event.data.message?.content ?? []
    const text = tool ? eventText(content) : content.filter(block => block.type === 'reasoning').map(block => block.text).join('\n')
    if (!text.trim()) continue
    const safe = redactObservationText(text)
    if (remaining <= 0 || details.length === 16) {
      details.at(-1)!.truncated = true
      break
    }
    const workBriefId = name === 'delegate_work' ? delegatedBrief(text) : undefined
    details.push({ kind: tool ? 'tool' : 'reasoning', text: safe.slice(0, remaining), truncated: safe.length > remaining,
      ...(workBriefId ? { workBriefId } : {}) })
    remaining -= safe.length
  }
  return details
}

function projectMainTurn(events: readonly MainEvent[], messageId: string, tools?: Map<number, string>): {
  input?: string; inputAttachments?: MainMessage['nativeAttachments']; answer?: string; ended: boolean; terminalReason?: string; details?: MainMessage['details']
} {
  const start = events.findIndex(event => event.type === 'user/message' && event.data.id === messageId)
  if (start < 0) return { ended: false }
  const input = eventText(events[start]!.data.content)
  const inputAttachments = eventAttachments(events[start]!.data.content)
  const text: { type: string; text?: string }[] = []
  for (let index = start + 1; index < events.length; index++) {
    const event = events[index]!
    if (event.type === 'assistant/message') text.push(...(event.data.message?.content ?? []))
    if (event.type === 'turn/end') {
      const terminalReason = event.data.reason?.kind
      const answer = terminalReason === 'completed' ? eventText(text) : ''
      const details = tools && mainDetails(events.slice(start + 1, index), tools)
      return { input, ...(inputAttachments.length ? { inputAttachments } : {}), ended: true,
        ...(details?.length ? { details } : {}),
        ...(terminalReason ? { terminalReason } : {}), ...(answer.trim() ? { answer } : {}) }
    }
  }
  return { input, ...(inputAttachments.length ? { inputAttachments } : {}), ended: false }
}

export async function readMainSessionReply(sessions: NativeSessions, sessionId: string, messageId: string) {
  const events = await sessions.readSessionEvents(sessionId) ?? []
  return projectMainTurn(events as readonly MainEvent[], messageId).answer
}
const delegationParameters: NativeTool['parameters'] = {
  items: {
    type: 'array',
    items: {
      type: 'object', additionalProperties: false,
      properties: {
        goal: { type: 'string', required: true },
        constraints: { type: 'string' },
        acceptanceCriteria: { type: 'string' },
        attachmentIds: { type: 'array', items: { type: 'string' } },
        ...planFields,
      },
    },
  },
  goal: { type: 'string' },
  constraints: { type: 'string' },
  acceptanceCriteria: { type: 'string' },
  capabilities: { type: 'array', items: { type: 'string' } },
  pathGrants: {
    type: 'array',
    items: {
      type: 'object', additionalProperties: false,
      properties: {
        path: { type: 'string', required: true },
        operations: { type: 'array', items: { type: 'string' } },
      },
    },
  },
}
export const messageKey = (sequence: number) => String(sequence).padStart(16, '0')
export const mainPrefix = (conversationId: string) => conversationId === 'main' ? '' : `main-conversation:${conversationId}:`
const sourceRecoveryMessageId = (handoffId: string, generation: number, attempt: number) =>
  `main-source-recovery:${handoffId}:g${generation}:${attempt}`
const activeCommandKey = (sequence: number, key: string) => JSON.stringify(['main-active-command', messageKey(sequence), key])
export function pendingMainConversationId(record: { id: string; value: MainActiveCommand }) {
  const key = activeCommandKey(record.value.userSequence, record.value.key)
  if (record.id === key) return 'main'
  const prefix = 'main-conversation:'
  if (record.id.startsWith(prefix) && record.id.endsWith(':' + key)) return record.id.slice(prefix.length, -key.length - 1)
  return undefined
}
const reconcileCommandKey = (key: string) => JSON.stringify(['main-reconcile-command', key])
const scopedMainKinds = new Set<RecordKind>(['main-state', 'main-message', 'main-command', 'main-message-command',
  'main-turn-stop', 'main-turn-stop-command', 'main-update-command', 'main-active-command', 'main-reconcile-command',
  'main-health', 'main-source-command', 'main-session-rollover', 'main-work-direction'])

type RecordMainInput = (tx: AsyncTx, messageId: string, sequence: number) => Promise<void>

function scopedMainTransaction(transaction: AsyncTx, conversationId: string): AsyncTx {
  if (conversationId === 'main') return transaction
  const prefix = mainPrefix(conversationId)
  const key = (kind: RecordKind, id: string) => scopedMainKinds.has(kind) ? `${prefix}${id}` : id
  return {
    instanceId: transaction.instanceId,
    get: (kind, id) => transaction.get(kind, key(kind, id)),
    insert: (kind, id, value) => transaction.insert(kind, key(kind, id), value),
    replace: (kind, id, value) => transaction.replace(kind, key(kind, id), value),
    remove: (kind, id) => transaction.remove(kind, key(kind, id)),
    list: async <T>(kind: RecordKind, limit: number): Promise<T[]> => {
      if (!scopedMainKinds.has(kind)) return transaction.list(kind, limit)
      const page = await transaction.scan(kind, { limit: Math.min(1000, Math.max(limit, 1)), after: prefix })
      return page.items.filter(item => item.id.startsWith(prefix)).slice(0, limit).map(item => item.value as T)
    },
    scan: async <T>(kind: RecordKind, options: { limit: number; after?: string }): Promise<{ items: { id: string; value: T }[]; cursor?: string }> => {
      if (!scopedMainKinds.has(kind)) return transaction.scan(kind, options)
      const after = options.after === undefined ? prefix : key(kind, options.after)
      const page = await transaction.scan(kind, { limit: Math.min(1000, options.limit + 1), after })
      const items = page.items.filter(item => item.id.startsWith(prefix))
      return { items: items.slice(0, options.limit).map(item => ({ id: item.id.slice(prefix.length), value: item.value as T })),
        ...(items.length > options.limit ? { cursor: items[options.limit - 1]!.id.slice(prefix.length) } : {}) }
    },
  }
}

function scopedMainStorage(storage: Storage, conversationId: string): Storage {
  return {
    transaction: (instanceId, operation) => storage.transaction(instanceId, transaction =>
      operation(scopedMainTransaction(transaction, conversationId))),
    reconnect: async () => scopedMainStorage(await storage.reconnect(), conversationId),
    close: () => storage.close(),
    ...(storage.acquireWriterLease ? { acquireWriterLease: (leaseKey: string) => storage.acquireWriterLease!(leaseKey) } : {}),
  }
}

export interface MainSessionLink {
  current?: boolean
  sessionId: string; conversationId: string; mainId: string; createdAt: number
  adopted?: boolean; adoptedThroughSeq?: number; readableThroughSeq?: number
}

export async function completedMainUpdateReply(tx: AsyncTx, owner: Pick<MainBinding, 'mainId' | 'mainSessionId'>, updateId: string,
  scopedHistory?: { state: MainState; message: MainMessageRecord }) {
  const origin = await tx.get<MainSessionLink>('main-session-link', owner.mainSessionId)
  if (origin && (origin.sessionId !== owner.mainSessionId || origin.mainId !== owner.mainId)) return undefined
  const conversationId = origin?.conversationId ?? 'main'
  // Main history already has a conversation-scoped transaction. Delivery reads the global store.
  const prefix = scopedHistory ? '' : mainPrefix(conversationId)
  const state = scopedHistory?.state ?? await tx.get<MainState>('main-state', `${prefix}main`)
  if (!state || state.instanceId !== tx.instanceId || state.mainId !== owner.mainId || (state.conversationId ?? 'main') !== conversationId
    || !origin && owner.mainSessionId !== state.mainSessionId) return undefined
  const command = await tx.get<MainUpdateCommand>('main-update-command', prefix + updateId)
  if (command?.state !== 'completed' || !command.sequence || !Number.isSafeInteger(command.sequence) || command.sequence < 1
    || !Number.isSafeInteger(command.attempt) || command.attempt < 0
    || command.messageId !== `main-update:${updateId}:${command.attempt}`) return undefined
  const message = scopedHistory?.message ?? await tx.get<MainMessageRecord>('main-message', prefix + messageKey(command.sequence))
  if (message?.id !== `reply:${command.messageId}` || message.sequence !== command.sequence
    || message.role !== 'main' || message.status !== 'completed') return undefined
  if (!message.replyFrom && !command.replyDigest) return message.text.trim() ? { text: message.text } : undefined
  if (!command.replyDigest || message.replyFrom?.messageId !== command.messageId) return undefined
  const { sessionId } = message.replyFrom
  if (sessionId !== owner.mainSessionId) {
    const link = await tx.get<MainSessionLink>('main-session-link', sessionId)
    if (link?.sessionId !== sessionId || link.mainId !== owner.mainId || link.conversationId !== conversationId) return undefined
  }
  return { ...message.replyFrom, digest: command.replyDigest }
}

const failureMessage = (error: unknown) => sanitizeSecrets(error instanceof Error ? error.message : String(error))
  .replace(/\s+/gu, ' ').trim().slice(0, 1024)

/** Business facts stay separate from the native Session; no transaction spans a model turn. */
export class MainConversation {
  private readonly automationMains = new Map<string, MainConversation>()
  private readonly storage: Storage
  private tail: Promise<unknown> = Promise.resolve()
  private readonly scheduled = new Map<string, Promise<MainRunResult>>()
  private readonly queuedRuns: QueuedMainRun[] = []
  private queueDrain: Promise<void> | undefined
  private readonly controllers = new Set<AbortController>()
  private closing = false
  private closed = false
  private closingTurn: Promise<void> | undefined
  private pendingTurns = 0
  private readonly turnControllers = new Map<string, AbortController>()
  private allocation: Promise<string | undefined> | undefined
  private allocatedSessionId: string | undefined
  constructor(private readonly baseStorage: Storage, private readonly instanceId: string, private readonly source: DesktopSource,
    private readonly sessions?: NativeSessions,
    private readonly prepare?: (sessionId: string, workspace?: WorkspaceSnapshot) => Promise<{
      profile: RoleProfile; revision: number; injectedSkills?: readonly string[]; revalidate?: () => Promise<void>
    }>,
    private readonly work?: () => WorkDelegation | undefined,
    private readonly defaultEnvironment?: (transaction: AsyncTx) => Promise<string | undefined>,
    private readonly attachments?: ProductAttachments,
    private readonly memoryTools: (binding: MainBinding, messageId?: string) => NativeTool[] = () => [],
    private readonly enqueueEffect?: (tx: AsyncTx, request: EffectRequest) => Promise<Effect>,
    private readonly conversationId = 'main',
    private readonly allocateSessionId?: (conversationId: string) => Promise<string | undefined>,
    private readonly resolveWorkspace?: (tx: AsyncTx, selection: WorkspaceSelection) => Promise<WorkspaceSnapshot>,
    private readonly assertPairing?: (tx: AsyncTx, environmentId: string, expectedPairedAt: number) => Promise<void>) {
    this.storage = conversationId === 'main' ? baseStorage : scopedMainStorage(baseStorage, conversationId)
  }

  forConversation(conversationId: string) {
    identifier(conversationId, 'conversationId')
    if (conversationId === this.conversationId) return this
    const existing = this.automationMains.get(conversationId)
    if (existing) return existing
    const main = new MainConversation(this.baseStorage, this.instanceId, this.source, this.sessions, this.prepare, this.work,
      this.defaultEnvironment, this.attachments, this.memoryTools, this.enqueueEffect, conversationId,
      this.allocateSessionId, this.resolveWorkspace, this.assertPairing)
    if (conversationId.startsWith('automation:')) this.automationMains.set(conversationId, main)
    return main
  }

  private authorize(request: MainAddress) {
    if (!request || request.instanceId !== this.instanceId || (request.conversationId ?? 'main') !== this.conversationId
      || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This Main conversation is outside the authorized Instance.')
    }
    if (this.closed) throw new CoreError('RUNTIME_CLOSED', 'The Main conversation is closed.')
  }

  private mainEvidence(binding: MainBinding) {
    // Both evidence reads and checkpoint validation receive unscoped Host transactions.
    return new ContextEvidence(this.baseStorage, this.instanceId).bind({ role: 'main', sessionId: binding.mainSessionId,
      generation: binding.generation }, async tx => {
      const current = await scopedMainTransaction(tx, this.conversationId).get<MainState>('main-state', 'main')
      return current?.mainId === binding.mainId && current.mainSessionId === binding.mainSessionId
        && current.generation === binding.generation
    })
  }

  private async state(tx: AsyncTx): Promise<MainState> {
    const prior = await tx.get<MainState>('main-state', 'main')
    if (this.conversationId.startsWith('automation:') && (!prior?.automation || prior.conversationId !== this.conversationId
      || prior.automation.workspace.automationActorId !== this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Choose an existing automation conversation for this account.')
    }
    if (prior) {
      const generation = Number.isSafeInteger(prior.generation) && prior.generation >= 0 ? prior.generation : 0
      if (prior.conversationId === undefined || prior.generation !== generation) {
        const migrated = { ...prior, conversationId: this.conversationId, generation }
        await tx.replace('main-state', 'main', migrated)
        return migrated
      }
      return prior
    }
    const allocated = this.allocatedSessionId ?? `main-session-${randomUUID()}`
    const initial: MainState = { instanceId: this.instanceId, conversationId: this.conversationId,
      mainId: `main-${randomUUID()}`, mainSessionId: allocated,
      routerSessionId: `router-${randomUUID()}`, generation: 0, sequence: 0 }
    await tx.insert('main-state', 'main', initial)
    await tx.insert('main-conversation', this.conversationId, initialConversation(initial))
    await tx.insert('main-session-link', allocated, { sessionId: allocated, conversationId: this.conversationId,
      mainId: initial.mainId, current: true, adopted: false, createdAt: Date.now() })
    return initial
  }

  private async automationWorkspace(tx: AsyncTx, state: MainState) {
    const workspace = state.automation?.workspace
    if (!workspace) return
    if (!this.resolveWorkspace || workspace.automationActorId !== this.source.actorId || workspace.instanceId !== tx.instanceId) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The automation account changed.')
    }
    const { workspaceId, projectId, environmentId } = workspace
    const current = await this.resolveWorkspace(tx, { workspaceId, projectId, environmentId, target: 'local-only', automationActorId: this.source.actorId })
    if (current.directory !== workspace.directory) throw new CoreError('ENVIRONMENT_CHANGED', 'Restore the authorized automation directory.')
    return current
  }

  private async checkAutomation(binding: MainBinding, background = false, handoff?: MainSourceHandoff) {
    const target = handoff?.imDestination
    if (target) {
      if (target.mainId !== binding.mainId || target.conversationId !== binding.conversationId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The chat belongs to another Main conversation.')
      }
      const pinned = target.workspace
      if (!pinned) return
      return this.storage.transaction(this.instanceId, async tx => {
        const current = await this.resolveWorkspace?.(tx, pinned)
        if (!current || current.directory !== pinned.directory || current.workspaceRevision !== pinned.workspaceRevision
          || current.projectRevision !== pinned.projectRevision) throw new CoreError('ENVIRONMENT_CHANGED', 'The chat workspace changed.')
        return current
      })
    }
    if (!binding.conversationId.startsWith('automation:')) return
    return this.storage.transaction(this.instanceId, async tx => {
      const state = await this.state(tx)
      if (state.mainId !== binding.mainId || state.mainSessionId !== binding.mainSessionId || state.generation !== binding.generation) {
        throw new CoreError('MAIN_TURN_STALE', 'The automation Main changed during this turn.')
      }
      const workspace = await this.automationWorkspace(tx, state)
      if (background && await isExecutionPaused(tx, { background, projectId: workspace?.projectId })) {
        throw new CoreError('EXECUTION_PAUSED', 'This automation is paused.')
      }
      if (handoff) {
        const event = await tx.get<SourceEvent>('source-event', handoff.sourceEventId)
        const rule = event && await authorizedScheduleEvent(tx, event, this.source.actorId, 'main')
        if (rule?.target.kind !== 'main' || rule.target.workspaceId !== workspace?.workspaceId
          || rule.target.goalId !== state.automation?.goalId || handoff.environmentId !== workspace?.environmentId
          || handoff.mainId !== state.mainId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The automation target changed.')
      }
      return workspace
    })
  }

  private referencedProgress(binding: MainBinding, command: MainCommand, text: string): NativeTool[] {
    if (!binding.conversationId.startsWith('automation:') || command.clientId) return []
    return [{ name: 'query_referenced_progress',
      description: 'Read status only for an exact workItemId the local user cited in this message in the same workspace and project.',
      parameters: { workItemId: { type: 'string', required: true } },
      execute: async ({ workItemId }) => {
        identifier(workItemId, 'workItemId')
        if (!text.includes(workItemId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Cite the exact work item in the current message.')
        return this.storage.transaction(this.instanceId, async tx => {
          const state = await this.state(tx)
          const workspace = await this.automationWorkspace(tx, state)
          const item = await tx.get<MainWorkItem>('work-item', workItemId)
          const brief = item && await tx.get<MainWorkBrief>('work-brief', item.workBriefId)
          const receipt = await tx.get<MainWorkReceipt>('work-receipt', workItemId)
          const ticketId = receipt?.ticketId
          type Link = { workBriefId: string; workItemId: string; ticketId: string }
          const forward = await tx.get<Link>('work-item-ticket', workItemId)
          const reverse = ticketId && await tx.get<Link>('work-ticket', ticketId)
          const ticket = ticketId && await tx.get<Work['ticket']>('ticket', ticketId)
          const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
          const intent = ticketId && await tx.get<Work['intent']>('intent', ticketId)
          if (!workspace || state.mainId !== binding.mainId || state.mainSessionId !== binding.mainSessionId
            || !item || item.id !== workItemId || !brief || brief.id !== item.workBriefId || brief.instanceId !== tx.instanceId
            || brief.workspace?.workspaceId !== workspace.workspaceId || brief.workspace.projectId !== workspace.projectId
            || brief.workspace.directory !== workspace.directory || brief.environmentId !== workspace.environmentId
            || brief.authorization.actorId !== this.source.actorId || brief.authorization.sourceInstanceId !== this.source.sourceInstanceId
            || receipt?.status !== 'accepted' || !ticketId || !ticket || !intent || !trigger
            || [receipt, forward, reverse].some(link => !link || link.ticketId !== ticketId || link.workBriefId !== brief.id || link.workItemId !== workItemId)
            || trigger.eventId !== item.sourceEventId || trigger.instanceId !== tx.instanceId || trigger.source.actorId !== this.source.actorId
            || trigger.source.sourceInstanceId !== this.source.sourceInstanceId || trigger.workspace?.workspaceId !== workspace.workspaceId
            || ticket.id !== ticketId || intent.ticketId !== ticketId) {
            throw new CoreError('NOT_FOUND', 'This work reference is unavailable in the automation workspace.')
          }
          return JSON.stringify({ workItemId, status: ticket.constraint?.kind ?? intent.state, directionVersion: ticket.directionVersion ?? 1 })
        })
      } }]
  }

  /** A new logical Main cannot exist without a native DSH Session. */
  private async allocate(conversationId: string) {
    if (!this.allocateSessionId) {
      return undefined
    }
    this.allocation ??= this.allocateSessionId(conversationId).finally(() => { this.allocation = undefined })
    const sessionId = await this.allocation
    if (!sessionId) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'DSH did not provide a native Session for this Main conversation.')
    this.allocatedSessionId = sessionId
    return sessionId
  }

  /** Allocate the native Session outside a storage transaction, before state can be written. */
  private async prepareSession() {
    if (!this.allocateSessionId) return
    const prior = await this.storage.transaction(this.instanceId, tx => tx.get<MainState>('main-state', 'main'))
    if (!prior) await this.allocate(this.conversationId)
  }

  /** A new Main cannot exist without a native Session; used by the explicit create path. */
  async prepareNativeSession() {
    if (!this.allocateSessionId) {
      throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'Native Sessions are unavailable in this Host.')
    }
    await this.prepareSession()
  }

  private async healthHead(tx: AsyncTx): Promise<MainHealthHead> {
    return await tx.get<MainHealthHead>('main-health', 'main') ?? { queuedInputs: 0, failedInputs: 0, updatedAt: 0 }
  }

  private async saveHealthHead(tx: AsyncTx, health: MainHealthHead) {
    if (!await tx.replace('main-health', 'main', health)) await tx.insert('main-health', 'main', health)
  }

  private async updateHealthTransition(tx: AsyncTx, before: MainCommand['status'] | undefined,
    after: MainCommand['status'], error?: string, errorMessage?: string) {
    const health = await this.healthHead(tx)
    const next: MainHealthHead = {
      ...health,
      queuedInputs: Math.max(0, health.queuedInputs + (after === 'queued' ? 1 : 0) - (before === 'queued' ? 1 : 0)),
      failedInputs: Math.max(0, health.failedInputs + (after === 'failed' ? 1 : 0) - (before === 'failed' ? 1 : 0)),
      lastStatus: after,
      updatedAt: Date.now(),
      ...(error ? { errorCode: error } : {}),
      ...(errorMessage ? { errorMessage } : {}),
    }
    if (!error) {
      delete next.errorCode
      delete next.errorMessage
    } else if (!errorMessage) delete next.errorMessage
    await this.saveHealthHead(tx, next)
  }

  private async updateHealthState(tx: AsyncTx, status: MainHealthHead['lastStatus'], error?: string, errorMessage?: string) {
    const health = await this.healthHead(tx)
    const next: MainHealthHead = { ...health, ...(status ? { lastStatus: status } : {}), updatedAt: Date.now(),
      ...(error ? { errorCode: error } : {}), ...(errorMessage ? { errorMessage } : {}) }
    if (!error) {
      delete next.errorCode
      delete next.errorMessage
    } else if (!errorMessage) delete next.errorMessage
    await this.saveHealthHead(tx, next)
  }

  private async activeCommand(tx: AsyncTx, command: MainCommand & { key: string }, status: MainActiveCommand['status']) {
    const active: MainActiveCommand = { key: command.key, userSequence: command.userSequence, status }
    const id = activeCommandKey(command.userSequence, command.key)
    if (!await tx.replace('main-active-command', id, active)) await tx.insert('main-active-command', id, active)
  }

  private async removeActiveCommand(tx: AsyncTx, command: MainCommand, key: string) {
    await tx.remove('main-active-command', activeCommandKey(command.userSequence, key))
  }

  private async reconcileIndex(tx: AsyncTx, command: MainCommand, key: string, present: boolean) {
    const id = reconcileCommandKey(key)
    if (present) {
      const value = { key, userSequence: command.userSequence }
      if (!await tx.replace('main-reconcile-command', id, value)) await tx.insert('main-reconcile-command', id, value)
    } else await tx.remove('main-reconcile-command', id)
  }

  async runtimeHealth() {
    return this.storage.transaction(this.instanceId, async tx => this.health(tx, await this.state(tx)))
  }

  private async health(tx: AsyncTx, state: MainState): Promise<MainHealth> {
    const head = await this.healthHead(tx)
    return {
      state: state.activeCommand || head.queuedInputs || head.lastStatus === 'queued' || head.lastStatus === 'running'
        ? 'running' : head.lastStatus === 'failed' ? 'degraded' : 'ready',
      queuedInputs: head.queuedInputs,
      failedInputs: head.failedInputs,
      updatedAt: head.updatedAt || Date.now(),
      ...(head.errorCode ? { errorCode: head.errorCode } : {}),
      ...(head.errorMessage ? { errorMessage: head.errorMessage } : {}),
    }
  }

  private binding(state: MainState): MainBinding {
    return { instanceId: state.instanceId, conversationId: this.conversationId, mainId: state.mainId, mainSessionId: state.mainSessionId,
      routerSessionId: state.routerSessionId, generation: state.generation }
  }

  private async latestRollover(tx: AsyncTx, mainId: string): Promise<MainSessionRolloverRecord | undefined> {
    let latest: MainSessionRolloverRecord | undefined
    let after = 'main-session-rollover:'
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await tx.scan<MainSessionRolloverRecord>('main-session-rollover', { limit: 100, after })
      for (const { value } of page.items) {
        if (value.mainId === mainId && (!latest || value.generation > latest.generation)) latest = value
      }
      if (!page.cursor) break
      after = page.cursor
      if (pageCount === 9) throw new CoreError('MAIN_ROLLOVER_BUDGET', 'Main rollover history exceeds its 1000-record budget.')
    }
    return latest
  }

  async sourceDestination(request: MainAddress) {
    this.authorize(request)
    return commandTransaction(this.storage, this.instanceId, async tx => (await this.state(tx)).mainId)
  }

  async open(request: MainAddress): Promise<MainBinding> {
    this.authorize(request)
    if (!this.sessions?.mainRoute) throw new CoreError('ROLE_NOT_CONFIGURED', 'Main needs its own explicit model route.')
    await this.restorePreparedFork()
    return commandTransaction(this.storage, this.instanceId, async tx => this.binding(await this.state(tx)))
  }

  /** Attach an existing ordinary DSH Session to a logical Main without copying its history. */
  async adopt(request: MainAddress & { sessionId: string }): Promise<MainBinding> {
    this.authorize(request)
    identifier(request.sessionId, 'sessionId')
    if (!this.sessions?.mainRoute) throw new CoreError('ROLE_NOT_CONFIGURED', 'Main needs its own explicit model route.')
    const initialEvents = await this.sessions.readAdoptionEvents(request.sessionId)
    if (!initialEvents) throw new CoreError('NOT_FOUND', 'The Session history does not exist.')
    const adoptedThroughSeq = initialEvents.reduce((last, event) => Math.max(last,
      Number.isSafeInteger((event as { seq?: unknown }).seq) ? Number((event as { seq?: unknown }).seq) : -1), -1)
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<MainState>('main-state', 'main')
      if (prior) {
        if (prior.mainSessionId === request.sessionId) {
          const { sequence: _sequence, activeCommand: _active, ...binding } = prior
          return binding
        }
        if (prior.generation !== 0 || prior.sequence !== 0) {
          throw new CoreError('MAIN_SESSION_CONFLICT', 'This Main already has a different Session lineage.')
        }
        const adopted: MainState = { ...prior, mainSessionId: request.sessionId, sequence: 0 }
        await tx.replace('main-state', 'main', adopted)
        const link = { sessionId: request.sessionId,
          conversationId: this.conversationId, mainId: prior.mainId, current: true, adopted: true,
          adoptedThroughSeq, createdAt: Date.now() }
        if (!await tx.replace('main-session-link', request.sessionId, link)) await tx.insert('main-session-link', request.sessionId, link)
        const { sequence: _sequence, activeCommand: _active, ...binding } = adopted
        return binding
      }
      const initial: MainState = { instanceId: this.instanceId, conversationId: this.conversationId,
        mainId: `main-${randomUUID()}`, mainSessionId: request.sessionId,
        routerSessionId: `router-${randomUUID()}`, generation: 0, sequence: 0 }
      await tx.insert('main-state', 'main', initial)
      await tx.insert('main-conversation', this.conversationId, { ...initialConversation(initial), ...adoptedTitle(request.sessionId, initialEvents as readonly MainEvent[]) })
      await tx.insert('main-session-link', request.sessionId, { sessionId: request.sessionId,
        conversationId: this.conversationId, mainId: initial.mainId, current: true, adopted: true,
        adoptedThroughSeq, createdAt: Date.now() })
      const { sequence: _sequence, activeCommand: _active, ...binding } = initial
      return binding
    })
  }

  // Read only the original transcript and indexed inputs. Navigation must never resume a turn.
  async upgradeTitle(binding: MainBinding, index: MainConversationIndex) {
    if (!needsTitleUpgrade(index)) return index
    const original = this.conversationId.startsWith('session:') ? this.conversationId.slice('session:'.length) : undefined
    let inferred: ReturnType<typeof adoptedTitle>
    if (original && this.sessions) {
      const link = await this.storage.transaction(this.instanceId, tx => tx.get<MainSessionLink>('main-session-link', original))
      if (!link?.adopted || link.mainId !== binding.mainId) return index
      const events = await this.sessions.readSessionEvents(original, link.adoptedThroughSeq)
        ?? await this.sessions.readSessionEvents(binding.mainSessionId, link.adoptedThroughSeq)
      if (!events) return index
      inferred = adoptedTitle(original, events as readonly MainEvent[])
    }
    let after = messageKey(0)
    while (!inferred) {
      const page = await this.storage.transaction(this.instanceId, tx => tx.scan<MainMessageRecord>('main-message', { after, limit: 32 }))
      const inputs = page.items.filter(({ id, value }) => id === messageKey(value.sequence) && value.role === 'user'
        && !value.directionCommand && (!value.source || value.source.kind === 'client')).map(({ value }) => value)
      const { projected, unavailable } = await this.projectTranscript(binding, inputs)
      for (const input of projected) {
        const title = automaticTitle(input.text)
        if (title) { inferred = { title, titleSource: 'automatic' as const }; break }
        if (!input.text && !input.attachments?.length && !input.nativeAttachments?.length) return index
      }
      if (!inferred && unavailable) return index
      if (!page.cursor || !page.items.every(item => item.id === messageKey(item.value.sequence))) break
      after = page.cursor
    }
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const latest = await tx.get<MainConversationIndex>('main-conversation', this.conversationId)
      if (!latest || latest.mainId !== binding.mainId || !needsTitleUpgrade(latest) || latest.updatedAt !== index.updatedAt) return latest ?? index
      const next: MainConversationIndex = { ...latest, titleSource: 'placeholder', ...inferred,
        revision: (latest.revision ?? 0) + (inferred ? 1 : 0) }
      await tx.replace('main-conversation', this.conversationId, next)
      return next
    })
  }

  async initializeSession(binding: MainBinding) {
    if (!this.sessions) return
    if (!binding.generation) await this.sessions.initializeMainSession(binding.mainSessionId)
    if (await this.sessions.mainSessionMode(binding.mainSessionId) === 'native') return
    const canUpgrade = async (tx: AsyncTx, state: MainState) => {
      if (state.activeCommand || (await tx.scan('main-reconcile-command', { limit: 1 })).items.length) return false
      let after: string | undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page = await tx.scan<MainSourceCommand>('main-source-command', { limit: 100, ...(after === undefined ? {} : { after }) })
        if (page.items.some(({ value }) => value.state !== 'completed'
          && (value.sessionId === binding.mainSessionId || value.sessionId === undefined))) return false
        if (!page.cursor) break
        after = page.cursor
        if (pageCount === 9) return false
      }
      after = undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const updates: { items: { id: string; value: MainUpdateCommand }[]; cursor?: string } =
          await tx.scan<MainUpdateCommand>('main-update-command', { limit: 100, ...(after === undefined ? {} : { after }) })
        if (updates.items.some(({ value }) => value.state !== 'completed' && value.state !== 'discarded')) return false
        if (!updates.cursor) return true
        after = updates.cursor
      }
      return false
    }
    if (!await commandTransaction(this.storage, this.instanceId, async tx => canUpgrade(tx, await this.state(tx)))) return
    try {
      await this.sessions.upgradeLegacyMainSession(binding.mainSessionId, async (childId, throughSeq) => {
        const record = await this.commitRollover(binding, childId, throughSeq, async () => {}, undefined, canUpgrade, undefined, 'upgrade')
        if (!record) throw new CoreError('MAIN_SESSION_UPGRADE_DEFERRED', 'Main changed before the upgrade could be published.')
      })
    } catch (error) {
      if (error instanceof CoreError && ['MAIN_SESSION_UPGRADE_BUSY', 'MAIN_SESSION_UPGRADE_CONFLICT',
        'MAIN_SESSION_UPGRADE_DEFERRED'].includes(error.code)) return
      throw error
    }
  }

  async page(request: MainAddress & { after?: number; limit?: number }, localDetails = false): Promise<MainPage> {
    return (await this.transcriptPage(request, undefined, localDetails)).page
  }

  async transcriptPage(request: MainAddress & { after?: number; limit?: number },
    visibleSession?: (tx: AsyncTx, binding: MainBinding, id: string) => Promise<boolean>, localDetails = false) {
    this.authorize(request)
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || request.after !== undefined && (!Number.isSafeInteger(request.after) || request.after < 0)) {
      throw new CoreError('INVALID_INPUT', 'Main history needs a bounded page and non-negative cursor.')
    }
    const state = visibleSession ? await this.storage.transaction(this.instanceId, tx => this.state(tx)) : await this.reconcileHistory()
    const { messages: adopted, missingPrefix } = await this.adoptedMessages(state.mainSessionId, state.mainId, localDetails)
    const after = request.after ?? 0
    const prefix = adopted.slice(after, after + limit + 1)
    const offset = adopted.length
    const page = await commandTransaction(this.storage, this.instanceId, async tx => {
      const current = await this.state(tx)
      const slots = limit - prefix.length
      const records = slots > 0 ? await tx.scan<MainMessageRecord>('main-message', {
        limit: slots, after: messageKey(Math.max(0, after - offset)),
      }) : undefined
      const messages = records?.items.filter(item => item.id === messageKey(item.value.sequence)).map(item => item.value) ?? []
      const last = messages.at(-1)
      const hasMore = prefix.length > limit || (last?.sequence ?? Math.max(0, after - offset)) < current.sequence
      const cursor = last ? last.sequence + offset : prefix[limit - 1]?.sequence
      // Advance over missing or foreign records without using their native transcript as a fallback.
      const visible = []
      if (visibleSession) {
        const allowed = new Map<string, boolean>()
        for (const message of messages) {
          const id = message.replyFrom?.sessionId ?? message.inputFrom ?? current.mainSessionId
          if (!allowed.has(id)) allowed.set(id, await visibleSession(tx, current, id))
          if (allowed.get(id)) visible.push(message)
        }
      }
      const history = await this.historyPage(tx, current, visibleSession ? visible : messages, offset, hasMore ? cursor : undefined)
      if (visibleSession) history.unread = []
      return { history, through: current.sequence + offset }
    })
    return { page: await this.withTranscript(page.history, prefix.slice(0, limit), offset, localDetails), through: page.through,
      prefixLength: offset, missingPrefix }
  }

  async recentPage(request: MainAddress & { before?: number; limit?: number }, localDetails = false): Promise<MainPage> {
    this.authorize(request)
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || request.before !== undefined
      && (!Number.isSafeInteger(request.before) || request.before < 1)) {
      throw new CoreError('INVALID_INPUT', 'Recent Main history needs a bounded page and a positive before cursor.')
    }
    const state = await this.reconcileHistory()
    const { messages: adopted } = await this.adoptedMessages(state.mainSessionId, state.mainId, localDetails)
    const offset = adopted.length
    const snapshot = await commandTransaction(this.storage, this.instanceId, async tx => {
      const current = await this.state(tx)
      const end = request.before ?? current.sequence + offset + 1
      if (end > current.sequence + offset + 1) throw new CoreError('INVALID_INPUT', 'The Main history cursor is ahead of the durable conversation.')
      const start = Math.max(1, end - limit)
      const messages: MainMessageRecord[] = []
      for (let sequence = Math.max(1, start - offset); sequence < end - offset; sequence++) {
        const message = await tx.get<MainMessageRecord>('main-message', messageKey(sequence))
        if (message) messages.push(message)
      }
      const page = await this.historyPage(tx, current, messages, offset, start > 1 ? start : undefined)
      return { page, prefix: adopted.slice(start - 1, end - 1) }
    })
    return this.withTranscript(snapshot.page, snapshot.prefix, offset, localDetails)
  }

  private async reconcileHistory() {
    await this.restorePreparedFork()
    await this.reconcileRecoverable()
    const state = await commandTransaction(this.storage, this.instanceId, tx => this.state(tx))
    if (state.activeCommand) await this.reconcile(state, state.activeCommand)
    return state
  }

  private async historyPage(tx: AsyncTx, state: MainState, messages: MainMessageRecord[], offset: number, cursor?: number) {
    const activeTurn = state.activeCommand ? await this.activeTurnIn(tx, state.activeCommand) : undefined
    const mainRollover = await this.latestRollover(tx, state.mainId)
    const unread = await Promise.all((mainRollover?.unreadInputs ?? []).map(async input => {
      const message = await tx.get<MainMessageRecord>('main-message', messageKey(input.sequence))
      return message?.id === input.id ? { ...message, text: input.text ?? message.text }
        : { ...input, text: input.text ?? '', role: 'user' as const, status: 'queued' as const, createdAt: 0 }
    }))
    const work = this.work?.()
    const links = await Promise.all(messages.map(async message => {
      const match = message.role === 'main' && /^reply:main-update:([a-f0-9]{64}):\d+$/u.exec(message.id)
      if (!match || !work) return undefined
      const updateId = match[1]!
      const target = await work.historyUpdate(tx, state.mainId, updateId)
      if (!target) return undefined
      const reply = await completedMainUpdateReply(tx, target.brief, updateId, { state, message })
      return reply && { workUpdate: target.workUpdate, reply }
    }))
    const handoffs = await Promise.all(messages.map(message => message.role === 'system' && message.id.startsWith('main-session-rollover:')
      ? mainHandoffView(tx, state, message.id, offset) : undefined))
    const journalPosition = (await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0
    return { ...this.binding(state), messages, links, unread, handoffs, journalPosition, health: await this.health(tx, state),
      mainRollover, ...(cursor === undefined ? {} : { cursor }),
      ...(activeTurn ? { activeTurn } : {}) }
  }

  private async withTranscript({ messages, links, unread, handoffs, mainRollover, ...page }: Awaited<ReturnType<MainConversation['historyPage']>>,
    prefix: MainMessage[], offset: number, localDetails: boolean): Promise<MainPage> {
    const { projected, unavailable } = await this.projectTranscript(page, [...messages, ...unread], localDetails)
    const visible = projected.slice(0, messages.length).map(({ workUpdate: _stored, ...message }, index) => {
      const link = links[index]
      const verified = link && ('text' in link.reply ? link.reply.text === message.text
        : link.reply.digest === createHash('sha256').update(message.text).digest('hex'))
      return { ...message, sequence: message.sequence + offset, ...(handoffs[index] ? { handoff: handoffs[index] } : {}), ...(verified ? { workUpdate: link.workUpdate } : {}) }
    })
    const unreadInputs = projected.slice(messages.length).map(({ id, sequence, text }) => ({ id, sequence: sequence + offset, text }))
    const health = unavailable ? { ...page.health, state: 'degraded' as const, errorCode: 'MAIN_SESSION_UNAVAILABLE',
      errorMessage: 'A Main Session generation is unavailable. Restore its Session history and reopen this conversation.' } : page.health
    if (!mainRollover) return { ...page, health, messages: [...prefix, ...visible] }
    const { checkpoint: _internal, ...rollover } = mainRollover
    return { ...page, health, messages: [...prefix, ...visible], mainRollover: { ...rollover, unreadInputs } }
  }

  async originalInput(mainId: string, messageId: string, sequence: number) {
    const snapshot = await this.storage.transaction(this.instanceId, async tx => {
      const state = await this.state(tx)
      const message = await tx.get<MainMessageRecord>('main-message', messageKey(sequence))
      if (state.mainId !== mainId || message?.role !== 'user' || message.id !== messageId || message.sequence !== sequence
        || message.source && message.source.kind !== 'client') return
      return { binding: this.binding(state), message }
    })
    if (!snapshot) return
    const { projected } = await this.projectTranscript(snapshot.binding, [snapshot.message])
    return projected[0]?.text
  }

  private async projectTranscript({ mainSessionId, generation }: MainBinding, messages: MainMessageRecord[], localDetails = false) {
    if (!this.sessions) return { projected: messages, unavailable: false }
    const fallback = await this.transcriptFallbackTexts(messages)
    const sessionIds = new Set<string>()
    for (const message of messages) {
      if (message.role === 'user' && !message.directionCommand) sessionIds.add(message.inputFrom ?? mainSessionId)
      if (message.replyFrom) sessionIds.add(message.replyFrom.sessionId)
      else if (message.role === 'main' && message.id.startsWith('reply:')) sessionIds.add(mainSessionId)
    }
    const sessions = new Map<string, readonly MainEvent[]>()
    if (generation) sessionIds.add(mainSessionId)
    for (const id of sessionIds) {
      const events = await this.sessions.readSessionEvents(id)
      if (events) sessions.set(id, events as readonly MainEvent[])
    }
    // Forks inherit their parent's events. Use that copy if the original log is offline.
    const current = sessions.get(mainSessionId) ?? []
    const tools = new Map<readonly MainEvent[], Map<number, string>>()
    if (localDetails) for (const events of sessions.values()) tools.set(events, visibleTools(events))
    const projected = messages.map(({ inputFrom, replyFrom, directionCommand, ...message }) => {
      if (message.role === 'system') return message
      if (directionCommand) return { ...message, text: fallback.get(message.id) ?? message.text }
      const turn = message.role === 'user'
        ? projectMainTurn(sessions.get(inputFrom ?? mainSessionId) ?? current, message.id) : undefined
      const input = turn?.input
      const events = replyFrom ? sessions.get(replyFrom.sessionId) ?? current : current
      const replyId = replyFrom?.messageId ?? (message.id.startsWith('reply:') ? message.id.slice('reply:'.length) : undefined)
      const reply = message.role === 'main' && replyId ? projectMainTurn(events, replyId, tools.get(events)) : undefined
      const text = message.role === 'main' ? reply?.answer
        : (input !== undefined && message.source && message.source.kind !== 'client' ? mainSourceText(input) : input)
          ?? fallback.get(message.id)
      return { ...message, text: text ?? message.text,
        ...(reply?.details ? { details: reply.details } : {}),
        ...(turn?.inputAttachments?.length ? { nativeAttachments: turn.inputAttachments } : {}) }
    })
    return { projected, unavailable: generation > 0 && sessions.size < sessionIds.size }
  }

  private async adoptedMessages(mainSessionId: string, mainId: string, localDetails = false) {
    const messages: MainMessage[] = []
    if (!this.sessions) return { messages, missingPrefix: false }
    const sourceSessionId = this.conversationId.startsWith('session:') ? this.conversationId.slice('session:'.length) : mainSessionId
    const link = await this.storage.transaction(this.instanceId, tx =>
      tx.get<MainSessionLink>('main-session-link', sourceSessionId))
    if (!link?.adopted || link.mainId !== mainId) return { messages, missingPrefix: false }
    const sourceEvents = await this.sessions.readSessionEvents(sourceSessionId, link.readableThroughSeq)
    const currentEvents = mainSessionId === sourceSessionId ? [] : await this.sessions.readSessionEvents(mainSessionId) ?? []
    const seen = new Set<string>()
    for (const events of [sourceEvents ?? [], currentEvents] as readonly (readonly MainEvent[])[]) {
      let visibleTurn = false
      const tools = localDetails ? visibleTools(events) : undefined
      let start = 0
      for (const [index, event] of events.entries()) {
        if (event.type !== 'user/message' && event.type !== 'assistant/message' && event.type !== 'turn/end') continue
        if (event.type === 'user/message' && event.data.id) {
          const seq = Number((event as MainEvent & { seq?: number }).seq)
          const hidden = internalInput.test(event.data.id)
          if (event.data.source?.kind === 'user') {
            visibleTurn = !hidden && (link.adoptedThroughSeq === undefined || seq <= link.adoptedThroughSeq)
          } else continue
          start = index + 1
          if (!visibleTurn || seen.has(event.data.id)) continue
          const content = eventText(event.data.content)
          const text = event.data.id.startsWith('main-source-message:') ? mainSourceText(content) ?? '' : content
          const nativeAttachments = eventAttachments(event.data.content)
          if (text || nativeAttachments.length) {
            seen.add(event.data.id)
            messages.push({ id: event.data.id, sequence: messages.length + 1, role: 'user',
              text, createdAt: event.time ?? 0, status: 'completed', ...(nativeAttachments.length ? { nativeAttachments } : {}) })
          }
        } else if (event.type === 'assistant/message' && event.data.message?.id && visibleTurn && !seen.has(event.data.message.id)) {
          const text = eventText(event.data.message.content)
          if (text.trim()) {
            const details = tools && mainDetails(events.slice(start, index + 1), tools)
            start = index + 1
            seen.add(event.data.message.id)
            messages.push({ id: event.data.message.id, sequence: messages.length + 1, role: 'main',
              text, createdAt: event.time ?? 0, status: 'completed', ...(details?.length ? { details } : {}) })
          }
        } else if (event.type === 'turn/end') visibleTurn = false
      }
    }
    return { messages, missingPrefix: sourceEvents === undefined && !currentEvents.length }
  }

  private async transcriptFallbackTexts(messages: MainMessageRecord[]) {
    return this.storage.transaction(this.instanceId, async tx => {
      const values = new Map<string, string>()
      for (const message of messages) {
        if (message.role !== 'user') continue
        if (message.directionCommand) {
          const direction = await tx.get<{ receipt: MainWorkFollowUpView }>('main-work-direction', message.directionCommand)
          if (direction?.receipt.source.id === message.id) values.set(message.id, direction.receipt.originalUserText)
          continue
        }
        if (message.source && message.source.kind !== 'client' && message.id.startsWith('main-source-message:')) {
          const handoff = await tx.get<MainSourceHandoff>('main-source-handoff', message.id.slice('main-source-message:'.length))
          if (handoff) values.set(message.id, handoff.text)
          continue
        }
        if (message.text) continue
        const link = await tx.get<{ commandKey: string }>('main-message-command', message.id)
        const command = link && await tx.get<MainCommand>('main-command', link.commandKey)
        if (command?.text !== undefined) values.set(message.id, command.text)
      }
      return values
    })
  }

  private inputKey(request: MainInputAddress) {
    identifier(request.commandId, 'commandId')
    if (request.clientId !== undefined) identifier(request.clientId, 'clientId')
    return createHash('sha256').update(canonicalJson(request.clientId
      ? [this.source.sourceInstanceId, this.source.actorId, request.clientId, request.commandId]
      : [this.source.sourceInstanceId, this.source.actorId, request.commandId])).digest('hex')
  }

  async inputReceipt(request: MainInputAddress, authorize?: (tx: AsyncTx) => Promise<void>) {
    this.authorize(request)
    const key = this.inputKey(request)
    return this.storage.transaction(this.instanceId, async tx => {
      await authorize?.(tx)
      const command = await tx.get<MainCommand>('main-command', key)
      return command ? { messageId: command.messageId, status: command.status, userSequence: command.userSequence,
        ...(command.correction ? { correction: command.correction } : {}) } : null
    })
  }

  async send(request: MainSend, authorize?: (tx: AsyncTx) => Promise<void>) {
    const { run, receipt } = await this.submit(request, true, authorize)
    return run ?? receipt
  }

  async queue(request: MainSend, authorize?: (tx: AsyncTx) => Promise<void>, record?: RecordMainInput) {
    const { receipt, userSequence } = await this.submit(request, false, authorize, record)
    return { ...receipt, userSequence }
  }

  private async submit(request: MainSend, retryFailed: boolean, authorize?: (tx: AsyncTx) => Promise<void>, record?: RecordMainInput) {
    const accepted = await this.accept(request, retryFailed, authorize, record)
    const { binding, key, messageId, status, userSequence } = accepted
    const receipt = { ...binding, messageId, status }
    if (status !== 'queued' && status !== 'running' && status !== 'stopping') return { receipt, userSequence }
    const run = this.enqueue(binding, key, request.text, userSequence, request.mode, false)
    try {
      if (request.mode === 'steer' && accepted.fresh) await this.stopActiveForSteer(accepted)
    } finally {
      this.scheduleQueuedRuns()
    }
    return { run, receipt, userSequence }
  }

  private async stopActiveForSteer(accepted: { binding: MainBinding; key: string }) {
    const active = await commandTransaction(this.storage, this.instanceId, async tx => {
      const state = await this.state(tx)
      if (!state.activeCommand || state.activeCommand === accepted.key) return undefined
      const command = await tx.get<MainCommand>('main-command', state.activeCommand)
      return command ? { key: state.activeCommand, messageId: command.messageId } : undefined
    })
    if (!active) return
    const commandId = `main-steer-stop-${createHash('sha256').update(canonicalJson([
      accepted.key, active.messageId,
    ])).digest('hex')}`
    try {
      await this.stop({ ...accepted.binding, commandId, messageId: active.messageId })
    } catch (error) {
      if (!(error instanceof CoreError) || error.code !== 'MAIN_NOT_RUNNING') throw error
    }
  }

  private async accept(request: MainSend, retryFailed: boolean, authorize?: (tx: AsyncTx) => Promise<void>, record?: RecordMainInput) {
    this.authorize(request)
    const key = this.inputKey(request)
    if (request.nativeRequestId !== undefined) identifier(request.nativeRequestId, 'nativeRequestId')
    if (request.environmentId !== undefined) identifier(request.environmentId, 'environmentId')
    const { expectedPairedAt } = request
    if (expectedPairedAt !== undefined && (!Number.isSafeInteger(expectedPairedAt) || expectedPairedAt < 0
      || !request.environmentId || request.target !== 'remote-only')) {
      throw new CoreError('INVALID_INPUT', 'A pairing date requires a specific remote device.')
    }
    if (request.workspaceId !== undefined || request.projectId !== undefined) {
      identifier(request.workspaceId, 'workspaceId')
      if (request.projectId !== undefined) identifier(request.projectId, 'projectId')
      if (request.clientId || !this.resolveWorkspace || !request.environmentId || request.target === 'auto') {
        throw new CoreError('ENVIRONMENT_DENIED', 'Choose a specific authorized project target in the local product window.')
      }
    }
    if (request.target !== undefined && !['local-only', 'remote-only', 'auto'].includes(request.target)) {
      throw new CoreError('INVALID_INPUT', 'A Main message target is local-only, remote-only or auto.')
    }
    if (request.mode === 'correct') {
      identifier(request.replyTo, 'replyTo')
      if (request.work !== undefined) {
        if (!request.work || typeof request.work !== 'object' || Array.isArray(request.work) || Object.keys(request.work)
          .some(name => !['workItemId', 'ticketId', 'expectedTicketVersion', 'expectedGeneration'].includes(name))) {
          throw new CoreError('INVALID_INPUT', 'Choose one existing work item and its current version.')
        }
        identifier(request.work.workItemId, 'workItemId')
        identifier(request.work.ticketId, 'ticketId')
        if (request.work.expectedTicketVersion === undefined) throw new CoreError('INVALID_INPUT', 'Choose the current Ticket version.')
      }
      if (request.environmentId || request.attachments || request.workerProfiles || request.workerNode || request.delivery || request.isolation || request.target || request.workspaceId
        || request.projectId || request.nativeRequestId) throw new CoreError('INVALID_INPUT', 'Correct a reply using its message ID and text.')
    } else if (request.work !== undefined || request.replyTo !== undefined || request.mode !== undefined && !['queue', 'steer'].includes(request.mode)) {
      throw new CoreError('INVALID_INPUT', 'Choose queue, steer or correct for this Main input.')
    }
    if (typeof request.text !== 'string' || Buffer.byteLength(request.text) > 32768
      || !request.text.trim() && !request.attachments?.length) throw new CoreError('INVALID_INPUT', 'Send text or an authorized attachment within the Main message limit.')
    if (request.attachments !== undefined && (!Array.isArray(request.attachments) || request.attachments.length > 10
      || request.attachments.some(id => typeof id !== 'string'))) throw new CoreError('INVALID_INPUT', 'Choose at most ten attachment references.')
    if (request.workerNode !== undefined && (request.clientId || request.nativeRequestId || request.target !== 'remote-only'
      || request.isolation || request.attachments?.length || request.template)) {
      throw new CoreError('GRANT_DENIED', 'Choose registered nodes for a remote-only text task in the local Main conversation.')
    }
    if ((request.workerProfiles !== undefined || request.delivery !== undefined || request.isolation !== undefined) && request.clientId) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Choose Worker Profiles in the local Main conversation.')
    }
    const workerProfiles = structuredClone(request.workerProfiles)
    const selection = structuredClone(request.template)
    if (selection !== undefined && (request.clientId || request.nativeRequestId || request.mode === 'correct'
      || !request.projectId || !request.workspaceId || !request.environmentId || !request.target || request.target === 'auto'
      || request.delivery || selection?.confirmed !== true)) {
      throw new CoreError('GRANT_DENIED', 'Confirm the selected template revision, explicit project, execution target and budget in the local Main conversation.')
    }
    const planOptions = workPlanOptions(request)
    const fingerprint = createHash('sha256').update(canonicalJson([request.instanceId, request.text, request.attachments ?? [],
      ...(workerProfiles === undefined ? [] : [{ workerProfiles }]),
      ...(selection === undefined ? [] : [{ template: selection }]),
      ...(Object.keys(planOptions).length ? [planOptions] : []),
      ...(request.environmentId === undefined ? [] : [request.environmentId]),
      ...(request.target === undefined ? [] : [request.target]),
      ...(request.clientId === undefined ? [] : [request.clientId]),
      ...(request.nativeRequestId === undefined ? [] : [request.nativeRequestId]),
      ...(request.workspaceId ? [{ workspaceId: request.workspaceId, projectId: request.projectId ?? null }] : []),
      ...(expectedPairedAt === undefined ? [] : [{ expectedPairedAt }]),
      ...(request.replyTo ? [{ replyTo: request.replyTo }] : []),
      ...(request.work ? [{ work: request.work }] : []),
      ...(request.mode === undefined ? [] : [request.mode])])).digest('hex')
    return commandTransaction(this.baseStorage, this.instanceId, async root => {
      const tx = scopedMainTransaction(root, this.conversationId)
      await authorize?.(tx)
      const phoneScope = request.clientId?.startsWith('phone:') ? await phoneMainScope(tx, request.clientId, true) : undefined
      if (!this.sessions?.mainRoute) throw new CoreError('ROLE_NOT_CONFIGURED', 'Main needs its own explicit model route.')
      const state = await this.state(tx)
      const binding = this.binding(state)
      const prior = await tx.get<MainCommand>('main-command', key)
      if (prior) {
        if (prior.phoneScope !== phoneScope) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The phone is no longer authorized for this operation.')
        }
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This Main message identity was already used for different text.')
        // A lost acceptance response must never turn a replay into a second model attempt.
        const retry = retryFailed && !prior.asyncAcceptance && (prior.status === 'failed' || prior.status === 'interrupted')
        if (retry) {
          const { error: _error, ...current } = prior
          await this.updateCommandIn(tx, key, { ...current, status: 'queued', updatedAt: Date.now() })
        }
        return { binding, key, messageId: prior.messageId, userSequence: prior.userSequence,
          status: retry ? 'queued' as const : prior.status, fresh: retry }
      }
      let correction: MainCorrection | undefined
      if (request.replyTo) {
        const link = await tx.get<{ commandKey: string }>('main-message-command', request.replyTo)
        const original = link && await tx.get<MainCommand>('main-command', link.commandKey)
        if (!link || !original || original.messageId !== request.replyTo || original.clientId !== request.clientId
          || original.status !== 'completed' && (original.status !== 'running' || state.activeCommand !== link.commandKey)) {
          throw new CoreError('MAIN_TURN_STALE', 'Select a reply in this conversation to correct.')
        }
        correction = { replyTo: request.replyTo, mode: original.status === 'running' ? 'pending' : 'followup' }
        if (correction.mode === 'pending') {
          const correctionKeys = [...(original.correctionKeys ?? []), key]
          await tx.replace('main-command', link.commandKey, { ...original, correctionKeys })
        }
      }
      if (expectedPairedAt !== undefined) {
        if (!this.assertPairing) throw new CoreError('ENVIRONMENT_DENIED', 'Remote device verification is unavailable.')
        await this.assertPairing(tx, request.environmentId!, expectedPairedAt)
      }
      // A repeated work-card command shares the original Main history position and the same durable Worker input.
      const direction = request.work ? await this.directionIn(tx, state, { ...request, ...request.work }) : undefined
      if (direction && correction) {
        if (!direction.receipt.inputId || direction.receipt.attachment !== 'attached' || !direction.sequence) {
          throw new CoreError('TICKET_BLOCKED', 'Check the original work receipt before correcting this reply.')
        }
        correction.inputId = direction.receipt.inputId
      }
      const sequence = direction?.sequence ?? state.sequence + 1
      const messageId = direction?.receipt.source.id ?? `main-input-${randomUUID()}`
      await record?.(root, messageId, sequence)
      const automation = await this.automationWorkspace(tx, state)
      if (automation && (request.workspaceId && request.workspaceId !== automation.workspaceId
        || request.projectId && request.projectId !== automation.projectId || request.environmentId && request.environmentId !== automation.environmentId)) {
        throw new CoreError('ENVIRONMENT_DENIED', 'Use the directory linked to this automation conversation.')
      }
      const workspace = automation ?? (request.workspaceId ? await this.resolveWorkspace!(tx, { workspaceId: request.workspaceId,
        ...(request.projectId ? { projectId: request.projectId } : {}), environmentId: request.environmentId! }) : undefined)
      const target = request.target ?? workspace?.target ?? 'local-only'
      if (workspace && target !== workspace.target) throw new CoreError('ENVIRONMENT_DENIED', 'The selected project target changed.')
      const environmentId = automation?.environmentId ?? request.environmentId
        ?? (target === 'local-only' ? await this.defaultEnvironment?.(tx) ?? null : null)
      if (workerProfiles !== undefined) {
        if (!environmentId) throw new CoreError('ENVIRONMENT_DENIED', 'Choose an authorized directory for this Worker Profile.')
        await validateWorkerSelections(root, workerProfiles)
      }
      const template = selection && await previewTemplateIn(root, selection, request.text, workspace, workerProfiles, this.source.hostCapabilities)
      if (template?.gaps.length) throw new CoreError('TEMPLATE_REQUIREMENTS', 'Resolve these requirements before sending. ' + template.gaps.join(', '))
      const references = request.attachments?.length ? await this.attachments?.resolve(tx, { instanceId: this.instanceId,
        actorId: this.source.actorId, ...(request.clientId ? { clientId: request.clientId } : {}),
        environmentId: environmentId ?? '', ids: request.attachments }) : undefined
      if (request.attachments?.length && !references) throw new CoreError('UNAVAILABLE', 'Attachments are unavailable in this product Host.')
      const content: AdmittedPromptContentPart[] | undefined = references
        ? [...(request.text ? [{ type: 'text' as const, text: request.text }] : []), ...references.content] : undefined
      if (direction) {
        const message = await tx.get<MainMessageRecord>('main-message', messageKey(sequence))
        if (!message || message.id !== messageId || !message.directionCommand) throw new CoreError('INCOMPLETE_STATE', 'The original direction is missing.')
        await tx.replace('main-message', messageKey(sequence), { ...message, status: 'queued', correction })
      } else await tx.insert<MainMessage>('main-message', messageKey(sequence), { id: messageId, sequence, role: 'user', text: '',
        ...(correction ? { correction } : {}),
        createdAt: Date.now(), status: 'queued', ...(references ? { attachments: references.views } : {}),
        ...(request.clientId ? { source: { kind: 'client', clientId: request.clientId } as const } : {}) })
      const command: MainCommand = { fingerprint, messageId, userSequence: sequence, text: request.text,
        ...(correction ? { correction } : {}),
        ...(retryFailed ? {} : { asyncAcceptance: true }),
        inputDigest: createHash('sha256').update(request.text.trim()).digest('hex'), status: 'queued', updatedAt: Date.now(),
        environmentId, target, ...(workspace ? { workspace } : {}),
        ...(workerProfiles ? { workerProfiles } : {}), ...planOptions,
        ...(template ? { template: template.plan, ...(template.plan.delivery ? { delivery: template.plan.delivery } : {}) } : {}),
        ...(expectedPairedAt === undefined ? {} : { expectedPairedAt }),
        ...(content ? { content, assets: references!.assets, attachmentIds: [...request.attachments!] } : {}),
        ...(request.nativeRequestId === undefined ? {} : { nativeRequestId: request.nativeRequestId }),
        ...(request.mode === undefined ? {} : { mode: request.mode }),
        ...(phoneScope ? { phoneScope } : {}),
        ...(request.clientId ? { clientId: request.clientId } : {}) }
      if (!direction) await recordMainInput(tx, state, request.text, Date.now(), workspace?.projectId)
      await tx.insert<MainCommand>('main-command', key, command)
      await tx.insert('main-message-command', messageId, { commandKey: key })
      await this.activeCommand(tx, { ...command, key }, 'queued')
      const health = await this.healthHead(tx)
      await this.saveHealthHead(tx, { ...health, queuedInputs: health.queuedInputs + 1, lastStatus: 'queued', updatedAt: Date.now() })
      await tx.replace('main-state', 'main', { ...state, sequence: Math.max(sequence, state.sequence) })
      return { binding, key, messageId, userSequence: sequence, status: command.status, fresh: true }
    })
  }

  async directWork(request: WorkDirectionCommand, record?: RecordMainInput) {
    this.authorize(request)
    identifier(request.commandId, 'commandId')
    identifier(request.workItemId, 'workItemId')
    identifier(request.ticketId, 'ticketId')
    if (request.clientId !== undefined) identifier(request.clientId, 'clientId')
    if (typeof request.text !== 'string' || !request.text.trim() || Buffer.byteLength(request.text) > 32768) {
      throw new CoreError('INVALID_INPUT', 'A work follow-up needs text within the Main message limit.')
    }
    await this.open(request)
    return commandTransaction(this.baseStorage, this.instanceId, async root => {
      const tx = scopedMainTransaction(root, this.conversationId)
      const state = await this.state(tx)
      const original = await tx.get<MainCommand>('main-command', this.inputKey(request))
      if (original?.correction && !original.correction.inputId) {
        throw new CoreError('IDENTITY_CONFLICT', 'The command was already accepted as a reply-only change.')
      }
      return (await this.directionIn(tx, state, request, record && ((_, message, sequence) => record(root, message, sequence)))).receipt
    })
  }

  private async directionIn(tx: AsyncTx, state: MainState, request: WorkDirectionCommand, record?: RecordMainInput) {
    const work = this.work?.()
    if (!work) throw new CoreError('DELEGATION_UNAVAILABLE', 'Work follow-up is unavailable in this Host.')
    const text = request.text.trim()
    const key = createHash('sha256').update(canonicalJson([this.source.actorId, request.clientId ?? null,
      request.commandId])).digest('hex')
    const fingerprint = workDirectionFingerprint(request)
    const prior = await tx.get<{ fingerprint: string; receipt: MainWorkFollowUpView; sequence?: number }>('main-work-direction', key)
    if (prior) {
      if (request.clientId !== undefined) await navigationScope(tx, this.source.actorId, request.clientId, true)
      if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This follow-up command already has different input.')
      return prior
    }
    await this.automationWorkspace(tx, state)
    await assertWorkDirectionIn(tx, request, state.mainId)
    const sequence = state.sequence + 1
    const messageId = `main-direction-${randomUUID()}`
    await record?.(tx, messageId, sequence)
    const message: MainMessageRecord = { id: messageId, sequence, role: 'user', text, directionCommand: key,
      createdAt: Date.now(), status: 'completed', ...(request.clientId ? { source: { kind: 'client', clientId: request.clientId } } : {}) }
    await tx.insert('main-message', messageKey(sequence), message)
    const receipt = await work.followUpIn(tx, { commandId: `work-direction:${key}`, mainId: state.mainId,
      mainSessionId: state.mainSessionId, mainMessageId: messageId, originalUserText: text, workItemId: request.workItemId, text },
    { sequence, ticketId: request.ticketId })
    if (request.clientId && receipt.inputId) {
      const input = await tx.get<import('./work-inputs.js').WorkInput>('work-input', receipt.inputId)
      if (!input) throw new CoreError('INCOMPLETE_STATE', 'The direction input is missing.')
      await tx.replace('work-input', input.id, { ...input, clientId: request.clientId })
    }
    await tx.replace('main-message', messageKey(sequence), { ...message, text: '' })
    await recordMainActivity(tx, state)
    await tx.insert('main-work-direction', key, { fingerprint, receipt, sequence })
    await tx.replace('main-state', 'main', { ...state, sequence })
    return { fingerprint, receipt, sequence }
  }

  async resume(request: MainAddress) {
    const resumed = await this.schedulePendingInputs(request)
    await Promise.all(resumed)
    return { resumed: resumed.length }
  }

  async schedulePendingInputs(request: MainAddress) {
    this.authorize(request)
    const commands: { key: string; command: MainCommand; text: string }[] = []
    await commandTransaction(this.storage, this.instanceId, async tx => {
      let after: string | undefined
      while (true) {
        const page = await tx.scan<MainActiveCommand>('main-active-command', { limit: 100, ...(after === undefined ? {} : { after }) })
        for (const item of page.items) {
          // Unscoped queue keys start with '[' and sort before every named conversation's prefix.
          if (this.conversationId === 'main' && item.id.startsWith('main-conversation:')) return
          if (item.id !== activeCommandKey(item.value.userSequence, item.value.key)) continue
          const command = await tx.get<MainCommand>('main-command', item.value.key)
          if (!command || command.status !== 'queued' && command.status !== 'running' && command.status !== 'stopping') {
            await tx.remove('main-active-command', item.id)
            continue
          }
          const message = await tx.get<MainMessage>('main-message', messageKey(command.userSequence))
          if (message?.role === 'user') commands.push({ key: item.value.key, command, text: command.text ?? message.text })
        }
        if (!page.cursor) break
        if (after !== undefined && page.cursor <= after) throw new CoreError('INCOMPLETE_STATE', 'The Main input recovery cursor did not advance.')
        after = page.cursor
      }
    })
    commands.sort((left, right) => left.command.userSequence - right.command.userSequence)
    if (!commands.length) return []
    const binding = await this.open(request)
    const runs = commands.map(entry => this.enqueue(binding, entry.key, entry.text, entry.command.userSequence, entry.command.mode, false))
    try {
      for (const entry of commands) {
        if (entry.command.mode === 'steer') await this.stopActiveForSteer({ binding, key: entry.key })
      }
    } finally {
      this.scheduleQueuedRuns()
    }
    return runs
  }

  private async reconcileRecoverable() {
    if (!this.sessions) return
    const state = await commandTransaction(this.storage, this.instanceId, tx => this.state(tx))
    const binding = this.binding(state)
    const commands: { key: string; command: MainCommand }[] = []
    await commandTransaction(this.storage, this.instanceId, async tx => {
      let after: string | undefined
      while (true) {
        const page = await tx.scan<{ key: string; userSequence: number }>('main-reconcile-command', { limit: 100,
          ...(after === undefined ? {} : { after }) })
        for (const item of page.items) {
          // The default Main shares the physical index with named conversations.
          if (item.id !== reconcileCommandKey(item.value.key)) continue
          const command = await tx.get<MainCommand>('main-command', item.value.key)
          if (command?.status === 'failed') commands.push({ key: item.value.key, command })
          else await tx.remove('main-reconcile-command', item.id)
        }
        if (!page.cursor) break
        if (after !== undefined && page.cursor <= after) throw new CoreError('INCOMPLETE_STATE', 'The Main receipt recovery cursor did not advance.')
        after = page.cursor
      }
    })
    for (const entry of commands.sort((left, right) => left.command.userSequence - right.command.userSequence)) {
      await this.reconcile(binding, entry.key)
    }
  }

  private enqueue(binding: MainBinding, key: string, text: string, userSequence: number, mode?: MainCommand['mode'], schedule = true) {
    const existing = this.scheduled.get(key)
    if (existing) return existing
    this.pendingTurns++
    let resolve!: (result: MainRunResult) => void
    let reject!: (error: unknown) => void
    const tracked = new Promise<MainRunResult>((resolveRun, rejectRun) => {
      resolve = resolveRun
      reject = rejectRun
    })
    this.scheduled.set(key, tracked)
    // Both early receipts and startup recovery detach from the final result. Waiting callers still receive the rejection.
    void tracked.catch(() => {})
    this.queuedRuns.push({ binding, key, text, userSequence, ...(mode ? { mode } : {}), resolve, reject })
    if (schedule) this.scheduleQueuedRuns()
    return tracked
  }

  private scheduleQueuedRuns() {
    if (this.queueDrain || !this.queuedRuns.length) return
    const drain = this.tail.then(async () => {
      while (this.queuedRuns.length) {
        this.queuedRuns.sort((left, right) => Number(right.mode === 'steer') - Number(left.mode === 'steer')
          || left.userSequence - right.userSequence)
        const next = this.queuedRuns.shift()!
        try {
          next.resolve(await this.run(next.binding, next.key, next.text))
        } catch (error) {
          next.reject(error)
        } finally {
          this.pendingTurns--
          this.scheduled.delete(next.key)
        }
      }
    })
    this.queueDrain = drain
    this.tail = drain.catch(() => {})
    void drain.then(() => {
      if (this.queueDrain === drain) this.queueDrain = undefined
      this.scheduleQueuedRuns()
    }, () => {
      if (this.queueDrain === drain) this.queueDrain = undefined
      this.scheduleQueuedRuns()
    })
  }

  async stop(request: MainAddress & { commandId: string; messageId: string }, authorize?: (tx: AsyncTx) => Promise<void>) {
    this.authorize(request)
    identifier(request.commandId, 'commandId')
    identifier(request.messageId, 'messageId')
    const stopCommandKey = createHash('sha256').update(canonicalJson([
      'main-turn-stop-v1', this.source.sourceInstanceId, this.source.actorId, request.commandId,
    ])).digest('hex')
    const stop = await commandTransaction(this.storage, this.instanceId, async tx => {
      await authorize?.(tx)
      const prior = await tx.get<{ fingerprint: string; messageId: string }>('main-turn-stop-command', stopCommandKey)
      if (prior) {
        if (prior.messageId !== request.messageId) {
          throw new CoreError('IDENTITY_CONFLICT', 'The Main stop command was reused for a different turn.')
        }
        const stored = await tx.get<MainTurnStop>('main-turn-stop', prior.messageId)
        if (!stored) throw new CoreError('INCOMPLETE_STATE', 'The Main stop record is missing.')
        return stored
      }
      const index = await tx.get<{ commandKey: string }>('main-message-command', request.messageId)
      const state = await this.state(tx)
      if (!index || state.activeCommand !== index.commandKey) {
        throw new CoreError('MAIN_NOT_RUNNING', 'Only the current Main turn can be stopped.')
      }
      const command = await tx.get<MainCommand>('main-command', index.commandKey)
      if (!command || !['queued', 'running', 'stopping'].includes(command.status)) {
        throw new CoreError('MAIN_NOT_RUNNING', 'The Main turn is no longer running.')
      }
      const existing = await tx.get<MainTurnStop>('main-turn-stop', request.messageId)
      const record: MainTurnStop = existing ?? {
        id: `main-turn-stop:${request.messageId}`,
        version: 1,
        instanceId: this.instanceId,
        commandId: request.commandId,
        commandKey: index.commandKey,
        messageId: request.messageId,
        status: 'stopping',
        requestedAt: Date.now(),
      }
      if (!existing) await tx.insert('main-turn-stop', request.messageId, record)
      await this.updateCommandIn(tx, index.commandKey, { ...command, status: 'stopping' })
      await tx.insert('main-turn-stop-command', stopCommandKey, {
        fingerprint: createHash('sha256').update(canonicalJson([this.instanceId, request.messageId])).digest('hex'),
        messageId: request.messageId,
      })
      return record
    })
    const controller = this.turnControllers.get(stop.commandKey)
    if (controller) controller.abort()
    else {
      await this.confirmStopped(stop.commandKey, stop.messageId, 'host-restart')
      return commandTransaction(this.storage, this.instanceId, tx => tx.get<MainTurnStop>('main-turn-stop', stop.messageId))
    }
    return stop
  }

  private tools(binding: MainBinding, command: MainCommand, originalUserText: string, configurationRevision: number): NativeTool[] {
    const checkAttachments = async () => {
      if (!command.attachmentIds?.length) return
      if (!this.attachments) throw new CoreError('UNAVAILABLE', 'The product attachment service is unavailable.')
      await this.storage.transaction(this.instanceId, tx => this.attachments!.resolve(tx, {
        instanceId: this.instanceId, actorId: this.source.actorId,
        ...(command.clientId ? { clientId: command.clientId } : {}),
        environmentId: command.environmentId ?? '', ids: command.attachmentIds! }))
    }
    return [
      ...this.memoryTools(binding, command.messageId),
      ...this.referencedProgress(binding, command, originalUserText),
      { name: 'delegate_work', description: 'Create one durable WorkBrief for one to four independent items on the execution target selected by the user. Give every item a clear goal, strict constraints and observable acceptance criteria. When attachments are present, assign their exact IDs to each item with attachmentIds; an item without attachments uses an empty array. Set capabilities to browser, mcp or office when the request requires one. Use pathGrants only for exact absolute paths and operations the user explicitly authorized for this task; never infer or expand them, and ask before adding access that the user has not granted. The Router cannot expand these grants. The Router decides and establishes the Tickets; this tool does not mean any Worker started or completed.'
          + planInstructions
          + (command.template ? ' Delegate the following user-confirmed template steps unchanged. Keep this order and use only the granted capabilities. ' + JSON.stringify(command.template.items) : '')
          + (command.delivery ? ' Preserve these user-selected joint delivery item references exactly and include all branch items plus the joining item. ' + JSON.stringify(command.delivery) : '')
          + (command.isolation?.byRef ? ' Preserve these item references for the user-selected repository baselines. ' + JSON.stringify(Object.keys(command.isolation.byRef)) : '')
          + (command.workerProfiles ? ' Preserve the requested item order. The user selected a Worker Profile for item ' + command.workerProfiles.length + '. If the request has fewer items, ask the user to clarify before delegating.' : '')
          + (command.attachmentIds?.length ? ` Available attachments: ${JSON.stringify(command.attachmentIds.map((id, index) => ({ id, name: command.assets?.[index]?.name ?? '' })))}.` : ''),
        parameters: delegationParameters,
        execute: async args => {
          const work = this.work?.()
          const target = command.target ?? 'local-only'
          if (!work || target === 'local-only' && !command.environmentId) return JSON.stringify({ status: 'rejected', code: 'DELEGATION_UNAVAILABLE', ticketCreated: false, message: 'No authorized execution target was selected for this input; no work was started.' })
          const items = command.template?.items ?? (Array.isArray(args.items) ? args.items.map(item => {
            const value = item && typeof item === 'object' ? item as Record<string, unknown> : {}
            return {
              goal: value.goal,
              constraints: value.constraints ?? args.constraints,
              acceptanceCriteria: value.acceptanceCriteria ?? args.acceptanceCriteria,
              ...(value.attachmentIds === undefined ? {} : { attachmentIds: value.attachmentIds }),
              ...planReferences(value),
            }
          }) as MainWorkIntent[] : undefined)
          if (command.assets?.length && items && items.length > 1
            && items.some(item => !Array.isArray(item.attachmentIds))) {
            return JSON.stringify({ status: 'rejected', code: 'ATTACHMENT_SCOPE_AMBIGUOUS', ticketCreated: false,
              message: 'Assign the original attachment IDs to each work item explicitly.' })
          }
          await checkAttachments()
          await this.checkAutomation(binding)
          if (command.template && args.pathGrants !== undefined) throw new CoreError('GRANT_DENIED', 'Use the reviewed destination Environment for this template.')
          const capabilities = command.template?.capabilities ?? validateRequiredCapabilities(args.capabilities)
          const content = command.content?.filter(block => block.type !== 'text')
          if (command.attachmentIds?.length && (command.assets?.length !== command.attachmentIds.length
            || content?.length !== command.attachmentIds.length)) {
            throw new CoreError('INCOMPLETE_STATE', 'The Main attachment catalog no longer matches the admitted input.')
          }
          const attachments = command.attachmentIds?.map((id, index) => ({ id, asset: command.assets![index]!,
            ...(content?.[index]?.type === 'image' ? { image: content[index].attachment } : {}) }))
          const brief = await work.create({ commandId: `main-work:${command.messageId}`, mainId: binding.mainId,
            mainSessionId: binding.mainSessionId, routerSessionId: binding.routerSessionId, mainMessageId: command.messageId,
            originalUserText, ...(attachments?.length ? { attachments } : {}),
            ...(command.clientId ? { attachmentClientId: command.clientId } : {}),
            ...(items ? { items } : { goal: args.goal ?? '', constraints: args.constraints ?? '', acceptanceCriteria: args.acceptanceCriteria ?? '' }),
            configurationRevision, target, ...(capabilities?.length ? { capabilities } : {}),
            ...(command.workerProfiles ? { workerProfiles: command.workerProfiles } : {}),
            ...(command.template ? { template: { id: command.template.id, revision: command.template.revision, budget: command.template.budget } } : {}),
            ...workPlanOptions(command),
            ...(args.pathGrants === undefined ? {} : { pathGrants: args.pathGrants }),
            ...(command.workspace ? { workspace: command.workspace } : {}),
            ...(command.expectedPairedAt === undefined ? {} : { expectedPairedAt: command.expectedPairedAt }),
            ...(command.environmentId ? { environmentId: command.environmentId } : {}) })
          return JSON.stringify(await work.query(binding.mainId, { workBriefId: brief.id }))
        } },
      { name: 'query_work', description: 'Read a bounded status, receipt and verified result for a work item already visible in the Main conversation.',
        parameters: { workBriefId: { type: 'string' }, workItemId: { type: 'string' } },
        execute: async args => {
          const work = this.work?.()
          return work ? JSON.stringify(await work.query(binding.mainId, {
            ...(args.workBriefId ? { workBriefId: args.workBriefId } : {}), ...(args.workItemId ? { workItemId: args.workItemId } : {}),
          }))
            : JSON.stringify({ status: 'unavailable', code: 'DELEGATION_UNAVAILABLE', ticketCreated: false })
        } },
      { name: 'read_work_evidence', description: 'Read one bounded page of original authorized evidence for a work item visible in this Main conversation. Use the returned cursor to continue when truncated; do not treat a summary as the original request or full tool output.',
        parameters: {
          workItemId: { type: 'string', required: true },
          kind: { type: 'string', required: true },
          id: { type: 'string' },
          threadId: { type: 'string' },
          objectId: { type: 'string' },
          after: { type: 'string' },
          maxBytes: { type: 'number' },
        },
        execute: async args => {
          const work = this.work?.()
          if (!work) return JSON.stringify({ status: 'unavailable', code: 'DELEGATION_UNAVAILABLE' })
          return JSON.stringify(await work.evidence(binding.mainId, {
            workItemId: args.workItemId ?? '',
            ref: {
              kind: args.kind,
              ...(args.id ? { id: args.id } : {}),
              ...(args.threadId ? { threadId: args.threadId } : {}),
              ...(args.objectId ? { objectId: args.objectId } : {}),
            },
            ...(args.after ? { after: args.after } : {}),
            ...(args.maxBytes === undefined ? {} : { maxBytes: args.maxBytes }),
          }))
        } },
      { name: 'follow_up_work', description: 'Send an explicit user follow-up or direction change to exactly one existing workItemId. Use this only when the user unambiguously identifies that displayed work item. Never substitute the current page, focus, recency, a Worker, or another item. If the target is unclear, ask the user which work item they mean. Add pathGrants only for exact absolute paths and operations the user just authorized for this same task; ask before adding any access the user did not explicitly grant. A follow-up without pathGrants keeps the current direction but retires its previous path grants.',
        parameters: {
          workItemId: { type: 'string', required: true },
          text: { type: 'string', required: true },
          reason: { type: 'string' },
          pathGrants: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                operations: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
        execute: async args => {
          const work = this.work?.()
          if (!work) return JSON.stringify({ status: 'unavailable', code: 'DELEGATION_UNAVAILABLE', ticketCreated: false })
          await this.checkAutomation(binding)
          const followUp = {
            commandId: `main-follow-up:${command.messageId}:${args.workItemId}`,
            mainId: binding.mainId,
            mainSessionId: binding.mainSessionId,
            mainMessageId: command.messageId,
            originalUserText,
            workItemId: args.workItemId ?? '',
            text: args.text ?? '',
            ...(args.reason ? { reason: args.reason } : {}),
            ...(args.pathGrants === undefined ? {} : { pathGrants: args.pathGrants }),
          }
          if (this.conversationId === 'main') return JSON.stringify(await work.followUp(followUp))
          return JSON.stringify(await commandTransaction(this.storage, this.instanceId, tx => work.followUpIn(tx, followUp)))
        } },
    ]
  }

  private async sourceAttachments(tx: AsyncTx, handoff: MainSourceHandoff) {
    if (!handoff.attachments?.length) return undefined
    if (!handoff.sourceActorId || !handoff.environmentId) throw new CoreError('INCOMPLETE_STATE', 'The source attachment owner is missing.')
    const event = await tx.get<SourceEvent>('source-event', handoff.sourceEventId)
    if (!event || event.source.actorId !== handoff.sourceActorId || event.source.sourceInstanceId !== handoff.sourceInstanceId
      || !await isCurrentSourceEvent(tx, event)) throw new CoreError('SOURCE_NOT_CURRENT', 'The attached source is no longer current.')
    return resolveProductAttachments(tx, { instanceId: this.instanceId, actorId: handoff.sourceActorId,
      environmentId: handoff.environmentId, ids: handoff.attachments.map(attachment => attachment.id), expected: handoff.attachments })
  }

  private sourceTool(binding: MainBinding, handoff: MainSourceHandoff, messageId: string, configurationRevision: number): NativeTool {
    return {
      name: 'delegate_work',
      description: handoff.sourceInstanceId.startsWith('schedule:')
        ? 'Delegate this authorized scheduled occurrence within its saved rule to one to four independent work items. Do not expand its scope or send it to another audience.'
        : 'Delegate this one authorized source request to one to four independent work items. The original source remains the default acknowledgement and result audience until a separately verified authority changes it.'
          + ' Set capabilities to browser, mcp or office only when the source request requires one.'
          + (handoff.attachments?.length ? ` Assign exact attachment IDs to each item; empty items use []. Available: ${JSON.stringify(handoff.attachments.map(({ id, name }) => ({ id, name })))}.` : ''),
      parameters: {
        items: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              goal: { type: 'string', required: true },
              constraints: { type: 'string' },
              acceptanceCriteria: { type: 'string' },
              attachmentIds: { type: 'array', items: { type: 'string' } },
              ...planFields,
            },
          },
        },
        goal: { type: 'string' },
        constraints: { type: 'string' },
        acceptanceCriteria: { type: 'string' },
        capabilities: { type: 'array', items: { type: 'string' } },
      },
      execute: async args => {
        const work = this.work?.()
        if (!work) return JSON.stringify({ status: 'rejected', code: 'DELEGATION_UNAVAILABLE', ticketCreated: false })
        const items = Array.isArray(args.items) ? args.items.map(item => {
          const value = item && typeof item === 'object' ? item as Record<string, unknown> : {}
          return { goal: value.goal, constraints: value.constraints ?? args.constraints, acceptanceCriteria: value.acceptanceCriteria ?? args.acceptanceCriteria,
            ...(value.attachmentIds === undefined ? {} : { attachmentIds: value.attachmentIds }), ...planReferences(value) }
        }) as MainWorkIntent[] : undefined
        if (handoff.attachments?.length && items && items.length > 1 && items.some(item => !Array.isArray(item.attachmentIds))) {
          return JSON.stringify({ status: 'rejected', code: 'ATTACHMENT_SCOPE_AMBIGUOUS', ticketCreated: false,
            message: 'Assign each admitted source attachment explicitly to a work item.' })
        }
        await this.storage.transaction(this.instanceId, tx => this.sourceAttachments(tx, handoff))
        const workspace = await this.checkAutomation(binding, true, handoff)
        const attachments = handoff.attachments?.map(({ id, asset, content }) => ({ id, asset,
          ...(content.type === 'image' ? { image: content.attachment } : {}) }))
        const capabilities = handoff.goal ? [] : validateRequiredCapabilities(args.capabilities)
        const selection = handoff.goal ? { items: [handoff.goal.intent] }
          : items ? { items } : { goal: args.goal ?? '', constraints: args.constraints ?? '', acceptanceCriteria: args.acceptanceCriteria ?? '' }
        const brief = await work.create({
          commandId: `main-source-work:${handoff.id}`,
          mainId: binding.mainId,
          mainSessionId: binding.mainSessionId,
          routerSessionId: binding.routerSessionId,
          mainMessageId: messageId,
          originalUserText: handoff.text,
          sourceHandoffId: handoff.id,
          ...(workspace ? { workspace, environmentId: workspace.environmentId, target: workspace.target } : {}),
          ...(attachments?.length ? { attachments, environmentId: handoff.environmentId } : {}),
          ...selection,
          configurationRevision, ...(capabilities?.length ? { capabilities } : {}),
        })
        return JSON.stringify(await work.query(binding.mainId, { workBriefId: brief.id }))
      },
    }
  }

  notifySource(handoff: MainSourceHandoff & { automation?: AutomationOwner }, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (handoff.automation && this.conversationId === 'main') {
      return this.forConversation(handoff.automation.conversationId).notifySource(handoff, signal)
    }
    if (this.pendingTurns) throw new CoreError('MAIN_BUSY', 'Main is handling another turn; keep this source handoff queued.')
    this.pendingTurns++
    const turn = this.tail.then(async () => {
      signal.throwIfAborted()
      const binding = await this.open({ instanceId: this.instanceId, conversationId: this.conversationId })
      const workspace = await this.checkAutomation(binding, true, handoff)
      if (handoff.mainId !== binding.mainId || handoff.instanceId !== this.instanceId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source handoff belongs to another Main.')
      }
      const key = `main-source:${handoff.id}`
      const fromIm = handoff.sourceInstanceId.startsWith('im:')
      const isolated = fromIm && !handoff.imDestination?.useMainSession
      const sessionId = isolated ? `im-${createHash('sha256').update(handoff.threadId).digest('hex')}` : binding.mainSessionId
      let prepared = await commandTransaction(this.storage, this.instanceId, async tx => {
        const prior = await tx.get<MainSourceCommand>('main-source-command', key)
        if (prior) return { ...prior, handoffId: prior.handoffId ?? handoff.id, turnMessageId: prior.turnMessageId ?? prior.messageId,
          sessionId: prior.sessionId ?? binding.mainSessionId, sessionGeneration: prior.sessionGeneration ?? binding.generation }
        const state = await this.state(tx)
        const sequence = state.sequence + 1
        const messageId = `main-source-message:${handoff.id}`
        const admitted = await this.sourceAttachments(tx, handoff)
        await recordMainActivity(tx, state)
        await tx.insert<MainMessageRecord>('main-message', messageKey(sequence), { id: messageId, sequence, role: 'user', text: '', inputFrom: sessionId,
          createdAt: Date.now(), status: 'running', ...(admitted ? { attachments: admitted.views } : {}),
          source: { kind: fromIm ? 'im' : handoff.sourceInstanceId.startsWith('schedule:') ? 'schedule'
            : handoff.sourceInstanceId.startsWith('feishu:') ? 'feishu' : 'github', sourceInstanceId: handoff.sourceInstanceId,
            eventId: handoff.sourceEventId, objectId: handoff.objectId, threadId: handoff.threadId, authorId: handoff.authorId, reference: handoff.reference } })
        await tx.replace('main-state', 'main', { ...state, sequence })
        const command: MainSourceCommand = { state: 'running', handoffId: handoff.id, messageId, turnMessageId: messageId, userSequence: sequence,
          sessionId, sessionGeneration: binding.generation, attempt: 1 }
        await tx.insert('main-source-command', key, command)
        return command
      })
      if (prepared.state === 'completed') return
      if (prepared.handoffId !== handoff.id || !isolated && (prepared.sessionId !== binding.mainSessionId
        || prepared.sessionGeneration !== binding.generation)) {
        throw new CoreError('INCOMPLETE_STATE', 'The source Main recovery state does not match the current Main Session generation.')
      }
      let answer: string | undefined
      const persistedTurn = await this.sessions!.hasMessage(prepared.sessionId, prepared.turnMessageId)
      if (persistedTurn.found) {
        answer = await this.readReply({ ...binding, mainSessionId: prepared.sessionId }, prepared.turnMessageId)
      }
      if (!answer && persistedTurn.found) {
        prepared = await commandTransaction(this.storage, this.instanceId, async tx => {
          const current = await tx.get<MainSourceCommand>('main-source-command', key)
          if (!current || current.state === 'completed') throw new CoreError('MAIN_SOURCE_FAILED', 'The source recovery receipt disappeared.')
          if (current.attempt >= 10) throw new CoreError('MAIN_SOURCE_FAILED', 'The source Main recovery budget is exhausted.')
          const attempt = current.attempt + 1
          const command: MainSourceCommand = { ...current, state: 'running', attempt,
            turnMessageId: sourceRecoveryMessageId(handoff.id, current.sessionGeneration, attempt) }
          await tx.replace('main-source-command', key, command)
          const user = await tx.get<MainMessage>('main-message', messageKey(current.userSequence))
          if (user) {
            const { error: _error, ...retry } = user
            await tx.replace('main-message', messageKey(current.userSequence), { ...retry, status: 'running' })
          }
          return command
        })
      }
      let rolloverPrepared = false
      const prepareFork = async (childSessionId: string, throughSeq?: number, timing?: ForkTiming) => {
        const snapshot = fromIm ? undefined : await this.work?.()?.handoff(binding.mainId)
        prepared = await commandTransaction(this.storage, this.instanceId, async tx => {
          const current = await tx.get<MainSourceCommand>('main-source-command', key)
          if (!current || current.state === 'completed') throw new CoreError('MAIN_SOURCE_FAILED', 'The source recovery receipt disappeared.')
          if (current.handoffId !== handoff.id || !isolated && (current.sessionId !== binding.mainSessionId
            || current.sessionGeneration !== binding.generation)) {
            throw new CoreError('INCOMPLETE_STATE', 'The source Main Session changed while its rollover was being prepared.')
          }
          if (current.attempt >= 10) throw new CoreError('MAIN_SOURCE_FAILED', 'The source Main recovery budget is exhausted.')
          const state = await this.state(tx)
          const sessionGeneration = Math.max(state.generation, current.sessionGeneration) + 1
          const attempt = current.attempt + 1
          const turnMessageId = sourceRecoveryMessageId(handoff.id, sessionGeneration, attempt)
          const command: MainSourceCommand = { ...current, state: 'running', sessionId: childSessionId,
            sessionGeneration, turnMessageId, attempt }
          await tx.replace('main-source-command', key, command)
          if (isolated) return command
          if (state.mainSessionId !== binding.mainSessionId || state.generation !== binding.generation || state.activeCommand) {
            throw new CoreError('MAIN_TURN_STALE', 'The source turn no longer owns this Main generation.')
          }
          await this.appendRollover(tx, state, childSessionId, throughSeq, snapshot ?? { workIndex: [], evidenceRefs: [] }, 'source', timing)
          const rollover: MainSourceRollover = {
            id: `${JSON.stringify(['main-source-rollover', handoff.id])}:${childSessionId}`,
            version: 1,
            instanceId: this.instanceId,
            mainId: binding.mainId,
            handoffId: handoff.id,
            sourceCommandKey: key,
            previousSessionId: current.sessionId,
            sessionId: childSessionId,
            previousGeneration: current.sessionGeneration,
            sessionGeneration,
            previousTurnMessageId: current.turnMessageId,
            turnMessageId,
            attempt,
            reason: 'CONTEXT_WINDOW',
            createdAt: Date.now(),
          }
          if (!await tx.replace('main-source-rollover', rollover.id, rollover)) await tx.insert('main-source-rollover', rollover.id, rollover)
          return command
        })
        rolloverPrepared = true
      }
      if (!answer) {
        const configured = await this.prepare?.(prepared.sessionId, workspace)
        const sourceContent = !persistedTurn.found ? await this.storage.transaction(this.instanceId, tx => this.sourceAttachments(tx, handoff)) : undefined
        const prompt = `[${fromIm ? 'Paired IM message' : handoff.sourceInstanceId.startsWith('schedule:') ? 'Scheduled occurrence'
          : `${handoff.sourceInstanceId.startsWith('feishu:') ? 'Feishu' : 'GitHub'} request`}${prepared.attempt > 1 ? ' recovery' : ''}]\nThis is one authorized source handoff, not a private transcript. ${prepared.attempt > 1
            ? 'The previous Main turn ended without a reply. Continue the same durable request and produce one safe reply; do not repeat completed side effects. '
            : 'When the request is actionable, use delegate_work and preserve the source reference. If no work is justified, give a brief answer to this requester only, suitable for the original conversation. Do not include private Main context or other discussions.'}\n${JSON.stringify({
              sourceEventId: handoff.sourceEventId, sourceInstanceId: handoff.sourceInstanceId, threadId: handoff.threadId, objectId: handoff.objectId,
              mainSessionGeneration: prepared.sessionGeneration,
              authorId: handoff.authorId, reference: handoff.reference, text: handoff.text,
              ...(handoff.attachments ? { attachments: handoff.attachments.map(({ id, name, kind }) => ({ id, name, kind })) } : {}),
            })}`
        const result = await this.sessions!.run({ role: 'main', sessionId: prepared.sessionId, messageId: prepared.turnMessageId, signal,
          usageScope: { lane: 'background', ...(workspace ? { workspaceId: workspace.workspaceId, projectId: workspace.projectId } : {}),
            ...(handoff.goal ? { goalId: handoff.goal.goalId } : {}) },
          ...(!fromIm ? { evidence: this.mainEvidence(binding) } : {}), phase: 'source',
          timeoutMs: 15_000, requireExisting: !!workspace && !fromIm || !isolated && prepared.sessionGeneration > 0,
          ...(workspace ? { cwd: workspace.directory } : {}),
          onForkPrepared: prepareFork,
          text: prompt,
          ...(sourceContent ? { content: [{ type: 'text' as const, text: prompt }, ...sourceContent.content],
            onDelivered: async () => { await this.storage.transaction(this.instanceId, tx => this.sourceAttachments(tx, handoff)) } } : {}),
          tools: [this.sourceTool(binding, handoff, prepared.messageId, configured?.revision ?? 1), ...(fromIm ? [] : this.memoryTools(binding))],
          ...(workspace || configured?.revalidate ? { revalidate: async () => {
            await this.checkAutomation(binding, true, handoff)
            await configured?.revalidate?.()
          } } : {}),
          ...(configured?.injectedSkills ? { injectedSkills: configured.injectedSkills } : {}),
          ...(configured ? { profile: configured.profile } : {}) })
        if (result.forkedSessionId) {
          if (!rolloverPrepared) await prepareFork(result.forkedSessionId, result.turnEndSeq)
          throw new CoreError('MAIN_SOURCE_ROLLOVER', 'Main reached its context limit and prepared a new Session for the same source handoff.')
        }
        answer = projectMainTurn(result.events as MainEvent[], prepared.turnMessageId).answer
      }
      if (!answer) throw new CoreError('MAIN_SOURCE_FAILED', 'Main ended the source handoff without a visible reply.')
      signal.throwIfAborted()
      await commandTransaction(this.storage, this.instanceId, async tx => {
        const command = await tx.get<MainSourceCommand>('main-source-command', key)
        if (!command || command.state === 'completed') return
        const state = await this.state(tx)
        const sequence = state.sequence + 1
        await recordMainActivity(tx, state, sequence)
        if (!isolated && command.sessionId === state.mainSessionId && command.sessionGeneration === state.generation) {
          await recordMainProgress(tx, state, { sequence })
        }
        await tx.insert<MainMessageRecord>('main-message', messageKey(sequence), { id: `source-reply:${handoff.id}`, sequence, role: 'main',
          text: '', createdAt: Date.now(), status: 'completed',
          replyFrom: { sessionId: prepared.sessionId, messageId: prepared.turnMessageId } })
        const user = await tx.get<MainMessage>('main-message', messageKey(command.userSequence))
        if (user) {
          const { error: _error, ...settledUser } = user
          await tx.replace('main-message', messageKey(command.userSequence), { ...settledUser, status: 'completed' })
        }
        await tx.replace('main-state', 'main', { ...state, sequence })
        const current = await tx.get<MainSourceHandoff>('main-source-handoff', handoff.id)
        if (current && current.state !== 'discarded') {
          const { lastError: _error, ...settled } = current
          await tx.replace('main-source-handoff', handoff.id,
            { ...settled, state: current.state === 'delegated' ? 'delegated' : 'presented', mainMessageId: prepared.messageId, updatedAt: Date.now() })
          if ((fromIm || current.sourceInstanceId.startsWith('feishu:')) && current.state !== 'delegated' && !current.workBriefId && this.enqueueEffect) {
            const replyId = `main-source-reply:${handoff.id}`
            const effect = await this.enqueueEffect(tx, { key: replyId, stream: 'outbox', scope: `main:${binding.mainId}`,
              payload: { type: 'main-source-reply', replyId } })
            await tx.insert('main-source-reply', replyId, { id: replyId, handoffId: handoff.id, mainId: binding.mainId,
              sourceEventId: current.sourceEventId, nativeVersion: current.nativeVersion, text: answer,
              destination: { sourceInstanceId: current.sourceInstanceId, actorId: current.authorId,
                eventId: current.objectId, threadId: current.threadId }, effectId: effect.id, effectGeneration: effect.generation,
              createdAt: Date.now() })
          }
        }
        await tx.replace('main-source-command', key, { ...command, state: 'completed' })
      })
    }).catch(async error => {
      await this.storage.transaction(this.instanceId, async tx => {
        const key = `main-source:${handoff.id}`
        const command = await tx.get<MainSourceCommand>('main-source-command', key)
        if (command && command.state !== 'completed') {
          const rollover = error instanceof CoreError && error.code === 'MAIN_SOURCE_ROLLOVER'
          if (!rollover) await tx.replace('main-source-command', key, { ...command, state: 'failed' })
          const user = await tx.get<MainMessage>('main-message', messageKey(command.userSequence))
          if (user && !rollover) await tx.replace('main-message', messageKey(command.userSequence), { ...user, status: 'failed' })
          const current = await tx.get<MainSourceHandoff>('main-source-handoff', handoff.id)
          if (current && current.state !== 'delegated' && current.state !== 'discarded') {
            const withdrawn = error instanceof CoreError && ['ATTACHMENT_REVOKED', 'NOT_FOUND', 'REFERENCE_STALE', 'SOURCE_NOT_CURRENT'].includes(error.code)
            await tx.replace('main-source-handoff', handoff.id, { ...current,
              ...(withdrawn ? { state: 'discarded' as const } : {}),
              lastError: rollover ? 'CONTEXT_WINDOW' : withdrawn ? error.code : error instanceof Error ? error.message.slice(0, 1024) : 'MAIN_SOURCE_FAILED',
              updatedAt: Date.now() })
          }
        }
      }).catch(() => {})
      if (error instanceof CoreError && ['MAIN_SOURCE_ROLLOVER', 'EXECUTION_PAUSED'].includes(error.code)) throw error
      throw new CoreError('MAIN_SOURCE_FAILED', error instanceof Error ? error.message : 'Main could not recover the source request.')
    }).finally(() => { this.pendingTurns-- })
    this.tail = turn.catch(() => {})
    return turn
  }

  private replyCorrections(key: string, command: MainCommand, binding: MainBinding) {
    let batch: { key: string; command: MainCommand }[] = []
    let corrected = !!command.correction
    let ownReceipt = command.correction?.firstRequest !== undefined
    const check = async (tx: AsyncTx) => {
      const state = await this.state(tx)
      const parent = await tx.get<MainCommand>('main-command', key)
      if (state.activeCommand !== key || state.generation !== binding.generation || state.mainSessionId !== binding.mainSessionId
        || parent?.status !== 'running' || parent.messageId !== command.messageId) {
        throw new CoreError('MAIN_TURN_STALE', 'This reply no longer accepts direction changes.')
      }
      if (command.clientId?.startsWith('phone:')) {
        if (await phoneMainScope(tx, command.clientId, true) !== command.phoneScope) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The phone is no longer authorized for this operation.')
        }
      } else if (command.clientId) await navigationScope(tx, binding.mainId, command.clientId, true)
      return parent
    }
    const stepInputs: StepInputs = {
      collect: async () => {
        batch = await this.storage.transaction(this.instanceId, async tx => {
          const parent = await check(tx)
          const corrections = []
          for (const correctionKey of parent.correctionKeys ?? []) {
            const row = await tx.get<MainCommand>('main-command', correctionKey)
            if (row?.status === 'queued' && row.correction?.replyTo === parent.messageId && row.clientId === parent.clientId
              && row.correction.mode === 'pending' && row.text) corrections.push({ key: correctionKey, command: row })
          }
          return corrections
        })
        return batch.map(entry => ({ id: entry.command.messageId, text: entry.command.text! }))
      },
      validate: async () => {
        if (batch.length || corrected || command.phoneScope) await this.storage.transaction(this.instanceId, check)
      },
      requested: async firstRequest => {
        if (!batch.length && (!command.correction || ownReceipt)) return
        if (!await this.sessions!.flush(binding.mainSessionId)) throw new CoreError('PERSISTENCE_REQUIRED', 'Persist the reply correction before confirming receipt.')
        await commandTransaction(this.storage, this.instanceId, async tx => {
          const parent = await check(tx)
          if (parent.correction && !parent.correction.firstRequest) {
            await this.updateCommandIn(tx, key, { ...parent, correction: { ...parent.correction, mode: 'followup', firstRequest } })
          }
          for (const entry of batch) {
            const row = await tx.get<MainCommand>('main-command', entry.key)
            if (row?.status !== 'queued' || row.messageId !== entry.command.messageId || row.correction?.replyTo !== parent.messageId) {
              throw new CoreError('MAIN_TURN_STALE', 'The reply correction changed before receipt.')
            }
            await this.updateCommandIn(tx, entry.key, { ...row, status: 'completed', updatedAt: firstRequest.at,
              correction: { ...row.correction, mode: 'same-turn', firstRequest } })
          }
        })
        corrected = true
        ownReceipt = true
        batch = []
      },
    }
    const tools = (entries: NativeTool[]) => entries.map(tool => {
      if (!['delegate_work', 'follow_up_work'].includes(tool.name)) return tool
      return { ...tool, execute: async (...args: Parameters<NativeTool['execute']>) => {
        if (corrected) throw new CoreError('REPLY_ONLY', 'This change is for the Main reply. The work already has its own direction.')
        return tool.execute(...args)
      } }
    })
    return { stepInputs, tools }
  }

  private async run(binding: MainBinding, key: string, text: string) {
    if (this.closed) throw new CoreError('RUNTIME_CLOSED', 'The Main conversation is closed.')
    await this.restorePreparedFork()
    let state = await commandTransaction(this.storage, this.instanceId, tx => this.state(tx))
    let current = this.binding(state)
    if (current.mainId !== binding.mainId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The durable Main input belongs to another conversation.')
    const command = await commandTransaction(this.storage, this.instanceId, tx => tx.get<MainCommand>('main-command', key))
    if (!command) throw new CoreError('INCOMPLETE_STATE', 'The Main input receipt is missing.')
    if (command.status === 'stopping') {
      await this.confirmStopped(key, command.messageId, 'host-restart')
      return { ...current, messageId: command.messageId, status: 'stopped' as const }
    }
    if (command.status !== 'queued' && command.status !== 'running') return { ...current, messageId: command.messageId, status: command.status }
    if (command.correction?.mode === 'pending') {
      const stopped = await this.storage.transaction(this.instanceId, tx => tx.get('main-turn-stop', command.correction!.replyTo))
      if (stopped) {
        await this.updateCommand(key, 'stopped')
        return { ...current, messageId: command.messageId, status: 'stopped' as const }
      }
    }
    const controller = new AbortController()
    this.controllers.add(controller)
    try {
      if (state.activeCommand && state.activeCommand !== key) {
        if (!await this.reconcile(current, state.activeCommand)) {
          await this.updateCommand(state.activeCommand, 'failed', 'MAIN_TURN_INTERRUPTED')
        }
        state = await commandTransaction(this.storage, this.instanceId, tx => this.state(tx))
        current = this.binding(state)
      }
      if (await this.reconcile(current, key)) return { ...current, messageId: command.messageId, status: 'completed' as const }
      const link = await this.storage.transaction(this.instanceId, tx =>
        tx.get<{ adopted: boolean }>('main-session-link', current.mainSessionId))
      if (link?.adopted) {
        await this.sessions!.settleAdoptedSession(current.mainSessionId, controller.signal, async (childId, throughSeq) => {
          controller.signal.throwIfAborted()
          await this.commitRollover(current, childId, throughSeq, async () => {})
        })
        state = await commandTransaction(this.storage, this.instanceId, tx => this.state(tx))
        current = this.binding(state)
      }
      controller.signal.throwIfAborted()
      const priorDelivery = command.run
        ? await this.sessions!.hasMessage(command.run.sessionId, command.run.messageId)
        : await this.sessions!.hasMessage(current.mainSessionId, command.messageId)
      const attempts = (command.attempts ?? 0) + 1
      const messageId = priorDelivery.found ? `main-continue:${command.messageId}:${attempts}` : command.messageId
      const turnText = priorDelivery.found
        ? `Continue the interrupted Main turn for durable input ${command.messageId}. Use the existing Session history and durable tool receipts. Do not repeat a delegation, follow-up, stop, answer or query that already completed. Reply to the user without restating the original input.`
        : text
      if (!priorDelivery.found && command.attachmentIds?.length) {
        if (!this.attachments) throw new CoreError('UNAVAILABLE', 'The product attachment service is unavailable.')
        await this.storage.transaction(this.instanceId, tx => this.attachments!.resolve(tx, {
          instanceId: this.instanceId, actorId: this.source.actorId,
          ...(command.clientId ? { clientId: command.clientId } : {}),
          environmentId: command.environmentId ?? '', ids: command.attachmentIds! }))
      }
      // Once the turn is visible as running, a settings save must apply only to later turns.
      const automation = await this.checkAutomation(current)
      const prepared = await this.prepare?.(current.mainSessionId, automation ?? command.workspace)
      await this.updateCommand(key, 'running', undefined, { attempts, run: { attempts, messageId, sessionId: current.mainSessionId,
        generation: state.generation, startedAt: Date.now() } })
      this.turnControllers.set(key, controller)
      const stopping = await commandTransaction(this.storage, this.instanceId,
        tx => tx.get<MainTurnStop>('main-turn-stop', command.messageId))
      if (stopping) controller.abort()
      // An adopted Session may still be finishing an ordinary DSH turn that began before this
      // conversation became a product Main. Let it settle so two writers never share the Session.
      await this.sessions!.pendingTurn?.(current.mainSessionId)
      const corrections = this.replyCorrections(key, command, current)
      const result = await this.sessions!.run({ role: 'main', sessionId: current.mainSessionId, text: turnText,
        stepInputs: corrections.stepInputs,
        ...(command.workspace ? { usageScope: { workspaceId: command.workspace.workspaceId, projectId: command.workspace.projectId } } : {}),
        evidence: this.mainEvidence(current), phase: 'conversation', requireExisting: !!automation || current.generation > 0,
        ...(automation ? { cwd: automation.directory } : {}),
        ...(!priorDelivery.found && command.content ? { content: command.content } : {}),
        ...(!priorDelivery.found && command.nativeRequestId ? { source: {
          kind: 'user' as const, rpcId: command.nativeRequestId as SessionRequestId,
        } } : {}),
        ...(!priorDelivery.found && command.attachmentIds?.length ? { onDelivered: async () => {
          await this.storage.transaction(this.instanceId, tx => this.attachments!.resolve(tx, { instanceId: this.instanceId,
            actorId: this.source.actorId, ...(command.clientId ? { clientId: command.clientId } : {}),
            environmentId: command.environmentId ?? '', ids: command.attachmentIds! }))
        } } : {}),
        ...(automation || prepared?.revalidate ? { revalidate: async () => {
          await this.checkAutomation(current)
          await prepared?.revalidate?.()
        } } : {}),
        ...(prepared?.injectedSkills ? { injectedSkills: prepared.injectedSkills } : {}),
        tools: corrections.tools(this.tools(current, command, text, prepared?.revision ?? 1)), messageId, signal: controller.signal,
        onForkPrepared: async (sessionId, throughSeq, timing) => {
          const prepared: PreparedMainFork = { key, run: current, sessionId, ...timing,
            ...(throughSeq === undefined ? {} : { throughSeq }) }
          await this.prepareRollover(prepared)
        },
        ...(prepared ? { profile: prepared.profile } : {}) })
      if (await this.confirmStopped(key, command.messageId, 'runtime-cancelled')) {
        return { ...current, messageId: command.messageId, status: 'stopped' as const }
      }
      const events = result.events as MainEvent[]
      const answer = projectMainTurn(events, messageId).answer
      if (result.forkedSessionId) {
        state = await commandTransaction(this.storage, this.instanceId, tx => this.state(tx))
        current = this.binding(state)
        return { ...current, messageId: command.messageId, status: 'interrupted' as const }
      }
      if (!answer) {
        const failure = this.turnFailure(events)
        throw new CoreError(failure?.code ?? 'MAIN_TURN_FAILED',
          failure?.message ?? 'Main did not produce a completed visible reply.')
      }
      if (!await this.publish(key, { sessionId: current.mainSessionId, generation: state.generation, messageId })) {
        throw new CoreError('MAIN_TURN_STALE', 'An older Main generation cannot advance the current conversation.')
      }
      state = await commandTransaction(this.storage, this.instanceId, tx => this.state(tx))
      current = this.binding(state)
      return { ...current, messageId: command.messageId, status: 'completed' as const }
    } catch (error) {
      const current = await commandTransaction(this.storage, this.instanceId, tx => tx.get<MainCommand>('main-command', key))
      if (current && await this.confirmStopped(key, current.messageId, 'runtime-cancelled')) {
        return { ...binding, messageId: current.messageId, status: 'stopped' as const }
      }
      const code = error instanceof CoreError ? error.code : 'MAIN_TURN_FAILED'
      if (this.closing && controller.signal.aborted) {
        if (current?.status === 'running') await this.updateCommand(key, 'running', 'HOST_SHUTDOWN')
        throw new CoreError('HOST_SHUTDOWN', 'The Host stopped the Main turn; it will resume after reopen.')
      }
      const detail = failureMessage(error) || 'No error detail was reported.'
      await this.updateCommand(key, 'failed', code, {}, detail)
      throw new CoreError(code, `Main could not finish this reply: ${detail}`)
    } finally {
      this.controllers.delete(controller)
      this.turnControllers.delete(key)
    }
  }

  private async prepareRollover(prepared: PreparedMainFork) {
    const saved = await commandTransaction(this.storage, this.instanceId, async tx => {
      const state = await this.state(tx)
      if (state.mainId !== prepared.run.mainId || state.mainSessionId !== prepared.run.mainSessionId
        || state.generation !== prepared.run.generation || state.activeCommand !== prepared.key) return
      const prior = await tx.get<PreparedMainFork>('main-session-rollover', 'prepared')
      if (prior && prior.key === prepared.key && prior.run.mainSessionId === state.mainSessionId
        && prior.run.generation === state.generation) return prior
      if (prior) await tx.remove('main-session-rollover', 'prepared')
      await tx.insert('main-session-rollover', 'prepared', prepared)
      return prepared
    })
    if (saved) await this.rollover(saved)
  }

  private async restorePreparedFork() {
    const pending = await commandTransaction(this.storage, this.instanceId,
      tx => tx.get<PreparedMainFork>('main-session-rollover', 'prepared'))
    if (pending) await this.rollover(pending)
  }

  private async rollover(prepared: PreparedMainFork) {
    const { key, run, sessionId: newSessionId, throughSeq } = prepared
    const command = await commandTransaction(this.storage, this.instanceId, async tx => {
      const current = await tx.get<PreparedMainFork>('main-session-rollover', 'prepared')
      if (!current || current.key !== key || current.sessionId !== newSessionId) return
      const state = await this.state(tx)
      const input = await tx.get<MainCommand>('main-command', key)
      if (input?.status === 'running' && state.activeCommand === key && state.mainId === run.mainId
        && state.generation === run.generation && state.mainSessionId === run.mainSessionId
        && input.run?.sessionId === run.mainSessionId && input.run.generation === run.generation) return input
      await tx.remove('main-session-rollover', 'prepared')
    })
    if (!command) return
    return this.commitRollover(run, newSessionId, throughSeq, async (tx, record) => {
      const current = await tx.get<MainCommand>('main-command', key)
      if (!current) throw new CoreError('INCOMPLETE_STATE', 'The Main input receipt is missing during rollover.')
      await tx.remove('main-session-rollover', 'prepared')
      if (current.status === 'completed' || current.status === 'stopped' || current.status === 'stopping') return
      const { error: _error, ...settled } = current
      await this.updateCommandIn(tx, key, { ...settled, status: 'interrupted', updatedAt: record.createdAt })
    }, messageKey(command.userSequence), async (tx, state) => {
      const pending = await tx.get<PreparedMainFork>('main-session-rollover', 'prepared')
      if (pending?.sessionId !== newSessionId || pending.key !== key) return false
      if (state.activeCommand === key && (await tx.get<MainCommand>('main-command', key))?.status === 'running') return true
      await tx.remove('main-session-rollover', 'prepared')
      return false
    }, prepared, 'context')
  }

  private async rolloverUpdate(key: string, run: MainBinding, newSessionId: string, throughSeq?: number, timing?: ForkTiming) {
    return this.commitRollover(run, newSessionId, throughSeq, async (tx, record) => {
      const prior = await tx.get<MainUpdateCommand>('main-update-command', key)
      if (!prior) throw new CoreError('INCOMPLETE_STATE', 'The Main update receipt is missing during rollover.')
      const next: MainUpdateCommand = { ...prior, state: 'interrupted', updatedAt: record.createdAt }
      await tx.replace('main-update-command', key, next)
      await this.updateHealthState(tx, 'interrupted')
    }, undefined, undefined, undefined, 'update', timing)
  }

  private async commitRollover(run: MainBinding, newSessionId: string, throughSeq: number | undefined,
    settle: (tx: AsyncTx, record: MainSessionRolloverRecord) => Promise<void>, activeAfterSequence?: string,
    canCommit?: (tx: AsyncTx, state: MainState) => Promise<boolean>, prepared?: PreparedMainFork,
    reason: HandoffCheckpoint['reason'] = 'adoption', timing?: ForkTiming) {
    const rolloverId = `main-session-rollover:${newSessionId}`
    const existing = await commandTransaction(this.storage, this.instanceId, tx =>
      tx.get<MainSessionRolloverRecord>('main-session-rollover', rolloverId))
    if (existing) return existing
    const work = this.work?.()
    const handoff = work ? await work.handoff(run.mainId) : { workIndex: [], evidenceRefs: [] } satisfies MainWorkHandoff
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<MainSessionRolloverRecord>('main-session-rollover', rolloverId)
      if (prior) return prior
      const state = await this.state(tx)
      if (state.mainId !== run.mainId || state.mainSessionId !== run.mainSessionId || state.generation !== run.generation) {
        return undefined
      }
      if (canCommit && !await canCommit(tx, state)) return undefined
      const record = await this.appendRollover(tx, state, newSessionId, throughSeq, handoff, reason, prepared ?? timing, activeAfterSequence)
      await settle(tx, record)
      return record
    })
  }

  private async appendRollover(tx: AsyncTx, state: MainState, newSessionId: string, throughSeq: number | undefined,
    handoff: MainWorkHandoff, reason: HandoffCheckpoint['reason'], timing?: ForkTiming, activeAfterSequence?: string) {
    const rolloverId = `main-session-rollover:${newSessionId}`
    const unreadInputs: MainSessionRolloverRecord['unreadInputs'] = []
    let after: string | undefined
    while (true) {
      const page = await tx.scan<MainActiveCommand>('main-active-command', { limit: 100, ...(after === undefined ? {} : { after }) })
      for (const entry of page.items) {
        if (entry.id !== activeCommandKey(entry.value.userSequence, entry.value.key)) continue
        if (activeAfterSequence && messageKey(entry.value.userSequence) <= activeAfterSequence) continue
        const message = await tx.get<MainMessage>('main-message', messageKey(entry.value.userSequence))
        if (message?.role !== 'user') continue
        unreadInputs.push({ id: message.id, sequence: message.sequence })
      }
      if (!page.cursor) break
      if (after !== undefined && page.cursor <= after) throw new CoreError('INCOMPLETE_STATE', 'The Main rollover cursor did not advance.')
      after = page.cursor
    }
    const record: MainSessionRolloverRecord = {
      id: rolloverId,
      mainId: state.mainId,
      previousSessionId: state.mainSessionId,
      sessionId: newSessionId,
      generation: state.generation + 1,
      forked: true,
      workIndex: structuredClone(handoff.workIndex),
      evidenceRefs: structuredClone(handoff.evidenceRefs),
      unreadInputs: structuredClone(unreadInputs.slice(-20)),
      unreadInputCount: unreadInputs.length,
      unreadInputsTruncated: unreadInputs.length > 20,
      checkpoint: { reason,
        throughMessage: state.sequence, ...(throughSeq === undefined ? {} : { throughSeq }),
        ...(timing?.preparedAt === undefined ? {} : { preparedAt: timing.preparedAt }),
        ...(timing?.successorAt === undefined ? {} : { successorAt: timing.successorAt }),
        ...(timing?.checkpointAt === undefined ? {} : { checkpointAt: timing.checkpointAt }),
        references: await handoffReferences(tx, handoff) },
      createdAt: Date.now(),
    }
    const sequence = state.sequence + 1
    await tx.insert('main-session-rollover', rolloverId, record)
    await tx.insert<MainMessage>('main-message', messageKey(sequence), {
      id: rolloverId,
      sequence,
      role: 'system',
      text: `Main context rolled over to generation ${record.generation}. The logical Main, durable work index and evidence references are preserved.`,
      createdAt: record.createdAt,
      status: 'completed',
    })
    const { activeCommand: _active, ...settledState } = state
    await tx.replace('main-state', 'main', { ...settledState, mainSessionId: newSessionId,
      generation: record.generation, sequence })
    await this.linkNextSession(tx, state, newSessionId, throughSeq)
    return record
  }

  private async linkNextSession(tx: AsyncTx, state: MainState, newSessionId: string, readableThroughSeq?: number) {
    const link = { conversationId: this.conversationId, mainId: state.mainId, adopted: false, createdAt: Date.now() }
    const previous = await tx.get<typeof link>('main-session-link', state.mainSessionId)
    const old = { ...link, ...previous, sessionId: state.mainSessionId, current: false,
      ...(readableThroughSeq === undefined ? {} : { readableThroughSeq }) }
    if (!await tx.replace('main-session-link', state.mainSessionId, old)) await tx.insert('main-session-link', state.mainSessionId, old)
    await tx.insert('main-session-link', newSessionId, { ...link, sessionId: newSessionId, current: true })
  }

  notify(notification: MainWorkNotification, signal: AbortSignal, isCurrent: (transaction?: AsyncTx) => Promise<boolean>) {
    signal.throwIfAborted()
    if (this.pendingTurns) throw new CoreError('MAIN_BUSY', 'Main is handling another turn; keep this notification queued.')
    this.pendingTurns++
    const turn = this.tail.then(async () => {
      signal.throwIfAborted()
      const binding = await this.open({ instanceId: this.instanceId, conversationId: this.conversationId })
      if (notification.mainId !== binding.mainId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The work update belongs to another Main.')
      const key = notification.update.id
      const prior = await commandTransaction(this.storage, this.instanceId, tx => tx.get<MainUpdateCommand>('main-update-command', key))
      if (prior?.state === 'completed' || prior?.state === 'discarded') return
      if (prior?.state === 'running') {
        const previous = await this.readTurn(binding, prior.messageId)
        if (previous.answer) {
          await this.publishUpdateReply(key, prior.messageId, previous.answer, prior.attempt, isCurrent)
          return
        }
      }
      const attempt = prior?.state === 'failed' || prior?.state === 'running' || prior?.state === 'interrupted'
        ? prior.attempt + 1 : prior?.attempt ?? 0
      const messageId = `main-update:${key}:${attempt}`
      const record = (state: MainUpdateCommand['state']) => commandTransaction(this.storage, this.instanceId, async tx => {
        const current = await this.state(tx)
        const next: MainUpdateCommand = { attempt, state, messageId, updatedAt: Date.now(),
          ...(state === 'running' ? { run: { sessionId: current.mainSessionId, generation: current.generation } } : {}) }
        if (!await tx.replace('main-update-command', key, next)) await tx.insert('main-update-command', key, next)
        await this.updateHealthState(tx, state === 'failed' ? 'failed' : state === 'running' ? 'running'
          : state === 'interrupted' ? 'interrupted' : 'completed')
      })
      if (!await isCurrent()) { await record('discarded'); return }
      let answer: string | undefined
      if ((await this.sessions!.hasMessage(binding.mainSessionId, messageId)).found) {
        const turn = await this.readTurn(binding, messageId)
        answer = turn.answer
        if (!answer && turn.ended) { await record('failed'); throw new CoreError('MAIN_UPDATE_FAILED', 'Main ended this notification without a visible reply.') }
        if (!answer) throw new CoreError('MAIN_TURN_UNKNOWN', 'The original Main update turn needs reconciliation.')
      } else {
        const automation = await this.checkAutomation(binding, true)
        const prepared = await this.prepare?.(binding.mainSessionId, automation)
        if (!await isCurrent()) { await record('discarded'); return }
        signal.throwIfAborted()
        await record('running')
        let forkedSessionId: string | undefined
        let inheritedThroughSeq: number | undefined
        let timing: ForkTiming | undefined
        try {
          const receiptTool: NativeTool = { name: 'delegate_work', parameters: delegationParameters,
            description: 'During a Router notification, this tool only returns the existing work receipt. Reply with the verified status. A new or repeated assignment requires a new user request.',
            execute: async () => JSON.stringify({ status: notification.update.status, createdNewWork: false,
              workBriefId: notification.update.workBriefId, summary: notification.update.summary }),
          }
          const result = await this.sessions!.run({ role: 'main', sessionId: binding.mainSessionId, messageId, requireExisting: !!automation || binding.generation > 0,
            ...(automation ? { cwd: automation.directory } : {}),
            usageScope: { workBriefId: notification.update.workBriefId },
            evidence: this.mainEvidence(binding), phase: 'delivery',
            onForkPrepared: async (_session, _through, times) => { timing = times },
            source: { kind: 'superagent-relay', form: 'relay', sender: 'router' }, tools: [...this.memoryTools(binding), receiptTool], signal,
            timeoutMs: 15_000,
            text: `[Work update]\nThis is a bounded Router notification, not a new user request. Report the existing work only. Do not call delegate_work or retry a failed Ticket. Explain the receipt or result briefly. For a successful result, write the reply you want delivered to the original requester in your own words, grounded in the evidence. Do not claim more than its evidence.\n${JSON.stringify(notification)}`,
            ...(automation || prepared?.revalidate ? { revalidate: async () => {
              await this.checkAutomation(binding, true)
              await prepared?.revalidate?.()
            } } : {}),
            ...(prepared?.injectedSkills ? { injectedSkills: prepared.injectedSkills } : {}),
            ...(prepared ? { profile: prepared.profile } : {}) })
          forkedSessionId = result.forkedSessionId
          inheritedThroughSeq = result.turnEndSeq
          if (forkedSessionId) answer = undefined
          else {
            const events = result.events as MainEvent[]
            answer = projectMainTurn(events, messageId).answer
            if (!answer) {
              const failure = this.turnFailure(events)
              if (failure) throw new CoreError(failure.code, failure.message)
            }
          }
        } catch (error) {
          const turn = await this.readTurn(binding, messageId)
          if (!turn.ended) throw error
          answer = turn.answer
        }
        if (forkedSessionId) {
          await this.rolloverUpdate(key, binding, forkedSessionId, inheritedThroughSeq, timing)
          throw new CoreError('MAIN_UPDATE_INTERRUPTED', 'Main rolled over while handling this work update.')
        }
        if (!answer) { await record('failed'); throw new CoreError('MAIN_UPDATE_FAILED', 'Main ended this notification without a visible reply.') }
      }
      if (!await isCurrent()) { await record('discarded'); return }
      await this.publishUpdateReply(key, messageId, answer, attempt, isCurrent)
    }).catch(async error => {
      const code = error instanceof CoreError ? error.code : 'MAIN_UPDATE_FAILED'
      const detail = failureMessage(error) || 'No error detail was reported.'
      await commandTransaction(this.storage, this.instanceId, async tx => {
        const key = notification.update.id
        const prior = await tx.get<MainUpdateCommand>('main-update-command', key)
        if (prior?.state === 'completed' || prior?.state === 'discarded' || prior?.state === 'interrupted') return
        const next: MainUpdateCommand = { ...(prior ?? { attempt: 0, messageId: `main-update:${key}:0` }), state: 'failed',
          error: code, updatedAt: Date.now() }
        if (!await tx.replace('main-update-command', key, next)) await tx.insert('main-update-command', key, next)
        await this.updateHealthState(tx, 'failed', code, detail)
      })
      throw error
    }).finally(() => { this.pendingTurns-- })
    this.tail = turn.catch(() => {})
    return turn
  }

  private publishUpdateReply(key: string, messageId: string, answer: string, attempt: number,
    isCurrent: (transaction?: AsyncTx) => Promise<boolean>) {
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<MainUpdateCommand>('main-update-command', key)
      if (prior?.state === 'completed') return
      const current = await isCurrent(tx)
      const state = await this.state(tx)
      const live = current && (!prior?.run || prior.run.sessionId === state.mainSessionId && prior.run.generation === state.generation)
      const sequence = state.sequence + 1
      if (live) {
        await recordMainActivity(tx, state, sequence)
        await recordMainProgress(tx, state, { sequence })
      }
      if (live) await tx.insert<MainMessageRecord>('main-message', messageKey(sequence), { id: `reply:${messageId}`, sequence,
        role: 'main', text: '', createdAt: Date.now(), status: 'completed', replyFrom: { sessionId: state.mainSessionId, messageId } })
      const next: MainUpdateCommand = { messageId, sequence, attempt, state: live ? 'completed' : 'discarded', updatedAt: Date.now(),
        ...(live ? { replyDigest: createHash('sha256').update(answer).digest('hex') } : {}) }
      if (live) await tx.replace('main-state', 'main', { ...state, sequence })
      if (!await tx.replace('main-update-command', key, next)) await tx.insert('main-update-command', key, next)
      await this.updateHealthState(tx, live ? 'completed' : 'interrupted')
    })
  }

  private turnFailure(events: readonly MainEvent[]) {
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index]!
      if (event.type !== 'turn/end') continue
      const reason = event.data.reason
      if (reason?.kind === 'error' && reason.error) {
        const message = sanitizeSecrets(reason.error.message ?? '').replace(/\s+/gu, ' ').trim().slice(0, 1024)
        return { code: reason.error.code && reason.error.code !== 'UNKNOWN' ? reason.error.code : 'MAIN_TURN_FAILED',
          message: message || 'The model service ended the Main turn with an error.' }
      }
      if (reason?.kind === 'aborted' && reason.reason?.kind === 'hook' && /turn budget/iu.test(reason.reason.reason ?? '')) {
        return { code: 'TURN_TIMEOUT', message: 'The model did not answer before the Main turn budget ended.' }
      }
      return undefined
    }
    return undefined
  }

  private async reconcile(binding: MainBinding, key: string) {
    const command = await commandTransaction(this.storage, this.instanceId, tx => tx.get<MainCommand>('main-command', key))
    if (!command) return false
    if (command.status === 'completed') return true
    const sessionId = command.run?.sessionId ?? binding.mainSessionId
    const messageId = command.run?.messageId ?? command.messageId
    const stop = await commandTransaction(this.storage, this.instanceId, tx => tx.get<MainTurnStop>('main-turn-stop', command.messageId))
    if (stop) {
      if (stop.status === 'stopped') {
        await this.confirmStopped(key, command.messageId, 'turn-ended')
        return true
      }
      if (!this.turnControllers.has(key)) {
        await this.confirmStopped(key, command.messageId, 'host-restart')
        return true
      }
      if (!this.sessions || !(await this.sessions.hasMessage(sessionId, messageId)).found) return false
      const turn = await this.readTurn({ ...binding, mainSessionId: sessionId }, messageId)
      if (!turn.ended) return false
      await this.confirmStopped(key, command.messageId, 'turn-ended')
      return true
    }
    if (!this.sessions) return false
    if (!(await this.sessions.hasMessage(sessionId, messageId)).found) {
      if (command.status === 'failed') await commandTransaction(this.storage, this.instanceId, tx =>
        tx.remove('main-reconcile-command', reconcileCommandKey(key)))
      return false
    }
    const answer = await this.readReply({ ...binding, mainSessionId: sessionId }, messageId)
    if (answer) {
      return await this.publish(key, { sessionId, messageId, generation: command.run?.generation ?? binding.generation })
    }
    if (command.status === 'failed') await commandTransaction(this.storage, this.instanceId, tx =>
      tx.remove('main-reconcile-command', reconcileCommandKey(key)))
    return false
  }

  private async readReply(binding: MainBinding, messageId: string) {
    return (await this.readTurn(binding, messageId)).answer
  }

  private async readTurn(binding: MainBinding, messageId: string): Promise<{ answer?: string; ended: boolean; terminalReason?: string }> {
    const events = await this.sessions?.readSessionEvents(binding.mainSessionId) ?? []
    return projectMainTurn(events as readonly MainEvent[], messageId)
  }

  private publish(key: string, run: { sessionId: string; generation: number; messageId: string }) {
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<MainCommand>('main-command', key)
      if (!prior) return false
      if (prior.status === 'completed') return true
      if (prior.status === 'stopped' || prior.status === 'stopping') return false
      const state = await this.state(tx)
      if (state.mainSessionId !== run.sessionId || state.generation !== run.generation) {
        await this.updateCommandIn(tx, key, { ...prior, status: 'failed', updatedAt: Date.now(), error: 'MAIN_TURN_STALE' })
        return false
      }
      const sequence = state.sequence + 1
      await recordMainActivity(tx, state, sequence)
      await recordMainProgress(tx, state, { sequence })
      await tx.insert<MainMessageRecord>('main-message', messageKey(sequence), { id: `reply:${prior.messageId}`, sequence, role: 'main',
        text: '', createdAt: Date.now(), status: 'completed', replyFrom: { sessionId: run.sessionId, messageId: run.messageId } })
      await tx.replace('main-state', 'main', { ...state, sequence })
      const { error: _error, ...settled } = prior
      await this.updateCommandIn(tx, key, { ...settled, status: 'completed', replySequence: sequence, updatedAt: Date.now() })
      return true
    })
  }

  private async updateCommandIn(tx: AsyncTx, key: string, command: MainCommand, error?: string, errorMessage?: string) {
    const before = await tx.get<MainCommand>('main-command', key)
    if (command.status === 'completed' && command.text !== undefined) {
      const { text: _text, content: _content, ...settled } = command
      command = settled
    }
    await tx.replace('main-command', key, command)
    const message = await tx.get<MainMessageRecord>('main-message', messageKey(command.userSequence))
    if (message) {
      const { error: _oldError, errorMessage: _oldErrorMessage, ...current } = message
      const inputFrom = message.inputFrom ?? command.correction?.firstRequest?.sessionId
        ?? (command.run?.messageId === command.messageId ? command.run.sessionId : undefined)
      await tx.replace('main-message', messageKey(command.userSequence), { ...current, status: command.status,
        ...(command.correction ? { correction: command.correction } : {}),
        ...(inputFrom ? { inputFrom } : {}),
        ...(error ? { error } : {}), ...(errorMessage ? { errorMessage } : {}) })
    }
    if (command.status === 'queued' || command.status === 'running' || command.status === 'stopping') {
      await this.activeCommand(tx, { ...command, key }, command.status)
    } else await this.removeActiveCommand(tx, command, key)
    await this.reconcileIndex(tx, command, key, command.status === 'failed')
    await this.updateHealthTransition(tx, before?.status, command.status, error, errorMessage)
    const state = await this.state(tx)
    if (command.status === 'failed' && command.run?.sessionId === state.mainSessionId && command.run.generation === state.generation) {
      await recordMainProgress(tx, state, { code: error ?? 'MAIN_TURN_FAILED' })
    }
    if (command.status === 'running') await tx.replace('main-state', 'main', { ...state, activeCommand: key })
    else if (state.activeCommand === key && command.status !== 'stopping') {
      const { activeCommand: _active, ...settled } = state
      await tx.replace('main-state', 'main', settled)
    }
  }

  private updateCommand(key: string, status: MainCommand['status'], error?: string,
    update: Partial<Pick<MainCommand, 'attempts' | 'run'>> = {}, errorMessage?: string) {
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const command = await tx.get<MainCommand>('main-command', key)
      if (command && command.status !== 'completed') {
        const { error: _oldError, ...current } = command
        await this.updateCommandIn(tx, key, { ...current, ...update, status, updatedAt: Date.now() }, error, errorMessage)
      }
    })
  }

  private async activeTurnIn(tx: AsyncTx, key: string): Promise<MainTurnView | undefined> {
    const command = await tx.get<MainCommand>('main-command', key)
    if (!command) return undefined
    const stop = await tx.get<MainTurnStop>('main-turn-stop', command.messageId)
    return { messageId: command.messageId,
      status: stop?.status ?? (command.status === 'stopped' ? 'stopped' : 'running'),
      ...(stop ? { stop } : {}) }
  }

  private async confirmStopped(key: string, messageId: string, confirmation: NonNullable<MainTurnStop['confirmation']>) {
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const command = await tx.get<MainCommand>('main-command', key)
      const stop = await tx.get<MainTurnStop>('main-turn-stop', messageId)
      if (!command || !stop) return false
      const finished: MainTurnStop = { ...stop, status: 'stopped', confirmation: stop.confirmation ?? confirmation,
        confirmedAt: stop.confirmedAt ?? Date.now() }
      await tx.replace('main-turn-stop', messageId, finished)
      if (command.status !== 'completed' && command.status !== 'failed') {
        await this.updateCommandIn(tx, key, { ...command, status: 'stopped' })
      } else {
        const state = await this.state(tx)
        if (state.activeCommand === key) {
          const { activeCommand: _active, ...settled } = state
          await tx.replace('main-state', 'main', settled)
        }
      }
      return true
    })
  }

  close() {
    if (this.closingTurn) return this.closingTurn
    this.closing = true
    this.closed = true
    for (const controller of this.controllers) controller.abort()
    for (const controller of this.turnControllers.values()) controller.abort()
    this.closingTurn = this.tail.then(() => undefined)
    return this.closingTurn
  }
}
