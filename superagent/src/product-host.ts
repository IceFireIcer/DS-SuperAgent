import { conversationCollectionsIn, isOrganizationEndpoint, organizationFields, type OrganizationCommand } from './conversation-organization.js'
import { contextObservationFields, type ContextObservationRequest, type ContextObservationEvidenceRequest } from './context-observations.js'
import { contextEvidenceChainFields, type ContextEvidenceChainRequest } from './context-evidence-chain.js'
import { dispatchPreparationReview, preparationReviewFields } from './preparation-review.js'
import { dispatchResultPreview, resultPreviewFields } from './result-preview.js'
import type { SourceCenterChannels } from './source-center-access.js'
import type { SourceCenterRequest } from './source-center.js'
import { workerObservationFields, type WorkerObservationRequest } from './worker-observation.js'
import { searchConversations, type ConversationSearchQuery } from './conversation-search.js'
import type { WorkBoardRequest } from './work-board.js'
import { goalFields } from './product-goals.js'
import { reportFields } from './periodic-reports.js'
import { builtinPlugins } from './builtin-plugin-settings.js'
import { inspectExecutionEngines } from './external-delegation.js'
import { inspectCodeMode } from './code-mode.js'
import { roleSettingsActivity } from './role-settings.js'
import { voiceAccountState, voiceCapabilityStatus } from './voice-capabilities.js'
import { workControlFields } from './work-control.js'
import { worktreeFields } from './worktree.js'
import { workerNodeFields, revokeWorkerNodesIn } from './worker-nodes.js'
import { planActionFields, type PlanActionEndpoint } from './work-plan-revisions.js'
import { integrationFields } from './work-writeback.js'
import { verificationFields } from './work-verification.js'
import { checkDeliveryReceipt, deliverySourceGrant, readDeliveryReview, type DeliveryReviewCommand, type DeliveryReviewOptions,
  type DeliveryReviewRequest } from './delivery-review.js'
import { ExecutionPauses, executionPauseFields } from './execution-pauses.js'
import { SourceClassificationSettings, sourceClassificationFields } from './source-classification.js'
import { UsageBudgets, usageBudgetFields } from './usage-budgets.js'
import { ContextCompaction } from './context-compaction.js'
import { ProjectIndex, projectIndexFields } from './project-index.js'
import type { Context } from '@deepseek-ai/cordis'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { Engine } from './engine.js'
import { CoreError, identifier, type Work } from './model.js'
import type { OperationReceipt } from './operation-receipts.js'
import { createClientGateway, type ClientGatewayOptions } from './client-gateway.js'
import type { ClientAccess, ClientCapability, ClientIdentity } from './client-access.js'
import type { ContextWindowPolicy } from './context-window.js'
import { NativeSessions } from './native-sessions.js'
import { MainTerminals } from './main-terminal.js'
import { navigationScope } from './main-navigation.js'
import { SqliteStorage, type AsyncTx } from './storage.js'
import { PostgresStorage, type PostgresOptions } from './postgres-storage.js'
import { LocalEnvironment } from './local-environment.js'
import type { ExecutionEnvironment } from './environment.js'
import { RemoteEnvironment, type PersistedRemoteEnvironmentState } from './remote-environment.js'
import { RemoteEnvironmentSecrets, type RemoteCredentialRecords } from './remote-environment-secrets.js'
import { FeishuRuntime, type FeishuRuntimeOptions } from './feishu-runtime.js'
import type { FeishuSourceReply } from './feishu-delivery.js'
import { GitHubRuntime, type GitHubRuntimeOptions } from './github-runtime.js'
import { GitHubCliReplyTransport, GitHubCliTransport, pinGitHubCredential, type GitHubCredentialConsumer } from './github-api.js'
import { GitHubDeliveryChannel } from './github-delivery.js'
import { ProductAttachments } from './product-attachments.js'
import { productProactivePreparation } from './product-proactive.js'
import { ProactiveWork } from './proactive-work.js'
import type { ProactiveRule } from './proactive.js'
import { ProductCredentialVault, type ProductCredentialRecords } from './product-credential-vault.js'
import { capabilityFields } from './capability-library.js'
import { OperationPolicy, operationFields } from './operation-policy.js'
import { AuxiliaryModels, auxiliaryFields } from './auxiliary-models.js'
import { ProductConnectors, connectorFields, type ProductConnectorOptions } from './product-connectors/index.js'
import { XConnector, xFields, type XConnectorOptions } from './product-connectors/x.js'
import { ImAccounts, type ImTransport } from './im-accounts/index.js'
import { ImMainRelay, imMainBinding, imSource } from './im-main-relay.js'
import { ImOperations } from './im-operations.js'
import { ProductPhone, phoneFields } from './product-phone.js'
import { ProductComputer, computerFields, type ComputerAdapter } from './product-computer.js'
import type { ProductCredentialManager } from './product-credential-manager.js'
import { ProductCredentialImports, type CredentialImportAdapter } from './product-credential-imports.js'
import { HostCredentialImportAdapter } from './credential-import-host.js'
import { workerMcpName, type WorkerMcpConfig } from './worker-mcp-tool.js'
import type { ProductMcpConfiguration } from './product-mcp-configuration.js'
import { HostBrowserAdapter } from './browser-host.js'
import type { BrowserAdapter } from './browser-resources.js'
import { assertReferenceShape } from './environment-assets.js'
import { canonicalJson, commandTransaction } from './commands.js'
import { markQuestionReadIn, projectQuestionAccess, restrictLocalQuestions } from './main-questions.js'
import { decodeMemoryExportBase64 } from './product-memory-import.js'
import { type ExternalMemoryService } from './external-memory.js'
import { localDeliveryChannel, type DeliveryChannel } from './deliveries.js'
import { effectiveMainModel, type RoleConfig, type RoleModel } from './config.js'
import type { LegacyPresetCopy, PresetRole } from './role-presets.js'
import { productStatusPublisher, productWatchdogProbe } from './product-watchdog.js'
import { createRuntimeHealth, type HealthRequest } from './runtime-health.js'
import { createProductSupervision } from './product-supervision.js'
import { otherMainSupervisionIn, supervisionGrantedIn } from './supervision-diagnostics.js'
import { createProductProviders, providerReferences } from './product-providers.js'
import { createProviderPlans } from './provider-plans.js'
import { createGatewayRecovery } from './gateway-recovery.js'
import { ProductWorkspaces, workspaceFields } from './product-workspaces.js'
import { templateFields, WorkTemplates } from './work-templates.js'
import { runPresetFields, runPresetModes, type RunPresetDraft } from './run-presets.js'
import type { ProductUsagePrice } from './product-usage.js'

export interface ProductHostConfig { databasePath?: string; postgres?: PostgresOptions; stateRoot?: string;
  hostId?: string; leaseMs?: number; workspaceRoot?: string; instanceId?: string; actorId?: string;
  main?: RoleModel; router?: RoleModel; worker?: RoleModel; timeoutMs?: number;
  usagePrices?: readonly ProductUsagePrice[]
  /** Trusted Host configuration. Second-level native delegation requires an explicit maxDepth of two. */
  subagents?: import('./subagents.js').SubagentsOptions
  externalMemory?: readonly ExternalMemoryService[]
  contextWindowPolicy?: ContextWindowPolicy
  /** Trusted local Office runtime supplied by the product Host, never a window request. */
  office?: { node: string; cli: string; skillsPath: string };
  /** Trusted process configuration; an external Watchdog reads this atomic status file. */
  watchdogStatusPath?: string;
  clientGateway?: Omit<ClientGatewayOptions, 'product'>;
  /** Supplied by a trusted Host, never by the window or a model turn. */
  feishu?: Omit<FeishuRuntimeOptions, 'storage' | 'instanceId' | 'mainIntake' | 'attachmentIntake' | 'pairedChat'>;
  /** Trusted deployment selection; one exact Host-local MCP tool, with no model-supplied endpoint or credential. */
  workerMcpTool?: WorkerMcpConfig;
  /** Trusted Host seam; tests may supply a fake bridge without touching a user browser. */
  browserAdapter?: BrowserAdapter;
  computerAdapter?: ComputerAdapter;
  /** Trusted local App bridge for one-item credential reads from an explicitly selected export. */
  credentialImportAdapter?: CredentialImportAdapter;
  connectors?: ProductConnectorOptions & { x?: XConnectorOptions };
  im?: ImTransport;
  feishuConfigurationError?: 'INVALID_CONFIG';
  github?: Omit<GitHubRuntimeOptions, 'storage' | 'instanceId'>;
  githubConfigurationError?: 'INVALID_CONFIG' }
export interface ProductHost {
  dispatch(endpoint: string, payload?: Record<string, unknown>, client?: ClientIdentity,
    authorizeMainAccess?: (tx: import('./storage.js').AsyncTx) => Promise<void>): Promise<unknown>
  clients: ClientAccess
  clientGateway?: { url: string; secure: boolean }
  close(mode?: 'reset'): Promise<void>
}
declare module '@deepseek-ai/cordis' { interface Context { superagentProduct: ProductHost } }

interface DirectoryPicker {
  kind: 'native' | 'browse'
  pick?(signal: AbortSignal): Promise<string | undefined>
  list?(path: string | undefined, signal: AbortSignal): Promise<{
    path: string; home: string; crumbs: unknown[]; entries: unknown[]; truncated: boolean
  }>
}

const providerEditFields = ['instanceId', 'provider', 'revision', 'name', 'baseURL', 'api', 'key', 'models', 'modelOverrides', 'retryPolicy']
const providerFields: Record<string, readonly string[]> = {
  providers: ['instanceId'],
  'provider-key': ['instanceId', 'provider', 'value', 'revision', 'impact'],
  'provider-recover': ['instanceId', 'token'],
  'provider-check': ['instanceId', 'provider', 'model', 'revision', 'probeId'],
  'provider-detail': ['instanceId', 'provider', 'custom'],
  'provider-models': ['instanceId', 'provider', 'baseURL', 'api', 'key', 'source', 'probeId'],
  'provider-add': [...providerEditFields, 'custom'],
  'provider-update': [...providerEditFields, 'enabled', 'impact'],
  'provider-models-save': ['instanceId', 'provider', 'models', 'revision', 'impact'],
  'provider-remove': ['instanceId', 'provider', 'revision', 'impact'],
  'provider-probe': ['instanceId', 'provider', 'revision', 'model', 'api', 'baseURL', 'key', 'probeId'],
  'provider-cancel': ['instanceId', 'probeId'],
  'provider-plan': ['instanceId', 'provider', 'action', 'flow', 'consent', 'input'],
}

const resourceFields: Record<string, string[]> = {
  'resource-list': ['instanceId', 'after', 'limit'], 'resource-read': ['instanceId', 'resourceId'],
  'resource-create': ['instanceId', 'commandId', 'label', 'value'],
  'resource-rename': ['instanceId', 'commandId', 'resourceId', 'expectedRevision', 'label'],
  'resource-rotate': ['instanceId', 'commandId', 'resourceId', 'expectedRevision', 'value'],
  'resource-rotation-read': ['instanceId', 'commandId'],
  'resource-delete': ['instanceId', 'commandId', 'resourceId', 'expectedRevision'],
  'resource-request': ['instanceId', 'commandId', 'resourceId', 'scope', 'purpose'],
  'resource-request-list': ['instanceId', 'after', 'limit'],
  'resource-request-read': ['instanceId', 'requestId'], 'resource-cancel': ['instanceId', 'commandId', 'requestId'],
  'resource-grant': ['instanceId', 'commandId', 'resourceId', 'expectedRevision', 'scope', 'purposes', 'requestId'],
  'resource-revoke': ['instanceId', 'commandId', 'resourceId', 'grantId', 'expectedRevision'],
  'resource-cleanup': ['instanceId', 'resourceId'],
  'resource-select-feishu': ['instanceId', 'commandId', 'resourceId'],
  'resource-select-github': ['instanceId', 'commandId', 'resourceId'],
  'mcp-status': ['instanceId'],
  'mcp-save': ['instanceId', 'commandId', 'expectedRevision', 'resourceId'],
  'mcp-approve': ['instanceId', 'commandId', 'expectedRevision', 'approved'],
  'mcp-connect': ['instanceId', 'commandId', 'expectedRevision'],
  'mcp-disconnect': ['instanceId', 'commandId', 'expectedRevision'],
  'mcp-retry': ['instanceId', 'commandId', 'expectedRevision'],
}
const credentialImportFields: Record<string, string[]> = {
  'credential-import-list': ['instanceId', 'limit'],
  'credential-import-preview': ['instanceId', 'pendingId', 'preview'],
  'credential-import-commit': ['instanceId', 'commandId', 'pendingId', 'sourceRef', 'credentialId', 'target'],
  'credential-import-cancel': ['instanceId', 'commandId', 'sourceRef', 'pendingId'],
}

const browserFields: Record<string, string[]> = {
  'browser-list': ['instanceId'], 'browser-read': ['instanceId', 'resourceId'],
  'browser-plugin': ['instanceId', 'scope'], 'browser-plugin-save': ['instanceId', 'scope', 'commandId', 'expectedRevision', 'mode'],
  'browser-import-list': ['instanceId', 'limit'], 'browser-import-read': ['instanceId', 'importId'],
  'browser-import': ['instanceId', 'commandId', 'sourceRef', 'pendingId', 'preview', 'environmentId', 'label'],
  'browser-import-cancel': ['instanceId', 'commandId', 'importId'],
  'browser-create': ['instanceId', 'commandId', 'environmentId', 'label'],
  'browser-grant': ['instanceId', 'commandId', 'resourceId', 'workItemId', 'expectedRevision', 'active'],
  'browser-revoke': ['instanceId', 'commandId', 'resourceId', 'expectedRevision'],
  'browser-resolve': ['instanceId', 'commandId', 'resourceId', 'operationId', 'reason'],
  'browser-take': ['instanceId', 'commandId', 'resourceId', 'workItemId', 'expectedRevision'],
  'browser-return': ['instanceId', 'commandId', 'resourceId', 'controlId'],
  'browser-control-view': ['instanceId', 'resourceId', 'controlId'],
  'browser-reconcile-take': ['instanceId', 'resourceId', 'controlId'],
}
const memoryFields: Record<string, string[]> = {
  'memory-external-services': ['instanceId'],
  'memory-external-verify': ['instanceId', 'serviceId', 'account', 'destination'],
  'memory-external-authorize': ['instanceId', 'commandId', 'request'],
  'memory-external-run': ['instanceId', 'grantId', 'request'],
  'memory-external-receipt': ['instanceId', 'grantId'],
  'memory-external-revoke': ['instanceId', 'grantId'],
  'memory-list': ['instanceId', 'after', 'limit', 'query'],
  'memory-read': ['instanceId', 'id', 'after', 'maxBytes'],
  'memory-side-query': ['instanceId', 'target', 'query', 'limit'],
  'memory-side-read': ['instanceId', 'target', 'id', 'after', 'maxBytes'],
  'memory-import-list': ['instanceId', 'limit'],
  'memory-import-preview': ['instanceId', 'commandId', 'sourceName', 'dataBase64'],
  'memory-import-read': ['instanceId', 'batchId'],
  'memory-import-commit': ['instanceId', 'commandId', 'batchId', 'selections'],
  'memory-import-cancel': ['instanceId', 'commandId', 'batchId'],
  'memory-import-retry': ['instanceId', 'commandId', 'batchId'],
  'memory-save': ['instanceId', 'commandId', 'scope', 'text', 'expiresAt'],
  'memory-correct': ['instanceId', 'commandId', 'id', 'expectedRevision', 'text', 'reason', 'expiresAt'],
  'memory-undo': ['instanceId', 'commandId', 'id', 'expectedRevision'],
  'memory-share': ['instanceId', 'commandId', 'id', 'expectedRevision', 'main', 'workItemIds', 'conversationIds'],
  'memory-forget': ['instanceId', 'commandId', 'id', 'expectedRevision'],
  'memory-access-read': ['instanceId', 'workItemId'],
  'memory-grant': ['instanceId', 'commandId', 'workItemId', 'expectedRevision', 'enabled'],
  'memory-proposals': ['instanceId'],
  'memory-decide': ['instanceId', 'commandId', 'proposalId', 'approve'],
}
const statusFields: Record<string, string[]> = { 'product-usage': ['instanceId', 'from', 'to'], 'usage-breakdown': ['instanceId', 'from', 'to'],
  'product-status': ['instanceId'], 'builtin-plugins': ['instanceId'] }
const questionTarget = ['instanceId', 'conversationId', 'workItemId', 'ticketId', 'attentionId', 'attentionVersion']
const answerTarget = [...questionTarget, 'commandId', 'expectedGeneration', 'expectedDirectionVersion']
const workAddress = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId']
const workBoardFields: Record<string, readonly string[]> = {
  ...integrationFields,
  ...verificationFields,
  ...workControlFields,
  ...preparationReviewFields,
  ...resultPreviewFields,
  'context-evidence-chain': contextEvidenceChainFields,
  'decision-center': ['instanceId', 'kind', 'after', 'limit', 'focusId', 'notices', 'notice'],
  'source-center': ['instanceId', 'sourceInstanceId', 'ticketId', 'eventId', 'after', 'limit'],
  'return-summary': ['instanceId', 'conversationId', 'scope', 'filter', 'timeZone', 'snapshot', 'after', 'limit'],
  'activity-cursor': ['instanceId', 'conversationId', 'scope', 'snapshot', 'commandId', 'receipts'],
  'work-history': ['instanceId', 'items', 'at'],
  'work-review': [...workAddress, 'directionVersion', 'reportId', 'resultVersion', 'commandId'],
  'work-adjustment': [...workAddress, 'directionVersion', 'reportId', 'resultVersion', 'commandId', 'route', 'request', 'referenceIds'],
  'work-adjustment-receipt': [...workAddress, 'commandId'],
  'delivery-review': [...workAddress, 'after', 'limit'],
  'delivery-review-check': [...workAddress, 'commandId', 'deliveryId', 'sequence', 'attemptKey', 'expectedDirectionVersion'],
  'work-question-read': questionTarget,
  'work-answer': [...answerTarget, 'text'],
  'work-answer-view': [...answerTarget, 'action', 'values'],
  'runtime-health': ['instanceId', 'conversationId', 'after', 'limit'],
  'collaboration-summary': ['instanceId', 'conversationId', 'scope', 'section', 'after', 'limit'],
  'work-timeline': ['instanceId', 'items', 'limit', 'after', 'focusEvent'],
  'work-board': ['instanceId', 'conversationId', 'after', 'limit', 'scope', 'query', 'sort', 'workspaceId', 'projectId',
    'originConversationId', 'status', 'source', 'deviceId', 'focusItem'],
  'main-conversation-search': ['instanceId', 'scope', 'query', 'field', 'collection', 'groupId', 'from', 'to', 'after', 'limit', 'locate'],
  'work-detail': [...workAddress, 'directionHistory', 'directionCursor', 'directionCommandId', 'migration', 'migrationCommandId', 'resultReview'],
  'work-members': ['instanceId', 'conversationId'],
  'router-observation': ['instanceId', 'conversationId', 'workBriefId'],
  'worker-observation': workerObservationFields,
  'work-follow-up': ['instanceId', 'conversationId', 'commandId', 'workItemId', 'ticketId', 'text', 'expectedTicketVersion', 'expectedGeneration'],
  'work-plan-read': ['instanceId', 'conversationId', 'workBriefId'],
  'work-plan-revise': ['instanceId', 'conversationId', 'mainId', 'commandId', 'workBriefId', 'expectedRevision', 'reason', 'items', 'router'],
  ...planActionFields,
}
const scheduledTaskFields: Record<string, readonly string[]> = {
  'scheduled-task-list': ['instanceId'],
  'scheduled-task-read': ['instanceId', 'ruleId'],
  'scheduled-task-create': ['instanceId', 'commandId', 'title', 'text', 'timezone', 'when'],
  'scheduled-task-cancel': ['instanceId', 'commandId', 'ruleId'],
  'scheduled-task-source-read': ['instanceId'],
  'scheduled-task-source-set': ['instanceId', 'commandId', 'enabled', 'expectedRevision'],
}

