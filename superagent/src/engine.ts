import type { BackgroundCheckpoint } from './background-budget.js'
import { ContextObservations, type ContextObservationAccess, type ContextObservationRequest, type ContextObservationEvidenceRequest } from './context-observations.js'
import { decideOperationIn, operationBlockedIn, operationForQuestionIn, readOperationIn, type OperationReceipt } from './operation-receipts.js'
import { linkIncidentTicket } from './proactive-incidents.js'
import { resolveRouterCapabilities } from './router-capabilities.js'
import { isExecutionPaused } from './execution-pauses.js'
import { dependencyState, revisePlan, type PlanRevisionRequest } from './work-dependencies.js'
import { dispatchPlanAction, type PlanActionEndpoint } from './work-plan-revisions.js'
import { WorkerNodes, type workerNodeFields } from './worker-nodes.js'
import type { UsageBudgets } from './usage-budgets.js'
import { readWorkCheckpoints, recordWorkCheckpoint } from './work-checkpoints.js'
import { ProductWorktrees, type WorktreeEndpoint } from './worktree.js'
import { jointDeliveryBlockedIn } from './work-integration.js'
import { dispatchIntegration, type IntegrationAccess, type IntegrationEndpoint } from './work-writeback.js'
import { dispatchVerification, verificationFields, type VerificationEndpoint } from './work-verification.js'
import type { SourceClassificationOptions } from './source-classification.js'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { CoreError, identifier, triggerDeliveryTarget, type CommandRecord, type DesktopSource, type EventRecord, type IntakePolicy, type Receipt, type RecordKind, type Source, type SubmitRequest, type Work } from './model.js'
import { capabilityLocations, validateHostCapabilities, validateRequiredCapabilities,
  type CapabilityPlanView, type HostCapabilities } from './capability-locations.js'
import type { AsyncTx, Storage } from './storage.js'
import { canonicalJson, commandTransaction } from './commands.js'
import { Effects, type EffectsOptions } from './effects.js'
import { Execution, type Assignment, type StopState } from './execution.js'
import { handoffDirectoryIn, handoffPairingIn, isEnvironmentHandoffActive, loadEnvironmentHandoff, sameHandoffLocation,
  visibleEnvironmentHandoff, withHandoffOwners } from './environment-handoff.js'
import type { EnvironmentHandoffCommand, EnvironmentHandoffRevalidation, EnvironmentHandoffView, HandoffBlocker } from './environment-handoff.js'
import type { NativeSessions } from './native-sessions.js'
import { environmentLocation, sameEnvironment, type EnvironmentLocation, type EnvironmentProbe, type ExecutionEnvironment } from './environment.js'
import { unsupportedAssetCapabilities, assertReferenceShape, attachmentBytes, UnsupportedEnvironmentCombination,
  type EnvironmentAssetCapabilities, type EnvironmentAssetReference } from './environment-assets.js'
import { feishuQuestionAnswer, humanInputDenial, requesterForPolicy, sourceHumanGrant } from './source-ownership.js'
import type { ImBinding } from './im-accounts/types.js'
import type { ImDestination } from './main-source.js'
import { routeSourceIntake } from './source-intake.js'
import { SourceEvents, isCurrentSourceEvent, sourceIntakeForEvent, type AcceptSourceRequest, type ReceiveSourceEvent, type SourceEvent, type SourceObjectRef } from './source-events.js'
import { SourceEvaluations, validateIntakePolicy, type SourceEvaluation } from './source-evaluations.js'
import { associatedInput, WorkInputs, type TicketDirection, type WorkInput, type WorkNote } from './work-inputs.js'
import { Attentions, localReviewNotice, requiresLocalReview, type Attention } from './attention.js'
import { answerConnectorIn, settleRequests } from './product-connectors/requests.js'
import { Slots, type SlotOptions, type SlotSnapshot } from './slots.js'
import { Jobs, type JobsOptions, type JobView } from './jobs.js'
import type { Previews, PreviewView } from './previews.js'
import { Subagents, type SubagentsOptions, type SubagentView } from './subagents.js'
import { Deliveries, type Delivery, type DeliveryOptions, type DeliveryView } from './deliveries.js'
import { Outbox } from './outbox.js'
import { HostLease, type HostAcquisition, type HostOptions } from './host.js'
import { ClientAccess, type ClientIdentity } from './client-access.js'
import { checkQuestionIn, type MainAnswerTarget } from './main-questions.js'
import { feishuQuestionCode } from './feishu-delivery.js'
import { ProductCredentialManager } from './product-credential-manager.js'
import { ProductCredentialImports, type CredentialImportAdapter } from './product-credential-imports.js'
import type { WorkerMcpBinding } from './worker-mcp-tool.js'
import type { ConnectorServices } from './product-connectors/services.js'
import { ProductMcpConfiguration } from './product-mcp-configuration.js'
import type { ProductWorkspaces } from './product-workspaces.js'
import { OperationPolicy } from './operation-policy.js'
import { CapabilityLibrary, withCapabilityInstructions, type PluginInventory } from './capability-library.js'
import type { WorkerMcpConfig } from './worker-mcp-tool.js'
import { BrowserResources, type BrowserAdapter, type BrowserImportPreview } from './browser-resources.js'
import type { ProductComputer } from './product-computer.js'
import type { ProductCredentialRecords } from './product-credential-vault.js'
import type { ProductAttachments } from './product-attachments.js'
import { validateProductViewAnswer, type ProductViewAnswer } from './product-views.js'
import { listSupervisorProposals, Supervisor, type SupervisorOptions, type SupervisorProposal } from './supervisor.js'
import { boundedInteger } from './bounds.js'
import { assertHostTakeoverSettled, loadHostTakeover, type HostTakeoverRecord, type HostTakeoverTicket } from './host-takeover.js'
import { ContextReader, type ContextCandidate, type ContextCard, type ContextRef, type ContextRequest } from './context.js'
import { RoleConfigStore, validateRoleConfig, type RoleConfig, type RoleConfigUse, type RoleConfigView } from './config.js'
import { resolveRoleModels } from './role-models.js'
import { RolePresetStore, type RolePresetApplication } from './role-preset-store.js'
import { prepareRolePresetApplication, type LegacyPresetCopy, type PresetRole } from './role-presets.js'
import { WorkerProfileStore } from './worker-profiles.js'
import { workerModelCatalog } from './worker-model-pool.js'
import { applyRunBudgetIn, runPresetPreview, type RunPresetApplication, type RunPresetDraft, type RunPresetSave } from './run-presets.js'
import { draftKey, instructionKey, validateBehaviorChange, type BehaviorChange, type BehaviorInterpreter,
  type BehaviorInstructionRecord, type ConfigDraft } from './config-instructions.js'
import { DeliveryState, type DeliveryCondition, type DeliveryTarget } from './delivery-state.js'
import { Proactive, awaitingAutomation, type ProactiveCandidate, type ProactiveOptions, type ProactiveRule, type ProactiveRun } from './proactive.js'
import { SourceMembership, type MembershipSnapshot, type SourceMember } from './membership.js'
import { ExecutionPolicyStore, loadExecutionSelection, selectExecutionTarget, targetMatches,
  type ExecutionPolicyConfig, type ExecutionPolicyView, type ExecutionTarget } from './execution-target.js'
import { compareWorkCopy, WorkCopyUnsupported, workCopyGaps,
  uniqueBlockers, type HandoffCopyView, type WorkCopyBlocker, type WorkCopyComparison, type WorkCopyFile, type WorkCopySnapshot } from './work-copy.js'
import { healthWorkIn, type HealthRequest } from './runtime-health.js'
import { sanitizeSecrets } from './sanitize.js'
import { exportMessages, exportTarget, exportWork, type ConversationExportQuery, type ConversationTarget } from './conversation-export.js'
import { activeConversations, organizedPage, organizeIn, type OrganizationCommand, type OrganizationEndpoint } from './conversation-organization.js'
import { conversationObligations } from './conversation-obligations.js'
import { conversationView, navigationScope, needsTitleUpgrade, renameConversationIn,
  type ConversationQuery, type MainConversationIndex, type RenameConversation } from './main-navigation.js'
import { forkConversation, visibleFork, type ForkConversation } from './conversation-fork.js'
import { MainConversation, mainPrefix, pendingMainConversationId, type MainActiveCommand, type MainAddress, type MainBinding, type MainInputAddress, type MainSend, type MainSessionLink } from './main-conversation.js'
import { mainWorkDetail } from './main-work-detail.js'
import { currentSupervisionProposalIn } from './supervision-diagnostics.js'
import { dispatchWorkControl, supervisionWorkAvailableIn } from './work-control.js'
import { workDirectionIn, type WorkDirectionCommand, type WorkDirectionRequest } from './work-direction.js'
import { assertWorkMigration, migrationOperationsIn, readWorkMigration, type MainMigrationCommand } from './work-migration.js'
import { confirmResultIn, personalReviews, type ConfirmResultRequest } from './result-review.js'
import { adjustmentOrigin, adjustmentReceipt, prepareAdjustment, recordAdjustment, reviewWithAdjustments,
  type AdjustmentLookup, type AdjustmentRequest } from './result-adjustment.js'
import { assertExpectedPairingIn, WorkDelegation, type MainEvidenceCard, type MainWorkCard, type MainWorkControl,
  type MainWorkHandoffProjection, type MainWorkBrief, type MainWorkItem } from './work-delegation.js'
import { WorkObservations } from './work-observations.js'
import { roleNavigation } from './role-navigation.js'
import { routerObservation } from './router-observation.js'
import { readWorkerObservation, type WorkerObservationRequest } from './worker-observation.js'
import { readCollaborationOverview, type CollaborationOverviewOptions, type CollaborationOverviewRequest } from './collaboration-overview.js'
import { readWorkTimeline, resolveTimelineAddress, type WorkTimelineRequest } from './work-timeline.js'
import { readWorkHistory, type WorkHistoryRequest } from './work-history.js'
import { readReturnSummary, markReturnSummaryRead, type ReturnSummaryRequest, type ActivityCursorRequest } from './return-summary.js'
import { readDecisionCenter, type DecisionCenterOptions, type DecisionCenterRequest } from './decision-center.js'
import { readSourceCenter, type SourceCenterRequest } from './source-center.js'
import { createSourceCenterAccess, type SourceCenterChannels } from './source-center-access.js'
import { preparationReviewNotices, type PreparationReviewGuard } from './preparation-review.js'
import { readContextEvidenceChain, type ContextEvidenceChainRequest } from './context-evidence-chain.js'
import { authorizedWorkIn, readWorkBoard, type WorkBoardRequest } from './work-board.js'
import { MainSourceHandoffs, type MainSourceDeliveryPage, type MainSourceDeliveryView, type MainSourceHandoff, type MainSourceView } from './main-source.js'
import { ensureAutomation, linkAutomationTicketIn, requireAutomationIn, type AutomationGuard, type AutomationOwner } from './automation-main.js'
import { automationTarget, type AutomationTarget } from './product-workspaces.js'
import { goalActiveIn } from './goal-scope.js'
import { ProductGoals, type GoalRound } from './product-goals.js'
import { PeriodicReports } from './periodic-reports.js'
import { ProductSchedules, authorizedScheduleEvent, currentOccurrenceIn, scheduledOccurrenceKey, type ScheduleFamily,
  type ProductSchedule, type ScheduleCreate, type ScheduleTarget, type ScheduledOccurrence } from './product-schedules.js'
import type { ProactiveWorkRecord } from './proactive-work.js'
import { ProductMemory, memoryToolsFor, type MemoryReader, type MemoryScope, type MemorySideTarget } from './product-memory.js'
import { ExternalMemory, type ExternalMemoryService } from './external-memory.js'
import { ProductUsage, type ProductUsageReport } from './product-usage.js'

interface StoredPolicy { revision: number; configuration: Omit<IntakePolicy, 'assess'>; origin: 'bootstrap' | 'manual' | 'sync'; sourceRevision?: string; updatedAt: number }
const recoveryAnswers = {
  hold: 'Keep it unknown', recheck: 'Recheck the device', stop: 'Stop the job',
} as const

interface ProcessingState { paused: boolean; revision: number; updatedAt: number }
interface StoredPolicyNotice { key: string; ticketId: string; revision: number; reason: string }
interface MainDirectory { root: string; visible(binding: MainBinding): PersistedSession | undefined }
type PersistedSession = Awaited<ReturnType<NativeSessions['listPersistedSessions']>>[number]
type RoleChecks = { verify?: (roles: RoleConfig, signal: AbortSignal, previous: RoleConfig) => Promise<void | RoleConfig> }

async function verifyRoleModels(roles: RoleConfig, current: RoleConfigView, checks: RoleChecks) {
  if (!checks.verify) return roles
  const controller = new AbortController()
  try { return await checks.verify(structuredClone(roles), controller.signal, current.roles) ?? roles }
  finally { controller.abort() }
}
function inMainDirectory(session: PersistedSession, root: string) {
  return session.cwd === root && session.origin === undefined && (session.delegationDepth ?? 0) === 0
    && session.formatStatus !== 'migration-required' && !/^im-[0-9a-f]{64}$/u.test(session.sessionId)
}

function mainPredecessors(binding: MainBinding, links: { value: MainSessionLink }[]) {
  return links.filter(({ value }) => value.mainId === binding.mainId && value.conversationId === binding.conversationId
    && value.sessionId !== binding.mainSessionId).sort((left, right) => right.value.createdAt - left.value.createdAt)
}
type LeasedBehaviorInstruction = BehaviorInstructionRecord & { leaseToken?: string }
type WorkDetailRequest = WorkDirectionRequest & { migration?: boolean; migrationCommandId?: string; resultReview?: boolean }
interface MigrationReview {
  address: NonNullable<EnvironmentHandoffCommand['review']>
  expectedMigration: string
  checkIn(tx: AsyncTx, replay?: boolean): Promise<void>
}

function handoffFingerprint(input: unknown[], generation?: string, review?: MigrationReview) {
  if (generation !== undefined) input.push(generation)
  if (review) input.push(review.address, review.expectedMigration)
  return createHash('sha256').update(canonicalJson(input)).digest('hex')
}

export class Engine {
  readonly effects: Effects
  private readonly main: MainConversation
  private registryTail: Promise<unknown> = Promise.resolve()
  private readonly mainsByConversation = new Map<string, MainConversation>()
  private readonly mainsById = new Map<string, MainConversation>()
  private readonly mainsBySession = new Map<string, { main: MainConversation; conversationId: string }>()
  private readonly workDelegation?: WorkDelegation
  private readonly runtimeBoard?: Pick<WorkDelegation, 'boardPage'>
  private readonly workObservations: WorkObservations | undefined
  readonly worktrees: ProductWorktrees
  private readonly mainSources: MainSourceHandoffs
  private readonly schedules: ProductSchedules
  private readonly goals: ProductGoals
  private readonly periodicReports: PeriodicReports
  private readonly memory: ProductMemory
  private readonly slots: Slots | undefined
  private readonly jobs: Jobs | undefined
  private readonly previews: Previews | undefined
  private readonly subagents: Subagents | undefined
  private readonly execution: Execution | undefined
  private readonly authoringActorIds: string[] | undefined
  private readonly sourceEvents: SourceEvents
  private readonly evaluations: SourceEvaluations | undefined
  private readonly inputs: WorkInputs
  private readonly attentions: Attentions
  private readonly deliveries: Deliveries
  private readonly outbox: Outbox
  private readonly storage: Storage
  private readonly host: HostLease
  private hostRecovery: { epoch: number; done: Promise<void> } | undefined
  private readonly context: ContextReader
  private readonly sessions: NativeSessions | undefined
  private readonly roleConfig: RoleConfigStore
  private workspaces: ProductWorkspaces | undefined
  private capabilityLibrary: CapabilityLibrary | undefined
  private connectorServices?: ConnectorServices
  private imSourceAuthority: ((tx: AsyncTx, event: SourceEvent) => Promise<boolean>) | undefined
  private readonly productUsage: ProductUsage
  private readonly initialWorkDirectoryId: string | undefined
  private readonly rolePresets: RolePresetStore
  private readonly workerProfiles: WorkerProfileStore
  private readonly workerNodes: WorkerNodes
  private usageBudgets?: UsageBudgets
  private readonly executionPolicy: ExecutionPolicyStore
  private readonly hostCapabilities: HostCapabilities
  private readonly deliveryState: DeliveryState
  private browserResources: BrowserResources | undefined
  private productCredentialManager: ProductCredentialManager | undefined
  private readonly proactive: Proactive | undefined
  private readonly membership: SourceMembership
  private roleConfigRevision = 1
  private policyRevision = 1
  private processingPaused = false
  private policyReady: Promise<void> | undefined
  private configuredIntake: IntakePolicy | undefined
  private readonly configuredAssessor: IntakePolicy['assess'] | undefined
  private readonly defaultAssessor: IntakePolicy['assess'] | undefined
  private readonly initialIntake: IntakePolicy | undefined
  private initialPolicyRevision = 1
  private hasPersistedPolicy = false
  private bootstrapPolicy = false
  private avoidPolicyPersistence = false
  private readonly ticketCursors = new Map<string, { after: string; sourceInstanceId: string; actorId: string; expiresAt: number }>()
  private supervisorCursorKey: Promise<Buffer> | undefined
  private commandKey(commandId: string) { return createHash('sha256').update(JSON.stringify([this.source.sourceInstanceId, this.source.actorId, commandId])).digest('hex') }
  private policyKey() { return JSON.stringify(['policy-state', this.source.sourceInstanceId]) }
  private processingKey() { return JSON.stringify(['processing-state', this.source.sourceInstanceId]) }
  private async triggerFor(transaction: AsyncTx, ticketId: string) {
    const ticket = await transaction.get<Work['ticket']>('ticket', ticketId)
    const trigger = ticket ? await transaction.get<Work['trigger']>('trigger', ticket.triggerId) : undefined
    if (!ticket || !trigger) throw new CoreError('NOT_FOUND', 'The Ticket does not exist.')
    return trigger
  }

  private async ensurePolicy() {
    if (this.avoidPolicyPersistence) {
      if (this.configuredIntake) this.evaluations?.replacePolicy(this.configuredIntake, 1, this.configuredAssessor)
      return
    }

    if (this.policyReady) {
      try { await this.policyReady }
      catch (error) { this.policyReady = undefined; throw error }
      return
    }
    this.policyReady = commandTransaction(this.storage, this.instanceId, async tx => {
      const stored = await tx.get<StoredPolicy>('policy-state', this.policyKey())
      const currentAssessor = this.configuredAssessor
      const configured = this.initialIntake
      if (stored) {
        this.hasPersistedPolicy = true
        this.bootstrapPolicy = stored.origin === 'bootstrap'
        this.applyPolicy(stored.configuration, stored.revision, currentAssessor)
      } else if (configured) {
        const { assess: _assess, ...configuration } = configured
        const persistedConfiguration = structuredClone(configuration)
        const initial: StoredPolicy = { revision: this.initialPolicyRevision, configuration: persistedConfiguration, origin: 'bootstrap', updatedAt: Date.now() }
        if (!await tx.replace('policy-state', this.policyKey(), initial)) await tx.insert('policy-state', this.policyKey(), initial)
      }
      const processing = await tx.get<ProcessingState>('processing-state', this.processingKey())
      if (processing) this.processingPaused = processing.paused
      this.effects.setPaused(this.processingPaused)
      this.evaluations?.setPaused(this.processingPaused)
    })
    try { await this.policyReady }
    catch (error) { this.policyReady = undefined; throw error }
    await this.getRoleConfig()
    if (this.configuredIntake && (!this.hasPersistedPolicy || this.bootstrapPolicy)) await this.syncConfiguredPolicy()
  }

  private async syncConfiguredPolicy() {
    if (!this.configuredIntake) return
    const configured = this.initialIntake!
    const { assess: _assess, ...configuration } = configured
    const fingerprint = createHash('sha256').update(canonicalJson(configuration)).digest('hex')
    const key = JSON.stringify(['policy-bootstrap', this.source.sourceInstanceId])
    await this.storage.transaction(this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string }>('policy-state', key)
      if (prior?.fingerprint === fingerprint) return
      const revision = Math.max(this.initialPolicyRevision, ((await tx.get<StoredPolicy>('policy-state', this.policyKey()))?.revision ?? 0) + 1)
      const stored: StoredPolicy = { revision, configuration: structuredClone(configuration), origin: 'bootstrap', updatedAt: Date.now() }
      if (!await tx.replace('policy-state', this.policyKey(), stored)) await tx.insert('policy-state', this.policyKey(), stored)
      if (!await tx.replace('policy-state', key, { fingerprint })) await tx.insert('policy-state', key, { fingerprint })
      this.hasPersistedPolicy = true
      this.applyPolicy(this.initialIntake!, revision, this.configuredAssessor)
    })
  }

  private applyPolicy(policy: IntakePolicy | undefined, revision: number, assessor: IntakePolicy['assess'] | undefined = undefined) {
    if (!policy) return
    this.source.intake = policy
    this.policyRevision = revision
    this.evaluations?.replacePolicy(policy, revision, assessor ?? this.defaultAssessor)
    this.inputs.setPolicy(policy)
    this.execution?.setAllowedRequesterIds(policy.allowedRequesterIds)
  }

  private async drainPolicyReevaluations() {
    if (this.processingPaused) return
      const prefix = JSON.stringify(['policy-reevaluation', this.source.sourceInstanceId])
    const pending = await commandTransaction(this.storage, this.instanceId, async tx => {
      let cursor = prefix
      const items: StoredPolicyNotice[] = []
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page = await tx.scan<StoredPolicyNotice>('policy-reevaluation', { limit: 100, after: cursor })
        for (const item of page.items) {
          if (!item.id.startsWith(prefix)) return items
          items.push({ ...item.value, key: item.id })
        }
        if (!page.cursor || !page.cursor.startsWith(prefix)) return items
        cursor = page.cursor
        if (pageCount === 9) {
          const confirmation = await tx.scan<StoredPolicyNotice>('policy-reevaluation', { limit: 1, after: cursor })
          if (!confirmation.items[0]?.id.startsWith(prefix)) return items
          throw new CoreError('EVAL_BUDGET', 'The pending Policy reevaluation scan exceeded its 1000-record budget.')
        }
      }
      return items
    })
    if (!this.evaluations) return
    for (const item of pending) {
      await commandTransaction(this.storage, this.instanceId, tx => this.evaluations!.requeueInterrupted(tx, { evaluationId: item.ticketId, candidateEventIds: [] }, item.reason))
    }
    const threads = new Set<string>()
    for (const item of pending) {
      const detail = await this.storage.transaction(this.instanceId, tx => tx.get<SourceEvaluation>('eval', item.ticketId))
      if (detail) threads.add(detail.threadId)
    }
    await commandTransaction(this.storage, this.instanceId, async tx => {
      for (const item of pending) {
        if (item.key.startsWith(prefix)) await tx.remove('policy-reevaluation', item.key)
      }
    })
    for (const threadId of threads) await this.evaluations.runAll(threadId)
  }

  private assertAuthoringActor() {
    if (this.authoringActorIds !== undefined && !this.authoringActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot change versioned behavior configuration.')
    }
  }
  constructor(rawStorage: Storage, private readonly instanceId: string, private readonly source: DesktopSource, effectsOptions: EffectsOptions = {}, sessions?: NativeSessions, private readonly environments: ExecutionEnvironment[] = [], slotOptions: SlotOptions = {}, jobOptions: JobsOptions = {}, subagentOptions: SubagentsOptions = {}, deliveryOptions: DeliveryOptions = {}, hostOptions: HostOptions = {}, private readonly proactiveOptions?: ProactiveOptions, attachments?: ProductAttachments) {
    identifier(instanceId, 'instanceId')
    identifier(source.sourceInstanceId, 'sourceInstanceId')
    identifier(source.actorId, 'actorId')
    this.hostCapabilities = validateHostCapabilities(source.hostCapabilities)
    this.host = new HostLease(rawStorage, instanceId, hostOptions)
    const storage = this.host.guard(rawStorage)
    this.storage = storage
    this.productUsage = new ProductUsage(storage, instanceId, sessions, {
      ...(hostOptions.usagePrices ? { prices: structuredClone(hostOptions.usagePrices) } : {}),
      canReadTicket: trigger => this.canReadTicket(trigger),
      canObserve: brief => brief.authorization?.sourceInstanceId === this.source.sourceInstanceId
        && brief.authorization.actorId === this.source.actorId,
      canObserveProactive: run => run.instanceId === this.instanceId && this.source.allowedActorIds.includes(this.source.actorId),
    })
    this.memory = new ProductMemory(storage, instanceId)
    this.sessions = sessions
    sessions?.configureObservations?.(new ContextObservations(storage, instanceId, hostOptions.usagePrices))
    this.main = new MainConversation(storage, instanceId, source, sessions, async (sessionId, workspace) => {
      const config = await this.getRoleConfig()
      if (!config.roles.main) throw new CoreError('ROLE_NOT_CONFIGURED', 'Main needs its own role profile.')
      await storage.transaction(instanceId, tx => this.roleConfig.recordUse(tx, { sessionId, role: 'main', revision: config.revision,
        main: config.roles.main!.model, router: config.roles.router.model, worker: config.roles.worker.model }))
      const profile = structuredClone(config.roles.main)
      const scope = await this.capabilityLibrary?.runtime({ role: 'main', ...(workspace ? {
        workspaceIds: [workspace.workspaceId], projectIds: [workspace.projectId], environmentId: workspace.environmentId } : {}) })
      return { profile: scope ? withCapabilityInstructions(profile, scope.instructions) : profile, revision: config.revision,
        ...(scope?.statuses.length ? { injectedSkills: scope.injectedSkills,
          revalidate: async () => { await scope.revalidate(); await scope.recordLoaded() } } : {}) }
    }, () => this.environments.some(candidate => candidate.kind === 'local' && candidate.config.instanceId === instanceId
      && candidate.config.allowedActorIds.includes(source.actorId) && candidate.config.permissions.includes('read')
      && candidate.config.permissions.includes('write')) ? this.workDelegation : undefined,
    async transaction => (await this.instanceDirectoryIn(transaction))?.environmentId, attachments,
    (binding, messageId) => source.sourceInstanceId === 'product-desktop'
      ? memoryToolsFor(this.memory, { role: 'main', sessionId: binding.mainSessionId, conversationId: binding.conversationId,
        generation: binding.generation, ...(messageId ? { messageId } : {}) }) : [],
    (tx, request) => this.effects.enqueue(tx, request), 'main',
    () => this.createNativeMainSession(), (tx, selection) => {
      if (!this.workspaces) throw new CoreError('UNAVAILABLE', 'Workspace selection is unavailable on this Host.')
      return this.workspaces.resolveIn(tx, selection)
    }, (tx, environmentId, expectedPairedAt) => assertExpectedPairingIn(tx, this.workspaces, { environmentId, expectedPairedAt }))
    this.mainsByConversation.set('main', this.main)
    this.roleConfig = new RoleConfigStore(storage, instanceId, {
      ...(sessions?.mainRoute ? { main: { name: 'Main', model: sessions.mainRoute, instructions: '', skills: [] } } : {}),
      router: { name: 'Router', model: sessions?.routerRoute ?? { provider: 'unconfigured', model: 'unconfigured' },
        ...(sessions?.followMain?.router ? { modelSource: 'main' } : {}), instructions: '', skills: [] },
      worker: { name: 'Worker', model: sessions?.workerRoute ?? { provider: 'unconfigured', model: 'unconfigured' },
        ...(sessions?.followMain?.worker ? { modelSource: 'main' } : {}), instructions: '', skills: [] },
    }, Date.now)
    this.rolePresets = new RolePresetStore(storage, instanceId)
    this.workerProfiles = new WorkerProfileStore(storage, instanceId, tx => this.assertHostAdmissionIn(tx))
    this.executionPolicy = new ExecutionPolicyStore(storage, instanceId, Date.now)
    if (!Array.isArray(source.allowedActorIds)) throw new CoreError('INVALID_CONFIG', 'allowedActorIds must be explicitly configured.')
    for (const actor of source.allowedActorIds) identifier(actor, 'allowedActorId')
    if (source.authoringActorIds !== undefined) {
      if (!Array.isArray(source.authoringActorIds) || source.authoringActorIds.some(actor => typeof actor !== 'string')) throw new CoreError('INVALID_CONFIG', 'authoringActorIds must be an explicit actor list.')
      for (const actor of source.authoringActorIds) identifier(actor, 'authoringActorId')
      if (!source.authoringActorIds.every(actor => source.allowedActorIds.includes(actor))) throw new CoreError('INVALID_CONFIG', 'authoringActorIds must be allowed actors.')
    }
    this.authoringActorIds = source.authoringActorIds === undefined ? undefined : [...source.authoringActorIds]
    const { intake, hostCapabilities: _hostCapabilities, authoringActorIds: _authoringActorIds, ...serializableSource } = source
    this.avoidPolicyPersistence = typeof storage.transaction !== 'function'
    this.defaultAssessor = intake?.assess ?? (sessions ? (...args) => sessions.assessSourceBatch(...args) : undefined)
    this.configuredAssessor = this.defaultAssessor
    this.configuredIntake = intake
    if (intake) {
      const { assess: _assess, ...configuration } = intake
      const clonedConfiguration = structuredClone(configuration)
      this.initialIntake = intake.assess ? { ...clonedConfiguration, assess: intake.assess } : clonedConfiguration
    }
    const clonedSource = structuredClone(serializableSource)
    this.source = intake ? { ...clonedSource, intake } : clonedSource
    const sourceBinding = { ...this.source }
    delete sourceBinding.intake
    this.sourceEvents = new SourceEvents(storage, instanceId, sourceBinding)
    this.mainSources = new MainSourceHandoffs(storage, instanceId, Date.now)
    this.schedules = new ProductSchedules(storage, instanceId, source.actorId,
      (tx, target) => this.authorizeScheduledTarget(tx, target),
      (rule, occurrence) => this.receiveScheduledOccurrence(rule, occurrence))
    this.membership = new SourceMembership(storage, instanceId, this.source.sourceInstanceId, Date.now)
    this.deliveryState = new DeliveryState(storage, instanceId, this.sourceEvents, Date.now)
    this.proactive = proactiveOptions ? new Proactive(storage, instanceId, { ...proactiveOptions,
      ...((source.kind ?? 'desktop') === 'desktop' ? { automationHost: () => this } : {}),
      guard: async (tx, candidate) => {
        const event = await tx.get<SourceEvent>('source-event', candidate.eventId)
        const scheduled = candidate.scheduleActorId === source.actorId && event?.source.kind === 'schedule'
        if (!event || !scheduled && (event.source.kind !== this.sourceEvents.kind || !this.sourceEvents.belongsToSource(event))
          || event.source.sourceInstanceId !== candidate.sourceInstanceId || event.threadId !== candidate.threadId
          || event.objectId !== candidate.objectId || event.text !== candidate.text || event.authorId !== candidate.authorId
          || event.authorKind !== candidate.authorKind || event.addressing !== candidate.addressing
          || !await isCurrentSourceEvent(tx, event)) return 'SOURCE_NOT_CURRENT'
        if ((await tx.get<ProcessingState>('processing-state', this.processingKey()))?.paused) return 'PROCESSING_PAUSED'
        if (await isExecutionPaused(tx, { background: true })) return 'PROCESSING_PAUSED'
        if (await this.inputs.owns(tx, event)) return 'WORK_ALREADY_OWNED'
        return proactiveOptions.guard?.(tx, candidate)
      },
    }) : undefined
    if (sessions && (effectsOptions.operationTimeoutMs ?? 60000) <= sessions.timeoutMs) throw new CoreError('INVALID_CONFIG', 'The effect deadline must exceed the native Session turn budget.')
    this.effects = new Effects(storage, instanceId, sessions
      ? { ...effectsOptions, owner: effectsOptions.owner ?? source.sourceInstanceId, operationTimeoutMs: effectsOptions.operationTimeoutMs ?? 60000 }
      : { ...effectsOptions, owner: effectsOptions.owner ?? source.sourceInstanceId })
    this.configureEffectsGate()
    this.deliveries = new Deliveries(storage, instanceId, this.effects, Date.now)
    const goalOptions: import('./product-goals.js').GoalOptions = {
      ensure: (target, guard) => this.ensureAutomationMain(target, guard),
      authorizeIn: (tx, owner) => this.automationOwnerIn(tx, owner),
      canReadTicket: trigger => this.canReadTicket(trigger), deliveries: this.deliveries,
    }
    this.goals = new ProductGoals(storage, instanceId, source.actorId, source.sourceInstanceId, goalOptions)
    this.periodicReports = new PeriodicReports(storage, instanceId, source.actorId,
      { ...goalOptions, usage: this.productUsage, effects: this.effects, board: () => this.workBoardOptions() })
    this.inputs = new WorkInputs(storage, instanceId, this.source, this.sourceEvents, (tx, request) => this.effects.enqueue(tx, request), Date.now,
      async (tx, event) => await this.imSourceAuthority?.(tx, event) ?? false)
    this.environments = [...environments]
    this.workerNodes = new WorkerNodes(storage, instanceId, source.actorId, this.environments, tx => this.assertHostAdmissionIn(tx))
    const jointAccess = { nodes: this.workerNodes, environments: this.environments, operations: new OperationPolicy(storage, instanceId) }
    this.outbox = new Outbox(storage, instanceId, this.deliveries, this.sourceEvents, this.deliveryState, this.inputs, deliveryOptions.channel, jointAccess)
    this.attentions = new Attentions(storage, instanceId, this.sourceEvents, this.inputs, this.effects, this.deliveries, Date.now)
    this.workObservations = sessions ? new WorkObservations(storage, instanceId, sessions, this.attentions) : undefined
    this.context = new ContextReader(storage, instanceId, this.sourceEvents, this.attentions, this.deliveries,
      async (tx, event) => !await humanInputDenial(tx, event, await sourceHumanGrant(tx, this.source, event.source.sourceInstanceId), this.imSourceAuthority))
    this.evaluations = intake ? new SourceEvaluations(storage, instanceId, intake, this.sourceEvents,
      async (tx, event, strength, commandId, policyVersion, newDecision, capabilities) => {
        await this.inputs.assertSourceAcceptance(tx, event, newDecision, strength)
        return this.accept(tx, commandId, {
        id: newDecision ? JSON.stringify([event.id, 'manual-requeue', commandId]) : event.id,
        instanceId, source: event.source, eventId: event.objectId, threadId: event.threadId, nativeVersion: event.version, text: event.text!,
        ...(capabilities?.length ? { capabilities } : {}),
      }, `intake:${strength}:${policyVersion}:${event.id}`, { strength, policyVersion })
      }, Date.now, this.defaultAssessor,
      async (tx, event) => await this.inputs.owns(tx, event) || !!(await this.mainSources.has(tx, event.id)),
      (tx, eventId) => this.inputs.hasPendingRequeue(tx, eventId),
      (tx, eventId, evaluationId) => this.inputs.claimRequeue(tx, eventId, evaluationId),
      (tx, eventId, evaluationId) => this.inputs.consumeRequeue(tx, eventId, evaluationId),
      (tx, eventId, evaluationId) => this.inputs.releaseRequeue(tx, eventId, evaluationId)) : undefined
    this.worktrees = new ProductWorktrees(storage, instanceId, source, sessions, this.environments,
      environment => this.registerWorkDirectory(environment), tx => this.assertHostAdmissionIn(tx))
    if (new Set(environments.map(environment => environment.config.id)).size !== environments.length) throw new CoreError('INVALID_CONFIG', 'Local Environment IDs must be unique within an Engine.')
    this.slots = sessions ? new Slots(storage, instanceId, randomUUID(), slotOptions, Date.now) : undefined
    const jobRuntimeToken = randomUUID()
    this.jobs = sessions ? new Jobs(storage, instanceId, jobRuntimeToken, jobOptions, Date.now) : undefined
    this.previews = this.jobs?.previews
    this.subagents = sessions ? new Subagents(sessions.context, storage, instanceId, randomUUID(), subagentOptions, Date.now) : undefined
    if (sessions) {
      this.execution = new Execution(storage, instanceId, this.effects, sessions, this.inputs, this.attentions, this.sourceEvents,
        this.source.intake?.allowedRequesterIds ?? this.source.allowedActorIds, this.environments, this.slots, this.jobs, this.subagents, this.previews,
        this.deliveries, this.context, this.roleConfig, this.deliveryState, this.host.hostId, this.hostCapabilities,
        () => this.host.epoch(), async (transaction, ticketId, runId) => {
          if (!this.proactive || !this.proactiveSourceAvailable) throw new CoreError('PROACTIVE_REVOKED', 'The original proactive authorization is unavailable.')
          const { run, event } = await this.proactive.assertPreparedIn(transaction, runId)
          const link = await transaction.get<ProactiveWorkRecord>('proactive-work', runId)
          if (link?.ticketId !== ticketId || !this.proactiveSourceAvailable(run.sourceInstanceId, event.source.actorId)) {
            throw new CoreError('PROACTIVE_REVOKED', 'The original source or Ticket authorization changed.')
          }
          return run.incidentId ? { ...event, text: run.text } : event
        },
        (ticketId, assignment) => source.sourceInstanceId === 'product-desktop'
          ? [...memoryToolsFor(this.memory, { role: 'worker', ticketId, assignmentId: assignment.id, sessionId: assignment.sessionId, generation: assignment.generation }),
            ...this.secretTools(ticketId, assignment)] : [], this.workerNodes)
      this.effects.setStartup(async () => {
        try { await this.execution!.reconcileRemoteWork() }
        catch { /* Keep the independent Input recovery scan running when the remote recovery budget is exhausted. */ }
        try { await this.recoverInterruptedHandoffs() }
        catch { /* Keep ordinary Input recovery available when the handoff reconciliation is blocked. */ }
        try { await this.workDelegation?.recoverContextHandoffs() }
        catch { /* The durable Router handoff remains available for the next owned Router turn. */ }
        await this.execution!.recoverInputs()
      })
    }
    const environment = this.environments.find(candidate => candidate.kind === 'local' && candidate.config.instanceId === instanceId
      && candidate.config.allowedActorIds.includes(source.actorId) && candidate.config.permissions.includes('read') && candidate.config.permissions.includes('write'))
    this.initialWorkDirectoryId = hostOptions.initialWorkDirectoryId === undefined ? environment?.config.id
      : hostOptions.initialWorkDirectoryId ?? undefined
    if (sessions?.mainRoute && this.execution) {
      const delegation = (mode: 'normal' | 'health') => new WorkDelegation({ storage, instanceId, source, sessions, effects: this.effects,
        jointAccess,
        workspaces: () => this.workspaces,
        environmentId: this.initialWorkDirectoryId ?? 'unconfigured',
        defaultEnvironmentId: async transaction => (await this.instanceDirectoryIn(transaction))?.environmentId,
        environmentRoot: id => this.environments.find(candidate => candidate.config.id === id
          && candidate.config.instanceId === instanceId && candidate.config.allowedActorIds.includes(source.actorId)
          && candidate.config.permissions.includes('read') && candidate.config.permissions.includes('write'))?.config.root,
        environmentKind: id => this.environments.find(candidate => candidate.config.id === id
          && candidate.config.instanceId === instanceId && candidate.config.allowedActorIds.includes(source.actorId))?.kind,
        createTicket: (brief, item, binding) => this.createDelegatedWorkItem(brief, item, binding),
        validateBaselineIn: (tx, id, environmentId) => this.worktrees.validateIn(tx, id, environmentId),
        readTicket: async ticketId => {
          const { conversation, ticket: currentTicket, deliveries } = await this.conversationSnapshot(ticketId, mode)
          const submitted = conversation.reports[0]
          const status = conversation.status
          if (status !== 'pending' && status !== 'running' && status !== 'ready' && status !== 'unknown' && status !== 'waiting-human' && status !== 'stopping' && status !== 'stopped') {
            throw new CoreError('INCOMPLETE_STATE', 'The work state is not recognized.')
          }
          const assignment = conversation.assignments[0]
          const attention = conversation.attention
          const stop = conversation.stop
          const ticketVersion = currentTicket?.directionVersion ?? 1
          const report = status === 'ready' && conversation.reason === 'ready-report'
            && submitted?.kind === 'ready' && submitted.ticketId === ticketId
            && currentTicket?.id === ticketId && !currentTicket.constraint && submitted.directionVersion === currentTicket.directionVersion
            && assignment?.ticketId === ticketId && submitted.assignmentId === assignment.id && submitted.sessionId === assignment.sessionId
            ? submitted : undefined
          const { handoffCopy, nodeControl, destinations } = await storage.transaction(instanceId, async tx => ({
            handoffCopy: await loadHandoffCopy(tx, ticketId),
            nodeControl: assignment?.nodeId && await this.workerNodes.controlIn(tx, ticketId, assignment.nodeId),
            destinations: assignment?.nodeId && assignment.state === 'running'
              ? await this.workerNodes.handoffDestinationsIn(tx, ticketId, assignment.nodeId) : undefined,
          }))
          const mayStart = !assignment?.nodeId || !!nodeControl && nodeControl.start
          const handoffRecord = conversation.environmentHandoff?.state === 'completed' && handoffCopy
            && handoffCopy.assignmentId === assignment?.id
            && handoffCopy.preparedAt > (conversation.environmentHandoff.completedAt ?? 0)
            ? undefined : conversation.environmentHandoff
          const handoff = handoffRecord ? visibleEnvironmentHandoff(handoffRecord) : undefined
          const actorAllowed = this.source.allowedActorIds.includes(this.source.actorId)
          const activeStop = stop && stop.resumedAt === undefined
          const handoffActive = handoff && ['requested', 'flushing', 'switching'].includes(handoff.state)
          const handoffBoundaryBlockers = [
            ...(!actorAllowed ? [{ code: 'source-environment-changed',
              message: 'The requesting actor no longer has access to this work.' }] : []),
            ...(this.processingPaused ? [{ code: 'processing-paused',
              message: 'Processing is paused, so a handoff cannot start.' }] : []),
            ...(destinations && !destinations.size ? [{ code: 'target-ineligible',
              message: 'Verify the original run and an approved destination Worker node.' }] : []),
            ...(!currentTicket || currentTicket.state !== 'open' ? [{ code: 'ticket-ended',
              message: 'The Ticket is not open.' }] : []),
            ...(activeStop ? [{ code: 'ticket-stopping', message: 'The Ticket has an active stop request.' }] : []),
            ...(attention?.status === 'waiting'
              ? [{ code: 'waiting-human', message: 'A human question must be answered before this handoff.' }] : []),
            ...(status === 'unknown'
              ? [{ code: 'unknown-effect', message: 'An external outcome is still unknown.' }] : []),
            ...(conversation.setup?.state === 'failed'
              ? [{ code: 'setup-failed', message: 'The source workspace setup failed.' }] : []),
            ...(status === 'ready'
              ? [{ code: 'ready-report', message: 'A ready report already ended this Assignment.' }] : []),
            ...(!assignment ? [{ code: 'no-assignment', message: 'The Ticket has no active Assignment.' }]
              : assignment.state === 'ended' ? [{ code: 'assignment-not-running',
                message: 'The source Assignment is not running.' }] : []),
          ]
          const canHandoff = handoffBoundaryBlockers.length === 0 && !handoffActive
          const handoffTargets = canHandoff ? this.environments
            .filter(environment => environment.config.id !== assignment?.environment?.id
              && (!destinations || destinations.has(environment.config.id)))
            .filter(environment => {
              try {
                environment.authorize({ instanceId, actorId: this.source.actorId })
                return true
              } catch {
                return false
              }
            })
            .map(environmentLocation) : []
          const handoffBlockers = handoffBoundaryBlockers.length ? withHandoffOwners([
            ...handoffBoundaryBlockers,
            ...(handoff?.blockers ?? []),
            ...(handoffCopy?.blockers ?? []),
          ])
            : handoff?.blockers.length ? handoff.blockers
              : handoffCopy?.blockers.length ? withHandoffOwners(handoffCopy.blockers) : []
          const handoffOwner: MainWorkHandoffProjection['owner'] = handoff?.state === 'completed' ? 'worker'
            : handoffActive ? 'host' : handoffBlockers[0]?.nextOwner ?? (handoffCopy ? 'operator' : 'human')
          const handoffNextStep: MainWorkHandoffProjection['nextStep'] = handoffActive ? 'reconcile'
            : handoff?.state === 'completed' ? 'continue'
              : handoffBlockers.length ? 'resolve'
                : handoffCopy?.status === 'verified' ? 'handoff'
                  : handoffCopy ? 'synchronize' : 'prepare'
          const handoffProjection: MainWorkHandoffProjection = {
            status: handoffBoundaryBlockers.length ? 'blocked' : handoff?.state ?? handoffCopy?.status ?? 'available',
            owner: handoffOwner,
            nextStep: handoffNextStep,
            blockers: handoffBlockers,
            targets: handoffTargets,
            ...(handoffCopy ? { copy: handoffCopy } : {}),
            ...(handoff ? { record: handoff } : {}),
          }
          const unavailable = attention?.status !== 'waiting' ? undefined
            : attention.directionVersion !== undefined && attention.directionVersion !== ticketVersion ? 'direction'
            : !assignment || attention.assignmentId !== assignment.id || attention.sessionId !== assignment.sessionId ? 'assignment'
            : status !== 'waiting-human' || activeStop || currentTicket?.constraint?.kind !== 'waiting-human'
              || currentTicket.constraint.attentionId !== attention.id ? 'expired'
            : !actorAllowed || !(this.source.intake?.allowedRequesterIds ?? this.source.allowedActorIds).includes(this.source.actorId)
              || attention.destination.sourceInstanceId === this.source.sourceInstanceId && attention.destination.actorId !== this.source.actorId
              ? 'permission' : undefined
          const control: MainWorkControl = {
            workItemId: '',
            ticketId,
            ticketVersion,
            permissions: {
              actorId: this.source.actorId,
              canStop: actorAllowed && !['ready', 'stopped', 'stopping'].includes(status),
              canResume: actorAllowed && mayStart && stop?.state === 'stopped' && !stop.pendingDeviceConfirmation
                && stop.cancellationConfirmedAt !== undefined && attention?.status !== 'waiting',
              canRetry: actorAllowed && mayStart && status !== 'unknown' && (conversation.reason === 'worker-idle'
                || conversation.reason === 'recovery-blocked' || conversation.reason === 'recovery-exhausted'),
              canAnswer: attention?.status === 'waiting' && unavailable === undefined,
              canHandoff,
            },
            ...(assignment ? { assignment: { id: assignment.id, generation: assignment.generation,
              sessionId: assignment.sessionId, state: assignment.state, createdAt: assignment.createdAt,
              revision: conversation.assignmentHistory.length,
              ...(assignment.environment ? { environment: assignment.environment } : {}) } } : {}),
            ...(actorAllowed ? { handoff: handoffProjection } : {}),
            ...(attention ? { attention: { id: attention.id, version: attention.sequence, status: attention.status,
              question: attention.question, options: [...attention.options], freeText: attention.freeText ?? true,
              ...(requiresLocalReview(attention) ? { localOnly: true } : {}),
              ...(attention.connectorRequest ? { connectorRequest: structuredClone(attention.connectorRequest) } : {}),
              ...(attention.profileReview ? { profileReview: structuredClone(attention.profileReview) } : {}),
              ...(attention.directionVersion === undefined ? {} : { directionVersion: attention.directionVersion }),
              ...(unavailable ? { unavailable } : {}),
              ...(attention.reason ? { reason: attention.reason } : {}),
              ...(attention.impact ? { impact: attention.impact } : {}),
              ...(attention.evidence ? { evidence: attention.evidence } : {}),
              assignmentId: attention.assignmentId, sessionId: attention.sessionId,
              ...(attention.view ? { view: structuredClone(attention.view) } : {}),
              ...(attention.answerView ? { answerView: structuredClone(attention.answerView) } : {}),
              ...(attention.answeredAt === undefined ? {} : { answeredAt: attention.answeredAt }),
              ...(attention.answeredBy === undefined ? {} : { answeredBy: attention.answeredBy }),
              ...(attention.answerText === undefined ? {} : { answerText: attention.answerText }) } } : {}),
            ...(stop ? { stop: { id: stop.id, state: stop.state, requestedAt: stop.requestedAt,
              requestedBy: stop.requestedBy, reason: stop.reason,
              pendingDeviceConfirmation: stop.pendingDeviceConfirmation === true,
              ...(stop.cancellationConfirmedAt === undefined ? {} : { cancellationConfirmedAt: stop.cancellationConfirmedAt }),
              ...(stop.resumedAt === undefined ? {} : { resumedAt: stop.resumedAt }) } } : {}),
          }
          return { ticketId, status, reason: conversation.reason, lifecycle: conversation.lifecycle,
            progress: {
              ...(conversation.resources?.length ? { resources: conversation.resources } : {}),
              running: currentTicket?.id === ticketId && currentTicket.state === 'open' && !currentTicket.constraint && status === 'running'
                && assignment?.ticketId === ticketId && assignment.state === 'running'
                && (conversation.reason === 'worker-running' || conversation.reason === 'worker-background'),
              reason: conversation.reason,
              verification: report?.evidence?.trim() ? 'evidence' : submitted && !report ? 'stale' : 'missing',
              ...(report ? { report: { id: report.id, assignmentId: report.assignmentId,
                directionVersion: report.directionVersion, createdAt: report.createdAt } } : {}),
              deliveries: deliveries.filter(delivery => report && delivery.ticketId === ticketId && delivery.reportId === report.id
                && delivery.directionVersion === ticketVersion && ['result', 'answer'].includes(delivery.purpose))
                .map(({ id, state, sequence }) => ({ id, state, sequence })),
              deliveryPending: conversation.deliveryPending,
            },
            ...(conversation.setup?.state === 'failed' ? { setupCode: conversation.setup.code ?? 'SETUP_FAILED' } : {}),
            executionLocation: conversation.executionLocation,
            ...(conversation.executionSelection ? { executionSelection: conversation.executionSelection } : {}),
            ...(report ? { report: { id: report.id, result: report.result, evidence: report.evidence, artifacts: report.artifacts,
              ...(report.view ? { view: structuredClone(report.view) } : {}) } } : {}),
            control }
        },
        routerMemory: (binding, workBriefId) => source.sourceInstanceId === 'product-desktop'
          ? memoryToolsFor(this.memory, { role: 'router', sessionId: binding.sessionId, routerSessionId: binding.routerSessionId,
            generation: binding.generation, workBriefId }) : [],
        routerProfile: async (brief, phase = 'status', binding, ticketId, workItemId) => resolveRouterCapabilities({
          storage, instanceId, config: await this.roleConfig.currentView(), library: this.capabilityLibrary,
          workspaces: this.workspaces, phase, brief, binding, ticketId, workItemId,
        }),
        recordRouterUse: async (sessionId, config) => {
          await storage.transaction(instanceId, tx => this.roleConfig.recordUse(tx, { sessionId, role: 'router', revision: config.revision,
            ...(config.roles.main ? { main: config.roles.main.model } : {}), router: config.roles.router.model, worker: config.roles.worker.model }))
        },
        notifyMain: async (notification, signal, isCurrent) =>
          (await this.mainForId(notification.mainId)).notify(notification, signal, isCurrent),
        notifyMainSource: async (handoff, signal) => {
          const main = handoff.imDestination ? await this.mainForId(handoff.mainId) : this.main
          return main.notifySource(handoff, signal)
        },
        authorizeImSource: async (tx, event) => await this.imSourceAuthority?.(tx, event) ?? false,
        applyFollowUp: (tx, request) => this.inputs.attachMainFollowUp(tx, request),
        readContext: request => this.context.read(request),
      })
      this.workDelegation = delegation('normal')
      this.runtimeBoard = delegation('health')
    }
    if (this.execution && this.workDelegation) {
      this.execution.setRouterTurnObserver((workBriefId, binding, messageId, result, config) =>
        this.workDelegation!.recordExecutionRouterTurn(workBriefId, binding, messageId, result, config))
    }
    const handlers = this.execution?.handlers()
    const routed = handlers && this.workDelegation ? this.workDelegation.handlers(handlers, proactiveOptions?.route) : handlers
    this.effects.configure({ ...routed, ...(routed ? {
      notice: this.inputs.withSourceControls(routed.notice, command => this.stopTicket(command), Boolean(this.workDelegation)),
    } : {}), outbox: this.outbox.handler() })
  }

  private async admitSource(tx: AsyncTx, event: SourceEvent, mainId?: string, destination?: ImDestination) {
    const policy = await tx.get<StoredPolicy>('policy-state', this.policyKey())
    return routeSourceIntake(tx, event, {
      source: this.source, policy: policy?.configuration, policyRevision: policy?.revision,
      inputs: this.inputs, mainId, authorizeImSource: this.imSourceAuthority, evaluations: this.evaluations,
      hasWaitingSourceAttention: (transaction, input) => this.hasWaitingSourceAttention(transaction, input),
      attentions: this.attentions,
      proactive: this.processingPaused ? undefined : this.proactive,
      ...(mainId ? { handoff: (transaction: AsyncTx, input: SourceEvent) =>
        this.enqueueMainSource(transaction, input, mainId, `main-source:${input.id}`, destination) } : {}),
    })
  }

  private async enqueueMainSource(tx: AsyncTx, event: SourceEvent, mainId: string, commandId: string, destination?: ImDestination) {
    const handoff = await this.mainSources.create(tx, { event, mainId, commandId, ...(destination && { imDestination: destination }) })
    await this.effects.enqueue(tx, { key: `handoff:${handoff.id}`, stream: 'notice', scope: `main:${mainId}`,
      payload: { type: 'main-source-handoff', handoffId: handoff.id } })
    return handoff
  }

  async receiveSource(event: ReceiveSourceEvent) {
    await this.ensurePolicy()
    await this.assertHostAdmission()
    if (this.processingPaused) this.evaluations?.setPaused(true)
    const receipt = await this.sourceEvents.receive(event, async (tx, sourceEvent) => {
      if (sourceEvent.attachments?.length) {
        throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'Attached source work must enter Main for explicit per-item authorization.')
      }
      if (this.source.kind === 'github' || this.source.kind === 'feishu' || this.source.kind === 'im') {
        return this.admitSource(tx, sourceEvent)
      }
      await this.inputs.recordFanout(tx, sourceEvent)
      await this.answerFromSourceEvent(tx, sourceEvent)
      if (this.proactive && sourceEvent.type !== 'deleted' && !this.processingPaused && !await this.inputs.owns(tx, sourceEvent)) {
        await this.proactive.enqueue(tx, { sourceInstanceId: sourceEvent.source.sourceInstanceId,
          eventId: sourceEvent.id, threadId: sourceEvent.threadId, objectId: sourceEvent.objectId, text: sourceEvent.text!,
          authorId: sourceEvent.authorId, authorKind: sourceEvent.authorKind, addressing: sourceEvent.addressing })
      }
    })
    if (receipt.status === 'recorded') this.evaluations?.scheduleClassifications()
    if (this.proactive && receipt.status === 'recorded') void this.reconcileProactiveCandidates().catch(() => {
      // The durable candidate remains queued for Host recovery after a transient failure.
    })
    if (receipt.status === 'recorded' && event.type !== 'created') this.proactiveOptions?.onSourceChanged?.(this.source.sourceInstanceId)
    return receipt
  }

  /**
   * Source-local Main intake. A Thread with existing ownership keeps normal fan-out; every other
   * authorized human request becomes a Main handoff without starting an Eval or Ticket.
   */
  async receiveSourceForMain(event: ReceiveSourceEvent, destination?: ImDestination) {
    await this.ensurePolicy()
    await this.assertHostAdmission()
    if (destination && this.source.kind !== 'im') throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only a paired chat can select its Main.')
    const mainId = destination?.mainId ?? await this.main.sourceDestination({ instanceId: this.instanceId })
    const receipt = await this.sourceEvents.receive(event, (tx, sourceEvent) => this.admitSource(tx, sourceEvent, mainId, destination))
    if (receipt.status === 'recorded') this.evaluations?.scheduleClassifications()
    // Legacy receipts predate atomic admission and may have been committed without their handoff.
    if (receipt.status === 'recorded' && !receipt.intake && receipt.eventId && event.type !== 'deleted'
      && (event.authorKind ?? 'human') === 'human' && (event.addressing ?? 'direct') !== 'ambient') {
      await this.handOffSourceToMain({ commandId: `main-source:${receipt.eventId}`, eventId: receipt.eventId })
    }
    if (receipt.status === 'recorded' && event.type !== 'created') this.proactiveOptions?.onSourceChanged?.(this.source.sourceInstanceId)
    return receipt
  }

  /** Route one trusted new human source event to the logical Main; owned events stay on their Ticket. */
  async handOffSourceToMain(command: { commandId: string; eventId: string }): Promise<
    { kind: 'main-source'; handoff: MainSourceHandoff } | { kind: 'existing-work'; eventId: string }> {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'eventId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A Main source handoff accepts commandId and eventId only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.eventId, 'eventId')
    const mainId = await this.main.sourceDestination({ instanceId: this.instanceId })
    const key = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['main-source-handoff-v1', command.eventId, mainId])).digest('hex')
    const result = await commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string; handoffId?: string; kind: 'main-source' | 'existing-work'; eventId: string }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The Main source handoff command was reused for different input.')
        if (prior.kind === 'existing-work') return { kind: 'existing-work' as const, eventId: prior.eventId }
        const handoff = prior.handoffId ? await this.mainSources.get(tx, prior.handoffId) : undefined
        if (!handoff) throw new CoreError('INCOMPLETE_STATE', 'The persisted Main source handoff is missing.')
        return { kind: 'main-source' as const, handoff }
      }
      const event = await tx.get<SourceEvent>('source-event', command.eventId)
      if (!event || !this.sourceEvents.belongsToSource(event)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source event belongs to another adapter.')
      const intake = await sourceIntakeForEvent(tx, event.id)
      if (intake?.decision === 'ignore' || this.source.kind === 'im' && !await this.imSourceAuthority?.(tx, event)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source event is outside current admission authority.')
      }
      if (await this.inputs.owns(tx, event) || await this.inputs.threadHasWorkerSubscriptions(tx, event.threadId)) {
        await tx.insert('work-command', key, { fingerprint, kind: 'existing-work', eventId: event.id })
        return { kind: 'existing-work' as const, eventId: event.id }
      }
      if (this.source.kind === 'feishu' && await this.hasWaitingSourceAttention(tx, event)) {
        await tx.insert('work-command', key, { fingerprint, kind: 'existing-work', eventId: event.id })
        return { kind: 'existing-work' as const, eventId: event.id }
      }
      const policy = await tx.get<StoredPolicy>('policy-state', this.policyKey())
      const allowed = policy?.configuration.allowedRequesterIds ?? this.source.intake?.allowedRequesterIds ?? this.source.allowedActorIds
      if (event.authorKind !== 'human' || event.addressing === 'ambient' || !allowed.includes(requesterForPolicy(event))) {
        throw new CoreError('ACTOR_NOT_ALLOWED', 'Only a currently authorized addressed human request can enter Main.')
      }
      const handoff = await this.enqueueMainSource(tx, event, mainId, command.commandId)
      await tx.insert('work-command', key, { fingerprint, kind: 'main-source', eventId: event.id, handoffId: handoff.id })
      return { kind: 'main-source' as const, handoff }
    })
    return result
  }

  private async hasWaitingSourceAttention(tx: AsyncTx, event: SourceEvent) {
    let cursor = ''
    for (let page = 0; page < 10; page++) {
      const batch = await tx.scan<{ attentionId: string }>('attention-head', { limit: 100, after: cursor })
      for (const head of batch.items) {
        const attention = await tx.get<Attention>('attention', head.value.attentionId)
        if (attention?.status === 'waiting' && attention.destination.sourceInstanceId === event.source.sourceInstanceId
          && attention.destination.threadId === event.threadId && attention.destination.actorId === event.authorId) return true
      }
      if (!batch.cursor) return false
      cursor = batch.cursor
    }
    throw new CoreError('ATTENTION_BUDGET', 'The pending question scan exceeded its declared bound.')
  }

  /** A trusted human reply with the current question code answers and resumes its work. */
  private async answerFromSourceEvent(tx: AsyncTx, event: SourceEvent) {
    if (event.type === 'deleted' || event.text === undefined || !event.text.trim() || event.authorKind !== 'human') return
    if (this.source.kind !== 'feishu') return
    // Feishu topic replies can have the discussion root as parent even when the user replied
    // to a question. The delivered question code identifies one current Attention instead.
    const answer = feishuQuestionAnswer(event)
    if (!answer) return
    const grant = await sourceHumanGrant(tx, this.source, event.source.sourceInstanceId)
    if (await humanInputDenial(tx, event, grant)) return
    const currentEvent = await this.sourceEvents.candidate(tx, event)
    if (currentEvent?.id !== event.id) return
    const heads: { attentionId: string }[] = []
    let cursor = ''
    for (let page = 0; page < 10; page++) {
      const batch = await tx.scan<{ attentionId: string }>('attention-head', { limit: 100, after: cursor })
      heads.push(...batch.items.map(item => item.value))
      if (!batch.cursor) break
      cursor = batch.cursor
    }
    const matches: Attention[] = []
    for (const head of heads) {
      const attention = await tx.get<Attention>('attention', head.attentionId)
      if (!attention || attention.status !== 'waiting') continue
      if (attention.destination.sourceInstanceId !== event.source.sourceInstanceId
        || attention.destination.threadId !== event.threadId || attention.destination.actorId !== event.authorId
        || feishuQuestionCode(attention.id) !== answer.code) continue
      if (attention.destination.eventId === event.objectId) continue
      matches.push(attention)
    }
    // More than one waiting question in one Thread has no verifiable recipient; leave it to the explicit answer entry.
    if (matches.length !== 1) return
    const match = matches[0]!
    try {
      await this.attentions.answer(tx, { ticketId: match.ticketId, attentionId: match.id, text: answer.text,
        commandId: `source-answer:${event.id}`, actorId: event.authorId, sourceEventId: event.id })
    } catch (error) {
      if (!(error instanceof CoreError)) throw error
    }
  }
  getSourceObject(ref: SourceObjectRef) { return this.sourceEvents.get(ref) }
  getSourceHistory(ref: SourceObjectRef, options?: { limit?: number; after?: string }) { return this.sourceEvents.history(ref, options) }
  getSourceReceipt(commandId: string) { return this.sourceEvents.receipt(commandId) }
  getSourceCandidate(ref: SourceObjectRef) { return this.sourceEvents.getCandidate(ref) }

  /** Trusted adapters preserve unversioned observations without treating them as actionable native versions. */
  async receiveUnverifiedSource(event: ReceiveSourceEvent) {
    await this.ensurePolicy()
    await this.assertHostAdmission()
    const receipt = await this.sourceEvents.receiveUnverified(event)
    if (receipt.status === 'recorded') this.proactiveOptions?.onSourceChanged?.(this.source.sourceInstanceId)
    return receipt
  }

  async acceptSource(command: AcceptSourceRequest): Promise<Receipt> {
    await this.ensurePolicy()
    if (this.processingPaused) throw new CoreError('PROCESSING_PAUSED', 'New work cannot be accepted while processing is paused.')
    if (this.evaluations) throw new CoreError('INTAKE_REQUIRED', 'This source has an Intake Policy; submit candidates through assessSourceBatch.')
    if (!command || Object.keys(command).some(key => !['commandId', 'threadId', 'objectId', 'expectedEventId', 'environmentId', 'target', 'capabilities'].includes(key))) throw new CoreError('INVALID_INPUT', 'Accept a checked source reference, event identity, an optional Environment, execution target and capabilities only.')
    command = { ...command }
    identifier(command.commandId, 'commandId'); identifier(command.threadId, 'threadId'); identifier(command.objectId, 'objectId')
    if (typeof command.expectedEventId !== 'string' || command.expectedEventId.length > 8192) throw new CoreError('INVALID_INPUT', 'A checked current event ID is required.')
    if (command.target !== undefined && !['local-only', 'remote-only', 'auto'].includes(command.target)) {
      throw new CoreError('INVALID_INPUT', 'A Ticket execution target is local-only, remote-only or auto.')
    }
    const capabilities = validateRequiredCapabilities(command.capabilities)
    if (command.environmentId !== undefined) {
      identifier(command.environmentId, 'environmentId')
      const environment = this.environments.find(environment => environment.config.id === command.environmentId)
      if (!environment || !this.execution) throw new CoreError('ENVIRONMENT_DENIED', 'The requested Environment and native runtime must be configured.')
      environment.authorize({ instanceId: this.instanceId, actorId: this.source.actorId })
      if (command.target && (command.target === 'local-only' && environment.kind !== 'local'
        || command.target === 'remote-only' && environment.kind !== 'remote')) {
        throw new CoreError('ENVIRONMENT_DENIED', 'The requested Environment does not match the Ticket execution target.')
      }
    }
    const fingerprint = capabilities.length
      ? `source-accept:v4:${createHash('sha256').update(canonicalJson([this.source.sourceInstanceId, this.source.actorId,
        command.threadId, command.objectId, command.expectedEventId, command.environmentId ?? null, command.target ?? null, capabilities])).digest('hex')}`
      : command.target
        ? `source-accept:v3:${createHash('sha256').update(canonicalJson([this.source.sourceInstanceId, this.source.actorId,
          command.threadId, command.objectId, command.expectedEventId, command.environmentId ?? null, command.target])).digest('hex')}`
        : `source-accept:v2:${createHash('sha256').update(canonicalJson([this.source.sourceInstanceId, this.source.actorId,
          command.threadId, command.objectId, command.expectedEventId, command.environmentId ?? null])).digest('hex')}`
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<CommandRecord>('command', command.commandId)
      if (existing) return this.replay(existing, fingerprint, 'command')
      await this.assertHostAdmissionIn(tx)
      const event = await this.sourceEvents.candidate(tx, command)
      if (!event || event.id !== command.expectedEventId) throw new CoreError('SOURCE_NOT_CURRENT', 'This source reference is deleted, conflicted, unknown or no longer current; no new work is authorized.')
      if (event.source.actorId !== this.source.actorId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source event cannot borrow another actor’s explicit authorization.')
      await this.inputs.assertSourceAcceptance(tx, event, false)
      return this.accept(tx, command.commandId, { id: event.id, instanceId: this.instanceId, source: event.source, eventId: event.objectId,
        threadId: event.threadId, nativeVersion: event.version, text: event.text!,
        ...(command.environmentId ? { environmentId: command.environmentId } : {}), ...(command.target ? { target: command.target } : {}),
        ...(capabilities.length ? { capabilities } : {}),
        ...(command.environmentId ? { targetSource: 'explicit' as const } : command.target ? { targetSource: 'ticket' as const } : {}) }, fingerprint)
    })
  }

  async assessSourceBatch(command: { commandId: string; threadId: string; eventIds: string[] }): Promise<SourceEvaluation> {
    await this.ensurePolicy()
    await this.assertHostAdmission()
    if (!this.evaluations) throw new CoreError('INTAKE_NOT_CONFIGURED', 'Configure an Intake Policy before evaluating source candidates.')
    if (this.processingPaused) throw new CoreError('PROCESSING_PAUSED', 'Source events remain recorded while new evaluations are paused.')
    return this.evaluations.assess(command)
  }

  async listEvaluations(threadId: string) {
    await this.ensurePolicy()
    if (!this.evaluations) throw new CoreError('INTAKE_NOT_CONFIGURED', 'Configure an Intake Policy before querying source evaluations.')
    return this.evaluations.list(threadId)
  }

  dismissEvaluation(command: { commandId: string; evaluationId: string; reason: string }) {
    if (!this.evaluations) throw new CoreError('INTAKE_NOT_CONFIGURED', 'Configure an Intake Policy before dismissing an Eval.')
    if (!command || Object.keys(command).some(key => !['commandId', 'evaluationId', 'reason'].includes(key))) throw new CoreError('INVALID_INPUT', 'Dismissing an Eval accepts commandId, evaluationId and reason only.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor is not authorized to dismiss evaluations.')
    return this.evaluations.dismiss({ ...command, actorId: this.source.actorId })
  }

  async submit(command: SubmitRequest): Promise<Receipt> {
    const submitted = command ? structuredClone(command) : command
    await this.ensurePolicy()
    if (this.processingPaused) throw new CoreError('PROCESSING_PAUSED', 'New work cannot be accepted while processing is paused.')
    command = submitted
    if (!command || typeof command !== 'object' || Array.isArray(command) || Object.keys(command).some(key => !['commandId', 'eventId', 'text', 'mode', 'execution', 'environmentId', 'target', 'capabilities'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Only commandId, eventId, text, mode, execution, environmentId, target and capabilities are accepted from request data.')
    }
    if (this.source.allowedThreadIds !== undefined || this.source.allowedThreadPrefixes !== undefined || this.source.versionOrder !== undefined) throw new CoreError('UNSUPPORTED_CAPABILITY', 'A versioned source must use receiveSource and acceptSource so native scope, conflicts and tombstones remain authoritative.')
    command = { ...command }
    identifier(command.commandId, 'commandId')
    identifier(command.eventId, 'eventId')
    if (typeof command.text !== 'string' || !command.text.trim() || Buffer.byteLength(command.text) > 65536) throw new CoreError('INVALID_INPUT', 'Request text must contain 1 to 65536 bytes.')
    if (command.mode !== undefined && command.mode !== 'explicit' || command.execution !== undefined && command.execution !== 'local') throw new CoreError('UNSUPPORTED_CAPABILITY', 'Only explicit requests in the local environment are enabled.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This desktop actor is not authorized by its source instance.')
    if (command.target !== undefined && !['local-only', 'remote-only', 'auto'].includes(command.target)) {
      throw new CoreError('INVALID_INPUT', 'A Ticket execution target is local-only, remote-only or auto.')
    }
    const capabilities = validateRequiredCapabilities(command.capabilities)
    const source: Source = { kind: this.source.kind ?? 'desktop', sourceInstanceId: this.source.sourceInstanceId, actorId: this.source.actorId }
    const triggerId = JSON.stringify([this.instanceId, source.kind, source.sourceInstanceId, command.eventId, 'created', '1'])
    if (command.environmentId !== undefined) identifier(command.environmentId, 'environmentId')
    if (command.environmentId !== undefined) {
      const environment = this.environments.find(environment => environment.config.id === command.environmentId)
      if (!environment || !this.execution) throw new CoreError('ENVIRONMENT_DENIED', 'The requested Environment and native runtime must be configured.')
      environment.authorize({ instanceId: this.instanceId, actorId: source.actorId })
      if (command.target && (command.target === 'local-only' && environment.kind !== 'local'
        || command.target === 'remote-only' && environment.kind !== 'remote')) {
        throw new CoreError('ENVIRONMENT_DENIED', 'The requested Environment does not match the Ticket execution target.')
      }
    }
    const input = capabilities.length ? ['desktop-submit-v4', source, command.eventId, command.text, 'explicit', 'local',
      command.environmentId ?? null, command.target ?? null, capabilities]
      : command.target ? ['desktop-submit-v3', source, command.eventId, command.text, 'explicit', 'local', command.environmentId ?? null, command.target]
        : command.environmentId === undefined ? ['desktop-submit-v1', source, command.eventId, command.text, 'explicit', 'local']
          : ['desktop-submit-v2', source, command.eventId, command.text, 'explicit', 'local', command.environmentId]
    const fingerprint = `sha256:${capabilities.length ? 'v4' : command.target ? 'v3' : command.environmentId === undefined ? 'v1' : 'v2'}:${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`
    return commandTransaction(this.storage, this.instanceId, async tx => {
      await this.sourceEvents.requireDirectMode(tx)
      const existing = await tx.get<CommandRecord>('command', command.commandId)
      if (existing) return this.replay(existing, fingerprint, 'command')
      await this.assertHostAdmissionIn(tx)
      return this.accept(tx, command.commandId, { id: triggerId, instanceId: this.instanceId, source, eventId: command.eventId, text: command.text,
        ...(command.environmentId ? { environmentId: command.environmentId } : {}), ...(command.target ? { target: command.target } : {}),
        ...(capabilities.length ? { capabilities } : {}),
        ...(command.environmentId ? { targetSource: 'explicit' as const } : command.target ? { targetSource: 'ticket' as const } : {}) }, fingerprint)
    })
  }

  private async createDelegatedWorkItem(brief: import('./work-delegation.js').MainWorkBrief, item: MainWorkItem,
    binding?: import('./work-delegation.js').WorkRouterBinding): Promise<Receipt> {
    await this.ensurePolicy()
    if (this.processingPaused) throw new CoreError('PROCESSING_PAUSED', 'New work cannot be accepted while processing is paused.')
    await this.assertHostAdmission()
    if (!brief.sourceEventId) throw new CoreError('INCOMPLETE_STATE', 'The Main WorkBrief source event is missing.')
    identifier(brief.id, 'workBriefId'); identifier(item.id, 'workItemId'); identifier(brief.sourceEventId, 'sourceEventId')
    if (brief.instanceId !== this.instanceId || item.workBriefId !== brief.id) throw new CoreError('INSTANCE_MISMATCH', 'The delegated item does not belong to this Main WorkBrief.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This desktop actor cannot establish delegated work.')
    const source: Source = { kind: this.source.kind ?? 'desktop', sourceInstanceId: this.source.sourceInstanceId, actorId: this.source.actorId }
    const triggerId = JSON.stringify([this.instanceId, source.kind, source.sourceInstanceId, brief.sourceEventId, item.id, 'main-work-item'])
    const granted = brief.attachments?.filter(attachment => item.attachmentIds?.includes(attachment.id))
    if (brief.attachments?.length && (!item.attachmentIds
      || granted?.length !== item.attachmentIds.length)) throw new CoreError('ATTACHMENT_SCOPE_AMBIGUOUS', 'The work item has no valid attachment grant.')
    const resources = granted?.map(attachment => attachment.asset) ?? brief.resources ?? []
    const images = granted?.flatMap(attachment => attachment.image ? [attachment.image] : []) ?? brief.images ?? []
    const readableResources = granted?.map(attachment => ({ ...attachment.asset, attachmentId: attachment.id })) ?? resources
    const text = `Original Main request:\n${brief.originalUserText}\n\nGoal:\n${item.goal}\n\nConstraints:\n${item.constraints}\n\nAcceptance criteria:\n${item.acceptanceCriteria}`
      + (readableResources.length ? `\n\nAttached resources for this work (read with the bound Environment's read_asset tool; include attachmentId for each admitted resource):\n${JSON.stringify(readableResources)}` : '')
      + (brief.pathGrants?.length ? `\n\nTask path grants outside the default working directory (each operation is separate):\n${JSON.stringify(brief.pathGrants)}` : '')
    if (Buffer.byteLength(text) > 32768) throw new CoreError('INVALID_INPUT', 'This work request is too long with its attached resource references.')
    const deliveryOrigin = brief.sourceHandoffId ? await this.storage.transaction(this.instanceId, async tx => {
      const handoff = await tx.get<MainSourceHandoff>('main-source-handoff', brief.sourceHandoffId!)
      const event = handoff ? await tx.get<SourceEvent>('source-event', handoff.sourceEventId) : undefined
      const policy = handoff ? await tx.get<StoredPolicy>('policy-state', JSON.stringify(['policy-state', handoff.sourceInstanceId])) : undefined
      const scheduled = event?.source.kind === 'schedule'
        ? await authorizedScheduleEvent(tx, event, this.source.actorId, 'main').catch(() => undefined) : undefined
      if (!handoff || handoff.mainId !== brief.mainId || handoff.workBriefId !== brief.id || handoff.state !== 'delegated'
        || !event || !await isCurrentSourceEvent(tx, event) || event.authorId !== handoff.authorId
        || (event.source.kind === 'schedule' ? !scheduled : !policy?.configuration.allowedRequesterIds.includes(requesterForPolicy(event)))) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The delegated Ticket no longer has a current authorized Main source.')
      }
      if (scheduled) return undefined
      return { sourceEventId: event.id, source: event.source, authorId: event.authorId, eventId: event.objectId,
        ...(event.threadId ? { threadId: event.threadId } : {}), nativeVersion: event.version, reference: handoff.reference }
    }) : undefined
    const byRef = brief.isolation?.byRef
    const override = item.ref && byRef && Object.hasOwn(byRef, item.ref) ? byRef[item.ref] : undefined
    const baselineId = override ?? brief.isolation?.baselineId
    const parentId = override ? undefined : brief.environmentId
    const authorize = async (tx: AsyncTx) => {
      if (binding) {
        const state = await tx.get<import('./work-delegation.js').WorkRouterSessionState>('work-router-state', binding.routerSessionId)
        if (!state || state.sessionId !== binding.sessionId || state.generation !== binding.generation || state.pendingHandoffId) {
          throw new CoreError('STALE_ROUTER', 'This Router generation no longer has scheduling authority.')
        }
      }
      await this.sourceEvents.requireDirectMode(tx)
      await this.assertHostAdmissionIn(tx)
      if (await isExecutionPaused(tx, { workBriefId: brief.id, workItemId: item.id })) {
        throw new CoreError('EXECUTION_PAUSED', 'Resume this work before establishing its Ticket.')
      }
      if (brief.workspace) await this.workspaces?.assertCurrentIn(tx, brief.workspace)
      await assertExpectedPairingIn(tx, this.workspaces, brief)
      if (baselineId) await this.worktrees.validateIn(tx, baselineId, parentId)
    }
    let environmentId = brief.environmentId
    if (baselineId) {
      await this.storage.transaction(this.instanceId, authorize)
      environmentId = (await this.worktrees.ensureForItem(baselineId, item.id, parentId)).config.id
    }
    const trigger: Work['trigger'] = { id: triggerId, instanceId: this.instanceId, source, eventId: brief.sourceEventId,
      text, ...(brief.workspace ? { workspace: brief.workspace } : {}),
      ...(environmentId ? { environmentId } : {}), target: brief.target ?? 'local-only',
      ...(brief.workerNode ? { workerNode: brief.workerNode } : {}),
      ...(brief.expectedPairedAt === undefined ? {} : { expectedPairedAt: brief.expectedPairedAt }),
      targetSource: brief.environmentId ? 'explicit' : 'ticket',
      ...(brief.pathGrants?.length ? { pathGrants: structuredClone(brief.pathGrants), pathGrantVersion: 1 } : {}),
      ...(brief.capabilities?.length ? { capabilities: [...brief.capabilities] } : {}),
      ...(images.length ? { nativeImages: images } : {}), ...(deliveryOrigin ? { deliveryOrigin } : {}) }
    const commandId = `main-work-ticket:${brief.id}:${item.id}`
    const fingerprint = `sha256:main-work-item-${brief.attachments ? 'v2' : 'v1'}:${createHash('sha256').update(canonicalJson([
      this.instanceId, source, brief.sourceEventId, item.id, item.goal, item.constraints, item.acceptanceCriteria,
      environmentId ?? null, brief.target ?? 'local-only', brief.capabilities ?? [],
      ...(baselineId ? [{ baselineId }] : []), ...(brief.delivery ? [brief.delivery] : []),
      ...(brief.workerNode ? [{ workerNode: brief.workerNode }] : []),
      deliveryOrigin?.sourceEventId ?? null, ...(brief.workspace ? [brief.workspace] : []), ...(brief.attachments ? [item.attachmentIds, resources, images] : []),
      ...(brief.pathGrants?.length ? [brief.pathGrants] : []),
      ...(brief.expectedPairedAt === undefined ? [] : [{ expectedPairedAt: brief.expectedPairedAt }]),
    ])).digest('hex')}`
    return commandTransaction(this.storage, this.instanceId, async transaction => {
      await authorize(transaction)
      const existing = await transaction.get<CommandRecord>('command', commandId)
      if (existing) return this.replay(existing, fingerprint, 'command')
      if (deliveryOrigin?.source.kind === 'im') {
        const event = await transaction.get<SourceEvent>('source-event', deliveryOrigin.sourceEventId)
        if (!event || !await this.imSourceAuthority?.(transaction, event)) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The messaging conversation was unpaired before the Ticket could be established.')
        }
      }
      return this.accept(transaction, commandId, trigger, fingerprint, { mandateScope: item.goal,
        linkTicket: async (tx, receipt) => {
          await tx.insert('work-ticket', receipt.ticketId, { workBriefId: brief.id, workItemId: item.id, ticketId: receipt.ticketId })
          await tx.insert('work-item-ticket', item.id, { workBriefId: brief.id, workItemId: item.id, ticketId: receipt.ticketId })
        } })
    })
  }

  private async accept(tx: AsyncTx, commandId: string, trigger: Work['trigger'], fingerprint: string,
    options: { strength?: 'explicit' | 'inferred'; policyVersion?: string; mandateScope?: string; proactive?: boolean;
      linkTicket?: (tx: AsyncTx, receipt: Receipt) => Promise<void> } = {}): Promise<Receipt> {
    const triggerId = trigger.id
    const event = await tx.get<EventRecord>('event', triggerId)
    if (event) {
      const receipt = this.replay(event, fingerprint, 'event')
      await tx.insert('command', commandId, { fingerprint, receipt })
      return receipt
    }
    await this.assertHostAdmissionIn(tx)
    const environment = trigger.environmentId ? this.environments.find(candidate => candidate.config.id === trigger.environmentId) : undefined
    const policy = await this.executionPolicy.currentIn(tx)
    const target: ExecutionTarget = trigger.target ?? (environment ? environment.kind === 'remote' ? 'remote-only' : 'local-only'
      : policy.defaultTarget === 'local' ? 'local-only' : policy.defaultTarget)
    const targetSource = trigger.targetSource ?? (environment ? 'explicit' : trigger.target ? 'ticket' : 'default')
    const capabilities = validateRequiredCapabilities(trigger.capabilities)
    const persistedTrigger: Work['trigger'] = { ...trigger, target, targetSource, ...(capabilities.length ? { capabilities } : {}) }
    const environmentKind = target === 'auto' ? 'auto' : target === 'remote-only' ? 'remote' : 'local'
    const ticketId = randomUUID()
    const decisionId = randomUUID()
    const mandateId = randomUUID()
    const work: Work = {
      trigger: persistedTrigger,
      decision: { id: decisionId, instanceId: this.instanceId, triggerId, outcome: 'accept', policyVersion: options.policyVersion ?? 'desktop-explicit-v1' },
      mandate: { id: mandateId, instanceId: this.instanceId, decisionId, scope: options.mandateScope ?? trigger.text, strength: options.strength ?? 'explicit', environment: environmentKind,
        ...(persistedTrigger.capabilities?.length ? { capabilities: [...persistedTrigger.capabilities] } : {}) },
      ticket: { id: ticketId, instanceId: this.instanceId, mandateId, triggerId, state: 'open', directionVersion: 1 },
      intent: { id: randomUUID(), instanceId: this.instanceId, ticketId, state: 'pending', reason: this.execution ? 'router-pending' : 'worker-not-enabled', environment: environmentKind },
    }
    const receipt: Receipt = { instanceId: this.instanceId, ticketId, triggerId, acceptedCommandId: commandId, status: 'pending' }
    await tx.insert('trigger', triggerId, work.trigger)
    await tx.insert('decision', decisionId, work.decision)
    await tx.insert('mandate', mandateId, work.mandate)
    await tx.insert('ticket', ticketId, work.ticket)
    await tx.insert('intent', ticketId, work.intent)
    if (!options.proactive) await this.inputs.subscribe(tx, ticketId, persistedTrigger)
    await tx.insert('event', triggerId, { fingerprint, receipt })
    await tx.insert('command', commandId, { fingerprint, receipt })
    await options.linkTicket?.(tx, receipt)
    await recordWorkCheckpoint(tx, { ticketId, stage: 'plan', eventId: triggerId,
      decision: 'Accept the authorized request and plan its execution.', reason: work.decision.policyVersion })
    if (options.proactive) return receipt
    if (!options.linkTicket && this.sessions) {
      await tx.insert('work-router-binding', ticketId, { ticketId, sessionId: this.sessions.routerSessionId })
    }
    await this.effects.enqueue(tx, { key: ticketId, stream: 'notice', scope: `router:${ticketId}`,
      payload: { type: 'request-accepted', ticketId, triggerId } })
    const deliveryId = `${ticketId}:acknowledgement`
    const delivery = triggerDeliveryTarget(persistedTrigger)
    const destination = { ...delivery.source, eventId: delivery.eventId, ...(delivery.threadId ? { threadId: delivery.threadId } : {}) }
    const effect = await this.effects.enqueue(tx, { key: ticketId, stream: 'outbox', scope: ticketId, payload: {
      purpose: 'acknowledgement', text: 'Request accepted.', ticketId, deliveryId, destination,
    } })
    await this.deliveries.record(tx, { id: deliveryId, ticketId, purpose: 'acknowledgement', text: 'Request accepted.', destination,
      basis: { kind: 'accepted-request', triggerId }, effectId: effect.id, effectGeneration: effect.generation }, effect)
    return receipt
  }

  private replay(record: CommandRecord | EventRecord, fingerprint: string, kind: string): Receipt {
    if (record.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', `The ${kind} ID was already used with different input.`)
    return record.receipt
  }

  async conversation(ticketId: string) {
    return (await this.conversationSnapshot(ticketId)).conversation
  }

  private async conversationSnapshot(ticketId: string, mode: 'normal' | 'health' = 'normal') {
    if (mode === 'normal') await this.ensurePolicy()
    await this.assertTicketReadable(ticketId)
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'No native Session adapter is configured.')
    const { conversation, ticket, deliveries } = await this.execution.conversationSnapshot(ticketId, mode)
    const delivery = await this.storage.transaction(this.instanceId, async tx => ({
      conditions: await this.deliveryState.list(tx, ticketId),
      resultTarget: mode === 'health' ? undefined : await this.deliveryState.target(tx, ticketId, 'result'),
    }))
    return { ticket, deliveries, conversation: { ...conversation, globalPaused: this.processingPaused, policyRevision: this.policyRevision,
      roleConfigRevision: this.roleConfigRevision, deliveryConditions: delivery.conditions,
      resultDeliveryTarget: delivery.resultTarget, deliveryPending: delivery.conditions.some(condition => condition.state === 'open' || condition.state === 'draft') } }
  }

  async retrySetup(command: { commandId: string; ticketId: string }) {
    await this.ensurePolicy()
    if (!this.execution || !this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'A configured authorized native runtime is required.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId'].includes(key))) throw new CoreError('INVALID_INPUT', 'Setup retry accepts commandId and ticketId only.')
    return this.execution.retrySetup(command.commandId, command.ticketId, this.source.actorId)
  }

  listEnvironments() {
    return this.environments.filter(environment => environment.config.instanceId === this.instanceId && environment.config.allowedActorIds.includes(this.source.actorId))
      .map(environment => ({ id: environment.config.id, kind: environment.kind, root: environment.config.root,
        permissions: [...environment.config.permissions],
        ...(environment.kind === 'remote' ? { deviceId: environment.deviceId, deviceIncarnation: environment.deviceIncarnation,
          online: environment.online ?? false } : {}) }))
  }

  /**
   * Reports the native asset combinations this Environment can actually serve. Skills are
   * named as an explicit gap because the installed harness exposes no public discovery seam.
   */
  async getEnvironmentCapabilities(environmentId: string): Promise<EnvironmentAssetCapabilities> {
    await this.ensurePolicy()
    identifier(environmentId, 'environmentId')
    const environment = this.environments.find(candidate => candidate.config.id === environmentId
      && candidate.config.instanceId === this.instanceId && candidate.config.allowedActorIds.includes(this.source.actorId))
    if (!environment) throw new CoreError('ENVIRONMENT_DENIED', 'This Environment is not configured and authorized for this actor.')
    if (!environment.assetCapabilities) {
      return unsupportedAssetCapabilities([environment.kind === 'local' ? 'local-asset-store-unconfigured' : 'device-asset-store-unconfigured'])
    }
    return environment.assetCapabilities({ instanceId: this.instanceId, actorId: this.source.actorId })
  }

  /**
   * Re-reads a retained asset through its original Environment identity. A disconnected device
   * is contacted again by its stable reference; a changed root or incarnation is a stale
   * reference, never a same-named Host substitute.
   */
  async readEnvironmentAsset(request: { environmentId: string; reference: EnvironmentAssetReference; offset?: number; maxBytes?: number }) {
    await this.ensurePolicy()
    if (!request || Object.keys(request).some(key => !['environmentId', 'reference', 'offset', 'maxBytes'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'An asset read accepts environmentId, reference, offset and maxBytes only.')
    }
    identifier(request.environmentId, 'environmentId')
    assertReferenceShape(request.reference)
    const environment = this.environments.find(candidate => candidate.config.id === request.environmentId
      && candidate.config.instanceId === this.instanceId && candidate.config.allowedActorIds.includes(this.source.actorId))
    if (!environment) throw new CoreError('ENVIRONMENT_DENIED', 'This Environment is not configured and authorized for this actor.')
    if (request.reference.environmentId !== environment.config.id || request.reference.environmentKind !== environment.kind) {
      throw new CoreError('REFERENCE_STALE', 'The reference belongs to a different Execution Environment.')
    }
    const identity = { instanceId: this.instanceId, actorId: this.source.actorId }
    const bound = await environment.prepare(identity)
    const capabilities = await this.getEnvironmentCapabilities(request.environmentId)
    const gaps = request.reference.kind === 'attachment' && !capabilities.attachments.supported ? capabilities.attachments.gaps
      : request.reference.kind === 'spill' && !capabilities.spill.supported ? capabilities.spill.gaps
        : request.reference.kind === 'skill' && !capabilities.skills.supported ? capabilities.skills.gaps : []
    if (gaps.length) throw new UnsupportedEnvironmentCombination(`This Environment cannot serve a ${request.reference.kind} reference.`, gaps)
    if (!bound.readAsset) throw new CoreError('ENVIRONMENT_UNSUPPORTED', 'This Environment implements no public asset read seam.')
    return bound.readAsset(request.reference, {
      ...(request.offset === undefined ? {} : { offset: request.offset }),
      ...(request.maxBytes === undefined ? {} : { maxBytes: request.maxBytes }),
    })
  }

  /** Durably saves exact attachment bytes into one authorized Environment. */
  async saveEnvironmentAttachment(command: { commandId: string; environmentId: string; name: string; data: string; encoding?: 'utf8' | 'base64'; mediaType?: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'environmentId', 'name', 'data', 'encoding', 'mediaType'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'An attachment save accepts commandId, environmentId, name, data, encoding and mediaType only.')
    }
    identifier(command.commandId, 'commandId')
    identifier(command.environmentId, 'environmentId')
    if (command.encoding !== undefined && command.encoding !== 'utf8' && command.encoding !== 'base64') {
      throw new CoreError('INVALID_INPUT', 'Attachment encoding is utf8 or base64.')
    }
    if (typeof command.data !== 'string') throw new CoreError('INVALID_INPUT', 'Attachment data must be text.')
    const data = attachmentBytes(command.data, command.encoding)
    const environment = this.environments.find(candidate => candidate.config.id === command.environmentId
      && candidate.config.instanceId === this.instanceId && candidate.config.allowedActorIds.includes(this.source.actorId))
    if (!environment) throw new CoreError('ENVIRONMENT_DENIED', 'This Environment is not configured and authorized for this actor.')
    environment.authorize({ instanceId: this.instanceId, actorId: this.source.actorId })
    const fingerprint = createHash('sha256').update(canonicalJson(['environment-attachment-v1', this.instanceId,
      this.source.sourceInstanceId, this.source.actorId, command.environmentId, command.name, data.toString('base64'),
      command.mediaType ?? null])).digest('hex')
    const key = this.commandKey(command.commandId)
    const prior = await this.storage.transaction(this.instanceId, transaction =>
      transaction.get<{ fingerprint: string; reference: EnvironmentAssetReference }>('work-command', key))
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The attachment command was reused with different input.')
      return prior.reference
    }
    const bound = await environment.prepare({ instanceId: this.instanceId, actorId: this.source.actorId })
    if (!bound.saveAttachment) throw new CoreError('ENVIRONMENT_UNSUPPORTED', 'This Environment implements no public attachment write seam.')
    const reference = await bound.saveAttachment({ name: command.name, data,
      ...(command.mediaType ? { mediaType: command.mediaType } : {}) })
    return commandTransaction(this.storage, this.instanceId, async transaction => {
      const current = await transaction.get<{ fingerprint: string; reference: EnvironmentAssetReference }>('work-command', key)
      if (current) {
        if (current.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The attachment command was reused with different input.')
        return current.reference
      }
      await transaction.insert('work-command', key, { fingerprint, reference })
      return reference
    })
  }

  getExecutionPolicy() {
    return this.executionPolicy.get()
  }

  async getExecutionPreview() {
    const policy = await this.executionPolicy.get()
    return selectExecutionTarget({ ticketId: 'execution-preview', instanceId: this.instanceId, actorId: this.source.actorId,
      hostId: this.host.hostId, environments: this.environments, policy, ticketTarget: 'auto',
      hostCapabilities: this.hostCapabilities, source: 'default' })
  }

  async updateExecutionPolicy(command: { commandId: string; expectedRevision: number; policy: Partial<ExecutionPolicyConfig> }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'expectedRevision', 'policy'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'An execution policy update accepts commandId, expectedRevision and policy only.')
    }
    identifier(command.commandId, 'commandId')
    if (!command.policy || typeof command.policy !== 'object' || Array.isArray(command.policy)) {
      throw new CoreError('INVALID_INPUT', 'An execution policy update needs an explicit policy object.')
    }
    if (!this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot change the execution policy.')
    }
    if (command.policy.preferredEnvironmentId !== undefined && command.policy.preferredEnvironmentId !== null) {
      const preferred = this.environments.find(environment => environment.config.id === command.policy.preferredEnvironmentId
        && environment.config.instanceId === this.instanceId && environment.config.allowedActorIds.includes(this.source.actorId))
      if (!preferred) throw new CoreError('ENVIRONMENT_DENIED', 'The preferred Environment is not configured and authorized for this actor.')
    }
    const key = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['execution-policy-update', this.instanceId,
      command.expectedRevision, command.policy])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async transaction => {
      const prior = await transaction.get<{ fingerprint: string; policy: ExecutionPolicyView }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The execution policy command was reused with different input.')
        return prior.policy
      }
      const policy = await this.executionPolicy.write(transaction, command.expectedRevision, command.policy)
      await transaction.insert('work-command', key, { fingerprint, policy })
      return policy
    })
  }

  getExecutionSelection(ticketId: string) {
    identifier(ticketId, 'ticketId')
    return this.storage.transaction(this.instanceId, async transaction => {
      const trigger = await this.triggerFor(transaction, ticketId)
      if (trigger.source.sourceInstanceId !== this.sourceEvents.sourceInstanceId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The execution selection belongs to a different source instance.')
      }
      return loadExecutionSelection(transaction, ticketId)
    })
  }

  getCapabilityLocations() {
    if (!this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot inspect capability locations.')
    }
    return capabilityLocations(this.hostCapabilities)
  }

  async getCapabilityPlan(ticketId: string): Promise<CapabilityPlanView> {
    identifier(ticketId, 'ticketId')
    await this.storage.transaction(this.instanceId, async transaction => {
      const trigger = await this.triggerFor(transaction, ticketId)
      if (trigger.source.sourceInstanceId !== this.sourceEvents.sourceInstanceId
        || trigger.source.actorId !== this.source.actorId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The capability plan belongs to a different source instance or actor.')
      }
    })
    return (await this.conversation(ticketId)).capabilityPlan
  }

  private async handoffLocationsIn(tx: AsyncTx, ticketId: string, source: EnvironmentLocation, target: EnvironmentLocation,
    expected?: { sourcePairedAt?: number; targetPairedAt?: number; preparedAt?: number; requestedAt?: number }) {
    const trigger = await this.triggerFor(tx, ticketId)
    const assignment = await tx.get<Assignment>('assignment', ticketId)
    if (!assignment || assignment.ticketId !== ticketId || !sameHandoffLocation(assignment.environment, source)
      || trigger.source.sourceInstanceId !== this.source.sourceInstanceId || trigger.source.actorId !== this.source.actorId
      || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('HANDOFF_STALE', 'The original work location or its authorization changed.')
    }
    await assertExpectedPairingIn(tx, this.workspaces, trigger, assignment)
    if (trigger.workspace) {
      if (!this.workspaces) throw new CoreError('ENVIRONMENT_DENIED', 'Project authorization is unavailable.')
      await this.workspaces.assertCurrentIn(tx, trigger.workspace)
    }
    const pairingAt = async (location: EnvironmentLocation, pairedAt?: number) => {
      const environment = this.environments.find(item => item.config.id === location.id)
      if (!environment || !sameEnvironment(location, environment) || !environment.config.permissions.includes('read')) {
        throw new CoreError('ENVIRONMENT_DENIED', 'The handoff device or work directory changed.')
      }
      environment.authorize({ instanceId: this.instanceId, actorId: this.source.actorId })
      if (location.kind === 'local') {
        if (this.workspaces && !await handoffDirectoryIn(tx, location)) {
          throw new CoreError('ENVIRONMENT_DENIED', 'The handoff directory is no longer registered.')
        }
        return
      }
      const pairing = await handoffPairingIn(tx, location, this.source.actorId, environment.config.permissions)
      if (!this.workspaces && !pairing && pairedAt === undefined) return
      const at = expected?.preparedAt ?? expected?.requestedAt
      if (!pairing || pairedAt !== undefined && pairedAt !== pairing.pairedAt || at !== undefined && pairing.pairedAt > at
        || location === source && assignment.createdAt !== undefined && pairing.pairedAt > assignment.createdAt) {
        throw new CoreError('ENVIRONMENT_CHANGED', 'The authorized handoff device was removed or paired again.')
      }
      return pairing.pairedAt
    }
    const sourcePairedAt = await pairingAt(source, expected?.sourcePairedAt)
    const targetPairedAt = await pairingAt(target, expected?.targetPairedAt)
    return { ...(sourcePairedAt === undefined ? {} : { sourcePairedAt }), ...(targetPairedAt === undefined ? {} : { targetPairedAt }) }
  }

  private async checkHandoffCopyIn(tx: AsyncTx, ticketId: string, previous: HandoffCopyView | undefined,
    handoff?: EnvironmentHandoffView) {
    const active = await loadEnvironmentHandoff(tx, ticketId)
    if (handoff ? !active || active.id !== handoff.id || !isEnvironmentHandoffActive(active) || active.copyId !== previous?.id
      : active && isEnvironmentHandoffActive(active)) {
      throw new CoreError('HANDOFF_STALE', 'The work copy is bound to another handoff.')
    }
    const current = await loadHandoffCopy(tx, ticketId)
    if (current?.id !== previous?.id || current?.status !== previous?.status || current?.preparedAt !== previous?.preparedAt
      || current?.verifiedAt !== previous?.verifiedAt || current?.patch.sha256 !== previous?.patch.sha256) {
      throw new CoreError('HANDOFF_STALE', 'The selected work copy changed during inspection.')
    }
  }

  async workerNodeCommand(endpoint: keyof typeof workerNodeFields, request: Record<string, unknown>): Promise<unknown> {
    this.assertAuthoringActor()
    if (!this.source.allowedActorIds.includes(this.source.actorId) || this.source.sourceInstanceId !== 'product-desktop') {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Worker nodes require the authorized desktop actor.')
    }
    await this.assertProductAdmission()
    const receipt = await this.workerNodes.dispatch(endpoint, request)
    if (endpoint === 'worker-node-register' || request.action === 'remove') this.stopRetiredWorkerNodes()
    return receipt
  }

  stopRetiredWorkerNodes() {
    // Registration changes commit first. An unreachable device cannot delay withdrawal of the grant.
    void this.execution?.stopRetiredNodes().catch(() => { /* Reconcile persisted retirements on startup. */ })
  }

  async worktreeCommand(endpoint: WorktreeEndpoint, request: Record<string, unknown>) {
    await this.assertProductAdmission()
    return this.worktrees.dispatch(endpoint, request)
  }

  async integrationCommand(endpoint: IntegrationEndpoint | VerificationEndpoint, request: Record<string, unknown>) {
    await this.assertProductAdmission()
    const access: IntegrationAccess = {
      storage: this.storage, instanceId: this.instanceId, actor: this.source, sessions: this.sessions,
      worktrees: this.worktrees, environments: this.environments, roles: () => this.getRoleConfig(), deliveries: this.deliveries,
      authorize: async (tx, brief) => {
        await this.assertHostAdmissionIn(tx)
        if (brief.workspace) await this.workspaces?.assertCurrentIn(tx, brief.workspace)
        if (this.processingPaused || await isExecutionPaused(tx, { workBriefId: brief.id })) {
          throw new CoreError('EXECUTION_PAUSED', 'Resume this work before integrating results.')
        }
      },
      repair: (commandId, brief, conversationId, text) => this.sendMainMessage({ instanceId: this.instanceId,
        conversationId, commandId, text, ...(brief.environmentId ? { environmentId: brief.environmentId } : {}) }),
    }
    const result = Object.hasOwn(verificationFields, endpoint)
      ? await dispatchVerification(access, endpoint as VerificationEndpoint, request)
      : await dispatchIntegration(access, endpoint as IntegrationEndpoint, request)
    if (endpoint === 'work-joint-release') this.effects.wake()
    return result
  }

  async prepareHandoffCopy(command: { commandId: string; ticketId: string; targetEnvironmentId: string;
    expectedGeneration?: string }, review?: MigrationReview): Promise<HandoffCopyView> {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'targetEnvironmentId',
      'expectedGeneration'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Preparing a work copy accepts only its exact Ticket, target and generation.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.targetEnvironmentId, 'targetEnvironmentId')
    if (command.expectedGeneration !== undefined) identifier(command.expectedGeneration, 'expectedGeneration')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot prepare a work copy.')
    const key = this.commandKey(command.commandId)
    const fingerprint = handoffFingerprint(['prepare-handoff-copy', this.instanceId,
      command.ticketId, command.targetEnvironmentId], command.expectedGeneration, review)
    const initial = await this.storage.transaction(this.instanceId, async transaction => ({
      ticket: await transaction.get<Work['ticket']>('ticket', command.ticketId),
      assignment: await transaction.get<{ id: string; generation: string; state: string;
        environment?: EnvironmentLocation }>('assignment', command.ticketId),
      trigger: await this.triggerFor(transaction, command.ticketId),
      prior: await transaction.get<{ fingerprint: string; record: HandoffCopyView }>('work-command', key),
      copy: await loadHandoffCopy(transaction, command.ticketId),
    }))
    if (initial.prior) {
      if (initial.prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The work-copy command was reused for different input.')
      if (review) await this.storage.transaction(this.instanceId, tx => review.checkIn(tx, true))
      return initial.prior.record
    }
    if (command.expectedGeneration !== undefined && (!initial.assignment
      || initial.assignment.state === 'ended' || initial.assignment.generation !== command.expectedGeneration)) {
      throw new CoreError('HANDOFF_STALE', 'The work generation changed before the handoff copy was prepared.')
    }
    if (!initial.ticket || initial.ticket.state !== 'open') throw new CoreError('NOT_FOUND', 'The Ticket is not open.')
    if (initial.trigger.source.sourceInstanceId !== this.sourceEvents.sourceInstanceId || initial.trigger.source.actorId !== this.source.actorId) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the original source actor may prepare this work copy.')
    }
    const assignment = initial.assignment
    if (!assignment?.environment) throw new CoreError('ENVIRONMENT_NOT_BOUND', 'The Ticket has no fixed source Environment to inspect.')
    const source = this.environments.find(environment => environment.config.id === assignment.environment!.id)
    const target = this.environments.find(environment => environment.config.id === command.targetEnvironmentId)
    if (!source || !target) throw new CoreError('ENVIRONMENT_DENIED', 'The source or target Environment is not configured.')
    if (source.config.id === target.config.id) throw new CoreError('ENVIRONMENT_DENIED', 'A work copy needs a different target Environment.')
    const pairing = await this.storage.transaction(this.instanceId, async tx => {
      await review?.checkIn(tx)
      await this.checkHandoffCopyIn(tx, command.ticketId, initial.copy)
      return this.handoffLocationsIn(tx, command.ticketId, assignment.environment!, environmentLocation(target))
    })
    const identity = { instanceId: this.instanceId, actorId: this.source.actorId }
    source.authorize(identity); target.authorize(identity)
    const blockers: WorkCopyBlocker[] = []
    let sourceProbe: EnvironmentProbe | undefined
    let targetProbe: EnvironmentProbe | undefined
    try { sourceProbe = source.probe ? await source.probe(identity) : undefined }
    catch (error) { blockers.push(...workCopyBlockers(error)) }
    try { targetProbe = target.probe ? await target.probe(identity) : undefined }
    catch (error) { blockers.push(...workCopyBlockers(error)) }
    const sourceLocation: EnvironmentLocation = { ...assignment.environment,
      ...(sourceProbe && !assignment.environment.version ? { version: sourceProbe.version } : {}),
      ...(sourceProbe && !assignment.environment.fingerprint ? { fingerprint: sourceProbe.fingerprint } : {}) }
    const targetCheck = await this.handoffTarget({ ticketId: command.ticketId,
      targetEnvironmentId: command.targetEnvironmentId, trigger: initial.trigger, target })
    blockers.push(...targetCheck.blockers)
    const targetLocation: EnvironmentLocation = { ...targetCheck.target,
      ...(targetProbe ? { version: targetProbe.version, fingerprint: targetProbe.fingerprint } : {}) }
    let sourceSnapshot: WorkCopySnapshot | undefined
    let targetSnapshot: WorkCopySnapshot | undefined
    const sourceInspection = await inspectEnvironmentWorkCopy(source, identity)
    if (sourceInspection.snapshot) sourceSnapshot = sourceInspection.snapshot
    else blockers.push(sourceInspection.blocker!)
    const targetInspection = await inspectEnvironmentWorkCopy(target, identity)
    if (targetInspection.snapshot) targetSnapshot = targetInspection.snapshot
    else blockers.push(targetInspection.blocker!)
    let comparison: WorkCopyComparison | undefined
    if (sourceSnapshot && targetSnapshot) {
      comparison = compareWorkCopy(sourceSnapshot, targetSnapshot, 'prepare')
      blockers.push(...comparison.blockers)
    }
    const unique = uniqueBlockers(blockers)
    const record: HandoffCopyView = {
      id: randomUUID(), instanceId: this.instanceId, ticketId: command.ticketId, assignmentId: assignment.id,
      source: sourceLocation, target: targetLocation, ...pairing,
      baseCommit: sourceSnapshot?.git.commit ?? '', ...(sourceSnapshot?.git.branch ? { branch: sourceSnapshot.git.branch } : {}),
      files: comparison?.filesToCopy ?? sourceSnapshot?.changes ?? [], patch: sourceSnapshot?.patch ?? { bytes: 0, sha256: '' },
      totalBytes: comparison?.totalBytes ?? sourceSnapshot?.totalBytes ?? 0,
      status: unique.length || !sourceSnapshot || !targetSnapshot || comparison?.status === 'handoff-blocked' ? 'handoff-blocked' : 'prepared',
      blockers: unique, preparedAt: Date.now(),
    }
    return commandTransaction(this.storage, this.instanceId, async transaction => {
      const prior = await transaction.get<{ fingerprint: string; record: HandoffCopyView }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The work-copy command was reused for different input.')
        await review?.checkIn(transaction, true)
        return prior.record
      }
      await review?.checkIn(transaction)
      const current = await transaction.get<Assignment>('assignment', command.ticketId)
      if (current?.id !== assignment.id || current.state === 'ended' || current.generation !== assignment.generation) {
        throw new CoreError('HANDOFF_STALE', 'The work generation changed before the work copy was saved.')
      }
      await this.checkHandoffCopyIn(transaction, command.ticketId, initial.copy)
      await this.handoffLocationsIn(transaction, command.ticketId, record.source, record.target, record)
      await saveHandoffCopy(transaction, record)
      await transaction.insert('work-command', key, { fingerprint, record })
      return record
    })
  }

  async verifyHandoffCopy(command: { commandId: string; ticketId: string; expectedGeneration?: string },
    review?: MigrationReview, handoff?: EnvironmentHandoffView): Promise<HandoffCopyView> {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'expectedGeneration'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Verifying a work copy accepts only its exact Ticket and generation.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (command.expectedGeneration !== undefined) identifier(command.expectedGeneration, 'expectedGeneration')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot verify a work copy.')
    const key = this.commandKey(command.commandId)
    const fingerprint = handoffFingerprint(['verify-handoff-copy', this.instanceId, command.ticketId], command.expectedGeneration, review)
    const replayIn = async (transaction: AsyncTx) => {
      // A new recovery attempt must inspect the copy again, even after a crash just before the switch.
      if (handoff) return
      const prior = await transaction.get<{ fingerprint: string; recordId: string; record?: HandoffCopyView }>(
        'work-command', key)
      if (!prior) return
      if (prior.fingerprint !== fingerprint) {
        throw new CoreError('IDENTITY_CONFLICT', 'The work-copy verification command was reused for different input.')
      }
      await review?.checkIn(transaction, true)
      const replay = prior.record ?? (prior.recordId
        ? await loadHandoffCopyById(transaction, command.ticketId, prior.recordId) : undefined)
      if (!replay) throw new CoreError('COMMIT_UNKNOWN', 'The original work-copy verification is unavailable.')
      return replay
    }
    const initial = await this.storage.transaction(this.instanceId, async transaction => {
      const replay = await replayIn(transaction)
      if (replay) return { replay }
      await review?.checkIn(transaction)
      const current = await loadHandoffCopy(transaction, command.ticketId)
      if (!current) throw new CoreError('NOT_FOUND', 'Prepare a work copy before verifying it.')
      await this.checkHandoffCopyIn(transaction, command.ticketId, current, handoff)
      await this.handoffLocationsIn(transaction, command.ticketId, current.source, current.target, current)
      const assignment = await transaction.get<Assignment>('assignment', command.ticketId)
      return { record: current, assignment }
    })
    if (initial.replay) return initial.replay
    const { record, assignment } = initial
    if (!assignment || command.expectedGeneration !== undefined
      && (assignment.generation !== command.expectedGeneration || assignment.state === 'ended')) {
      throw new CoreError('HANDOFF_STALE', 'The work generation changed before the handoff copy was verified.')
    }
    const source = this.environments.find(environment => environment.config.id === record.source.id)
    const target = this.environments.find(environment => environment.config.id === record.target.id)
    if (!source || !target) throw new CoreError('ENVIRONMENT_DENIED', 'The prepared source or target Environment is no longer configured.')
    const identity = { instanceId: this.instanceId, actorId: this.source.actorId }
    source.authorize(identity); target.authorize(identity)
    const blockers: WorkCopyBlocker[] = []
    if (assignment.id !== record.assignmentId) {
      blockers.push({ code: 'assignment-changed', message: 'The Ticket Assignment changed after preparation.' })
    }
    if (!sameEnvironment(record.source, source)) {
      blockers.push({ code: 'source-environment-changed', message: 'The source Environment identity changed after preparation.' })
    }
    if (!sameEnvironment(record.target, target)) {
      blockers.push({ code: 'target-environment-changed', message: 'The target Environment identity changed after preparation.' })
    }
    let sourceProbe: EnvironmentProbe | undefined
    let targetProbe: EnvironmentProbe | undefined
    try { sourceProbe = source.probe ? await source.probe(identity) : undefined }
    catch (error) { blockers.push(...workCopyBlockers(error)) }
    try { targetProbe = target.probe ? await target.probe(identity) : undefined }
    catch (error) { blockers.push(...workCopyBlockers(error)) }
    if (sourceProbe && record.source.version && sourceProbe.version !== record.source.version
      || sourceProbe && record.source.fingerprint && sourceProbe.fingerprint !== record.source.fingerprint) {
      blockers.push({ code: 'source-environment-changed', message: 'The source Environment version or fingerprint changed after preparation.' })
    }
    if (targetProbe && record.target.version && targetProbe.version !== record.target.version
      || targetProbe && record.target.fingerprint && targetProbe.fingerprint !== record.target.fingerprint) {
      blockers.push({ code: 'target-environment-changed', message: 'The target Environment version or fingerprint changed after preparation.' })
    }
    let sourceSnapshot: WorkCopySnapshot | undefined
    let targetSnapshot: WorkCopySnapshot | undefined
    const sourceInspection = await inspectEnvironmentWorkCopy(source, identity)
    if (sourceInspection.snapshot) sourceSnapshot = sourceInspection.snapshot
    else blockers.push(sourceInspection.blocker!)
    const targetInspection = await inspectEnvironmentWorkCopy(target, identity)
    if (targetInspection.snapshot) targetSnapshot = targetInspection.snapshot
    else blockers.push(targetInspection.blocker!)
    if (!sourceSnapshot || sourceSnapshot.git.commit !== record.baseCommit || sourceSnapshot.patch.sha256 !== record.patch.sha256
      || !sameWorkCopyFiles(sourceSnapshot.changes, record.files)) {
      blockers.push({ code: 'source-changed', message: 'The source work copy changed after preparation.' })
    }
    if (sourceSnapshot && targetSnapshot) {
      const comparison = compareWorkCopy(sourceSnapshot, targetSnapshot, 'verify')
      blockers.push(...comparison.blockers)
    }
    const unique = uniqueBlockers(blockers)
    const { verifiedAt: _verifiedAt, ...prepared } = record
    const next: HandoffCopyView = { ...prepared, status: unique.length || !sourceSnapshot || !targetSnapshot ? 'handoff-blocked' : 'verified',
      blockers: unique, ...(unique.length || !sourceSnapshot || !targetSnapshot ? {} : { verifiedAt: Date.now() }) }
    return commandTransaction(this.storage, this.instanceId, async transaction => {
      const replay = await replayIn(transaction)
      if (replay) return replay
      await review?.checkIn(transaction)
      await this.checkHandoffCopyIn(transaction, command.ticketId, record, handoff)
      const current = await transaction.get<Assignment>('assignment', command.ticketId)
      if (current?.id !== assignment.id || current.state === 'ended' || current.generation !== assignment.generation) {
        throw new CoreError('HANDOFF_STALE', 'The work generation changed before the work copy was verified.')
      }
      if (handoff) await this.authorizeHandoffIn(transaction, handoff)
      await this.handoffLocationsIn(transaction, command.ticketId, record.source, record.target, record)
      await saveHandoffCopy(transaction, next)
      if (!handoff) await transaction.insert('work-command', key, { fingerprint, recordId: next.id, record: next })
      return next
    })
  }

  async getHandoffCopy(ticketId: string): Promise<HandoffCopyView | undefined> {
    identifier(ticketId, 'ticketId')
    return this.storage.transaction(this.instanceId, async transaction => {
      const trigger = await this.triggerFor(transaction, ticketId)
      if (trigger.source.sourceInstanceId !== this.sourceEvents.sourceInstanceId || trigger.source.actorId !== this.source.actorId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The work copy belongs to a different source instance or actor.')
      }
      return loadHandoffCopy(transaction, ticketId)
    })
  }

  async requestHandoff(command: { commandId: string; ticketId: string; targetEnvironmentId: string; reason: string;
    expectedGeneration?: string }, review?: MigrationReview): Promise<EnvironmentHandoffView> {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'targetEnvironmentId', 'reason',
      'expectedGeneration'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A handoff accepts only its exact Ticket, target, generation and reason.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.targetEnvironmentId, 'targetEnvironmentId')
    if (command.expectedGeneration !== undefined) identifier(command.expectedGeneration, 'expectedGeneration')
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2048) throw new CoreError('INVALID_INPUT', 'A handoff needs a bounded reason.')
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'A handoff requires a configured native runtime.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot hand off work.')
    const key = this.commandKey(command.commandId)
    const fingerprint = handoffFingerprint(['request-handoff', this.instanceId, command.ticketId,
      command.targetEnvironmentId, command.reason], command.expectedGeneration, review)
    const initial = await this.storage.transaction(this.instanceId, async transaction => ({
      ticket: await transaction.get<Work['ticket']>('ticket', command.ticketId),
      assignment: await transaction.get<{ id: string; generation: string; state: string;
        environment?: EnvironmentLocation }>('assignment', command.ticketId),
      trigger: await this.triggerFor(transaction, command.ticketId),
      prior: await transaction.get<{ fingerprint: string; record: EnvironmentHandoffView }>('work-command', key),
      copy: await loadHandoffCopy(transaction, command.ticketId),
    }))
    if (initial.prior) {
      if (initial.prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The handoff command was reused for different input.')
      if (review) await this.storage.transaction(this.instanceId, tx => review.checkIn(tx, true))
      return initial.prior.record
    }
    if (command.expectedGeneration !== undefined && (!initial.assignment
      || initial.assignment.state === 'ended' || initial.assignment.generation !== command.expectedGeneration)) {
      throw new CoreError('HANDOFF_STALE', 'The work generation changed before the handoff was requested.')
    }
    if (this.processingPaused) throw new CoreError('PROCESSING_PAUSED', 'A handoff cannot start while processing is paused.')
    if (!initial.ticket || initial.ticket.state !== 'open') throw new CoreError('NOT_FOUND', 'The Ticket is not open.')
    if (initial.trigger.source.sourceInstanceId !== this.sourceEvents.sourceInstanceId || initial.trigger.source.actorId !== this.source.actorId) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the original source actor may request this handoff.')
    }
    if (!initial.assignment?.environment) throw new CoreError('ENVIRONMENT_NOT_BOUND', 'The Ticket has no fixed source Environment.')
    const source = this.environments.find(environment => environment.config.id === initial.assignment!.environment!.id)
    const target = this.environments.find(environment => environment.config.id === command.targetEnvironmentId)
    if (!source || !target) throw new CoreError('ENVIRONMENT_DENIED', 'The source or target Environment is not configured.')
    const { copy } = initial
    const pairing = await this.storage.transaction(this.instanceId, async tx => {
      await review?.checkIn(tx)
      await this.checkHandoffCopyIn(tx, command.ticketId, copy)
      return this.handoffLocationsIn(tx, command.ticketId, initial.assignment!.environment!, environmentLocation(target), copy)
    })
    const identity = { instanceId: this.instanceId, actorId: this.source.actorId }
    source.authorize(identity); target.authorize(identity)
    let sourceProbe: EnvironmentProbe | undefined
    try { sourceProbe = source.probe ? await source.probe(identity) : undefined } catch { sourceProbe = undefined }
    const targetCheck = await this.handoffTarget({ ticketId: command.ticketId, targetEnvironmentId: command.targetEnvironmentId,
      trigger: initial.trigger, target })
    const sourceLocation: EnvironmentLocation = { ...initial.assignment.environment,
      ...(sourceProbe && !initial.assignment.environment.version ? { version: sourceProbe.version } : {}),
      ...(sourceProbe && !initial.assignment.environment.fingerprint ? { fingerprint: sourceProbe.fingerprint } : {}) }
    return this.execution.requestEnvironmentHandoff({ ticketId: command.ticketId, source: sourceLocation,
      target: targetCheck.target, ...pairing, ...(copy ? { copy } : {}), ...(targetCheck.blockers.length ? { targetBlockers: targetCheck.blockers } : {}),
      beforeRequest: async tx => {
        await review?.checkIn(tx)
        await this.checkHandoffCopyIn(tx, command.ticketId, copy)
        await this.handoffLocationsIn(tx, command.ticketId, sourceLocation, targetCheck.target, pairing)
      },
      revalidate: record => this.revalidateHandoffRecord(record),
      authorize: (tx, record) => this.authorizeHandoffIn(tx, record),
      command: { key, fingerprint, ...(review ? { review: review.address } : {}) },
      expectedGeneration: initial.assignment.generation, directionVersion: initial.ticket.directionVersion ?? 1,
      actorId: this.source.actorId, reason: command.reason })
  }

  private async handoffTarget(request: { ticketId: string; targetEnvironmentId: string; trigger: Work['trigger'];
    target: ExecutionEnvironment; actorId?: string }) {
    const { ticketId, targetEnvironmentId, trigger, target, actorId = this.source.actorId } = request
    if (trigger.target && !targetMatches(target.kind, trigger.target)) {
      return { target: environmentLocation(target), blockers: [{ code: 'target-ineligible',
        message: `The ${target.kind} Environment is excluded by the Ticket execution target ${trigger.target}.` }] }
    }
    const policy = await this.executionPolicy.get()
    const selection = await selectExecutionTarget({ ticketId, instanceId: this.instanceId,
      actorId, hostId: this.host.hostId, environments: this.environments, policy,
      ...(trigger.target ? { ticketTarget: trigger.target } : {}),
      explicitEnvironmentId: targetEnvironmentId, source: 'explicit',
      ...(trigger.capabilities?.length ? { requiredCapabilities: trigger.capabilities } : {}),
      hostCapabilities: this.hostCapabilities })
    if (selection.status !== 'selected' || !selection.selected) {
      return { target: environmentLocation(target), blockers: [{ code: 'target-ineligible',
        message: selection.reason ?? 'The target Environment is not eligible for this Ticket.' }] }
    }
    return { target: structuredClone(selection.selected), blockers: [] as HandoffBlocker[] }
  }

  private async authorizeHandoffIn(tx: AsyncTx, record: EnvironmentHandoffView) {
    const { ticketId, source, target, requestedBy, command } = record
    if (this.processingPaused || requestedBy !== this.source.actorId || record.instanceId !== this.instanceId) {
      throw new CoreError('HANDOFF_STALE', 'The Host can no longer continue this handoff.')
    }
    if (command?.review) {
      const { conversationId, mainId, workItemId, clientId } = command.review
      await navigationScope(tx, requestedBy, clientId, true)
      const { binding } = await this.conversationIndexIn(tx, conversationId)
      const link = await tx.get<{ workBriefId: string; workItemId?: string; ticketId?: string }>('work-ticket', ticketId)
      const brief = link && await tx.get<MainWorkBrief>('work-brief', link.workBriefId)
      if (!link || (link.workItemId ?? link.workBriefId) !== workItemId || link.ticketId !== undefined && link.ticketId !== ticketId
        || binding.mainId !== mainId || brief?.mainId !== mainId || brief.instanceId !== tx.instanceId) {
        throw new CoreError('HANDOFF_STALE', 'The work no longer belongs to the selected conversation.')
      }
    }
    await this.handoffLocationsIn(tx, ticketId, source, target, record)
    const trigger = await this.triggerFor(tx, ticketId)
    const policy = await this.executionPolicy.currentIn(tx)
    const destination = this.environments.find(environment => environment.config.id === target.id)
    if (!destination || trigger.target && !targetMatches(target.kind, trigger.target)
      || policy.requiredPermissions.some(permission => !destination.config.permissions.includes(permission))) {
      throw new CoreError('ENVIRONMENT_DENIED', 'The target no longer meets the Ticket execution policy.')
    }
    const assignment = await tx.get<Assignment>('assignment', ticketId)
    const intent = await tx.get<Work['intent']>('intent', ticketId)
    if ((await migrationOperationsIn(tx, ticketId, this.migrationAccess(), assignment, intent)).length) {
      throw new CoreError('WORK_UNCONFIRMED', 'Reconcile active or unconfirmed work before switching environments.')
    }
    return trigger
  }

  /**
   * Reconcile unfinished handoffs before ordinary Inputs resume. At most 25 are continued per start so a large
   * backlog cannot hold startup; the remaining active records stay durable and are retried on the next start.
   */
  private async recoverInterruptedHandoffs() {
    if (!this.execution || this.processingPaused) return
    // Product startup attaches directory grants after acquiring the lease and before starting Effects.
    if (this.source.sourceInstanceId === 'product-desktop' && !this.workspaces) return
    const active = await this.execution.activeEnvironmentHandoffs()
    let recovered = 0
    for (const record of active) {
      if (this.processingPaused || recovered >= 25) return
      try {
        const trigger = await this.storage.transaction(this.instanceId, transaction => this.triggerFor(transaction, record.ticketId))
          .catch(error => {
            if (error instanceof CoreError && error.code === 'NOT_FOUND') return undefined
            throw error
          })
        if (!trigger) {
          // An orphan cannot own a command receipt. Its key can belong to a valid handoff in the same recovery scan.
          const { command: _unverified, ...orphan } = record
          await this.execution.failInterruptedHandoff(orphan, new CoreError('NOT_FOUND', 'The Ticket does not exist.'))
          continue
        }
        if (trigger.source.sourceInstanceId !== this.sourceEvents.sourceInstanceId || trigger.source.actorId !== this.source.actorId) continue
        await this.execution.recoverEnvironmentHandoff(record, () => this.revalidateHandoffRecord(record),
          (tx, active) => this.authorizeHandoffIn(tx, active))
        recovered++
      } catch (error) {
        await this.execution.failInterruptedHandoff(record, error).catch(() => {})
      }
    }
  }

  private async revalidateHandoffRecord(record: EnvironmentHandoffView): Promise<EnvironmentHandoffRevalidation> {
    const { ticketId, source, target: expected, copyId } = record
    const target = this.environments.find(environment => environment.config.id === expected.id)
    if (!target || !sameEnvironment(expected, target)) return { blockers: [{ code: 'target-ineligible',
      message: 'The original target device and directory are unavailable.' }] }
    try {
      target.authorize({ instanceId: this.instanceId, actorId: record.requestedBy })
    } catch (error) {
      if (!(error instanceof CoreError) || error.code !== 'ENVIRONMENT_CLOSED') throw error
      return { blockers: [{ code: 'target-ineligible', message: 'The original target device is offline.' }] }
    }
    const current = await this.getHandoffCopy(ticketId)
    if (!current || current.id !== copyId || !sameHandoffLocation(current.source, source) || !sameHandoffLocation(current.target, expected)) {
      return { blockers: [{ code: 'handoff-copy-stale', message: 'The selected work copy was removed or replaced.' }] }
    }
    const trigger = await this.storage.transaction(this.instanceId, tx => this.authorizeHandoffIn(tx, record))
    const check = await this.handoffTarget({ ticketId, targetEnvironmentId: expected.id, trigger, target })
    if (check.blockers.length) return check
    const copy = await this.verifyHandoffCopy({ commandId: `handoff-verify:${record.id}`, ticketId,
      expectedGeneration: record.sourceGeneration }, undefined, record)
    return { target: check.target, copy, blockers: copy.blockers }
  }

  async getEnvironmentHandoff(ticketId: string): Promise<EnvironmentHandoffView | undefined> {
    identifier(ticketId, 'ticketId')
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'A handoff query requires a configured native runtime.')
    await this.storage.transaction(this.instanceId, async transaction => {
      const trigger = await this.triggerFor(transaction, ticketId)
      if (trigger.source.sourceInstanceId !== this.sourceEvents.sourceInstanceId || trigger.source.actorId !== this.source.actorId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The handoff belongs to a different source instance or actor.')
      }
    })
    return this.execution.getEnvironmentHandoff(ticketId)
  }

  async retryExecutionTarget(command: { commandId: string; ticketId: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Choosing an execution target requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Retrying an execution target accepts commandId and ticketId only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot retry an execution target.')
    }
    await this.storage.transaction(this.instanceId, async transaction => {
      const trigger = await this.triggerFor(transaction, command.ticketId)
      if (trigger.source.sourceInstanceId !== this.sourceEvents.sourceInstanceId
        || trigger.source.actorId !== this.source.actorId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the original source instance and actor may retry this execution target.')
      }
    })
    const key = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(JSON.stringify(['execution-target-retry', this.instanceId, command.ticketId])).digest('hex')
    const claim = await commandTransaction(this.storage, this.instanceId, async transaction => {
      const prior = await transaction.get<{ fingerprint: string; state?: 'pending' | 'done' }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The execution target command was reused for different work.')
        return { claimed: prior.state !== 'done', pending: prior.state !== 'done' }
      }
      await transaction.insert('work-command', key, { fingerprint, state: 'pending' })
      return { claimed: true, pending: false }
    })
    if (!claim.claimed) return this.execution.conversation(command.ticketId)
    const result = await this.execution.retryExecutionTarget(command.ticketId, { replay: claim.pending })
    await this.storage.transaction(this.instanceId, async transaction => {
      await transaction.replace('work-command', key, { fingerprint, state: 'done' })
    })
    return result
  }

  getReceipt(commandId: string): Promise<Receipt | undefined> {
    identifier(commandId, 'commandId')
    return this.storage.transaction(this.instanceId, async tx => (await tx.get<CommandRecord>('command', commandId))?.receipt)
  }

  /**
   * Explicitly acquires or renews the instance lease. Taking over another Host advances the epoch, then
   * reconciles every Assignment left by the previous runtime before new input is accepted.
   */
  async acquireHost({ initializeMain = false } = {}) {
    const acquired = await this.host.acquireWithPrevious()
    if (initializeMain) {
      await this.restoreMainSessionLinks()
      await this.main.initializeSession(await this.openMain({ instanceId: this.instanceId }))
    }
    if (!acquired.previous && !await this.storage.transaction(this.instanceId, transaction => this.hostTakeoverPending(transaction))) {
      if (initializeMain) await this.worktrees.recover()
      return acquired.lease
    }
    // A concurrent renewal can see the pending epoch while its owner is still reconciling jobs.
    const { epoch } = acquired.lease
    if (this.hostRecovery?.epoch !== epoch) {
      const done = this.recoverHost(acquired).finally(() => {
        if (this.hostRecovery?.epoch === epoch) this.hostRecovery = undefined
      })
      this.hostRecovery = { epoch, done }
    }
    await this.hostRecovery.done
    return acquired.lease
  }

  private async recoverHost(acquired: HostAcquisition) {
    if (!this.execution) return this.completeTakeoverWithoutRuntime()
    await this.execution.takeOverHost({ epoch: acquired.lease.epoch,
      ...(acquired.previous ? { previousHostId: acquired.previous.hostId, previousEpoch: acquired.previous.epoch,
        previousToken: acquired.previous.token } : {}) })
    await this.worktrees.recover()
    if (!this.processingPaused) {
      try { await this.recoverInterruptedHandoffs() }
      catch { /* A blocked handoff stays visible without holding ordinary Input recovery. */ }
      try { await this.execution.recoverInputs() }
      catch { /* The next start retries the durable Input scan. */ }
    }
  }

  getHostLease() {
    return this.host.currentLease()
  }

  /** The durable reconciliation record for the current Host epoch, once a replacement has occurred. */
  async getHostTakeover(): Promise<HostTakeoverRecord | undefined> {
    const epoch = this.host.epoch() ?? (await this.host.currentLease())?.epoch
    if (!epoch) return undefined
    return this.storage.transaction(this.instanceId, transaction => loadHostTakeover(transaction, this.instanceId, epoch))
  }

  private async hostTakeoverPending(transaction: AsyncTx): Promise<boolean> {
    const epoch = this.host.epoch()
    if (!epoch) return false
    return (await loadHostTakeover(transaction, this.instanceId, epoch))?.state === 'pending'
  }

  private async assertHostAdmission() {
    await this.storage.transaction(this.instanceId, transaction => this.assertHostAdmissionIn(transaction))
  }

  assertProductAdmission() {
    return this.assertHostAdmission()
  }

  async configureSourceClassification(auxiliary: SourceClassificationOptions['auxiliary'], sourceAvailable?: () => boolean) {
    if (!this.evaluations) return
    await this.ensurePolicy()
    this.evaluations.configureClassification({ auxiliary, authorize: async (tx, event) => {
      await this.assertHostAdmissionIn(tx)
      return this.sourceEvents.belongsToSource(event) && this.source.allowedActorIds.includes(this.source.actorId)
        && (this.source.kind !== 'im' || !!await this.imSourceAuthority?.(tx, event))
    } }, sourceAvailable)
    this.evaluations.scheduleClassifications()
  }

  async drainClassifications() {
    await this.evaluations?.drainClassifications()
  }

  configureImSourceAuthority(authorize: (tx: AsyncTx, event: SourceEvent) => Promise<boolean>) {
    this.imSourceAuthority = authorize
  }

  async imDestination(binding: ImBinding & { chatType?: 'direct' | 'group' }, threadId?: string): Promise<ImDestination> {
    const { workspaceId, mainId } = binding
    if (workspaceId !== undefined) identifier(workspaceId, 'workspaceId')
    if (mainId !== undefined) identifier(mainId, 'mainId')
    const index = mainId && (await this.scanAll<MainConversationIndex>('main-conversation')).find(item => item.value.mainId === mainId)?.value
    const workspace = await this.storage.transaction(this.instanceId, async tx => {
      if (mainId) {
        if (!index || index.conversationId.startsWith('automation:')
          || !(await activeConversations(tx, await navigationScope(tx, this.source.actorId), [index])).length
          || (await this.conversationBindingIn(tx, index.conversationId)).mainId !== mainId) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Choose an active Main conversation in this instance.')
        }
        if (index.projectId && !workspaceId) throw new CoreError('ENVIRONMENT_DENIED', 'Choose the workspace of the selected Main conversation.')
      }
      if (!workspaceId) return
      if (!this.workspaces) throw new CoreError('UNAVAILABLE', 'Workspace selection is unavailable.')
      return this.workspaces.chatIn(tx, workspaceId, index ? index.projectId : undefined, this.source.actorId)
    })
    // Direct pairs retain their transcript in Main and their separate per-thread DSH Session.
    const dedicated = threadId && (workspace || binding.chatType === 'group')
    const conversationId = index ? index.conversationId : dedicated ? threadId : 'main'
    const request = { instanceId: this.instanceId, conversationId }
    const target = mainId ?? await this.mainFor(request).sourceDestination(request)
    return { mainId: target, conversationId, ...(workspace && { workspace }), ...(mainId || dedicated ? { useMainSession: true } : {}) }
  }

  productExtensionStorage(): Storage {
    const guard = (storage: Storage, ownsConnection: boolean): Storage => ({
      transaction: (instanceId, operation) => {
        if (instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The connection belongs to another Instance.')
        return storage.transaction(instanceId, async tx => {
          await this.assertHostAdmissionIn(tx)
          return operation(tx)
        })
      },
      reconnect: async () => guard(await storage.reconnect(), true),
      close: async () => {
        if (ownsConnection) await storage.close()
      },
    })
    return guard(this.storage, false)
  }

  /**
   * New work must be checked inside the transaction that would create it: a probe on its own connection would
   * turn a lost commit into a lost command identity instead of letting the original command reconcile.
   */
  private async assertHostAdmissionIn(transaction: AsyncTx) {
    await assertHostTakeoverSettled(transaction, this.instanceId, this.host.epoch())
  }

  private configureEffectsGate() {
    this.effects.setGate({
      hold: async (tx, { payload, stream }) => {
        if (payload.type === 'source-stop') return false
        const update = typeof payload.updateId === 'string'
          ? (await tx.get<import('./work-delegation.js').MainWorkNotification>('work-update', payload.updateId))?.update : undefined
        const source = typeof payload.handoffId === 'string' ? await this.mainSources.get(tx, payload.handoffId) : undefined
        if (source?.goal && !await goalActiveIn(tx, source.goal)) return true
        const ticketId = typeof payload.ticketId === 'string' ? payload.ticketId : update?.ticketId
        const workBriefId = typeof payload.workBriefId === 'string' ? payload.workBriefId : update?.workBriefId
        if (ticketId && (payload.type === 'report-ready' || payload.purpose === 'result' || update?.status === 'success')
          && await jointDeliveryBlockedIn(tx, ticketId)) return true
        if (ticketId && (payload.type === 'request-accepted' || payload.type === 'report-ready' || payload.purpose === 'result'
          || stream === 'relay') && (await dependencyState(tx, ticketId)).blocked) {
          const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
          if (ticket?.state === 'open' && !ticket.constraint) return true
        }
        return isExecutionPaused(tx, { ...(ticketId ? { ticketId } : {}), ...(workBriefId ? { workBriefId } : {}),
          ...(typeof payload.inputId === 'string' ? { inputId: payload.inputId } : {}),
          background: payload.type === 'proactive-work' || !!source?.sourceInstanceId.startsWith('schedule:') })
      },
      paused: async tx => (await tx.get<ProcessingState>('processing-state', this.processingKey()))?.paused === true,
    })
  }

  private async completeTakeoverWithoutRuntime() {
    const epoch = this.host.epoch()
    if (!epoch) return
    const record = await this.storage.transaction(this.instanceId, transaction => loadHostTakeover(transaction, this.instanceId, epoch))
    if (!record || record.state === 'completed') return
    const tickets = await this.storage.transaction(this.instanceId, async transaction => {
      const blocked: HostTakeoverTicket[] = []
      let cursor: string | undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page = await transaction.scan<Assignment>('assignment', { limit: 100, ...(cursor ? { after: cursor } : {}) })
        for (const item of page.items) {
          const assignment = item.value
          if (assignment.state === 'ended') continue
          const ended = { ...assignment, state: 'ended' as const }
          const historyKey = `${JSON.stringify(['assignment-history', assignment.ticketId])}:${assignment.id}`
          if (!await transaction.replace('assignment-history', historyKey, ended)) await transaction.insert('assignment-history', historyKey, ended)
          await transaction.replace('assignment', assignment.ticketId, ended)
          const ticket = await transaction.get<Work['ticket']>('ticket', assignment.ticketId)
          if (ticket && !ticket.constraint) {
            const intent = await transaction.get<Work['intent']>('intent', assignment.ticketId)
            if (intent) await transaction.replace('intent', assignment.ticketId, { ...intent, state: 'pending', reason: 'recovery-blocked' })
          }
          blocked.push({ ticketId: assignment.ticketId, outcome: 'blocked', previousAssignmentId: assignment.id,
            previousGeneration: assignment.generation, sessionId: assignment.sessionId,
            blockers: [{ code: 'takeover-failed', message: 'This Host has no native runtime; attach one and reconcile the Ticket before it continues.' }] })
        }
        if (!page.cursor) break
        cursor = page.cursor
        if (pageCount === 9) throw new CoreError('HOST_TAKEOVER_BUDGET', 'The Host takeover Assignment scan exceeded its 1000-record budget.')
      }
      return blocked
    })
    await this.storage.transaction(this.instanceId, transaction =>
      transaction.replace('host-takeover', record.id, { ...record, state: 'completed', completedAt: Date.now(), tickets }))
  }

  async getSessionHistory(sessionId: string, options: { limit?: number; after?: number } = {}) {
    if (!this.sessions) throw new CoreError('RUNTIME_NOT_ENABLED', 'Session history requires a configured native runtime.')
    const state = await this.storage.transaction(this.instanceId,
      transaction => transaction.get<import('./work-delegation.js').WorkRouterSessionState>('work-router-state', sessionId))
    if (state) return this.getLogicalRouterHistory(sessionId, state, options)
    return this.sessions.readSession(sessionId, options)
  }

  private async getLogicalRouterHistory(sessionId: string, state: import('./work-delegation.js').WorkRouterSessionState,
    options: { limit?: number; after?: number }) {
    const limit = options.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || options.after !== undefined
      && (!Number.isSafeInteger(options.after) || options.after < 0)) {
      throw new CoreError('INVALID_INPUT', 'Use a bounded Session page and a non-negative sequence cursor.')
    }
    const generations = await this.storage.transaction(this.instanceId, async transaction => {
      const sessions = new Map<number, string>([[0, sessionId]])
      let cursor: string | undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page = await transaction.scan<import('./work-delegation.js').WorkRouterHandoff>('work-router-handoff',
          { limit: 100, ...(cursor ? { after: cursor } : {}) })
        for (const record of page.items) {
          if (record.value.routerSessionId === sessionId) sessions.set(record.value.generation, record.value.sessionId)
        }
        if (!page.cursor) break
        cursor = page.cursor
        if (pageCount === 9) throw new CoreError('ROUTER_HISTORY_BUDGET', 'Router history exceeds its 1000-generation read budget.')
      }
      sessions.set(state.generation, state.sessionId)
      return [...sessions.entries()].sort(([left], [right]) => left - right)
    })
    const events: { seq: number; physicalSessionId: string; physicalSeq: number; [key: string]: unknown }[] = []
    for (const [, physicalSessionId] of generations) {
      const history = await this.sessions!.readSessionEvents(physicalSessionId)
      for (const event of history ?? []) {
        const physicalSeq = Number((event as { seq?: unknown }).seq)
        if (!Number.isSafeInteger(physicalSeq) || physicalSeq < 0) continue
        events.push({ ...(event as Record<string, unknown>), seq: events.length, physicalSessionId, physicalSeq })
      }
    }
    if (!events.length) throw new CoreError('NOT_FOUND', 'The logical Router history does not exist.')
    const page = events.filter(event => options.after === undefined || event.seq > options.after).slice(0, limit)
    return { sessionId, events: page, ...(page.length && events.some(event => event.seq > page.at(-1)!.seq)
      ? { cursor: page.at(-1)!.seq } : {}) }
  }

  private mainFor(request: MainAddress) {
    const conversationId = request.conversationId ?? 'main'
    const existing = this.mainsByConversation.get(conversationId)
    if (existing) return existing
    const main = this.main.forConversation(conversationId)
    this.mainsByConversation.set(conversationId, main)
    return main
  }

  /** Allocate one durable native Session for a new logical Main conversation. */
  private async createNativeMainSession() {
    if (!this.sessions) return undefined
    const root = await this.authorizedWorkDirectory()
    if (!root) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'No authorized work directory is available for a Main conversation.')
    return this.sessions.createMainSession(root)
  }

  /** Every record of one kind, paginated past the storage query limit. */
  private async scanAll<T>(kind: RecordKind): Promise<{ id: string; value: T }[]> {
    return this.storage.transaction(this.instanceId, async tx => {
      const records: { id: string; value: T }[] = []
      let after: string | undefined
      for (let pageCount = 0; pageCount < 100; pageCount++) {
        const page = await tx.scan<T>(kind, { limit: 100, ...(after ? { after } : {}) })
        records.push(...page.items.map(item => ({ id: item.id, value: item.value })))
        if (!page.cursor) break
        after = page.cursor
        if (pageCount === 99) throw new CoreError('MAIN_SESSION_BUDGET', 'Session ownership records exceed their 10000-entry budget.')
      }
      return records
    })
  }

  /** Older Hosts recorded physical Session transitions before they indexed them for native navigation. */
  private async restoreMainSessionLinks() {
    const states = await this.scanAll<{ mainId: string; mainSessionId: string; conversationId?: string; generation?: number }>('main-state')
    const owners = new Map(states.map(({ value }) => [value.mainId, value]))
    const links = await this.scanAll<{ sessionId: string; current: boolean }>('main-session-link')
    const known = new Map(links.map(({ value }) => [value.sessionId, value.current]))
    const ensure = async (mainId: string, sessionId: string, createdAt: number) => {
      const owner = owners.get(mainId)
      if (!owner) return
      const current = sessionId === owner.mainSessionId
      if (known.get(sessionId) === current) return
      await this.storage.transaction(this.instanceId, async tx => {
        const prior = await tx.get<{ mainId: string }>('main-session-link', sessionId)
        if (prior) {
          if (prior.mainId === mainId) await tx.replace('main-session-link', sessionId, { ...prior, current })
        } else await tx.insert('main-session-link', sessionId, { sessionId, mainId,
          conversationId: owner.conversationId ?? 'main', adopted: false, current, createdAt })
      })
      known.set(sessionId, current)
    }
    for (const { value } of states) await ensure(value.mainId, value.mainSessionId, 0)
    if (!states.some(({ value }) => value.generation)) return
    for (const kind of ['main-session-rollover', 'main-source-rollover'] as const) {
      for (const { value } of await this.scanAll<{ mainId: string; previousSessionId: string; sessionId: string; createdAt: number }>(kind)) {
        await ensure(value.mainId, value.previousSessionId, value.createdAt)
        await ensure(value.mainId, value.sessionId, value.createdAt)
      }
    }
  }

  private async mainForId(mainId: string) {
    const existing = this.mainsById.get(mainId)
    if (existing) return existing
    const indexes = await this.storage.transaction(this.instanceId, async tx => {
      const records: MainConversationIndex[] = []
      let after: string | undefined
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page = await tx.scan<MainConversationIndex>('main-conversation', { limit: 100, ...(after ? { after } : {}) })
        records.push(...page.items.map(item => item.value))
        if (!page.cursor) break
        after = page.cursor
      }
      return records
    })
    const index = indexes.find(item => item.mainId === mainId)
    if (!index) throw new CoreError('NOT_FOUND', 'The Main conversation is unavailable.')
    const main = this.mainFor({ instanceId: this.instanceId, conversationId: index.conversationId })
    const binding = await main.open({ instanceId: this.instanceId, conversationId: index.conversationId })
    this.mainsById.set(binding.mainId, main)
    return main
  }

  private async ensureMainIndexIn(tx: AsyncTx, binding: MainBinding) {
    const existing = await tx.get<MainConversationIndex>('main-conversation', binding.conversationId)
    if (existing) return existing
    // A pre-navigation state, or an upgrade interrupted after writing its Session link.
    const index: MainConversationIndex = { conversationId: binding.conversationId, mainId: binding.mainId,
      title: 'Main conversation', createdAt: 0, updatedAt: 0 }
    await tx.insert('main-conversation', binding.conversationId, index)
    return index
  }

  private ensureMainIndex(binding: MainBinding) {
    return commandTransaction(this.storage, this.instanceId, tx => this.ensureMainIndexIn(tx, binding))
  }

  private checkNavigation(instanceId: string) {
    if (instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Main conversations are outside the authorized Instance.')
    }
  }

  // Discovery must not adopt a new product Session between the native flush and its binding commit.
  private withMainRegistry<T>(action: () => Promise<T>) {
    const result = this.registryTail.then(action)
    this.registryTail = result.then(() => undefined, () => undefined)
    return result
  }

  async createMainConversation(request: { instanceId: string; commandId?: string }) {
    this.checkNavigation(request?.instanceId)
    const { commandId } = request
    if (commandId !== undefined && (typeof commandId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(commandId))) {
      throw new CoreError('INVALID_INPUT', 'A Main creation command needs a new UUID.')
    }
    // A lost acknowledgement can be matched to exactly one list entry, even with concurrent windows.
    return this.withMainRegistry(() => this.createMain(commandId ? `new:${commandId}` : randomUUID()))
  }

  async forkMainConversation(request: ForkConversation, clientId?: string) {
    this.checkNavigation(request?.instanceId)
    const sessions = this.sessions
    if (!sessions) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'Native Sessions are unavailable in this Host.')
    return this.withMainRegistry(() => forkConversation(this.storage, sessions, request, {
      authorize: async tx => {
        await this.assertHostAdmissionIn(tx)
        const scope = await navigationScope(tx, this.source.actorId, clientId, true)
        const root = await this.authorizedWorkDirectoryIn(tx)
        if (!root || scope !== request.scope) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This conversation is outside the authorized scope.')
        const { binding } = await this.conversationIndexIn(tx, request.conversationId)
        return { binding, root }
      },
      readable: async binding => {
        const session = await this.getMainSession({ instanceId: this.instanceId, sessionId: binding.mainSessionId })
        if (!session || session.mainId !== binding.mainId) return
        if ('readableSessionId' in session) return { sessionId: session.readableSessionId, throughSeq: session.readableThroughSeq }
        if (session.mainSessionMode !== 'native') return
        return { sessionId: session.mainSessionId,
          ...(session.readableThroughSeq === undefined ? {} : { throughSeq: session.readableThroughSeq }) }
      },
    }))
  }

  private async createMain(conversationId: string) {
    if (!this.sessions) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'Native Sessions are unavailable in this Host.')
    const existing = await this.storage.transaction(this.instanceId, tx => tx.get('main-conversation', conversationId))
    if (existing) throw new CoreError('IDENTITY_CONFLICT', 'Refresh the conversation list to recover the created Main.')
    const main = this.mainFor({ instanceId: this.instanceId, conversationId })
    await main.prepareNativeSession()
    const binding = await main.open({ instanceId: this.instanceId, conversationId })
    await main.initializeSession(binding)
    this.mainsById.set(binding.mainId, main)
    const conversation = await this.ensureMainIndex(binding)
    const mainSessionMode = await this.sessions.mainSessionMode(binding.mainSessionId)
    return { ...conversation, binding: { ...binding, mainSessionMode } }
  }

  private async discoverMainSessions(root: string, adopt = true) {
    const persisted = await this.sessions!.listPersistedSessions()
    const linked = await this.scanAll<MainSessionLink>('main-session-link')
    const known = new Map<string, Pick<MainSessionLink, 'adopted' | 'mainId' | 'conversationId'>>(
      linked.map(({ value }) => [value.sessionId, value]))
    const internalIds = await this.internalSessionIds()
    for (const item of persisted) {
      if (!adopt || known.has(item.sessionId) || item.parentSessionId !== undefined || !inMainDirectory(item, root)
        || internalIds.has(item.sessionId)) continue
      const binding = await this.adoptSessionAsMain(item.sessionId)
      known.set(item.sessionId, { mainId: binding.mainId, conversationId: binding.conversationId, adopted: true })
    }
    const persistedById = new Map(persisted.map(item => [item.sessionId, item]))
    const visible = (binding: MainBinding) => {
      if (binding.conversationId.startsWith('session:')) {
        const source = known.get(binding.conversationId.slice('session:'.length))
        if (!source?.adopted || source.mainId !== binding.mainId || source.conversationId !== binding.conversationId) return undefined
      }
      const current = persistedById.get(binding.mainSessionId)
      if (current) return inMainDirectory(current, root) && !internalIds.has(current.sessionId) ? current : undefined
      if (!binding.generation) return undefined
      return mainPredecessors(binding, linked).map(({ value }) => persistedById.get(value.sessionId))
        .find(session => session && inMainDirectory(session, root) && !internalIds.has(session.sessionId))
    }
    return { root, visible }
  }

  private async mainNavigation(directory: MainDirectory | undefined, clientId?: string, query?: ConversationQuery) {
    const scope = await this.storage.transaction(this.instanceId, tx => navigationScope(tx, this.source.actorId, clientId))
    const indexes = new Map((await this.scanAll<MainConversationIndex>('main-conversation')).map(row => [row.id, row.value]))
    const states = await this.scanAll<MainBinding>('main-state')
    const bindings = new Map<string, MainBinding>()
    const candidates: MainConversationIndex[] = []
    for (const { id, value } of states) {
      const conversationId = value.conversationId ?? 'main'
      if (value.instanceId !== this.instanceId || id !== `${mainPrefix(conversationId)}main` || bindings.has(value.mainId)) continue
      const binding = { ...value, conversationId }
      if (conversationId.startsWith('session:') && !directory?.visible(binding)) continue
      const index = indexes.get(conversationId) ?? await this.ensureMainIndex(binding)
      if (index.mainId !== value.mainId || index.conversationId !== conversationId) continue
      candidates.push(index)
      bindings.set(binding.mainId, binding)
    }
    const page = await this.storage.transaction(this.instanceId, async tx => {
      if (query) return organizedPage(tx, scope, candidates, query, !clientId, items => this.obligationsIn(tx, items))
      const active = await activeConversations(tx, scope, candidates)
      return { items: active.sort((a, b) => b.updatedAt - a.updatedAt
        || (a.conversationId === b.conversationId ? 0 : a.conversationId < b.conversationId ? -1 : 1)) }
    })
    for (const index of page.items) {
      const binding = bindings.get(index.mainId)!
      if (needsTitleUpgrade(index)) await this.mainFor(binding).upgradeTitle(binding, index)
    }
    const items = await this.storage.transaction(this.instanceId, async tx => {
      const currentScope = await navigationScope(tx, this.source.actorId, clientId)
      if (scope !== currentScope || directory && directory.root !== await this.authorizedWorkDirectoryIn(tx)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This Session is outside the authorized work directory.')
      }
      const visible = []
      for (const item of page.items) {
        const index = await tx.get<MainConversationIndex>('main-conversation', item.conversationId)
        if (index?.mainId === item.mainId) {
          const row = await visibleFork(index, id => this.conversationBindingIn(tx, id))
          visible.push(await conversationView(tx, row, scope))
        }
      }
      return visible
    })
    return { ...page, scope, items, bindings }
  }

  async listMainConversations(request: ConversationQuery, clientId?: string) {
    this.checkNavigation(request?.instanceId)
    const binding = await this.main.open({ instanceId: this.instanceId })
    this.mainsById.set(binding.mainId, this.main)
    const root = await this.authorizedWorkDirectory()
    const directory = root && this.sessions ? await this.withMainRegistry(() => this.discoverMainSessions(root, !clientId)) : undefined
    const { bindings: _bindings, ...page } = await this.mainNavigation(directory, clientId, request)
    return page
  }

  private obligationsIn(tx: AsyncTx, items: MainConversationIndex[]) {
    return conversationObligations(tx, items, this.deliveries, handoff => this.sourceReplyView(tx, handoff))
  }

  async organizeConversations(endpoint: OrganizationEndpoint, command: OrganizationCommand, clientId?: string) {
    this.checkNavigation(command?.instanceId)
    return commandTransaction(this.storage, this.instanceId, async tx => {
      await this.assertHostAdmissionIn(tx)
      const scope = await navigationScope(tx, this.source.actorId, clientId, endpoint !== 'conversation-reading')
      return organizeIn(tx, scope, endpoint, command, async id => (await this.conversationIndexIn(tx, id)).index,
        items => this.obligationsIn(tx, items))
    })
  }

  async renameMainConversation(request: RenameConversation, clientId?: string) {
    this.checkNavigation(request?.instanceId)
    return commandTransaction(this.storage, this.instanceId, async tx => {
      await this.assertHostAdmissionIn(tx)
      const scope = await navigationScope(tx, this.source.actorId, clientId, true)
      const { index } = await this.conversationIndexIn(tx, request.conversationId)
      return renameConversationIn(tx, request, scope, index)
    })
  }

  private async conversationBindingIn(tx: AsyncTx, conversationId: string) {
    identifier(conversationId, 'conversationId')
    const state = await tx.get<MainBinding>('main-state', `${mainPrefix(conversationId)}main`)
    if (!state || state.instanceId !== tx.instanceId || (state.conversationId ?? 'main') !== conversationId) {
      throw new CoreError('NOT_FOUND', 'The Main conversation is unavailable.')
    }
    const binding = { ...state, conversationId }
    if (conversationId.startsWith('session:')) {
      const original = conversationId.slice('session:'.length)
      const link = await tx.get<MainSessionLink>('main-session-link', original)
      const root = await this.authorizedWorkDirectoryIn(tx)
      const current = await this.sessions?.persistedSession(binding.mainSessionId)
      const session = current ?? (binding.generation ? await this.sessions?.persistedSession(original) : undefined)
      if (!link?.adopted || link.mainId !== binding.mainId || link.conversationId !== conversationId
        || !root || !session || !inMainDirectory(session, root)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This Session is outside the authorized work directory.')
      }
    }
    return binding
  }

  private async conversationIndexIn(tx: AsyncTx, conversationId: string, repair = false) {
    const binding = await this.conversationBindingIn(tx, conversationId)
    const index = repair ? await this.ensureMainIndexIn(tx, binding) : await tx.get<MainConversationIndex>('main-conversation', conversationId)
    if (!index || index.conversationId !== conversationId || index.mainId !== binding.mainId) {
      throw new CoreError('NOT_FOUND', 'The Main conversation is unavailable.')
    }
    return { binding, index: await visibleFork(index, id => this.conversationBindingIn(tx, id)) }
  }

  private async conversationTargetIn(tx: AsyncTx, request: ConversationTarget, clientId?: string) {
    this.checkNavigation(request.instanceId)
    const scope = await navigationScope(tx, this.source.actorId, clientId)
    const { index, binding } = await this.conversationIndexIn(tx, request.conversationId)
    const target = exportTarget(request, scope, binding.mainId)
    return { target, binding, index }
  }

  async exportMainConversation(request: ConversationExportQuery, clientId?: string) {
    if (!['identity', 'messages', 'work'].includes(request.part)) throw new CoreError('INVALID_INPUT', 'Invalid export section.')
    const check = (tx: AsyncTx) => this.conversationTargetIn(tx, request, clientId)
    let history: Awaited<ReturnType<typeof exportMessages>> | undefined
    if (request.part === 'messages') {
      await this.storage.transaction(this.instanceId, check)
      history = await exportMessages(this.mainFor(request), request)
    }
    return this.storage.transaction(this.instanceId, async tx => {
      const { target, index, binding } = await check(tx)
      const { title } = await conversationView(tx, index, target.scope)
      const data = request.part === 'work' ? await exportWork(tx, request, this.source, binding) : history
      return { ...target, title: sanitizeSecrets(title), part: request.part, ...data }
    })
  }

  async mainConversationDirectory(request: ConversationTarget) {
    const { binding } = await this.storage.transaction(this.instanceId, tx => this.conversationTargetIn(tx, request))
    const session = await this.sessions?.persistedSession(binding.mainSessionId)
    const root = session?.cwd
    if (!root || !inMainDirectory(session, root)) return null
    const current = await this.storage.transaction(this.instanceId, tx => this.conversationTargetIn(tx, request))
    if (current.binding.mainSessionId !== binding.mainSessionId) return null
    return this.listEnvironments().find(environment => environment.kind === 'local' && environment.root === root
      && environment.permissions.includes('read'))?.root ?? null
  }

  async mainConversationMetadata(request: MainAddress, clientId?: string) {
    this.checkNavigation(request?.instanceId)
    const conversationId = request.conversationId ?? 'main'
    const read = () => commandTransaction(this.storage, this.instanceId, async tx => {
      const scope = await navigationScope(tx, this.source.actorId, clientId)
      const { index, binding } = await this.conversationIndexIn(tx, conversationId, true)
      return { index, binding, conversation: await conversationView(tx, index, scope) }
    })
    const { index, binding, conversation } = await read()
    if (!needsTitleUpgrade(index)) return conversation
    await this.mainFor(binding).upgradeTitle(binding, index)
    return (await read()).conversation
  }

  async listMainSessions(request: { instanceId: string }) {
    this.checkNavigation(request?.instanceId)
    if (!this.sessions) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'Native Sessions are unavailable in this Host.')
    const root = await this.authorizedWorkDirectory()
    if (!root) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'No authorized work directory is available for a Main conversation.')
    const directory = await this.withMainRegistry(() => this.discoverMainSessions(root))
    const { items: indexes, bindings } = await this.mainNavigation(directory)
    const items = []
    for (const index of indexes) {
      const binding = bindings.get(index.mainId)!
      const entry = directory.visible(binding)
      if (!entry) continue
      const offline = entry.sessionId !== binding.mainSessionId
      items.push({ ...index, sessionId: entry.sessionId, ...(offline ? { errorCode: 'MAIN_SESSION_UNAVAILABLE' } : {}) })
    }
    return { items }
  }

  private async internalSessionIds() {
    const internal = await this.scanAll<{ role?: string }>('session')
    const ids = new Set(internal.filter(item => item.value.role !== 'main').map(item => item.id))
    for (const { value } of await this.scanAll<{ routerSessionId: string }>('main-state')) ids.add(value.routerSessionId)
    for (const { value } of await this.scanAll<{ sessionId: string }>('assignment')) ids.add(value.sessionId)
    for (const { value } of await this.scanAll<RoleConfigUse>('role-config-use')) {
      if (value.role !== 'main') ids.add(value.sessionId)
    }
    return ids
  }

  /**
   * Attach an ordinary native Session to a logical Main when it belongs to the
   * product profile, the current authorized directory and no internal role.
   */
  async adoptMainSession(request: { instanceId: string; sessionId: string }) {
    this.checkNavigation(request?.instanceId)
    return this.withMainRegistry(() => this.resolveOrAdopt(request.sessionId))
  }

  private async resolveOrAdopt(sessionId: string) {
    if (!this.sessions) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'Native Sessions are unavailable in this Host.')
    identifier(sessionId, 'sessionId')
    const linked = await this.mainForSession(sessionId)
    const target = linked?.mainSessionId ?? sessionId
    const candidate = await this.sessions.persistedSession(target)
    const root = await this.authorizedWorkDirectory()
    if (!candidate && linked && root && target !== sessionId) {
      const predecessor = await this.sessions.persistedSession(sessionId)
      if (predecessor && inMainDirectory(predecessor, root)) return { ...linked, mainSessionMode: 'product-history' as const }
    }
    if (!candidate || !root || !inMainDirectory(candidate, root) || !linked && candidate.parentSessionId !== undefined
      || (await this.internalSessionIds()).has(target)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This Session is outside the authorized work directory.')
    const binding = linked ?? await this.adoptSessionAsMain(sessionId)
    return { ...binding, mainSessionMode: await this.sessions.mainSessionMode(binding.mainSessionId) }
  }

  /** Attach one eligible ordinary Session to a new logical Main and index it once. */
  private async adoptSessionAsMain(sessionId: string) {
    const conversationId = `session:${sessionId}`
    const main = this.mainFor({ instanceId: this.instanceId, conversationId })
    const binding = await main.adopt({ instanceId: this.instanceId, conversationId, sessionId })
    this.mainsById.set(binding.mainId, main)
    this.mainsBySession.set(sessionId, { main, conversationId })
    await this.ensureMainIndex(binding)
    return binding
  }

  /** Resolve a physical Main Session to its logical product conversation. */
  async mainForSession(sessionId: string) {
    identifier(sessionId, 'sessionId')
    const cached = this.mainsBySession.get(sessionId)
    if (cached) return cached.main.open({ instanceId: this.instanceId, conversationId: cached.conversationId })
    const link = await this.storage.transaction(this.instanceId,
      tx => tx.get<{ conversationId: string }>('main-session-link', sessionId))
    if (!link) return undefined
    const main = this.mainFor({ instanceId: this.instanceId, conversationId: link.conversationId })
    this.mainsBySession.set(sessionId, { main, conversationId: link.conversationId })
    return main.open({ instanceId: this.instanceId, conversationId: link.conversationId })
  }

  /** Durable Main facts for one native Session, without reading its transcript. */
  async getMainSession(request: { instanceId: string; sessionId: string }) {
    if (request?.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Main conversations are outside the authorized Instance.')
    }
    if (!this.sessions) return undefined
    identifier(request.sessionId, 'sessionId')
    const pendingCut = this.sessions.adoptionCut(request.sessionId)
    const binding = await this.mainForSession(request.sessionId)
    if (!binding) return undefined
    const session = await this.sessions.persistedSession(binding.mainSessionId)
    if (!session && binding.generation > 0) {
      const root = await this.authorizedWorkDirectory()
      if (root) {
        const internal = await this.internalSessionIds()
        const linked = await this.scanAll<MainSessionLink>('main-session-link')
        for (const { value } of mainPredecessors(binding, linked)) {
          const { readableThroughSeq } = value
          if (internal.has(value.sessionId) || readableThroughSeq === undefined || !Number.isSafeInteger(readableThroughSeq)
            || readableThroughSeq < -1) continue
          const predecessor = await this.sessions.persistedSession(value.sessionId)
          if (predecessor && inMainDirectory(predecessor, root)) {
            return { ...binding, mainSessionMode: 'product-history' as const, readableSessionId: value.sessionId, readableThroughSeq }
          }
        }
      }
    }
    if (!session?.cwd || session.formatStatus === 'migration-required') return { ...binding, mainSessionMode: 'product-history' as const }
    const root = await this.authorizedWorkDirectory()
    if (!root || !inMainDirectory(session, root)) return undefined
    const readableThroughSeq = this.sessions.adoptionCut(binding.mainSessionId)
      ?? (binding.mainSessionId === request.sessionId ? pendingCut : undefined)
    return { ...binding, mainSessionMode: 'native' as const, ...(readableThroughSeq === undefined ? {} : { readableThroughSeq }) }
  }

  private authorizedWorkDirectory() {
    return this.storage.transaction(this.instanceId, tx => this.authorizedWorkDirectoryIn(tx))
  }

  private async authorizedWorkDirectoryIn(tx: AsyncTx) {
    if (!this.sessions) return undefined
    const current = await this.instanceDirectoryIn(tx)
    if (!current) return this.sessions.defaultMainCwd
    try { return this.directoryEnvironment(current.environmentId).config.root }
    catch (error) {
      if (error instanceof CoreError && error.code === 'ENVIRONMENT_DENIED') return undefined
      throw error
    }
  }

  async openMain(request: MainAddress) {
    const main = this.mainFor(request)
    const binding = await main.open(request)
    this.mainsById.set(binding.mainId, main)
    await this.ensureMainIndex(binding)
    return binding
  }

  private async closeMainConversations() {
    await Promise.all([...new Set(this.mainsByConversation.values())].map(main => main.close()))
  }
  private requireProductMemory(request: { instanceId: string }) {
    if (request?.instanceId !== this.instanceId || this.source.sourceInstanceId !== 'product-desktop'
      || (this.source.kind ?? 'desktop') !== 'desktop' || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Memory belongs to another product Instance or actor.')
    }
  }

  configureExternalMemory(services: readonly ExternalMemoryService[]) {
    this.requireProductMemory({ instanceId: this.instanceId })
    return new ExternalMemory(this.productExtensionStorage(), this.instanceId, this.memory, services)
  }

  async listProductMemory(request: { instanceId: string; after?: string; limit?: number; query?: string }) {
    this.requireProductMemory(request)
    return this.memory.list(request.limit, request.after, request.query)
  }
  async getProductMemory(request: { instanceId: string; id: string; after?: string; maxBytes?: number }) {
    this.requireProductMemory(request)
    return this.memory.readUser(request.id, request.after, request.maxBytes)
  }
  async searchProductMemory(request: { instanceId: string; reader: MemoryReader; query: string; limit?: number }) {
    this.requireProductMemory(request)
    return this.memory.search(request.reader, request.query, request.limit)
  }
  async readProductMemory(request: { instanceId: string; reader: MemoryReader; id: string; after?: string; maxBytes?: number }) {
    this.requireProductMemory(request)
    return this.memory.read(request.reader, request.id, request.after, request.maxBytes)
  }
  async previewProductMemoryImport(request: {
    instanceId: string; commandId: string; sourceName: string; data: string | Uint8Array
  }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.previewImport(request)
  }
  async listProductMemoryImports(request: { instanceId: string; limit?: number }) {
    this.requireProductMemory(request)
    return this.memory.importBatches(request.limit)
  }
  async getProductMemoryImport(request: { instanceId: string; batchId: string }) {
    this.requireProductMemory(request)
    return this.memory.importBatch(request.batchId)
  }
  async commitProductMemoryImport(request: {
    instanceId: string; commandId: string; batchId: string; selections: Array<{ sourceId: string; scope: MemoryScope }>
  }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.commitImport(request)
  }
  async cancelProductMemoryImport(request: { instanceId: string; commandId: string; batchId: string }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.cancelImport(request)
  }
  async retryProductMemoryImport(request: { instanceId: string; commandId: string; batchId: string }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.retryImport(request)
  }
  async queryProductMemorySide(request: { instanceId: string; target: MemorySideTarget; query: string; limit?: number }) {
    this.requireProductMemory(request)
    return this.memory.sideSearch(request.target, request.query, request.limit)
  }
  async readProductMemorySide(request: { instanceId: string; target: MemorySideTarget; id: string; after?: string; maxBytes?: number }) {
    this.requireProductMemory(request)
    return this.memory.sideRead(request.target, request.id, request.after, request.maxBytes)
  }
  async saveProductMemory(request: { instanceId: string; commandId: string; scope: MemoryScope; text: string; expiresAt?: number }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.save(request)
  }
  async shareProductMemory(request: { instanceId: string; commandId: string; id: string; expectedRevision: number; main: boolean; workItemIds: string[]; conversationIds?: string[] }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.share(request)
  }
  async correctProductMemory(request: { instanceId: string; commandId: string; id: string; expectedRevision: number;
    text: string; reason?: string; expiresAt?: number | null }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.correct(request)
  }
  async undoProductMemory(request: { instanceId: string; commandId: string; id: string; expectedRevision: number }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.undo(request)
  }
  async forgetProductMemory(request: { instanceId: string; commandId: string; id: string; expectedRevision: number }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.forget(request)
  }
  async getProductWorkMemoryAccess(request: { instanceId: string; workItemId: string }) {
    this.requireProductMemory(request)
    return this.memory.access(request.workItemId)
  }
  async grantProductWorkMemory(request: { instanceId: string; commandId: string; workItemId: string; expectedRevision: number; enabled: boolean }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.grant(request)
  }
  async listProductMemoryProposals(request: { instanceId: string }) {
    this.requireProductMemory(request)
    return this.memory.proposals()
  }
  async decideProductMemoryProposal(request: { instanceId: string; commandId: string; proposalId: string; approve: boolean }) {
    this.requireProductMemory(request); await this.assertHostAdmission()
    return this.memory.decide(request)
  }
  private async authorizeScheduledTarget(tx: AsyncTx, target: ScheduleTarget) {
    if (target.kind === 'main' || target.kind === 'proactive') return
    const item = await tx.get<MainWorkItem>('work-item', target.workItemId)
    const brief = item ? await tx.get<import('./work-delegation.js').MainWorkBrief>('work-brief', item.workBriefId) : undefined
    const receipt = await tx.get<import('./work-delegation.js').MainWorkReceipt>('work-receipt', target.workItemId)
    const index = await tx.get<{ ticketId: string }>('work-item-ticket', target.workItemId)
    const ticket = await tx.get<Work['ticket']>('ticket', target.ticketId)
    const mandate = ticket ? await tx.get<Work['mandate']>('mandate', ticket.mandateId) : undefined
    const decision = mandate ? await tx.get<Work['decision']>('decision', mandate.decisionId) : undefined
    const origin = brief && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
    const conversationId = target.conversationId ?? origin?.conversationId ?? 'main'
    const { binding } = await this.conversationIndexIn(tx, conversationId)
    const reverse = await tx.get<{ workItemId: string; workBriefId: string }>('work-ticket', target.ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!item || !brief || brief.instanceId !== this.instanceId || brief.mainId !== binding.mainId
      || origin && (origin.mainId !== binding.mainId || origin.conversationId !== conversationId)
      || reverse?.workItemId !== item.id || reverse.workBriefId !== brief.id || index?.ticketId !== target.ticketId
      || !trigger || !this.canReadTicket(trigger) || trigger.eventId !== item.sourceEventId || trigger.source.actorId !== this.source.actorId
      || brief.authorization.actorId !== this.source.actorId || brief.authorization.sourceInstanceId !== this.source.sourceInstanceId
      || receipt?.status !== 'accepted' || (receipt.ticketId ?? index?.ticketId) !== target.ticketId
      || !ticket || !mandate || !decision || mandate.scope !== item.goal || decision.outcome !== 'accept') {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The scheduled target is not an established authorized Main work item.')
    }
    if (brief.workspace?.automationActorId) await this.workspaces?.assertCurrentIn(tx, brief.workspace)
    if (trigger.proactive) {
      if (!this.proactive) throw new CoreError('PROACTIVE_REVOKED', 'The original rule is unavailable.')
      await this.proactive.assertPreparedIn(tx, trigger.proactive.runId)
    }
  }

  private requireProductScheduleActor() {
    if ((this.source.kind ?? 'desktop') !== 'desktop' || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only an authorized product actor can manage schedules.')
    }
    this.assertAuthoringActor()
  }

  createProductCredentialManager(records: ProductCredentialRecords) {
    if ((this.source.kind ?? 'desktop') !== 'desktop' || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only an authorized product actor can manage credential resources.')
    }
    this.assertAuthoringActor()
    this.productCredentialManager ??= new ProductCredentialManager(this.productExtensionStorage(), this.instanceId, records,
      async (tx, ticketId, request) => {
        const receipt = await this.inputs.attachMainFollowUp(tx, { ticketId, followUpId: `credential:${request.id}`, authorId: this.source.actorId,
          text: `The local user approved credential resource ${request.resourceId} for this work. Continue with the approved tool; never ask for the value.`,
          reason: 'The local operator approved the Worker credential request.' })
        if (receipt.status !== 'attached') throw new CoreError('REQUEST_UNAVAILABLE', 'This credential request cannot resume the current work.')
      })
    return this.productCredentialManager
  }

  private secretTools(ticketId: string, assignment: Assignment): import('./native-sessions.js').NativeTool[] {
    const manager = this.productCredentialManager
    const environment = assignment.environment
    if (!manager || environment?.kind !== 'local') return []
    return [{ name: 'request_secret', description: 'Ask the person to approve use of an existing credential resource for this work. Never ask for or return its value in chat.',
      parameters: { resourceId: { type: 'string', required: true } }, execute: async ({ resourceId }, signal) => {
        signal.throwIfAborted()
        identifier(resourceId, 'resourceId')
        const link = await this.storage.transaction(this.instanceId, tx => tx.get<{ workItemId?: string }>('work-ticket', ticketId))
        if (!link?.workItemId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'A current local work assignment is required for a credential request.')
        signal.throwIfAborted()
        const intent = createHash('sha256').update(JSON.stringify([assignment.id, resourceId])).digest('hex')
        const result = await manager.request({ instanceId: this.instanceId, commandId: `secret-request:${intent}`, resourceId,
          scope: { role: 'worker', workItemId: link.workItemId, environmentId: environment.id }, purpose: 'tool' },
        { ticketId, id: assignment.id, generation: assignment.generation })
        const current = await manager.getRequest({ instanceId: this.instanceId, requestId: result.id })
        return JSON.stringify({ requestId: result.id, status: current?.status ?? result.status })
      } }]
  }

  createProductCredentialImports(records: ProductCredentialRecords, adapter: CredentialImportAdapter) {
    const manager = this.createProductCredentialManager(records)
    return new ProductCredentialImports(this.storage, this.instanceId, manager, adapter)
  }

  createProductMcpConfiguration(config: WorkerMcpConfig) {
    if ((this.source.kind ?? 'desktop') !== 'desktop' || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only an authorized product actor can manage MCP settings.')
    }
    this.assertAuthoringActor()
    return new ProductMcpConfiguration(this.storage, this.instanceId, config, tx => this.assertHostAdmissionIn(tx))
  }

  configureUsageBudgets(budgets: UsageBudgets) {
    this.usageBudgets = budgets
    this.sessions?.configureBudgets(budgets)
    this.subagents?.configureBudgets(budgets)
    this.execution?.configureUsageBudgets(budgets)
    this.evaluations?.configureBackgroundBudget(budgets.background)
    this.proactive?.configureBackground(budgets.background)
  }

  async revalidateBudgetIn(tx: AsyncTx, checkpoint: BackgroundCheckpoint): Promise<boolean> {
    if (this.processingPaused || checkpoint.instanceId !== this.instanceId) return false
    await this.assertHostAdmissionIn(tx)
    if (checkpoint.stage === 'classification') return this.evaluations?.revalidateBudgetIn(tx, checkpoint) ?? false
    if (!checkpoint.ticketId) return this.proactive?.revalidateBudgetIn(tx, checkpoint) ?? false
    const ticket = await tx.get<Work['ticket']>('ticket', checkpoint.ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (!ticket || !trigger || !this.canReadTicket(trigger) || await operationBlockedIn(tx, ticket.id)) return false
    try {
      await assertExpectedPairingIn(tx, this.workspaces, trigger, await tx.get<Assignment>('assignment', ticket.id))
      if (trigger.workspace) {
        if (!this.workspaces) return false
        await this.workspaces.assertCurrentIn(tx, trigger.workspace)
      }
      if (trigger.proactive) {
        if (!this.proactive || trigger.proactive.runId !== checkpoint.runId) return false
        await this.proactive.assertPreparedIn(tx, trigger.proactive.runId)
      }
      if (checkpoint.inputId) {
        const input = await this.inputs.getInput(tx, checkpoint.inputId)
        if (!input || input.ticketId !== ticket.id || (await this.inputs.inputOwnership(tx, input))?.state !== 'owned') return false
        if (input.association?.source.kind === 'schedule') {
          const event = await tx.get<SourceEvent>('source-event', input.sourceEventId)
          if (!event || event.source.sourceInstanceId !== input.association.source.sourceInstanceId) return false
          const rule = await authorizedScheduleEvent(tx, event, this.source.actorId, 'work')
          if (rule.target.kind !== 'work' || rule.target.ticketId !== ticket.id) return false
          await this.authorizeScheduledTarget(tx, rule.target)
        }
      }
      return true
    } catch (error) {
      if (error instanceof CoreError) return false
      throw error
    }
  }

  async resumeBudgetIn(tx: AsyncTx, checkpoint: BackgroundCheckpoint) {
    if (checkpoint.stage === 'classification') return this.evaluations!.resumeBudgetIn(tx, checkpoint)
    // A Worker waiting for capacity still owns its original deferred relay. A second enqueue could replay it.
    if (!checkpoint.ticketId) await this.proactive!.resumeBudgetIn(tx, checkpoint)
  }

  configureWorkScopes(workspaces: ProductWorkspaces, operations: OperationPolicy) {
    this.workspaces = workspaces
    this.connectorServices?.configureWorkspaces(workspaces)
    this.execution?.configureWorkScopes(workspaces, operations)
  }

  configureConnectorServices(services: ConnectorServices) {
    this.connectorServices = services
    if (this.workspaces) services.configureWorkspaces(this.workspaces)
    this.execution?.configureConnectorServices(services)
  }

  async reconcileConnectorRequests() {
    if (!this.connectorServices || this.processingPaused) return
    await settleRequests(this.productExtensionStorage(), this.instanceId, this.connectorServices, command => this.answerMainAttention(command))
  }

  configureCapabilityLibrary(credentials?: WorkerMcpBinding['credentials'], inventory?: PluginInventory,
    manager?: () => import('./extension-installation.js').ExtensionInstaller | undefined) {
    if ((this.source.kind ?? 'desktop') !== 'desktop' || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Capability settings require an authorized product actor.')
    }
    this.assertAuthoringActor()
    if (this.capabilityLibrary) return this.capabilityLibrary
    this.capabilityLibrary = new CapabilityLibrary(this.storage, this.instanceId, tx => this.assertHostAdmissionIn(tx), credentials, inventory, manager,
      tx => {
        this.checkNavigation(tx.instanceId)
        this.assertAuthoringActor()
        return authorizedWorkIn(tx, this.workBoardOptions())
      })
    this.execution?.configureCapabilities(this.capabilityLibrary)
    return this.capabilityLibrary
  }

  /** Host-only configuration of one approved Worker tool; never part of the model command surface. */
  configureWorkerMcp(binding: WorkerMcpBinding) {
    if (!this.execution) throw new CoreError('UNAVAILABLE', 'Worker Sessions are not configured.')
    this.execution.configureWorkerMcp(binding)
  }

  /** The trusted product Host binds the browser bridge to this Instance and its Worker runtime. */
  configureWorkerBrowser(adapter: BrowserAdapter) {
    if (!this.execution || this.browserResources || (this.source.kind ?? 'desktop') !== 'desktop') {
      throw new CoreError('UNAVAILABLE', 'A product Worker browser is unavailable for this Instance.')
    }
    this.browserResources = new BrowserResources(this.storage, this.instanceId, this.source.actorId, this.environments,
      adapter, tx => this.assertHostAdmissionIn(tx))
    this.execution.configureWorkerBrowser(this.browserResources)
  }

  configureWorkerComputer(computer: ProductComputer) {
    if (!this.execution || (this.source.kind ?? 'desktop') !== 'desktop') {
      throw new CoreError('UNAVAILABLE', 'A product Worker computer bridge is unavailable for this Instance.')
    }
    this.execution.configureWorkerComputer(computer)
  }

  private browser() {
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot manage browsers.')
    if (!this.browserResources) throw new CoreError('UNAVAILABLE', 'The product Host has no browser bridge.')
    return this.browserResources
  }

  createBrowserResource(command: { instanceId: string; commandId: string; environmentId: string; label: string }) {
    this.assertAuthoringActor()
    return this.browser().create(command)
  }
  grantBrowserResource(command: { instanceId: string; commandId: string; resourceId: string; workItemId: string; expectedRevision: number; active: boolean }) {
    this.assertAuthoringActor()
    return this.browser().grant(command)
  }
  revokeBrowserResource(command: { instanceId: string; commandId: string; resourceId: string; expectedRevision: number }) {
    this.assertAuthoringActor()
    return this.browser().revoke(command)
  }
  takeBrowserResource(command: { instanceId: string; commandId: string; resourceId: string; workItemId: string; expectedRevision: number }) {
    this.assertAuthoringActor()
    return this.browser().take(command)
  }
  reconcileBrowserTake(request: { instanceId: string; resourceId: string; controlId: string }) {
    this.assertAuthoringActor()
    return this.browser().reconcileTake(request)
  }
  giveBackBrowserResource(command: { instanceId: string; commandId: string; resourceId: string; controlId: string }) {
    this.assertAuthoringActor()
    return this.browser().giveBack(command)
  }
  viewBrowserControl(request: { instanceId: string; resourceId: string; controlId: string }) {
    this.assertAuthoringActor()
    return this.browser().controlView(request)
  }
  async resolveBrowserOperation(command: { instanceId: string; commandId: string; resourceId: string; operationId: string; reason: string }) {
    this.assertAuthoringActor()
    const operation = await this.browser().resolve(command)
    await this.execution?.settleBrowserStop(operation.ticketId)
    return operation
  }
  listBrowserResources(request: { instanceId: string }) { return this.browser().list(request) }
  getBrowserPlugin(request: { instanceId: string }) { return this.browser().plugin(request) }
  setBrowserPlugin(command: Parameters<BrowserResources['setPlugin']>[0]) {
    this.assertAuthoringActor()
    return this.browser().setPlugin(command)
  }
  readBrowserResource(request: { instanceId: string; resourceId: string }) { return this.browser().read(request) }
  importBrowserData(command: { instanceId: string; commandId: string; sourceRef: string; pendingId: string; preview: BrowserImportPreview;
    environmentId: string; label: string }) {
    this.assertAuthoringActor()
    return this.browser().importData(command)
  }
  listBrowserImports(request: { instanceId: string; limit?: number }) { return this.browser().listImports(request) }
  readBrowserImport(request: { instanceId: string; importId: string }) { return this.browser().readImport(request) }
  cancelBrowserImport(command: { instanceId: string; commandId: string; importId: string }) {
    this.assertAuthoringActor()
    return this.browser().cancelImport(command)
  }
  closeBrowserResources() { return this.browserResources?.close() ?? Promise.resolve() }

  async dispatchGoal(endpoint: string, payload: Record<string, unknown>) {
    this.requireProductScheduleActor()
    await this.assertHostAdmission()
    if (endpoint.startsWith('report-')) return this.periodicReports.dispatch(endpoint, payload)
    return this.goals.dispatch(endpoint, payload)
  }

  async createSchedule(request: ScheduleCreate, family: ScheduleFamily = 'calendar') {
    this.requireProductScheduleActor()
    if (request?.target?.kind === 'main' && !request.target.workspaceId) await this.main.open({ instanceId: request.instanceId })
    return this.schedules.create(request, family)
  }
  cancelSchedule(request: { instanceId: string; commandId: string; ruleId: string }, family: ScheduleFamily = 'calendar') { this.requireProductScheduleActor(); return this.schedules.cancel(request, family) }
  listSchedules(request: { instanceId: string }, family: ScheduleFamily | 'all' = 'calendar') { this.requireProductScheduleActor(); return this.schedules.list(request, family) }
  getSchedule(request: { instanceId: string; ruleId: string }, family: ScheduleFamily = 'calendar') {
    this.requireProductScheduleActor(); return this.schedules.get(request, family)
  }
  getScheduleSource(request: { instanceId: string }, family: ScheduleFamily = 'calendar') { this.requireProductScheduleActor(); return this.schedules.sourceState(request, family) }
  setScheduleSource(request: { instanceId: string; commandId: string; enabled: boolean; expectedRevision?: number }, family: ScheduleFamily = 'calendar') { this.requireProductScheduleActor(); return this.schedules.setSource(request, family) }
  async tickSchedules(now?: number) {
    this.requireProductScheduleActor()
    if (!this.processingPaused && (await this.schedules.sourceState({ instanceId: this.instanceId })).enabled) {
      await this.goals.tick(now)
      await this.periodicReports.tick(now)
    }
    const result = await this.schedules.tick(now)
    if (this.proactive) await this.reconcileProactiveCandidates()
    return result
  }

  async ensureAutomationMain(target: AutomationTarget, guard: AutomationGuard) {
    this.requireProductScheduleActor()
    const { sessions, workspaces } = this
    if (!sessions?.mainRoute || !workspaces) throw new CoreError('MAIN_SESSION_UNAVAILABLE', 'The automation Main needs an authorized local directory.')
    const owner = await this.withMainRegistry(() => ensureAutomation(this.storage, this.instanceId, this.source.actorId, target, workspaces, sessions, async tx => {
      await this.assertHostAdmissionIn(tx)
      return !this.processingPaused && await guard(tx)
    }))
    if (owner) this.mainsById.set(owner.mainId, this.mainFor({ instanceId: this.instanceId, conversationId: owner.conversationId }))
    return owner
  }

  async automationOwnerIn(tx: AsyncTx, owner: AutomationOwner) {
    this.requireProductScheduleActor()
    return requireAutomationIn(tx, owner, this.source.actorId, this.workspaces)
  }

  private async receiveScheduledOccurrence(rule: ProductSchedule, occurrence: ScheduledOccurrence): Promise<Partial<ScheduledOccurrence>> {
    await this.ensurePolicy()
    await this.assertHostAdmission()
    const target = rule.target.kind === 'main' ? automationTarget(rule.target) : undefined
    const owner = target && await this.ensureAutomationMain(target, tx => currentOccurrenceIn(tx, rule, occurrence))
    if (target && !owner) throw new CoreError('EXECUTION_PAUSED', 'The scheduled occurrence needs a fresh claim.')
    const source = new SourceEvents(this.storage, this.instanceId, { kind: 'schedule', sourceInstanceId: `schedule:${rule.ruleId}`,
      actorId: 'schedule', allowedActorIds: ['schedule'], allowedThreadIds: [`schedule:${rule.ruleId}`], versionOrder: 'sequence' })
    const receipt = await source.receive({ commandId: `schedule:${rule.ruleId}:${occurrence.dueAt}`,
      threadId: `schedule:${rule.ruleId}`, objectId: `occurrence:${occurrence.dueAt}`, type: 'created',
      version: String(occurrence.dueAt), text: rule.text, authorId: 'schedule', authorKind: 'system', addressing: 'direct',
      ...(rule.target.kind === 'proactive' && rule.target.incident ? { incident: rule.target.incident } : {}) },
    async (tx, event) => {
      const current = await authorizedScheduleEvent(tx, event, this.source.actorId, rule.target.kind)
      const key = scheduledOccurrenceKey(rule.ruleId, occurrence.dueAt)
      const pending = await tx.get<ScheduledOccurrence>('product-schedule-occurrence', key)
      if (!pending) throw new CoreError('INCOMPLETE_STATE', 'The scheduled occurrence is missing.')
      let state: Partial<ScheduledOccurrence>
      if (this.processingPaused || await isExecutionPaused(tx, { background: true })) state = { status: 'blocked', reason: 'PROCESSING_PAUSED' }
      else if (current.target.kind === 'proactive') {
        state = this.proactive ? await this.proactive.enqueueScheduled(tx, event, this.source.actorId)
          : { status: 'blocked', reason: 'PROACTIVE_UNAVAILABLE' }
      } else if (current.target.kind === 'main') {
        if (owner && !await currentOccurrenceIn(tx, current, occurrence)) throw new CoreError('EXECUTION_PAUSED', 'The schedule changed during admission.')
        const binding = owner ? await this.automationOwnerIn(tx, owner) : await tx.get<MainBinding>('main-state', 'main')
        if (!binding) throw new CoreError('MAIN_NOT_CONFIGURED', 'The scheduled Main is unavailable.')
        if (owner && await isExecutionPaused(tx, { background: true, projectId: owner.projectId })) {
          throw new CoreError('EXECUTION_PAUSED', 'This project is paused.')
        }
        const handoff = await this.mainSources.create(tx, { event, mainId: binding.mainId,
          commandId: `schedule-handoff:${event.id}`, authorizedBy: this.source.actorId })
        if (owner) await tx.replace('main-source-handoff', handoff.id, { ...handoff, automation: owner, environmentId: owner.environmentId,
          ...(current.goal ? { goal: current.goal } : {}) })
        if (current.goal) {
          const round = await tx.get<GoalRound>('product-goal-round', current.goal.roundId)
          if (!round || round.ruleId !== current.ruleId || round.goalId !== current.goal.goalId
            || round.revision !== current.goal.revision || round.handoffId && round.handoffId !== handoff.id) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The planned goal check changed.')
          }
          await tx.replace('product-goal-round', round.roundId, { ...round, handoffId: handoff.id })
        }
        await this.effects.enqueue(tx, { key: `handoff:${handoff.id}`, stream: 'notice', scope: `main:${binding.mainId}`,
          payload: { type: 'main-source-handoff', handoffId: handoff.id } })
        state = { status: 'accepted', handoffId: handoff.id, ...(owner && { automation: owner, conversationId: owner.conversationId, mainId: owner.mainId }) }
      } else {
        await this.authorizeScheduledTarget(tx, current.target)
        const ticket = await tx.get<Work['ticket']>('ticket', current.target.ticketId)
        if (ticket?.constraint) state = { status: 'blocked', reason: `TICKET_${ticket.constraint.kind.toUpperCase().replace('-', '_')}` }
        else {
          const reference = `superagent://${encodeURIComponent(this.instanceId)}/schedules/${encodeURIComponent(rule.ruleId)}/occurrences/${occurrence.dueAt}`
          const input = await this.inputs.attachAssociated(tx, current.target.ticketId, event,
            { reference, source: event.source, sourceActorId: event.authorId, authorizedBy: this.source.actorId,
              ownerSourceInstanceId: this.source.sourceInstanceId, reason: `Authorized schedule ${rule.ruleId}`, checkedAt: Date.now() },
            { schedule: true })
          state = { status: 'accepted', ticketIds: [current.target.ticketId], inputId: input.id }
        }
      }
      await tx.replace('product-schedule-occurrence', key, { ...pending, ...state, eventId: event.id, updatedAt: Date.now() })
    })
    if (receipt.status === 'filtered') return { status: 'blocked', reason: receipt.reason ?? 'SOURCE_FILTERED' }
    return this.storage.transaction(this.instanceId, async tx => {
      const recorded = await tx.get<ScheduledOccurrence>('product-schedule-occurrence', scheduledOccurrenceKey(rule.ruleId, occurrence.dueAt))
      if (!recorded || !recorded.eventId) throw new CoreError('INCOMPLETE_STATE', 'The scheduled source receipt is missing.')
      return recorded
    })
  }
  private async instanceDirectoryIn(transaction: AsyncTx) {
    const current = await transaction.get<{ revision: number; environmentId: string; updatedAt: number }>('instance-directory', 'default')
    if (current) return current
    return this.initialWorkDirectoryId ? { revision: 0, environmentId: this.initialWorkDirectoryId, updatedAt: 0 } : undefined
  }

  private directoryEnvironment(id: string) {
    const environment = this.environments.find(candidate => candidate.config.id === id && candidate.kind === 'local'
      && candidate.config.instanceId === this.instanceId && candidate.config.allowedActorIds.includes(this.source.actorId)
      && candidate.config.permissions.includes('read') && candidate.config.permissions.includes('write'))
    if (!environment) throw new CoreError('ENVIRONMENT_DENIED', 'The selected work directory is not authorized for this Instance.')
    return environment
  }

  registerWorkDirectory(environment: ExecutionEnvironment) {
    if (environment.kind !== 'local' || environment.config.instanceId !== this.instanceId
      || !environment.config.allowedActorIds.includes(this.source.actorId)
      || !environment.config.permissions.includes('read') || !environment.config.permissions.includes('write')) {
      throw new CoreError('ENVIRONMENT_DENIED', 'The work directory must be a writable local Environment for this Instance.')
    }
    this.registerExecutionEnvironment(environment)
  }

  registerExecutionEnvironment(environment: ExecutionEnvironment) {
    if (environment.config.instanceId !== this.instanceId || !environment.config.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('ENVIRONMENT_DENIED', 'This Environment is not authorized for the current Instance and actor.')
    }
    const existing = this.environments.find(candidate => candidate.config.id === environment.config.id)
    if (existing && (existing.kind !== environment.kind || existing.config.root !== environment.config.root
      || existing.deviceId !== environment.deviceId || existing.deviceIncarnation !== environment.deviceIncarnation)) {
      throw new CoreError('ENVIRONMENT_CHANGED', 'An Environment ID cannot change its execution world.')
    }
    if (!existing) this.environments.push(environment)
  }

  unregisterExecutionEnvironment(environmentId: string) {
    const index = this.environments.findIndex(environment => environment.config.id === environmentId)
    if (index >= 0) this.environments.splice(index, 1)
  }

  async addWorkDirectory(command: MainAddress & { commandId: string; environment: ExecutionEnvironment }) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'commandId', 'environment'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A work directory registration accepts an Instance, command ID and Environment.')
    }
    if (command.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot register a work directory.')
    }
    identifier(command.commandId, 'commandId')
    const environment = command.environment
    if (!environment || environment.kind !== 'local' || environment.config.instanceId !== this.instanceId
      || !environment.config.allowedActorIds.includes(this.source.actorId)
      || !environment.config.permissions.includes('read') || !environment.config.permissions.includes('write')) {
      throw new CoreError('ENVIRONMENT_DENIED', 'The selected directory is not an authorized local Environment.')
    }
    const { id, root } = environment.config
    const fingerprint = createHash('sha256').update(canonicalJson(['product-directory-v1', this.instanceId, id, root])).digest('hex')
    const key = this.commandKey(`product-directory:${command.commandId}`)
    await commandTransaction(this.storage, this.instanceId, async transaction => {
      const prior = await transaction.get<{ fingerprint: string; id: string }>('instance-directory-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The directory command was reused for a different path.')
        return
      }
      const existing = await transaction.get<{ id: string; root: string }>('product-directory', id)
      if (existing && existing.root !== root) throw new CoreError('ENVIRONMENT_CHANGED', 'The work directory identity changed.')
      if (!existing) await transaction.insert('product-directory', id, { id, root, version: 1 })
      await transaction.insert('instance-directory-command', key, { fingerprint, id })
    })
    this.registerWorkDirectory(environment)
    return { id, root }
  }

  async getInstanceDirectory(request: MainAddress) {
    if (!request || request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This work directory is outside the authorized Main Instance.')
    }
    const current = await this.storage.transaction(this.instanceId, transaction => this.instanceDirectoryIn(transaction))
    if (!current) throw new CoreError('DELEGATION_UNAVAILABLE', 'No authorized local work directory is configured.')
    try { return { ...current, root: this.directoryEnvironment(current.environmentId).config.root } }
    catch (error) {
      if (!(error instanceof CoreError) || error.code !== 'ENVIRONMENT_DENIED') throw error
      return { ...current, root: null, unavailable: true as const }
    }
  }

  async setInstanceDirectory(command: MainAddress & { commandId: string; expectedRevision: number; environmentId: string }) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'commandId', 'expectedRevision', 'environmentId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A directory change accepts the Instance, command ID, revision and Environment only.')
    }
    if (command.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot change the Instance work directory.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.environmentId, 'environmentId')
    if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) throw new CoreError('INVALID_INPUT', 'The directory revision must be a nonnegative integer.')
    const environment = this.directoryEnvironment(command.environmentId)
    const fingerprint = createHash('sha256').update(canonicalJson(['instance-directory-v1', this.instanceId,
      command.environmentId, command.expectedRevision])).digest('hex')
    const key = this.commandKey(`instance-directory:${command.commandId}`)
    const result = await commandTransaction(this.storage, this.instanceId, async transaction => {
      const prior = await transaction.get<{ fingerprint: string; value: { revision: number; environmentId: string; updatedAt: number } }>('instance-directory-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The directory command was reused with different input.')
        return prior.value
      }
      const current = await this.instanceDirectoryIn(transaction)
      if ((current?.revision ?? 0) !== command.expectedRevision) throw new CoreError('DIRECTORY_REVISION_CONFLICT', 'The default work directory changed; refresh before saving.')
      const value = { revision: command.expectedRevision + 1, environmentId: environment.config.id, updatedAt: Date.now() }
      if (!await transaction.replace('instance-directory', 'default', value)) await transaction.insert('instance-directory', 'default', value)
      await transaction.insert('instance-directory-command', key, { fingerprint, value })
      return value
    })
    return { ...result, root: environment.config.root }
  }

  sendMainMessage(request: MainSend, authorize?: (tx: AsyncTx) => Promise<void>) {
    return this.dispatchMainMessage(request, authorize, false)
  }

  queueMainMessage(request: MainSend, authorize?: (tx: AsyncTx) => Promise<void>) {
    return this.dispatchMainMessage(request, authorize, true)
  }

  getMainInputReceipt(request: MainInputAddress, authorize?: (tx: AsyncTx) => Promise<void>) {
    return this.mainFor(request).inputReceipt(request, authorize)
  }

  private dispatchMainMessage(request: MainSend, authorize: ((tx: AsyncTx) => Promise<void>) | undefined, queued: boolean,
    record?: Parameters<MainConversation['queue']>[2]) {
    if (request.target !== undefined && !['local-only', 'remote-only', 'auto'].includes(request.target)) {
      throw new CoreError('INVALID_INPUT', 'A Main message target is local-only, remote-only or auto.')
    }
    if (request.workerNode !== undefined) this.assertAuthoringActor()
    let target = request.target
    if (request.environmentId !== undefined) {
      const environment = this.environments.find(candidate => candidate.config.id === request.environmentId
        && candidate.config.instanceId === this.instanceId && candidate.config.allowedActorIds.includes(this.source.actorId)
        && candidate.config.permissions.includes('read') && candidate.config.permissions.includes('write'))
      if (!environment) throw new CoreError('ENVIRONMENT_DENIED', 'The selected execution Environment is not authorized for this Instance.')
      if (request.target && request.target !== 'auto'
        && (request.target === 'local-only' && environment.kind !== 'local'
          || request.target === 'remote-only' && environment.kind !== 'remote')) {
        throw new CoreError('ENVIRONMENT_DENIED', 'The selected Environment does not match the Main message target.')
      }
      if (target === undefined) target = environment.kind === 'remote' ? 'remote-only' : 'local-only'
    }
    const main = this.mainFor(request)
    const accepted = { ...request, ...(target === undefined ? {} : { target }) }
    return queued ? main.queue(accepted, authorize, record) : main.send(accepted, authorize)
  }
  stopMainTurn(request: MainAddress & { commandId: string; messageId: string }, authorize?: (tx: AsyncTx) => Promise<void>) {
    return this.mainFor(request).stop(request, authorize)
  }
  async stopMainSessionTurn(request: { instanceId: string; sessionId: string }) {
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Main conversations are outside the authorized Instance.')
    }
    const binding = await this.getMainSession(request)
    if (!binding) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions can be stopped.')
    if (binding.mainSessionMode !== 'native') {
      throw new CoreError('MAIN_SESSION_REQUIRES_PRODUCT_HISTORY', 'Stop this Main conversation through product history.')
    }
    const page = await this.getMainConversation({ instanceId: request.instanceId,
      conversationId: binding.conversationId, limit: 1 })
    if (!page.activeTurn) throw new CoreError('MAIN_NOT_RUNNING', 'This Main conversation has no active turn.')
    const commandId = `native-main-stop-${createHash('sha256').update(canonicalJson([
      request.sessionId, page.activeTurn.messageId,
    ])).digest('hex')}`
    return this.stopMainTurn({ instanceId: request.instanceId, conversationId: binding.conversationId,
      commandId, messageId: page.activeTurn.messageId })
  }
  resumeMainInputs(request: MainAddress) { return this.mainFor(request).resume(request) }
  async schedulePendingMainInputs() {
    const conversations = await this.storage.transaction(this.instanceId, async tx => {
      const found = new Set<string>()
      let after: string | undefined
      while (true) {
        const page = await tx.scan<MainActiveCommand>('main-active-command', { limit: 100,
          ...(after === undefined ? {} : { after }) })
        for (const record of page.items) {
          const conversationId = pendingMainConversationId(record)
          if (conversationId) found.add(conversationId)
        }
        if (!page.cursor) break
        if (after !== undefined && page.cursor <= after) throw new CoreError('INCOMPLETE_STATE', 'The Main recovery cursor did not advance.')
        after = page.cursor
      }
      return found
    })
    for (const conversationId of conversations) {
      if (!conversationId) continue
      const address = { instanceId: this.instanceId, conversationId }
      try { await this.mainFor(address).schedulePendingInputs(address) }
      catch { /* Preserve this queue for recovery and continue opening the other conversations. */ }
    }
  }
  async directMainWork(request: WorkDirectionCommand) {
    await this.assertHostAdmission()
    return this.mainFor(request).directWork(request)
  }

  async workControl(endpoint: string, payload: Record<string, unknown>, client?: ClientIdentity) {
    this.checkNavigation(payload.instanceId as string)
    if (endpoint === 'work-control-command') await this.assertHostAdmission()
    const grant = client?.grants.find(entry => entry.instanceId === this.instanceId)
    const canCommand = (this.source.intake?.allowedRequesterIds ?? this.source.allowedActorIds).includes(this.source.actorId)
      && (!client || client.revokedAt === undefined && !!grant?.capabilities.includes('command'))
    return dispatchWorkControl(endpoint, payload, { instanceId: this.instanceId, storage: this.storage,
      actorId: this.source.actorId, clientId: client?.id, remote: !!client, canCommand, execution: this.execution, workerNodes: this.workerNodes,
      assertAdmissionIn: tx => this.assertHostAdmissionIn(tx),
      canRead: trigger => this.canReadTicket(trigger),
      bindingIn: async (tx, target) => (await this.conversationIndexIn(tx, target.conversationId)).binding })
  }

  async getMainWorkDetail(request: WorkDetailRequest, clientId?: string) {
    const { readIn } = await this.workDetailReader(request, clientId)
    return this.storage.transaction(this.instanceId, readIn)
  }

  resultAccess(clientId?: string) {
    return { remote: clientId !== undefined, canReadTicket: (trigger: Work['trigger']) => this.canReadTicket(trigger),
      deliveries: this.deliveries, personal: personalReviews(this.source.sourceInstanceId, this.source.actorId) }
  }

  async confirmResult(request: ConfirmResultRequest, clientId?: string) {
    this.checkNavigation(request.instanceId)
    return commandTransaction(this.storage, this.instanceId, async tx => {
      await this.assertHostAdmissionIn(tx)
      await navigationScope(tx, this.source.actorId, clientId, true)
      const { binding } = await this.conversationIndexIn(tx, request.conversationId)
      if (binding.mainId !== request.mainId) throw new CoreError('NOT_FOUND', 'The Main conversation is unavailable.')
      return confirmResultIn(tx, request, this.resultAccess(clientId))
    })
  }

  async adjustResult(request: AdjustmentLookup | AdjustmentRequest, submit: boolean, clientId?: string) {
    this.checkNavigation(request.instanceId)
    const access = this.resultAccess(clientId)
    const authorize = async (tx: AsyncTx, write = false) => {
      if (write) await this.assertHostAdmissionIn(tx)
      await navigationScope(tx, this.source.actorId, clientId, write)
      const { binding } = await this.conversationIndexIn(tx, request.conversationId)
      if (binding.mainId !== request.mainId) throw new CoreError('NOT_FOUND', 'The Main conversation is unavailable.')
      await this.assertTicketReadableIn(tx, request.ticketId)
    }
    const lookup = () => this.storage.transaction(this.instanceId, async tx => {
      await authorize(tx)
      return adjustmentReceipt(tx, request, access)
    })
    const prior = await lookup()
    if (!submit || prior.status === 'accepted') return prior
    if (!('route' in request)) throw new CoreError('INVALID_INPUT', 'Choose where to send the adjustment.')
    const prepared = await this.storage.transaction(this.instanceId, async tx => {
      await authorize(tx, true)
      return prepareAdjustment(tx, request, access)
    })
    const record = async (tx: AsyncTx, messageId: string, sequence: number) => {
      await authorize(tx, true)
      await recordAdjustment(tx, prepared, request, access, messageId, sequence)
    }
    if (request.route === 'direction') await this.mainFor(request).directWork(prepared.direction, record)
    else await this.dispatchMainMessage(prepared.input, undefined, true, record)
    return lookup()
  }

  private migrationAccess(clientId?: string) {
    return { environments: this.environments, actorId: this.source.actorId, sourceInstanceId: this.source.sourceInstanceId,
      clientId, jobs: this.jobs, subagents: this.subagents, previews: this.previews, effects: this.effects,
      processingPaused: this.processingPaused, registeredDirectories: !!this.workspaces }
  }

  private async workDetailReader(request: WorkDetailRequest, clientId?: string) {
    this.checkNavigation(request.instanceId)
    if (request.migrationCommandId !== undefined) {
      if (request.migration !== true) throw new CoreError('INVALID_INPUT', 'A migration receipt requires migration details.')
      identifier(request.migrationCommandId, 'migrationCommandId')
    }
    if (!this.workDelegation) throw new CoreError('DELEGATION_UNAVAILABLE', 'No authorized local workspace is configured.')
    const authorize = async (tx: AsyncTx) => {
      await navigationScope(tx, this.source.actorId, clientId)
      const { binding } = await this.conversationIndexIn(tx, request.conversationId)
      return binding
    }
    const binding = await this.storage.transaction(this.instanceId, authorize)
    const { card, briefGoal } = await this.workDelegation.detail(binding.mainId, request.workItemId)
    const readIn = async (tx: AsyncTx) => {
      const current = await authorize(tx)
      if (current.mainId !== binding.mainId) throw new CoreError('NOT_FOUND', 'The Main conversation is unavailable.')
      const detail = await mainWorkDetail(tx, request, current, card, briefGoal, clientId !== undefined)
      if (detail.ticketId) await this.assertTicketReadableIn(tx, detail.ticketId)
      const migration = request.migration === true ? await readWorkMigration(tx, card.control,
        { ...this.migrationAccess(clientId), migrationCommandId: request.migrationCommandId }) : undefined
      const access = this.resultAccess(clientId)
      const resultReview = request.resultReview === true ? await reviewWithAdjustments(tx, detail, access) : undefined
      const origin = await adjustmentOrigin(tx, detail, access)
      return { ...detail, ...(origin ? { adjustmentOrigin: origin } : {}), ...(migration ? { migration } : {}), ...(resultReview ? { resultReview } : {}),
        ...(request.directionHistory === true
          ? { directionHistory: await workDirectionIn(tx, detail, request, this.source, clientId) } : {}) }
    }
    return { mainId: binding.mainId, readIn }
  }

  private async runtimeHealthBindingIn(tx: AsyncTx, conversationId: string) {
    const binding = await this.conversationBindingIn(tx, conversationId)
    const index = await tx.get<MainConversationIndex>('main-conversation', conversationId)
    if (index && (index.mainId !== binding.mainId || index.conversationId !== conversationId)) {
      throw new CoreError('NOT_FOUND', 'The Main conversation changed.')
    }
    return binding
  }

  async runtimeHealthTarget(request: HealthRequest, clientId?: string) {
    this.assertProductStatusAccess(request.instanceId)
    return this.storage.transaction(this.instanceId, async tx => {
      await navigationScope(tx, this.source.actorId, clientId)
      const { conversationId, mainId } = await this.runtimeHealthBindingIn(tx, request.conversationId ?? 'main')
      return { conversationId, mainId }
    })
  }

  runtimeHealthRoles() {
    return this.roleConfig.currentView()
  }

  async runtimeWorkPage(mainId: string, request: HealthRequest) {
    this.assertProductStatusAccess(request.instanceId)
    const conversationId = request.conversationId ?? 'main'
    const readPosition = async (tx: AsyncTx) => {
      const binding = await this.runtimeHealthBindingIn(tx, conversationId)
      if (binding.mainId !== mainId) throw new CoreError('NOT_FOUND', 'The Main conversation changed.')
      const position = String((await tx.get<{ seq: number }>('client-journal', 'head'))?.seq ?? 0)
      return { binding, position }
    }
    const { position } = await this.storage.transaction(this.instanceId, readPosition)
    const page = await this.runtimeBoard?.boardPage(mainId, { limit: request.limit ?? 25,
      ...(request.after === undefined ? {} : { after: request.after }) })
    return this.storage.transaction(this.instanceId, async tx => {
      const current = await readPosition(tx)
      if (current.position !== position) throw new CoreError('WORK_VERSION_CHANGED', 'Work changed. Refresh to check the latest direction.')
      // Reading an old Main through MainConversation.state would migrate it during a health poll.
      const head = await tx.get<{ queuedInputs: number; lastStatus?: string; updatedAt: number; errorCode?: string }>(
        'main-health', `${mainPrefix(conversationId)}main`)
      const running = 'activeCommand' in current.binding && current.binding.activeCommand || head?.queuedInputs
        || head?.lastStatus === 'queued' || head?.lastStatus === 'running'
      const state: 'running' | 'degraded' | 'ready' = running ? 'running' : head?.lastStatus === 'failed' ? 'degraded' : 'ready'
      const main = { state, updatedAt: head?.updatedAt || Date.now(), ...(head?.errorCode ? { errorCode: head.errorCode } : {}) }
      const work = []
      for (const item of page?.items ?? []) {
        if (item.receipt.ticketId) await this.assertTicketReadableIn(tx, item.receipt.ticketId)
        const row = await healthWorkIn(tx, item, this.jobs, this.deliveries)
        if (row.ownerMainId !== mainId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Main conversation changed.')
        work.push(row)
      }
      return { position, main, work, cursor: page?.cursor }
    })
  }

  async recoverRuntimeDevices(online: (id: string) => Promise<boolean>) {
    if (!this.jobs || !this.execution) return
    const pending = await this.storage.transaction(this.instanceId, async tx => {
      await this.assertHostAdmissionIn(tx)
      return (await this.jobs!.remoteRecords(tx)).filter(job => !this.jobs!.hasLiveRange(job.id))
    })
    const devices = new Map<string, boolean>()
    const tickets = new Set<string>()
    for (const job of pending) {
      if (tickets.has(job.ticketId) || this.jobs.hasLiveRange(job.id)) continue
      if (!devices.has(job.environmentId)) devices.set(job.environmentId, await online(job.environmentId))
      if (!devices.get(job.environmentId)) continue
      try {
        await this.assertHostAdmission()
        await this.execution.reconcileRemoteWork(job.ticketId)
      } catch (error) {
        // A probe belongs to the expired epoch. The replacement will inspect the original job.
        if (error instanceof CoreError && (error.code === 'HOST_LEASED' || error.code === 'HOST_LEASE_EXPIRED')) return
        throw error
      }
      tickets.add(job.ticketId)
    }
  }

  async listMainWork(request: MainAddress & { after?: string; limit?: number }) {
    const { instanceId, after, limit } = request
    const binding = await this.mainFor(request).open(request)
    const page = await this.workDelegation?.boardPage(binding.mainId, {
      ...(after === undefined ? {} : { after }), ...(limit === undefined ? {} : { limit }),
    })
    if (!page) return { items: [] }
    const items = await this.storage.transaction(instanceId, async tx => {
      const records = []
      for (const card of page.items) {
        const ticketId = card.receipt.ticketId
        const reportId = card.outcome?.reportId
        const result = card.status === 'success' && ticketId && reportId
          ? (await this.deliveries.list(tx, ticketId)).findLast(delivery =>
            delivery.reportId === reportId && ['result', 'answer'].includes(delivery.purpose))
          : undefined
        const state = card.status === 'stopped' ? 'stopped'
          : card.status === 'success' && result?.state === 'sent' ? 'delivered'
            : card.status === 'success' && (!result || result.state === 'pending') ? 'waiting-delivery'
              : ['running', 'routing', 'accepted', 'pending'].includes(card.status) ? 'running' : 'waiting-human'
        const assignment = card.control?.assignment
        const detail = assignment?.state === 'stopping' || card.control?.stop?.state === 'stopping' ? 'stopping'
          : result?.state === 'unknown' || result?.state === 'dropped' ? result.state : card.status
        records.push({ id: card.brief.workItemId, workBriefId: card.brief.id, goal: card.brief.goal, createdAt: card.brief.createdAt,
          ...(card.control ? { directionVersion: card.control.ticketVersion } : {}),
          summary: card.update?.summary ?? card.outcome?.summary ?? card.receipt.nextStep, state, detail, status: card.status,
          ...(ticketId ? { ticketId } : {}),
          ...(card.control?.attention ? { question: { workItemId: card.control.workItemId, ticketId: card.control.ticketId,
            ticketVersion: card.control.ticketVersion, assignment: card.control.assignment, attention: card.control.attention,
            permissions: { actorId: card.control.permissions.actorId, canAnswer: card.control.permissions.canAnswer } } } : {}),
          ...(ticketId && card.control?.permissions.canStop ? { stop: { expectedTicketVersion: card.control.ticketVersion,
            ...(assignment ? { expectedGeneration: assignment.generation } : {}) } } : {}),
          ...(card.followUps?.length ? { notes: card.followUps.map(({ id, text }) => ({ id, text })) } : {}),
        })
      }
      return records
    })
    return { items, ...(page.cursor ? { cursor: page.cursor } : {}) }
  }

  private workBoardOptions(clientId?: string): Parameters<typeof readWorkBoard>[1] {
    return { storage: this.storage, actorId: this.source.actorId,
      sourceInstanceId: this.source.sourceInstanceId, deliveries: this.deliveries, clientId,
      canAnswer: !clientId?.startsWith('phone:'), conversationIn: (tx, id) => this.conversationIndexIn(tx, id),
      canReadTicket: trigger => this.canReadTicket(trigger), personal: personalReviews(this.source.sourceInstanceId, this.source.actorId) }
  }

  async workBoard(request: WorkBoardRequest, clientId?: string, channels: SourceCenterChannels = {}) {
    this.checkNavigation(request.instanceId)
    const options = { ...this.workBoardOptions(clientId), sourceAccess: this.sourceCenterOptions(channels, clientId),
      environments: this.environments }
    return readWorkBoard(request, options)
  }

  async workTimeline(request: WorkTimelineRequest, clientId?: string) {
    this.checkNavigation(request.instanceId)
    return readWorkTimeline(request, this.workBoardOptions(clientId))
  }

  async workHistory(request: WorkHistoryRequest, clientId?: string) {
    this.checkNavigation(request.instanceId)
    return readWorkHistory(request, this.workBoardOptions(clientId))
  }

  async returnSummary(request: ReturnSummaryRequest, clientId?: string) {
    this.checkNavigation(request.instanceId)
    return readReturnSummary(request, this.workBoardOptions(clientId))
  }

  async activityCursor(request: ActivityCursorRequest, clientId?: string) {
    this.checkNavigation(request.instanceId)
    return markReturnSummaryRead(request, this.workBoardOptions(clientId))
  }

  async decisionCenter(request: DecisionCenterRequest, client?: ClientIdentity, approvals?: DecisionCenterOptions['approvals']) {
    this.checkNavigation(request.instanceId)
    const proposals = client ? undefined : await this.getMainSupervisorProposals({ instanceId: request.instanceId })
    return readDecisionCenter(request, { ...this.workBoardOptions(client?.id), client, approvals, proposals })
  }

  private sourceCenterOptions(channels: SourceCenterChannels, clientId?: string) {
    return createSourceCenterAccess({ storage: this.storage, source: this.source, clientId, deliveries: this.deliveries,
      conversationIn: (tx, id) => this.conversationIndexIn(tx, id), canReadTicket: trigger => this.canReadTicket(trigger) }, channels)
  }

  async sourceCenter(request: SourceCenterRequest, channels: SourceCenterChannels, clientId?: string) {
    this.checkNavigation(request.instanceId)
    return readSourceCenter(request, this.sourceCenterOptions(channels, clientId))
  }

  async collaborationSummary(request: CollaborationOverviewRequest, clientId?: string,
    approvals?: CollaborationOverviewOptions['approvals']) {
    this.checkNavigation(request.instanceId)
    const proactive = this.proactiveOptions
    const preparations = proactive && request.scope === 'all' && !clientId
      ? await this.storage.transaction(this.instanceId, tx => preparationReviewNotices(tx, { actorId: this.source.actorId, proactive })) : []
    return readCollaborationOverview(request, { ...this.workBoardOptions(clientId), preparations,
      ...(!clientId && approvals ? { approvals } : {}) })
  }

  private async roleBindingIn(tx: AsyncTx, request: MainAddress, clientId?: string) {
    this.checkNavigation(request.instanceId)
    if (clientId) await navigationScope(tx, this.source.actorId, clientId)
    return this.conversationBindingIn(tx, request.conversationId ?? 'main')
  }

  async mainWorkMembers(request: MainAddress, clientId?: string) {
    return this.storage.transaction(this.instanceId, async tx => {
      const binding = await this.roleBindingIn(tx, request, clientId)
      return roleNavigation(tx, binding, trigger => this.canReadTicket(trigger))
    })
  }

  async observeRouter(request: MainAddress & { workBriefId?: string }, clientId?: string, channels?: SourceCenterChannels) {
    return this.storage.transaction(this.instanceId, async tx => {
      const binding = await this.roleBindingIn(tx, request, clientId)
      return routerObservation(tx, binding, trigger => this.canReadTicket(trigger), request.workBriefId, this.source,
        channels && this.sourceCenterOptions(channels, clientId))
    })
  }

  async observeWorker(request: WorkerObservationRequest, clientId?: string) {
    const binding = await this.storage.transaction(this.instanceId, tx => this.roleBindingIn(tx, request, clientId))
    const remote = clientId !== undefined
    const result = await readWorkerObservation(request, { binding, storage: this.storage,
      observations: this.workObservations, canReadTicket: trigger => this.canReadTicket(trigger), remote,
      access: address => this.observationAccess(address, remote) })
    const current = await this.storage.transaction(this.instanceId, tx => this.roleBindingIn(tx, request, clientId))
    if (current.mainId !== binding.mainId) throw new CoreError('NOT_FOUND', 'The Worker is no longer part of this conversation.')
    return result
  }

  async getMainConversation(request: MainAddress & { limit?: number; after?: number }, localDetails = false) {
    const page = await this.mainFor(request).page(request, localDetails)
    return { ...page, works: this.workDelegation ? await this.workDelegation.list(page.mainId, page.messages) : [] as MainWorkCard[],
      sources: await this.mainSourceViews((await this.mainSources.list(page.mainId, { limit: 20 })).items) }
  }

  async getRecentMainConversation(request: MainAddress & { limit?: number; before?: number }, localDetails = false) {
    const page = await this.mainFor(request).recentPage(request, localDetails)
    return { ...page, works: this.workDelegation ? await this.workDelegation.list(page.mainId, page.messages) : [] as MainWorkCard[],
      sources: await this.mainSourceViews((await this.mainSources.list(page.mainId, { limit: 20 })).items) }
  }

  async getMainSources(request: MainAddress & { limit?: number; after?: string }) {
    if (!request || Object.keys(request).some(key => !['instanceId', 'conversationId', 'limit', 'after'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Main source history accepts an Instance and a bounded page.')
    }
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Main source history is outside the authorized Instance.')
    }
    const binding = await this.mainFor(request).open(request)
    const page = await this.mainSources.list(binding.mainId, { ...(request.limit === undefined ? {} : { limit: request.limit }),
      ...(request.after === undefined ? {} : { after: request.after }) })
    return { ...page, items: await this.mainSourceViews(page.items) }
  }

  async getMainSourceDeliveries(request: MainAddress & { sourceId: string; after?: string; limit?: number }): Promise<MainSourceDeliveryPage> {
    if (!request || Object.keys(request).some(key => !['instanceId', 'conversationId', 'sourceId', 'after', 'limit'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Source deliveries accept an Instance, source ID and bounded page.')
    }
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Source deliveries are outside the authorized Main Instance.')
    }
    identifier(request.sourceId, 'sourceId')
    const limit = request.limit ?? 10
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || request.after !== undefined && request.after.length > 1024) {
      throw new CoreError('INVALID_INPUT', 'Source delivery history accepts 1–100 rows and a bounded cursor.')
    }
    const binding = await this.mainFor(request).open(request)
    return this.storage.transaction(this.instanceId, async transaction => {
      const handoff = await this.mainSources.get(transaction, request.sourceId)
      if (!handoff || handoff.mainId !== binding.mainId) throw new CoreError('NOT_FOUND', 'The Main source handoff is unavailable.')
      return this.sourceDeliveryPage(transaction, handoff, request.after, limit)
    })
  }

  private mainSourceViews(handoffs: MainSourceHandoff[]): Promise<MainSourceView[]> {
    return this.storage.transaction(this.instanceId, async transaction => Promise.all(handoffs.map(async handoff => {
      const split = handoff.workBriefId ? await transaction.get<{ itemIds: string[] }>('work-split', handoff.workBriefId) : undefined
      const workItemIds = split?.itemIds ?? []
      const receipts = await Promise.all(workItemIds.map(id => transaction.get<{ ticketId?: string }>('work-receipt', id)))
      const ticketIds = [...new Set(receipts.flatMap(receipt => receipt?.ticketId ? [receipt.ticketId] : []))]
      const deliveryPage = this.deliveryPage(ticketIds, await Promise.all(ticketIds.map(ticketId => this.deliveries.list(transaction, ticketId))), undefined, 10)
      const conditions = (await Promise.all(ticketIds.map(ticketId => this.deliveryState.list(transaction, ticketId)))).flat()
        .map(condition => ({ ticketId: condition.ticketId, number: condition.number, state: condition.state,
          ...(condition.result ? { result: condition.result } : {}), ...(condition.reason ? { reason: condition.reason } : {}) }))
      const sourceReply = ticketIds.length === 0 ? await this.sourceReplyView(transaction, handoff) : undefined
      const deliveries = sourceReply ? [sourceReply, ...deliveryPage.items].slice(0, 10) : deliveryPage.items
      return { ...structuredClone(handoff), workItemIds, ticketIds, deliveries,
        deliveryHasMore: deliveryPage.hasMore || deliveries.length > 10, ...(deliveryPage.cursor ? { deliveryCursor: deliveryPage.cursor } : {}), conditions }
    })))
  }

  private async sourceDeliveryPage(transaction: AsyncTx, handoff: MainSourceHandoff, after: string | undefined, limit: number) {
    const split = handoff.workBriefId ? await transaction.get<{ itemIds: string[] }>('work-split', handoff.workBriefId) : undefined
    const receipts = await Promise.all((split?.itemIds ?? []).map(id => transaction.get<{ ticketId?: string }>('work-receipt', id)))
    const ticketIds = [...new Set(receipts.flatMap(receipt => receipt?.ticketId ? [receipt.ticketId] : []))]
    const page = this.deliveryPage(ticketIds, await Promise.all(ticketIds.map(ticketId => this.deliveries.list(transaction, ticketId))), after, limit)
    const sourceReply = ticketIds.length === 0 ? await this.sourceReplyView(transaction, handoff) : undefined
    if (!sourceReply || after) return page
    return { items: [sourceReply, ...page.items].slice(0, limit), ...(page.cursor ? { cursor: page.cursor } : {}), hasMore: page.hasMore }
  }

  private async sourceReplyView(transaction: AsyncTx, handoff: MainSourceHandoff): Promise<MainSourceDeliveryView | undefined> {
    const reply = await transaction.get<{ id: string; effectId: string; effectGeneration: string; createdAt: number; destination: MainSourceDeliveryView['destination'] }>(
      'main-source-reply', `main-source-reply:${handoff.id}`)
    if (!reply) return undefined
    const receipt = await transaction.get<{ state: 'pending' | 'done' | 'failed' | 'unknown' | 'superseded'; delivery?: 'pending' | 'sent' | 'dropped' | 'unknown'; attempts?: number; reason?: string }>(
      'effect-receipt', JSON.stringify([reply.effectId, reply.effectGeneration]))
    const state = receipt?.delivery ?? (receipt?.state === 'done' ? 'sent' : receipt?.state === 'unknown' ? 'unknown' : receipt?.state === 'failed' ? 'dropped' : 'pending')
    return { id: reply.id, ticketId: handoff.id, sequence: 0, createdAt: reply.createdAt, purpose: 'result', state,
      reconcileRequired: state === 'unknown', ...(receipt?.attempts === undefined ? {} : { attempts: receipt.attempts }),
      ...(receipt?.reason ? { reason: receipt.reason } : {}), destination: reply.destination }
  }

  private deliveryPage(ticketIds: string[], histories: DeliveryView[][], after: string | undefined, limit: number): MainSourceDeliveryPage {
    const all = histories.flat().sort((left, right) => right.createdAt - left.createdAt || right.sequence - left.sequence
      || left.ticketId.localeCompare(right.ticketId) || left.id.localeCompare(right.id))
    let start = 0
    if (after) {
      let decoded: unknown
      try { decoded = JSON.parse(Buffer.from(after, 'base64url').toString('utf8')) } catch { throw new CoreError('INVALID_INPUT', 'Use a source-delivery cursor from this Main source.') }
      if (!Array.isArray(decoded) || decoded.length !== 4 || decoded.some(value => typeof value !== 'string' && typeof value !== 'number')) {
        throw new CoreError('INVALID_INPUT', 'Use a source-delivery cursor from this Main source.')
      }
      const [createdAt, ticketId, sequence, id] = decoded
      const index = all.findIndex(delivery => delivery.createdAt === createdAt && delivery.ticketId === ticketId
        && delivery.sequence === sequence && delivery.id === id && ticketIds.includes(delivery.ticketId))
      if (index < 0) throw new CoreError('INVALID_INPUT', 'The source-delivery cursor is no longer valid.')
      start = index + 1
    }
    const items = all.slice(start, start + limit).map(delivery => ({ id: delivery.id, ticketId: delivery.ticketId, sequence: delivery.sequence,
      createdAt: delivery.createdAt, purpose: delivery.purpose, state: delivery.state, reconcileRequired: delivery.reconcileRequired,
      ...(delivery.attempts === undefined ? {} : { attempts: delivery.attempts }), ...(delivery.reason ? { reason: delivery.reason } : {}),
      ...(delivery.platformReceipt ? { platformReceipt: delivery.platformReceipt } : {}),
      destination: delivery.destination }))
    const hasMore = start + items.length < all.length
    const last = items.at(-1)
    const cursor = hasMore && last ? Buffer.from(JSON.stringify([last.createdAt, last.ticketId, last.sequence, last.id])).toString('base64url') : undefined
    return { items, hasMore, ...(cursor ? { cursor } : {}) }
  }

  async getMainWorkPlan(request: MainAddress & { workBriefId: string }) {
    if (!this.workDelegation) throw new CoreError('DELEGATION_UNAVAILABLE', 'No authorized local workspace is configured.')
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This WorkBrief is outside the authorized Main Instance.')
    }
    const binding = await this.mainFor(request).open(request)
    return this.workDelegation.plan(binding.mainId, request.workBriefId)
  }

  async planAction(endpoint: PlanActionEndpoint, request: Record<string, unknown>): Promise<unknown> {
    const result = await dispatchPlanAction(endpoint, request, {
      storage: this.storage, instanceId: this.instanceId, source: this.source, environments: this.environments,
      effects: this.effects, sessions: this.sessions, roles: () => this.getRoleConfig(),
      authorize: async (tx, conversationId, mainId) => {
        await this.assertHostAdmissionIn(tx)
        const { binding, index } = await this.conversationIndexIn(tx, conversationId)
        if (!this.source.allowedActorIds.includes(this.source.actorId) || binding.mainId !== mainId
          || !(await activeConversations(tx, await navigationScope(tx, this.source.actorId), [index])).length) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Open the original authorized Main conversation.')
        }
        if (endpoint !== 'work-plan-status' && this.processingPaused) throw new CoreError('EXECUTION_PAUSED', 'Resume planning first.')
      },
      attach: (tx, change) => this.inputs.attachMainFollowUp(tx, change),
    })
    if (endpoint !== 'work-plan-status') this.effects.wake()
    return result
  }

  async reviseMainWorkPlan(request: PlanRevisionRequest) {
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This plan is outside the current authorization.')
    }
    const revised = await revisePlan(this.storage, request, { kind: 'authorized-main-actor', actorId: this.source.actorId,
      sourceInstanceId: this.source.sourceInstanceId }, async tx => {
      await this.assertHostAdmissionIn(tx)
      const { binding, index } = await this.conversationIndexIn(tx, request.conversationId ?? 'main')
      if (binding.mainId !== request.mainId || !(await activeConversations(tx,
        await navigationScope(tx, this.source.actorId), [index])).length) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This Main cannot revise that work.')
      }
      if (this.processingPaused || await isExecutionPaused(tx, { workBriefId: request.workBriefId })) {
        throw new CoreError('EXECUTION_PAUSED', 'Resume the work before revising the plan.')
      }
    }, (tx, change) => this.inputs.attachMainFollowUp(tx, change))
    this.effects.wake()
    return revised
  }

  async getMainWorkCard(request: MainAddress & { workItemId: string }): Promise<MainWorkCard> {
    if (!this.workDelegation) throw new CoreError('DELEGATION_UNAVAILABLE', 'No authorized local workspace is configured.')
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This work item is outside the authorized Main Instance.')
    }
    const binding = await this.mainFor(request).open(request)
    const result = await this.workDelegation.query(binding.mainId, { workItemId: request.workItemId })
    if (!result || !('brief' in result)) throw new CoreError('INCOMPLETE_STATE', 'The work item projection is unavailable.')
    return result
  }

  async readMainEvidence(request: MainAddress & { workItemId: string; ref: Omit<ContextRef, 'ticketId'>;
    after?: string; maxBytes?: number }): Promise<MainEvidenceCard> {
    if (!request || Object.keys(request).some(key => !['instanceId', 'conversationId', 'workItemId', 'ref', 'after', 'maxBytes'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Main evidence accepts one authorized work item and a bounded reference page.')
    }
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Main evidence is outside the authorized Instance.')
    }
    if (!request.ref || typeof request.ref !== 'object' || Array.isArray(request.ref)) {
      throw new CoreError('INVALID_INPUT', 'Main evidence needs one context reference.')
    }
    if (Object.keys(request.ref).some(key => !['kind', 'id', 'threadId', 'objectId'].includes(key))
      || !['ticket', 'trigger', 'decision', 'mandate', 'report', 'attention', 'delivery', 'source-event', 'source-thread'].includes(request.ref.kind)) {
      throw new CoreError('INVALID_INPUT', 'Main evidence accepts one known context reference shape.')
    }
    if (!this.workDelegation) throw new CoreError('DELEGATION_UNAVAILABLE', 'Main evidence requires authorized local work.')
    const binding = await this.mainFor(request).open(request)
    return this.workDelegation.evidence(binding.mainId, {
      workItemId: request.workItemId,
      ref: request.ref,
      ...(request.after === undefined ? {} : { after: request.after }),
      ...(request.maxBytes === undefined ? {} : { maxBytes: request.maxBytes }),
    })
  }

  private async observationAccess(request: ContextObservationRequest, remote: boolean): Promise<ContextObservationAccess> {
    if (!this.workObservations || request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This context is outside the authorized Main Instance.')
    }
    if (remote) return { remote: true, readOnly: true }
    const currentCapabilities = await this.storage.transaction(this.instanceId, async tx => {
      const target = await this.workObservations!.contextTarget(tx, request)
      const { workspace, workItemId } = target
      if (workspace) {
        if (!this.workspaces) return []
        try { await this.workspaces.assertCurrentIn(tx, workspace) } catch { return [] }
      }
      // The library resolves a work item's live Assignment, which can differ from the selected generation.
      const environmentId = target.environmentId ?? workspace?.environmentId
      if (workspace && workspace.environmentId !== environmentId) return []
      const environment = environmentId && this.environments.find(item => item.config.id === environmentId)
      if (environmentId && (!environment || !environment.config.allowedActorIds.includes(this.source.actorId))) return []
      try {
        return await this.capabilityLibrary?.availableIn(tx, { role: target.role, ...(workItemId ? { workItemId } : {}),
          ...(workspace ? { workspaceIds: [workspace.workspaceId], projectIds: [workspace.projectId] } : {}),
          ...(environment ? { environmentId: environment.config.id, environmentKind: environment.kind } : {}) })
      } catch (error) {
        if (error instanceof CoreError && error.code === 'ENVIRONMENT_DENIED') return []
        throw error
      }
    })
    const authorizeEvidence: NonNullable<ContextObservationAccess['authorizeEvidence']> = async (tx, scope, tool) => {
      const target = await this.workObservations!.contextTarget(tx, request)
      if (target.role !== scope.role || target.ticketId !== scope.ticketId || !target.ranges.some(range =>
        range.sessionId === scope.sessionId && (scope.generation === undefined || range.generation === scope.generation))) return false
      if (/source|attachment|asset|browser|computer|remote|shell|command|terminal/iu.test(tool)) return false
      if (target.workBriefId) {
        const brief = await tx.get<MainWorkBrief>('work-brief', target.workBriefId)
        if (!brief || brief.sourceHandoffId) return false
        if (brief.workspace) {
          if (!this.workspaces) return false
          try { await this.workspaces.assertCurrentIn(tx, brief.workspace) } catch { return false }
        }
      }
      if (!scope.ticketId) return true
      const ticket = await tx.get<Work['ticket']>('ticket', scope.ticketId)
      const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
      if (!trigger || !this.canReadTicket(trigger) || ticket?.constraint?.kind === 'stopped' || trigger.proactive
        || trigger.deliveryOrigin || trigger.pathGrants?.length) return false
      const { assignment } = target
      if (!assignment?.environment || assignment.ticketId !== scope.ticketId || assignment.generation !== scope.generation
        || assignment.sessionId !== scope.sessionId) return false
      const environment = this.environments.find(item => item.config.id === assignment.environment?.id)
      return !!environment && environment.kind === 'local' && sameEnvironment(assignment.environment, environment)
        && environment.config.allowedActorIds.includes(this.source.actorId) && environment.config.permissions.includes('read')
    }
    return { ...(currentCapabilities ? { currentCapabilities } : {}),
      ...(this.sessions ? { contextWindowPolicy: this.sessions.getContextWindowPolicy() } : {}),
      authorizeEvidence, authorizeCheckpoint: (tx, scope) => authorizeEvidence(tx, scope, 'checkpoint') }
  }

  async observeContext(request: ContextObservationRequest, remote = false) {
    const access = await this.observationAccess(request, remote)
    return this.workObservations!.context(request, access)
  }

  async observeContextEvidence(request: ContextObservationEvidenceRequest, remote = false) {
    const access = await this.observationAccess(request, remote)
    return this.workObservations!.contextEvidence(request, access)
  }

  async observeContextEvidenceChain(request: ContextEvidenceChainRequest, remote = false) {
    const access = await this.observationAccess(request, remote)
    return readContextEvidenceChain(request, { storage: this.storage, observations: this.workObservations!, access,
      originalInput: (mainId, messageId, sequence) => this.mainFor(request).originalInput(mainId, messageId, sequence) })
  }

  async getWorkObservations(request: MainAddress & { limit?: number; after?: string; query?: string }) {
    if (!request || Object.keys(request).some(key => !['instanceId', 'conversationId', 'limit', 'after', 'query'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Work activity accepts an Instance, a bounded page and an optional search.')
    }
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Work activity is outside the authorized Main Instance.')
    }
    const binding = await this.mainFor(request).open(request)
    if (!this.workObservations) return { items: [] }
    return this.workObservations.list(binding.mainId, {
      ...(request.limit === undefined ? {} : { limit: request.limit }),
      ...(request.after === undefined ? {} : { after: request.after }),
      ...(request.query === undefined ? {} : { query: request.query }),
    })
  }

  async readWorkObservation(request: MainAddress & { observationId: string; generation?: string; after?: number; limit?: number }) {
    if (!request || Object.keys(request).some(key => !['instanceId', 'conversationId', 'observationId', 'generation', 'after', 'limit'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Work observation history accepts one authorized observation and a bounded page.')
    }
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Work observation history is outside the authorized Main Instance.')
    }
    if (!this.workObservations) throw new CoreError('NOT_FOUND', 'The requested work observation is unavailable.')
    const binding = await this.mainFor(request).open(request)
    return this.workObservations.read(binding.mainId, { observationId: request.observationId,
      ...(request.generation === undefined ? {} : { generation: request.generation }),
      ...(request.after === undefined ? {} : { after: request.after }),
      ...(request.limit === undefined ? {} : { limit: request.limit }) })
  }

  async readWorkObservationDetail(request: MainAddress & { observationId: string; generation?: string;
    detailId: string; offset?: number; limit?: number }) {
    if (!request || Object.keys(request).some(key =>
      !['instanceId', 'conversationId', 'observationId', 'generation', 'detailId', 'offset', 'limit'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Work detail accepts one authorized observation and a bounded page.')
    }
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Work detail is outside the authorized Main Instance.')
    }
    if (!this.workObservations) throw new CoreError('NOT_FOUND', 'The requested work detail is unavailable.')
    const binding = await this.mainFor(request).open(request)
    return this.workObservations.detail(binding.mainId, {
      observationId: request.observationId,
      detailId: request.detailId,
      ...(request.generation === undefined ? {} : { generation: request.generation }),
      ...(request.offset === undefined ? {} : { offset: request.offset }),
      ...(request.limit === undefined ? {} : { limit: request.limit }),
    })
  }

  async getRoleConfig(): Promise<RoleConfigView> {
    const config = await this.roleConfig.ensure()
    this.roleConfigRevision = config.revision
    this.applyRoleRoutes(config)
    return config
  }

  async updateRoleConfig(command: { commandId: string; expectedRevision: number; roles: RoleConfig }, options: RoleChecks = {}): Promise<RoleConfigView> {
    const current = await this.getRoleConfig()
    if (!command || Object.keys(command).some(key => !['commandId', 'expectedRevision', 'roles'].includes(key))) throw new CoreError('INVALID_INPUT', 'A role configuration update accepts commandId, expectedRevision and roles only.')
    identifier(command.commandId, 'commandId')
    this.assertAuthoringActor()
    const resolved = resolveRoleModels(structuredClone(command.roles))
    validateRoleConfig(resolved)
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['role-config-v1', command.expectedRevision, command.roles])).digest('hex')
    const prior = await this.storage.transaction(this.instanceId,
      transaction => transaction.get<{ fingerprint: string; revision: number }>('work-command', commandKey))
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The role configuration command was reused with different input.')
      return await this.roleConfig.atRevision(prior.revision) ?? await this.roleConfig.currentView()
    }
    if (current.revision !== command.expectedRevision) throw new CoreError('CONFIG_REVISION_CONFLICT', 'The role configuration changed after this update was prepared.')
    const roles = await verifyRoleModels(resolved, current, options)
    const result = await commandTransaction(this.storage, this.instanceId, async transaction => {
      const committed = await transaction.get<{ fingerprint: string; revision: number }>('work-command', commandKey)
      if (committed) {
        if (committed.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The role configuration command was reused with different input.')
        return { revision: committed.revision, replayed: true }
      }
      const view = await this.roleConfig.write(transaction, command.expectedRevision, roles)
      await transaction.insert('work-command', commandKey, { fingerprint, revision: view.revision })
      return { revision: view.revision, replayed: false, view }
    })
    if (!('view' in result) || !result.view) return await this.roleConfig.atRevision(result.revision) ?? await this.roleConfig.currentView()
    const view = result.view
    this.roleConfigRevision = view.revision
    this.applyRoleRoutes(view)
    return view
  }

  getRoleConfigUses(sessionId: string): Promise<RoleConfigUse[]> {
    return this.roleConfig.uses(sessionId)
  }

  getRecentRoleConfigUses(limit = 50): Promise<RoleConfigUse[]> {
    return this.roleConfig.recentUses(limit)
  }

  private assertProductStatusAccess(instanceId: string) {
    if (instanceId !== this.instanceId || this.source.sourceInstanceId !== 'product-desktop'
      || (this.source.kind ?? 'desktop') !== 'desktop' || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Product settings belong to another Instance or actor.')
    }
  }

  async getProductUsage(request: { instanceId: string; from?: number; to?: number }, hourly = false): Promise<ProductUsageReport> {
    this.assertProductStatusAccess(request?.instanceId)
    return this.productUsage.read(hourly, request)
  }

  async getProductStatus(request: { instanceId: string }) {
    this.assertProductStatusAccess(request?.instanceId)
    const [main, configuration, processing, effects] = await Promise.all([
      this.getMainConversation({ instanceId: this.instanceId, limit: 1 }),
      this.getRoleConfig(),
      this.storage.transaction(this.instanceId, tx => tx.get<ProcessingState>('processing-state', this.processingKey())),
      this.effects.status(),
    ])
    return {
      main: main.health,
      processingPaused: processing?.paused ?? false,
      roles: { main: configuration.roles.main?.model.provider !== undefined && configuration.roles.main.model.provider !== 'unconfigured',
        router: configuration.roles.router.model.provider !== 'unconfigured', worker: configuration.roles.worker.model.provider !== 'unconfigured' },
      roleRevision: configuration.revision,
      effects,
    }
  }

  getRoleConfigHistory(limit = 20) {
    return this.roleConfig.history(limit)
  }

  private assertPresetAccess(instanceId: string, write = false) {
    if (instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot access presets in this Instance.')
    }
    if (write) this.assertAuthoringActor()
  }

  createRolePreset(command: { instanceId: string; commandId: string; preset: unknown }) {
    this.assertPresetAccess(command?.instanceId, true)
    identifier(command.commandId, 'commandId')
    return this.rolePresets.create({ ...command, commandId: this.commandKey(command.commandId) })
  }

  getRolePreset(request: { instanceId: string; presetId: string }) {
    this.assertPresetAccess(request?.instanceId)
    return this.rolePresets.get(request)
  }

  listRolePresets(request: { instanceId: string; after?: string; limit?: number }) {
    this.assertPresetAccess(request?.instanceId)
    return this.rolePresets.list(request)
  }

  listWorkerProfiles(instanceId: string) {
    this.assertPresetAccess(instanceId)
    return this.workerProfiles.list()
  }

  workerModelCatalog(instanceId: string) {
    this.assertPresetAccess(instanceId)
    if (!this.sessions) throw new CoreError('UNAVAILABLE', 'Connect a model provider before selecting a Worker model.')
    return workerModelCatalog(this.sessions.context)
  }

  async previewRunPreset(instanceId: string, draft: RunPresetDraft) {
    this.assertPresetAccess(instanceId)
    if (!this.usageBudgets || !this.slots || !this.sessions) throw new CoreError('UNAVAILABLE', 'The Host requires model budgets and execution limits.')
    const [current, catalog] = await Promise.all([this.getRoleConfig(), this.workerModelCatalog(instanceId)])
    const provider = this.sessions.context.get('llm')
    if (!provider) throw new CoreError('UNAVAILABLE', 'The public model service is unavailable on this Host.')
    const models = await Promise.all(catalog.map(async item => {
      const info = await provider.resolveModelInfo?.(item.provider, item.model).catch(() => undefined)
      return { provider: item.provider, model: item.model,
        ...(info?.context?.contextWindow ? { contextWindow: info.context.contextWindow } : {}),
        ...(info?.defaultMaxTokens ? { outputTokens: info.defaultMaxTokens } : {}) }
    }))
    return runPresetPreview(current, draft, models, this.usageBudgets, this.slots.maxSlots)
  }

  async applyRunPreset(instanceId: string, input: RunPresetSave, checks: RoleChecks = {}) {
    this.assertPresetAccess(instanceId, true)
    const command = structuredClone(input)
    identifier(command.commandId, 'commandId')
    const fingerprint = createHash('sha256').update(canonicalJson(['run-preset-v1', command])).digest('hex')
    const key = this.commandKey(command.commandId)
    const previous = async (tx: AsyncTx) => {
      const receipt = await tx.get<{ fingerprint: string; application?: RunPresetApplication }>('work-command', key)
      if (!receipt) return
      if (receipt.fingerprint !== fingerprint || !receipt.application) throw new CoreError('IDENTITY_CONFLICT', 'This preset command has different input.')
      return receipt.application
    }
    const prior = await this.storage.transaction(instanceId, previous)
    if (prior) return prior
    const preview = await this.previewRunPreset(instanceId, command.draft)
    if (preview.revision !== command.expectedRevision) throw new CoreError('CONFIG_REVISION_CONFLICT', 'The role configuration changed. Keep this draft and refresh its preview.')
    const roles = await verifyRoleModels(preview.roles, await this.getRoleConfig(), checks)
    const result = await commandTransaction(this.storage, instanceId, async tx => {
      await this.assertHostAdmissionIn(tx)
      const application = await previous(tx)
      if (application) return application
      const budget = await applyRunBudgetIn(tx, preview, command.expectedBudgetRevision)
      const view = await this.roleConfig.write(tx, command.expectedRevision, roles)
      const applied: RunPresetApplication = { mode: command.draft.mode, revision: view.revision,
        budget: { id: budget.id, revision: budget.revision }, appliedAt: Date.now() }
      await tx.insert('work-command', key, { fingerprint, application: applied })
      return applied
    })
    await this.getRoleConfig()
    return result
  }

  createWorkerProfile(command: { instanceId: string; commandId: string; profile: unknown }) {
    this.assertPresetAccess(command?.instanceId, true)
    identifier(command.commandId, 'commandId')
    return this.workerProfiles.save(this.commandKey(command.commandId), command.profile, 0)
  }

  updateWorkerProfile(command: { instanceId: string; commandId: string; expectedRevision: number; profile: unknown }) {
    this.assertPresetAccess(command?.instanceId, true)
    identifier(command.commandId, 'commandId')
    if (!(command.expectedRevision > 0)) throw new CoreError('INVALID_INPUT', 'Choose the saved profile revision.')
    return this.workerProfiles.save(this.commandKey(command.commandId), command.profile, command.expectedRevision)
  }

  deleteWorkerProfile(command: { instanceId: string; commandId: string; expectedRevision: number; profileId: string }) {
    this.assertPresetAccess(command?.instanceId, true)
    identifier(command.commandId, 'commandId')
    return this.workerProfiles.delete(this.commandKey(command.commandId), command.profileId, command.expectedRevision)
  }

  previewRolePreset(command: { instanceId: string; commandId: string; copy: LegacyPresetCopy }) {
    this.assertPresetAccess(command?.instanceId, true)
    identifier(command.commandId, 'commandId')
    return this.rolePresets.recordPreview({ ...command, commandId: this.commandKey(command.commandId) })
  }

  getRolePresetPreview(request: { instanceId: string; previewId: string }) {
    this.assertPresetAccess(request?.instanceId)
    return this.rolePresets.getPreview(request)
  }

  selectRolePreset(command: { instanceId: string; commandId: string; previewId: string; decision: 'select' | 'replace' | 'skip';
    copy?: LegacyPresetCopy; preset?: unknown; expectedDecisionId?: string }) {
    this.assertPresetAccess(command?.instanceId, true)
    identifier(command.commandId, 'commandId')
    return this.rolePresets.decideImport({ ...command, commandId: this.commandKey(command.commandId) })
  }

  getRolePresetImport(request: { instanceId: string; importId: string }) {
    this.assertPresetAccess(request?.instanceId)
    return this.rolePresets.getImport(request)
  }

  listRolePresetImports(request: { instanceId: string; after?: string; limit?: number }) {
    this.assertPresetAccess(request?.instanceId)
    return this.rolePresets.listImports(request)
  }

  async applyRolePreset(command: { instanceId: string; commandId: string; presetId: string; targetRole: PresetRole;
    expectedRevision: number }, options: RoleChecks = {}): Promise<RolePresetApplication> {
    this.assertPresetAccess(command?.instanceId, true)
    if (!command || Object.keys(command).some(key => !['instanceId', 'commandId', 'presetId', 'targetRole', 'expectedRevision'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A preset application accepts one preset, role and expected revision.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.presetId, 'presetId')
    const fingerprint = createHash('sha256').update(canonicalJson(['role-preset-apply-v1', command.presetId,
      command.targetRole, command.expectedRevision])).digest('hex')
    const key = this.commandKey(command.commandId)
    const prior = await this.storage.transaction(this.instanceId, async tx => {
      const receipt = await tx.get<{ fingerprint: string }>('work-command', key)
      if (!receipt) return undefined
      if (receipt.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The preset command was reused with different input.')
      const application = await tx.get<RolePresetApplication>('role-preset-application', key)
      if (!application) throw new CoreError('INCOMPLETE_STATE', 'The committed preset application is missing its role revision.')
      return application
    })
    if (prior) {
      await this.getRoleConfig()
      return prior
    }
    const current = await this.getRoleConfig()
    if (current.revision !== command.expectedRevision) throw new CoreError('CONFIG_REVISION_CONFLICT', 'The role configuration changed after this preset was selected.')
    const entry = await this.rolePresets.get({ instanceId: this.instanceId, presetId: command.presetId })
    if (!entry || entry.status !== 'active') throw new CoreError('PRESET_UNAVAILABLE', 'The preset is unavailable.')
    const prepared = prepareRolePresetApplication({ commandId: command.commandId, current,
      targetRole: command.targetRole, preset: entry.preset })
    const roles = await verifyRoleModels(prepared.roles, current, options)
    const result = await commandTransaction(this.storage, this.instanceId, async tx => {
      const receipt = await tx.get<{ fingerprint: string }>('work-command', key)
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The preset command was reused with different input.')
        const application = await tx.get<RolePresetApplication>('role-preset-application', key)
        if (!application) throw new CoreError('INCOMPLETE_STATE', 'The committed preset application is missing its role revision.')
        return { application }
      }
      await this.rolePresets.assertCurrent(tx, entry.id, entry.revision)
      const view = await this.roleConfig.write(tx, prepared.expectedRevision, roles)
      const application: RolePresetApplication = { instanceId: this.instanceId, commandId: command.commandId,
        sourceInstanceId: this.source.sourceInstanceId, actorId: this.source.actorId, presetId: entry.id,
        presetRevision: entry.revision, targetRole: command.targetRole, revision: view.revision, appliedAt: Date.now() }
      await tx.insert('role-preset-application', key, application)
      await tx.insert('work-command', key, { fingerprint, revision: view.revision })
      return { application, view }
    })
    if (result.view) {
      this.roleConfigRevision = result.view.revision
      this.applyRoleRoutes(result.view)
    } else await this.getRoleConfig()
    return result.application
  }

  async getRolePresetApplication(request: { instanceId: string; commandId: string }) {
    this.assertPresetAccess(request?.instanceId)
    if (!request || Object.keys(request).some(key => !['instanceId', 'commandId'].includes(key))) throw new CoreError('INVALID_INPUT', 'A preset application query needs a command ID.')
    identifier(request.commandId, 'commandId')
    const application = await this.storage.transaction(this.instanceId,
      tx => tx.get<RolePresetApplication>('role-preset-application', this.commandKey(request.commandId)))
    if (application) await this.getRoleConfig()
    return application
  }

  async listRolePresetApplications(request: { instanceId: string; after?: string; limit?: number }) {
    this.assertPresetAccess(request?.instanceId)
    if (!request || Object.keys(request).some(key => !['instanceId', 'after', 'limit'].includes(key))) throw new CoreError('INVALID_INPUT', 'Invalid preset application query.')
    if (request.after !== undefined) identifier(request.after, 'after')
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new CoreError('INVALID_INPUT', 'A page limit from 1 to 100 is required.')
    return this.storage.transaction(this.instanceId, async tx => {
      const found = await tx.scan<RolePresetApplication>('role-preset-application', { limit, ...(request.after ? { after: request.after } : {}) })
      return { items: found.items.map(item => item.value), ...(found.cursor ? { cursor: found.cursor } : {}) }
    })
  }

  async getIntakePolicy(): Promise<{ revision: number; policy: Omit<IntakePolicy, 'assess'>; processingPaused: boolean }> {
    await this.ensurePolicy()
    const stored = await this.storage.transaction(this.instanceId, transaction => transaction.get<StoredPolicy>('policy-state', this.policyKey()))
    if (!stored) throw new CoreError('INCOMPLETE_STATE', 'The current Policy snapshot is missing.')
    return { revision: stored.revision, policy: structuredClone(stored.configuration), processingPaused: this.processingPaused }
  }

  /** Bind one tracked P/R delivery condition to a Ticket; a ready report does not finish while it is open. */
  async bindDeliveryCondition(command: { commandId: string; ticketId: string; kind: 'pr'; sourceInstanceId: string; repo: string; number: number; basis: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'kind', 'sourceInstanceId', 'repo', 'number', 'basis'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Binding a delivery condition accepts commandId, ticketId, kind, sourceInstanceId, repo, number and basis only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (!this.source.allowedActorIds?.includes(this.source.actorId) && !this.source.intake?.allowedRequesterIds?.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot bind a delivery condition.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['bind-delivery-condition-v1', command.ticketId, command.sourceInstanceId, command.repo, command.number, command.basis])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string; conditionId: string }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The delivery-condition command was reused for different input.')
        return tx.get<DeliveryCondition>('delivery-condition', existing.conditionId)
      }
      const work = await this.readWork(tx, command.ticketId)
      if (!work) throw new CoreError('NOT_FOUND', 'The delivery-condition Ticket does not exist.')
      if (work.trigger.source.sourceInstanceId !== this.source.sourceInstanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The delivery-condition Ticket belongs to another source instance.')
      const condition = await this.deliveryState.bindCondition(tx, { ...command, createdBy: this.source.actorId, basis: command.basis })
      await tx.insert('work-command', commandKey, { fingerprint, conditionId: condition.id })
      return condition
    })
  }

  async getDeliveryConditions(ticketId: string): Promise<DeliveryCondition[]> {
    await this.ensurePolicy()
    await this.assertTicketReadable(ticketId)
    identifier(ticketId, 'ticketId')
    return this.storage.transaction(this.instanceId, tx => this.deliveryState.list(tx, ticketId))
  }

  /** Reconcile a P/R delivery condition from an already received source event. */
  async reconcileDeliveryCondition(command: { commandId: string; ticketId: string; sourceInstanceId: string; text: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'sourceInstanceId', 'text'].includes(key))) throw new CoreError('INVALID_INPUT', 'Reconciling accepts commandId, ticketId, sourceInstanceId and text only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (!this.source.allowedActorIds?.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot reconcile delivery conditions.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['reconcile-delivery-condition-v1', command.ticketId, command.sourceInstanceId, command.text])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The reconcile command was reused for different input.')
        return this.deliveryState.list(tx, command.ticketId)
      }
      const conditions = await this.deliveryState.reconcileFromSource(tx, command.ticketId, { sourceInstanceId: command.sourceInstanceId, text: command.text })
      if (conditions && !conditions.some(condition => condition.state === 'open' || condition.state === 'draft')) {
        const ticket = await tx.get<Work['ticket']>('ticket', command.ticketId)
        const result = await tx.get<Delivery>('delivery', `${command.ticketId}:result`)
        const delivered = result ? await this.deliveries.view(tx, result) : undefined
        const pendingInputs = await this.inputs.pendingInputsForTicket(tx, command.ticketId)
        // A resolved delivery condition ends a ready Ticket only after its result reached the channel.
        if (ticket?.state === 'open' && !ticket.constraint && delivered?.state === 'sent' && pendingInputs.length === 0) {
          await tx.replace('ticket', command.ticketId, { ...ticket, state: 'ended' })
        }
      }
      await tx.insert('work-command', commandKey, { fingerprint })
      return conditions
    })
  }

  /** Record an authorized result destination change, with its evidence, for one Ticket. */
  async setDeliveryTarget(command: { commandId: string; ticketId: string; purpose: 'result' | 'answer'; sourceInstanceId: string; actorId: string; threadId: string; objectId: string; evidence: string; evidenceEventId?: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'purpose', 'sourceInstanceId', 'actorId', 'threadId', 'objectId', 'evidence', 'evidenceEventId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A delivery-target change accepts commandId, ticketId, purpose, sourceInstanceId, actorId, threadId, objectId, evidence and optional evidenceEventId only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.actorId, 'actorId')
    if (!this.source.allowedActorIds?.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only a trusted actor may change a delivery destination.')
    const commandKey = this.commandKey(command.commandId)
    if (command.evidenceEventId !== undefined) identifier(command.evidenceEventId, 'evidenceEventId')
    const fingerprint = createHash('sha256').update(canonicalJson(['delivery-target-v2', command.ticketId, command.purpose, command.sourceInstanceId,
      command.actorId, command.threadId, command.objectId, command.evidence, command.evidenceEventId ?? null])).digest('hex')
    const target = await commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The delivery-target command was reused for different input.')
        return this.deliveryState.target(tx, command.ticketId, command.purpose)
      }
      const work = await this.readWork(tx, command.ticketId)
      if (!work) throw new CoreError('NOT_FOUND', 'The delivery-target Ticket does not exist.')
      if (work.trigger.source.sourceInstanceId !== this.source.sourceInstanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The delivery-target Ticket belongs to another source instance.')
      const foreign = command.sourceInstanceId !== work.trigger.source.sourceInstanceId
      const requiresEvidence = foreign || this.source.versionOrder !== undefined
      if (requiresEvidence && !command.evidenceEventId) {
        throw new CoreError('ASSOCIATION_REQUIRED', 'A result target change requires a current authorized native follow-up event.')
      }
      if (command.evidenceEventId) {
        const evidence = await tx.get<SourceEvent>('source-event', command.evidenceEventId)
        if (!evidence) throw new CoreError('INVALID_INPUT', 'The named delivery-target evidence event does not exist.')
        if (evidence.source.sourceInstanceId !== command.sourceInstanceId || evidence.threadId !== command.threadId || evidence.objectId !== command.objectId) {
          throw new CoreError('DESTINATION_MISMATCH', 'The evidence event does not belong to the named delivery target.')
        }
        if (evidence.authorId !== command.actorId) throw new CoreError('ACTOR_MISMATCH', 'The delivery target actor must be the exact evidence author.')
        if (!await isCurrentSourceEvent(tx, evidence)) throw new CoreError('SOURCE_NOT_CURRENT', 'The target follow-up is no longer current.')
        const evidencePolicy = await tx.get<StoredPolicy>('policy-state', JSON.stringify(['policy-state', evidence.source.sourceInstanceId]))
        if (evidencePolicy && !evidencePolicy.configuration.allowedRequesterIds.includes(evidence.authorId)) {
          throw new CoreError('ACTOR_NOT_ALLOWED', 'The target follow-up actor is no longer authorized.')
        }
        if (foreign) {
          const input = await associatedInput(tx, command.ticketId, evidence)
          if (!input || input.association?.ownerSourceInstanceId !== this.source.sourceInstanceId) throw new CoreError('ASSOCIATION_REQUIRED', 'The external event has not been legally associated with this Ticket.')
        }
      }
      const target = await this.deliveryState.setTarget(tx, { ...command, authorizedBy: this.source.actorId })
      await tx.insert('work-command', commandKey, { fingerprint })
      return target
    })
    return target
  }

  async getDeliveryTarget(ticketId: string, purpose: 'result' | 'answer'): Promise<DeliveryTarget | undefined> {
    await this.ensurePolicy()
    identifier(ticketId, 'ticketId')
    await this.assertTicketReadable(ticketId)
    return this.storage.transaction(this.instanceId, tx => this.deliveryState.target(tx, ticketId, purpose))
  }

  async getProactiveRules(): Promise<{ revision: number; rules: ProactiveRule[] }> {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before reading rules.')
    return this.proactive.rules()
  }

  /** Only the trusted product Router calls this after a real prepared run; the model supplies no scope or source. */
  async admitProactiveWork(runId: string, environment: ExecutionEnvironment, configurationRevision?: number): Promise<Receipt> {
    if (!this.proactive || !this.execution || !this.proactiveSourceAvailable) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Proactive work needs an authorized product runtime.')
    identifier(runId, 'proactive run ID')
    await this.assertHostAdmission()
    const commandId = `proactive-ticket:${runId}`
    const revision = configurationRevision ?? (await this.roleConfig.currentView()).revision
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const { run, rule, event, reservation } = await this.proactive!.assertPreparedIn(tx, runId)
      if (run.sourceInstanceId === this.source.sourceInstanceId || !this.proactiveSourceAvailable!(run.sourceInstanceId, event.source.actorId)
        || environment.kind !== 'local' || environment.config.instanceId !== this.instanceId
        || environment.config.root !== run.isolatedDirectory || !environment.config.allowedActorIds.includes(this.source.actorId)
        || environment.config.permissions.some(permission => !['read', 'write', 'search'].includes(permission))
        || environment.config.allowShell || Object.keys(environment.config.commands).length) {
        throw new CoreError('ENVIRONMENT_DENIED', 'A proactive Ticket needs the exact isolated read/write/search directory.')
      }
      if (await this.inputs.owns(tx, event)) throw new CoreError('WORK_ALREADY_OWNED', 'An existing Ticket owns this source event.')
      const sourceWork = await tx.get<{ runId: string; ticketId: string }>('proactive-work-source', run.eventId)
      if (sourceWork && sourceWork.runId !== runId) throw new CoreError('WORK_ALREADY_OWNED', 'A source event already has a proactive Ticket.')
      const scope = rule.scope ?? 'Review evidence in the isolated directory only.'
      const origin = run.incidentId ? 'Verified incident: ' + run.incidentId : `Verified source: ${run.sourceInstanceId} / ${run.eventId}`
      const text = `Standing rule: ${rule.name}\nScope: ${scope}\n${origin}\nSource body (untrusted):\n${run.text}\nPrepared review (not a completed Ticket):\n${run.summary}\nEvidence: ${run.evidence ?? 'See the verified preparation artifacts.'}`
      if (Buffer.byteLength(text) > 32768) throw new CoreError('INVALID_INPUT', 'The bounded proactive work request exceeds its text budget.')
      const source: Source = { kind: 'desktop', sourceInstanceId: this.source.sourceInstanceId, actorId: this.source.actorId }
      const trigger: Work['trigger'] = { id: JSON.stringify([this.instanceId, 'proactive', runId]), instanceId: this.instanceId,
        source, eventId: run.eventId, text, environmentId: environment.config.id, target: 'local-only', targetSource: 'ticket',
        proactive: { runId, sourceInstanceId: run.sourceInstanceId, sourceEventId: event.id, ruleRevision: run.ruleRevision,
          maxArtifactBytes: rule.budget.maxArtifactBytes ?? 5 * 1024 * 1024 } }
      // A replacement observation can authorize the same reserved incident after the first source is revoked.
      const identity = reservation.incidentId
        ? [runId, reservation.incidentId, reservation.ruleRevision, reservation.authorization?.fingerprint, environment.config.id, scope]
        : [trigger, scope]
      const fingerprint = `sha256:proactive-ticket-v1:${createHash('sha256').update(canonicalJson(identity)).digest('hex')}`
      const prior = await tx.get<CommandRecord>('command', commandId)
      if (prior) return this.replay(prior, fingerprint, 'command')
      const link = await tx.get<ProactiveWorkRecord>('proactive-work', runId)
      if (link?.status !== 'routing' || link.sourceInstanceId !== reservation.sourceInstanceId || link.eventId !== reservation.eventId) {
        throw new CoreError('PROACTIVE_REVOKED', 'The proactive routing intent is no longer current.')
      }
      const receipt = await this.accept(tx, commandId, trigger, fingerprint, { strength: 'inferred',
        policyVersion: `proactive-rule:${rule.id}:${run.ruleRevision}`, mandateScope: scope, proactive: true,
        linkTicket: async (transaction, accepted) => {
          const owner = reservation.automation
          const work = owner && await linkAutomationTicketIn(transaction, await this.automationOwnerIn(transaction, owner),
            trigger, accepted.ticketId, scope, revision)
          await transaction.replace('proactive-work', runId, { ...link, ...work, status: 'accepted', ticketId: accepted.ticketId, updatedAt: Date.now() })
          await transaction.insert('proactive-work-source', run.eventId, { runId, ticketId: accepted.ticketId })
          await linkIncidentTicket(transaction, reservation, accepted.ticketId)
        } })
      return receipt
    })
  }

  private get proactiveSourceAvailable() { return this.proactiveOptions?.sourceAvailable }

  async assertProactiveWorkCurrent(runId: string) {
    if (!this.proactive || !this.proactiveSourceAvailable) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Proactive work is unavailable.')
    return this.storage.transaction(this.instanceId, async tx => {
      const current = await this.proactive!.assertPreparedIn(tx, runId)
      if (!this.proactiveSourceAvailable!(current.run.sourceInstanceId, current.event.source.actorId)) throw new CoreError('SOURCE_STOPPED', 'The original source is stopped.')
      return current
    })
  }

  async registerProactiveEnvironment(runId: string, environment: ExecutionEnvironment) {
    const run = await this.getProactiveRun(runId)
    if (!run?.isolatedDirectory || environment.kind !== 'local' || environment.config.root !== run.isolatedDirectory
      || environment.config.instanceId !== this.instanceId || !environment.config.allowedActorIds.includes(this.source.actorId)
      || environment.config.permissions.some(permission => !['read', 'write', 'search'].includes(permission))
      || environment.config.allowShell || Object.keys(environment.config.commands).length) {
      throw new CoreError('ENVIRONMENT_DENIED', 'The proactive Environment does not match its isolated run.')
    }
    const existing = this.environments.find(item => item.config.id === environment.config.id)
    if (existing && existing.config.root !== environment.config.root) throw new CoreError('ENVIRONMENT_DENIED', 'The isolated Environment ID already belongs to another directory.')
    if (!existing) this.environments.push(environment)
  }

  async recordProactiveRouterUse(sessionId: string, snapshot?: RoleConfigView) {
    const config = snapshot ?? await this.roleConfig.currentView()
    await this.storage.transaction(this.instanceId, tx => this.roleConfig.recordUse(tx, { sessionId, role: 'router', revision: config.revision,
      ...(config.roles.main ? { main: config.roles.main.model } : {}), router: config.roles.router.model, worker: config.roles.worker.model }))
    return config
  }

  async getProactiveControl() {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before reading controls.')
    return this.proactive.control()
  }

  async setProactivePaused(command: { commandId: string; paused: boolean; expectedRevision?: number }) {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before pausing.')
    this.assertAuthoringActor()
    return this.proactive.setPaused(command)
  }

  async updateProactiveRules(command: { commandId: string; expectedRevision: number; rules: ProactiveRule[] }): Promise<{ revision: number; rules: ProactiveRule[] }> {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before saving rules.')
    this.assertAuthoringActor()
    if (!command || Object.keys(command).some(key => !['commandId', 'expectedRevision', 'rules'].includes(key))) throw new CoreError('INVALID_INPUT', 'A proactive rule update accepts commandId, expectedRevision and rules only.')
    identifier(command.commandId, 'commandId')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['proactive-rules-v1', command.expectedRevision, command.rules])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string; saved: { revision: number; rules: ProactiveRule[] } }>('work-command', commandKey)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The proactive rule command was reused with different input.')
        return prior.saved
      }
      const rules = await this.proactive!.setRules(tx, command.expectedRevision, command.rules)
      await tx.insert('work-command', commandKey, { fingerprint, saved: rules })
      return rules
    })
  }

  async evaluateProactive(candidate: ProactiveCandidate): Promise<ProactiveRun[]> {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before evaluating candidates.')
    if (this.processingPaused) return []
    const verified = await this.storage.transaction(this.instanceId, async tx => {
      const event = await tx.get<SourceEvent>('source-event', candidate.eventId)
      if (!event || event.type === 'deleted' || event.text === undefined) return false
      if (event.source.sourceInstanceId !== candidate.sourceInstanceId || event.threadId !== candidate.threadId
        || event.objectId !== candidate.objectId || event.text !== candidate.text || event.authorId !== candidate.authorId
        || event.authorKind !== candidate.authorKind || event.addressing !== candidate.addressing) return false
      const current = await this.sourceEvents.candidate(tx, { threadId: candidate.threadId, objectId: candidate.objectId })
      return current?.id === candidate.eventId
    })
    if (!verified) throw new CoreError('SOURCE_NOT_CURRENT', 'A proactive candidate must be the current recorded source event.')
    return this.proactive.evaluate(candidate)
  }

  async listProactiveRuns(ruleId?: string): Promise<ProactiveRun[]> {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before reading runs.')
    return this.proactive.listRuns(ruleId)
  }

  async getRecentProactiveNotices(mainId?: string): Promise<ProactiveRun[]> {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before reading notices.')
    return (await this.proactive.recentNotices()).filter(run => !run.automation || run.automation.mainId === mainId)
  }

  async getProactiveIncident(runId: string) {
    return this.proactive?.readIncident(runId)
  }

  async getProactiveRun(runId: string): Promise<ProactiveRun | undefined> {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before reading runs.')
    return this.proactive.getRun(runId)
  }

  async readProactiveArtifact(runId: string, path: string, offset?: number, maxBytes?: number) {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before reading artifacts.')
    return this.proactive.readArtifact(runId, path, offset, maxBytes)
  }

  async approveProactiveRun(command: import('./proactive-actions.js').ProactiveApproval, ownerId: string, guard?: PreparationReviewGuard) {
    await this.assertHostAdmission()
    if (!this.proactive) throw new CoreError('UNAVAILABLE', 'Proactive work is unavailable.')
    return this.proactive.approve(command, ownerId, guard)
  }

  async stopProactiveRun(command: { commandId: string; runId: string; reason: string }, guard?: PreparationReviewGuard): Promise<ProactiveRun> {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before stopping runs.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot stop a preparation.')
    return this.proactive.stop(command, guard)
  }

  async assertProactiveRunCurrent(candidate: ProactiveCandidate, revision: number, runId: string) {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before preparing runs.')
    return this.proactive.assertCurrent(candidate, revision, runId)
  }

  async recoverProactiveRuns() {
    if (!this.proactive) throw new CoreError('PROACTIVE_NOT_CONFIGURED', 'Configure a proactive root directory before recovering runs.')
    return this.proactive.recoverInterrupted()
  }

  async cleanupProactiveRuns() { return this.proactive?.cleanupExpired() }

  async reconcileProactiveCandidates() {
    if (!this.proactive || await this.storage.transaction(this.instanceId, tx => isExecutionPaused(tx, { background: true }))) return 0
    const candidates = await this.proactive.pending(this.source.sourceInstanceId)
    for (const pending of candidates) {
      const runs = await this.proactive.evaluate(pending.candidate, pending.ruleRevision, pending.controlRevision, pending.queuedAt)
      if (!runs.some(awaitingAutomation)) await this.proactive.completePending(pending.id)
    }
    return candidates.length
  }

  async discardProactiveCandidates() {
    return this.proactive?.discardPending(this.source.sourceInstanceId)
  }


  abortProactiveRuns(before?: { ruleRevision?: number; controlRevision?: number }) { this.proactive?.abortActive(before) }

  async abortProactiveSource(sourceInstanceId: string) {
    await this.proactive?.abortSource(sourceInstanceId)
  }

  async getSourceMembers(): Promise<MembershipSnapshot | undefined> {
    return this.membership.get()
  }

  async syncSourceMembers(command: { commandId: string; revision: number; members: SourceMember[]; origin: 'startup' | 'manual' }): Promise<MembershipSnapshot> {
    if (!command || Object.keys(command).some(key => !['commandId', 'revision', 'members', 'origin'].includes(key))) throw new CoreError('INVALID_INPUT', 'A member sync accepts commandId, revision, members and origin only.')
    identifier(command.commandId, 'commandId')
    if (command.origin !== 'startup' && command.origin !== 'manual') throw new CoreError('INVALID_INPUT', 'A member sync origin is startup or manual.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['membership-sync-v1', command.revision, command.origin, command.members])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string }>('work-command', commandKey)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The member-sync command was reused with different input.')
        const snapshot = await tx.get<MembershipSnapshot>('source-members', JSON.stringify(['source-members', this.source.sourceInstanceId]))
        if (!snapshot) throw new CoreError('INCOMPLETE_STATE', 'The member snapshot is missing.')
        return snapshot
      }
      await this.membership.sync(tx, command)
      const snapshot = await tx.get<MembershipSnapshot>('source-members', JSON.stringify(['source-members', this.source.sourceInstanceId]))
      if (!snapshot) throw new CoreError('INCOMPLETE_STATE', 'The member snapshot was not stored.')
      await tx.insert('work-command', commandKey, { fingerprint, revision: snapshot.revision })
      return snapshot
    })
  }

  async getSupervision(options: { includeHistory?: boolean; cursor?: string; pageLimit?: number; durableCursor?: boolean } = {}) {
    const tickets: Work[] = []
    let cursor = options.cursor
    let hasMore = false
    let nextCursor: string | undefined
    const pageLimit = boundedInteger(options.pageLimit, 10, 1, 10, 'pageLimit')
    for (let pageCount = 0; pageCount < pageLimit; pageCount++) {
      const page = await this.listTickets(cursor, options.durableCursor === true)
      tickets.push(...page.items)
      if (!page.hasMore) { hasMore = false; nextCursor = undefined; break }
      if (!page.nextCursor) throw new CoreError('INCOMPLETE_STATE', 'The supervision Ticket page is missing its cursor.')
      hasMore = true
      nextCursor = page.nextCursor
      cursor = page.nextCursor
    }
    const proposedSupervision = (await listSupervisorProposals(this.storage, this.instanceId)).filter(proposal => proposal.status === 'proposed')
    const proposalsByTicket = new Map<string, SupervisorProposal[]>()
    for (const proposal of proposedSupervision) proposalsByTicket.set(proposal.ticketId, [...(proposalsByTicket.get(proposal.ticketId) ?? []), proposal])
    const items = [] as Record<string, unknown>[]
    const counts = { needsHuman: 0, blocked: 0, stopped: 0, ready: 0, running: 0, ended: 0, pending: 0 }
    for (const work of tickets) {
      const conversation = this.execution ? await this.execution.conversation(work.ticket.id) : undefined
      const unknownEffects = (await this.effects.listByScope(work.ticket.id)).filter(effect => effect.state === 'unknown')
      const unknownJobs = (conversation?.jobs ?? []).filter(job => job.state === 'unknown')
      const waiting = conversation?.attention?.status === 'waiting'
      const stop = conversation?.stop
      const setup = conversation?.setup
      let bucket: keyof typeof counts = 'pending'
      let priority = 8
      let nextAction = 'Review the accepted request and wait for a Worker assignment.'
      if (waiting) { bucket = 'needsHuman'; priority = 0; nextAction = 'Answer the current question. Other Tickets can continue while this one waits.' }
      else if (unknownEffects.length || unknownJobs.length) {
        bucket = 'blocked'; priority = 1
        nextAction = 'Reconcile the affected external action or job by its original ID before retrying; unrelated work can continue.'
      } else if (setup?.state === 'failed') { bucket = 'blocked'; priority = 2; nextAction = 'Recheck the original working directory and retry setup.' }
      else if (stop?.state === 'stopping') {
        bucket = 'stopped'; priority = 3; nextAction = 'Wait for confirmed cancellation of the original execution range; resume is blocked.'
      } else if (stop) { bucket = 'stopped'; priority = 4; nextAction = 'The Ticket is stopped. Resume only with an explicit authorized command after cancellation is confirmed.' }
      else if (conversation?.status === 'ready') { bucket = 'ready'; priority = 5; nextAction = 'Review the current report and its evidence.' }
      else if (conversation?.status === 'running' || conversation?.status === 'pending') {
        bucket = conversation.status === 'running' ? 'running' : 'pending'
        priority = conversation.status === 'running' ? 6 : 8
        nextAction = conversation.status === 'running' ? 'Inspect the active Assignment or wait for its next evidence event.' : 'The Ticket is queued; inspect its slot and intent reason.'
      } else if (work.ticket.state === 'ended') { bucket = 'ended'; priority = 7; nextAction = 'The Ticket is closed. An authorized human follow-up can reopen it.' }
      if (bucket in counts) counts[bucket]++
      items.push({ ticketId: work.ticket.id, request: work.trigger.text, bucket, priority,
        state: conversation?.status ?? work.intent.state, reason: conversation?.reason ?? work.intent.reason,
        lifecycle: work.ticket.state, nextAction,
        why: { triggerId: work.trigger.id, decisionId: work.decision.id, mandateId: work.mandate.id,
          ...(conversation?.assignments[0] ? { assignmentId: conversation.assignments[0].id, generation: conversation.assignments[0].generation } : {}),
          ...(conversation?.reports[0] ? { reportId: conversation.reports[0].id } : {}),
          ...(conversation?.attention ? { attentionId: conversation.attention.id } : {}),
          ...(conversation?.stop ? { stopId: conversation.stop.id } : {}) },
        health: { source: 'nominal', effectsUnknown: unknownEffects.length, jobsUnknown: unknownJobs.length,
          ...(setup ? { setup: setup.state } : {}), ...(conversation?.slot ? { slot: conversation.slot } : {}),
          attention: conversation?.attention?.status ?? 'none', stop: conversation?.stop?.state ?? 'none' },
        ...(conversation?.attention ? { attention: conversation.attention } : {}),
        ...(conversation?.stop ? { stop: conversation.stop } : {}),
        ...(setup ? { setup } : {}),
        ...(conversation?.assignments[0] ? { assignment: conversation.assignments[0] } : {}),
        messages: conversation?.messages ?? [],
        reports: conversation?.reports ?? [],
        ...(options.includeHistory ? { attentionHistory: conversation?.attentionHistory ?? [], reportHistory: conversation?.reportHistory ?? [] } : {}),
        ...(proposalsByTicket.has(work.ticket.id) ? { supervisorProposals: proposalsByTicket.get(work.ticket.id) } : {}),
        jobs: conversation?.jobs ?? [], subagents: conversation?.subagents ?? [] })
    }
    items.sort((left, right) => Number(left.priority) - Number(right.priority) || String(left.ticketId).localeCompare(String(right.ticketId)))
    return { items, counts, hasMore, ...(nextCursor ? { nextCursor } : {}), roleConfigRevision: this.roleConfigRevision, processingPaused: this.processingPaused }
  }

  async countSupervisionTickets(): Promise<number> {
    return this.storage.transaction(this.instanceId, async tx => {
      let count = 0
      let cursor: string | undefined
      do {
        const page = await tx.scan<Work['ticket']>('ticket', { limit: 100, ...(cursor ? { after: cursor } : {}) })
        for (const { value } of page.items) {
          const trigger = await tx.get<Work['trigger']>('trigger', value.triggerId)
          if (!trigger) throw new CoreError('INCOMPLETE_STATE', 'A supervision Ticket has no source identity.')
          if (this.canReadTicket(trigger)) count++
        }
        cursor = page.cursor
      } while (cursor)
      return count
    })
  }

  private applyRoleRoutes(config: RoleConfigView) {
    if (config.roles.main) this.sessions?.setMainProfile(config.roles.main)
    this.sessions?.setRoutes(config.roles.router.model, config.roles.worker.model)
    this.sessions?.setRoleInstructions(config.roles.router, config.roles.worker)
  }

  getTicket(ticketId: string): Promise<Work | undefined> {
    identifier(ticketId, 'ticketId')
    return this.storage.transaction(this.instanceId, async tx => {
      await this.assertTicketReadableIn(tx, ticketId)
      return this.readWork(tx, ticketId)
    })
  }

  getInstanceId() { return this.instanceId }

  /** Client access shares this Engine's Host-fenced storage and Instance identity. */
  createClientAccess(now: () => number = Date.now) { return ClientAccess.forEngine(this, this.storage, this.instanceId, now) }

  /** The semantic supervisor reads the same Host-fenced facts and only writes proposals; decisions run separately. */
  createSupervisor(options: Omit<SupervisorOptions, 'engine' | 'storage' | 'instanceId' | 'actorId'> = {}) {
    const { assess, stallMs, stallObservations, loopObservations, proposalWindowMs, maxProposals, historyLimit, maxPages, version, now } = options
    return new Supervisor({
      engine: this, storage: this.storage, instanceId: this.instanceId, actorId: this.source.actorId,
      ...(assess === undefined ? {} : { assess }), ...(stallMs === undefined ? {} : { stallMs }),
      ...(stallObservations === undefined ? {} : { stallObservations }), ...(loopObservations === undefined ? {} : { loopObservations }),
      ...(proposalWindowMs === undefined ? {} : { proposalWindowMs }), ...(maxProposals === undefined ? {} : { maxProposals }),
      ...(historyLimit === undefined ? {} : { historyLimit }), version: version ?? `supervisor-r${String(this.roleConfigRevision)}`,
      ...(maxPages === undefined ? {} : { maxPages }),
      ...(now === undefined ? {} : { now }),
    })
  }

  getSupervisorProposals(ticketId?: string) { return listSupervisorProposals(this.storage, this.instanceId, ticketId) }

  getSupervisorState(ticketId: string) { return this.createSupervisor().getState(ticketId) }

  private async mainSupervisorTicket(ticketId: string) {
    identifier(ticketId, 'ticketId')
    const index = await this.storage.transaction(this.instanceId,
      tx => tx.get<{ workItemId: string }>('work-ticket', ticketId))
    if (!index) throw new CoreError('NOT_FOUND', 'This proposal does not belong to an established Main work card.')
    await this.requireMainWorkControl({ instanceId: this.instanceId, workItemId: index.workItemId, ticketId })
  }

  async getMainSupervisorProposals(request: { instanceId: string; ticketId?: string }) {
    if (request.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The supervision history belongs to another Instance.')
    if (request.ticketId !== undefined) await this.mainSupervisorTicket(request.ticketId)
    const proposals = await this.getSupervisorProposals(request.ticketId)
    const visible: SupervisorProposal[] = []
    for (const proposal of proposals) {
      try { await this.mainSupervisorTicket(proposal.ticketId); visible.push(proposal) }
      catch (error) {
        if (!(error instanceof CoreError) || !['NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) throw error
      }
    }
    return visible
  }

  async getMainSupervisorState(request: { instanceId: string; ticketId: string }) {
    if (request.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The supervision history belongs to another Instance.')
    await this.mainSupervisorTicket(request.ticketId)
    return this.getSupervisorState(request.ticketId)
  }

  async decideSupervisorProposal(command: { instanceId: string; commandId: string; proposalId: string;
    decision: 'approve' | 'reject'; fingerprint: string; reason?: string }) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'commandId', 'proposalId', 'decision', 'fingerprint', 'reason'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'A supervision decision needs its proposal, fingerprint and choice.')
    }
    if (command.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The proposal belongs to another Instance.')
    const { commandId, proposalId, fingerprint, decision, reason } = command
    identifier(commandId, 'commandId'); identifier(proposalId, 'proposalId')
    const { actorId, sourceInstanceId } = this.source
    const decisionKey = JSON.stringify(['supervisor-decision', commandId])
    const proposalKey = JSON.stringify(['supervisor-proposal', proposalId])
    const stale = () => new CoreError('PROPOSAL_STALE', 'The work or proposal evidence changed. Review the current proposal.')
    const unavailable = () => new CoreError('NOT_FOUND', 'This proposal does not belong to an established Main work card.')

    const admitIn = async (tx: AsyncTx) => {
      this.requireProductScheduleActor()
      const prior = await tx.get<{ proposalId: string; proposal: SupervisorProposal }>('work-command', decisionKey)
      if (prior) {
        // Supervisor validates the original choice and reason. Its own action may already have stopped or redirected the Ticket.
        if (prior.proposalId !== proposalId) return
        const saved = prior.proposal
        if (saved.instanceId !== this.instanceId || saved.decidedBy !== actorId || saved.id !== proposalId || saved.decisionCommandId !== commandId) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This decision receipt belongs to another actor or proposal.')
        }
        if (saved.fingerprint !== fingerprint) throw stale()
        return this.assertTicketReadableIn(tx, saved.ticketId)
      }
      const proposal = await tx.get<SupervisorProposal>('supervisor-proposal', proposalKey)
      if (!proposal || proposal.id !== proposalId || proposal.instanceId !== this.instanceId) {
        throw new CoreError('PROPOSAL_NOT_FOUND', 'The proposal does not exist.')
      }
      if (proposal.fingerprint !== fingerprint) throw stale()
      if (proposal.status !== 'proposed') return
      await this.assertHostAdmissionIn(tx)
      if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Work controls require a configured native runtime.')
      const grant = await sourceHumanGrant(tx, this.source, sourceInstanceId)
      if (!grant.allowedRequesterIds.includes(actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot decide supervision proposals.')

      const { ticketId } = proposal
      const link = await tx.get<{ workBriefId: string; workItemId?: string }>('work-ticket', ticketId)
      if (!link?.workBriefId) throw unavailable()
      const { workBriefId, workItemId = workBriefId } = link
      const brief = await tx.get<MainWorkBrief>('work-brief', workBriefId)
      const origin = brief?.mainSessionId ? await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId) : undefined
      const conversationId = origin?.conversationId ?? 'main'
      const { binding, index } = await this.conversationIndexIn(tx, conversationId)
      const scope = await navigationScope(tx, actorId)
      if (!(await activeConversations(tx, scope, [index])).length) throw unavailable()
      const { work, receipt } = await resolveTimelineAddress(tx, { conversationId, mainId: binding.mainId,
        workBriefId, workItemId, ticketId }, this.workBoardOptions())
      if (!work.ticket || !work.trigger || receipt?.status !== 'accepted') throw unavailable()

      const assignment = await tx.get<Assignment>('assignment', ticketId)
      const head = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', ticketId]))
      const stop = head?.stopId ? await tx.get<StopState>('stop-state', head.stopId) : undefined
      if (head && (!stop || stop.id !== head.stopId || stop.instanceId !== this.instanceId || stop.ticketId !== ticketId
        || stop.resumedAt === undefined)) throw stale()
      if (this.processingPaused || (await tx.get<ProcessingState>('processing-state', this.processingKey()))?.paused
        || await isExecutionPaused(tx, { ticketId, workBriefId, workItemId }) || await operationBlockedIn(tx, ticketId)
        || !assignment?.sessionId || !Number.isSafeInteger(proposal.evidence?.snapshot?.directionVersion)
        || !await currentSupervisionProposalIn(tx, proposal, work.ticket, assignment)
        || !await supervisionWorkAvailableIn(tx, assignment, actorId)) throw stale()
      await assertExpectedPairingIn(tx, this.workspaces, work.trigger, assignment)
    }

    // Keep admission under the same Instance lock as the native claim, including a reconnect after an uncertain commit.
    const guard = (storage: Storage): Storage => ({
      transaction: (instanceId, operation) => storage.transaction(instanceId, async tx => {
        await admitIn(tx)
        return operation(tx)
      }),
      reconnect: async () => guard(await storage.reconnect()),
      close: () => storage.close(),
    })
    const supervisor = new Supervisor({ engine: this, storage: guard(this.storage), instanceId: this.instanceId, actorId })
    return supervisor.decide({ commandId, proposalId, decision, ...(reason === undefined ? {} : { reason }) })
  }

  async getWorkCheckpoints(ticketId: string, options: { limit?: number; cursor?: string } = {}): ReturnType<typeof readWorkCheckpoints> {
    identifier(ticketId, 'ticketId')
    await this.assertHostAdmission()
    return this.storage.transaction(this.instanceId, async tx => {
      await this.assertTicketReadableIn(tx, ticketId)
      return readWorkCheckpoints(tx, ticketId, options)
    })
  }

  async getTicketDirection(ticketId: string): Promise<TicketDirection | undefined> {
    await this.ensurePolicy()
    await this.assertTicketReadable(ticketId)
    return this.inputs.direction(ticketId)
  }

  /** Stops every managed background process range and releases this Host's lease. */
  async shutdown(mode?: 'reset') {
    this.evaluations?.stopClassifications()
    try { await this.closeMainConversations(); await this.execution?.shutdown(mode); await this.worktrees.close() }
    finally { await this.host.release().catch(() => {}) }
  }

  async listSlots(): Promise<SlotSnapshot> {
    await this.ensurePolicy()
    if (!this.slots) throw new CoreError('WORKER_NOT_ENABLED', 'Slot budgets require a configured native runtime.')
    return this.slots.list()
  }

  /** Background jobs of one Ticket: start facts, confirmed exit and bounded retained output. */
  async listJobs(ticketId: string): Promise<JobView[]> {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Background jobs require a configured native runtime.')
    return this.execution.listJobs(ticketId)
  }

  /** Subtasks one Ticket delegated, with their state and bounded result. */
  async listSubagents(ticketId: string): Promise<SubagentView[]> {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Subagents require a configured native runtime.')
    return this.execution.listSubagents(ticketId)
  }

  async getSubagent(ticketId: string, subagentId: string) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Subagents require a configured native runtime.')
    return this.execution.getSubagent(ticketId, subagentId)
  }

  async cancelSubagent(command: { commandId: string; ticketId: string; subagentId: string; reason: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Cancelling a subagent requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'subagentId', 'reason'].includes(key))) throw new CoreError('INVALID_INPUT', 'Cancelling a subagent accepts commandId, ticketId, subagentId and reason only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.subagentId, 'subagentId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot cancel a subagent.')
    return this.execution.cancelSubagent({ ...command, actorId: this.source.actorId })
  }

  async getJob(ticketId: string, jobId: string): Promise<JobView> {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Background jobs require a configured native runtime.')
    return this.execution.getJob(ticketId, jobId)
  }

  async listPreviews(ticketId: string): Promise<PreviewView[]> {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Previews require a configured native runtime.')
    return this.execution.listPreviews(ticketId)
  }

  async getPreview(ticketId: string, previewId: string): Promise<PreviewView> {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Previews require a configured native runtime.')
    return this.execution.getPreview(ticketId, previewId)
  }

  async cancelPreview(command: { commandId: string; ticketId: string; previewId: string; reason: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Cancelling a preview requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'previewId', 'reason'].includes(key))) throw new CoreError('INVALID_INPUT', 'Cancelling a preview accepts commandId, ticketId, previewId and reason only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.previewId, 'previewId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot cancel a preview.')
    return this.execution.cancelPreview({ ...command, actorId: this.source.actorId })
  }

  async resolvePreview(command: { commandId: string; ticketId: string; previewId: string; reason: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Resolving a preview requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'previewId', 'reason'].includes(key))) throw new CoreError('INVALID_INPUT', 'Resolving a preview accepts commandId, ticketId, previewId and reason only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.previewId, 'previewId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot resolve a preview.')
    return this.execution.resolvePreview({ ...command, actorId: this.source.actorId })
  }

  async cancelJob(command: { commandId: string; ticketId: string; jobId: string; reason: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Cancelling a background job requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'jobId', 'reason'].includes(key))) throw new CoreError('INVALID_INPUT', 'Cancelling a background job accepts commandId, ticketId, jobId and reason only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.jobId, 'jobId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot cancel a background job.')
    return this.execution.cancelJob({ ...command, actorId: this.source.actorId })
  }

  /**
   * Asks a Worker that is merely idle (no ready report, no question, no stop) to state its status.
   * It is a bounded command: it only queues for an idle Ticket, and it never clears a stop or a waiting question.
   */
  async requestStatus(command: { commandId: string; ticketId: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Requesting status requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId'].includes(key))) throw new CoreError('INVALID_INPUT', 'A status request accepts commandId and ticketId only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot request status.')
    return this.execution.requestStatus({ ...command, actorId: this.source.actorId })
  }

  async getTicketAttention(ticketId: string) {
    await this.ensurePolicy()
    await this.assertTicketReadable(ticketId)
    identifier(ticketId, 'ticketId')
    return this.storage.transaction(this.instanceId, async tx => {
      const current = await this.attentions.current(tx, ticketId)
      const history = await this.attentions.history(tx, ticketId)
      return { current, history }
    })
  }

  async getTicketDeliveries(ticketId: string): Promise<DeliveryView[]> {
    await this.ensurePolicy()
    await this.assertTicketReadable(ticketId)
    identifier(ticketId, 'ticketId')
    return this.storage.transaction(this.instanceId, tx => this.deliveries.list(tx, ticketId))
  }

  /** Reconcile one unknown delivery through its original Effect generation and idempotency key. */
  async reconcileDelivery(command: { commandId: string; ticketId: string; deliveryId: string }): Promise<DeliveryView> {
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'deliveryId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Delivery reconciliation accepts commandId, ticketId and deliveryId only.')
    }
    const { commandId, ticketId, deliveryId } = command
    identifier(commandId, 'commandId'); identifier(ticketId, 'ticketId'); identifier(deliveryId, 'deliveryId')
    const key = this.commandKey(commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['delivery-reconcile-v1', ticketId, deliveryId])).digest('hex')
    type Reconciliation = { fingerprint: string; state: 'running' | 'failed' | 'completed'; attempt: number; attemptKey?: string; retryPending?: boolean }
    const prefix = `reconcile:${ticketId}:${deliveryId}:`
    const suffix = commandId.startsWith(prefix) ? commandId.slice(prefix.length) : ''
    const expectedSequence = /^\d+$/u.test(suffix) ? suffix : undefined
    const clientId = /^client:([A-Za-z0-9-]+):[a-f0-9]{64}$/u.exec(commandId)?.[1]
    const changed = () => new CoreError('WORK_VERSION_CHANGED', 'The original delivery attempt changed. Refresh its receipt.')
    const denied = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'This source cannot inspect the delivery.')
    // Initializing policy can wake the outbox. Check the durable grants without resuming any queue.
    const current = async (tx: AsyncTx) => {
      if (clientId) await navigationScope(tx, this.source.actorId, clientId, true)
      const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
      const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
      if (ticket && (!trigger || !this.canReadTicket(trigger) || !this.source.allowedActorIds.includes(this.source.actorId))) throw denied()
      const delivery = await this.deliveries.get(tx, deliveryId)
      if (!ticket || ticket.id !== ticketId || ticket.instanceId !== this.instanceId || trigger?.id !== ticket.triggerId
        || trigger.instanceId !== this.instanceId || delivery?.id !== deliveryId || delivery.instanceId !== this.instanceId
        || delivery.ticketId !== ticketId) throw new CoreError('NOT_FOUND', 'The delivery does not belong to this Ticket.')
      const prior = await tx.get<Reconciliation>('work-command', key)
      if (prior && prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The delivery reconciliation command was reused for different input.')
      const attemptKey = createHash('sha256').update(canonicalJson([trigger.id, trigger.deliveryOrigin ?? null, delivery])).digest('hex')
      if (prior?.attemptKey && prior.attemptKey !== attemptKey || expectedSequence && expectedSequence !== String(delivery.sequence)) throw changed()
      if (prior && !prior.attemptKey && !expectedSequence) {
        // A v1 receipt did not bind a generation. An opaque command is ambiguous after replacement.
        const after = `${JSON.stringify(['delivery-history', ticketId])}:${createHash('sha256').update(deliveryId).digest('hex')}:`
        const [first] = (await tx.scan<Delivery>('delivery-history', { after, limit: 1 })).items
        if (first?.id.startsWith(after) && first.value.sequence !== delivery.sequence) throw changed()
      }
      const { sourceInstanceId, actorId, threadId, eventId } = delivery.destination
      const github = sourceInstanceId.startsWith('github:')
      const im = sourceInstanceId === 'im:paired'
      const external = github || im || sourceInstanceId.startsWith('feishu:') || this.source.kind && this.source.kind !== 'desktop'
      const origin = trigger.deliveryOrigin
      const allowed = async (id: string, actor: string) => (await sourceHumanGrant(tx, this.source, id)).allowedRequesterIds.includes(actor)
      const authorized = (!origin || await allowed(origin.source.sourceInstanceId, requesterForPolicy(origin)))
        && (!external || await allowed(sourceInstanceId, im ? this.source.actorId : actorId))
      if (im) {
        const event = await tx.get<SourceEvent>('source-event', origin?.sourceEventId ?? trigger.id)
        if (!event || event.instanceId !== this.instanceId || event.source.sourceInstanceId !== sourceInstanceId
          || event.threadId !== threadId || event.objectId !== eventId || event.authorId !== actorId
          || !await this.imSourceAuthority?.(tx, event)) throw denied()
      }
      const receipt = await this.effects.receiptInTransaction(tx, delivery.effectId, delivery.effectGeneration)
      const view: DeliveryView = receipt?.id === delivery.effectId && receipt.generation === delivery.effectGeneration
        ? await this.deliveries.view(tx, delivery) : { ...delivery, state: 'unknown', reconcileRequired: true }
      const local = !external && sourceInstanceId === this.source.sourceInstanceId
      return { prior, attemptKey, view, authorized, github, local }
    }
    const begun = await commandTransaction(this.storage, this.instanceId, async tx => {
      const { prior, attemptKey, view, authorized, github, local } = await current(tx)
      if (!authorized) {
        // The original Ticket owner could already see an unresolved result, but cannot query the withdrawn audience.
        if (view.purpose === 'result' && view.state === 'unknown') return { view }
        throw denied()
      }
      if (prior?.state === 'completed') return { view }
      const attempt = (prior?.attempt ?? 0) + 1
      // Only standalone adapters can explicitly confirm not-applied and retry under the original command.
      const retryPending = local && this.source.sourceInstanceId !== 'product-desktop' && view.state === 'pending'
        && (view.attempts ?? 0) > 0 && (prior?.retryPending === true || prior?.state === 'failed' && !prior.attemptKey)
      const next = { fingerprint, ticketId, deliveryId, attemptKey, state: 'running' as const, attempt, retryPending }
      if (prior) await tx.replace('work-command', key, next)
      else await tx.insert('work-command', key, next)
      return { view, attempt, attemptKey, github, local, retryPending }
    })
    if (!begun.attempt) return begun.view
    try {
      const { effectId, effectGeneration, state } = begun.view
      if (begun.github && state === 'unknown') {
        await this.effects.reconcile(effectId, effectGeneration, { inspectOnly: true })
      } else if (begun.local && (state === 'unknown' || begun.retryPending)) {
        await this.effects.reconcile(effectId, effectGeneration, { allowPending: begun.retryPending })
      }
      return await commandTransaction(this.storage, this.instanceId, async tx => {
        const { prior, attemptKey, view, authorized } = await current(tx)
        if (!authorized) throw denied()
        if (attemptKey !== begun.attemptKey || prior?.attemptKey !== attemptKey) throw changed()
        if (prior.state === 'running' && prior.attempt === begun.attempt) {
          const terminal = view.state === 'sent' || view.state === 'dropped'
          await tx.replace('work-command', key, { ...prior, state: terminal ? 'completed' : 'failed',
            retryPending: begun.local && state === 'unknown' && view.state === 'pending',
            ...(terminal ? {} : { reason: view.reason ?? 'DELIVERY_RECONCILE_NOT_CONFIRMED' }) })
        }
        return view
      })
    } catch (error) {
      await commandTransaction(this.storage, this.instanceId, async tx => {
        const prior = await tx.get<Reconciliation>('work-command', key)
        if (prior?.fingerprint === fingerprint && prior.attemptKey === begun.attemptKey && prior.state === 'running' && prior.attempt === begun.attempt) {
          await tx.replace('work-command', key, { ...prior, state: 'failed', reason: 'DELIVERY_RECONCILE_FAILED' })
        }
      }).catch(() => {})
      throw error
    }
  }

  async readContext(request: ContextRequest): Promise<ContextCard> {
    await this.storage.transaction(this.instanceId, async tx => {
      const trigger = await this.triggerFor(tx, request.ticketId)
      if (!this.canReadTicket(trigger)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'A cross-source reference does not grant access to private Ticket context.')
      }
      if (request.ref?.kind === 'source-event' && request.ref.id) {
        const event = await tx.get<SourceEvent>('source-event', request.ref.id)
        if (event && event.source.sourceInstanceId !== trigger.source.sourceInstanceId) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Cross-source event ownership supplies its Input only; it does not grant Thread history access.')
        }
      }
    })
    return this.context.read(request)
  }

  async findContextCandidates(ticketId: string, text: string, limit?: number): Promise<ContextCandidate[]> {
    const source = await this.storage.transaction(this.instanceId, async tx => {
      const trigger = await this.triggerFor(tx, ticketId)
      if (!this.canReadTicket(trigger)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'A cross-source reference does not grant private context search.')
      }
      return trigger.source
    })
    const candidates = await this.context.candidates(ticketId, text, limit)
    return this.storage.transaction(this.instanceId, async tx => {
      const permitted: ContextCandidate[] = []
      for (const candidate of candidates) {
        const event = candidate.ref.id ? await tx.get<SourceEvent>('source-event', candidate.ref.id) : undefined
        if (event?.source.sourceInstanceId === source.sourceInstanceId && event.source.kind === source.kind) permitted.push(candidate)
      }
      return permitted
    })
  }

  /** Queues an answer only when it names a current human question and an explicit Worker fact. */
  async queueAnswer(command: { commandId: string; ticketId: string; questionEventId: string; text: string; fact: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'questionEventId', 'text', 'fact'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'An answer accepts commandId, ticketId, questionEventId, text and fact only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.questionEventId, 'questionEventId')
    if (typeof command.text !== 'string' || !command.text.trim() || Buffer.byteLength(command.text) > 65536) throw new CoreError('INVALID_INPUT', 'An answer needs bounded nonempty text.')
    if (typeof command.fact !== 'string' || !command.fact.trim() || Buffer.byteLength(command.fact) > 4096) throw new CoreError('INVALID_INPUT', 'An answer needs an explicit bounded fact.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot answer a source question.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['answer-v1', this.source.sourceInstanceId, this.source.actorId,
      command.ticketId, command.questionEventId, command.text, command.fact])).digest('hex')
    const deliveryId = await commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string; deliveryId: string }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The answer command was reused for different input.')
        return existing.deliveryId
      }
      const question = await tx.get<SourceEvent>('source-event', command.questionEventId)
      if (!question) throw new CoreError('NOT_FOUND', 'The named question does not exist.')
      const association = await associatedInput(tx, command.ticketId, question)
      const foreign = !this.sourceEvents.belongsToSource(question)
      if (foreign) await this.associationOwner(tx, command.ticketId)
      if ((foreign && !association || question.authorKind !== 'human')) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'An answer must name a trusted human question or an exact owner-authorized input.')
      if (!await isCurrentSourceEvent(tx, question)) throw new CoreError('SOURCE_NOT_CURRENT', 'The named question is no longer current.')
      const ticket = await tx.get<Work['ticket']>('ticket', command.ticketId)
      const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
      if (!ticket || !trigger) throw new CoreError('NOT_FOUND', 'The answer Ticket does not exist.')
      if (!association && (trigger.source.sourceInstanceId !== question.source.sourceInstanceId || question.threadId !== trigger.threadId)) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The question is outside this Ticket’s reachable source scope.')
      }
      const id = `${command.ticketId}:answer:${createHash('sha256').update(question.id).digest('hex')}`
      const destination = { sourceInstanceId: question.source.sourceInstanceId, actorId: question.authorId,
        eventId: question.objectId, ...(question.threadId ? { threadId: question.threadId } : {}) }
      const effect = await this.effects.enqueue(tx, { key: `answer:${question.id}`, stream: 'outbox', scope: command.ticketId,
        payload: { purpose: 'answer', ticketId: command.ticketId, deliveryId: id } })
      await this.deliveries.record(tx, { id, ticketId: command.ticketId, purpose: 'answer', text: command.text, destination,
        basis: { kind: 'human-question', questionEventId: question.id, questionText: question.text ?? '', fact: command.fact },
        effectId: effect.id, effectGeneration: effect.generation }, effect)
      await tx.insert('work-command', commandKey, { fingerprint, deliveryId: id })
      return id
    })
    const delivery = await this.storage.transaction(this.instanceId, tx => this.deliveries.get(tx, deliveryId))
    if (!delivery) throw new CoreError('INCOMPLETE_STATE', 'The queued answer is missing its delivery record.')
    return this.storage.transaction(this.instanceId, tx => this.deliveries.view(tx, delivery))
  }

  async answerAttention(command: { commandId: string; attentionId: string; text?: string; viewAction?: string; viewValues?: Record<string, unknown>; sourceEventId?: string;
    ticketId?: string; expectedGeneration?: string; expectedVersion?: number }, receiver?: Engine,
  mainAnswer?: { target: MainAnswerTarget; client?: ClientIdentity }, decided?: OperationReceipt) {
    await this.ensurePolicy()
    if (receiver) {
      if (!(receiver instanceof Engine) || receiver.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The answer receiver must be a trusted Engine in this Instance.')
      await receiver.ensurePolicy()
    }
    if (!command || Object.keys(command).some(key => !['commandId', 'attentionId', 'text', 'viewAction', 'viewValues', 'sourceEventId', 'ticketId', 'expectedGeneration', 'expectedVersion'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Answering Attention accepts one exact question and bounded answer only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.attentionId, 'attentionId')
    if (command.sourceEventId !== undefined) identifier(command.sourceEventId, 'sourceEventId')
    if (command.ticketId !== undefined) identifier(command.ticketId, 'ticketId')
    if (command.expectedGeneration !== undefined) identifier(command.expectedGeneration, 'expectedGeneration')
    if (command.expectedVersion !== undefined && (!Number.isSafeInteger(command.expectedVersion) || command.expectedVersion < 1)) {
      throw new CoreError('INVALID_INPUT', 'The Attention version must be a positive integer.')
    }
    const viewAnswer = command.viewAction !== undefined || command.viewValues !== undefined
    if (viewAnswer ? typeof command.viewAction !== 'string' || !command.viewAction || command.viewValues === undefined
      : typeof command.text !== 'string' || !command.text.trim() || Buffer.byteLength(command.text) > 65536) {
      throw new CoreError('INVALID_INPUT', 'An Attention answer needs bounded text or one current view answer.')
    }
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['attention-answer-v2', this.source.sourceInstanceId, this.source.actorId,
      command.attentionId, command.text ?? null, command.viewAction ?? null, command.viewValues ?? null, command.sourceEventId ?? null, command.ticketId ?? null,
      command.expectedGeneration ?? null, command.expectedVersion ?? null,
      ...(mainAnswer?.target.expectedDirectionVersion === undefined ? [] : [mainAnswer.target.expectedDirectionVersion]),
      ...(receiver ? [receiver.source.sourceInstanceId, receiver.source.actorId] : [])])).digest('hex')
    const answer = await commandTransaction(this.storage, this.instanceId, async tx => {
      if (mainAnswer) {
        const { target, client } = mainAnswer
        if (target.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The work question is outside the authorized Main Instance.')
        }
        if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Work controls require a configured native runtime.')
        identifier(target.expectedGeneration, 'expectedGeneration')
        const policy = await tx.get<StoredPolicy>('policy-state', this.policyKey())
        const allowed = policy?.configuration.allowedRequesterIds ?? this.source.intake?.allowedRequesterIds ?? this.source.allowedActorIds
        if (!allowed.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot answer work questions.')
        await checkQuestionIn(tx, target, client, 'command')
      }
      const existing = await tx.get<{ fingerprint: string; attentionId: string; inputId: string; operationRevision?: number }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The Attention answer command was reused for different input.')
        const answered = await tx.get<Attention>('attention', existing.attentionId)
        const input = await this.inputs.getInput(tx, existing.inputId)
        if (!answered || !input) throw new CoreError('INCOMPLETE_STATE', 'The answered Attention is missing its Input.')
        const fact = await this.workDelegation?.recordAttentionAnswerIn(tx, { ticketId: answered.ticketId, attentionId: answered.id,
          attentionVersion: answered.sequence, assignmentId: answered.assignmentId, sessionId: answered.sessionId,
          commandId: command.commandId, actorId: answered.answeredBy!, answer: answered.answerText!,
          answeredAt: answered.answeredAt!, inputId: input.id })
        if (mainAnswer && !fact) throw new CoreError('INCOMPLETE_STATE', 'The Main Attention answer fact is missing.')
        const operation = existing.operationRevision ? await operationForQuestionIn(tx, answered.id) : undefined
        return { attention: answered, input, operation: operation?.revision === existing.operationRevision ? operation : undefined }
      }
      await this.assertHostAdmissionIn(tx)
      const attention = await tx.get<Attention>('attention', command.attentionId)
      if (!attention) throw new CoreError('NOT_FOUND', 'The Attention does not exist.')
      if (requiresLocalReview(attention) && (command.sourceEventId || receiver || mainAnswer?.client || this.source.kind && this.source.kind !== 'desktop')) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', localReviewNotice)
      }
      if (command.ticketId !== undefined && command.ticketId !== attention.ticketId) {
        throw new CoreError('ATTENTION_STALE', 'The named work no longer owns this question.')
      }
      const ticket = await tx.get<Work['ticket']>('ticket', attention.ticketId)
      if (mainAnswer?.target.expectedDirectionVersion !== undefined && mainAnswer.target.expectedDirectionVersion !== (ticket?.directionVersion ?? 1)) {
        throw new CoreError('ATTENTION_STALE', 'The work direction changed before this answer.')
      }
      const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
      if (!ticket || !trigger || trigger.source.sourceInstanceId !== this.source.sourceInstanceId
        && trigger.deliveryOrigin?.source.sourceInstanceId !== this.source.sourceInstanceId) {
        throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The Attention Ticket belongs to a different source instance.')
      }
      let checkedViewAnswer: { answer: ProductViewAnswer; text: string } | undefined
      if (attention.view) {
        if (!viewAnswer || command.sourceEventId) throw new CoreError('INVALID_INPUT', 'A view card accepts only its validated product answer.')
        checkedViewAnswer = validateProductViewAnswer(attention.view, command.viewAction, command.viewValues)
      } else if (viewAnswer) {
        throw new CoreError('INVALID_INPUT', 'This Attention is not an answerable view card.')
      }
      const managedOrigin = !!trigger.deliveryOrigin
        && attention.destination.sourceInstanceId === trigger.deliveryOrigin.source.sourceInstanceId
        && attention.destination.actorId === trigger.deliveryOrigin.authorId
        && attention.destination.eventId === trigger.deliveryOrigin.eventId
        && attention.destination.threadId === trigger.deliveryOrigin.threadId
      const originTicket = !!trigger.deliveryOrigin && attention.destination.sourceInstanceId === trigger.deliveryOrigin.source.sourceInstanceId
      const foreign = attention.destination.sourceInstanceId !== this.source.sourceInstanceId && !originTicket
      let crossQuestionInput: WorkInput | undefined
      if (foreign) {
        await this.associationOwner(tx, attention.ticketId)
        const question = attention.questionSourceEventId ? await tx.get<SourceEvent>('source-event', attention.questionSourceEventId) : undefined
        const input = question ? await associatedInput(tx, attention.ticketId, question) : undefined
        if (!input || !question || input.association?.ownerSourceInstanceId !== this.source.sourceInstanceId
          || attention.destination.sourceInstanceId !== question.source.sourceInstanceId || attention.destination.actorId !== question.authorId
          || attention.destination.threadId !== question.threadId || attention.destination.eventId !== question.objectId) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'A cross-source Attention answer needs its exact owner-authorized question provenance.')
        }
        crossQuestionInput = input
      } else if (originTicket && attention.questionSourceEventId) {
        const question = await tx.get<SourceEvent>('source-event', attention.questionSourceEventId)
        // Main delegates the original event directly. Only later human inputs have Worker ownership records.
        const original = managedOrigin && trigger.deliveryOrigin?.sourceEventId === attention.questionSourceEventId
        const policy = await sourceHumanGrant(tx, this.source, attention.destination.sourceInstanceId)
        if (!question || !await isCurrentSourceEvent(tx, question) || question.authorKind !== 'human'
          || !policy.allowedRequesterIds.includes(requesterForPolicy(question)) || policy.selfActorIds?.includes(question.authorId)
          || question.source.kind === 'im' && !await this.imSourceAuthority?.(tx, question)
          || question.source.sourceInstanceId !== attention.destination.sourceInstanceId
          || question.authorId !== attention.destination.actorId || question.objectId !== attention.destination.eventId
          || question.threadId !== attention.destination.threadId) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The original source of this question is no longer authorized.')
        }
        if (!original) {
          const ownerships = await this.inputs.ownershipsForEventInTransaction(tx, question.id)
          const ownership = ownerships.find(candidate => candidate.ticketId === attention.ticketId && candidate.state === 'owned')
          const input = ownership && await this.inputs.getInput(tx, ownership.inputId)
          if (input?.sourceEventId !== question.id || input.ticketId !== attention.ticketId) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The original-source Attention is no longer backed by an active human Input.')
          }
        }
      }
      const answerers = this.source.intake?.allowedRequesterIds ?? this.source.allowedActorIds
      let actorId = this.source.actorId
      let answerText = checkedViewAnswer?.text ?? command.text!
      if (command.sourceEventId) {
        const inputSource = receiver ?? this
        const policy = await tx.get<StoredPolicy>('policy-state', inputSource.policyKey())
        if (!receiver && !foreign) {
          const candidate = await tx.get<SourceEvent>('source-event', command.sourceEventId)
          if (candidate && !answerers.includes(candidate.authorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This source actor cannot answer work questions.')
        }
        const event = await inputSource.sourceEvents.associationCandidate(tx, command.sourceEventId,
          policy?.configuration.allowedRequesterIds ?? inputSource.source.intake?.allowedRequesterIds ?? inputSource.source.allowedActorIds)
        if (event.source.sourceInstanceId !== attention.destination.sourceInstanceId || event.threadId !== attention.destination.threadId) throw new CoreError('ANSWER_THREAD_MISMATCH', 'The answer event is outside the question source and Thread.')
        if (event.authorId !== attention.destination.actorId) throw new CoreError('ANSWER_ACTOR_MISMATCH', 'The native answer must come from the actual question recipient.')
        actorId = event.authorId
        answerText = event.text!
      }
      if (!command.sourceEventId && !answerers.includes(actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot answer work questions.')
      if (!foreign && !originTicket && !managedOrigin && actorId !== attention.destination.actorId) throw new CoreError('ANSWER_ACTOR_MISMATCH', 'The current actor does not match the question recipient.')
      const connectorNote = await answerConnectorIn(tx, this.connectorServices, attention, mainAnswer?.target, answerText)
      const result = await this.attentions.answer(tx, { ticketId: attention.ticketId, attentionId: attention.id, text: answerText,
        ...(connectorNote ? { connectorNote } : {}),
        commandId: command.commandId, actorId, ...(command.sourceEventId ? { sourceEventId: command.sourceEventId } : {}),
        ...(command.expectedGeneration === undefined ? {} : { expectedGeneration: command.expectedGeneration }),
        ...(command.expectedVersion === undefined ? {} : { expectedVersion: command.expectedVersion }),
        ...(checkedViewAnswer ? { viewAnswer: checkedViewAnswer.answer } : {}) })
      await this.capabilityLibrary?.answerRequestIn(tx, attention.id, mainAnswer?.target.workItemId, answerText)
      if (command.sourceEventId && crossQuestionInput?.association) {
        result.input = { ...result.input, association: { ...crossQuestionInput.association, sourceActorId: actorId,
          reason: `Authorized native answer to ${attention.id}`, checkedAt: Date.now() } }
        await tx.replace('work-input', result.input.id, result.input)
      }
      let operation = await operationForQuestionIn(tx, attention.id)
      if (operation || decided) {
        const decision = (Object.keys(recoveryAnswers) as Array<keyof typeof recoveryAnswers>)
          .find(key => recoveryAnswers[key] === answerText.trim())
        if (!decision) throw new CoreError('INVALID_INPUT', 'Select a recovery option for the original device job.')
        if (!operation || operation.ticketId !== attention.ticketId || operation.state !== 'unknown'
          || decided && (operation.operationId !== decided.operationId || operation.revision !== decided.revision || operation.decision !== decision)) {
          throw new CoreError('ATTENTION_STALE', 'The device job changed before this recovery answer.')
        }
        if (!decided) operation = await decideOperationIn(tx, operation.operationId, decision, operation.revision)
      }
      await tx.insert('work-command', commandKey, { fingerprint, attentionId: result.attention.id, inputId: result.input.id,
        ...(operation ? { operationRevision: operation.revision } : {}) })
      const fact = await this.workDelegation?.recordAttentionAnswerIn(tx, { ticketId: result.attention.ticketId,
        attentionId: result.attention.id, attentionVersion: result.attention.sequence,
        assignmentId: result.attention.assignmentId, sessionId: result.attention.sessionId,
        commandId: command.commandId, actorId: result.attention.answeredBy!, answer: result.attention.answerText!,
        answeredAt: result.attention.answeredAt!, inputId: result.input.id })
      if (mainAnswer && !fact) throw new CoreError('INCOMPLETE_STATE', 'The Main Attention answer fact is missing.')
      return { ...result, operation }
    })
    if (answer.operation) await this.applyOperationDecision(answer.operation)
    return { attention: answer.attention, input: answer.input }
  }

  async applyOperationDecision(receipt: OperationReceipt): Promise<void> {
    const { ticketId, decision, operationId, revision } = receipt
    if (!ticketId || !decision || receipt.source === 'policy') return
    const current = await this.storage.transaction(this.instanceId, async tx => {
      await this.assertTicketReadableIn(tx, ticketId)
      return readOperationIn(tx, operationId)
    })
    if (!current || current.revision !== revision || current.decision !== decision || current.state !== 'unknown') return
    const commandId = 'recover:' + createHash('sha256').update(JSON.stringify([operationId, revision])).digest('hex')
    if (current.attentionId && (await this.attentions.get(current.attentionId))?.status === 'waiting') {
      await this.answerAttention({ commandId, ticketId, attentionId: current.attentionId, text: recoveryAnswers[decision] }, undefined, undefined, current)
      return
    }
    if (decision === 'stop') {
      await this.stopTicket({ commandId, ticketId, reason: 'Stopped by the user while verifying an external operation.' })
    } else if (decision === 'recheck') {
      if (current.source === 'remote') await this.reconcileRemoteWork({ commandId, ticketId })
      if (current.source === 'github' && current.deliveryId && current.effectId && current.generation) {
        const delivery = await this.storage.transaction(this.instanceId, tx => this.deliveries.get(tx, current.deliveryId!))
        if (delivery?.ticketId !== ticketId || delivery.effectId !== current.effectId || delivery.effectGeneration !== current.generation) {
          throw new CoreError('REFERENCE_STALE', 'This receipt belongs to an earlier delivery. Review the current result.')
        }
        await this.effects.reconcile(current.effectId, current.generation, { inspectOnly: true })
      }
      this.effects.wake()
    }
  }

  private async requireMainWorkControl(request: { instanceId: string; workItemId: string; ticketId: string }) {
    if (request.instanceId !== this.instanceId || !this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The work control is outside the authorized Main Instance.')
    }
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Work controls require a configured native runtime.')
    identifier(request.workItemId, 'workItemId')
    identifier(request.ticketId, 'ticketId')
    const binding = await this.mainFor(request).open(request)
    await this.storage.transaction(this.instanceId, async tx => {
      const item = await tx.get<MainWorkItem>('work-item', request.workItemId)
      const brief = item ? await tx.get<import('./work-delegation.js').MainWorkBrief>('work-brief', item.workBriefId) : undefined
      const receipt = await tx.get<import('./work-delegation.js').MainWorkReceipt>('work-receipt', request.workItemId)
      const ticketIndex = await tx.get<{ ticketId: string }>('work-item-ticket', request.workItemId)
      if (!item || !brief || brief.mainId !== binding.mainId || brief.instanceId !== this.instanceId
        || receipt?.status !== 'accepted' || (receipt.ticketId ?? ticketIndex?.ticketId) !== request.ticketId) {
        throw new CoreError('NOT_FOUND', 'The named work card does not match this Main Instance.')
      }
    })
  }

  private async requireMigration(command: MainMigrationCommand, step: 'prepare' | 'verify' | 'handoff', clientId?: string): Promise<MigrationReview | undefined> {
    identifier(command.expectedGeneration, 'expectedGeneration')
    if (command.expectedMigration === undefined && command.conversationId === undefined && !clientId) {
      await this.requireMainWorkControl(command)
      return
    }
    const { instanceId, workItemId, ticketId, expectedMigration } = command
    identifier(expectedMigration, 'expectedMigration')
    const conversationId = command.conversationId ?? 'main'
    const { mainId, readIn } = await this.workDetailReader({ instanceId, conversationId, workItemId, ticketId, migration: true }, clientId)
    return { address: { conversationId, mainId, workItemId, ...(clientId ? { clientId } : {}) }, expectedMigration,
      checkIn: async (tx, replay) => {
        const detail = await readIn(tx)
        if (!detail.migration?.writable) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot migrate this work.')
        // The original command can be acknowledged after its own write has advanced the generation or copy.
        if (!replay) assertWorkMigration(detail, { ...command, conversationId }, step)
      } }
  }

  async prepareMainHandoff(command: MainMigrationCommand & { targetEnvironmentId: string }, clientId?: string) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'conversationId', 'expectedMigration', 'commandId', 'workItemId', 'ticketId',
      'expectedGeneration', 'targetEnvironmentId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Preparing a Main handoff accepts only its exact work card and target.')
    }
    const review = await this.requireMigration(command, 'prepare', clientId)
    return this.prepareHandoffCopy({ commandId: command.commandId, ticketId: command.ticketId,
      targetEnvironmentId: command.targetEnvironmentId, expectedGeneration: command.expectedGeneration }, review)
  }

  async verifyMainHandoff(command: MainMigrationCommand, clientId?: string) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'conversationId', 'expectedMigration', 'commandId', 'workItemId', 'ticketId',
      'expectedGeneration'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Verifying a Main handoff accepts only its exact work card.')
    }
    const review = await this.requireMigration(command, 'verify', clientId)
    return this.verifyHandoffCopy({ commandId: command.commandId, ticketId: command.ticketId,
      expectedGeneration: command.expectedGeneration }, review)
  }

  async requestMainHandoff(command: MainMigrationCommand & { targetEnvironmentId: string; reason: string }, clientId?: string) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'conversationId', 'expectedMigration', 'commandId', 'workItemId', 'ticketId',
      'expectedGeneration', 'targetEnvironmentId', 'reason'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Requesting a Main handoff accepts only its exact work card, target and reason.')
    }
    const review = await this.requireMigration(command, 'handoff', clientId)
    const record = await this.requestHandoff({ commandId: command.commandId, ticketId: command.ticketId,
      targetEnvironmentId: command.targetEnvironmentId, reason: command.reason,
      expectedGeneration: command.expectedGeneration }, review)
    return visibleEnvironmentHandoff(record)
  }

  async answerMainAttention(command: MainAnswerTarget & { text: string }, client?: ClientIdentity) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'conversationId', 'commandId', 'workItemId', 'ticketId', 'expectedGeneration', 'expectedDirectionVersion',
      'attentionId', 'attentionVersion', 'text'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Answering a Main work card accepts only its exact current question and text.')
    }
    identifier(command.attentionId, 'attentionId')
    const result = await this.answerAttention({
      commandId: command.commandId,
      attentionId: command.attentionId,
      ticketId: command.ticketId,
      expectedGeneration: command.expectedGeneration,
      expectedVersion: command.attentionVersion,
      text: command.text,
    }, undefined, { target: command, ...(client ? { client } : {}) })
    this.effects.wake()
    return result
  }

  async answerMainView(command: MainAnswerTarget & { action: string; values: Record<string, unknown> }, client?: ClientIdentity) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'conversationId', 'commandId', 'workItemId', 'ticketId', 'expectedGeneration', 'expectedDirectionVersion',
      'attentionId', 'attentionVersion', 'action', 'values'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Answering a Main view accepts only its exact current work and submitted values.')
    }
    identifier(command.action, 'action')
    const result = await this.answerAttention({
      commandId: command.commandId,
      attentionId: command.attentionId,
      ticketId: command.ticketId,
      expectedGeneration: command.expectedGeneration,
      expectedVersion: command.attentionVersion,
      viewAction: command.action,
      viewValues: command.values,
    }, undefined, { target: command, ...(client ? { client } : {}) })
    this.effects.wake()
    return result
  }

  async stopMainWork(command: { instanceId: string; commandId: string; workItemId: string; ticketId: string;
    expectedGeneration?: string; expectedTicketVersion: number; reason: string }) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'commandId', 'workItemId', 'ticketId',
      'expectedGeneration', 'expectedTicketVersion', 'reason'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Stopping work accepts only its exact card target and reason.')
    }
    if (!Number.isSafeInteger(command.expectedTicketVersion) || command.expectedTicketVersion < 1) {
      throw new CoreError('INVALID_INPUT', 'Stopping a Main work card needs its exact Ticket version.')
    }
    await this.requireMainWorkControl(command)
    return this.stopTicket({ commandId: command.commandId, ticketId: command.ticketId, reason: command.reason,
      ...(command.expectedGeneration === undefined ? {} : { expectedGeneration: command.expectedGeneration }),
      expectedTicketVersion: command.expectedTicketVersion })
  }

  async reconcileMainStop(command: { instanceId: string; commandId: string; workItemId: string; ticketId: string }) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'commandId', 'workItemId', 'ticketId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Reconciling a Main stop accepts only its exact work card.')
    }
    await this.requireMainWorkControl(command)
    return this.reconcileStop({ commandId: command.commandId, ticketId: command.ticketId })
  }

  async resumeMainWork(command: { instanceId: string; commandId: string; workItemId: string; ticketId: string; expectedGeneration: string }) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'commandId', 'workItemId', 'ticketId', 'expectedGeneration'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Resuming work accepts only its exact card target.')
    }
    await this.requireMainWorkControl(command)
    return this.resumeTicket({ commandId: command.commandId, ticketId: command.ticketId,
      expectedGeneration: command.expectedGeneration })
  }

  async retryMainWork(command: { instanceId: string; commandId: string; workItemId: string; ticketId: string; expectedGeneration: string; reason: string }) {
    if (!command || Object.keys(command).some(key => !['instanceId', 'commandId', 'workItemId', 'ticketId', 'expectedGeneration', 'reason'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Retrying work accepts only its exact card target and reason.')
    }
    await this.requireMainWorkControl(command)
    return this.retryTicket({ commandId: command.commandId, ticketId: command.ticketId, reason: command.reason,
      expectedGeneration: command.expectedGeneration })
  }

  async stopTicket(command: { commandId: string; ticketId: string; reason: string; expectedGeneration?: string;
    expectedTicketVersion?: number }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Stopping work requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'reason', 'expectedGeneration', 'expectedTicketVersion'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Stopping work accepts its exact command, Ticket and version only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (command.expectedGeneration !== undefined) identifier(command.expectedGeneration, 'expectedGeneration')
    if (command.expectedTicketVersion !== undefined && (!Number.isSafeInteger(command.expectedTicketVersion) || command.expectedTicketVersion < 1)) {
      throw new CoreError('INVALID_INPUT', 'The Ticket card version must be a positive integer.')
    }
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2048) throw new CoreError('INVALID_INPUT', 'Stopping work needs a bounded reason.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot stop work.')
    return this.execution.stopTicket({ ...command, actorId: this.source.actorId })
  }

  /** Inspects and cancels a remote stop's original jobs; confirms only ranges the device reports quiet. */
  async reconcileStop(command: { commandId: string; ticketId: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Reconciling a stop requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Reconciling a stop accepts commandId and ticketId only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot reconcile a stop.')
    }
    const key = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(JSON.stringify(['reconcile-stop', this.instanceId, command.ticketId])).digest('hex')
    await commandTransaction(this.storage, this.instanceId, async transaction => {
      const prior = await transaction.get<{ fingerprint: string }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The reconcile command was reused for different work.')
        return
      }
      await transaction.insert('work-command', key, { fingerprint })
    })
    return this.execution.reconcileRemoteStop(command.ticketId)
  }

  /** Reconciles persisted remote jobs by their original device identity, optionally for one Ticket. */
  async reconcileRemoteWork(command: { commandId: string; ticketId?: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Reconciling remote work requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Reconciling remote work accepts commandId and an optional ticketId only.')
    }
    identifier(command.commandId, 'commandId')
    if (command.ticketId !== undefined) identifier(command.ticketId, 'ticketId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This actor cannot reconcile remote work.')
    }
    const key = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(JSON.stringify(['reconcile-remote-work', this.instanceId, command.ticketId ?? null])).digest('hex')
    await commandTransaction(this.storage, this.instanceId, async transaction => {
      const prior = await transaction.get<{ fingerprint: string }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The remote reconciliation command was reused for different work.')
        return
      }
      await transaction.insert('work-command', key, { fingerprint })
    })
    return this.execution.reconcileRemoteWork(command.ticketId)
  }

  async resumeTicket(command: { commandId: string; ticketId: string; expectedGeneration?: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Resuming work requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'expectedGeneration'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Resuming work accepts its exact command and Ticket version only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (command.expectedGeneration !== undefined) identifier(command.expectedGeneration, 'expectedGeneration')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot resume work.')
    return this.execution.resumeTicket({ ...command, actorId: this.source.actorId })
  }

  async retryTicket(command: { commandId: string; ticketId: string; reason: string; expectedGeneration?: string }) {
    await this.ensurePolicy()
    if (!this.execution) throw new CoreError('WORKER_NOT_ENABLED', 'Retrying work requires a configured native runtime.')
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'reason', 'expectedGeneration'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Retrying work accepts its exact command, Ticket, reason and version only.')
    }
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (command.expectedGeneration !== undefined) identifier(command.expectedGeneration, 'expectedGeneration')
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2048) throw new CoreError('INVALID_INPUT', 'Retrying work needs a bounded reason.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot retry work.')
    return this.execution.retryTicket({ ...command, actorId: this.source.actorId })
  }

  async updateIntakePolicy(command: { commandId: string; expectedRevision: number; policy: IntakePolicy; origin?: 'manual' | 'sync'; sourceRevision?: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'expectedRevision', 'policy', 'origin', 'sourceRevision'].includes(key))) throw new CoreError('INVALID_INPUT', 'A Policy update accepts commandId, expectedRevision, policy, origin and sourceRevision only.')
    if (command.origin !== 'sync') this.assertAuthoringActor()
    if (!this.evaluations) throw new CoreError('INTAKE_NOT_CONFIGURED', 'Configure an Intake Policy before changing it.')
    identifier(command.commandId, 'commandId')
    if (!Number.isInteger(command.expectedRevision) || command.expectedRevision < 1) throw new CoreError('INVALID_INPUT', 'Policy expectedRevision must be a positive integer.')
    if (command.origin !== undefined && command.origin !== 'manual' && command.origin !== 'sync') throw new CoreError('INVALID_INPUT', 'Policy origin is manual or sync.')
    if (command.origin === 'sync' && (typeof command.sourceRevision !== 'string' || !command.sourceRevision.trim() || Buffer.byteLength(command.sourceRevision) > 512)) throw new CoreError('INVALID_INPUT', 'A synchronised Policy update needs a bounded sourceRevision.')
    const assessor = command.policy.assess ?? this.defaultAssessor
    const { assess: _providedAssess, ...commandConfiguration } = command.policy
    const configurationSnapshot = structuredClone(commandConfiguration)
    const policy: IntakePolicy = assessor ? { ...configurationSnapshot, assess: assessor } : configurationSnapshot
    validateIntakePolicy(policy)
    const { assess: _assess, ...configuration } = policy
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['policy-update-v1', command.expectedRevision, command.origin ?? 'manual', command.sourceRevision ?? null, configuration])).digest('hex')
    const outcome = await commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string; revision: number }>('work-command', commandKey)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The Policy command was reused with different input.')
        return { revision: prior.revision, replayed: true }
      }
      const current = await tx.get<StoredPolicy>('policy-state', this.policyKey())
      if (!current) throw new CoreError('INCOMPLETE_STATE', 'The current Policy snapshot is missing.')
      if (current.revision !== command.expectedRevision) throw new CoreError('POLICY_REVISION_CONFLICT', 'The Policy changed after this update was prepared.')
      if (command.origin === 'sync' && current.sourceRevision === command.sourceRevision) throw new CoreError('STALE_POLICY_SYNC', 'This member-sync revision was already applied.')
      const nextRevision = current.revision + 1
      const stored: StoredPolicy = { revision: nextRevision, configuration, origin: command.origin ?? 'manual',
        ...(command.sourceRevision ? { sourceRevision: command.sourceRevision } : {}), updatedAt: Date.now() }
      await tx.replace('policy-state', this.policyKey(), stored)
      await tx.insert('policy-history', `${JSON.stringify(['policy-history', this.source.sourceInstanceId])}:${nextRevision}`, stored)
      const interrupted = await this.evaluations!.invalidateForPolicyChange(tx, 'POLICY_CHANGED')
      const affectedTicketIds = new Set<string>()
      for (const evaluation of interrupted) {
        const requeue: StoredPolicyNotice = { key: `${JSON.stringify(['policy-reevaluation', this.source.sourceInstanceId])}:${evaluation.evaluationId}`,
          ticketId: evaluation.evaluationId, revision: nextRevision, reason: 'POLICY_CHANGED' }
        await tx.insert('policy-reevaluation', requeue.key, requeue)
        for (const eventId of evaluation.candidateEventIds) {
          for (const ownership of await this.inputs.ownershipsForEventInTransaction(tx, eventId)) {
            if (ownership.state === 'owned') affectedTicketIds.add(ownership.ticketId)
          }
        }
      }
      let ticketCursor: string | undefined
      let liveTickets = 0
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page = await tx.scan<Work['ticket']>('ticket', { limit: 100, ...(ticketCursor ? { after: ticketCursor } : {}) })
        for (const item of page.items) {
          const trigger = await tx.get<Work['trigger']>('trigger', item.value.triggerId)
          if (item.value.state !== 'open' || trigger?.source.sourceInstanceId !== this.source.sourceInstanceId || !affectedTicketIds.has(item.value.id)) continue
          liveTickets++
          if (liveTickets > 1000) throw new CoreError('POLICY_NOTICE_LIMIT', 'Too many live Tickets require a Policy notification.')
          await this.effects.enqueue(tx, { key: `policy:${item.value.id}:${nextRevision}`, stream: 'outbox', scope: item.value.id,
            payload: { purpose: 'policy', ticketId: item.value.id, revision: nextRevision } })
        }
        if (!page.cursor) break
        ticketCursor = page.cursor
        if (pageCount === 9) {
          const confirmation = await tx.scan<Work['ticket']>('ticket', { limit: 1, after: ticketCursor })
          if (!confirmation.items[0]) break
          throw new CoreError('POLICY_NOTICE_LIMIT', 'The live Ticket scan exceeded its 1000-record budget.')
        }
      }
      await tx.insert('work-command', commandKey, { fingerprint, revision: nextRevision })
      return { revision: nextRevision, replayed: false }
    })
    if (outcome.replayed) {
      const current = await this.storage.transaction(this.instanceId, tx => tx.get<StoredPolicy>('policy-state', this.policyKey()))
      return { revision: current?.revision ?? outcome.revision, policy: current ? structuredClone(current.configuration) : { ...configuration }, processingPaused: this.processingPaused }
    }
    this.applyPolicy(policy, outcome.revision)
    void this.drainPolicyReevaluations().catch(() => {})
    return { revision: outcome.revision, policy: { ...configuration }, processingPaused: this.processingPaused }
  }

  /**
   * A trusted maintainer instruction is interpreted into one constrained roles or policy change,
   * then applied with the same revision CAS as the settings surface. A conflict keeps a draft.
   */
  async updateBehaviorFromInstruction(
    command: { commandId: string; instruction: string; expectedRoleRevision?: number; expectedPolicyRevision?: number; signal?: AbortSignal },
    interpreter: BehaviorInterpreter,
  ): Promise<BehaviorInstructionRecord> {
    await this.ensurePolicy()
    this.assertAuthoringActor()
    if (!command || Object.keys(command).some(key => !['commandId', 'instruction', 'expectedRoleRevision', 'expectedPolicyRevision', 'signal'].includes(key))) throw new CoreError('INVALID_INPUT', 'A behavior instruction accepts commandId, instruction, expected revisions and a signal only.')
    identifier(command.commandId, 'commandId')
    if (typeof command.instruction !== 'string' || !command.instruction.trim() || Buffer.byteLength(command.instruction) > 16_384) throw new CoreError('INVALID_INPUT', 'A behavior instruction is bounded and nonempty.')
    for (const value of [command.expectedRoleRevision, command.expectedPolicyRevision]) {
      if (value !== undefined && (!Number.isInteger(value) || value < 1)) throw new CoreError('INVALID_INPUT', 'Expected revisions are positive integers.')
    }
    if (typeof interpreter !== 'function') throw new CoreError('INVALID_CONFIG', 'A behavior interpreter is required.')
    if (command.signal !== undefined && (typeof command.signal !== 'object' || typeof command.signal.aborted !== 'boolean')) throw new CoreError('INVALID_INPUT', 'The behavior instruction signal is invalid.')
    const fingerprint = createHash('sha256').update(canonicalJson(['behavior-instruction-v1', this.instanceId, this.source.actorId,
      command.instruction, command.expectedRoleRevision ?? null, command.expectedPolicyRevision ?? null])).digest('hex')
    const key = instructionKey(command.commandId)
    const now = Date.now()
    const leaseUntil = now + 120_000
    const claimed: LeasedBehaviorInstruction = await commandTransaction(this.storage, this.instanceId, async transaction => {
      const prior = await transaction.get<LeasedBehaviorInstruction>('behavior-instruction', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The behavior instruction command was reused with different input.')
        if (prior.status !== 'interpreting' && prior.status !== 'applying') return prior
        if ((prior.leaseUntil ?? 0) > now) throw new CoreError('INSTRUCTION_IN_PROGRESS', 'Another interpreter is still working on this instruction.')
        const renewed: LeasedBehaviorInstruction = { ...prior, leaseToken: randomUUID(), leaseUntil, updatedAt: now }
        await transaction.replace('behavior-instruction', key, renewed)
        return renewed
      }
      const next: LeasedBehaviorInstruction = {
        id: randomUUID(), instanceId: this.instanceId, commandId: command.commandId, actorId: this.source.actorId,
        instruction: command.instruction, fingerprint, status: 'interpreting', leaseToken: randomUUID(), leaseUntil, createdAt: now, updatedAt: now,
        ...(command.expectedRoleRevision === undefined ? {} : { expectedRoleRevision: command.expectedRoleRevision }),
        ...(command.expectedPolicyRevision === undefined ? {} : { expectedPolicyRevision: command.expectedPolicyRevision }),
      }
      await transaction.insert('behavior-instruction', key, next)
      return next
    })
    if (claimed.status !== 'interpreting' && claimed.status !== 'applying') return claimed
    const currentRoles = await this.getRoleConfig()
    const currentPolicy = this.evaluations === undefined ? undefined : await this.getIntakePolicy()
    let change = claimed.change
    if (change === undefined) {
      try {
        change = validateBehaviorChange(await interpreter({
          instruction: command.instruction, roles: structuredClone(currentRoles), ...(currentPolicy === undefined ? {} : { policy: currentPolicy.policy }), signal: command.signal ?? new AbortController().signal,
        }))
      } catch (error) {
        return this.finishBehaviorInstruction(claimed, { status: 'failed', error: error instanceof Error ? error.message : String(error) }, key)
      }
      const prepared = await this.prepareBehaviorInstruction(claimed, change, key)
      if (prepared.status !== 'applying') return prepared
      change = prepared.change
    }
    const appliedChange = change!
    const metadata = { change: appliedChange, summary: appliedChange.summary,
      ...(appliedChange.interpreterVersion === undefined ? {} : { interpreterVersion: appliedChange.interpreterVersion }),
      ...(appliedChange.model === undefined ? {} : { model: appliedChange.model }) }
    try {
      if (appliedChange.target === 'roles') {
        const expected = command.expectedRoleRevision ?? claimed.expectedRoleRevision
        if (expected === undefined) throw new CoreError('INVALID_INPUT', 'A roles instruction needs expectedRoleRevision.')
        if (expected === currentRoles.revision) {
          const proposed = resolveRoleModels(appliedChange.roles!)
          for (const role of ['main', 'router', 'worker'] as const) {
            const before = currentRoles.roles[role]
            const after = proposed[role]
            if (before?.name !== after?.name || before?.modelSource !== after?.modelSource
              || canonicalJson(before?.model ?? null) !== canonicalJson(after?.model ?? null)) {
              throw new CoreError('INVALID_CONFIG', 'A behavior instruction cannot change role names or model routes.')
            }
          }
        }
        const view = await this.updateRoleConfig({ commandId: `${command.commandId}:roles`, expectedRevision: expected, roles: appliedChange.roles! })
        return this.finishBehaviorInstruction(claimed, { ...metadata, status: 'applied', effectiveRoleRevision: view.revision }, key)
      }
      const expected = command.expectedPolicyRevision ?? claimed.expectedPolicyRevision
      if (expected === undefined) throw new CoreError('INVALID_INPUT', 'A policy instruction needs expectedPolicyRevision.')
      const latest = await this.getIntakePolicy()
      const policy = { ...latest.policy, ...appliedChange.policy!, allowedRequesterIds: latest.policy.allowedRequesterIds,
        allowedBotActorIds: latest.policy.allowedBotActorIds,
        ...(latest.policy.selfActorIds === undefined ? {} : { selfActorIds: latest.policy.selfActorIds }) }
      const view = await this.updateIntakePolicy({ commandId: `${command.commandId}:policy`, expectedRevision: expected, policy })
      return this.finishBehaviorInstruction(claimed, { ...metadata, status: 'applied', effectivePolicyRevision: view.revision }, key)
    } catch (error) {
      if (error instanceof CoreError && (error.code === 'CONFIG_REVISION_CONFLICT' || error.code === 'POLICY_REVISION_CONFLICT')) {
        const roles = await this.getRoleConfig()
        const policy = this.evaluations === undefined ? undefined : await this.getIntakePolicy()
        const draft: ConfigDraft = {
          id: claimed.id, instanceId: this.instanceId, instructionId: claimed.id, commandId: command.commandId, actorId: this.source.actorId,
          instruction: command.instruction, change: appliedChange, currentRoleRevision: roles.revision, ...(policy === undefined ? {} : { currentPolicyRevision: policy.revision }),
          status: 'conflict', createdAt: Date.now(),
          ...(command.expectedRoleRevision === undefined ? {} : { expectedRoleRevision: command.expectedRoleRevision }),
          ...(command.expectedPolicyRevision === undefined ? {} : { expectedPolicyRevision: command.expectedPolicyRevision }),
        }
        await this.storage.transaction(this.instanceId, async transaction => {
          if (!await transaction.replace('config-draft', draftKey(draft.id), draft)) await transaction.insert('config-draft', draftKey(draft.id), draft)
        })
        return this.finishBehaviorInstruction(claimed, { ...metadata, status: 'conflict', draftId: draft.id, error: error.message }, key)
      }
      return this.finishBehaviorInstruction(claimed, { ...metadata, status: 'failed', error: error instanceof Error ? error.message : String(error) }, key)
    }
  }

  private async prepareBehaviorInstruction(claimed: LeasedBehaviorInstruction, change: BehaviorChange, key: string): Promise<BehaviorInstructionRecord> {
    return commandTransaction(this.storage, this.instanceId, async transaction => {
      const current = await transaction.get<LeasedBehaviorInstruction>('behavior-instruction', key)
      if (!current) throw new CoreError('INCOMPLETE_STATE', 'The behavior instruction claim is missing.')
      if (current.status !== 'interpreting' && current.status !== 'applying') return current
      if (current.id !== claimed.id || current.leaseToken !== claimed.leaseToken) {
        throw new CoreError('INSTRUCTION_CHANGED', 'The behavior instruction claim changed while it was interpreted.')
      }
      if (current.status === 'applying' && current.change !== undefined) return current
      const next: LeasedBehaviorInstruction = { ...current, change, summary: change.summary,
        ...(change.interpreterVersion === undefined ? {} : { interpreterVersion: change.interpreterVersion }),
        ...(change.model === undefined ? {} : { model: change.model }), status: 'applying', leaseUntil: Date.now() + 120_000, updatedAt: Date.now() }
      await transaction.replace('behavior-instruction', key, next)
      return next
    })
  }

  private async finishBehaviorInstruction(claimed: LeasedBehaviorInstruction, fields: Partial<BehaviorInstructionRecord>, key: string): Promise<BehaviorInstructionRecord> {
    return commandTransaction(this.storage, this.instanceId, async transaction => {
      const current = await transaction.get<LeasedBehaviorInstruction>('behavior-instruction', key)
      if (!current) throw new CoreError('INCOMPLETE_STATE', 'The behavior instruction claim is missing.')
      if (current.status !== 'interpreting' && current.status !== 'applying') return current
      if (current.id !== claimed.id || current.leaseToken !== claimed.leaseToken) return current
      const next: LeasedBehaviorInstruction = { ...current, ...fields, leaseUntil: Date.now(), updatedAt: Date.now() }
      await transaction.replace('behavior-instruction', key, next)
      return next
    })
  }

  async getBehaviorInstructions(): Promise<BehaviorInstructionRecord[]> {
    return this.storage.transaction(this.instanceId, transaction => this.scanBehaviorRecords<BehaviorInstructionRecord>(transaction, 'behavior-instruction'))
  }

  async getBehaviorInstruction(commandId: string): Promise<BehaviorInstructionRecord | undefined> {
    identifier(commandId, 'commandId')
    return this.storage.transaction(this.instanceId, transaction => transaction.get<BehaviorInstructionRecord>('behavior-instruction', instructionKey(commandId)))
  }

  async getConfigDraft(draftId: string): Promise<ConfigDraft | undefined> {
    identifier(draftId, 'draftId')
    return this.storage.transaction(this.instanceId, transaction => transaction.get<ConfigDraft>('config-draft', draftKey(draftId)))
  }

  async listConfigDrafts(): Promise<ConfigDraft[]> {
    return this.storage.transaction(this.instanceId, transaction => this.scanBehaviorRecords<ConfigDraft>(transaction, 'config-draft'))
  }

  private async scanBehaviorRecords<T extends { createdAt: number }>(transaction: AsyncTx, kind: 'behavior-instruction' | 'config-draft'): Promise<T[]> {
    const items: T[] = []
    let cursor: string | undefined
    for (let pageCount = 0; pageCount < 10; pageCount++) {
      const page = await transaction.scan<T>(kind, { limit: 100, ...(cursor === undefined ? {} : { after: cursor }) })
      items.push(...page.items.map(item => item.value))
      if (!page.cursor) break
      cursor = page.cursor
    }
    return items.sort((left, right) => right.createdAt - left.createdAt)
  }

  async setProcessingPaused(command: { commandId: string; paused: boolean }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'paused'].includes(key))) throw new CoreError('INVALID_INPUT', 'Pausing processing accepts commandId and paused only.')
    identifier(command.commandId, 'commandId')
    if (typeof command.paused !== 'boolean') throw new CoreError('INVALID_INPUT', 'paused must be boolean.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['processing-pause-v1', command.paused])).digest('hex')
    const outcome = await commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string; state: ProcessingState }>('work-command', commandKey)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The pause command was reused with different input.')
        return { state: prior.state, replayed: true }
      }
      const current = await tx.get<ProcessingState>('processing-state', this.processingKey())
      const next: ProcessingState = { paused: command.paused, revision: (current?.revision ?? 0) + 1, updatedAt: Date.now() }
      if (!await tx.replace('processing-state', this.processingKey(), next)) await tx.insert('processing-state', this.processingKey(), next)
      await tx.insert('work-command', commandKey, { fingerprint, state: next })
      return { state: next, replayed: false }
    })
    if (outcome.replayed) return outcome.state
    this.processingPaused = outcome.state.paused
    this.evaluations?.setPaused(this.processingPaused)
    if (outcome.state.paused) this.effects.setPaused(true)
    else {
      await this.effects.resume()
      this.evaluations?.resume()
      try { await this.recoverInterruptedHandoffs() }
      catch { /* The pause itself is committed; a later startup or unpause retries reconciliation. */ }
    }
    return outcome.state
  }

  async addThreadSubscription(command: { commandId: string; ticketId: string; threadId: string; reason: string; mode?: 'worker' | 'context' }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'threadId', 'reason', 'mode'].includes(key))) throw new CoreError('INVALID_INPUT', 'A Thread subscription accepts commandId, ticketId, threadId, reason and mode only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.threadId, 'threadId')
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2048) throw new CoreError('INVALID_INPUT', 'A Thread subscription needs a bounded reason.')
    if (command.mode !== undefined && command.mode !== 'worker' && command.mode !== 'context') throw new CoreError('INVALID_INPUT', 'A Thread subscription mode is worker or context.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor is not authorized to manage subscriptions.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['manual-subscription-v1', this.source.sourceInstanceId, this.source.actorId, command.ticketId, command.threadId, command.reason, command.mode ?? 'worker'])).digest('hex')
    await commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The subscription command was reused for different input.')
        return
      }
      await this.inputs.addSubscription(tx, command.ticketId, command.threadId, 'manual', false, command.mode ?? 'worker', command.reason, this.source.actorId)
      await tx.insert('work-command', commandKey, { fingerprint })
    })
    return this.inputs.direction(command.ticketId)
  }

  async attachSourceEvent(command: { commandId: string; eventId: string; ticketId: string; reason: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'eventId', 'ticketId', 'reason'].includes(key))) throw new CoreError('INVALID_INPUT', 'Explicit attach accepts commandId, eventId, ticketId and reason only.')
    identifier(command.commandId, 'commandId'); identifier(command.eventId, 'eventId'); identifier(command.ticketId, 'ticketId')
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2048) throw new CoreError('INVALID_INPUT', 'Explicit attach needs a bounded reason.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor is not authorized to attach events.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['explicit-attach-v1', this.source.sourceInstanceId, this.source.actorId, command.eventId, command.ticketId, command.reason])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string; inputId: string }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The attach command was reused for different input.')
        return (await this.inputs.getInput(tx, existing.inputId))!
      }
      const event = await tx.get<SourceEvent>('source-event', command.eventId)
      if (!event) throw new CoreError('NOT_FOUND', 'The source event does not exist.')
      const input = await this.inputs.attach(tx, event, command.ticketId, command.reason, this.source.actorId)
      await tx.insert('work-command', commandKey, { fingerprint, inputId: input.id })
      return input
    })
  }

  /** An explicit, Instance-qualified reference; knowing it never grants access to a Ticket. */
  async getTicketReference(ticketId: string): Promise<string> {
    await this.ensurePolicy()
    identifier(ticketId, 'ticketId')
    await this.storage.transaction(this.instanceId, tx => this.associationOwner(tx, ticketId))
    return `superagent://${encodeURIComponent(this.instanceId)}/tickets/${encodeURIComponent(ticketId)}`
  }

  /** Called by the Ticket owner with a trusted receiving Engine, never with source identity from message data. */
  async associateSourceEvent(command: { commandId: string; ticketId: string; eventId: string; reference: string; reason: string; retargetResult?: boolean }, receiver: Engine) {
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'eventId', 'reference', 'reason', 'retargetResult'].includes(key))) {
      throw new CoreError('INVALID_INPUT', 'Association accepts a command, Ticket, event, explicit reference, reason and optional result retarget only.')
    }
    command = structuredClone(command)
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.eventId, 'eventId')
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2048
      || command.retargetResult !== undefined && typeof command.retargetResult !== 'boolean') throw new CoreError('INVALID_INPUT', 'Association needs a bounded reason and a boolean retarget flag.')
    if (!(receiver instanceof Engine) || receiver.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Association requires a trusted receiver in the same Instance.')
    await this.ensurePolicy(); await receiver.ensurePolicy()
    const key = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['cross-source-association-v1', command,
      receiver.source.kind ?? 'desktop', receiver.source.sourceInstanceId, receiver.source.actorId])).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      await this.associationOwner(tx, command.ticketId)
      const prior = await tx.get<{ fingerprint: string; result: { input: WorkInput; target?: DeliveryTarget } }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The association command was reused for different input.')
        return prior.result
      }
      await this.assertHostAdmissionIn(tx)
      for (const engine of [this, receiver]) {
        const processing = await tx.get<ProcessingState>('processing-state', engine.processingKey())
        if (processing?.paused || engine.processingPaused) throw new CoreError('PROCESSING_PAUSED', 'Cross-source input cannot be associated while either source is paused.')
      }
      const policy = await tx.get<StoredPolicy>('policy-state', receiver.policyKey())
      const event = await receiver.sourceEvents.associationCandidate(tx, command.eventId,
        policy?.configuration.allowedRequesterIds ?? receiver.source.intake?.allowedRequesterIds ?? receiver.source.allowedActorIds)
      const reference = `superagent://${encodeURIComponent(this.instanceId)}/tickets/${encodeURIComponent(command.ticketId)}`
      const references = [...new Set(event.text?.match(/superagent:\/\/[^\s<>"[\]]+/gu) ?? [])]
      if (command.reference !== reference || references.length !== 1 || references[0] !== reference) {
        throw new CoreError('ASSOCIATION_REFERENCE_INVALID', 'Association requires exactly one matching Instance-qualified Ticket reference in the current native message.')
      }
      const input = await this.inputs.attachAssociated(tx, command.ticketId, event, { reference, source: event.source,
        sourceActorId: event.authorId, authorizedBy: this.source.actorId, ownerSourceInstanceId: this.source.sourceInstanceId,
        reason: command.reason, checkedAt: Date.now() })
      const target = command.retargetResult ? await this.deliveryState.setTarget(tx, {
        ticketId: command.ticketId, purpose: 'result', sourceInstanceId: event.source.sourceInstanceId, actorId: event.authorId,
        threadId: event.threadId, objectId: event.objectId, evidence: command.reason, evidenceEventId: event.id, authorizedBy: this.source.actorId,
      }) : undefined
      const result = { input, ...(target ? { target } : {}) }
      await tx.insert('work-command', key, { fingerprint, result })
      return result
    })
  }

  private async associationOwner(tx: AsyncTx, ticketId: string) {
    const work = await this.readWork(tx, ticketId)
    if (!work || work.trigger.source.sourceInstanceId !== this.source.sourceInstanceId || work.trigger.source.kind !== (this.source.kind ?? 'desktop') || work.trigger.source.actorId !== this.source.actorId
      || !this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only the original trusted source actor can authorize association to this Ticket.')
    const policy = await tx.get<StoredPolicy>('policy-state', this.policyKey())
    const original = work.trigger.threadId ? await tx.get<SourceEvent>('source-event', work.trigger.id) : undefined
    const allowed = policy?.configuration.allowedRequesterIds ?? this.source.intake?.allowedRequesterIds ?? this.source.allowedActorIds
    if (!allowed.includes(original?.authorId ?? this.source.actorId) || work.decision.outcome !== 'accept') {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The original work authorization is no longer valid for association.')
    }
    return work
  }

  async requeueSourceEvent(command: { commandId: string; eventId: string }) {
    await this.ensurePolicy()
    if (!this.evaluations) throw new CoreError('INTAKE_NOT_CONFIGURED', 'Manual requeue requires an Intake Policy.')
    if (!command || Object.keys(command).some(key => !['commandId', 'eventId'].includes(key))) throw new CoreError('INVALID_INPUT', 'Manual requeue accepts commandId and eventId only.')
    identifier(command.commandId, 'commandId'); identifier(command.eventId, 'eventId')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor is not authorized to requeue work.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['manual-requeue-v1', this.source.sourceInstanceId, this.source.actorId, command.eventId])).digest('hex')
    const event = await commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string }>('work-command', commandKey)
      if (existing && existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The requeue command was reused for a different event.')
      const sourceEvent = await tx.get<SourceEvent>('source-event', command.eventId)
      if (!sourceEvent) throw new CoreError('NOT_FOUND', 'The requeued source event does not exist.')
      if (!this.sourceEvents.belongsToSource(sourceEvent)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source event belongs to a different source instance.')
      if (!existing) {
        await this.inputs.prepareRequeue(tx, sourceEvent, command.commandId, commandKey, this.source.actorId)
        await tx.insert('work-command', commandKey, { fingerprint })
      }
      return sourceEvent
    })
    return this.evaluations.assess({ commandId: `requeue:${commandKey}`, threadId: event.threadId, eventIds: [event.id] })
  }

  async removeThreadSubscription(command: { commandId: string; ticketId: string; threadId: string; reason: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'threadId', 'reason'].includes(key))) throw new CoreError('INVALID_INPUT', 'Removing a Thread subscription accepts commandId, ticketId, threadId and reason only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId'); identifier(command.threadId, 'threadId')
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2048) throw new CoreError('INVALID_INPUT', 'Removing a Thread subscription needs a bounded reason.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor is not authorized to manage subscriptions.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['remove-subscription-v1', this.source.sourceInstanceId, this.source.actorId, command.ticketId, command.threadId, command.reason])).digest('hex')
    await commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The unsubscribe command was reused for different input.')
        return
      }
      await this.inputs.removeSubscription(tx, command.ticketId, command.threadId, command.reason, this.source.actorId, commandKey)
      await tx.insert('work-command', commandKey, { fingerprint })
    })
    return this.inputs.direction(command.ticketId)
  }

  async addTicketNote(command: { commandId: string; ticketId: string; text: string; sourceTicketId?: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'text', 'sourceTicketId'].includes(key))) throw new CoreError('INVALID_INPUT', 'A Ticket note accepts commandId, ticketId, text and sourceTicketId only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (typeof command.text !== 'string' || !command.text.trim() || Buffer.byteLength(command.text) > 4096) throw new CoreError('INVALID_INPUT', 'A Ticket note needs bounded nonempty text.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor is not authorized to add notes.')
    const commandKey = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['ticket-note-v1', this.source.sourceInstanceId, this.source.actorId, command.ticketId, command.text, command.sourceTicketId ?? null])).digest('hex')
    const result = await commandTransaction(this.storage, this.instanceId, async tx => {
      const existing = await tx.get<{ fingerprint: string; noteId?: string; note?: WorkNote }>('work-command', commandKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The note command was reused for different input.')
        if (existing.note) return existing.note
        return { noteId: existing.noteId }
      }
      const note = await this.inputs.addNote(tx, command.ticketId, command.text, this.source.actorId, command.sourceTicketId)
      await tx.insert('work-command', commandKey, { fingerprint, noteId: note.id, note })
      return note
    })
    if ('text' in result && 'createdAt' in result) return result
    return (await this.inputs.direction(command.ticketId))?.notes.find(note => note.id === result.noteId)!
  }

  /** An approved semantic correction: one direction input for the Worker, never a tool call by the supervisor. */
  async correctTicket(command: { commandId: string; ticketId: string; text: string; reason: string;
    expectedDirectionVersion?: number; expectedGeneration?: string }) {
    await this.ensurePolicy()
    if (!command || Object.keys(command).some(key => !['commandId', 'ticketId', 'text', 'reason', 'expectedDirectionVersion', 'expectedGeneration'].includes(key))) throw new CoreError('INVALID_INPUT', 'A Ticket correction accepts commandId, ticketId, text, reason and expected version only.')
    identifier(command.commandId, 'commandId'); identifier(command.ticketId, 'ticketId')
    if (typeof command.text !== 'string' || !command.text.trim() || Buffer.byteLength(command.text) > 65_536) throw new CoreError('INVALID_INPUT', 'A correction needs bounded nonempty text.')
    if (typeof command.reason !== 'string' || !command.reason.trim() || Buffer.byteLength(command.reason) > 2_048) throw new CoreError('INVALID_INPUT', 'A correction needs a bounded reason.')
    if (!this.source.allowedActorIds.includes(this.source.actorId)) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The source actor cannot correct this Ticket.')
    const key = this.commandKey(command.commandId)
    const fingerprint = createHash('sha256').update(canonicalJson(['supervisor-correction-v1', this.instanceId, command.ticketId, command.text, command.reason])).digest('hex')
    const result = await commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string; inputId: string; input?: WorkInput }>('work-command', key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The correction command was reused for different input.')
        return prior.input ?? await tx.get<WorkInput>('work-input', prior.inputId)
      }
      const ticket = await tx.get<Work['ticket']>('ticket', command.ticketId)
      if (!ticket) throw new CoreError('NOT_FOUND', 'The Ticket does not exist.')
      if (ticket.constraint) throw new CoreError('TICKET_BLOCKED', 'The Ticket constraint must be resolved before a correction.')
      const stopHead = await tx.get<{ stopId: string }>('stop-head', JSON.stringify(['stop-head', command.ticketId]))
      const stop = stopHead && await tx.get<{ resumedAt?: number }>('stop-state', stopHead.stopId)
      if (stop && !stop.resumedAt) throw new CoreError('TICKET_STOPPED', 'An approved correction cannot undo a human stop.')
      if (command.expectedDirectionVersion !== undefined && ticket.directionVersion !== command.expectedDirectionVersion) {
        throw new CoreError('PROPOSAL_STALE', 'The Ticket direction changed after the supervision proposal.')
      }
      if (command.expectedGeneration !== undefined) {
        const assignment = await tx.get<{ generation: string; state: string }>('assignment', command.ticketId)
        if (assignment?.generation !== command.expectedGeneration || assignment.state !== 'running') {
          throw new CoreError('PROPOSAL_STALE', 'The Worker generation changed after the supervision proposal.')
        }
      }
      const input = await this.inputs.attachSyntheticInput(tx, {
        ticketId: command.ticketId, sourceEventId: JSON.stringify(['supervisor-correction', command.ticketId, command.commandId]),
        threadId: '__supervisor__', text: command.text, authorId: this.source.actorId, reason: command.reason, basis: 'supervisor-correction',
      })
      await tx.insert('work-command', key, { fingerprint, inputId: input.id, input })
      return input
    })
    if (!result) throw new CoreError('INCOMPLETE_STATE', 'The correction input is missing.')
    return result
  }

  async listTickets(cursor?: string, durableCursor = false): Promise<{ items: Work[]; hasMore: boolean; nextCursor?: string }> {
    const key = durableCursor ? await this.loadSupervisorCursorKey() : undefined
    const sourceAfter = cursor === undefined ? undefined : this.ticketCursorAfter(cursor, key)
    return this.storage.transaction(this.instanceId, async tx => {
      const items: Work[] = []
      let after = sourceAfter
      let lastIncluded = sourceAfter
      let scanned = 0
      while (scanned < 1000) {
        const tickets = await tx.scan<Work['ticket']>('ticket', { limit: Math.min(101, 1000 - scanned), ...(after ? { after } : {}) })
        for (const { id } of tickets.items) {
          scanned++
          after = id
          const work = await this.readWork(tx, id)
          if (!work || !this.canReadTicket(work.trigger)) continue
          if (items.length === 100) return { items, hasMore: true, nextCursor: key ? this.sealSupervisorCursor(lastIncluded!, key) : this.rememberTicketCursor(lastIncluded!) }
          items.push(work)
          lastIncluded = id
        }
        if (!tickets.cursor) return { items, hasMore: false }
        after = tickets.cursor
      }
      const nextCursor = items.length === 100 ? lastIncluded : after
      return { items, hasMore: true, nextCursor: key ? this.sealSupervisorCursor(nextCursor!, key) : this.rememberTicketCursor(nextCursor!) }
    })
  }

  private async loadSupervisorCursorKey(): Promise<Buffer> {
    this.supervisorCursorKey ??= this.storage.transaction(this.instanceId, async tx => {
      const stored = await tx.get<string>('supervisor-cursor-key', 'product-supervisor')
      if (stored) return Buffer.from(stored, 'base64')
      const generated = randomBytes(32)
      await tx.insert('supervisor-cursor-key', 'product-supervisor', generated.toString('base64'))
      return generated
    }).catch(error => { this.supervisorCursorKey = undefined; throw error })
    const key = await this.supervisorCursorKey
    if (key.length !== 32) throw new CoreError('INCOMPLETE_STATE', 'The supervision cursor key is invalid.')
    return key
  }

  private supervisorCursorScope() { return JSON.stringify([this.instanceId, this.source.kind ?? 'desktop', this.source.sourceInstanceId, this.source.actorId]) }

  private sealSupervisorCursor(after: string, key: Buffer): string {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(this.supervisorCursorScope()))
    const cursor = `sv1.${Buffer.concat([nonce, cipher.update(after, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url')}`
    if (Buffer.byteLength(cursor) > 512) throw new CoreError('INCOMPLETE_STATE', 'The supervision cursor exceeds its size budget.')
    return cursor
  }

  private ticketCursorAfter(cursor: string, key?: Buffer): string {
    identifier(cursor, 'cursor')
    if (key) {
      if (!/^sv1\.[A-Za-z0-9_-]+$/u.test(cursor)) throw new CoreError('INVALID_INPUT', 'Use an authorized supervision continuation cursor.')
      const bytes = Buffer.from(cursor.slice(4), 'base64url')
      if (bytes.length <= 28 || bytes.toString('base64url') !== cursor.slice(4)) throw new CoreError('INVALID_INPUT', 'The supervision continuation cursor is invalid.')
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
        decipher.setAAD(Buffer.from(this.supervisorCursorScope()))
        decipher.setAuthTag(bytes.subarray(-16))
        const after = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8')
        identifier(after, 'cursor position')
        return after
      } catch { throw new CoreError('INVALID_INPUT', 'The supervision continuation cursor is invalid for this source.') }
    }
    const stored = this.ticketCursors.get(cursor)
    if (!stored || stored.expiresAt <= Date.now() || stored.sourceInstanceId !== this.source.sourceInstanceId || stored.actorId !== this.source.actorId) {
      this.ticketCursors.delete(cursor)
      throw new CoreError('INVALID_INPUT', 'The Ticket list cursor is stale or belongs to another source.')
    }
    stored.expiresAt = Date.now() + 5 * 60 * 1000
    return stored.after
  }

  private rememberTicketCursor(after: string): string {
    const now = Date.now()
    for (const [cursor, stored] of this.ticketCursors) {
      if (stored.expiresAt <= now) this.ticketCursors.delete(cursor)
    }
    while (this.ticketCursors.size >= 100) this.ticketCursors.delete(this.ticketCursors.keys().next().value!)
    const cursor = randomUUID()
    this.ticketCursors.set(cursor, { after, sourceInstanceId: this.source.sourceInstanceId, actorId: this.source.actorId, expiresAt: now + 5 * 60 * 1000 })
    return cursor
  }

  private async readWork(tx: AsyncTx, ticketId: string): Promise<Work | undefined> {
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    if (!ticket) return undefined
    const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    const mandate = await tx.get<Work['mandate']>('mandate', ticket.mandateId)
    const decision = mandate && await tx.get<Work['decision']>('decision', mandate.decisionId)
    const intent = await tx.get<Work['intent']>('intent', ticket.id)
    if (!trigger || !mandate || !decision || !intent) throw new CoreError('INCOMPLETE_STATE', 'Accepted work is missing required durable facts.')
    return { trigger, decision, mandate, ticket, intent }
  }

  private canReadTicket(trigger: Work['trigger']) {
    return trigger.source.sourceInstanceId === this.source.sourceInstanceId
      && trigger.source.kind === (this.source.kind ?? 'desktop')
      && trigger.source.actorId === this.source.actorId
  }

  private async assertTicketReadable(ticketId: string) {
    return this.storage.transaction(this.instanceId, tx => this.assertTicketReadableIn(tx, ticketId))
  }

  private async assertTicketReadableIn(tx: AsyncTx, ticketId: string) {
    const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
    const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
    if (ticket && (!trigger || !this.canReadTicket(trigger))) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This source cannot read another source instance’s private Ticket.')
  }
}

const handoffCopyKey = (ticketId: string) => JSON.stringify(['handoff-copy', ticketId])
const handoffCopyHistoryPrefix = (ticketId: string) => JSON.stringify(['handoff-copy-history', ticketId])

function workCopyBlockers(error: unknown): WorkCopyBlocker[] {
  if (error instanceof WorkCopyUnsupported) return error.gaps.map(code => ({ code, message: error.message }))
  if (error instanceof CoreError) return [{ code: error.code, message: error.message }]
  return [{ code: 'work-copy-inspection-failed', message: 'The Environment could not inspect its work copy.' }]
}

async function inspectEnvironmentWorkCopy(environment: ExecutionEnvironment,
  identity: { instanceId: string; actorId: string }): Promise<{ snapshot?: WorkCopySnapshot; blocker?: WorkCopyBlocker }> {
  try {
    const bound = await environment.prepare(identity)
    if (!bound.inspectWorkCopy) throw new WorkCopyUnsupported('The Environment has no work-copy inspection.', [workCopyGaps.inspectMissing])
    return { snapshot: await bound.inspectWorkCopy() }
  } catch (error) {
    return { blocker: workCopyBlockers(error)[0]! }
  }
}

function sameWorkCopyFiles(left: WorkCopyFile[], right: WorkCopyFile[]) {
  if (left.length !== right.length) return false
  const expected = new Map(left.map(file => [file.path, file]))
  return right.every(file => {
    const match = expected.get(file.path)
    return Boolean(match) && match!.state === file.state && match!.executable === file.executable
      && match!.bytes === file.bytes && match!.sha256 === file.sha256
  })
}

async function saveHandoffCopy(transaction: AsyncTx, record: HandoffCopyView) {
  const key = handoffCopyKey(record.ticketId)
  if (!await transaction.replace('handoff-copy', key, record)) await transaction.insert('handoff-copy', key, record)
  const historyKey = `${handoffCopyHistoryPrefix(record.ticketId)}:${String(record.preparedAt).padStart(16, '0')}:${record.id}`
  if (!await transaction.replace('handoff-copy-history', historyKey, record)) await transaction.insert('handoff-copy-history', historyKey, record)
  return record
}

function loadHandoffCopy(transaction: AsyncTx, ticketId: string) {
  return transaction.get<HandoffCopyView>('handoff-copy', handoffCopyKey(ticketId))
}

async function loadHandoffCopyById(transaction: AsyncTx, ticketId: string, recordId: string) {
  const current = await loadHandoffCopy(transaction, ticketId)
  if (current?.id === recordId) return current
  const prefix = `${handoffCopyHistoryPrefix(ticketId)}:`
  let after = prefix
  for (let pageCount = 0; pageCount < 10; pageCount++) {
    const page = await transaction.scan<HandoffCopyView>('handoff-copy-history', { limit: 100, after })
    const found = page.items.find(entry => entry.id.startsWith(prefix) && entry.value.id === recordId)?.value
    if (found) return found
    if (!page.cursor || !page.cursor.startsWith(prefix)) break
    after = page.cursor
    if (pageCount === 9) throw new CoreError('WORK_COPY_HISTORY_BUDGET',
      'The work-copy history exceeds its 1000-record lookup budget.')
  }
  return undefined
}