export async function createProductHost(context: Context, config: ProductHostConfig): Promise<ProductHost> {
  const instanceId = config.instanceId ?? 'personal'
  const actorId = config.actorId ?? 'local-user'
  identifier(instanceId, 'instanceId'); identifier(actorId, 'actorId')
  if (Boolean(config.databasePath) === Boolean(config.postgres)) {
    throw new CoreError('INVALID_CONFIG', 'A product Host needs exactly one SQLite database path or PostgreSQL connection.')
  }
  const stateRoot = config.stateRoot ?? (config.databasePath ? dirname(config.databasePath) : undefined)
  if (!stateRoot || !isAbsolute(stateRoot)) {
    throw new CoreError('INVALID_CONFIG', 'A product Host needs an absolute local state root.')
  }
  const credentialRecords = context.get('credentials') as RemoteCredentialRecords | undefined
  const remoteSecrets = credentialRecords && typeof credentialRecords.readRecord === 'function'
    && typeof credentialRecords.modifyRecord === 'function' && typeof credentialRecords.deleteRecord === 'function'
    ? new RemoteEnvironmentSecrets(credentialRecords) : undefined
  const desktopIpc = process.env.DS_SUPERAGENT_APP === '1' && typeof process.send === 'function'
  const browserAdapter = config.browserAdapter ?? (desktopIpc
    ? new HostBrowserAdapter() : undefined)
  const computerAdapter = () => config.computerAdapter ?? (desktopIpc
    ? (globalThis as typeof globalThis & { [key: symbol]: ComputerAdapter | undefined })[Symbol.for('ds-superagent.computer-adapter')]
    : undefined)
  const credentialImportAdapter = config.credentialImportAdapter
    ?? (desktopIpc ? new HostCredentialImportAdapter() : undefined)
  if (config.office && (![config.office.node, config.office.cli, config.office.skillsPath].every(isAbsolute)
    || ![config.office.node, config.office.cli, join(config.office.skillsPath, 'office', 'SKILL.md')].every(path => existsSync(path)))) {
    throw new CoreError('INVALID_CONFIG', 'The trusted Office runtime needs its Node, CLI and Office skill files.')
  }
  if (config.workerMcpTool) workerMcpName(config.workerMcpTool)
  const route = (configured?: RoleModel) => {
    const value = configured ?? context.get('agentDefaultModel')?.currentSelection?.()
    if (!value?.provider || !value.model) return { provider: 'unconfigured', model: 'unconfigured' }
    return { provider: value.provider, model: value.model,
      ...(configured?.effort ? { reasoningEffort: ReasoningEffortId(configured.effort) } : {}) }
  }
  const sessions = new NativeSessions(context, { main: route(config.main),
    followMain: { router: !config.router, worker: !config.worker },
    ...(config.contextWindowPolicy ? { contextWindowPolicy: config.contextWindowPolicy } : {}),
    ...(config.workspaceRoot === undefined ? {} : { mainCwd: config.workspaceRoot }),
    router: route(config.router), worker: route(config.worker), ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }) })
  const storage = config.postgres
    ? await PostgresStorage.open(config.postgres)
    : await SqliteStorage.open(config.databasePath!)
  const environments: ExecutionEnvironment[] = []
  const terminals = new MainTerminals(context, sessions, async sessionId => {
    if (!engine || closing) throw new CoreError('RUNTIME_CLOSED', 'Reopen the local Host and retry the terminal.')
    const directory = await engine.getInstanceDirectory({ instanceId })
    const local = engine.listEnvironments().find(item => item.kind === 'local' && item.id === directory.environmentId)
    if (!directory.root || !local?.permissions.includes('command')) {
      throw new CoreError('ENVIRONMENT_DENIED', 'Select a local work directory with command access and retry.')
    }
    const binding = await engine.getMainSession({ instanceId, sessionId })
    if (binding?.mainSessionMode === 'product-history') {
      throw new CoreError('PATH_DENIED', 'Restore the Main session and its local work directory, then retry.')
    }
    if (!binding || binding.mainSessionId !== sessionId || binding.readableThroughSeq !== undefined) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Open the current Main session in its authorized work directory and retry.')
    }
    const removed = await storage.transaction(instanceId, async tx =>
      (await conversationCollectionsIn(tx, await navigationScope(tx, actorId))).has(binding.mainId))
    if (removed) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Restore the Main conversation before opening a terminal.')
    return { mainId: binding.mainId, root: directory.root }
  }, process.env.DS_SUPERAGENT_APP === '1')
  const remoteEnvironments = new Map<string, { environment: RemoteEnvironment; label: string; pairedAt: number;
    credentialReference: string }>()
  const remoteLoadErrors = new Map<string, string>()
  const activePairCommands = new Set<string>()
  const activeRevokeCommands = new Set<string>()
  const nativeAttachments = context.get('attachments') as AttachmentStore | undefined
  const attachments = nativeAttachments ? new ProductAttachments(storage, instanceId, nativeAttachments,
    id => environments.find(environment => environment.config.id === id), actorId) : undefined
  let engine: Engine | undefined
  let gateway: Awaited<ReturnType<typeof createClientGateway>> | undefined
  let feishuRuntime: FeishuRuntime | undefined
  let feishuEngine: Engine | undefined
  let githubRuntime: GitHubRuntime | undefined
  let githubEngine: Engine | undefined
  let imEngine: Engine | undefined
  let imAccounts: ImAccounts | undefined
  let phone: ProductPhone | undefined
  let computer: ProductComputer | undefined
  let imMain: ImMainRelay | undefined
  let imOps: ImOperations | undefined
  let connectors: ProductConnectors | undefined
  let xConnector: XConnector | undefined
  let workRouter: ProactiveWork | undefined
  let feishuLegacyConflict = false
  let feishuSelectionActive = false
  let githubSelectionActive = false
  const proactiveRoot = join(stateRoot, 'proactive-preparations')
  const operations = new OperationPolicy(storage, instanceId)
  const proactive = { rootDirectory: proactiveRoot, prepareTimeoutMs: 30_000, pauseSourceInstanceId: 'product-desktop',
    authorizeAction: async (tx: import('./storage.js').AsyncTx, request: import('./operation-policy.js').OperationRequest) => {
      const authorization = await operations.authorizeIn(tx, request)
      if (authorization.configured && authorization.decision !== 'allow') {
        throw new CoreError('OPERATION_NOT_AUTHORIZED', 'The current operation policy blocks this proactive action.')
      }
    },
    onPrepared: (tx: import('./storage.js').AsyncTx, run: import('./proactive.js').ProactiveRun) => workRouter!.enqueue(tx, run),
    route: (runId: string, signal: AbortSignal) => workRouter!.route(runId, signal),
    sourceAvailable: (sourceId: string, sourceActorId: string) => sourceId === feishuRuntime?.sourceBinding.sourceInstanceId
      && sourceActorId === feishuRuntime.sourceBinding.actorId && feishuRuntime.health().state === 'polling'
      || sourceId.startsWith('schedule:') && sourceActorId === 'schedule'
      || sourceId === githubRuntime?.sourceBinding.sourceInstanceId
      && sourceActorId === githubRuntime.sourceBinding.actorId && githubRuntime.health().state === 'polling',
    authorizeWork: async (tx: import('./storage.js').AsyncTx, run: import('./proactive.js').ProactiveRun) => {
      if (run.sourceInstanceId !== feishuRuntime?.sourceBinding.sourceInstanceId || config.feishu?.api.appSecret) return
      const selected = await tx.get<{ resourceId: string | null }>('product-feishu-credential', run.sourceInstanceId)
      if (!selected?.resourceId && connectors && config.feishu) {
        return connectors.assertAuthorizationIn(tx, { provider: 'feishu', appId: config.feishu.api.appId,
          tenantKey: config.feishu.tenantKey, purpose: 'source' })
      }
      const resource = selected?.resourceId ? await tx.get<{ status: string; grants: { scope: { role: string; workItemId?: string;
        environmentId?: string; sourceInstanceId?: string }; purposes: string[] }[] }>('resource-credential', selected.resourceId) : undefined
      if (resource?.status !== 'active' || !resource.grants.some(grant => grant.scope.role === 'main'
        && grant.scope.workItemId === undefined && grant.scope.environmentId === undefined
        && (grant.scope.sourceInstanceId === undefined || grant.scope.sourceInstanceId === run.sourceInstanceId)
        && grant.purposes.includes('source'))) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The selected Feishu source grant was revoked.')
    },
    onSourceChanged: (sourceId: string) => { void workRouter?.stopInvalid('The original source event changed.', sourceId).catch(() => {}) },
    prepare: productProactivePreparation({ instanceId, actorId, sessions,
      engineForSource: sourceId => sourceId === feishuRuntime?.sourceBinding.sourceInstanceId ? feishuEngine
        : sourceId === githubRuntime?.sourceBinding.sourceInstanceId ? githubEngine
        : sourceId === 'product-desktop' || sourceId.startsWith('schedule:') ? engine : undefined }),
    guard: async (_tx: import('./storage.js').AsyncTx, candidate: import('./proactive.js').ProactiveCandidate) =>
      (candidate.sourceInstanceId === feishuRuntime?.sourceBinding.sourceInstanceId
        && feishuRuntime.health().state !== 'polling'
        || candidate.sourceInstanceId === githubRuntime?.sourceBinding.sourceInstanceId
        && githubRuntime.health().state !== 'polling') ? 'SOURCE_STOPPED' : undefined }
  let resourceManager: ProductCredentialManager | undefined
  let credentialImportManager: ProductCredentialImports | undefined
  let mcpConfiguration: ProductMcpConfiguration | undefined
  let selectedMcpTool: WorkerMcpConfig | undefined
  let statusPublisher: ReturnType<typeof productStatusPublisher> | undefined
  let statusTimer: ReturnType<typeof setInterval> | undefined
  let runtimeHealth: ReturnType<typeof createRuntimeHealth> | undefined
  let supervision: ReturnType<typeof createProductSupervision> | undefined
  let closing: Promise<void> | undefined
  let unregisterMainTerminals: (() => Promise<void> | void) | undefined
  let backgroundResume: Promise<void> | undefined
  let scheduleTimer: ReturnType<typeof setInterval> | undefined
  let credentialRecovery: Promise<void> | undefined
  const recoverCredentials = () => {
    if (!resourceManager || closing || credentialRecovery) return credentialRecovery
    credentialRecovery = (async () => {
      try { await resourceManager!.resumeCreations() } catch { /* Retain the intent for the next bounded scan. */ }
      try { await resourceManager!.resumeRotations() } catch { /* Retain the rotation intent for the next scan. */ }
      try { await resourceManager!.resumeCleanup() } catch { /* Keep deleted resources visible until cleanup succeeds. */ }
    })().finally(() => { credentialRecovery = undefined })
    return credentialRecovery
  }
  const picker = () => {
    try {
      const service = (context as unknown as { get(name: string): { capability(): DirectoryPicker | undefined } | undefined }).get('directoryPicker')
      return service?.capability()
    } catch { return undefined }
  }
  const directoryId = (root: string) => `product-dir-${createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex').slice(0, 32)}`
  const protectedDesktopPaths = (): string[] => {
    const raw = process.env.DS_SUPERAGENT_PROTECTED_PATHS
    if (raw === undefined) return []
    try {
      const paths: unknown = JSON.parse(raw)
      if (Array.isArray(paths) && paths.length <= 16 && paths.every(path => typeof path === 'string' && isAbsolute(path))) return paths
    } catch { /* An invalid protection list cannot authorize a directory. */ }
    throw new CoreError('INVALID_CONFIG', 'The desktop protected directory list is invalid.')
  }
  const directoryRoot = async (path: unknown) => {
    if (typeof path !== 'string' || !isAbsolute(path) || Buffer.byteLength(path) > 2048) {
      throw new CoreError('INVALID_INPUT', 'Choose an absolute working directory.')
    }
    let root: string
    try {
      root = await realpath(path)
      if (!(await stat(root)).isDirectory()) throw new Error('Not a directory')
    } catch { throw new CoreError('PATH_DENIED', 'The selected working directory does not exist or cannot be read.') }
    const core = await realpath(stateRoot)
    const configuredUserHome = process.env.DS_SUPERAGENT_USER_DSH_HOME?.trim()
    const protectedRoots = await Promise.all([join(homedir(), '.dsh'), join(homedir(), '.ds-bot'),
      ...(configuredUserHome ? [configuredUserHome] : []), ...protectedDesktopPaths()]
      .map(path => realpath(path).catch(() => path)))
    const overlap = (left: string, right: string) => {
      const path = relative(left, right)
      return path === '' || path !== '..' && !path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(path)
    }
    if ([core, ...protectedRoots].some(path => overlap(path, root) || overlap(root, path))) {
      throw new CoreError('PATH_DENIED', 'Choose a directory outside protected product and personal data.')
    }
    return root
  }
  const openDirectory = async (root: string) => LocalEnvironment.open({ id: directoryId(root), instanceId, root,
    allowedActorIds: [actorId], permissions: ['read', 'write', 'search', 'command'], allowShell: true,
    commands: config.office ? { office: { argv: [config.office.node, config.office.cli], timeoutMs: 10000 } } : {},
    ...(config.office ? { skillsPath: config.office.skillsPath } : {}),
    assetsPath: join(stateRoot, 'assets', directoryId(root)) })
  const publicLlm = () => context.get('llm')!
  const productProviders = createProductProviders(context, { instanceId, references: () => providerReferences(engine!, instanceId) })
  const plans = createProviderPlans(context, desktopIpc, stateRoot, instanceId, productProviders)
  const { providerCatalog, setProviderKey } = productProviders
  const verifyRoles = async (roles: RoleConfig, signal: AbortSignal, previous: RoleConfig) => {
    signal.throwIfAborted()
    const providers = await providerCatalog()
    for (const [role, label] of [['main', 'Main'], ['router', 'Router'], ['worker', 'Worker']] as const) {
      const profile = roles[role]
      if (!profile) continue
      const provider = providers.find(candidate => candidate.id === profile.model.provider)
      const missingKey = provider && 'key' in provider && provider.key?.configured === false
        && !(provider.key.optional ?? provider.id !== 'deepseek-official')
      if (!provider || provider.errorCode || missingKey || !provider.models.some(model => model.model === profile.model.model)) {
        throw new CoreError('INVALID_CONFIG', `${label} needs a model served by a configured provider.`)
      }
      if (profile.model.effort !== undefined) {
        signal.throwIfAborted()
        const info = await publicLlm().resolveModelInfo?.(profile.model.provider, profile.model.model)
        if (info && !info.reasoning?.efforts?.some(effort => effort.id === profile.model.effort)) {
          const prior = previous[role]?.model
          // A previously saved effort can become unavailable when the catalog changes.
          if (prior?.provider === profile.model.provider && prior.model === profile.model.model && prior.effort !== profile.model.effort) {
            throw new CoreError('INVALID_CONFIG', `${label} selected a thinking level this model does not serve.`)
          }
          delete profile.model.effort
        }
      }
    }
    signal.throwIfAborted()
    return roles
  }
  const roleSettings = async (limit: number) => {
    const current = await engine!.getRoleConfig()
    const [providers, uses, history] = await Promise.all([
      providerCatalog(), engine!.getRecentRoleConfigUses(limit), engine!.getRoleConfigHistory(20),
    ])
    return { ...current, providers, uses, runPresets: runPresetModes, ...roleSettingsActivity(context, uses),
      history: history.length ? history : [{ revision: current.revision, roles: current.roles, updatedAt: current.updatedAt }] }
  }
  const executionOptions = async () => {
    const policy = await engine!.getExecutionPolicy()
    const preview = await engine!.getExecutionPreview()
    const candidates = new Map(preview.candidates.map(candidate => [candidate.id, candidate]))
    const items = await Promise.all(engine!.listEnvironments().map(async environment => {
      const remote = environment.kind === 'remote' ? remoteEnvironments.get(environment.id) : undefined
      const candidate = candidates.get(environment.id)
      const capabilities = await engine!.getEnvironmentCapabilities(environment.id).catch(error =>
        error instanceof CoreError ? { unavailable: true, reason: error.code } : { unavailable: true, reason: 'CAPABILITY_READ_FAILED' })
      return { ...environment, target: environment.kind === 'remote' ? 'remote-only' : 'local-only',
        ...(remote ? { label: remote.label, pairedAt: remote.pairedAt } : {}),
        ...(candidate ? { online: candidate.online, eligible: candidate.eligible, reasons: candidate.reasons,
          ...(candidate.deviceIncarnation ? { deviceIncarnation: candidate.deviceIncarnation } : {}),
          version: candidate.version, fingerprint: candidate.fingerprint, capacity: candidate.capacity,
          ...(candidate.productCapabilities ? { productCapabilities: candidate.productCapabilities } : {}) } : {}),
        capabilities }
    }))
    return { policy, preview: { status: preview.status, source: preview.source, target: preview.target,
      ...(preview.reason ? { reason: preview.reason } : {}), capabilities: preview.capabilities ?? [] }, environments: items,
      remoteLoadErrors: [...remoteLoadErrors].map(([id, reason]) => ({ id, reason })) }
  }
  async function dispose(mode?: 'reset') {
    if (scheduleTimer) clearInterval(scheduleTimer)
    if (statusTimer) clearInterval(statusTimer)
    engine?.abortProactiveRuns(); feishuEngine?.abortProactiveRuns(); githubEngine?.abortProactiveRuns()
    const failures: unknown[] = []
    for (const close of [() => runtimeHealth?.close(), () => supervision?.close(), () => statusPublisher?.close(), () => gateway?.close(),
      () => xConnector?.close(), () => connectors?.close(), () => phone?.close(), () => computer?.close(), () => imAccounts?.close(),
      () => productProviders.close(), () => plans.close(),
      () => backgroundResume, () => feishuRuntime?.stop(), () => githubRuntime?.stop(), () => engine?.effects.stop(),
      () => feishuEngine?.effects.stop(), () => githubEngine?.effects.stop(), () => imEngine?.effects.stop(),
      () => engine?.shutdown(mode), () => feishuEngine?.shutdown(mode), () => githubEngine?.shutdown(mode), () => imEngine?.shutdown(mode),
      () => engine?.closeBrowserResources(), () => workRouter?.close(), () => terminals.close(), () => sessions.close(),
      () => {
        const unregister = unregisterMainTerminals
        unregisterMainTerminals = undefined
        return unregister?.()
      },
      ...environments.map(environment => () => environment.close()), () => storage.close()]) {
      try { await close() } catch (error) { failures.push(error) }
    }
    if (failures.length) throw new AggregateError(failures, 'The product Host did not close cleanly.')
  }
  try {
    const saved: { id: string; root: string }[] = []
    let after: string | undefined
    for (let page = 0; page < 10; page++) {
      const slice = await storage.transaction(instanceId, transaction => transaction.scan<{ id: string; root: string }>('product-directory', {
        limit: 100, ...(after ? { after } : {}),
      }))
      saved.push(...slice.items.map(item => item.value))
      if (!slice.cursor) break
      if (page === 9) throw new CoreError('DIRECTORY_BUDGET', 'The product directory registry exceeds 1000 entries.')
      after = slice.cursor
    }
    const initialWorkDirectory = config.workspaceRoot ? await openDirectory(await directoryRoot(config.workspaceRoot)) : null
    if (initialWorkDirectory) environments.push(initialWorkDirectory)
    for (const item of saved) {
      try {
        const root = await directoryRoot(item.root)
        if (directoryId(root) !== item.id) throw new CoreError('ENVIRONMENT_CHANGED', 'A saved working directory now resolves to a different location.')
        if (!environments.some(environment => environment.config.id === item.id)) environments.push(await openDirectory(root))
      } catch (error) {
        if (!(error instanceof CoreError) || !['PATH_DENIED', 'ENVIRONMENT_CHANGED'].includes(error.code)) throw error
      }
    }
    const pendingRevocations = new Set<string>()
    let commandAfter: string | undefined
    for (let page = 0; page < 10; page++) {
      const slice = await storage.transaction(instanceId, transaction => transaction.scan<{
        operation?: string; status: string; environmentId?: string
      }>('product-remote-environment-command', { limit: 100, ...(commandAfter ? { after: commandAfter } : {}) }))
      for (const item of slice.items) {
        if (item.value.status === 'pending' && item.value.operation === 'revoke'
          && typeof item.value.environmentId === 'string') pendingRevocations.add(item.value.environmentId)
      }
      if (!slice.cursor) break
      if (page === 9) throw new CoreError('REMOTE_COMMAND_BUDGET',
        'The product remote Environment command registry exceeds 1000 entries.')
      commandAfter = slice.cursor
    }
    let remoteAfter: string | undefined
    for (let page = 0; page < 10; page++) {
      const slice = await storage.transaction(instanceId, transaction => transaction.scan<{
        label: string; pairedAt: number; state: PersistedRemoteEnvironmentState }>('product-remote-environment', {
        limit: 100, ...(remoteAfter ? { after: remoteAfter } : {}),
      }))
      for (const item of slice.items) {
        let environment: RemoteEnvironment | undefined
        try {
          if (typeof item.value.label !== 'string' || !item.value.label.trim() || Buffer.byteLength(item.value.label) > 128
            || !Number.isSafeInteger(item.value.pairedAt) || item.value.pairedAt < 0) {
            throw new CoreError('INVALID_CONFIG', 'A saved remote Environment has invalid display metadata.')
          }
          if (!remoteSecrets) throw new CoreError('INVALID_CONFIG', 'Saved remote Environments require the DSH credential record service.')
          environment = await remoteSecrets.withSecret(item.value.state.hostExchangePrivateReference,
            async privateKey => RemoteEnvironment.restorePersisted(item.value.state, privateKey))
          if (!environment) throw new CoreError('INVALID_CONFIG', 'A saved remote Environment could not be restored.')
          const restoredEnvironment = environment
          if (pendingRevocations.has(item.id)) restoredEnvironment.beginRevocation()
          if (restoredEnvironment.config.instanceId !== instanceId || !restoredEnvironment.config.allowedActorIds.includes(actorId)
            || remoteEnvironments.has(restoredEnvironment.config.id)
            || environments.some(candidate => candidate.config.id === restoredEnvironment.config.id)) {
            throw new CoreError('INVALID_CONFIG', 'A saved remote Environment has a conflicting identity.')
          }
          remoteEnvironments.set(restoredEnvironment.config.id, { environment: restoredEnvironment, label: item.value.label,
            pairedAt: item.value.pairedAt,
            credentialReference: item.value.state.hostExchangePrivateReference })
          environments.push(restoredEnvironment)
        } catch (error) {
          await environment?.close().catch(() => {})
          remoteLoadErrors.set(item.id, error instanceof CoreError ? error.code : 'REMOTE_ENVIRONMENT_RESTORE_FAILED')
        }
      }
      if (!slice.cursor) break
      if (page === 9) throw new CoreError('DIRECTORY_BUDGET', 'The product remote Environment registry exceeds 1000 entries.')
      remoteAfter = slice.cursor
    }
    if (config.feishu) {
      const { withCredential: _externalCredential, ...api } = config.feishu.api
      feishuRuntime = new FeishuRuntime({ ...config.feishu, api: api.appSecret ? api : {
        ...api, withCredential: async (purpose, consume) => {
          const manager = resourceManager
          const sourceInstanceId = feishuRuntime?.sourceBinding.sourceInstanceId
          const resourceId = sourceInstanceId ? await manager?.selectedFeishuCredential(sourceInstanceId) : undefined
          if (manager && sourceInstanceId && resourceId) {
            return manager.use({ instanceId, resourceId, sourceInstanceId,
              role: purpose === 'source' ? 'main' : 'router', purpose }, consume)
          }
          if (!connectors) throw new CoreError('RESOURCE_UNAVAILABLE', 'Authorize Feishu in Connectors settings.')
          return connectors.withAuthorization({ provider: 'feishu', appId: api.appId, tenantKey: config.feishu!.tenantKey, purpose }, consume)
        },
      }, storage, instanceId, mainIntake: true,
      pairedChat: event => imAccounts?.ownsFeishuChat(api.appId, event.tenantKey, event.chatId, event.senderId, event.chatType !== 'p2p') ?? false,
      ...(attachments ? { attachmentIntake: { upload: (request: import('./product-attachments.js').ProductAttachmentUpload) => attachments.upload(request),
        environmentId: async () => (await engine!.getInstanceDirectory({ instanceId })).environmentId } } : {}) })
      feishuEngine = new Engine(storage, instanceId, feishuRuntime.sourceBinding,
        { claimUnowned: false, streamOwners: { notice: 'product-desktop', relay: 'product-desktop' } }, sessions, [], {}, {}, {},
        { channel: feishuRuntime.channel }, {}, proactive)
      feishuRuntime.bind(feishuEngine)
    }
    let githubDelivery: GitHubDeliveryChannel | undefined
    if (config.github) {
      const { cli, transport: trustedTransport, ...github } = config.github
      const { owner, repo, postingActorId } = github
      const sourceInstanceId = `github:${owner}/${repo}`
      const withCredential: GitHubCredentialConsumer = async (purpose, consume) => {
        const manager = resourceManager
        if (manager && await manager.selectedGitHubCredential(sourceInstanceId)) {
          return manager.useSelectedGitHubCredential(sourceInstanceId, purpose, consume)
        }
        if (!connectors) throw new CoreError('RESOURCE_UNAVAILABLE', 'Authorize GitHub in Connectors settings.')
        return connectors.withAuthorization({ provider: 'github', owner, repo, purpose }, consume)
      }
      const githubCli = new GitHubCliTransport({ ...cli, withCredential })
      githubRuntime = new GitHubRuntime({ ...github, transport: trustedTransport ?? githubCli, storage, instanceId })
      if (postingActorId && !trustedTransport) {
        githubDelivery = new GitHubDeliveryChannel(() => new GitHubCliReplyTransport({ ...cli, withCredential: pinGitHubCredential(withCredential) }), {
          storage, instanceId, operations: () => operations,
          sources: [{ sourceInstanceId, host: 'github.com', owner, repo, actorId: postingActorId }],
        })
      }
      githubEngine = new Engine(storage, instanceId, githubRuntime.sourceBinding,
        { claimUnowned: false, streamOwners: { notice: 'product-desktop', relay: 'product-desktop' } }, sessions, [], {}, {}, {}, {}, {}, proactive)
      githubRuntime.bind(githubEngine)
    }
    type ProductDeliveryChannel = DeliveryChannel & {
      deliverSourceReply?: (reply: FeishuSourceReply, context: Parameters<DeliveryChannel['deliver']>[1]) => ReturnType<DeliveryChannel['deliver']>
      reconcileSourceReply?: (reply: FeishuSourceReply, context: Parameters<DeliveryChannel['deliver']>[1]) => ReturnType<DeliveryChannel['deliver']>
    }
    const channelFor = (sourceInstanceId: string): DeliveryChannel | undefined => {
      if (sourceInstanceId === feishuRuntime?.sourceBinding.sourceInstanceId) return feishuRuntime.channel
      if (sourceInstanceId === githubRuntime?.sourceBinding.sourceInstanceId) return githubDelivery
      if (sourceInstanceId === 'product-desktop') return localDeliveryChannel
      if (sourceInstanceId === imSource && imMain) return { deliver: (delivery, context) => imMain!.deliver(delivery.destination, delivery.text, context, delivery) }
    }
    const channel: ProductDeliveryChannel = {
      deliver: async (delivery, context) => channelFor(delivery.destination.sourceInstanceId)?.deliver(delivery, context)
        ?? { type: 'permanent', reason: 'DESTINATION_SOURCE_DISABLED' },
      reconcile: async (delivery, context) => {
        const target = channelFor(delivery.destination.sourceInstanceId)
        if (target === localDeliveryChannel) return target.deliver(delivery, context)
        return target?.reconcile?.(delivery, context) ?? { type: 'unknown', reason: 'DESTINATION_SOURCE_DISABLED' }
      },
      deliverSourceReply: (reply, context) => reply.destination.sourceInstanceId === feishuRuntime?.sourceBinding.sourceInstanceId
        ? feishuRuntime!.channel.deliverSourceReply(reply, context)
        : reply.destination.sourceInstanceId === imSource && imMain ? imMain.deliver(reply.destination, reply.text, context)
          : Promise.resolve({ type: 'unknown', reason: 'DESTINATION_SOURCE_DISABLED' }),
      reconcileSourceReply: (reply, context) => reply.destination.sourceInstanceId === feishuRuntime?.sourceBinding.sourceInstanceId
        ? feishuRuntime!.channel.reconcileSourceReply(reply, context)
        : Promise.resolve({ type: 'unknown', reason: 'DESTINATION_SOURCE_DISABLED' }),
    }
    engine = new Engine(storage, instanceId, { sourceInstanceId: 'product-desktop', actorId, allowedActorIds: [actorId],
      hostCapabilities: { mcp: true, ...(browserAdapter ? { browser: true } : {}) } }, {}, sessions,
      environments, {}, {}, config.subagents ?? {}, { channel },
      { initialWorkDirectoryId: initialWorkDirectory?.config.id ?? null,
        ...(config.usagePrices ? { usagePrices: config.usagePrices } : {}),
        ...(config.hostId === undefined ? {} : { hostId: config.hostId }),
        ...(config.leaseMs === undefined ? {} : { leaseMs: config.leaseMs }) }, proactive, attachments)
    await engine.acquireHost({ initializeMain: true })
    await plans.restore()
    const extensionStorage = engine.productExtensionStorage()
    const externalMemory = engine.configureExternalMemory(config.externalMemory ?? [])
    const recovery = createGatewayRecovery(context, productProviders, extensionStorage, instanceId, () => engine!.getRoleConfig())
    if (recovery) await recovery.status()
    const pauses = new ExecutionPauses(extensionStorage, instanceId)
    const usageBudgets = new UsageBudgets(extensionStorage, instanceId, config.usagePrices)
    workRouter = new ProactiveWork(storage, instanceId, engine, sessions, actorId, usageBudgets.background)
    await usageBudgets.reconcile(sessions)
    engine.configureUsageBudgets(usageBudgets)
    const auxiliaryModels = new AuxiliaryModels(extensionStorage, instanceId, context, usageBudgets,
      tx => effectiveMainModel(tx, sessions.mainRoute))
    sessions.configureCompaction(new ContextCompaction(extensionStorage, instanceId, auxiliaryModels))
    computer = new ProductComputer({ instanceId, storage: extensionStorage, adapter: computerAdapter })
    if (computerAdapter()) engine.configureWorkerComputer(computer)
    const records = credentialRecords as ProductCredentialRecords | undefined
    if (records && typeof records.readRecord === 'function' && typeof records.modifyRecord === 'function'
      && typeof records.deleteRecord === 'function') {
      resourceManager = engine.createProductCredentialManager(records)
      if (credentialImportAdapter) credentialImportManager = engine.createProductCredentialImports(records, credentialImportAdapter)
      imEngine = new Engine(storage, instanceId, imMainBinding(actorId),
        { claimUnowned: false, streamOwners: { notice: 'product-desktop', relay: 'product-desktop' } },
        sessions, [], {}, {}, {}, {}, { ...(config.hostId ? { hostId: config.hostId } : {}), ...(config.leaseMs ? { leaseMs: config.leaseMs } : {}) })
      imAccounts = new ImAccounts({ ...config.im, instanceId, storage: extensionStorage, vault: new ProductCredentialVault(records),
        validateBinding: async binding => { await engine!.imDestination(binding) },
        onMessage: message => imMain!.receive(message) })
      imOps = new ImOperations(operations, imAccounts, extensionStorage, instanceId)
      imMain = new ImMainRelay(extensionStorage, instanceId, actorId,
        (event, destination) => imEngine!.receiveSourceForMain(event, destination), imAccounts, {
          operations: imOps,
          ...(config.feishu && { feishu: { appId: config.feishu.api.appId, tenantKey: config.feishu.tenantKey, chatIds: config.feishu.chatIds } }),
          destination: (address, threadId) => engine!.imDestination(address, threadId),
          ...(attachments ? { upload: request => attachments.upload(request) } : {}),
          environmentId: async () => (await engine!.getInstanceDirectory({ instanceId })).environmentId,
          readArtifact: async (reference, offset, signal) => {
            const owner = environments.find(environment => environment.config.id === reference.environmentId)
              ?? engine!.worktrees.registered(reference.environmentId)
            const bound = await owner?.prepare({ instanceId, actorId })
            if (!bound?.readProductAsset) throw new CoreError('ENVIRONMENT_DENIED', 'The reported file is unavailable.')
            return bound.readProductAsset(reference, { offset, maxBytes: 65536 }, signal)
          },
        })
      for (const receiver of [engine, imEngine]) {
        receiver.configureImSourceAuthority((tx, event) => event.source.sourceInstanceId === imSource
          ? imMain!.authorizedIn(tx, event.threadId, event.objectId, event.authorId) : Promise.resolve(false))
      }
    }
    connectors = new ProductConnectors({ ...config.connectors, instanceId, storage: extensionStorage,
      environments,
      receiptAccess: { actorId, sources: [githubRuntime?.sourceBinding, feishuRuntime?.sourceBinding],
        authorizeIm: (tx, threadId, eventId) => imMain?.authorizedIn(tx, threadId, eventId) ?? Promise.resolve(false) },
      sources: {
        ...(config.github ? { github: { owner: config.github.owner, repo: config.github.repo } } : {}),
        ...(config.feishu && !config.feishu.api.appSecret ? { feishu: { appId: config.feishu.api.appId, tenantKey: config.feishu.tenantKey } } : {}),
      },
      ...(remoteSecrets && records ? { records } : {}), ...(credentialImportAdapter ? { importAdapter: credentialImportAdapter } : {}) })
    engine.configureConnectorServices(connectors.services)
    xConnector = new XConnector({ ...config.connectors?.x, instanceId, storage: extensionStorage,
      profileDir: stateRoot, services: connectors.services, operations, ...(remoteSecrets && records ? { records } : {}) })
    const capabilities = engine.configureCapabilityLibrary(resourceManager, () => builtinPlugins(context),
      () => context.get('pluginManager') as import('./extension-installation.js').ExtensionInstaller | undefined)
    if (config.workerMcpTool) {
      if (!resourceManager) throw new CoreError('UNAVAILABLE', 'The approved MCP tool requires a durable DSH record service.')
      mcpConfiguration = engine.createProductMcpConfiguration(config.workerMcpTool)
      const selected = await mcpConfiguration.get({ instanceId })
      selectedMcpTool = { ...config.workerMcpTool, resourceId: selected.resourceId }
      engine.configureWorkerMcp({ config: selectedMcpTool, credentials: {
        use: async (request, consume) => {
          await mcpConfiguration!.assertUse(request)
          return resourceManager!.use(request, async secret => {
            await mcpConfiguration!.assertUse(request)
            return consume(secret)
          })
        },
      } })
    }
    if (browserAdapter) engine.configureWorkerBrowser(browserAdapter)
    if (initialWorkDirectory) await engine.addWorkDirectory({ instanceId,
      commandId: `bootstrap:${initialWorkDirectory.config.id}`, environment: initialWorkDirectory })
    if (feishuRuntime && config.feishu?.api.appSecret) {
      const selected = await storage.transaction(instanceId, tx => tx.get<{ resourceId: string | null }>(
        'product-feishu-credential', feishuRuntime!.sourceBinding.sourceInstanceId))
      feishuLegacyConflict = Boolean(selected?.resourceId)
    }
    const receivers = [
      ...(githubEngine && githubRuntime ? [{ kind: 'github' as const, engine: githubEngine, sourceInstanceId: githubRuntime.sourceBinding.sourceInstanceId }] : []),
      ...(feishuEngine && feishuRuntime ? [{ kind: 'feishu' as const, engine: feishuEngine, sourceInstanceId: feishuRuntime.sourceBinding.sourceInstanceId }] : []),
      ...(imEngine ? [{ kind: 'im' as const, engine: imEngine, sourceInstanceId: imSource }] : []),
    ]
    for (const receiver of receivers) {
      receiver.engine.configureUsageBudgets(usageBudgets)
      const available = receiver.kind === 'github' ? () => githubRuntime?.health().state === 'polling'
        : receiver.kind === 'feishu' ? () => feishuRuntime?.health().state === 'polling' : undefined
      await receiver.engine.configureSourceClassification(auxiliaryModels, available)
    }
    const sourceEngines = [engine, ...receivers.map(receiver => receiver.engine)]
    const sourceOwner = (sourceInstanceId: string | undefined) => {
      if (!sourceInstanceId || sourceInstanceId === 'product-desktop' || sourceInstanceId.startsWith('schedule:')) return engine
      return receivers.find(receiver => receiver.sourceInstanceId === sourceInstanceId)?.engine
    }
    let rescanRequested = false
    const scanBackground = async () => {
      const resumed = await usageBudgets.background.resume(
        (tx, checkpoint) => sourceOwner(checkpoint.sourceInstanceId)?.revalidateBudgetIn(tx, checkpoint) ?? Promise.resolve(false),
        (tx, checkpoint) => sourceOwner(checkpoint.sourceInstanceId)!.resumeBudgetIn(tx, checkpoint),
      )
      if (!resumed || closing) return
      for (const target of sourceEngines) {
        target.effects.wake()
        void target.drainClassifications().catch(() => { /* The classification queue is durable. */ })
        void target.reconcileProactiveCandidates().catch(() => { /* The scheduler also checks retained candidates. */ })
      }
    }
    const resumeBackground = () => {
      if (closing) return
      if (backgroundResume) {
        rescanRequested = true
        return
      }
      rescanRequested = false
      backgroundResume = scanBackground().catch(() => { /* Retry retained checkpoints on the next pass. */ }).finally(() => {
        backgroundResume = undefined
        if (rescanRequested) resumeBackground()
      })
    }
    const sourceStarted = (receiver: Engine | undefined) => {
      if (closing || !receiver) return
      resumeBackground()
      void receiver.drainClassifications().catch(() => { /* The source retains pending evaluations. */ })
      void receiver.reconcileProactiveCandidates().catch(() => { /* The scheduler retries retained candidates. */ })
    }
    const abortProactiveSource = async (sourceId: string) => {
      for (const target of sourceEngines) await target.abortProactiveSource(sourceId)
    }
    const classifications = new SourceClassificationSettings(instanceId, receivers)
    await engine.recoverProactiveRuns()
    await workRouter.recover()
    await recoverCredentials()
    supervision = createProductSupervision(engine, sessions, storage, instanceId,
      { watchdogConfigured: Boolean(config.watchdogStatusPath) })
    const readSupervision = async (ticketId?: string) => {
      if (ticketId !== undefined) identifier(ticketId, 'ticketId')
      const groups = await extensionStorage.transaction(instanceId, tx => otherMainSupervisionIn(tx, [], ticketId))
      const scoped = ticketId !== undefined && groups.length > 0
      const state = await supervision!.state(scoped ? undefined : ticketId)
      const proposals = scoped ? [] : state.proposals
      for (const { target, proposals: rows } of groups) {
        try {
          // The original Main session may have rolled over. Recheck the current binding, source and accepted card.
          await engine!.workControl('work-control-read', target)
          proposals.push(...rows)
        } catch (error) {
          if (scoped || !(error instanceof CoreError) || !['NOT_FOUND', 'SOURCE_NOT_AUTHORIZED'].includes(error.code)) throw error
        }
      }
      const observation = scoped ? await engine!.getSupervisorState(ticketId) : state.observation
      const allowed = await extensionStorage.transaction(instanceId, tx => supervisionGrantedIn(tx, 'product-desktop', actorId))
      return { ...state, observation: observation ?? null,
        proposals: proposals.filter(row => allowed || row.status !== 'proposed').sort((a, b) => b.createdAt - a.createdAt) }
    }
    if (config.watchdogStatusPath) {
      statusPublisher = productStatusPublisher(config.watchdogStatusPath, async () => {
        const source = feishuRuntime?.health()
        const run = await storage.transaction(instanceId, tx => tx.get<{ history: { status: string; error?: string }[] }>('supervisor-run', 'product-supervisor'))
        const error = run && run.history.length >= 3 && run.history.slice(0, 3).every(item => item.status === 'failed')
          ? run.history[0]?.error : undefined
        return productWatchdogProbe(engine!, instanceId, source ? {
          id: feishuRuntime!.sourceBinding.sourceInstanceId, state: source.state,
          ...(source.lastError ? { error: source.lastError } : {}),
        } : undefined, config.feishuConfigurationError, error)
      }, () => engine!.getHostLease())
      await statusPublisher.publish()
      statusTimer = setInterval(() => { void statusPublisher?.publish().catch(() => {}) }, 10_000)
      statusTimer.unref()
    }
    const projectIndex = new ProjectIndex(extensionStorage, instanceId)
    const workspaces = new ProductWorkspaces(extensionStorage, instanceId, { environments, im: imMain,
      sources: () => [githubRuntime?.sourceBinding, feishuRuntime?.sourceBinding] })
    engine.configureWorkScopes(workspaces, operations)
    await imAccounts?.restore()
    void imOps?.flush().catch(() => {})
    const templates = new WorkTemplates(extensionStorage, instanceId, workspaces, {
      browser: !!browserAdapter, mcp: true,
    })
    feishuEngine?.effects.start()
    engine.effects.start()
    void engine.reconcileConnectorRequests().catch(() => { /* The next Host scan retries pending work. */ })
    supervision.start()
    void resumeBackground()
    void engine.tickSchedules().catch(() => { /* Rules and failed occurrences remain available for the next check. */ })
    scheduleTimer = setInterval(() => {
      void imOps?.flush().catch(() => {})
      void resumeBackground()
      void engine?.tickSchedules().catch(() => {})
      void engine?.reconcileConnectorRequests().catch(() => {})
      void engine?.reconcileProactiveCandidates().catch(() => {})
      void engine?.cleanupProactiveRuns().catch(() => {})
      void feishuEngine?.reconcileProactiveCandidates().catch(() => {})
      if (githubRuntime?.health().state === 'polling') void githubEngine?.reconcileProactiveCandidates().catch(() => {})
      void workRouter?.stopInvalid('The proactive authorization changed.').catch(() => {})
      void recoverCredentials()
    }, 30_000)
    scheduleTimer.unref()
    if (feishuRuntime && !feishuLegacyConflict) void feishuRuntime.start().then(() => sourceStarted(feishuEngine)).catch(() => {
      /* Health and durable candidates retain a failed source pass for the next attempt. */
    })
    if (githubRuntime) void githubRuntime.start().then(() => sourceStarted(githubEngine)).catch(() => {
      /* Source health reports setup failures; the Host and other sources stay available. */
    })
    await engine.schedulePendingMainInputs().catch(() => { /* A failed recovery scan leaves the durable inputs for retry. */ })
    runtimeHealth = createRuntimeHealth({ instanceId, actorId, engine, storage, remote: remoteEnvironments,
      unavailable: remoteLoadErrors, database: config.postgres ? 'postgres' : 'sqlite', providers: providerCatalog,
      watchdogConfigured: Boolean(config.watchdogStatusPath),
      channelErrors: { feishu: Boolean(config.feishuConfigurationError || feishuLegacyConflict),
        github: Boolean(config.githubConfigurationError), im: false },
      channels: () => {
        const accounts = imAccounts?.statusSummary().accounts.filter(account => account.configured) ?? []
        const connected = accounts.every(account => account.state === 'connected')
        return {
          ...(accounts.length ? { im: { id: imSource, health: { state: connected ? 'polling' as const : 'failed' as const, passes: 0 } } } : {}),
          ...(githubRuntime ? { github: { id: githubRuntime.sourceBinding.sourceInstanceId, health: githubRuntime.health() } } : {}),
          ...(feishuRuntime ? { feishu: { id: feishuRuntime.sourceBinding.sourceInstanceId, health: feishuRuntime.health() } } : {}),
        }
      } })
    const clients = engine.createClientAccess()
    const product: ProductHost = {
      clients,
      async dispatch(endpoint, payload = {}, client, authorizeMainAccess) {
        if (closing) throw new CoreError('RUNTIME_CLOSED', 'The product Host is closed.')
        // The Host supplies identity; a window can only address this authorization scope.
        if (endpoint === 'open') {
          if (Object.keys(payload).length !== 0) throw new CoreError('INVALID_INPUT', 'Opening the product Main accepts no fields.')
          const binding = await engine!.openMain({ instanceId })
          return { ...binding, mainSessionMode: await sessions.mainSessionMode(binding.mainSessionId) }
        }
        if (payload.instanceId !== instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This request is outside the authorized Instance.')
        const capabilityEndpoint = Object.hasOwn(capabilityFields, endpoint) ? endpoint as keyof typeof capabilityFields : undefined
        const templateEndpoint = Object.hasOwn(templateFields, endpoint) ? endpoint as keyof typeof templateFields : undefined
        const runPresetEndpoint = Object.hasOwn(runPresetFields, endpoint) ? endpoint as keyof typeof runPresetFields : undefined
        const indexEndpoint = Object.hasOwn(projectIndexFields, endpoint) ? endpoint as keyof typeof projectIndexFields : undefined
        const workspaceEndpoint = Object.hasOwn(workspaceFields, endpoint) ? endpoint as keyof typeof workspaceFields : undefined
        const pauseEndpoint = Object.hasOwn(executionPauseFields, endpoint) ? endpoint as keyof typeof executionPauseFields : undefined
        const budgetEndpoint = Object.hasOwn(usageBudgetFields, endpoint) ? endpoint as keyof typeof usageBudgetFields : undefined
        const classificationEndpoint = Object.hasOwn(sourceClassificationFields, endpoint) ? endpoint as keyof typeof sourceClassificationFields : undefined
        const auxiliaryEndpoint = Object.hasOwn(auxiliaryFields, endpoint) ? endpoint as keyof typeof auxiliaryFields : undefined
        const operationEndpoint = Object.hasOwn(operationFields, endpoint) ? endpoint as keyof typeof operationFields : undefined
        const worktreeEndpoint = Object.hasOwn(worktreeFields, endpoint) ? endpoint as keyof typeof worktreeFields : undefined
        const nodeEndpoint = Object.hasOwn(workerNodeFields, endpoint) ? endpoint as keyof typeof workerNodeFields : undefined
        const connectorEndpoint = Object.hasOwn(connectorFields, endpoint)
        const providerEndpoint = Object.hasOwn(providerFields, endpoint)
        const imEndpoint = endpoint === 'im-accounts'
        const phoneEndpoint = Object.hasOwn(phoneFields, endpoint)
        const computerEndpoint = Object.hasOwn(computerFields, endpoint) ? endpoint as keyof typeof computerFields : undefined
        const fields: readonly string[] | undefined = (Object.hasOwn(contextObservationFields, endpoint)
          ? contextObservationFields[endpoint as keyof typeof contextObservationFields] : undefined)
          ?? (capabilityEndpoint ? capabilityFields[capabilityEndpoint] : undefined)
          ?? (templateEndpoint ? templateFields[templateEndpoint] : undefined)
          ?? (runPresetEndpoint ? runPresetFields[runPresetEndpoint] : undefined)
          ?? (indexEndpoint ? projectIndexFields[indexEndpoint] : undefined)
          ?? (isOrganizationEndpoint(endpoint) ? organizationFields(endpoint, payload.action) : undefined)
          ?? (workspaceEndpoint ? workspaceFields[workspaceEndpoint] : undefined)
          ?? (pauseEndpoint ? executionPauseFields[pauseEndpoint] : undefined)
          ?? (budgetEndpoint ? usageBudgetFields[budgetEndpoint] : undefined)
          ?? (classificationEndpoint ? sourceClassificationFields[classificationEndpoint] : undefined)
          ?? (endpoint === 'work-checkpoints' ? ['instanceId', 'ticketId', 'limit', 'cursor'] : undefined)
          ?? (worktreeEndpoint ? worktreeFields[worktreeEndpoint] : undefined)
          ?? (nodeEndpoint ? workerNodeFields[nodeEndpoint] : undefined)
          ?? (auxiliaryEndpoint ? auxiliaryFields[auxiliaryEndpoint] : undefined)
          ?? (operationEndpoint ? operationFields[operationEndpoint] : undefined)
          ?? (connectorEndpoint ? connectorFields[endpoint] : undefined)
          ?? (providerEndpoint ? providerFields[endpoint] : undefined)
          ?? (endpoint === 'connector-x' ? xFields : undefined)
          ?? (imEndpoint ? ['instanceId', 'operation', 'platform', 'credentials', 'proposalId', 'code', 'accountId', 'label',
            'pairId', 'chatType', 'workspaceId', 'mainId'] : undefined)
          ?? (phoneEndpoint ? phoneFields[endpoint] : undefined)
          ?? (computerEndpoint ? computerFields[computerEndpoint] : undefined)
          ?? (Object.hasOwn(scheduledTaskFields, endpoint) ? scheduledTaskFields[endpoint] : undefined)
          ?? (Object.hasOwn(goalFields, endpoint) ? goalFields[endpoint] : undefined)
          ?? (Object.hasOwn(reportFields, endpoint) ? reportFields[endpoint] : undefined)
          ?? workBoardFields[endpoint] ?? statusFields[endpoint] ?? memoryFields[endpoint] ?? resourceFields[endpoint] ?? credentialImportFields[endpoint] ?? browserFields[endpoint]
          ?? (endpoint === 'proactive-rules' || endpoint === 'proactive-control' ? ['instanceId']
          : endpoint === 'proactive-list' ? ['instanceId', 'before']
          : endpoint === 'proactive-read' ? ['instanceId', 'runId']
            : endpoint === 'proactive-artifact' ? ['instanceId', 'runId', 'path', 'offset', 'maxBytes']
              : endpoint === 'proactive-work-artifact' ? ['instanceId', 'runId', 'path', 'offset', 'maxBytes']
              : endpoint === 'proactive-save' ? ['instanceId', 'commandId', 'expectedRevision', 'rules']
                : endpoint === 'proactive-pause' ? ['instanceId', 'commandId', 'paused', 'expectedRevision']
                  : endpoint === 'proactive-approve' ? ['instanceId', 'commandId', 'runId', 'expectedRevision']
                  : endpoint === 'proactive-stop' ? ['instanceId', 'commandId', 'runId', 'reason']
                    : endpoint === 'schedule-list' || endpoint === 'schedule-source-read' ? ['instanceId']
          : endpoint === 'schedule-source-set' ? ['instanceId', 'commandId', 'enabled', 'expectedRevision']
            : endpoint === 'schedule-read' ? ['instanceId', 'ruleId']
              : endpoint === 'schedule-create' ? ['instanceId', 'commandId', 'title', 'text', 'timezone', 'when', 'target']
                : endpoint === 'schedule-cancel' ? ['instanceId', 'commandId', 'ruleId']
                : endpoint === 'main-conversation-fork' ? ['instanceId', 'conversationId', 'mainId', 'scope', 'commandId', 'messageId']
                : endpoint === 'main-conversation-rename' ? ['instanceId', 'conversationId', 'mainId', 'scope', 'commandId', 'title', 'expectedRevision']
                : endpoint === 'main-conversation-export' ? ['instanceId', 'conversationId', 'mainId', 'scope', 'part', 'after', 'limit']
                : endpoint === 'main-conversation-directory' ? ['instanceId', 'conversationId', 'mainId', 'scope']
                : endpoint === 'main-conversations' ? ['instanceId', 'after', 'limit', 'collection']
                  : endpoint === 'main-conversation-create' ? ['instanceId', 'commandId']
                  : endpoint === 'main-sessions' ? ['instanceId']
                    : endpoint === 'main-session-read' ? ['instanceId', 'sessionId', 'withTitle']
                      : endpoint === 'main-session-adopt' ? ['instanceId', 'sessionId']
                : endpoint === 'send' ? ['instanceId', 'conversationId', 'commandId', 'text', 'environmentId', 'expectedPairedAt', 'target', 'attachments', 'workspaceId', 'projectId', 'waitFor', 'workerProfiles', 'mode', 'replyTo', 'work', 'delivery', 'isolation', 'template', 'workerNode']
                : endpoint === 'worker-profile-list' || endpoint === 'worker-profile-models' || endpoint === 'worker-engine-status' || endpoint === 'code-mode-status' ? ['instanceId']
                : endpoint === 'worker-profile-create' ? ['instanceId', 'commandId', 'profile']
                : endpoint === 'worker-profile-update' ? ['instanceId', 'commandId', 'profile', 'expectedRevision']
                : endpoint === 'worker-profile-delete' ? ['instanceId', 'commandId', 'profileId', 'expectedRevision']
                  : endpoint === 'session-main-send' ? ['instanceId', 'sessionId', 'commandId', 'text', 'nativeRequestId', 'environmentId', 'attachments', 'mode']
                    : endpoint === 'session-main-stop' ? ['instanceId', 'sessionId']
                  : endpoint === 'execution-options' ? ['instanceId']
                    : endpoint === 'execution-policy-save' ? ['instanceId', 'commandId', 'expectedRevision', 'policy']
                      : endpoint === 'remote-environment-pair' ? ['instanceId', 'commandId', 'environmentId', 'label', 'endpoint',
                        'pairingCode', 'expectedDeviceId', 'expectedDeviceKey', 'permissions']
                        : endpoint === 'remote-environment-pair-read' || endpoint === 'remote-environment-pair-abandon'
                          ? ['instanceId', 'commandId']
                          : endpoint === 'remote-environment-revoke' ? ['instanceId', 'commandId', 'environmentId']
                  : endpoint === 'attachment-upload' ? ['instanceId', 'commandId', 'environmentId', 'kind', 'name', 'mediaType', 'data']
                    : endpoint === 'attachment-read' ? ['instanceId', 'id', 'offset', 'maxBytes']
                      : endpoint === 'attachment-revoke' ? ['instanceId', 'id']
                        : endpoint === 'artifact-read' ? ['instanceId', 'conversationId', 'workItemId', 'path', 'offset', 'maxBytes']
          : endpoint === 'clients-list' || endpoint === 'client-gateway-status' ? ['instanceId']
            : endpoint === 'client-enroll' ? ['instanceId', 'commandId', 'label', 'capabilities']
              : endpoint === 'client-revoke' ? ['instanceId', 'commandId', 'clientId', 'reason']
                : endpoint === 'directory-options' || endpoint === 'directory-pick' ? ['instanceId']
                  : endpoint === 'directory-list' ? ['instanceId', 'path']
                    : endpoint === 'directory-register' ? ['instanceId', 'commandId', 'path']
                      : endpoint === 'directory-default-save' ? ['instanceId', 'commandId', 'expectedRevision', 'environmentId']
                        : endpoint === 'feishu-status' || endpoint === 'feishu-start' || endpoint === 'feishu-stop'
                          || endpoint === 'github-status' || endpoint === 'github-start' || endpoint === 'github-stop' ? ['instanceId']
          : endpoint === 'stop-main' ? ['instanceId', 'conversationId', 'commandId', 'messageId']
            : endpoint === 'work-stop'
              ? ['instanceId', 'commandId', 'workItemId', 'ticketId', 'expectedGeneration', 'expectedTicketVersion', 'reason']
            : endpoint === 'work-reconcile-stop' ? ['instanceId', 'commandId', 'workItemId', 'ticketId']
            : endpoint === 'work-handoff-prepare' ? ['instanceId', 'conversationId', 'expectedMigration', 'commandId', 'workItemId', 'ticketId',
              'expectedGeneration', 'targetEnvironmentId']
              : endpoint === 'work-handoff-verify' ? ['instanceId', 'conversationId', 'expectedMigration', 'commandId', 'workItemId', 'ticketId',
                'expectedGeneration']
                : endpoint === 'work-handoff' ? ['instanceId', 'conversationId', 'expectedMigration', 'commandId', 'workItemId', 'ticketId',
                  'expectedGeneration', 'targetEnvironmentId', 'reason']
            : endpoint === 'work-retry'
              ? ['instanceId', 'commandId', 'workItemId', 'ticketId', 'expectedGeneration', 'reason']
              : endpoint === 'work-resume' ? ['instanceId', 'commandId', 'workItemId', 'ticketId', 'expectedGeneration']
                : endpoint === 'supervision' ? ['instanceId', 'ticketId']
                  : endpoint === 'supervision-inspect' ? ['instanceId', 'restart']
                    : endpoint === 'supervision-decide' ? ['instanceId', 'commandId', 'proposalId', 'decision', 'fingerprint', 'reason']
                  : endpoint === 'voice-capabilities' ? ['instanceId', 'conversationId']
                  : endpoint === 'settings' ? ['instanceId', 'limit']
                    : endpoint === 'settings-save' ? ['instanceId', 'commandId', 'expectedRevision', 'roles']
                      : endpoint === 'preset-list' || endpoint === 'preset-imports' || endpoint === 'preset-applications'
                        ? ['instanceId', 'after', 'limit']
                        : endpoint === 'preset-create' ? ['instanceId', 'commandId', 'preset']
                          : endpoint === 'preset-preview' ? ['instanceId', 'commandId', 'copy']
                            : endpoint === 'preset-select' ? ['instanceId', 'commandId', 'previewId', 'decision', 'copy', 'preset', 'expectedDecisionId']
                              : endpoint === 'preset-apply' ? ['instanceId', 'commandId', 'presetId', 'targetRole', 'expectedRevision']
                                : endpoint === 'preset-application-read' ? ['instanceId', 'commandId']
                                  : endpoint === 'preset-preview-read' ? ['instanceId', 'previewId']
                                    : endpoint === 'preset-import-read' ? ['instanceId', 'importId']
                      : endpoint === 'settings-efforts' ? ['instanceId', 'provider', 'model']
                          : endpoint === 'reconcile-delivery' ? ['instanceId', 'commandId', 'ticketId', 'deliveryId']
                            : endpoint === 'source-deliveries' ? ['instanceId', 'sourceId', 'after', 'limit']
                              : endpoint === 'observe-list' ? ['instanceId', 'conversationId', 'after', 'limit', 'query']
                                : endpoint === 'observe-read' ? ['instanceId', 'conversationId', 'observationId', 'generation', 'after', 'limit']
                                  : endpoint === 'observe-detail' ? ['instanceId', 'conversationId', 'observationId', 'generation', 'detailId', 'offset', 'limit']
                                    : endpoint === 'evidence' ? ['instanceId', 'conversationId', 'workItemId', 'ref', 'after', 'maxBytes']
                                      : endpoint === 'history' ? ['instanceId', 'conversationId', 'after', 'before', 'limit', 'commandId']
                                        : undefined)
        if (!fields) throw new CoreError('UNAVAILABLE', 'This product capability is not connected yet.')
        if (Object.keys(payload).some(key => !fields.includes(key))) throw new CoreError('INVALID_INPUT', 'The product request contains unsupported fields.')
        if (nodeEndpoint) {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Worker registration requires the local product window.')
          return engine!.workerNodeCommand(nodeEndpoint, payload)
        }
        if (worktreeEndpoint) {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Worktree authorization requires the local product window.')
          return engine!.worktreeCommand(worktreeEndpoint, payload)
        }
        if (Object.hasOwn(integrationFields, endpoint) || Object.hasOwn(verificationFields, endpoint)) {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Integrating and verifying files requires the local product window.')
          return engine!.integrationCommand(endpoint as keyof typeof integrationFields | keyof typeof verificationFields, payload)
        }
        if (client && (endpoint.startsWith('schedule-') || endpoint.startsWith('scheduled-task-')
          || Object.hasOwn(goalFields, endpoint) || Object.hasOwn(reportFields, endpoint))) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Schedule administration requires the local authorized product settings.')
        }
        if (providerEndpoint) {
          const read = endpoint === 'providers' || endpoint === 'provider-plan' && payload.action === 'status'
          if (client && (!read || client.revokedAt !== undefined || !client.grants.some(grant => grant.instanceId === instanceId && grant.capabilities.includes('read')))) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Provider administration requires the local authorized product settings.')
          }
          await engine!.assertProductAdmission()
        }
        if (endpoint === 'connector-x') {
          await engine!.assertProductAdmission()
          return xConnector!.dispatch(payload, client)
        }
        if (client && (endpoint === 'execution-policy-save' || endpoint.startsWith('remote-environment-'))) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Execution and device administration requires the local authorized product settings.')
        }
        if (client && (endpoint === 'github-start' || endpoint === 'github-stop')) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'GitHub source administration requires the local authorized product settings.')
        }
        if (client && endpoint.startsWith('supervision')) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Supervision decisions and history require the local authorized product window.')
        }
        if (client && (endpoint === 'proactive-approve' || endpoint === 'proactive-save' || endpoint === 'proactive-pause' || endpoint === 'proactive-artifact' || endpoint === 'proactive-work-artifact')) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Preparation settings and files require the local authorized product window.')
        }
        if (client && (endpoint.startsWith('preset-') || endpoint.startsWith('worker-profile-') || endpoint === 'worker-engine-status' || endpoint === 'code-mode-status' || endpoint.startsWith('work-plan-'))) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Role presets require the local authorized product settings.')
        }
        if (client && (endpoint.startsWith('resource-') || endpoint.startsWith('credential-import-') || endpoint.startsWith('mcp-'))) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Credential and MCP settings require the local authorized product settings.')
        }
        if (operationEndpoint || auxiliaryEndpoint || classificationEndpoint || budgetEndpoint || pauseEndpoint || endpoint === 'work-checkpoints') {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'These settings require the local authorized product window.')
          await engine!.assertProductAdmission()
          if (classificationEndpoint) return classifications.dispatch(classificationEndpoint, payload)
          if (budgetEndpoint) {
            const result = await usageBudgets.dispatch(budgetEndpoint, payload)
            if (budgetEndpoint !== 'usage-budget-list') void resumeBackground()
            return result
          }
          if (pauseEndpoint) {
            const result = await pauses.dispatch(pauseEndpoint, payload)
            if (pauseEndpoint === 'execution-pause-set' && payload.paused === false) {
              void resumeBackground()
              for (const target of sourceEngines) {
                target.effects.wake()
                void target.reconcileProactiveCandidates().catch(() => { /* Recovery also scans retained candidates. */ })
                void target.drainClassifications().catch(() => { /* The queue is durable. */ })
              }
              void engine!.tickSchedules().catch(() => { /* The scheduler retries due occurrences. */ })
            }
            return result
          }
          if (endpoint === 'work-checkpoints') return engine!.getWorkCheckpoints(payload.ticketId as string, {
            ...(payload.limit !== undefined ? { limit: payload.limit as number } : {}),
            ...(payload.cursor !== undefined ? { cursor: payload.cursor as string } : {}),
          })
          if (!operationEndpoint) return auxiliaryModels.dispatch(endpoint, payload)
          const result = await operations.dispatch(operationEndpoint, payload)
          if (operationEndpoint === 'operation-receipt-decide') {
            const receipt = result as OperationReceipt
            if (receipt.ticketId) {
              const sourceId = await storage.transaction(instanceId, async tx => {
                const ticket = await tx.get<Work['ticket']>('ticket', receipt.ticketId!)
                const trigger = ticket && await tx.get<Work['trigger']>('trigger', ticket.triggerId)
                return trigger?.source.sourceInstanceId
              })
              const owner = receivers.find(receiver => receiver.sourceInstanceId === sourceId)?.engine ?? engine!
              await owner.applyOperationDecision(receipt)
            }
          }
          return result
        }
        if (indexEndpoint) {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Project index management requires the local authorized product window.')
          return projectIndex.dispatch(indexEndpoint, payload)
        }
        if (templateEndpoint) {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Templates require the local authorized product window.')
          await engine!.assertProductAdmission()
          return templates.dispatch(templateEndpoint, payload)
        }
        if (workspaceEndpoint) {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Workspace management requires the local authorized product window.')
          await engine!.assertProductAdmission()
          return workspaces.dispatch(workspaceEndpoint, payload)
        }
        if (capabilityEndpoint) {
          if (client && (client.revokedAt !== undefined || !client.grants.some(grant => grant.instanceId === instanceId && grant.capabilities.includes('read')))) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This client cannot read capability settings.')
          }
          return capabilities.dispatch(capabilityEndpoint, payload, Boolean(client))
        }
        if (connectorEndpoint || imEndpoint) {
          await engine!.assertProductAdmission()
          if (connectorEndpoint) {
            const result = await connectors!.dispatch(endpoint, payload, client)
            if (!client && endpoint === 'connector-service') await engine!.reconcileConnectorRequests().catch(() => {})
            return result
          }
          if (client && (client.revokedAt !== undefined || payload.operation !== 'list'
            || Object.keys(payload).some(key => key !== 'instanceId' && key !== 'operation')
            || !client.grants.some(grant => grant.instanceId === instanceId && grant.capabilities.includes('read')))) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Messaging administration requires the local product window.')
          }
          if (!imAccounts) throw new CoreError('UNAVAILABLE', 'Messaging accounts require the Host credential store.')
          return client ? imAccounts.statusSummary() : imAccounts.dispatch(payload)
        }
        if (phoneEndpoint) {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Phone management requires the local product window.')
          if (!phone) throw new CoreError('UNAVAILABLE', 'Phone pairing requires the Host credential store.')
          await engine!.assertProductAdmission()
          return phone.dispatch(endpoint, payload)
        }
        if (computerEndpoint) {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Computer control requires the local product window.')
          await engine!.assertProductAdmission()
          return computer!.dispatch(computerEndpoint, payload, false)
        }
        if (client && endpoint.startsWith('browser-')) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Browser resources require the local authorized product window.')
        }
        if (client && endpoint.startsWith('memory-')) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Memory management requires the local authorized product window.')
        }
        if (client && (endpoint.startsWith('attachment-') || endpoint === 'artifact-read')) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'File access requires the local authorized product window.')
        }
        if (client && Object.hasOwn(statusFields, endpoint)) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Product status and usage require the local authorized product settings.')
        }
        if (endpoint === 'clients-list' || endpoint === 'client-gateway-status' || endpoint === 'client-enroll' || endpoint === 'client-revoke') {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Client administration requires the local authorized product settings.')
          if (endpoint === 'client-gateway-status') {
            if (!gateway) return { enabled: false, instanceId }
            return { enabled: true, instanceId: gateway.instanceId, addressType: gateway.addressType, url: gateway.url, secure: gateway.secure }
          }
          if (endpoint === 'clients-list') return clients.list()
          if (endpoint === 'client-enroll') return clients.enroll({ commandId: payload.commandId as string,
            label: payload.label as string, grants: [{ instanceId, capabilities: payload.capabilities as ClientCapability[] }] })
          return clients.revoke({ commandId: payload.commandId as string, clientId: payload.clientId as string,
            reason: payload.reason as string })
        }
        const commandId = client && payload.commandId !== undefined
          ? (() => { identifier(payload.commandId, 'commandId'); return `client:${client.id}:${createHash('sha256').update(payload.commandId).digest('hex')}` })()
          : payload.commandId as string
        if (isOrganizationEndpoint(endpoint)) {
          const result = await engine!.organizeConversations(endpoint, { ...payload, instanceId, commandId } as OrganizationCommand, client?.id)
          if (payload.action === 'archive' || payload.action === 'trash') await terminals.revalidate()
          return result
        }
        if (endpoint === 'main-conversation-search') return searchConversations(engine!, payload as unknown as ConversationSearchQuery, client?.id)
        if (endpoint === 'main-conversation-export') return engine!.exportMainConversation({ instanceId,
          conversationId: payload.conversationId as string, mainId: payload.mainId as string, scope: payload.scope as string,
          part: payload.part as import('./conversation-export.js').ConversationExportQuery['part'],
          ...(payload.after === undefined ? {} : { after: payload.after as string | number }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) }, client?.id)
        if (endpoint === 'main-conversation-directory') {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Work directories require the local product window.')
          const root = await engine!.mainConversationDirectory({ instanceId, conversationId: payload.conversationId as string,
            mainId: payload.mainId as string, scope: payload.scope as string })
          return root && await directoryRoot(root) === root ? root : null
        }
        if (endpoint === 'main-conversations') return engine!.listMainConversations({ instanceId,
          ...(payload.collection === undefined ? {} : { collection: payload.collection as 'archived' | 'trash' }),
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) }, client?.id)
        if (endpoint === 'main-conversation-fork') return engine!.forkMainConversation({ instanceId, commandId,
          conversationId: payload.conversationId as string, mainId: payload.mainId as string, scope: payload.scope as string,
          ...(payload.messageId === undefined ? {} : { messageId: payload.messageId as string }) }, client?.id)
        if (endpoint === 'main-conversation-rename') return engine!.renameMainConversation({ instanceId,
          conversationId: payload.conversationId as string, mainId: payload.mainId as string, scope: payload.scope as string,
          commandId, title: payload.title as string, expectedRevision: payload.expectedRevision as number }, client?.id)
        if (client && (endpoint.startsWith('main-session') || endpoint === 'main-conversation-create')) {
          throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Native Main commands require the local authorized product window.')
        }
        if (endpoint === 'main-conversation-create') return engine!.createMainConversation({ instanceId, commandId })
        if (endpoint === 'main-sessions') return engine!.listMainSessions({ instanceId })
        if (endpoint === 'main-session-adopt') return engine!.adoptMainSession({ instanceId, sessionId: payload.sessionId as string })
        if (endpoint === 'main-session-read') {
          const binding = await engine!.getMainSession({ instanceId, sessionId: payload.sessionId as string })
          if (!binding || payload.withTitle !== true) return binding
          const item = await engine!.mainConversationMetadata(binding)
          return { ...binding, title: item.titleSource === 'placeholder' ? null : item.title }
        }
        const authorizeInput = authorizeMainAccess ?? (client ? async (tx: AsyncTx) => {
          const current = await tx.get<ClientIdentity>('client', client.id)
          const capability = endpoint === 'history' ? 'read' : 'command'
          if (!current || current.revokedAt !== undefined || !current.grants.some(grant => grant.instanceId === instanceId
            && grant.capabilities.includes(capability))) {
            throw new CoreError('CLIENT_UNAUTHORIZED', 'This client can no longer access Main inputs.')
          }
        } : undefined)
        if (endpoint === 'session-main-send') {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Native Main commands require the local authorized product window.')
          const binding = await engine!.getMainSession({ instanceId, sessionId: payload.sessionId as string })
          if (!binding) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only Main Sessions can receive product input.')
          if (binding.mainSessionMode !== 'native') {
            throw new CoreError('MAIN_SESSION_REQUIRES_PRODUCT_HISTORY', 'Send this Main conversation through product history.')
          }
          await engine!.queueMainMessage({ instanceId, conversationId: binding.conversationId,
            commandId, text: payload.text as string,
            ...(payload.nativeRequestId === undefined ? {} : { nativeRequestId: payload.nativeRequestId as SessionRequestId }),
            ...(payload.environmentId === undefined ? {} : { environmentId: payload.environmentId as string }),
            ...(payload.attachments === undefined ? {} : { attachments: payload.attachments as string[] }),
            ...(payload.mode === undefined ? {} : { mode: payload.mode as 'queue' | 'steer' }) })
          return { accepted: true }
        }
        if (endpoint === 'session-main-stop') {
          if (client) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Native Main commands require the local authorized product window.')
          await engine!.stopMainSessionTurn({ instanceId, sessionId: payload.sessionId as string })
          return { accepted: true }
        }
        if (endpoint.startsWith('credential-import-')) {
          if (!credentialImportManager) throw new CoreError('UNAVAILABLE', 'This Host has no secure credential export import bridge.')
          if (endpoint === 'credential-import-list') return credentialImportManager.list({ instanceId,
            ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
          if (endpoint === 'credential-import-preview') return credentialImportManager.preview({ instanceId,
            pendingId: payload.pendingId as string, preview: payload.preview })
          if (endpoint === 'credential-import-commit') return credentialImportManager.commit({ instanceId, commandId,
            pendingId: payload.pendingId as string, sourceRef: payload.sourceRef as string,
            credentialId: payload.credentialId as string, target: payload.target })
          if (endpoint === 'credential-import-cancel') return credentialImportManager.cancel({ instanceId, commandId,
            sourceRef: payload.sourceRef as string, ...(payload.pendingId === undefined ? {} : { pendingId: payload.pendingId as string }) })
        }
        if (endpoint.startsWith('browser-')) {
          if (endpoint === 'browser-plugin' || endpoint === 'browser-plugin-save') {
            const scope = payload.scope as { role?: unknown } | undefined
            if (!scope || scope.role !== 'main' || Object.keys(scope).length !== 1) {
              throw new CoreError('INVALID_INPUT', 'Browser plugin settings require Main scope.')
            }
            return endpoint === 'browser-plugin' ? engine!.getBrowserPlugin({ instanceId })
              : engine!.setBrowserPlugin({ instanceId, commandId, expectedRevision: payload.expectedRevision as number, mode: payload.mode })
          }
          if (endpoint === 'browser-list') return engine!.listBrowserResources({ instanceId })
          if (endpoint === 'browser-read') return engine!.readBrowserResource({ instanceId, resourceId: payload.resourceId as string })
          if (endpoint === 'browser-import-list') return engine!.listBrowserImports({ instanceId,
            ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
          if (endpoint === 'browser-import-read') return engine!.readBrowserImport({ instanceId,
            importId: payload.importId as string })
          if (endpoint === 'browser-import') return engine!.importBrowserData({ instanceId, commandId,
            sourceRef: payload.sourceRef as string, pendingId: payload.pendingId as string,
            preview: payload.preview as import('./browser-resources.js').BrowserImportPreview,
            environmentId: payload.environmentId as string, label: payload.label as string })
          if (endpoint === 'browser-import-cancel') return engine!.cancelBrowserImport({ instanceId, commandId,
            importId: payload.importId as string })
          if (endpoint === 'browser-create') return engine!.createBrowserResource({ instanceId, commandId,
            environmentId: payload.environmentId as string, label: payload.label as string })
          if (endpoint === 'browser-grant') return engine!.grantBrowserResource({ instanceId, commandId,
            resourceId: payload.resourceId as string, workItemId: payload.workItemId as string,
            expectedRevision: payload.expectedRevision as number, active: payload.active as boolean })
          if (endpoint === 'browser-revoke') return engine!.revokeBrowserResource({ instanceId, commandId,
            resourceId: payload.resourceId as string, expectedRevision: payload.expectedRevision as number })
          if (endpoint === 'browser-resolve') return engine!.resolveBrowserOperation({ instanceId, commandId,
            resourceId: payload.resourceId as string, operationId: payload.operationId as string, reason: payload.reason as string })
          if (endpoint === 'browser-take') return engine!.takeBrowserResource({ instanceId, commandId,
            resourceId: payload.resourceId as string, workItemId: payload.workItemId as string, expectedRevision: payload.expectedRevision as number })
          if (endpoint === 'browser-return') return engine!.giveBackBrowserResource({ instanceId, commandId,
            resourceId: payload.resourceId as string, controlId: payload.controlId as string })
          if (endpoint === 'browser-control-view') return engine!.viewBrowserControl({ instanceId,
            resourceId: payload.resourceId as string, controlId: payload.controlId as string })
          if (endpoint === 'browser-reconcile-take') return engine!.reconcileBrowserTake({ instanceId,
            resourceId: payload.resourceId as string, controlId: payload.controlId as string })
        }
        if (endpoint.startsWith('memory-external-')) return externalMemory.dispatch(endpoint, payload)
        if (endpoint === 'memory-list') return engine!.listProductMemory({ instanceId,
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }),
          ...(payload.query === undefined ? {} : { query: payload.query as string }) })
        if (endpoint === 'memory-read') return engine!.getProductMemory({ instanceId, id: payload.id as string,
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.maxBytes === undefined ? {} : { maxBytes: payload.maxBytes as number }) })
        if (endpoint === 'memory-side-query') return engine!.queryProductMemorySide({ instanceId,
          target: payload.target as import('./product-memory.js').MemorySideTarget, query: payload.query as string,
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
        if (endpoint === 'memory-side-read') return engine!.readProductMemorySide({ instanceId,
          target: payload.target as import('./product-memory.js').MemorySideTarget, id: payload.id as string,
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.maxBytes === undefined ? {} : { maxBytes: payload.maxBytes as number }) })
        if (endpoint === 'memory-import-list') return engine!.listProductMemoryImports({ instanceId,
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
        if (endpoint === 'memory-import-preview') return engine!.previewProductMemoryImport({ instanceId,
          commandId, sourceName: payload.sourceName as string,
          data: decodeMemoryExportBase64(payload.dataBase64) })
        if (endpoint === 'memory-import-read') return engine!.getProductMemoryImport({ instanceId,
          batchId: payload.batchId as string })
        if (endpoint === 'memory-import-commit') return engine!.commitProductMemoryImport({ instanceId,
          commandId, batchId: payload.batchId as string,
          selections: payload.selections as Array<{ sourceId: string; scope: import('./product-memory.js').MemoryScope }> })
        if (endpoint === 'memory-import-cancel') return engine!.cancelProductMemoryImport({ instanceId,
          commandId, batchId: payload.batchId as string })
        if (endpoint === 'memory-import-retry') return engine!.retryProductMemoryImport({ instanceId,
          commandId, batchId: payload.batchId as string })
        if (endpoint === 'memory-save') return engine!.saveProductMemory({ instanceId, commandId,
          scope: payload.scope as import('./product-memory.js').MemoryScope, text: payload.text as string,
          ...(payload.expiresAt === undefined ? {} : { expiresAt: payload.expiresAt as number }) })
        if (endpoint === 'memory-correct') return engine!.correctProductMemory({ instanceId, commandId,
          id: payload.id as string, expectedRevision: payload.expectedRevision as number, text: payload.text as string,
          ...(payload.reason === undefined ? {} : { reason: payload.reason as string }),
          ...(payload.expiresAt === undefined ? {} : { expiresAt: payload.expiresAt as number | null }) })
        if (endpoint === 'memory-undo') return engine!.undoProductMemory({ instanceId, commandId,
          id: payload.id as string, expectedRevision: payload.expectedRevision as number })
        if (endpoint === 'memory-share') return engine!.shareProductMemory({ instanceId, commandId,
          id: payload.id as string, expectedRevision: payload.expectedRevision as number,
          main: payload.main as boolean, workItemIds: payload.workItemIds as string[],
          ...(payload.conversationIds !== undefined ? { conversationIds: payload.conversationIds as string[] } : {}) })
        if (endpoint === 'memory-forget') return engine!.forgetProductMemory({ instanceId, commandId,
          id: payload.id as string, expectedRevision: payload.expectedRevision as number })
        if (endpoint === 'memory-access-read') return engine!.getProductWorkMemoryAccess({ instanceId,
          workItemId: payload.workItemId as string })
        if (endpoint === 'memory-grant') return engine!.grantProductWorkMemory({ instanceId, commandId,
          workItemId: payload.workItemId as string, expectedRevision: payload.expectedRevision as number,
          enabled: payload.enabled as boolean })
        if (endpoint === 'memory-proposals') return engine!.listProductMemoryProposals({ instanceId })
        if (endpoint === 'memory-decide') return engine!.decideProductMemoryProposal({ instanceId, commandId,
          proposalId: payload.proposalId as string, approve: payload.approve as boolean })
        if (endpoint === 'proactive-rules') {
          const [configured, control, schedules] = await Promise.all([engine!.getProactiveRules(), engine!.getProactiveControl(),
            engine!.listSchedules({ instanceId }, 'all')])
          return { ...configured, control, sources: [
            ...schedules.items.filter(item => item.target.kind === 'proactive' && item.status !== 'cancelled')
              .map(item => ({ sourceInstanceId: 'schedule:' + item.ruleId, kind: 'schedule', label: item.title })),
            ...(feishuRuntime ? [{ sourceInstanceId: feishuRuntime.sourceBinding.sourceInstanceId, label: 'Feishu', kind: 'feishu' }] : []),
            ...(githubRuntime ? [{ sourceInstanceId: githubRuntime.sourceBinding.sourceInstanceId,
              label: `GitHub ${config.github!.owner}/${config.github!.repo}`, kind: 'github' }] : []),
          ] }
        }
        if (endpoint === 'proactive-control') return engine!.getProactiveControl()
        if (endpoint === 'proactive-list') {
          const runs = await engine!.listProactiveRuns()
          const before = payload.before
          const end = before === undefined ? runs.length : runs.findIndex(run => run.id === before)
          if (end < 0) throw new CoreError('INVALID_INPUT', 'Use a cursor from this Instance preparation index.')
          const start = Math.max(0, end - 50)
          return { items: await Promise.all(runs.slice(start, end).reverse().map(async run => {
            const work = await workRouter!.view(run)
            return { ...run, text: run.text.slice(0, 512), ...(work ? { work } : {}) }
          })),
            total: runs.length, ...(start ? { before: runs[start]!.id } : {}) }
        }
        if (endpoint === 'proactive-read') {
          const run = await engine!.getProactiveRun(payload.runId as string)
          if (!run) return null
          const work = await workRouter!.view(run, { detail: true })
          const incident = !client && run.incidentId && run.sourceInstanceId ? await engine!.getProactiveIncident(run.id) : undefined
          return { ...run, ...(work ? { work } : {}), ...(incident ? { incident } : {}) }
        }
        if (endpoint === 'proactive-artifact') return engine!.readProactiveArtifact(payload.runId as string,
          payload.path as string, payload.offset as number | undefined, payload.maxBytes as number | undefined)
        if (endpoint === 'proactive-work-artifact') return workRouter!.readArtifact(payload.runId as string,
          payload.path as string, payload.offset as number | undefined, payload.maxBytes as number | undefined)
        if (endpoint === 'proactive-save') {
          const rules = payload.rules as ProactiveRule[]
          const schedules = (await engine!.listSchedules({ instanceId }, 'all')).items
            .filter(item => item.target.kind === 'proactive' && item.status !== 'cancelled')
          if (!Array.isArray(rules) || rules.some(rule => {
            if (!rule) return true
            if (!rule.enabled) return false
            const source = rule.match?.sourceInstanceIds?.[0]
            const feishu = source === feishuRuntime?.sourceBinding.sourceInstanceId
            const github = source === githubRuntime?.sourceBinding.sourceInstanceId
            const scheduled = schedules.some(item => 'schedule:' + item.ruleId === source)
            return rule.match?.sourceInstanceIds?.length !== 1 || (!feishu && !github && !scheduled)
              || !Array.isArray(rule.match.actorKinds) || !Array.isArray(rule.match.addressing)
              || rule.match.actorKinds.some(kind => scheduled ? kind !== 'system' : feishu ? kind !== 'bot' : kind !== 'bot' && kind !== 'ci')
              || rule.match.addressing.includes('ambient')
              || rule.match.textPattern !== undefined && !/^[\p{L}\p{N} _:-]{1,128}$/u.test(rule.match.textPattern)
          })) {
            throw new CoreError('INVALID_CONFIG', 'Product preparations require an addressed configured source, bot/CI events and a bounded literal text match.')
          }
          const saved = await engine!.updateProactiveRules({ commandId, expectedRevision: payload.expectedRevision as number, rules })
          for (const owner of [engine, feishuEngine, githubEngine]) owner?.abortProactiveRuns({ ruleRevision: saved.revision })
          await workRouter!.stopInvalid('The standing proactive rule changed.')
          return saved
        }
        if (endpoint === 'proactive-pause') {
          const result = await engine!.setProactivePaused({ commandId, paused: payload.paused as boolean,
            ...(payload.expectedRevision === undefined ? {} : { expectedRevision: payload.expectedRevision as number }) })
          if (result.paused) for (const owner of [engine, feishuEngine, githubEngine]) owner?.abortProactiveRuns({ controlRevision: result.revision })
          if (result.paused) await workRouter!.stopInvalid('Proactive work was paused.')
          return result
        }
        if (endpoint === 'proactive-stop' || endpoint === 'proactive-approve') {
          const run = await engine!.getProactiveRun(payload.runId as string)
          if (!run && endpoint === 'proactive-approve') return engine!.approveProactiveRun({ commandId,
            runId: payload.runId as string, expectedRevision: payload.expectedRevision as number }, actorId)
          if (!run || !run.sourceInstanceId.startsWith('schedule:') && ![feishuRuntime?.sourceBinding.sourceInstanceId, githubRuntime?.sourceBinding.sourceInstanceId, 'product-desktop'].includes(run.sourceInstanceId)) {
            throw new CoreError('NOT_FOUND', 'This Host does not own the preparation.')
          }
          const owner = run.sourceInstanceId === feishuRuntime?.sourceBinding.sourceInstanceId ? feishuEngine
            : run.sourceInstanceId === githubRuntime?.sourceBinding.sourceInstanceId ? githubEngine : engine
          if (endpoint === 'proactive-approve') return owner!.approveProactiveRun({ commandId, runId: run.id,
            expectedRevision: payload.expectedRevision as number }, actorId)
          const stopped = await owner!.stopProactiveRun({ commandId, runId: run.id, reason: payload.reason as string })
          await workRouter!.stopInvalid('The preparation was stopped.')
          return stopped
        }
        if (endpoint.startsWith('resource-')) {
          if (!resourceManager) throw new CoreError('UNAVAILABLE', 'This DSH profile has no durable credential record service.')
          const manager = resourceManager
          if (endpoint === 'resource-list') return manager.list({ instanceId,
            ...(payload.after === undefined ? {} : { after: payload.after as string }),
            ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
          if (endpoint === 'resource-read') {
            const resource = await manager.get({ instanceId, resourceId: payload.resourceId as string })
            if (!resource) throw new CoreError('NOT_FOUND', 'The credential resource is unavailable.')
            return resource
          }
          if (endpoint === 'resource-create') return manager.create({ instanceId, commandId, label: payload.label as string,
            value: payload.value as string })
          if (endpoint === 'resource-rename') return manager.rename({ instanceId, commandId,
            resourceId: payload.resourceId as string, expectedRevision: payload.expectedRevision as number,
            label: payload.label as string })
          if (endpoint === 'resource-rotate') return manager.rotate({ instanceId, commandId,
            resourceId: payload.resourceId as string, expectedRevision: payload.expectedRevision as number,
            value: payload.value as string })
          if (endpoint === 'resource-rotation-read') {
            const result = await manager.rotationStatus({ instanceId, commandId })
            if (!result) throw new CoreError('NOT_FOUND', 'The credential rotation command is unavailable.')
            return result
          }
          if (endpoint === 'resource-delete') {
            const result = await manager.delete({ instanceId, commandId,
              resourceId: payload.resourceId as string, expectedRevision: payload.expectedRevision as number })
            await workRouter!.stopInvalid('A source credential was deleted.')
            return result
          }
          if (endpoint === 'resource-request') return manager.request({ instanceId, commandId,
            resourceId: payload.resourceId as string, scope: payload.scope as import('./resource-credentials.js').CredentialScope,
            purpose: payload.purpose as import('./resource-credentials.js').CredentialPurpose })
          if (endpoint === 'resource-request-list') return manager.listRequests({ instanceId,
            ...(payload.after === undefined ? {} : { after: payload.after as string }),
            ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
          if (endpoint === 'resource-request-read') {
            const request = await manager.getRequest({ instanceId, requestId: payload.requestId as string })
            if (!request) throw new CoreError('NOT_FOUND', 'The credential request is unavailable.')
            return request
          }
          if (endpoint === 'resource-cancel') return manager.cancel({ instanceId, commandId, requestId: payload.requestId as string })
          if (endpoint === 'resource-grant') return manager.grant({ instanceId, commandId,
            resourceId: payload.resourceId as string, expectedRevision: payload.expectedRevision as number,
            scope: payload.scope as import('./resource-credentials.js').CredentialScope,
            purposes: payload.purposes as import('./resource-credentials.js').CredentialPurpose[],
            ...(payload.requestId === undefined ? {} : { requestId: payload.requestId as string }) })
          if (endpoint === 'resource-revoke') {
            const result = await manager.revokeGrant({ instanceId, commandId,
              resourceId: payload.resourceId as string, grantId: payload.grantId as string,
              expectedRevision: payload.expectedRevision as number })
            await workRouter!.stopInvalid('A source credential grant was revoked.')
            return result
          }
          if (endpoint === 'resource-cleanup') return payload.resourceId === undefined
            ? { creations: await manager.resumeCreations(), rotations: await manager.resumeRotations(),
              deletions: await manager.resumeCleanup() }
            : manager.cleanupDeleted({ instanceId, resourceId: payload.resourceId as string })
          if (endpoint === 'resource-select-feishu') {
            if (!feishuRuntime || config.feishu?.api.appSecret) throw new CoreError('UNAVAILABLE', 'Managed Feishu credentials are not enabled for this source.')
            if (payload.resourceId !== null && typeof payload.resourceId !== 'string') throw new CoreError('INVALID_INPUT', 'Choose a credential resource or clear the selection.')
            if (payload.resourceId !== null && (await manager.get({ instanceId, resourceId: payload.resourceId }))?.status !== 'active') {
              throw new CoreError('RESOURCE_UNAVAILABLE', 'Select an active credential resource.')
            }
            if (feishuSelectionActive) throw new CoreError('RUNTIME_ACTIVE', 'Another Feishu resource selection is in progress.')
            feishuSelectionActive = true
            try {
              await feishuRuntime.stop()
              let selected: { resourceId: string | null }
              try {
                selected = await manager.selectFeishuCredential({ instanceId, sourceInstanceId: feishuRuntime.sourceBinding.sourceInstanceId,
                  commandId, resourceId: payload.resourceId })
                await workRouter!.stopInvalid('The Feishu source credential selection changed.', feishuRuntime.sourceBinding.sourceInstanceId)
              } catch (error) {
                await feishuRuntime.start().catch(() => { /* Restore the previous selection when the command was rejected. */ })
                throw error
              }
              await feishuRuntime.start().catch(() => { /* Health retains an unavailable or denied grant. */ })
              return { ...selected, sourceInstanceId: feishuRuntime.sourceBinding.sourceInstanceId, ...feishuRuntime.health() }
            } finally {
              feishuSelectionActive = false
              if (feishuRuntime.health().state === 'polling') sourceStarted(feishuEngine)
            }
          }
          if (endpoint === 'resource-select-github') {
            if (!githubRuntime || config.github?.transport) throw new CoreError('UNAVAILABLE', 'Managed GitHub credentials are not enabled for this source.')
            if (payload.resourceId !== null && typeof payload.resourceId !== 'string') throw new CoreError('INVALID_INPUT', 'Choose a credential resource or clear the selection.')
            if (payload.resourceId !== null && (await manager.get({ instanceId, resourceId: payload.resourceId }))?.status !== 'active') {
              throw new CoreError('RESOURCE_UNAVAILABLE', 'Select an active credential resource.')
            }
            if (githubSelectionActive) throw new CoreError('RUNTIME_ACTIVE', 'Another GitHub resource selection is in progress.')
            githubSelectionActive = true
            try {
              await githubRuntime.stop()
              let selected: { resourceId: string | null }
              try {
                selected = await manager.selectGitHubCredential({ instanceId, sourceInstanceId: githubRuntime.sourceBinding.sourceInstanceId,
                  commandId, resourceId: payload.resourceId })
                await workRouter!.stopInvalid('The GitHub source credential selection changed.', githubRuntime.sourceBinding.sourceInstanceId)
              } catch (error) {
                await githubRuntime.start().catch(() => {})
                throw error
              }
              await githubRuntime.start().catch(() => {})
              return { ...selected, sourceInstanceId: githubRuntime.sourceBinding.sourceInstanceId, ...githubRuntime.health() }
            } finally {
              githubSelectionActive = false
              if (githubRuntime.health().state === 'polling') sourceStarted(githubEngine)
            }
          }
        }
        if (endpoint.startsWith('mcp-')) {
          if (!mcpConfiguration) {
            if (endpoint === 'mcp-status') return { configured: false, state: 'unavailable', location: 'host', remote: 'unsupported' }
            throw new CoreError('UNAVAILABLE', 'No trusted Host MCP tool is configured.')
          }
          if (endpoint === 'mcp-status') {
            const current = await mcpConfiguration.get({ instanceId })
            selectedMcpTool!.resourceId = current.resourceId
            return current
          }
          const request = { instanceId, commandId, expectedRevision: payload.expectedRevision as number }
          if (endpoint === 'mcp-save') {
            const saved = await mcpConfiguration.save({ ...request, resourceId: payload.resourceId as string })
            selectedMcpTool!.resourceId = saved.resourceId
            return saved
          }
          if (endpoint === 'mcp-approve') return mcpConfiguration.approve({ ...request, approved: payload.approved as boolean })
          if (endpoint === 'mcp-connect') return mcpConfiguration.connect(request)
          if (endpoint === 'mcp-disconnect') return mcpConfiguration.disconnect(request)
          if (endpoint === 'mcp-retry') return mcpConfiguration.connect(request, true)
        }
        if (endpoint === 'schedule-list') return engine!.listSchedules({ instanceId })
        if (Object.hasOwn(goalFields, endpoint) || Object.hasOwn(reportFields, endpoint)) return engine!.dispatchGoal(endpoint, { ...payload, instanceId })
        if (endpoint === 'scheduled-task-list') return engine!.listSchedules({ instanceId }, 'task')
        if (endpoint === 'scheduled-task-read') return engine!.getSchedule({ instanceId, ruleId: payload.ruleId as string }, 'task')
        if (endpoint === 'scheduled-task-source-read') return engine!.getScheduleSource({ instanceId }, 'task')
        if (endpoint === 'scheduled-task-source-set') return engine!.setScheduleSource({ instanceId,
          commandId, enabled: payload.enabled as boolean,
          ...(payload.expectedRevision === undefined ? {} : { expectedRevision: payload.expectedRevision as number }) }, 'task')
        if (endpoint === 'scheduled-task-create') return engine!.createSchedule({ instanceId, commandId,
          title: payload.title as string, text: payload.text as string, timezone: payload.timezone as string,
          when: payload.when as import('./product-schedules.js').ScheduleWhen, target: { kind: 'main' } }, 'task')
        if (endpoint === 'scheduled-task-cancel') return engine!.cancelSchedule({ instanceId,
          commandId, ruleId: payload.ruleId as string }, 'task')
        if (endpoint === 'supervision') return readSupervision(payload.ticketId as string | undefined)
        if (endpoint === 'supervision-inspect') {
          if (payload.restart !== undefined && payload.restart !== true) throw new CoreError('INVALID_INPUT', 'Restarting an inspection requires an explicit true value.')
          return supervision!.inspect(payload.restart === true)
        }
        if (endpoint === 'supervision-decide') return engine!.decideSupervisorProposal({ instanceId,
          commandId: commandId, proposalId: payload.proposalId as string, decision: payload.decision as 'approve' | 'reject',
          fingerprint: payload.fingerprint as string,
          ...(payload.reason === undefined ? {} : { reason: payload.reason as string }) })
        if (endpoint === 'schedule-source-read') return engine!.getScheduleSource({ instanceId })
        if (endpoint === 'schedule-source-set') return engine!.setScheduleSource({ instanceId,
          commandId: payload.commandId as string, enabled: payload.enabled as boolean,
          ...(payload.expectedRevision === undefined ? {} : { expectedRevision: payload.expectedRevision as number }) })
        if (endpoint === 'schedule-read') return engine!.getSchedule({ instanceId, ruleId: payload.ruleId as string })
        if (endpoint === 'schedule-create') return engine!.createSchedule({ instanceId, commandId: payload.commandId as string,
          title: payload.title as string, text: payload.text as string, timezone: payload.timezone as string,
          when: payload.when as import('./product-schedules.js').ScheduleWhen,
          target: payload.target as import('./product-schedules.js').ScheduleTarget })
        if (endpoint === 'schedule-cancel') return engine!.cancelSchedule({ instanceId,
          commandId: payload.commandId as string, ruleId: payload.ruleId as string })
        if (endpoint === 'feishu-status' || endpoint === 'feishu-start' || endpoint === 'feishu-stop') {
          if (feishuSelectionActive && endpoint !== 'feishu-status') throw new CoreError('RUNTIME_ACTIVE', 'The Feishu resource selection is in progress.')
          if (feishuLegacyConflict) {
            if (endpoint === 'feishu-status') return { configured: true, credentialMode: 'legacy',
              sourceInstanceId: feishuRuntime!.sourceBinding.sourceInstanceId, state: 'failed', passes: 0, lastError: 'INVALID_CONFIG' }
            if (endpoint === 'feishu-start') throw new CoreError('INVALID_CONFIG', 'Remove the legacy Feishu secret before using a selected resource.')
          }
          if (!feishuRuntime) {
            if (endpoint === 'feishu-status') return config.feishuConfigurationError
              ? { configured: false, state: 'failed', lastError: config.feishuConfigurationError }
              : { configured: false, state: 'unavailable' }
            if (config.feishuConfigurationError) throw new CoreError('INVALID_CONFIG', 'The Feishu source configuration is incomplete.')
            throw new CoreError('UNAVAILABLE', 'No Feishu source is configured for this product Host.')
          }
          if (endpoint === 'feishu-start' && !['setup', 'polling'].includes(feishuRuntime.health().state)) {
            await abortProactiveSource(feishuRuntime.sourceBinding.sourceInstanceId)
            await feishuRuntime.stop()
            await feishuRuntime.start()
            sourceStarted(feishuEngine)
          }
          if (endpoint === 'feishu-stop') {
            await abortProactiveSource(feishuRuntime.sourceBinding.sourceInstanceId)
            await feishuEngine?.discardProactiveCandidates()
            await feishuRuntime.stop()
            await workRouter!.stopInvalid('The Feishu source was stopped.', feishuRuntime.sourceBinding.sourceInstanceId)
          }
          return { configured: true, sourceInstanceId: feishuRuntime.sourceBinding.sourceInstanceId,
            credentialMode: config.feishu!.api.appSecret ? 'legacy' : 'managed',
            ...(config.feishu!.api.appSecret ? {} : { resourceId: await resourceManager?.selectedFeishuCredential(feishuRuntime.sourceBinding.sourceInstanceId) ?? null }),
            ...feishuRuntime.health() }
        }
        if (endpoint === 'github-status' || endpoint === 'github-start' || endpoint === 'github-stop') {
          if (!githubRuntime) {
            if (endpoint === 'github-status') return config.githubConfigurationError
              ? { configured: false, state: 'failed', lastError: config.githubConfigurationError }
              : { configured: false, state: 'idle' }
            throw new CoreError('UNAVAILABLE', 'Configure a trusted GitHub repository before starting its source.')
          }
          if (githubSelectionActive && endpoint !== 'github-status') throw new CoreError('RUNTIME_ACTIVE', 'The GitHub resource selection is in progress.')
          if (endpoint === 'github-start' && !['setup', 'polling'].includes(githubRuntime.health().state)) {
            await githubRuntime.stop()
            await githubRuntime.start()
            sourceStarted(githubEngine)
          }
          if (endpoint === 'github-stop') {
            await abortProactiveSource(githubRuntime.sourceBinding.sourceInstanceId)
            await githubRuntime.stop()
            await abortProactiveSource(githubRuntime.sourceBinding.sourceInstanceId)
            await githubEngine?.discardProactiveCandidates()
            await workRouter!.stopInvalid('The GitHub source was stopped.', githubRuntime.sourceBinding.sourceInstanceId)
          }
          return { configured: true, sourceInstanceId: githubRuntime.sourceBinding.sourceInstanceId,
            credentialMode: config.github?.transport ? 'trusted' : 'managed',
            ...(config.github?.transport ? {} : { resourceId: await resourceManager?.selectedGitHubCredential(githubRuntime.sourceBinding.sourceInstanceId) ?? null }),
            ...githubRuntime.health() }
        }
        if (endpoint === 'history') {
          if (payload.after !== undefined && payload.before !== undefined) throw new CoreError('INVALID_INPUT', 'Main history accepts one direction cursor.')
          const address = { instanceId, ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }) }
          if (payload.commandId !== undefined) {
            if (payload.after !== undefined || payload.before !== undefined || payload.limit !== undefined) {
              throw new CoreError('INVALID_INPUT', 'A Main input receipt is independent of history pagination.')
            }
            const receipt = await engine!.getMainInputReceipt({ ...address, commandId, ...(client ? { clientId: client.id } : {}) }, authorizeInput)
            return { instanceId, conversationId: address.conversationId ?? 'main', commandId: payload.commandId, receipt }
          }
          // Paired phones use the link registry and receive no personal navigation metadata.
          const authorizePhoneHistory = client?.id.startsWith('phone:') ? authorizeMainAccess : undefined
          const conversation = authorizePhoneHistory ? undefined : await engine!.mainConversationMetadata(address, client?.id)
          const page = payload.after !== undefined ? await engine!.getMainConversation({ ...address, after: payload.after as number,
            ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) }, !client)
            : await engine!.getRecentMainConversation({ ...address,
            ...(payload.before === undefined ? {} : { before: payload.before as number }),
            ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) }, !client)
          if (authorizePhoneHistory) {
            await extensionStorage.transaction(instanceId, authorizePhoneHistory)
            restrictLocalQuestions(page.works.map(work => work.control))
            return page
          }
          if (page.works.some(work => work.control?.attention)) {
            await storage.transaction(instanceId, tx => projectQuestionAccess(tx, page.works.map(work => work.control), actorId, client))
          }
          const rules = await engine!.getProactiveRules()
          const current = new Map(rules.rules.filter(rule => rule.enabled && rule.communication === 'notify').map(rule => [rule.id, rule]))
          const runs = current.size ? await engine!.getRecentProactiveNotices(page.mainId) : []
          const inputScope = createHash('sha256').update(JSON.stringify([instanceId, actorId, client?.id, page.mainId])).digest('hex')
          return { ...page, conversation, inputScope, mainSessionMode: await sessions.mainSessionMode(page.mainSessionId),
            preparations: runs.filter(run => run.state === 'prepared' && run.ruleRevision === rules.revision
            && current.has(run.ruleId)).map(run => ({ id: run.id, ruleId: run.ruleId,
              sourceInstanceId: run.sourceInstanceId, eventId: run.eventId, summary: run.summary, createdAt: run.createdAt })) }
        }
        if (endpoint === 'execution-options') return executionOptions()
        if (endpoint === 'execution-policy-save') return engine!.updateExecutionPolicy({
          commandId: payload.commandId as string, expectedRevision: payload.expectedRevision as number,
          policy: payload.policy as import('./execution-target.js').ExecutionPolicyConfig })
        if (endpoint === 'remote-environment-pair') {
          if (!remoteSecrets) throw new CoreError('UNAVAILABLE', 'Remote device pairing requires the DSH credential record service.')
          identifier(payload.commandId, 'commandId')
          const commandKey = `product-remote-environment-command:${payload.commandId as string}`
          if (activePairCommands.has(commandKey)) {
            throw new CoreError('PAIRING_PENDING', 'The device pairing command is still running.')
          }
          activePairCommands.add(commandKey)
          try {
          const environmentId = payload.environmentId as string
          identifier(environmentId, 'environmentId')
          const label = typeof payload.label === 'string' ? payload.label.trim() : ''
          if (!label || Buffer.byteLength(label) > 128) throw new CoreError('INVALID_INPUT', 'A remote Environment needs a bounded label.')
          const permissions = payload.permissions as import('./remote-environment.js').RemoteEnvironmentPermission[]
          const fingerprint = createHash('sha256').update(canonicalJson(['product-remote-pair-v1', instanceId, actorId,
            environmentId, label, payload.endpoint, payload.expectedDeviceId, payload.expectedDeviceKey, permissions])).digest('hex')
          const credentialReference = remoteSecrets.referenceFor(instanceId, payload.commandId as string)
          const prior = await storage.transaction(instanceId, tx => tx.get<{ fingerprint: string; status: string;
            environmentId?: string; label?: string; pairedAt?: number; credentialReference?: string }>(
            'product-remote-environment-command', commandKey))
          if (prior) {
            if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The device pairing command changed its input.')
            if (prior.status === 'pending') {
              await storage.transaction(instanceId, tx => tx.replace('product-remote-environment-command', commandKey,
                { ...prior, status: 'unknown', credentialReference: prior.credentialReference ?? credentialReference }))
              throw new CoreError('PAIRING_UNKNOWN', 'The device pairing result is unknown. Inspect the device before issuing a new pairing.')
            }
            const current = prior.environmentId ? remoteEnvironments.get(prior.environmentId) : undefined
            if (prior.status === 'completed' && current && !current.environment.revoked && prior.label
              && prior.environmentId === environmentId && prior.pairedAt === current.pairedAt
              && (prior.credentialReference ?? credentialReference) === current.credentialReference) {
              return { id: environmentId, label: prior.label, pairedAt: prior.pairedAt, kind: 'remote',
                deviceId: current.environment.deviceId, deviceIncarnation: current.environment.deviceIncarnation,
                root: current.environment.config.root, permissions: [...current.environment.config.permissions] }
            }
            if (prior.status === 'unknown') throw new CoreError('PAIRING_UNKNOWN', 'The device pairing result is unknown. Inspect the device before issuing a new pairing.')
            if (prior.status === 'abandoned') throw new CoreError('PAIRING_STALE', 'This pairing command was abandoned.')
            if (prior.status === 'completed') throw new CoreError('PAIRING_STALE', 'This pairing command was already applied and the device was removed.')
          }
          if (remoteEnvironments.has(environmentId) || environments.some(environment => environment.config.id === environmentId)) {
            throw new CoreError('IDENTITY_CONFLICT', 'This Environment ID is already in use.')
          }
          await storage.transaction(instanceId, async tx => {
            if (await tx.get('product-remote-environment-command', commandKey)) {
              throw new CoreError('PAIRING_UNKNOWN', 'The device pairing result is unknown.')
            }
            await tx.insert('product-remote-environment-command', commandKey,
              { fingerprint, status: 'pending', operation: 'pair', credentialReference })
          })
          let environment: RemoteEnvironment
          try {
            environment = await RemoteEnvironment.pair({ id: environmentId, instanceId, allowedActorIds: [actorId], permissions,
              endpoint: payload.endpoint as string, pairingCode: payload.pairingCode as string,
              expectedDeviceId: payload.expectedDeviceId as string, expectedDeviceKey: payload.expectedDeviceKey as string })
          } catch (error) {
            const known = error instanceof CoreError && ['PAIRING_DENIED', 'GRANT_DENIED', 'DEVICE_IDENTITY_MISMATCH', 'INVALID_CONFIG'].includes(error.code)
            await storage.transaction(instanceId, tx => known ? tx.remove('product-remote-environment-command', commandKey)
              : tx.replace('product-remote-environment-command', commandKey,
                { fingerprint, status: 'unknown', operation: 'pair', credentialReference })).catch(() => {})
            if (known) await remoteSecrets.ensureRemoved(credentialReference).catch(() => {})
            throw error
          }
          const pairedAt = Date.now()
          try {
            await remoteSecrets.create(credentialReference, environment.snapshot().hostExchangePrivate)
            await storage.transaction(instanceId, async tx => {
              const pending = await tx.get<{ fingerprint: string; status: string }>('product-remote-environment-command', commandKey)
              if (pending?.fingerprint !== fingerprint || pending.status !== 'pending') {
                throw new CoreError('PAIRING_STALE', 'This pairing command is no longer pending.')
              }
              if (await tx.get('product-remote-environment', environmentId)) throw new CoreError('IDENTITY_CONFLICT', 'This Environment ID is already in use.')
              await tx.insert('product-remote-environment', environmentId,
                { label, pairedAt, state: environment.persistedSnapshot(credentialReference) })
              await tx.replace('product-remote-environment-command', commandKey,
                { fingerprint, status: 'completed', operation: 'pair', environmentId, label, pairedAt, credentialReference })
            })
          } catch (error) {
            await environment.close()
            const abandoned = await storage.transaction(instanceId, async tx => {
              const current = await tx.get<{ status: string }>('product-remote-environment-command', commandKey)
              if (current?.status === 'pending') await tx.replace('product-remote-environment-command', commandKey,
                { fingerprint, status: 'unknown', operation: 'pair', credentialReference, environmentId, label, pairedAt })
              return current?.status === 'abandoned'
            }).catch(() => false)
            if (abandoned) {
              try { await remoteSecrets.ensureRemoved(credentialReference) }
              catch {
                await storage.transaction(instanceId, async tx => {
                  const current = await tx.get<{ status: string }>('product-remote-environment-command', commandKey)
                  if (current?.status === 'abandoned') await tx.replace('product-remote-environment-command', commandKey,
                    { fingerprint, status: 'abandoned', operation: 'pair', credentialReference, cleanupPending: true })
                }).catch(() => {})
              }
            }
            throw error
          }
          remoteEnvironments.set(environmentId, { environment, label, pairedAt, credentialReference })
          environments.push(environment)
          engine!.registerExecutionEnvironment(environment)
          return { id: environmentId, label, pairedAt, kind: 'remote', deviceId: environment.deviceId, deviceIncarnation: environment.deviceIncarnation,
            root: environment.config.root, permissions: [...environment.config.permissions] }
          } finally {
            activePairCommands.delete(commandKey)
          }
        }
        if (endpoint === 'remote-environment-pair-read') {
          identifier(payload.commandId, 'commandId')
          const commandKey = `product-remote-environment-command:${payload.commandId as string}`
          const record = await storage.transaction(instanceId, tx => tx.get<{ status: string; operation?: string;
            environmentId?: string; pairedAt?: number; credentialReference?: string; cleanupPending?: boolean }>('product-remote-environment-command', commandKey))
          if (!record || record.operation !== undefined && record.operation !== 'pair') {
            throw new CoreError('NOT_FOUND', 'This pairing command is unavailable.')
          }
          const saved = record.environmentId ? await storage.transaction(instanceId, tx => tx.get<{
            pairedAt: number; state: { hostExchangePrivateReference: string }
          }>('product-remote-environment', record.environmentId!)) : undefined
          const recoverable = saved && saved.pairedAt === record.pairedAt
            && saved.state.hostExchangePrivateReference === (record.credentialReference ?? remoteSecrets?.referenceFor(instanceId, payload.commandId as string))
          return { commandId: payload.commandId, status: record.status, active: activePairCommands.has(commandKey),
            canAbandon: !activePairCommands.has(commandKey) && !saved && ['pending', 'unknown'].includes(record.status),
            ...(recoverable ? { recoverable: true } : {}),
            ...(record.environmentId ? { environmentId: record.environmentId } : {}),
            ...(record.cleanupPending ? { cleanupPending: true } : {}) }
        }
        if (endpoint === 'remote-environment-pair-abandon') {
          if (!remoteSecrets) throw new CoreError('UNAVAILABLE', 'Remote device pairing requires the DSH credential record service.')
          identifier(payload.commandId, 'commandId')
          const commandKey = `product-remote-environment-command:${payload.commandId as string}`
          if (activePairCommands.has(commandKey)) {
            throw new CoreError('PAIRING_PENDING', 'The device pairing command is still running.')
          }
          const record = await storage.transaction(instanceId, tx => tx.get<{ fingerprint: string; status: string;
            operation?: string; environmentId?: string; credentialReference?: string; cleanupPending?: boolean }>(
            'product-remote-environment-command', commandKey))
          if (!record || record.operation !== undefined && record.operation !== 'pair') {
            throw new CoreError('NOT_FOUND', 'This pairing command is unavailable.')
          }
          if (record.status === 'completed') throw new CoreError('PAIRING_STALE', 'A completed pairing cannot be abandoned here.')
          if (record.environmentId && await storage.transaction(instanceId, tx =>
            tx.get('product-remote-environment', record.environmentId!))) {
            throw new CoreError('PAIRING_STALE', 'A saved device exists for this pairing command. Restart the Host before changing it.')
          }
          if (record.status === 'abandoned' && !record.cleanupPending) return { commandId: payload.commandId, abandoned: true }
          const credentialReference = record.credentialReference
            ?? remoteSecrets.referenceFor(instanceId, payload.commandId as string)
          await storage.transaction(instanceId, tx => tx.replace('product-remote-environment-command', commandKey,
            { ...record, status: 'abandoned', operation: 'pair', credentialReference, cleanupPending: true }))
          let cleaned = true
          try { await remoteSecrets.ensureRemoved(credentialReference) }
          catch {
            cleaned = false
            await storage.transaction(instanceId, tx => tx.replace('product-remote-environment-command', commandKey,
              { ...record, status: 'abandoned', operation: 'pair', credentialReference, cleanupPending: true }))
          }
          if (cleaned) {
            await storage.transaction(instanceId, tx => tx.replace('product-remote-environment-command', commandKey,
              { ...record, status: 'abandoned', operation: 'pair', credentialReference, cleanupPending: false }))
          }
          return { commandId: payload.commandId, abandoned: true, ...(cleaned ? {} : { secretCleanupPending: true }) }
        }
        if (endpoint === 'remote-environment-revoke') {
          if (!remoteSecrets) throw new CoreError('UNAVAILABLE', 'Remote device revocation requires the DSH credential record service.')
          identifier(payload.commandId, 'commandId')
          const environmentId = payload.environmentId as string
          identifier(environmentId, 'environmentId')
          const commandKey = `product-remote-environment-command:${payload.commandId as string}`
          if (activeRevokeCommands.has(commandKey)) {
            throw new CoreError('REVOKE_PENDING', 'The device revocation command is still running.')
          }
          activeRevokeCommands.add(commandKey)
          try {
          const fingerprint = createHash('sha256').update(canonicalJson(['product-remote-revoke-v1', instanceId, environmentId])).digest('hex')
          const prior = await storage.transaction(instanceId, tx => tx.get<{ fingerprint: string; status: string;
            operation?: string; deviceConfirmed?: boolean; reason?: string; credentialReference?: string; cleanupPending?: boolean }>(
            'product-remote-environment-command', commandKey))
          if (prior) {
            if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'The device revoke command changed its target.')
            if (prior.operation !== undefined && prior.operation !== 'revoke') {
              throw new CoreError('IDENTITY_CONFLICT', 'This command belongs to another device operation.')
            }
            if (prior.status === 'completed') {
              let cleanupPending = prior.cleanupPending === true
              if (prior.credentialReference) {
                try {
                  await remoteSecrets.ensureRemoved(prior.credentialReference)
                  cleanupPending = false
                  await storage.transaction(instanceId, tx => tx.replace('product-remote-environment-command', commandKey,
                    { ...prior, cleanupPending: false }))
                } catch { cleanupPending = true }
              }
              return { environmentId, revoked: true, deviceConfirmed: prior.deviceConfirmed === true,
                ...(prior.reason ? { reason: prior.reason } : {}), ...(cleanupPending ? { secretCleanupPending: true } : {}) }
            }
          }
          const current = remoteEnvironments.get(environmentId)
          if (!current) throw new CoreError('NOT_FOUND', 'The remote Environment is not paired in this Host.')
          current.environment.beginRevocation()
          await storage.transaction(instanceId, async tx => {
            await revokeWorkerNodesIn(tx, environmentId, current.pairedAt)
            const value = { fingerprint, status: 'pending', operation: 'revoke', environmentId,
              credentialReference: current.credentialReference }
            if (!await tx.replace('product-remote-environment-command', commandKey, value)) {
              await tx.insert('product-remote-environment-command', commandKey, value)
            }
          })
          engine!.stopRetiredWorkerNodes()
          let deviceConfirmed = true
          let reason: string | undefined
          if (prior?.status === 'pending') {
            deviceConfirmed = false
            reason = 'DEVICE_REVOKE_UNKNOWN'
          } else {
            try { await current.environment.revoke() }
            catch (error) {
              deviceConfirmed = false
              reason = error instanceof CoreError ? error.code : 'DEVICE_REVOKE_UNKNOWN'
            }
          }
          await storage.transaction(instanceId, async tx => {
            await tx.remove('product-remote-environment', environmentId)
            const value = { fingerprint, status: 'completed', operation: 'revoke', deviceConfirmed,
              ...(reason ? { reason } : {}), environmentId,
              credentialReference: current.credentialReference }
            if (!await tx.replace('product-remote-environment-command', commandKey, value)) {
              await tx.insert('product-remote-environment-command', commandKey, value)
            }
          })
          await current.environment.close()
          remoteEnvironments.delete(environmentId)
          const index = environments.indexOf(current.environment)
          if (index >= 0) environments.splice(index, 1)
          engine!.unregisterExecutionEnvironment(environmentId)
          let secretCleanupPending = false
          try { await remoteSecrets.ensureRemoved(current.credentialReference) }
          catch { secretCleanupPending = true }
          if (secretCleanupPending) {
            await storage.transaction(instanceId, tx => tx.replace('product-remote-environment-command', commandKey,
              { fingerprint, status: 'completed', operation: 'revoke', deviceConfirmed, ...(reason ? { reason } : {}), environmentId,
                credentialReference: current.credentialReference, cleanupPending: true }))
          }
          return { environmentId, revoked: true, deviceConfirmed, ...(reason ? { reason } : {}),
            ...(secretCleanupPending ? { secretCleanupPending: true } : {}) }
          } finally {
            activeRevokeCommands.delete(commandKey)
          }
        }
        if (endpoint === 'directory-options') {
          const current = await engine!.getInstanceDirectory({ instanceId }).catch(error => {
            if (error instanceof CoreError && error.code === 'DELEGATION_UNAVAILABLE') return null
            throw error
          })
          return { default: current, picker: picker()?.kind ?? null,
            directories: environments.filter(environment => environment.kind === 'local').map(environment => ({ id: environment.config.id, root: environment.config.root,
              title: basename(environment.config.root) || environment.config.root })) }
        }
        if (endpoint === 'directory-pick') {
          const native = picker()
          if (native?.kind !== 'native' || !native.pick) throw new CoreError('UNAVAILABLE', 'This Host has no native folder picker.')
          return await native.pick(AbortSignal.timeout(120_000)) ?? null
        }
        if (endpoint === 'directory-list') {
          const browse = picker()
          if (browse?.kind !== 'browse' || !browse.list) throw new CoreError('UNAVAILABLE', 'This Host cannot browse directories.')
          if (payload.path !== undefined && (typeof payload.path !== 'string' || payload.path.length > 2048)) {
            throw new CoreError('INVALID_INPUT', 'Choose a bounded directory path to browse.')
          }
          return browse.list(payload.path as string | undefined, AbortSignal.timeout(30_000))
        }
        if (endpoint === 'directory-register') {
          identifier(payload.commandId, 'commandId')
          const root = await directoryRoot(payload.path)
          const id = directoryId(root)
          let environment = environments.find(item => item.config.id === id)
          if (environment && environment.kind !== 'local') throw new CoreError('IDENTITY_CONFLICT', 'A remote Environment already owns this identity.')
          if (environment && environment.config.root !== root) throw new CoreError('ENVIRONMENT_CHANGED', 'Directory identity changed.')
          const opened = environment ? undefined : await openDirectory(root)
          try {
            environment = environment ?? opened!
            if (!environment.probe) throw new CoreError('INVALID_CONFIG', 'The local Environment cannot verify its directory.')
            await environment.probe({ instanceId, actorId })
            const record = await engine!.addWorkDirectory({ instanceId, commandId: payload.commandId as string, environment })
            if (opened) environments.push(opened)
            return record
          } catch (error) { await opened?.close(); throw error }
        }
        if (endpoint === 'directory-default-save') {
          const directory = await engine!.setInstanceDirectory({ instanceId,
            commandId: payload.commandId as string, expectedRevision: payload.expectedRevision as number,
            environmentId: payload.environmentId as string })
          await terminals.revalidate()
          return directory
        }
        if (endpoint === 'attachment-upload' || endpoint === 'attachment-read' || endpoint === 'attachment-revoke') {
          if (!attachments) throw new CoreError('UNAVAILABLE', 'The public DSH attachment service is not mounted in this profile.')
          if (endpoint === 'attachment-upload') return attachments.upload({ instanceId, actorId,
            commandId: payload.commandId as string, environmentId: payload.environmentId as string,
            kind: payload.kind as 'file' | 'image', name: payload.name as string,
            ...(payload.mediaType === undefined ? {} : { mediaType: payload.mediaType as string }), data: payload.data as string })
          if (endpoint === 'attachment-read') return attachments.read({ instanceId, actorId, id: payload.id as string,
            ...(payload.offset === undefined ? {} : { offset: payload.offset as number }),
            ...(payload.maxBytes === undefined ? {} : { maxBytes: payload.maxBytes as number }) })
          return attachments.revoke({ instanceId, actorId, id: payload.id as string })
        }
        if (endpoint === 'artifact-read') {
          const work = await engine!.getMainWorkCard({ instanceId, workItemId: payload.workItemId as string,
            ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }) })
          const artifact = work.outcome?.artifacts.find(item => item.path === payload.path)
          if (!artifact?.reference) throw new CoreError('NOT_FOUND', 'This work has no authorized artifact at that path.')
          const reference = artifact.reference
          assertReferenceShape(reference)
          if (reference.environmentId !== (work.executionLocation?.id ?? work.brief.environmentId)) {
            throw new CoreError('REFERENCE_STALE', 'The artifact belongs to another work Environment.')
          }
          const owner = environments.find(environment => environment.config.id === reference.environmentId)
            ?? engine!.worktrees.registered(reference.environmentId)
          if (!owner) throw new CoreError('ENVIRONMENT_DENIED', 'This artifact belongs to an unavailable work directory.')
          const bound = await owner.prepare({ instanceId, actorId })
          if (!bound.readProductAsset) throw new CoreError('ENVIRONMENT_UNSUPPORTED', 'This Environment cannot download the reported artifact.')
          return bound.readProductAsset(reference, {
            ...(payload.offset === undefined ? {} : { offset: payload.offset as number }),
            ...(payload.maxBytes === undefined ? {} : { maxBytes: payload.maxBytes as number }) })
        }
        if (endpoint === 'send' && payload.conversationId !== undefined && payload.conversationId !== 'main') {
          await engine!.mainConversationMetadata({ instanceId, conversationId: payload.conversationId as string }, client?.id)
        }
        if (endpoint === 'send') {
          if (payload.waitFor !== undefined && payload.waitFor !== 'accepted' && payload.waitFor !== 'reply') {
            throw new CoreError('INVALID_INPUT', 'Choose accepted or reply for the Main send response.')
          }
          const input = { instanceId,
            ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }), commandId, text: payload.text as string,
            ...(payload.mode === undefined ? {} : { mode: payload.mode as 'queue' | 'steer' | 'correct' }),
            ...(payload.replyTo === undefined ? {} : { replyTo: payload.replyTo as string }),
            ...(payload.work === undefined ? {} : { work: payload.work as NonNullable<import('./main-conversation.js').MainSend['work']> }),
            ...(payload.environmentId === undefined ? {} : { environmentId: payload.environmentId as string }),
            ...(payload.expectedPairedAt === undefined ? {} : { expectedPairedAt: payload.expectedPairedAt as number }),
            ...(payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId as string }),
            ...(payload.projectId === undefined ? {} : { projectId: payload.projectId as string }),
            ...(payload.target === undefined ? {} : { target: payload.target as import('./execution-target.js').ExecutionTarget }),
            ...(payload.attachments === undefined ? {} : { attachments: payload.attachments as string[] }),
            ...(payload.workerProfiles === undefined ? {} : { workerProfiles: payload.workerProfiles as import('./worker-profiles.js').WorkerSelections }),
            ...(payload.workerNode === undefined ? {} : { workerNode: payload.workerNode as import('./work-plan-options.js').WorkerNodeTarget }),
            ...(payload.template === undefined ? {} : { template: payload.template as import('./work-templates.js').TemplateSelection }),
            ...(payload.delivery === undefined ? {} : { delivery: payload.delivery as NonNullable<import('./work-plan-options.js').WorkPlanOptions['delivery']> }),
            ...(payload.isolation === undefined ? {} : { isolation: payload.isolation as NonNullable<import('./work-plan-options.js').WorkPlanOptions['isolation']> }),
            ...(client ? { clientId: client.id } : {}) }
          if (payload.waitFor === 'accepted') {
            const receipt = await engine!.queueMainMessage(input, authorizeInput)
            return { ...receipt, commandId: payload.commandId }
          }
          return engine!.sendMainMessage(input, authorizeInput)
        }
        if (endpoint === 'stop-main') return engine!.stopMainTurn({ instanceId, commandId, messageId: payload.messageId as string,
          ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }) }, authorizeInput)
        if (endpoint === 'work-control-read' || endpoint === 'work-control-command') {
          return engine!.workControl(endpoint, payload, client)
        }
        if (endpoint === 'delivery-review' || endpoint === 'delivery-review-check') {
          const options: DeliveryReviewOptions = { engine: engine!, storage, actorId, client,
            sources: [githubRuntime?.sourceBinding, feishuRuntime?.sourceBinding],
            feishuMaxTextChars: config.feishu?.maxTextChars,
            authorizeSource: async (tx, provider, sourceInstanceId) => {
              if (tx.instanceId !== instanceId) return
              const vault = resourceManager && records ? new ProductCredentialVault(records) : undefined
              if (provider === 'github') {
                if (githubSelectionActive || !githubDelivery || !config.github || sourceInstanceId !== githubRuntime?.sourceBinding.sourceInstanceId) return
                const { owner, repo } = config.github
                return deliverySourceGrant(tx, sourceInstanceId, { provider, owner, repo, purpose: 'outbound' }, connectors, vault)
              }
              if (feishuSelectionActive || feishuLegacyConflict || !config.feishu || sourceInstanceId !== feishuRuntime?.sourceBinding.sourceInstanceId) return
              const { api, tenantKey } = config.feishu
              return deliverySourceGrant(tx, sourceInstanceId, api.appSecret ? 'legacy-feishu'
                : { provider, appId: api.appId, tenantKey, purpose: 'outbound' }, connectors, vault)
            },
            authorizeIm: (tx, threadId, eventId) => imMain?.authorizedIn(tx, threadId, eventId) ?? Promise.resolve(false) }
          return endpoint === 'delivery-review' ? readDeliveryReview(options, payload as unknown as DeliveryReviewRequest)
            : checkDeliveryReceipt(options, payload as unknown as DeliveryReviewCommand)
        }
        if (Object.hasOwn(preparationReviewFields, endpoint)) {
          return dispatchPreparationReview(endpoint, payload, { instanceId, actorId, storage, proactive, sourceOwner,
            workRouter: workRouter!, sessions, prices: config.usagePrices, client,
            commands: {
              approve: (sourceId, command, ownerId, guard) => sourceOwner(sourceId)!.approveProactiveRun(command, ownerId, guard),
              stop: (sourceId, command, guard) => sourceOwner(sourceId)!.stopProactiveRun(command, guard),
            } })
        }
        if (endpoint === 'result-preview') {
          return dispatchResultPreview(endpoint, payload, { instanceId, storage, client, access: engine!.resultAccess(client?.id),
            readAsset: async (reference, options, signal) => {
              assertReferenceShape(reference)
              const owner = environments.find(environment => environment.config.id === reference.environmentId)
              if (!owner) throw new CoreError('ENVIRONMENT_DENIED', 'This artifact belongs to an unavailable work directory.')
              const bound = await owner.prepare({ instanceId, actorId })
              if (!bound.readProductAsset) throw new CoreError('ENVIRONMENT_UNSUPPORTED', 'This Environment cannot download the reported artifact.')
              return bound.readProductAsset(reference, options, signal)
            } })
        }
        if (endpoint === 'work-review') {
          return engine!.confirmResult(payload as unknown as Parameters<Engine['confirmResult']>[0], client?.id)
        }
        if (endpoint === 'work-adjustment' || endpoint === 'work-adjustment-receipt') {
          return engine!.adjustResult(payload as unknown as Parameters<Engine['adjustResult']>[0], endpoint === 'work-adjustment', client?.id)
        }
        if (endpoint === 'work-detail') {
          if (client && (client.revokedAt !== undefined || !client.grants.some(grant => grant.instanceId === instanceId
            && grant.capabilities.includes('read')))) throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'This client cannot read work details.')
          return engine!.getMainWorkDetail(payload as unknown as Parameters<Engine['getMainWorkDetail']>[0], client?.id)
        }
        if (endpoint === 'runtime-health') return runtimeHealth!.read(payload as unknown as HealthRequest, client?.id)
        if (endpoint === 'return-summary') {
          // Local windows can open the overview before any gateway event subscriber exists.
          if (payload.snapshot === undefined) await clients.reconcile(engine!)
          return engine!.returnSummary(payload as unknown as Parameters<Engine['returnSummary']>[0], client?.id)
        }
        if (endpoint === 'activity-cursor') {
          return engine!.activityCursor(payload as unknown as Parameters<Engine['activityCursor']>[0], client?.id)
        }
        if (endpoint === 'work-history') {
          return engine!.workHistory(payload as unknown as Parameters<Engine['workHistory']>[0], client?.id)
        }
        if (endpoint === 'collaboration-summary' || endpoint === 'decision-center') {
          const local = client ? undefined : await operations.dispatch('operation-approval-list', { instanceId }) as {
            approvals: Parameters<Engine['collaborationSummary']>[2] }
          if (endpoint === 'decision-center') {
            return engine!.decisionCenter(payload as unknown as Parameters<Engine['decisionCenter']>[0], client, local?.approvals)
          }
          return engine!.collaborationSummary(payload as unknown as Parameters<Engine['collaborationSummary']>[0], client?.id,
            local?.approvals)
        }
        if (endpoint === 'work-timeline') {
          return engine!.workTimeline(payload as unknown as Parameters<Engine['workTimeline']>[0], client?.id)
        }
        if (endpoint === 'source-center' || endpoint === 'router-observation' || endpoint === 'work-board') {
          const channels: SourceCenterChannels = {
            connectors, vault: resourceManager && records ? new ProductCredentialVault(records) : undefined,
            github: githubRuntime && config.github ? { binding: githubRuntime.sourceBinding, owner: config.github.owner,
              repo: config.github.repo, trusted: Boolean(config.github.transport), available: () => !githubSelectionActive } : undefined,
            feishu: feishuRuntime && config.feishu ? { binding: feishuRuntime.sourceBinding, appId: config.feishu.api.appId,
              tenantKey: config.feishu.tenantKey, legacy: Boolean(config.feishu.api.appSecret),
              available: () => !feishuSelectionActive && !feishuLegacyConflict } : undefined,
            authorizeIm: imMain ? (tx, threadId, objectId) => imMain!.authorizedIn(tx, threadId, objectId) : undefined,
          }
          if (endpoint === 'work-board') {
            const page = payload.scope === undefined
              ? await engine!.listMainWork({ instanceId,
                ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }),
                ...(payload.after === undefined ? {} : { after: payload.after as string }),
                ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
              : await engine!.workBoard(payload as unknown as WorkBoardRequest, client?.id, channels)
            if (client?.id.startsWith('phone:')) restrictLocalQuestions(page.items.map(item => item.question))
            else if (page.items.some(item => item.question)) {
              await storage.transaction(instanceId, tx => projectQuestionAccess(tx, page.items.map(item => item.question), actorId, client))
            }
            return page
          }
          if (endpoint === 'source-center') return engine!.sourceCenter(payload as unknown as SourceCenterRequest, channels, client?.id)
          return engine!.observeRouter({ instanceId, conversationId: (payload.conversationId ?? 'main') as string,
            ...(payload.workBriefId === undefined ? {} : { workBriefId: payload.workBriefId as string }) }, client?.id, channels)
        }
        if (endpoint === 'worker-observation') return engine!.observeWorker(payload as unknown as WorkerObservationRequest, client?.id)
        if (endpoint === 'work-members') return engine!.mainWorkMembers({ instanceId,
          ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }) }, client?.id)
        if (Object.hasOwn(planActionFields, endpoint)) return engine!.planAction(endpoint as PlanActionEndpoint, payload)
        if (endpoint === 'work-plan-read') return engine!.getMainWorkPlan({ instanceId,
          conversationId: payload.conversationId as string, workBriefId: payload.workBriefId as string })
        if (endpoint === 'work-plan-revise') return engine!.reviseMainWorkPlan({ ...payload, instanceId, commandId } as unknown as import('./work-dependencies.js').PlanRevisionRequest)
        if (endpoint === 'work-follow-up') return engine!.directMainWork({ instanceId, commandId,
          ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }),
          workItemId: payload.workItemId as string, ticketId: payload.ticketId as string, text: payload.text as string,
          ...(payload.expectedTicketVersion === undefined ? {} : { expectedTicketVersion: payload.expectedTicketVersion as number }),
          ...(payload.expectedGeneration === undefined ? {} : { expectedGeneration: payload.expectedGeneration as string }),
          ...(client ? { clientId: client.id } : {}) })
        if (endpoint === 'work-stop') return engine!.stopMainWork({ instanceId, commandId,
          workItemId: payload.workItemId as string, ticketId: payload.ticketId as string,
          ...(payload.expectedGeneration === undefined ? {} : { expectedGeneration: payload.expectedGeneration as string }),
          expectedTicketVersion: payload.expectedTicketVersion as number, reason: payload.reason as string })
        if (endpoint === 'work-reconcile-stop') return engine!.reconcileMainStop({ instanceId, commandId,
          workItemId: payload.workItemId as string, ticketId: payload.ticketId as string })
        if (endpoint === 'work-handoff-prepare' || endpoint === 'work-handoff-verify' || endpoint === 'work-handoff') {
          const target = { instanceId, commandId, workItemId: payload.workItemId as string, ticketId: payload.ticketId as string,
            expectedGeneration: payload.expectedGeneration as string,
            ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }),
            ...(payload.expectedMigration === undefined ? {} : { expectedMigration: payload.expectedMigration as string }) }
          const targetEnvironmentId = payload.targetEnvironmentId as string
          if (endpoint === 'work-handoff') {
            const record = await engine!.requestMainHandoff({ ...target, targetEnvironmentId, reason: payload.reason as string }, client?.id)
            return client ? { id: record.id, state: record.state } : record
          }
          const copy = endpoint === 'work-handoff-prepare'
            ? await engine!.prepareMainHandoff({ ...target, targetEnvironmentId }, client?.id)
            : await engine!.verifyMainHandoff(target, client?.id)
          return client ? { id: copy.id, status: copy.status } : copy
        }
        if (endpoint === 'work-resume') return engine!.resumeMainWork({ instanceId, commandId,
          workItemId: payload.workItemId as string, ticketId: payload.ticketId as string,
          expectedGeneration: payload.expectedGeneration as string })
        if (endpoint === 'work-answer' || endpoint === 'work-answer-view' || endpoint === 'work-question-read') {
          const target = { instanceId, ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }),
            workItemId: payload.workItemId as string, ticketId: payload.ticketId as string,
            attentionId: payload.attentionId as string, attentionVersion: payload.attentionVersion as number }
          if (endpoint === 'work-question-read') {
            return commandTransaction(storage, instanceId, tx => markQuestionReadIn(tx, target, actorId, client))
          }
          const answer = { ...target, commandId, expectedGeneration: payload.expectedGeneration as string,
            ...(payload.expectedDirectionVersion === undefined ? {} : { expectedDirectionVersion: payload.expectedDirectionVersion as number }) }
          return endpoint === 'work-answer' ? engine!.answerMainAttention({ ...answer, text: payload.text as string }, client)
            : engine!.answerMainView({ ...answer, action: payload.action as string, values: payload.values as Record<string, unknown> }, client)
        }
        if (endpoint === 'work-retry') return engine!.retryMainWork({ instanceId, commandId,
          workItemId: payload.workItemId as string, ticketId: payload.ticketId as string,
          expectedGeneration: payload.expectedGeneration as string, reason: payload.reason as string })
        if (endpoint === 'voice-capabilities') {
          if (client && (client.revokedAt !== undefined || !client.grants.some(grant => grant.instanceId === instanceId && grant.capabilities.includes('read')))) {
            throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This client cannot check voice availability.')
          }
          await engine!.assertProductAdmission()
          const address = { instanceId, conversationId: payload.conversationId === undefined ? 'main' : payload.conversationId as string }
          await engine!.mainConversationMetadata(address, client?.id)
          const [roles, account] = await Promise.all([engine!.getRoleConfig(), voiceAccountState(context)])
          if (authorizeMainAccess) await extensionStorage.transaction(instanceId, authorizeMainAccess)
          const authorized = !client || client.grants.some(grant => grant.instanceId === instanceId && grant.capabilities.includes('command'))
          return { ...voiceCapabilityStatus(context, roles.roles.main?.model, { authorized, paired: !!client }), account }
        }
        if (endpoint === 'settings') return roleSettings(payload.limit === undefined ? 50 : payload.limit as number)
        if (endpoint === 'builtin-plugins') return builtinPlugins(context)
        if (endpoint === 'worker-profile-list') return engine!.listWorkerProfiles(instanceId)
        if (endpoint === 'preset-run-preview') return engine!.previewRunPreset(instanceId, payload.draft as RunPresetDraft)
        if (endpoint === 'preset-run-apply') return engine!.applyRunPreset(instanceId, { commandId,
          draft: payload.draft as RunPresetDraft, expectedRevision: payload.expectedRevision as number,
          expectedBudgetRevision: payload.expectedBudgetRevision as number }, { verify: verifyRoles })
        if (endpoint === 'worker-engine-status' || endpoint === 'code-mode-status') {
          await engine!.assertProductAdmission()
          if (endpoint === 'worker-engine-status') return inspectExecutionEngines(context, config.subagents?.pi)
          const [current, uses] = await Promise.all([engine!.getRoleConfig(), engine!.getRecentRoleConfigUses(50)])
          return inspectCodeMode(context, current.roles, uses, usageBudgets)
        }
        if (endpoint === 'worker-profile-models') return engine!.workerModelCatalog(instanceId)
        if (endpoint === 'worker-profile-create') return engine!.createWorkerProfile({ instanceId, commandId: payload.commandId as string, profile: payload.profile })
        if (endpoint === 'worker-profile-update') return engine!.updateWorkerProfile({ instanceId, commandId: payload.commandId as string,
          profile: payload.profile, expectedRevision: payload.expectedRevision as number })
        if (endpoint === 'worker-profile-delete') return engine!.deleteWorkerProfile({ instanceId, commandId: payload.commandId as string,
          profileId: payload.profileId as string, expectedRevision: payload.expectedRevision as number })
        if (endpoint === 'preset-list') return engine!.listRolePresets({ instanceId,
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
        if (endpoint === 'preset-imports') return engine!.listRolePresetImports({ instanceId,
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
        if (endpoint === 'preset-applications') return engine!.listRolePresetApplications({ instanceId,
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
        if (endpoint === 'preset-preview-read') return await engine!.getRolePresetPreview({ instanceId, previewId: payload.previewId as string }) ?? null
        if (endpoint === 'preset-import-read') return await engine!.getRolePresetImport({ instanceId, importId: payload.importId as string }) ?? null
        if (endpoint === 'preset-application-read') return await engine!.getRolePresetApplication({ instanceId,
          commandId: payload.commandId as string }) ?? null
        if (endpoint === 'preset-create') return engine!.createRolePreset({ instanceId, commandId: payload.commandId as string, preset: payload.preset })
        if (endpoint === 'preset-preview') return engine!.previewRolePreset({ instanceId, commandId: payload.commandId as string,
          copy: payload.copy as LegacyPresetCopy })
        if (endpoint === 'preset-select') return engine!.selectRolePreset({ instanceId, commandId: payload.commandId as string,
          previewId: payload.previewId as string, decision: payload.decision as 'select' | 'replace' | 'skip',
          ...(payload.copy === undefined ? {} : { copy: payload.copy as LegacyPresetCopy }),
          ...(payload.preset === undefined ? {} : { preset: payload.preset }),
          ...(payload.expectedDecisionId === undefined ? {} : { expectedDecisionId: payload.expectedDecisionId as string }) })
        if (endpoint === 'preset-apply') return engine!.applyRolePreset({ instanceId, commandId: payload.commandId as string,
          presetId: payload.presetId as string, targetRole: payload.targetRole as PresetRole,
          expectedRevision: payload.expectedRevision as number }, { verify: verifyRoles })
        if (endpoint === 'settings-save') {
          const roles = payload.roles as RoleConfig
          if (!roles || typeof roles !== 'object' || !roles.main || !roles.router || !roles.worker) {
            throw new CoreError('INVALID_CONFIG', 'Product settings require Main, Router and Worker profiles.')
          }
          const view = await engine!.updateRoleConfig({ commandId: payload.commandId as string,
            expectedRevision: payload.expectedRevision as number, roles },
          { verify: verifyRoles })
          return { ...view, uses: await engine!.getRecentRoleConfigUses(50) }
        }
        if (endpoint === 'settings-efforts') {
          if (typeof payload.provider !== 'string' || typeof payload.model !== 'string') throw new CoreError('INVALID_INPUT', 'A settings model needs provider and model.')
          const info = await publicLlm().resolveModelInfo?.(payload.provider, payload.model)
          return { efforts: (info?.reasoning?.efforts ?? []).map(effort => ({ id: effort.id, name: effort.name ?? effort.id,
            ...(effort.description ? { description: effort.description } : {}) })), ...(info?.reasoning?.defaultEffort ? { defaultEffort: info.reasoning.defaultEffort } : {}) }
        }
        if (endpoint === 'product-usage' || endpoint === 'usage-breakdown') return engine!.getProductUsage({ instanceId,
          ...(payload.from !== undefined ? { from: payload.from as number } : {}),
          ...(payload.to !== undefined ? { to: payload.to as number } : {}),
        }, endpoint === 'usage-breakdown')
        if (endpoint === 'product-status') {
          const [status, inspection] = await Promise.all([engine!.getProductStatus({ instanceId }), supervision!.state()])
          const latest = inspection.run?.last
          return { ...status, supervision: { watchdogConfigured: inspection.watchdogConfigured,
            ...(inspection.watchdog?.last ? { watchdog: { kind: inspection.watchdog.last.kind,
              at: inspection.watchdog.last.at, result: inspection.watchdog.last.result } } : {}),
            ...(latest ? { semanticInspection: { status: latest.status, at: latest.at,
              ...(latest.error ? { errorCode: latest.error } : {}), ...(latest.coverage ? { coverage: latest.coverage } : {}) } } : {}) } }
        }
        if (endpoint === 'provider-key') return setProviderKey(payload.provider as string, payload.value, payload)
        if (endpoint === 'provider-plan') return plans.dispatch(payload, !!client)
        if (endpoint === 'provider-recover') {
          if (!recovery) throw new CoreError('INVALID_CONFIG', 'No gateway is awaiting verification.')
          await recovery.restore(payload.token)
          return { saved: true }
        }
        if (endpoint === 'providers') return recovery && !client
          ? { ...await productProviders.providersView(), recovery: await recovery.status() } : productProviders.providersView(!!client)
        if (endpoint === 'provider-check') return productProviders.checkProviderModel(payload)
        if (endpoint === 'provider-detail') return productProviders.providerDetail(payload)
        if (endpoint === 'provider-update') return productProviders.updateProvider(payload)
        if (endpoint === 'provider-probe') return productProviders.probeProvider(payload)
        if (endpoint === 'provider-cancel') return productProviders.cancelProbe(payload)
        if (endpoint === 'provider-models') return productProviders.discoverModels(payload)
        if (endpoint === 'provider-add') return productProviders.addProvider(payload)
        if (endpoint === 'provider-models-save') return productProviders.saveProviderModels(payload)
        if (endpoint === 'provider-remove') return productProviders.removeProvider(payload.provider as string, payload)
        if (endpoint === 'evidence') return engine!.readMainEvidence({ instanceId, workItemId: payload.workItemId as string,
          ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }),
          ref: payload.ref as { kind: 'ticket' | 'trigger' | 'decision' | 'mandate' | 'report' | 'attention' | 'delivery' | 'source-event' | 'source-thread';
            id?: string; threadId?: string; objectId?: string },
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.maxBytes === undefined ? {} : { maxBytes: payload.maxBytes as number }) })
        if (endpoint === 'reconcile-delivery') return engine!.reconcileDelivery({ commandId,
          ticketId: payload.ticketId as string, deliveryId: payload.deliveryId as string })
        if (endpoint === 'source-deliveries') return engine!.getMainSourceDeliveries({ instanceId,
          sourceId: payload.sourceId as string, ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
        if (endpoint === 'observe-context') return engine!.observeContext(payload as unknown as ContextObservationRequest, Boolean(client))
        if (endpoint === 'observe-context-evidence') return engine!.observeContextEvidence(payload as unknown as ContextObservationEvidenceRequest, Boolean(client))
        if (endpoint === 'context-evidence-chain') return engine!.observeContextEvidenceChain(payload as unknown as ContextEvidenceChainRequest, Boolean(client))
        if (endpoint === 'observe-list') return engine!.getWorkObservations({ instanceId,
          ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }),
          ...(payload.after === undefined ? {} : { after: payload.after as string }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }),
          ...(payload.query === undefined ? {} : { query: payload.query as string }) })
        if (endpoint === 'observe-read') return engine!.readWorkObservation({ instanceId,
          ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }), observationId: payload.observationId as string,
          ...(payload.generation === undefined ? {} : { generation: payload.generation as string }),
          ...(payload.after === undefined ? {} : { after: payload.after as number }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
        if (endpoint === 'observe-detail') return engine!.readWorkObservationDetail({ instanceId,
          ...(payload.conversationId === undefined ? {} : { conversationId: payload.conversationId as string }),
          observationId: payload.observationId as string, detailId: payload.detailId as string,
          ...(payload.generation === undefined ? {} : { generation: payload.generation as string }),
          ...(payload.offset === undefined ? {} : { offset: payload.offset as number }),
          ...(payload.limit === undefined ? {} : { limit: payload.limit as number }) })
        throw new CoreError('UNAVAILABLE', 'This product capability is not connected yet.')
      },
      close(mode) {
        return closing ??= dispose(mode)
      },
    }
    if (config.clientGateway) {
      gateway = await createClientGateway(engine, clients, { ...config.clientGateway, product })
      product.clientGateway = { url: gateway.url, secure: gateway.secure }
    }
    if (remoteSecrets && records) {
      phone = new ProductPhone(extensionStorage, instanceId, new ProductCredentialVault(records), product.dispatch)
      await phone.restore().catch(() => {})
    }
    // Auxiliary Hosts can share the running profile. Only its original Host owns the sidebar routes.
    if (!context.get('superagentMainTerminals')) {
      sessions.onMainRollover = id => terminals.revoke(id)
      unregisterMainTerminals = context.provide('superagentMainTerminals', terminals)
      terminals.register()
    }
    return product
  } catch (error) {
    await dispose()
    throw error
  }
}
