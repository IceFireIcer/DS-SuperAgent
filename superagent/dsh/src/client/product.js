import { roleInstructionsProblem, ROLE_INSTRUCTIONS_CSS } from './role-instructions.js'
import { resolveRoleModels } from '../../../src/role-models.ts'
import { Fragment, createElement as h, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { MainWelcome, emptyMainHistory, emptyNativeMain } from './main-welcome.js'
import { ConversationNav as ConversationList, CONVERSATION_NAV_CSS, conversationTitle, updateConversation,
  readConversationList, selectionKey } from './conversation-nav.js'
import { MAIN_CHAT_CSS, MainMessageActions, ProductChatRow } from './product-chat.js'
import { DelegationCards, DELEGATION_CSS } from './delegation-card.js'
import { nativeWorkReply, linkedMessages, mergeWorkHistory } from './delegation-state.js'
import { conversationOrganizer } from './conversation-organization.js'
import { ConversationSearch, createConversationSearch } from './conversation-search.js'
import { canFork, CONVERSATION_FORK_CSS, createConversationFork, MessageForkMenu, nativeForkMessage } from './conversation-fork.js'
import { acceptMainLocation, MainLocationDirectory, useMainLocation, MAIN_LOCATION_CSS } from './main-location.js'
import { directoryMenuOptions, workDirectoryRoot } from './product-work-directory.js'
import { MAIN_INPUT_CSS, MainComposer } from './composer.js'
import { WorkerProfiles, WORKER_PROFILE_CSS } from './worker-profiles.js'
import { createMainInput, idleMainInput, mainInputError, mainInputKey, mainInputStatus, refreshInputWindow } from './main-inputs.js'
import { clearInputRecovery } from './main-input-recovery.js'
import { MAIN_CELL_CSS, installMainCells } from './main-cells.js'
import { createQuestionEdits, MainQuestion, MAIN_QUESTION_CSS, questionVersion } from './main-question.js'
import { MailConfirmations } from './mail-settings.js'
import { plainSpeech } from './product-speech.js'
import { createMainVoice, MAIN_VOICE_CSS } from './main-voice.js'
import { readProductArtifact, readProductAttachment } from './product-attachments.js'
import { FeishuSourceStatus } from './product-feishu.js'
import { Card, Row } from './product-card.js'
import { PRODUCT_SCHEDULE_CSS } from './product-schedules.js'
import { PRODUCT_PROACTIVE_CSS } from './product-proactive.js'
import { PreparationReview, PREPARATION_REVIEW_CSS } from './preparation-review.js'
import { SourceCenter, SOURCE_CENTER_CSS } from './source-center.js'
import { DecisionCenter, DECISION_CENTER_CSS } from './decision-center.js'
import { readWorkInbox } from './work-inbox.js'
import { ProductPresetSettings, PRODUCT_PRESET_CSS } from './product-presets.js'
import { PRODUCT_CREDENTIAL_CSS } from './product-credentials.js'
import { ChatSecrets, CHAT_SECRET_CSS } from './chat-secrets.js'
import { ProductMemorySettings, PRODUCT_MEMORY_CSS } from './product-memory.js'
import { ProductWorkspacesSettings } from './product-workspaces.js'
import { PRODUCT_SUPERVISION_CSS } from './product-supervision.js'
import { FolderMenu, FOLDER_CSS } from './folder-menu.js'
import { MENU_TRIGGER_CSS } from './anchored-menu.js'
import { MenuSelect, MENU_SELECT_CSS } from './menu-select.js'
import { createSource } from './sources.js'
import { mainMarkState, mergeMessages, mergeObservationItems, projectNativeTurnCards, projectRoleCards, projectRouterOverview,
  projectTurnCards, rebaseRoleDraft, roleCardIdForObservation } from './product-state.js'
import { hostText, installLocale, t } from './i18n.js'
import { ROLE_IDS, roleName } from './roles.js'
import { AppearanceSettings, installAppearance } from './appearance.js'
import { SettingsShell, SETTINGS_CHILDREN, SETTINGS_SHELL_CSS, installSettingsSections } from './settings-shell.js'
import { settingsTarget } from './settings-navigation.js'
import { SettingsSectionState } from './settings-sections.js'
import { BuiltinPluginSettings } from './settings-builtin-plugins.js'
import { ExtensionDirectory } from './extension-directory.js'
import { installProductShell, leaveSidebarDrawer } from './product-shell.js'
import { NOTIFICATION_CSS } from './shell-notifications.js'
import { ClassicReturn, RETURN_CSS, surfaceGroups } from './product-surface.js'
import { DEEPSEEK_SIGN_IN_SLOT, mainModelSetup, MODEL_ONBOARDING_CSS, SuperagentModelChoice } from './product-model-onboarding.js'
import { SHELL_CSS, CONVERSATION_CSS, installCompiledStyles, installStyles } from './styles.js'
import { createAutomationSections, AUTOMATION_SETTINGS_CSS } from './automation-settings.js'
import { modelChoices } from './model-readiness.js'
import { RoleEditors, ROLE_SETTINGS_CSS, sameProfile } from './role-settings.js'
import { useGlide } from './motion.js'
import { HostConnectionDialog } from './host-connection-dialog.js'
import { DeviceSettings, useDeviceCall } from './device-settings.js'
import { ProductPhoneConnectorSettings, ProductOperationPolicySettings, ProductChatSecretSettings,
  ProductCredentialResourceSettings } from './product-connector-settings.js'
import { CapabilitySettings, CAPABILITY_SETTINGS_CSS } from './capability-settings.js'
import { AuxiliaryModelSettings } from './auxiliary-models.js'
import { ConnectorSettings, CONNECTOR_SETTINGS_CSS } from './connector-settings.js'
import { ProductImSettings, IM_CSS } from './im-settings.js'
import { ProductComputerSettings, PRODUCT_COMPUTER_CSS } from './product-computer-settings.js'
import { RuntimeHealth, healthIndicator, RUNTIME_HEALTH_CSS } from './runtime-health.js'
import { DashboardReturn } from './dashboard.js'
import { prepareRecentWork } from './dashboard-work.js'
import { connectionFailure, createRuntimeMonitor, runtimeConnectionKey } from './runtime-monitor.js'
import { handoffAnchor, isMainHandoff, MainHandoff, MAIN_HANDOFF_CSS } from './main-handoff.js'
import { CollaborationOverview, collaborationLanding, COLLABORATION_OVERVIEW_CSS } from './collaboration-overview.js'
import { createBoardPosition, WorkBoard, WORK_BOARD_CSS } from './work-board.js'
import { createWorkDetails } from './work-detail-state.js'
import { installWorkDetails, WorkDetailButton, WorkDetailFrame, WorkReturn, WORK_DETAIL_CSS } from './work-detail.js'
import { workStatusCopy as statusCopy, workStatusMark } from './work-feedback.js'
import { ProductBrowserSettings, ProductBrowserPluginSettings, PRODUCT_BROWSER_CSS } from './product-browser-settings.js'
import { ProductExecutionSettings, PRODUCT_EXECUTION_CSS } from './product-execution.js'
import { ProductWorkView } from './product-work-view.js'
import { RoleCards, ROLE_CARDS_CSS } from './role-cards.js'
import { RoleConversation, ROLE_CONVERSATION_CSS } from './router-overview.js'
import { WorkerObservation, WORKER_OBSERVATION_CSS } from './worker-observation.js'
import { RoleContextPage, ROLE_CONTEXT_CSS } from './role-context.js'
import { PRODUCT_OPERATIONS_CSS } from './product-operations.js'
import { USAGE_HEATMAP_CSS } from './usage-heatmap.js'
import { PRODUCT_SETTINGS_CSS } from './product-settings-css.js'
import { ProviderSettingsPage, PROVIDER_SETTINGS_CSS } from './provider-settings.js'
import { productCall, setProductConnection } from './api.js'
import { redactObservationText } from './text.js'
export { productCall } from './api.js'

const clientBridge = () => window.dsSuperagentApp?.productClient
const classicBridge = () => window.dsSuperagentApp?.classicAgent
const modelRoute = ref => {
  const split = ref.indexOf('/')
  return { provider: ref.slice(0, split), model: ref.slice(split + 1) }
}
const focusMainInput = () => document.getElementById('main-message')?.focus()
const focusAvailable = element => {
  if (!element?.isConnected || element.matches(':disabled') || element.closest('[hidden], [inert]')) return false
  element.focus({ preventScroll: true })
  return element.ownerDocument.activeElement === element
}
const returnTo = trigger => {
  if (focusAvailable(trigger) || focusAvailable(document.getElementById('main-message'))) return
  Array.from(document.querySelectorAll('[data-superagent-settings-trigger]')).some(focusAvailable)
}

function offerDownload(data, name, mediaType = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type: mediaType }))
  const link = document.createElement('a')
  link.href = url; link.download = name; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

export function applyProduct(ctx) {
  ctx.effect(() => installLocale(ctx.get('locale')), 'superagent: interface copy')
  const nativeSession = Boolean(ctx.sessions?.binding && ctx.uiWorkspace?.openSession)
  const nativeWorkspaces = ctx.get('workspaces')?.list
  const view = createSource({
    binding: null,
    conversationId: null,
    conversations: [],
    conversationsLoaded: false,
    organization: null,
    conversationScope: null,
    conversationCursor: null,
    messages: [],
    readReplyId: null,
    works: [],
    boardItems: null,
    workerMembers: [],
    roleNavigation: null,
    memberStatus: null,
    boardError: '',
    activeTurn: null,
    health: null,
    catalogGeneration: 0,
    mainModelSetup: undefined,
    modelSelection: null,
    modelSettingsError: false,
    sources: [],
    preparations: [],
    mainEvidence: null,
    mainEvidenceWorkItemId: null,
    mainEvidenceLoading: false,
    mainEvidenceError: null,
    error: null,
    mainInput: null,
    messageBefore: null,
    messagesComplete: false,
    messagesLoading: false,
    route: 'main',
    surface: 'product',
    surfaceChanging: false,
    restoreMainFocus: false,
    observations: [],
    roleObservations: [],
    observationCursor: null,
    observationQuery: '',
    selectedObservation: null,
    roleTarget: null,
    observationReturn: null,
    observationGeneration: null,
    observation: null,
    observationLoading: false,
    observationError: null,
    observationDetail: null,
    observationDetailLoading: false,
    observationDetailError: null,
    activityLoading: false,
    activityError: null,
    settingsOpen: false,
    settingsVisit: 0,
    settingsPage: null,
    nativeModelsOpen: false,
    signInOpen: false,
    connection: null,
    connectionGeneration: 0,
    connectOpen: false,
    directoryOptions: null,
    directoryBusy: false,
    directoryError: null,
    conversationCreating: false,
  })
  const useView = () => useSyncExternalStore(view.subscribe, view.getSnapshot)
  ctx.effect(() => ctx.on?.('locale/change', () => view.set(current => ({ ...current }))), 'superagent: update interface language')
  let settingsTrigger
  let guideAction
  let restoreSettingsDrawer
  const settingsLeaveRequest = { current: null }
  let signInTrigger
  let stopped = false
  let modelSettingsRequest = 0
  let observationListRequest = 0
  let roleObservationListRequest = 0
  let observationRequest = 0
  let observationDetailRequest = 0
  let boardFlight
  let nextBoardPoll = 0
  let nextMemberPoll = 0
  let nextMainPoll = 0
  let nextObservationPoll = 0
  let nextRoleObservationPoll = 0
  let memberFlight
  let conversationEpoch = 0
  let coldStart = true
  let rememberedMainScrollTop = 0
  let rememberedMainFollow = true
  let boardPosition = createBoardPosition()
  let healthPosition = {}
  let conversationRequest = 0
  let createConversationFlight
  let creationAttempt
  let pendingView
  let historyRequest = 0
  let appliedHistory = 0
  const questionEdits = createQuestionEdits()
  const search = createConversationSearch()
  const organizer = conversationOrganizer({ view, epoch: () => conversationEpoch, active: () => !stopped, revoke: clearRevokedRead,
    switchSelection(result) {
      const current = view.getSnapshot()
      const key = selectionKey(current.binding.instanceId, result.conversationScope)
      if (result.conversationId) localStorage.setItem(key, result.conversationId)
      else localStorage.removeItem(key)
      const change = { ...resetConversation(), ...result }
      if (current.settingsOpen) view.set(state => ({ ...state, ...change }))
      else navigate(change)
      void refresh()
    } })
  const inputs = new Map()
  const useMainInput = input => useSyncExternalStore(input.subscribe, input.getSnapshot)
  const workDetails = createWorkDetails({ view, call: productCall, revoke: clearRevokedRead,
    openSource, openDecision, openWork: target => locateWork(target).catch(reportError),
    openCapability: (initialCapability, trigger) => shellActions.openSettings('capabilities', { initialCapability, trigger }),
    report: error => reportError(error), navigate: route => navigate({ ...noObservationState(), route }),
    refreshWork,
    earlier: () => loadEarlierMessages(view.getSnapshot().binding) })
  const monitor = createRuntimeMonitor({ view, epoch: () => conversationEpoch, active: () => !stopped, revoke: clearRevokedRead })

  const noObservationState = () => ({ selectedObservation: null, roleTarget: null, observationReturn: null,
    observationGeneration: null, observation: null, observationError: null, observationLoading: false,
    observationDetail: null, observationDetailLoading: false, observationDetailError: null })

  function resetConversation() {
    invalidateEvidence()
    creationAttempt = undefined
    pendingView = undefined
    // A -> B -> A must also discard reads started during the first visit to A.
    conversationEpoch++
    organizer.invalidate()
    workDetails.reset()
    rememberedMainScrollTop = 0
    rememberedMainFollow = true
    boardPosition.reset()
    boardPosition = createBoardPosition()
    healthPosition = {}
    observationListRequest++
    roleObservationListRequest++
    observationRequest++
    observationDetailRequest++
    memberFlight?.controller.abort()
    memberFlight = undefined
    nextMemberPoll = nextMainPoll = nextObservationPoll = nextRoleObservationPoll = 0
    boardFlight = undefined
    return { ...monitor.reset(), ...noObservationState(), route: 'main', messages: [], works: [], collaborationSummary: null,
      collaborationPage: null, journalPosition: null, boardItems: null, boardError: '',
      messageBefore: null, messagesComplete: false, messagesLoading: false, activeTurn: null, mainInput: null, health: null,
      workerMembers: [], roleNavigation: null, memberStatus: null,
      sources: [], preparations: [], mainEvidence: null, mainEvidenceWorkItemId: null, mainEvidenceLoading: false,
      mainEvidenceError: null, observations: [], roleObservations: [], observationCursor: null, observationQuery: '',
      activityLoading: false, activityError: null }
  }

  function releaseInputs(forget) {
    const { connection, binding } = view.getSnapshot()
    if (forget) clearInputRecovery(connection, connection?.instanceId ?? binding?.instanceId)
    for (const input of inputs.values()) input.dispose({ forget: false })
    inputs.clear()
  }

  function clearRevokedRead(error) {
    if (stopped) return false
    if (typeof error === 'string') error = { code: error, message: t('Access denied.') }
    // Electron IPC can preserve the Host message but lose the structured error code.
    const denied = !error.code && view.getSnapshot().connection?.connected && [
      'This client credential was revoked.', 'The client credential is not valid.',
      'This client is not authorized for the requested Instance and capability.', 'This client can no longer access Main inputs.',
    ].some(message => error.message?.endsWith(message))
    if (!denied && !['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
      'HTTP_401', 'HTTP_403', 'ACCESS_DENIED', 'ACTOR_NOT_ALLOWED'].includes(error.code)) return false
    releaseInputs(true)
    questionEdits.clear(view.getSnapshot())
    navigate({ ...resetConversation(), binding: null, directoryOptions: null, directoryError: null,
      conversations: [], organization: null, archiveUndo: null, conversationScope: null, conversationCursor: null,
      conversationsLoaded: false, settingsOpen: false, settingsPage: null, error: error.message })
    return true
  }

  function refreshMembers(binding) {
    const state = view.getSnapshot()
    const { connection, conversationId } = state
    if (!binding || !conversationId || stopped || binding.instanceId !== state.binding?.instanceId) return
    if (connection?.connected && !connection.capabilities?.includes('read')) return
    if (memberFlight) return memberFlight.promise
    const controller = new AbortController()
    memberFlight = { controller, promise: readMembers(binding.instanceId, conversationId, controller.signal) }
    view.set(current => ({ ...current, memberStatus: 'loading' }))
    return memberFlight.promise
  }

  function refreshDashboardMembers() {
    return refreshMembers(view.getSnapshot().binding)
  }

  async function readMembers(instanceId, conversationId, signal) {
    nextMemberPoll = Number.POSITIVE_INFINITY
    try {
      const { workers, navigation } = await productCall('work-members', { instanceId, conversationId }, signal)
      if (stopped || signal.aborted) return
      const state = view.getSnapshot()
      const selected = state.conversations.find(row => row.conversationId === conversationId)
      if (navigation && (navigation.conversationId !== conversationId || selected?.mainId && navigation.mainId !== selected.mainId)) {
        view.set({ ...state, workerMembers: [], roleNavigation: null, memberStatus: 'denied' })
        return
      }
      view.set({ ...state, workerMembers: workers, roleNavigation: navigation ?? null, memberStatus: null })
    } catch (error) {
      if (stopped || signal.aborted || clearRevokedRead(error)) return
      const denied = ['FORBIDDEN', 'PERMISSION_DENIED'].includes(error.code) || error.message === 'Access denied.'
      const unavailable = ['UNAVAILABLE', 'NOT_FOUND', 'HTTP_404', 'UNSUPPORTED_CAPABILITY'].includes(error.code)
      view.set(state => denied || unavailable
        ? { ...state, workerMembers: [], roleNavigation: null, memberStatus: denied ? 'denied' : 'unavailable' }
        : { ...state, memberStatus: 'stale' })
    } finally {
      if (!signal.aborted) {
        memberFlight = undefined
        nextMemberPoll = Date.now() + 5000
      }
    }
  }

  function refreshBoard(binding) {
    if (boardFlight) return boardFlight
    const epoch = conversationEpoch
    const position = boardPosition
    const conversationId = view.getSnapshot().conversationId ?? 'main'
    boardFlight = position.refresh({ instanceId: binding.instanceId, conversationId, call: productCall, revoke: clearRevokedRead,
      publish(items, error) {
        if (stopped || epoch !== conversationEpoch || position !== boardPosition) return
        view.set(state => ({ ...state, boardItems: items, boardError: error }))
      },
    }).finally(() => {
      if (epoch === conversationEpoch) {
        boardFlight = undefined
        nextBoardPoll = Date.now() + 5000
      }
    })
    return boardFlight
  }

  function BoardSurface() {
    const state = useView()
    const instanceId = state.binding?.instanceId
    useEffect(() => {
      if (instanceId && state.conversationId) void refreshBoard({ instanceId })
    }, [instanceId, state.conversationId])
    if (emptyNavigation(state)) return h(EmptyConversations)
    const allowed = !state.connection?.connected || state.connection.capabilities.includes('command')
    const execute = state.binding && allowed ? async (endpoint, input) => {
      const result = await productCall(endpoint, { ...input, instanceId: state.binding.instanceId })
      if (boardFlight) await boardFlight
      if (view.getSnapshot().binding?.instanceId === instanceId && view.getSnapshot().conversationId === state.conversationId) {
        await Promise.all([refreshMain(state.binding), refreshBoard(state.binding), refreshMembers(state.binding)])
      }
      return result
    } : undefined
    return h(WorkBoard, { key: conversationEpoch, position: boardPosition, items: state.boardItems, error: state.boardError,
      details: workDetails, instanceId, scopeKey: workScope(state), call: productCall, onOpenRole: openWorkRole,
      historyEnabled: true, onHistoryChange: locked => { if (locked) workDetails.close(false) },
      onRevoked: clearRevokedRead, onOpenWork: workDetails.open,
      execute, onOpenMain: shellActions.openMain, onRetry: () => refreshBoard(state.binding),
      renderDetails: item => h(WorkDetailButton, { details: workDetails, item: { ...item, workItemId: item.id } }),
      renderQuestion: item => renderWorkQuestion(state, item.question, item.goal, true, item.conversationId) })
  }

  function renderWorkQuestion(state, control, goal, expanded = true, conversationId = state.conversationId) {
    if (!state.binding || !control?.attention) return null
    const epoch = conversationEpoch
    return h(MainQuestion, { key: JSON.stringify([epoch, control.workItemId, control.ticketId, questionVersion(control)]),
      state: { ...state, conversationId }, control, goal, expanded, edits: questionEdits, call: productCall, redact: redactObservationText,
      openConnectors: trigger => shellActions.openSettings('connectors', { trigger }),
      onFailure: error => !stopped && epoch === conversationEpoch && clearRevokedRead(error),
      onSettled: async () => {
        if (stopped || epoch !== conversationEpoch) return
        const history = refreshMain(state.binding)
        if (boardFlight) await boardFlight
        if (stopped || epoch !== conversationEpoch || !view.getSnapshot().boardItems) return history
        await Promise.all([history, refreshBoard(state.binding), refreshMembers(state.binding)])
      } })
  }

  function MainQuestions({ state }) {
    const works = state.works.filter(work => work.control?.attention)
    const mail = state.binding && !state.connection?.connected && !state.binding.readOnly && state.works.length
      ? h(MailConfirmations, { key: JSON.stringify([state.binding.instanceId, state.conversationId]), instanceId: state.binding.instanceId,
        works: state.works, call: productCall, openConnectors: () => shellActions.openSettings('connectors') }) : null
    if (!works.length) return mail
    const first = works.find(work => work.control.attention.status === 'waiting' && work.control.permissions?.canAnswer)
      ?? works.find(work => work.control.attention.status === 'waiting')
    return h('section', { className: 'bt-main-questions', 'aria-label': t('Work questions') },
      mail,
      works.map(work => renderWorkQuestion(state, work.control, work.brief.goal,
        work === first || work.control.attention.status === 'answered' && Boolean(work.control.attention.answerView))))
  }

  function inputFor(binding, conversationId, page) {
    const { connection } = view.getSnapshot()
    const key = mainInputKey(connection, binding.instanceId, conversationId, page)
    const previous = inputs.get(conversationId)
    if (previous?.key === key) return previous
    previous?.dispose()
    if (connection?.connected && !connection.capabilities.includes('command')) clearInputRecovery(connection, binding.instanceId)
    const input = createMainInput({ key, instanceId: binding.instanceId, conversationId, call: productCall,
      onRevoked: clearRevokedRead,
      onAccepted() {
        if (stopped || inputs.get(conversationId) !== input || view.getSnapshot().binding?.instanceId !== binding.instanceId) return
        acceptMainLocation(input)
        const current = view.getSnapshot()
        if (current.mainInput === input && current.surface === 'product') void refreshMain(current.binding)
      } })
    inputs.set(conversationId, input)
    return input
  }

  const refreshMain = async binding => {
    const epoch = conversationEpoch
    const request = ++historyRequest
    const current = view.getSnapshot()
    const conversationId = current.conversationId ?? 'main'
    const isCurrent = () => !stopped && epoch === conversationEpoch && request > appliedHistory
      && (view.getSnapshot().conversationId ?? 'main') === conversationId
    try {
      const query = { instanceId: binding.instanceId, conversationId, limit: 100 }
      const read = before => productCall('history', { ...query, ...(before ? { before } : {}) })
      const latest = await read()
      if (!isCurrent() || latest.conversationId !== undefined && latest.conversationId !== conversationId
        || latest.instanceId !== undefined && latest.instanceId !== binding.instanceId) return
      const selected = view.getSnapshot().conversations.find(item => item.conversationId === conversationId)
      if (selected?.mainId && latest.mainId && latest.mainId !== selected.mainId) return
      if (latest.conversation && (latest.conversation.conversationId !== conversationId
        || selected?.mainId && latest.conversation.mainId !== selected.mainId)) return
      const previous = view.getSnapshot()
      if (previous.messages.length && latest.generation < previous.binding?.generation) return
      const mainInput = inputFor(binding, conversationId, latest)
      const page = await refreshInputWindow(latest, previous.mainInput === mainInput ? previous.messages : [],
        before => isCurrent() ? read(before) : null, mainInput.getSnapshot().receipts)
      if (isCurrent()) {
        appliedHistory = request
        view.set(state => {
          const replaced = state.mainInput && state.mainInput !== mainInput
          const messages = mergeMessages(replaced ? [] : state.messages, page.messages)
          const first = page.messages[0]?.sequence
          const lastReply = messages.findLast(message => message.role === 'main')
          const reading = state.surface === 'product' && !state.settingsOpen && state.route === 'main' && document.hasFocus() && document.visibilityState !== 'hidden'
          const nextBinding = page.mainSessionId ? { ...binding, conversationId, mainId: page.mainId ?? selected?.mainId ?? binding.mainId,
            routerSessionId: page.routerSessionId ?? binding.routerSessionId, mainSessionId: page.mainSessionId, generation: page.generation,
            mainSessionMode: page.mainSessionMode ?? binding.mainSessionMode } : binding
          return { ...state, binding: nextBinding, mainInput, messages, conversations: updateConversation(state.conversations, page.conversation),
            journalPosition: page.journalPosition ?? state.journalPosition,
            readReplyId: reading ? lastReply?.id ?? null : state.readReplyId,
            works: mergeWorkHistory(replaced ? [] : state.works, page.works, { retainedMessages: state.messages.filter(message => message.sequence < first) }),
            activeTurn: page.activeTurn ?? null,
            health: page.health ?? state.health,
            sources: page.sources ?? state.sources,
            preparations: page.preparations ?? state.preparations,
            messageBefore: replaced ? page.cursor ?? null : state.messagesComplete ? null : state.messageBefore ?? page.cursor ?? null,
            messagesComplete: !replaced && state.messagesComplete || page.cursor === undefined,
            messagesLoading: !replaced && state.messagesLoading, error: null }
        })
        monitor.connected()
        void mainInput.reconcile(view.getSnapshot().messages)
        nextMainPoll = Date.now() + (mainBusy(view.getSnapshot()) ? 750 : 1500)
      }
    } catch (error) {
      if (isCurrent() && !clearRevokedRead(error)) {
        monitor.lost(connectionFailure(error))
        view.set(state => ({ ...state, error: mainInputError(error) }))
        nextMainPoll = Date.now() + 1500
      }
    }
  }

  let directoryRequest = 0
  const loadDirectories = async binding => {
    const request = ++directoryRequest
    const epoch = conversationEpoch
    const current = () => !stopped && request === directoryRequest && epoch === conversationEpoch
      && view.getSnapshot().binding?.instanceId === binding.instanceId && !view.getSnapshot().connection?.connected
    try {
      const [options, execution] = await Promise.all([
        productCall('directory-options', { instanceId: binding.instanceId }),
        productCall('execution-options', { instanceId: binding.instanceId }),
      ])
      if (!current()) throw new Error('Main is unavailable.')
      const directoryOptions = { ...options, execution }
      view.set(state => ({ ...state, directoryOptions, directoryError: null }))
      return directoryOptions
    } catch (error) {
      if (current() && !clearRevokedRead(error)) view.set(state => ({ ...state, directoryError: error.message }))
      throw error
    }
  }

  const directoryActions = binding => ({
    folders: async () => directoryMenuOptions(await loadDirectories(binding)),
    folderPick: () => productCall('directory-pick', { instanceId: binding.instanceId }),
    folderList: path => productCall('directory-list', { instanceId: binding.instanceId, ...(path ? { path } : {}) }),
  })

  const registerDirectory = (binding, path) => productCall('directory-register', {
    instanceId: binding.instanceId, commandId: crypto.randomUUID(), path,
  })

  const mainBusy = state => state.mainInput?.getSnapshot().sending || Boolean(state.activeTurn || state.health?.queuedInputs)
    || state.messages.some(message => ['queued', 'running', 'stopping'].includes(message.status))
  const nativeStatus = ctx.uiSession?.sessionStatus
  const nativeQuestion = state => nativeStatus?.getSnapshot().get(state.binding?.mainSessionId)?.pendingInteraction
  const mainVoice = createMainVoice({ speechRemote: () => ctx.get('remote.speech'), readMain: () => {
    const state = view.getSnapshot()
    const input = state.mainInput?.getSnapshot()
    return { input: state.mainInput, messages: state.messages, question: nativeQuestion(state),
      active: state.surface === 'product' && !state.settingsOpen && state.route === 'main' && (!state.connection?.connected || state.connection.capabilities.includes('command')),
      busy: mainBusy(state) || state.directoryBusy || input?.directoryBusy || input?.uploading || Boolean(input?.pending) }
  } })
  ctx.effect(() => {
    const stopView = view.subscribe(mainVoice.sync)
    const stopNative = nativeStatus?.subscribe(mainVoice.sync)
    document.addEventListener('visibilitychange', mainVoice.sync)
    window.addEventListener('pagehide', mainVoice.close)
    return () => {
      stopView()
      stopNative?.()
      document.removeEventListener('visibilitychange', mainVoice.sync)
      window.removeEventListener('pagehide', mainVoice.close)
      mainVoice.close()
    }
  }, 'superagent: Main voice lifecycle')
  const directoryError = error => view.set(current => ({ ...current, directoryError: error ? t(error.message) : null }))
  function MainWorkDirectory({ wide }) {
    const state = useView()
    const input = state.mainInput
    const compose = useMainInput(input ?? idleMainInput)
    return h(MainLocationDirectory, { state, input, compose, call: productCall, loadDirectories, wide })
  }

  let earlierFlight
  const loadEarlierMessages = binding => {
    const current = view.getSnapshot()
    if (current.messagesLoading) return earlierFlight
    if (!current.messageBefore) return
    earlierFlight = readEarlierMessages(binding, current)
    return earlierFlight
  }
  const readEarlierMessages = async (binding, current) => {
    const epoch = conversationEpoch
    try {
      view.set(state => ({ ...state, messagesLoading: true }))
      const page = await productCall('history', { instanceId: binding.instanceId, conversationId: current.conversationId ?? 'main', before: current.messageBefore, limit: 100 })
      if (stopped || epoch !== conversationEpoch || current.mainInput !== view.getSnapshot().mainInput) return
      const conversationId = current.conversationId ?? 'main'
      if (page.instanceId !== undefined && page.instanceId !== binding.instanceId
        || page.conversationId !== undefined && page.conversationId !== conversationId
        || mainInputKey(current.connection, binding.instanceId, conversationId, page) !== current.mainInput?.key
        || page.cursor !== undefined && (!Number.isSafeInteger(page.cursor) || page.cursor < 1 || page.cursor >= current.messageBefore)) {
        view.set(state => ({ ...state, messagesLoading: false }))
        return
      }
      view.set(state => {
        return { ...state, messages: mergeMessages(page.messages, state.messages),
          works: mergeWorkHistory(state.works, page.works, { earlier: true }),
          messageBefore: page.cursor ?? null, messagesComplete: page.cursor === undefined, messagesLoading: false }
      })
    } catch (error) {
      if (!stopped && epoch === conversationEpoch && !clearRevokedRead(error)) view.set(state => ({ ...state, messagesLoading: false, error: error.message }))
    }
  }

  const loadMainEvidence = async (binding, work, { append = false } = {}) => {
    const epoch = conversationEpoch
    const current = view.getSnapshot().mainEvidence
    const same = current?.workItemId === work.brief.workItemId
    if (append && (!same || !current.pagination?.truncated || !current.pagination?.cursor)) return
    try {
      view.set(state => ({ ...state, mainEvidenceWorkItemId: work.brief.workItemId,
        mainEvidenceLoading: true, mainEvidenceError: null, mainEvidence: same ? state.mainEvidence : null }))
      const page = await productCall('evidence', { instanceId: binding.instanceId, workItemId: work.brief.workItemId,
        conversationId: view.getSnapshot().conversationId ?? 'main',
        ref: { kind: 'trigger' }, maxBytes: 4096, ...(append && same ? { after: current.pagination.cursor } : {}) })
      if (stopped || epoch !== conversationEpoch) return
      view.set(state => state.mainEvidenceWorkItemId !== work.brief.workItemId ? state : ({ ...state,
        mainEvidence: { ...page, workItemId: work.brief.workItemId, goal: work.brief.goal,
          text: append && state.mainEvidence?.workItemId === work.brief.workItemId
            ? state.mainEvidence.text + page.text : page.text },
        mainEvidenceLoading: false, mainEvidenceError: null,
      }))
    } catch (error) {
      if (!stopped && epoch === conversationEpoch && !clearRevokedRead(error)) view.set(state => state.mainEvidenceWorkItemId !== work.brief.workItemId ? state
        : { ...state, mainEvidenceLoading: false, mainEvidenceError: error.message })
    }
  }

  const loadObservations = async (binding, { append = false, reset = false } = {}) => {
    const current = view.getSnapshot()
    const query = current.observationQuery
    const request = ++observationListRequest
    try {
      view.set(state => ({ ...state, activityLoading: true, activityError: null }))
      const page = await productCall('observe-list', { instanceId: binding.instanceId,
        conversationId: current.conversationId ?? 'main', limit: 30,
        ...(query ? { query } : {}), ...(append && current.observationCursor ? { after: current.observationCursor } : {}) })
      if (stopped || request !== observationListRequest || view.getSnapshot().observationQuery !== query) return
      view.set(state => {
        const selectedObservation = state.selectedObservation
          ? page.items.find(item => item.id === state.selectedObservation.id) ?? state.selectedObservation
          : null
        const roleObservations = query ? state.roleObservations
          : append ? mergeObservationItems(state.roleObservations, page.items) : page.items
        return { ...state, observations: mergeObservationItems(reset ? [] : state.observations, page.items),
          roleObservations,
        observationCursor: reset || append ? page.cursor ?? null : state.observationCursor ?? page.cursor ?? null,
          selectedObservation, activityLoading: false, activityError: null }
      })
    } catch (error) {
      if (!stopped && request === observationListRequest && !clearRevokedRead(error)) {
        view.set(state => ({ ...state, activityLoading: false, activityError: error.message }))
      }
    }
  }

  const loadRoleObservations = async binding => {
    const request = ++roleObservationListRequest
    try {
      const page = await productCall('observe-list', { instanceId: binding.instanceId,
        conversationId: view.getSnapshot().conversationId ?? 'main', limit: 30 })
      if (stopped || request !== roleObservationListRequest) return
      view.set(state => ({ ...state, roleObservations: page.items }))
    } catch (error) { if (request === roleObservationListRequest) clearRevokedRead(error) }
  }

  const loadObservation = async (binding, item, { reset = false, older = false } = {}) => {
    const current = view.getSnapshot()
    if (!item) return
    if (!reset && !older && current.observation?.hasMore && !current.roleTarget) return
    const after = reset ? undefined : current.observation?.next
    const request = ++observationRequest
    try {
      if (reset) view.set(state => ({ ...state, observationLoading: true, observationError: null }))
      const generation = current.observationGeneration ?? item.generation ?? null
      const detail = await productCall('observe-read', { instanceId: binding.instanceId,
        conversationId: item.conversationId ?? current.conversationId ?? 'main', observationId: item.id,
        ...(generation ? { generation } : {}), limit: 50, ...(after === undefined ? {} : { after }) })
      if (stopped || request !== observationRequest || view.getSnapshot().selectedObservation?.id !== item.id
        || (view.getSnapshot().observationGeneration ?? null) !== generation) return
      view.set(state => {
        if (reset) return { ...state, observation: detail, observationLoading: false, observationError: null,
          observationDetail: null, observationDetailLoading: false, observationDetailError: null }
        if (!state.observation || state.roleTarget) return { ...state, observation: detail, observationLoading: false, observationError: null }
        const events = new Map(state.observation.events.map(event => [event.seq, event]))
        for (const event of detail.events) events.set(event.seq, event)
        return { ...state, observation: { ...detail, events: [...events.values()].sort((left, right) => left.seq - right.seq) },
          observationLoading: false, observationError: null }
      })
    } catch (error) {
      if (!stopped && request === observationRequest && view.getSnapshot().selectedObservation?.id === item.id && !clearRevokedRead(error)) {
        view.set(state => ({ ...state, observationLoading: false, observationError: error.message,
          ...(error.code === 'NOT_FOUND' ? { observation: null, observationDetail: null } : {}) }))
      }
    }
  }

  const loadObservationDetail = async (binding, item, detailId, { append = false } = {}) => {
    const current = view.getSnapshot()
    if (!item || !detailId) return
    const same = current.observationDetail?.detailId === detailId
    if (append && (!same || !current.observationDetail?.hasMore)) return
    const generation = current.observationGeneration ?? item.generation ?? null
    const request = ++observationDetailRequest
    try {
      view.set(state => ({ ...state, observationDetailLoading: true, observationDetailError: null }))
      const page = await productCall('observe-detail', { instanceId: binding.instanceId,
        conversationId: item.conversationId ?? current.conversationId ?? 'main', observationId: item.id,
        detailId, limit: 8192, ...(generation ? { generation } : {}),
        ...(append && same ? { offset: current.observationDetail.next } : {}) })
      if (stopped || request !== observationDetailRequest || view.getSnapshot().selectedObservation?.id !== item.id
        || (view.getSnapshot().observationGeneration ?? null) !== generation) return
      view.set(state => {
        const text = append && state.observationDetail?.detailId === detailId
          ? state.observationDetail.text + page.text : page.text
        return { ...state, observationDetail: { ...page, text }, observationDetailLoading: false, observationDetailError: null }
      })
    } catch (error) {
      if (!stopped && request === observationDetailRequest && !clearRevokedRead(error)) {
        view.set(state => ({ ...state, observationDetail: null, observationDetailLoading: false, observationDetailError: error.message }))
      }
    }
  }

  const applyModelSettings = snapshot => {
    const setup = mainModelSetup(snapshot)
    if ((!setup || view.getSnapshot().modelSettingsError) && document.activeElement?.closest('.bt-superagent-model-dock')) focusMainInput()
    const modelSelection = setup && { revision: snapshot.revision, roles: snapshot.roles, options: modelChoices(snapshot.providers) }
    view.set(state => ({ ...state, modelSelection, mainModelSetup: setup, modelSettingsError: false }))
  }
  const readModelSettings = async (binding, limit) => {
    const request = ++modelSettingsRequest
    const isCurrent = () => {
      const state = view.getSnapshot()
      return !stopped && request === modelSettingsRequest && !state.connection?.connected && state.binding?.instanceId === binding.instanceId
    }
    let snapshot
    try {
      snapshot = await productCall('settings', { instanceId: binding.instanceId, limit })
    } catch (failure) {
      if (!isCurrent()) throw new window.DOMException('Model catalog superseded', 'AbortError')
      view.set(state => ({ ...state, modelSettingsError: true }))
      throw failure
    }
    if (!isCurrent()) throw new window.DOMException('Model catalog superseded', 'AbortError')
    applyModelSettings(snapshot)
    return snapshot
  }
  const refreshModelSettings = async (binding = view.getSnapshot().binding) => {
    const state = view.getSnapshot()
    if (!binding || state.connection?.connected || state.binding?.instanceId !== binding.instanceId) return false
    try {
      await readModelSettings(binding, 1)
      return true
    } catch { return false }
  }
  const refreshCatalog = () => {
    const state = view.getSnapshot()
    if (stopped || !state.binding || state.connection?.connected) return
    if (state.settingsOpen) view.set({ ...state, catalogGeneration: state.catalogGeneration + 1 })
    else void refreshModelSettings(state.binding)
  }
  ctx.effect(() => ctx.on?.('account-ui/change', (_account, reset) => {
    // The sign-in dialog reads the catalog when it closes. Other windows can also change credentials.
    if (reset && !view.getSnapshot().signInOpen) refreshCatalog()
  }), 'superagent: refresh account models')
  const chooseMainModel = async (binding, selection, ref) => {
    const state = view.getSnapshot()
    if (!binding || state.connection?.connected || state.binding?.instanceId !== binding.instanceId
      || state.modelSelection !== selection || !selection.options.some(option => option.value === ref)) {
      throw new Error(t('This setting is unavailable here.'))
    }
    const { roles, revision } = selection
    const model = { ...roles.main.model, ...modelRoute(ref) }
    await productCall('settings-save', { instanceId: binding.instanceId, commandId: crypto.randomUUID(),
      expectedRevision: revision, roles: { ...roles, main: { ...roles.main, model } } })
    invalidateEvidence()
  }
  const saveSetupKey = async (provider, value) => {
    const state = view.getSnapshot()
    if (!state.binding || state.connection?.connected || state.mainModelSetup?.keyProvider !== provider) {
      throw new Error(t('This setting is unavailable here.'))
    }
    await productCall('provider-key', { instanceId: state.binding.instanceId, provider, value })
  }

  async function changeConnection(connection, forgetInputs = false) {
    if (stopped) return
    const previous = view.getSnapshot()
    const connectionGeneration = setProductConnection(connection)
    questionEdits.clear(previous)
    releaseInputs(forgetInputs)
    search.reset()
    mainVoice.close()
    modelSettingsRequest++
    directoryRequest++
    conversationRequest++
    view.set(state => ({ ...state, ...resetConversation(), route: previous.route, connection, connectionGeneration,
      connectOpen: false, signInOpen: false, binding: null, archiveUndo: null, conversations: [], organization: null,
      conversationScope: null, conversationId: null, conversationCursor: null, conversationsLoaded: false,
      directoryOptions: null, directoryBusy: false, directoryError: null, mainModelSetup: undefined, modelSelection: null,
      modelSettingsError: false, nativeModelsOpen: false, settingsFromModelGuide: false, error: null,
      settingsVisit: state.settingsVisit + 1 }))
    await refresh()
  }

  async function landOnStartup(epoch) {
    const state = view.getSnapshot()
    const conversationId = state.conversationId
    if (navigationId || !conversationId || state.surface !== 'product' || state.settingsOpen) return
    const instanceId = state.binding.instanceId
    const root = globalThis.document?.documentElement
    const attempt = String(epoch)
    root?.setAttribute('data-startup-pending', attempt)
    try {
      const summary = await productCall('collaboration-summary', { instanceId, conversationId, scope: 'all' })
      const latest = view.getSnapshot()
      if (stopped || epoch !== conversationEpoch || navigationId || latest.settingsOpen || latest.connectOpen
        || latest.surface !== 'product' || latest.route !== 'main' || latest.conversationId !== conversationId
        || summary?.instanceId !== instanceId || summary.conversationId !== conversationId || summary.scope !== 'all') return
      const input = latest.mainInput?.getSnapshot()
      if (input?.draft.text || input?.attachments.length || input?.pending || input?.uploading || input?.sending
        || mainVoice.getSnapshot().phase !== 'off') return
      const landing = collaborationLanding({ reason: 'cold', summary })
      if (landing.route === 'collaboration') navigate({ route: 'collaboration', collaborationSummary: summary })
      else if (landing.conversationId && landing.conversationId !== conversationId
        && !localStorage.getItem(selectionKey(instanceId, state.conversationScope))
        && latest.conversations.some(item => item.conversationId === landing.conversationId)) selectConversation(landing.conversationId)
    } catch (error) {
      // Older Hosts keep their last accessible Main as the landing page.
      if (!stopped && epoch === conversationEpoch) clearRevokedRead(error)
    } finally {
      if (root?.getAttribute('data-startup-pending') === attempt) root.removeAttribute('data-startup-pending')
    }
  }

  const refresh = async ({ poll = false } = {}) => {
    const epoch = conversationEpoch
    let checkingAccess = false
    let checkingBridge = false
    try {
      const bridge = clientBridge()
      checkingBridge = Boolean(bridge)
      const connection = bridge ? await bridge.status() : { connected: false }
      checkingBridge = false
      if (stopped || epoch !== conversationEpoch) return
      const previous = view.getSnapshot().connection
      if (previous && runtimeConnectionKey(previous) !== runtimeConnectionKey(connection)) {
        return changeConnection(connection)
      }
      if (connection.connected && previous?.connected) {
        const granted = connection.capabilities ?? []
        const before = previous.capabilities ?? []
        if (before.length !== granted.length || before.some(capability => !granted.includes(capability))) {
          return changeConnection(connection, !granted.includes('command'))
        }
      }
      if (!stopped) view.set(state => ({ ...state, connection }))
      if (connection.connected) {
        checkingAccess = true
        await bridge.events()
        checkingAccess = false
      }
      if (stopped || epoch !== conversationEpoch) return
      const current = view.getSnapshot()
      const binding = current.binding ?? await productCall('open')
      if (!current.conversationsLoaded) {
        const request = ++conversationRequest
        try {
          const result = await readConversationList(binding.instanceId, current,
            () => !stopped && epoch === conversationEpoch && request === conversationRequest)
          if (!result || stopped || epoch !== conversationEpoch || request !== conversationRequest) return
          if (current.conversationId && (current.conversationId !== result.conversationId || current.conversationScope !== result.conversationScope)) {
            view.set(state => ({ ...state, ...resetConversation(), ...result }))
            void refresh()
            return
          }
          view.set(state => ({ ...state, binding: state.binding ?? binding, ...result }))
        } catch (error) {
          if (stopped || epoch !== conversationEpoch || request !== conversationRequest || clearRevokedRead(error)) return
          if (binding.conversationId || current.organization) throw error
          view.set(state => ({ ...state, binding, conversations: [{ conversationId: 'main' }],
            conversationId: 'main', conversationsLoaded: error.code === 'UNAVAILABLE' }))
        }
      }
      if (stopped || epoch !== conversationEpoch) return
      const now = Date.now()
      if (current.conversationsLoaded) organizer.poll()
      if (emptyNavigation(view.getSnapshot())) return
      if (coldStart) {
        coldStart = false
        void landOnStartup(epoch)
      }
      workDetails.poll()
      monitor.poll()
      if (!poll || now >= nextMemberPoll) void refreshMembers(binding)
      if ((current.route === 'work' || current.settingsOpen) && !boardFlight && (!poll || now >= nextBoardPoll)) void refreshBoard(binding)
      if (!poll || now >= nextMainPoll || mainBusy(current) || current.mainInput?.getSnapshot().pending || mainVoice.getSnapshot().phase !== 'off') {
        await refreshMain(binding)
      }
      if (stopped || epoch !== conversationEpoch) return
      if (!connection.connected && !current.binding && !view.getSnapshot().settingsOpen) void refreshModelSettings(binding)
      if (!connection.connected && !view.getSnapshot().directoryOptions) await loadDirectories(binding)
      else if (connection.connected && !view.getSnapshot().directoryOptions?.execution) {
        const execution = await productCall('execution-options', { instanceId: binding.instanceId })
        if (!stopped && epoch === conversationEpoch) view.set(state => ({ ...state, directoryOptions: { directories: [], execution } }))
      }
      if (stopped || epoch !== conversationEpoch) return
      if (!poll || now >= nextObservationPoll) {
        await loadObservations(binding)
        if (stopped || epoch !== conversationEpoch) return
        nextObservationPoll = Date.now() + 1500
      }
      if (view.getSnapshot().observationQuery && (!poll || now >= nextRoleObservationPoll)) {
        await loadRoleObservations(binding)
        nextRoleObservationPoll = Date.now() + 5000
      }
      const selected = view.getSnapshot().selectedObservation
      if (selected && (!poll || current.route === 'observe' || current.route === 'router')) await loadObservation(binding, selected)
    } catch (error) {
      if (stopped || epoch !== conversationEpoch || clearRevokedRead(error)) return
      const failure = checkingBridge ? 'bridge' : connectionFailure(error)
      if (failure) { monitor.lost(failure); return }
      // Electron may drop a remote error's code. Hide the last snapshot until the Host confirms access again.
      if (checkingAccess) navigate({ ...resetConversation(), conversations: [], organization: null, archiveUndo: null, conversationScope: null, conversationCursor: null, conversationsLoaded: false, error: mainInputError(error) })
      else view.set(state => ({ ...state, error: mainInputError(error) }))
    }
  }

  ctx.effect(() => {
    let timer
    const poll = async () => {
      const state = view.getSnapshot()
      if (state.surface === 'product' && document.visibilityState !== 'hidden') await refresh({ poll: true })
      if (stopped) return
      const current = view.getSnapshot()
      clearTimeout(timer)
      timer = setTimeout(poll, document.visibilityState === 'hidden' || current.surface !== 'product' ? 2000 : 750)
    }
    const wake = () => {
      if (stopped || document.visibilityState === 'hidden' || view.getSnapshot().surface !== 'product') return
      clearTimeout(timer)
      nextMainPoll = 0
      void poll()
    }
    const loseConnection = () => monitor.lost('offline')
    window.addEventListener('offline', loseConnection)
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    void poll()
    return () => {
      stopped = true
      memberFlight?.controller.abort()
      releaseInputs(false)
      clearTimeout(timer)
      window.removeEventListener('offline', loseConnection)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, 'superagent: follow the shared Main')

  const followUpCopy = status => ({ queued: t('Follow-up queued'), persisted: t('Follow-up persisted'),
    delivering: t('Follow-up delivery started'), ready: t('Direction completed'), waiting: t('Direction waiting'),
    'handed-back': t('Direction handed back'), stopped: t('Direction blocked by stop'),
    expired: t('Follow-up delivery expired') })[status] ?? status
  const receiptCopy = status => ({ routing: t('Router is routing'), accepted: t('Accepted by Router'), rejected: t('Not accepted'),
    missing: t('Work receipt unavailable.') })[status] ?? status
  const healthFailureDetail = health => [health?.errorMessage, health?.errorCode].filter(Boolean).join(' · ')
  const sourceStatusCopy = status => ({ pending: t('Waiting for Main'), presented: t('Reviewed by Main'),
    delegated: t('Delegated by Main'), discarded: t('Dismissed by Main') })[status] ?? status
  const deliveryCopy = status => ({ pending: t('Delivery pending'), sent: t('Delivery sent'),
    dropped: t('Delivery dropped'), unknown: t('Delivery needs reconciliation') })[status] ?? status
  const deliveryPurposeCopy = purpose => ({ acknowledgement: t('Acknowledgement'), answer: t('Answer'),
    attention: t('Question'), result: t('Result'), policy: t('Policy update') })[purpose] ?? purpose
  const conditionCopy = state => ({ open: t('Pull request open'), draft: t('Pull request draft'),
    merged: t('Pull request merged'), closed: t('Pull request closed') })[state] ?? state
  const executionTargetCopy = target => ({ 'local-only': t('Local'), 'remote-only': t('Remote only'),
    auto: t('Auto') })[target] ?? target
  const executionSourceCopy = source => ({ default: t('Policy default'), ticket: t('Main request'),
    explicit: t('Exact Environment') })[source] ?? source
  const executionStatusCopy = status => ({ selected: t('Selected'),
    waiting: t('Waiting for an eligible Environment') })[status] ?? status
  const permissionLabels = { read: t('Read access'), write: t('Write access'), search: t('Search access'),
    command: t('Command access'), browser: t('Browser'), mcp: t('MCP'), office: t('Office') }
  const permissionCopy = values => (values ?? []).map(value => permissionLabels[value] ?? t(value)).join(', ')
  const capabilityReasonCopy = reason => {
    const target = /^target ([^ ]+) excludes (local|remote) Environments$/u.exec(reason)
    if (target) return t('target {target} excludes {kind} Environments',
      { target: executionTargetCopy(target[1]), kind: target[2] === 'local' ? t('Local') : t('Remote') })
    if (reason.startsWith('Environment is offline:')) return t('Environment is offline: {reason}',
      { reason: reason.slice('Environment is offline: '.length) })
    if (reason === 'Environment is offline') return t('Environment is offline')
    if (reason === 'Environment version is unverified') return t('Environment version is unverified')
    if (reason === 'Environment fingerprint is unverified') return t('Environment fingerprint is unverified')
    if (reason === 'Environment capacity is unknown') return t('Environment capacity is unknown')
    const missing = /^missing capability: ([^ (]+)(?: \((.+)\))?$/u.exec(reason)
    if (missing) return missing[2]
      ? t('Missing capability: {capability} ({detail})', { capability: t(missing[1]), detail: missing[2] })
      : t('Missing capability: {capability}', { capability: t(missing[1]) })
    const capacity = /^capacity is full \((.+)\)$/u.exec(reason)
    if (capacity) return t('Execution capacity is full ({count}).', { count: capacity[1] })
    return t(reason)
  }
  const handoffStatusCopy = status => ({ requested: t('Handoff requested'), blocked: t('Handoff blocked'),
    flushing: t('Flushing source Session'), switching: t('Switching execution Environment'),
    completed: t('Handoff completed'), prepared: t('Handoff prepared'), verified: t('Handoff copy verified'),
    'handoff-blocked': t('Handoff blocked'), available: t('Handoff available') })[status] ?? status
  const handoffOwnerCopy = owner => ({ worker: roleName('worker'), operator: t('Operator'), human: t('You'),
    host: t('Host') })[owner] ?? t('Unknown')
  const handoffNextStepCopy = nextStep => ({ prepare: t('Choose a target Environment and prepare the work copy.'),
    synchronize: t('Synchronize the prepared changes to the target, then verify the copy.'),
    verify: t('Verify the prepared work copy before handing off.'),
    handoff: t('The copied work is verified. Hand off the same work when ready.'),
    reconcile: t('The Host is reconciling the original execution before switching generations.'),
    continue: t('Continue in the new execution Environment.'),
    resolve: t('Resolve the current handoff blocker.') })[nextStep] ?? t('Review the handoff state.')
  const handoffBlockerCopy = blocker => {
    const excluded = /^The (local|remote) Environment is excluded by the Ticket execution target (.+)$/u.exec(blocker.message)
    if (excluded) return t('The {kind} Environment is excluded by the Ticket execution target {target}.',
      { kind: excluded[1] === 'local' ? t('Local') : t('Remote'), target: executionTargetCopy(excluded[2]) })
    const unknownChange = /^The target has an unlisted change at (.+); it will not be overwritten\.$/u.exec(blocker.message)
    if (unknownChange) return t('The target has an unlisted change at {path}; it will not be overwritten.',
      { path: unknownChange[1] })
    const conflict = /^The target already has a different change at (.+)\.$/u.exec(blocker.message)
    if (conflict) return t('The target already has a different change at {path}.', { path: conflict[1] })
    const mismatch = /^The target content at (.+) does not match the prepared copy\.$/u.exec(blocker.message)
    if (mismatch) return t('The target content at {path} does not match the prepared copy.', { path: mismatch[1] })
    const messages = {
      'target-ineligible': t('The target Environment is not eligible for this handoff.'),
      'source-environment-changed': t('The source Environment changed after the work copy was prepared.'),
      'target-environment-changed': t('The target Environment changed after the work copy was prepared.'),
      'handoff-copy-missing': t('Prepare and verify a work copy before handing off.'),
      'handoff-copy-not-verified': t('The work copy has not been verified.'),
      'handoff-copy-stale': t('The work copy belongs to another execution generation or Environment.'),
      'assignment-changed': t('The work Assignment changed during the handoff.'),
      'source-changed': t('The source work copy changed after preparation.'),
      'target-commit-mismatch': t('The target repository version differs from the source.'),
      'target-missing-change': t('The target is missing a prepared work-copy file.'),
      'target-file-conflict': t('A prepared work-copy file conflicts with the target.'),
      'ticket-ended': t('The work has ended.'),
      'ticket-constrained': t('The work is stopped or waiting for a person.'),
      'ticket-stopping': t('The work has an active stop request.'),
      'waiting-human': t('Answer the current work question before handing off.'),
      'unknown-effect': t('Reconcile an external result before handing off.'),
      'handoff-superseded': t('The source Assignment was replaced before recovery.'),
      'session-flush-failed': t('The source Session could not be flushed.'),
      'handoff-recovery-failed': t('The interrupted handoff could not be reconciled.'),
      'active-turn': t('Wait for the Worker turn to reach a safe boundary.'),
      'active-job': t('Wait for the background job to settle.'),
      'active-subagent': t('Wait for the child Agent to settle.'),
      'active-preview': t('Close the retained preview before handing off.'),
      'handoff-stale': t('The work generation changed during the handoff.'),
      'handoff-revalidation-failed': t('The target or work copy could not be revalidated after flush.'),
      'same-environment': t('Choose a different target Environment.'),
      'no-assignment': t('The work has no active Assignment.'),
      'assignment-not-running': t('The source Assignment is not running.'),
      'ready-report': t('A verified result already ended this Assignment.'),
      'setup-failed': t('The source workspace setup failed.'),
      'processing-paused': t('Processing is paused, so a handoff cannot start.'),
      'WORK_COPY_UNSUPPORTED': t('The work copy uses a format or size outside the safe handoff limits.'),
      'WORK_COPY_GIT_FAILED': t('The work copy could not be inspected safely.'),
    }
    return messages[blocker.code] ?? t('This handoff step is blocked.')
  }
  function MainWorkHandoffPanel({ handoff, control, workBriefId }) {
    const copy = handoff.copy
    return h('section', {
      className: 'bt-main-work-handoff', 'aria-label': t('Execution Environment handoff') },
      h('h3', null, t('Execution Environment handoff')),
      h('p', { role: 'status' }, `${t('Handoff status')}: ${handoffStatusCopy(handoff.status)}`),
      h('p', { className: 'bt-main-work-detail' }, `${t('Responsible')}: ${handoffOwnerCopy(handoff.owner)}`),
      h('p', { className: 'bt-main-work-detail' }, `${t('Next step')}: ${handoffNextStepCopy(handoff.nextStep)}`),
      handoff.blockers?.length ? h('ul', { className: 'bt-main-work-handoff-blockers' }, handoff.blockers.map(blocker =>
        h('li', { key: `${blocker.code}:${blocker.message}` },
          `${handoffBlockerCopy(blocker)} · ${t('Responsible')}: ${handoffOwnerCopy(blocker.nextOwner)}`))) : null,
      copy ? h('div', { className: 'bt-main-work-handoff-copy' },
        h('p', null, `${t('Source')}: ${copy.source.id} · ${copy.source.root}`),
        h('p', null, `${t('Target')}: ${copy.target.id} · ${copy.target.root}`),
        h('p', null, `${t('Base version')}: ${copy.baseCommit.slice(0, 12)} · ${t('Changed files')}: ${copy.files.length}`
          + ` · ${copy.totalBytes} ${t('bytes')}`),
        h('ul', { 'aria-label': t('Prepared work-copy files') }, copy.files.map(file =>
          h('li', { key: file.path }, h('code', null, file.path), ` · ${t(file.state)} · ${file.bytes} ${t('bytes')}`)))) : null,
      h('button', { type: 'button', className: 'bt-soft', 'data-open-work': control.workItemId,
        onClick: event => workDetails.open(event.currentTarget, {
          workItemId: control.workItemId, workBriefId, ticketId: control.ticketId,
          directionVersion: control.ticketVersion, section: 'migration',
        }) }, t('Execution Environment handoff')))
  }
  function MainWorkCard({ work, onEvidence, showEvidence = false }) {
    const state = useView()
    const canCommand = !state.connection?.connected || state.connection.capabilities.includes('command')
    const [controlBusy, setControlBusy] = useState(null)
    const [controlError, setControlError] = useState(null)
    const [toolFactsBusy, setToolFactsBusy] = useState(false)
    const [toolFactsError, setToolFactsError] = useState(null)
    const control = work.control
    const [artifactBusy, setArtifactBusy] = useState(null)
    const [artifactError, setArtifactError] = useState(null)
    const downloadArtifact = async artifact => {
      if (!state.binding) return
      setArtifactBusy(artifact.path); setArtifactError(null)
      try {
        const data = await readProductArtifact(productCall, state.binding.instanceId, work.brief.workItemId, artifact.path, state.conversationId)
        offerDownload(data, artifact.path.split(/[\\/]/u).at(-1) || 'artifact')
      } catch (error) { setArtifactError(t(error.message)) }
      finally { setArtifactBusy(null) }
    }
    const assignment = control?.assignment
    const handoff = control?.handoff
    const runControl = async endpoint => {
      if (!state.binding || !control || !assignment && endpoint !== 'work-stop' && endpoint !== 'work-reconcile-stop') return
      setControlBusy(endpoint)
      setControlError(null)
      const payload = { instanceId: state.binding.instanceId, commandId: crypto.randomUUID(),
        workItemId: control.workItemId, ticketId: control.ticketId,
        ...(assignment ? { expectedGeneration: assignment.generation } : {}) }
      if (endpoint === 'work-stop') {
        payload.expectedTicketVersion = control.ticketVersion
        payload.reason = t('Stopped from the Main work card.')
      }
      if (endpoint === 'work-retry') payload.reason = t('Retry requested from the Main work card.')
      try {
        await productCall(endpoint, payload)
        await refreshMain(state.binding)
      } catch (error) {
        setControlError(error.message)
        await refreshMain(state.binding)
      } finally {
        setControlBusy(null)
      }
    }
    const stop = control?.stop
    const openToolFacts = async () => {
      if (!state.binding || !work.receipt.ticketId || toolFactsBusy) return
      const epoch = conversationEpoch
      setToolFactsBusy(true); setToolFactsError(null)
      try {
        const page = await productCall('observe-list', { instanceId: state.binding.instanceId,
          conversationId: state.conversationId ?? 'main', query: work.receipt.ticketId, limit: 100 })
        if (stopped || epoch !== conversationEpoch) return
        const item = page.items.find(candidate => candidate.role === 'worker' && candidate.ticketId === work.receipt.ticketId)
        if (!item) throw new Error(t('Worker activity is unavailable.'))
        openObservation(item)
      } catch (error) { if (epoch === conversationEpoch && !clearRevokedRead(error)) setToolFactsError(error.message) }
      finally { setToolFactsBusy(false) }
    }
    return h(Fragment, null,
      h('details', { className: 'bt-main-work-detail' }, h('summary', null, t('Execution details and receipts')),
      work.brief.configurationRevision ? h('p', { className: 'bt-main-work-id' },
        `${t('Configuration version')} v${work.brief.configurationRevision}`) : null,
      work.brief.target ? h('p', { className: 'bt-main-work-id' },
        `${t('Execution target')}: ${executionTargetCopy(work.brief.target)}`) : null,
      work.brief.capabilities?.length ? h('p', { className: 'bt-main-work-id' },
        `${t('Required capabilities')}: ${permissionCopy(work.brief.capabilities)}`) : null,
      work.brief.directory ? h('p', { className: 'bt-main-work-id' }, `${t('Work directory')}: ${work.brief.directory}`) : null,
      work.executionLocation ? h('p', { className: 'bt-main-work-id' },
        `${t('Bound Environment')}: ${work.executionLocation.kind === 'remote' ? t('Remote') : t('Local')}`
        + `${work.executionLocation.deviceId ? ` · ${t('Device')}: ${work.executionLocation.deviceId}` : ''}`
        + ` · ${t('Directory')}: ${work.executionLocation.root}`
        + `${work.executionLocation.version ? ` · ${t('Version')}: ${work.executionLocation.version}` : ''}`) : null,
      work.executionSelection ? h('div', { className: 'bt-main-work-detail' },
        h('p', null, `${t('Selection basis')}: ${executionSourceCopy(work.executionSelection.source)} · ${executionStatusCopy(work.executionSelection.status)}`
          + `${work.executionSelection.reason ? ` · ${capabilityReasonCopy(work.executionSelection.reason)}` : ''}`),
        work.executionSelection.candidates?.length ? h('ul', null, work.executionSelection.candidates.slice(0, 8).map(candidate =>
          h('li', { key: candidate.id }, `${candidate.kind === 'remote' ? t('Remote') : t('Local')} · ${candidate.id}`
            + `${candidate.deviceId ? ` · ${t('Device')}: ${candidate.deviceId}` : ''} · ${candidate.eligible ? t('Eligible') : t('Not eligible')}`
            + `${candidate.permissions?.length ? ` · ${t('Capabilities')}: ${permissionCopy(candidate.permissions)}` : ''}`
            + `${candidate.reasons?.length ? ` · ${candidate.reasons.map(capabilityReasonCopy).join('; ')}` : ''}`))) : null) : null,
      h('p', { className: 'bt-main-work-id' }, `${t('Receipt')}: ${receiptCopy(work.receipt.status)}`),
      work.receipt.ticketId ? h('p', { className: 'bt-main-work-id' }, `${t('Ticket')} ${work.receipt.ticketId}`) : null,
      control ? h('p', { className: 'bt-main-work-id' }, `${t('Ticket version')}: ${control.ticketVersion}`) : null,
      assignment ? h('p', { className: 'bt-main-work-id' }, `${t('Execution version')}: ${assignment.generation}`) : null,
      work.update?.summary && work.update.summary !== work.outcome?.summary ? h('p', null, hostText(work.update.summary)) : null,
      control && handoff ? h(MainWorkHandoffPanel, { handoff, control, workBriefId: work.brief.id }) : null),
      stop ? h('p', { className: 'bt-main-work-detail' }, stop.pendingDeviceConfirmation
        ? t('Stopping · waiting for device cancellation confirmation.')
        : stop.state === 'stopping' ? t('Stopping · waiting for the current execution to become quiet.')
        : stop.cancellationConfirmedAt ? t('Stopped · execution cancellation confirmed.')
          : t('Stopped · cancellation confirmation is unavailable.')) : null,
      stop?.pendingDeviceConfirmation && canCommand ? h('button', { type: 'button', className: 'bt-soft',
        disabled: Boolean(controlBusy), onClick: () => runControl('work-reconcile-stop') },
      controlBusy === 'work-reconcile-stop' ? t('Checking device stop…') : t('Check device stop')) : null,
      controlError ? h('p', { className: 'bt-main-error', role: 'alert' }, controlError) : null,
      h('p', { className: 'bt-main-work-detail' }, `${t('Constraints')}: ${work.brief.constraints || t('Not recorded')}`),
      h('p', { className: 'bt-main-work-detail' }, `${t('Acceptance criteria')}: ${work.brief.acceptanceCriteria || t('Not recorded')}`),
      work.followUps?.length ? h('div', { className: 'bt-main-work-followups', 'aria-label': t('Follow-up history') },
        work.followUps.map(followUp => h('div', { key: followUp.id, className: 'bt-main-work-followup' },
          h('p', null, `${t('Direction v{version}', { version: followUp.directionVersion })}: ${followUpCopy(followUp.status)}`),
          h('p', { className: 'bt-main-work-detail' }, followUp.text),
          h('p', { className: 'bt-main-work-detail' },
            `${followUp.persisted ? t('Input persisted') : t('Input not yet persisted')} · ${followUp.adopted
              ? t('Direction adopted by Worker') : t('Direction not yet adopted')}`),
          followUp.displayReason
            ? h('p', { className: 'bt-main-work-detail' }, `${t('Reason')}: ${followUp.displayReason}`) : null))) : null,
      work.outcome ? h('div', { className: 'bt-main-work-result' },
        h('p', null, work.outcome.reportId ? work.outcome.summary : hostText(work.outcome.summary)),
        h('p', { className: 'bt-main-work-detail' }, `${t('Verification')}: ${work.outcome.reportId ? work.outcome.evidence : hostText(work.outcome.evidence)}`),
        h('p', { className: 'bt-main-work-detail' }, `${t('Next step')}: ${hostText(work.outcome.nextStep)}`),
        work.outcome.view ? h(ProductWorkView, { title: work.outcome.view.title, view: work.outcome.view.view }) : null,
        work.outcome.artifacts.map(artifact => h('p', { key: artifact.path, className: 'bt-main-work-artifact' },
          h('code', null, artifact.path), ' ', h('span', null, `${artifact.bytes} ${t('bytes')} · ${artifact.sha256.slice(0, 12)}`),
          artifact.reference && !state.connection?.connected ? h('button', { type: 'button', className: 'bt-soft',
            disabled: artifactBusy === artifact.path, onClick: () => void downloadArtifact(artifact) },
          artifactBusy === artifact.path ? t('Loading…') : t('Download')) : null))) : null,
      artifactError ? h('p', { className: 'bt-main-error', role: 'alert' }, artifactError) : null,
      toolFactsError ? h('p', { className: 'bt-main-error', role: 'alert' }, toolFactsError) : null,
      control && canCommand ? h('div', { className: 'bt-main-work-controls' },
        control.permissions.canStop ? h('button', { type: 'button', className: 'bt-soft',
          disabled: Boolean(controlBusy), onClick: () => runControl('work-stop') },
        controlBusy === 'work-stop' ? t('Stopping…') : t('Stop work')) : null,
        assignment && control.permissions.canResume ? h('button', { type: 'button', className: 'bt-soft',
          disabled: Boolean(controlBusy), onClick: () => runControl('work-resume') },
        controlBusy === 'work-resume' ? t('Resuming…') : t('Resume work')) : null,
        assignment && control.permissions.canRetry ? h('button', { type: 'button', className: 'bt-soft',
          disabled: Boolean(controlBusy), onClick: () => runControl('work-retry') },
        controlBusy === 'work-retry' ? t('Retrying…') : t('Retry work')) : null) : null,
      work.receipt.status === 'accepted' && work.receipt.ticketId ? h('div', { className: 'bt-main-work-evidence-actions' },
        h('button', { type: 'button', className: 'bt-soft', onClick: () => onEvidence(work) }, t('View original request')),
        h('button', { type: 'button', className: 'bt-soft', disabled: toolFactsBusy, onClick: () => void openToolFacts() },
          toolFactsBusy ? t('Loading…') : t('View tool facts'))) : null,
      showEvidence && state.mainEvidenceWorkItemId === work.brief.workItemId ? h(MainEvidence) : null)
  }

  function MainEvidence() {
    const state = useView()
    const evidence = state.mainEvidence
    if (!evidence) return state.mainEvidenceError ? h('p', { role: 'alert', className: 'bt-main-error' }, state.mainEvidenceError)
      : state.mainEvidenceLoading ? h('p', { role: 'status' }, t('Loading…')) : null
    return h('section', { className: 'bt-main-evidence', 'aria-label': t('Original request evidence') },
      h('div', { className: 'bt-main-evidence-head' }, h('div', null,
        h('strong', null, t('Original request evidence')), h('p', null, t(evidence.goal))),
      h('span', null, t(evidence.pagination.truncated ? 'Partial evidence' : 'Complete evidence'))),
      h('pre', null, redactObservationText(evidence.text)),
      state.mainEvidenceError ? h('p', { role: 'alert', className: 'bt-main-error' }, state.mainEvidenceError) : null,
      evidence.pagination.truncated ? h('button', { type: 'button', className: 'bt-soft', disabled: state.mainEvidenceLoading,
        onClick: () => void loadMainEvidence(state.binding, { brief: evidence }, { append: true }) },
      state.mainEvidenceLoading ? t('Loading…') : t('Load more evidence')) : null)
  }

  function MainAttachmentLinks({ attachments }) {
    const state = useView()
    const [error, setError] = useState(null)
    const download = async attachment => {
      setError(null)
      try {
        const data = await readProductAttachment(productCall, state.binding.instanceId, attachment.id)
        offerDownload(data, attachment.name, attachment.mediaType)
      } catch (failure) { setError(failure.message) }
    }
    return h('div', { className: 'bt-main-message-attachments', 'aria-label': t('Attached files') },
      attachments.map(attachment => h('button', { key: attachment.id, type: 'button', className: 'bt-soft',
        disabled: Boolean(state.connection?.connected), onClick: () => void download(attachment) },
      `${t('Download')} ${attachment.name} · ${attachment.bytes} ${t('bytes')}`)),
      error ? h('p', { role: 'alert', className: 'bt-main-error' }, error) : null)
  }

  function MainPreparationCard({ preparation }) {
    const state = useView()
    const [expanded, setExpanded] = useState(false)
    return h('article', { className: 'bt-main-work', 'aria-label': t('Prepared review') },
      h('div', { className: 'bt-main-work-head' }, h('strong', null, t('Prepared review')),
        h('span', { className: 'bt-main-work-status' }, preparation.ruleId)),
      h('p', { className: 'bt-main-work-detail' }, preparation.summary),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'aria-expanded': expanded,
        onClick: () => setExpanded(value => !value) }, t(expanded ? 'Hide review' : 'Review')),
      expanded ? h(PreparationPage, { runId: preparation.id, state }) : null)
  }

  function MainSourceCard({ source, instanceId, onRefresh, canCommand }) {
    const [receipts, setReceipts] = useState(source.deliveries ?? [])
    const [receiptCursor, setReceiptCursor] = useState(source.deliveryCursor ?? null)
    const [receiptsBusy, setReceiptsBusy] = useState(false)
    const [receiptsError, setReceiptsError] = useState(null)
    const [reconciling, setReconciling] = useState(null)
    const receiptPagesLoaded = useRef(false)
    useEffect(() => {
      setReceipts(current => {
        const merged = new Map(current.map(receipt => [`${receipt.ticketId}:${receipt.id}:${receipt.sequence}`, receipt]))
        for (const receipt of source.deliveries ?? []) merged.set(`${receipt.ticketId}:${receipt.id}:${receipt.sequence}`, receipt)
        return [...merged.values()].sort((left, right) => right.createdAt - left.createdAt || right.sequence - left.sequence
          || left.ticketId.localeCompare(right.ticketId) || left.id.localeCompare(right.id))
      })
      if (!receiptPagesLoaded.current) setReceiptCursor(source.deliveryCursor ?? null)
    }, [source.deliveries, source.deliveryCursor])
    const loadEarlierReceipts = async () => {
      if (!receiptCursor || receiptsBusy) return
      receiptPagesLoaded.current = true
      setReceiptsBusy(true); setReceiptsError(null)
      try {
        const page = await productCall('source-deliveries', { instanceId, sourceId: source.id, after: receiptCursor, limit: 10 })
        setReceipts(current => {
          const merged = new Map(current.map(receipt => [`${receipt.ticketId}:${receipt.id}:${receipt.sequence}`, receipt]))
          for (const receipt of page.items) merged.set(`${receipt.ticketId}:${receipt.id}:${receipt.sequence}`, receipt)
          return [...merged.values()].sort((left, right) => right.createdAt - left.createdAt || right.sequence - left.sequence
            || left.ticketId.localeCompare(right.ticketId) || left.id.localeCompare(right.id))
        })
        setReceiptCursor(page.cursor ?? null)
      } catch (error) { setReceiptsError(error.message) }
      finally { setReceiptsBusy(false) }
    }
    const reconcile = async receipt => {
      if (reconciling) return
      setReconciling(receipt.id); setReceiptsError(null)
      try {
        await productCall('reconcile-delivery', { instanceId, commandId: `reconcile:${receipt.ticketId}:${receipt.id}:${receipt.sequence}`,
          ticketId: receipt.ticketId, deliveryId: receipt.id })
        await onRefresh()
      } catch (error) { setReceiptsError(error.message) }
      finally { setReconciling(null) }
    }
    const scheduled = source.sourceInstanceId.startsWith('schedule:')
    const feishu = source.sourceInstanceId.startsWith('feishu:')
    const im = source.sourceInstanceId.startsWith('im:')
    return h('article', { className: 'bt-main-source', 'data-source-id': source.id, tabIndex: -1,
      'aria-label': t(im ? 'Paired IM message' : scheduled ? 'Scheduled occurrence' : feishu ? 'Feishu source request' : 'GitHub source request') },
      h('div', { className: 'bt-main-work-head' }, h('strong', null, t(im ? 'Paired IM message' : scheduled ? 'Scheduled occurrence' : feishu ? 'Feishu request' : 'GitHub request')),
        h('span', { className: 'bt-main-work-status', role: 'status' }, sourceStatusCopy(source.state))),
      h('p', { className: 'bt-main-work-detail' }, `${source.objectId} · @${source.authorId}`),
      h('p', { className: 'bt-main-work-detail' }, source.text),
      h('code', { className: 'bt-main-source-reference' }, source.reference),
      source.lastError ? h('p', { className: 'bt-main-error', role: 'status' }, `${t('Main source failed')}: ${source.lastError}`) : null,
      receipts.length ? h('div', { className: 'bt-main-source-deliveries', 'aria-label': t('Delivery receipts') },
        receipts.map(delivery => h('div', {
          key: `${delivery.ticketId}:${delivery.id}:${delivery.sequence}`, className: delivery.state === 'unknown' ? 'bt-main-error' : 'bt-main-work-detail',
        },
        h('p', null, `${deliveryPurposeCopy(delivery.purpose)}: ${deliveryCopy(delivery.state)}${delivery.reason ? ` · ${delivery.reason}` : ''}`),
        h('p', null, `${delivery.destination.sourceInstanceId} · ${delivery.destination.eventId}${delivery.destination.threadId ? ` · ${delivery.destination.threadId}` : ''} · @${delivery.destination.actorId}`),
        canCommand && (delivery.state === 'unknown' || (delivery.state === 'pending' && delivery.attempts > 0)) ? h('button', { type: 'button', className: 'bt-soft',
          disabled: reconciling === delivery.id, onClick: () => void reconcile(delivery) },
        reconciling === delivery.id ? t('Reconciling…') : t('Reconcile delivery')) : null)),
        receiptCursor ? h('button', { type: 'button', className: 'bt-soft', disabled: receiptsBusy,
          onClick: () => void loadEarlierReceipts() }, receiptsBusy ? t('Loading…') : t('Load earlier receipts')) : null,
        receiptsError ? h('p', { className: 'bt-main-error', role: 'status' }, receiptsError) : null) : null,
      !feishu && source.conditions.length ? h('div', { className: 'bt-main-source-deliveries', 'aria-label': t('Pull request conditions') },
        source.conditions.map(condition => h('p', { key: `${condition.ticketId}:${condition.number}`, className: 'bt-main-work-detail' },
          `#${condition.number}: ${conditionCopy(condition.state)}${condition.reason ? ` · ${condition.reason}` : ''}`))) : null)
  }

  function quoteMessage(text) {
    const input = document.getElementById('main-message')
    const active = view.getSnapshot().mainInput
    if (!active || !input || input.disabled || input.readOnly) return t('Main input is unavailable.')
    const { draft } = active.getSnapshot()
    const next = `${draft.text}${draft.text ? '\n\n' : ''}${text.replace(/^/gmu, '> ')}\n\n`
    if (next.length > input.maxLength) return t('The quote exceeds the input limit.')
    active.update({ draft: { ...draft, text: next } })
    input.focus({ preventScroll: true })
  }

  function MainDelegations({ works, history, onQuote, showEvidence = false }) {
    const state = useView()
    return h(DelegationCards, { works, history, onQuote, onRole: shellActions.openRoleCard,
      renderDetails: work => h(WorkDetailButton, { details: workDetails, item: { workItemId: work.brief.workItemId ?? work.brief.id,
        workBriefId: work.brief.id, ticketId: work.receipt.ticketId, directionVersion: work.control?.ticketVersion, goal: work.brief.goal } }),
      renderItem: work => h(MainWorkCard, { work, showEvidence,
        onEvidence: selected => { if (state.binding) void loadMainEvidence(state.binding, selected) } }) })
  }

  const mainReadingPositions = new WeakMap()
  function MainConversation({ composerOnly = false, session, sessionEvents } = {}) {
    useModelSlots()
    const state = useView()
    const canCommand = !state.connection?.connected || state.connection.capabilities.includes('command')
    const voiceState = useSyncExternalStore(mainVoice.subscribe, mainVoice.getSnapshot)
    useEffect(() => {
      if (!state.restoreMainFocus || !state.mainInput || state.conversationCreating) return
      const input = document.getElementById('main-message')
      if (!focusAvailable(input)) return
      input.focus({ preventScroll: true, focusVisible: true })
      // A newly created Session briefly renders product history before the native composer mounts.
      if (composerOnly || !nativeSession || usesProductHistory(state)) {
        view.set(current => ({ ...current, restoreMainFocus: false }))
      }
    }, [state.restoreMainFocus, state.mainInput, state.conversationCreating])
    const history = linkedMessages(state.messages, state.works, state.sources)
    const onQuote = canCommand ? quoteMessage : undefined
    const turnCards = projectTurnCards(state)
    const renderCards = cards => cards ? h(Fragment, null,
      cards.sources.map(source => h(MainSourceCard, { key: source.id, source, instanceId: state.binding?.instanceId, onRefresh: refresh, canCommand })),
      cards.preparations.map(preparation => h(MainPreparationCard, { key: preparation.id, preparation })),
      h(MainDelegations, { works: cards.works, history, onQuote, showEvidence: composerOnly })) : null
    const input = state.mainInput
    const compose = useMainInput(input ?? idleMainInput)
    const { attachments, uploading, sending } = compose
    const onDictationChange = useCallback(dictating => input?.update({ dictating }), [input])
    const pending = input?.pendingRequest()
    const directoryBusy = compose.directoryBusy || state.directoryBusy
    const setSendError = error => input?.update({ error })
    const [speakingId, setSpeakingId] = useState(null)
    useEffect(() => () => {
      if (composerOnly && nativeQuestion(view.getSnapshot())) mainVoice.pause()
      else mainVoice.close()
      window.speechSynthesis?.cancel()
    }, [composerOnly, input])
    useEffect(() => {
      if (state.settingsOpen) return
      const acknowledge = () => {
        if (!document.hasFocus() || document.visibilityState === 'hidden' || view.getSnapshot().settingsOpen) return
        view.set(current => {
          const readReplyId = current.messages.findLast(message => message.role === 'main')?.id ?? null
          return current.readReplyId === readReplyId ? current : { ...current, readReplyId }
        })
      }
      acknowledge()
      window.addEventListener('focus', acknowledge)
      document.addEventListener('visibilitychange', acknowledge)
      return () => {
        window.removeEventListener('focus', acknowledge)
        document.removeEventListener('visibilitychange', acknowledge)
      }
    }, [state.settingsOpen])
    const scroll = useRef(null)
    const follow = useRef(true)
    const restoreHeight = useRef(null)
    const nativeOpening = composerOnly && session?.openState !== 'open'
    useLayoutEffect(() => {
      if (!input || nativeOpening) return
      const node = composerOnly ? document.querySelector('[data-conversation-scroll]') : scroll.current
      if (!node) return
      // The input outlives a page switch, but is discarded when the conversation's access scope changes.
      const position = mainReadingPositions.get(input)
      follow.current = position?.follow ?? rememberedMainFollow
      if (!follow.current) node.scrollTop = position?.top ?? rememberedMainScrollTop
      const remember = () => {
        rememberedMainScrollTop = node.scrollTop
        rememberedMainFollow = node.scrollHeight - node.scrollTop - node.clientHeight < 80
        follow.current = rememberedMainFollow
        mainReadingPositions.set(input, { top: node.scrollTop, follow: follow.current })
      }
      node.addEventListener('scroll', remember)
      return () => node.removeEventListener('scroll', remember)
    }, [composerOnly, input, nativeOpening])
    const location = useMainLocation({ state, input, compose, canCommand, call: productCall, loadDirectories,
      onManage: (page, trigger) => shellActions.openSettings(page, { trigger }) })
    useEffect(() => {
      if (restoreHeight.current !== null && scroll.current && !state.messagesLoading) {
        scroll.current.scrollTop = restoreHeight.current.top + scroll.current.scrollHeight - restoreHeight.current.height
        restoreHeight.current = null
      } else if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
    }, [state.messages.length, state.messagesLoading])
    useEffect(() => {
      const node = scroll.current
      if (!node || !window.ResizeObserver) return
      const observer = new window.ResizeObserver(() => {
        if (follow.current && !node.contains(document.activeElement)) node.scrollTop = node.scrollHeight
      })
      observer.observe(node.firstElementChild)
      return () => observer.disconnect()
    }, [])
    const speakReply = message => {
      if (speakingId === message.id) { window.speechSynthesis.cancel(); setSpeakingId(null); return }
      const text = plainSpeech(message.text)
      if (!text || !window.speechSynthesis) return
      window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.lang = /[\u3400-\u9fff]/u.test(text) ? 'zh-CN' : 'en-US'
      utterance.onend = () => setSpeakingId(current => current === message.id ? null : current)
      utterance.onerror = utterance.onend
      window.speechSynthesis.speak(utterance)
      setSpeakingId(message.id)
    }
    const send = async text => {
      if (!input || input !== view.getSnapshot().mainInput || !canCommand) throw new Error(t('Main is unavailable.'))
      if (pending && pending.request.text === text) return input.send()
      return input.send({ text, ...location.request(),
        ...(compose.workerProfiles ? { workerProfiles: compose.workerProfiles } : {}),
        ...(attachments.length ? { attachments: attachments.map(attachment => attachment.id) } : {}) })
    }
    const sendText = async text => {
      try {
        await send(text)
        return true
      } catch (error) { setSendError(mainInputError(error)); return false }
    }
    const latestSend = useRef(send)
    latestSend.current = send
    const startVoice = microphone => {
      setSendError(null)
      if (speakingId) {
        window.speechSynthesis?.cancel()
        setSpeakingId(null)
      }
      mainVoice.start(text => latestSend.current(text), microphone)
    }
    const stopping = state.activeTurn?.status === 'stopping' || Boolean(compose.stopping && compose.stopping === state.activeTurn?.messageId)
    const stop = async () => {
      if (!input || !state.activeTurn || input !== view.getSnapshot().mainInput) return
      mainVoice.pause()
      await input.stop(state.activeTurn.messageId)
      if (!stopped && input === view.getSnapshot().mainInput) await refreshMain(state.binding)
    }
    const modelAuthFailure = ['ACCOUNT_TOKEN_INVALID', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_SIGNED_OUT',
      'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'PROVIDER_AUTH_FAILED', 'AUTH'].includes(state.health?.errorCode)
    const degraded = state.health?.state === 'degraded' && !(state.mainModelSetup && modelAuthFailure)
      && !(composerOnly && sessionEvents?.entries.findLast(({ event }) => event.type === 'turn/end')?.event.data.reason?.kind === 'failed')
    const statuses = useSyncExternalStore(nativeStatus?.subscribe ?? noopSubscribe, nativeStatus?.getSnapshot ?? noEvents)
    const status = statuses?.get(state.binding?.mainSessionId)
    // A temporary product surface can mount before the native Session has opened.
    const historyReady = composerOnly ? emptyNativeMain(session, sessionEvents, state.binding?.mainSessionId)
      : !nativeSession || usesProductHistory(state)
    const showWelcome = input && historyReady && emptyMainHistory(state) && !degraded && !state.modelSettingsError
      && !status?.pendingInteraction && !status?.running && !compose.error && !compose.lastAccepted && !compose.receipts.length
      && state.surface === 'product' && state.route === 'main' && !state.connectOpen && !state.signInOpen
    const blank = showWelcome ? h(MainWelcome, {
      key: 'blank:' + input.key, input, state, currentLocation: location.current,
      composing: Boolean(compose.draft.text || attachments.length || uploading || sending || compose.pending || stopping
        || voiceState.phase !== 'off' || compose.dictating),
    }) : null
    const latestTurn = history.visible.findLast(message => message.role !== 'system')
    const failedTurn = degraded && latestTurn?.status === 'failed' ? latestTurn : null
    const failureDetail = failedTurn?.errorMessage && !state.health.errorMessage
      ? { ...state.health, errorMessage: failedTurn.errorMessage } : state.health
    const healthWarning = degraded && [t(state.connection?.connected
      ? 'Main model failed. Ask the Host operator to check the model and provider configuration.'
      : 'Main model failed. Check the model and provider credentials in Settings.'), healthFailureDetail(failureDetail)].filter(Boolean).join(' ')
    const composer = h(MainComposer, { key: input?.key, onSend: sendText, onStop: canCommand && state.activeTurn ? stop : undefined,
      busy: sending, stopping, replying: mainBusy(state), activeMessageId: state.activeTurn?.messageId,
      pending, selection: input?.selection, messages: state.messages, receipts: compose.receipts, native: composerOnly,
      renderAttachments: items => h(MainAttachmentLinks, { attachments: items }),
      directoryBusy, ready: location.ready, readOnly: !canCommand || !input,
      error: compose.error ?? state.error ?? (composerOnly && degraded ? healthWarning : null),
      errorAction: canCommand && pending?.request.text !== undefined && !sending ? () => void sendText(pending.request.text) : undefined,
      value: compose.draft.text, onValueChange: text => input?.update({ draft: { text } }),
      voice: voiceState, onVoiceStart: state.binding ? startVoice : undefined,
      onVoicePause: () => mainVoice.pause(), onVoiceResume: startVoice, onVoiceClose: mainVoice.close,
      attachments, uploading, environmentId: location.environmentId, onRemoveAttachment: input?.removeAttachment,
      onRetryAttachment: item => input?.retryAttachment(item, location.uploadEnvironmentId),
      dictationActive: !state.settingsOpen && !state.connectOpen && !state.signInOpen && state.route === 'main', onDictationChange,
      speechRemote: () => ctx.get('remote.speech') ?? undefined,
      checkVoice: state.binding ? () => productCall('voice-capabilities', { instanceId: state.binding.instanceId,
        conversationId: state.conversationId ?? 'main' }) : undefined,
      onVoiceSettings: state.connection?.connected ? undefined : (page, trigger) => shellActions.openSettings(page, { trigger }),
      onFiles: input && !pending && location.uploadEnvironmentId
        ? files => void input.addFiles(files, location.uploadEnvironmentId) : undefined,
      workerProfiles: state.binding && input && !state.connection?.connected ? h(WorkerProfiles, {
        instanceId: state.binding.instanceId, disabled: sending || Boolean(pending), value: compose.workerProfiles,
        onChange: workerProfiles => input.update({ workerProfiles }),
      }) : null,
      directoryControl: location.directoryControl })
    const showModelSetup = state.binding && !state.connection?.connected
    let modelChoice
    if (showModelSetup && state.mainModelSetup) {
      modelChoice = h(SuperagentModelChoice, { initialExpanded: guideAction?.expanded, setup: state.mainModelSetup, saveKey: saveSetupKey,
        instanceId: state.binding.instanceId, options: state.modelSelection.options, readFailed: state.modelSettingsError,
        chooseModel: ref => chooseMainModel(state.binding, state.modelSelection, ref),
        refreshModels: () => refreshModelSettings(state.binding), focusMain: focusMainInput,
        signIn: canSignIn() ? openSignIn : undefined,
        openModels: event => shellActions.openSettings('providers', { trigger: event.currentTarget }),
        openRoles: event => shellActions.openSettings('roles', { trigger: event.currentTarget, modelGuide: true }) })
    } else if (showModelSetup && state.modelSettingsError) {
      modelChoice = h('div', { className: 'bt-superagent-model-dock' },
        h('p', { className: 'bt-main-error', role: 'alert' }, t('Could not check which models are available.')),
        h('button', { className: 'bt-model-chip', type: 'button', onClick: () => {
          focusMainInput()
          view.set(current => ({ ...current, modelSettingsError: false }))
          void refreshModelSettings()
        } }, t('Retry')))
    } else if (showModelSetup && state.mainModelSetup === undefined) {
      modelChoice = h('div', { className: 'bt-superagent-model-dock' },
        h('p', { className: 'bt-main-status', role: 'status' }, t('Checking model setup…')))
    }
    if (composerOnly) {
      const entries = sessionEvents?.entries ?? []
      const userEvents = entries.filter(({ event }) => event.type === 'user/message')
      const visible = new Set(userEvents.map(({ event }) => event.data.id))
      const unplaced = projectNativeTurnCards(state, visible, true)
      return h('div', { className: 'bt-native-main-input' },
        h(WorkReturn, { details: workDetails }),
        state.messages.filter(message => isMainHandoff(message) && handoffAnchor(message, entries) === undefined)
          .map(message => h(MainHandoff, { key: message.id, message, current: state.binding?.generation })),
        h(FeishuSourceStatus, { instanceId: state.binding?.instanceId, call: productCall }),
        state.binding && !state.connection?.connected ? h(ChatSecrets, { binding: state.binding, call: productCall }) : null,
        unplaced.works.length || unplaced.sources.length || unplaced.preparations.length ? h('details', { className: 'bt-native-turn-cards' },
          h('summary', null, t('Work, sources and preparations')), renderCards(unplaced)) : null,
        h(MainQuestions, { state }), blank, modelChoice, composer)
    }
    const title = conversationTitle(state.conversations.find(item => item.conversationId === state.conversationId))
    return h('section', { className: 'bt-main-conversation bt-workbench-panel', 'aria-label': roleName('main') },
      h(Header, { title },
        state.connection?.connected ? h('span', { className: 'bt-main-remote', title: state.connection.address },
          t('Remote Host') + ' · ' + state.connection.client.label) : null,
        state.health?.queuedInputs ? h('span', { className: 'bt-main-health-detail', role: 'status' },
          t('{count} inputs queued', { count: state.health.queuedInputs })) : null),
      degraded && !failedTurn ? h('p', { className: 'bt-main-health-warning', role: 'alert' }, healthWarning) : null,
      h(WorkReturn, { details: workDetails }),
      h('div', { className: 'bt-main-history', ref: scroll },
        h('div', { className: 'bt-main-messages' },
          !state.messagesComplete && state.messageBefore ? h('button', { type: 'button', className: 'bt-soft bt-main-history-more',
            disabled: state.messagesLoading, onClick: async () => {
              follow.current = false
              restoreHeight.current = { height: scroll.current.scrollHeight, top: scroll.current.scrollTop }
              await loadEarlierMessages(state.binding)
            } }, state.messagesLoading ? t('Loading…') : t('Load earlier messages')) : null,
          blank,
          history.visible.map(message => h('div', { key: message.id, 'data-main-message-id': message.id },
            isMainHandoff(message) ? h(MainHandoff, { message, current: state.binding?.generation }) : message.role === 'system'
              ? h('div', { className: 'bt-main-system-fact', role: 'status' },
                h('span', null, t('System fact')), h('p', null, message.text))
              : h('div', null,
                message.source ? h('p', { className: 'bt-main-source-label' },
                  message.source.kind === 'client' ? `${t('Client')} · ${message.source.clientId}`
                    : message.source.kind === 'schedule' ? `${t('Scheduled occurrence')} · ${message.source.objectId}`
                      : `${t(message.source.kind === 'im' ? 'IM' : message.source.kind === 'feishu' ? 'Feishu' : 'GitHub')} · @${message.source.authorId} · ${message.source.objectId}`) : null,
                h(ProductChatRow, { kind: message.role === 'main' ? 'bot' : 'user', text: message.text, message,
                  workIds: history.byMessage.get(message.id), onQuote },
                  h(MessageForkMenu, { state, message, onFork: forkConversation, onSelect: selectConversation }),
                  voiceState.phase === 'off' && message.role === 'main' && message.text && window.speechSynthesis
                    ? h('button', { type: 'button', className: 'bt-soft bt-main-read-aloud',
                      onClick: () => speakReply(message) }, t(speakingId === message.id ? 'Stop reading' : 'Read aloud')) : null),
                message.role === 'user' && message.id.startsWith('main-input-')
                  ? h('span', { className: 'bt-main-input-status' }, mainInputStatus(message.status)) : null,
                message.attachments?.length ? h(MainAttachmentLinks, { attachments: message.attachments }) : null,
                message.status === 'failed' ? h('p', { className: 'bt-main-error', role: 'status' },
                  [t('Main could not finish this reply. Your message is saved.'),
                    message === failedTurn ? healthWarning : message.errorMessage].filter(Boolean).join(' ')) : null),
            renderCards(turnCards.byMessage.get(message.id)))),
          !state.connection?.connected ? h(FeishuSourceStatus, { instanceId: state.binding?.instanceId, call: productCall }) : null,
          state.binding && !state.connection?.connected ? h(ChatSecrets, { binding: state.binding, call: productCall }) : null,
          renderCards(turnCards.unplaced),
          h(MainQuestions, { state }),
          h(MainEvidence))),
      modelChoice, composer)
  }

  function ObservationConversation() {
    const state = useView()
    const [copyState, setCopyState] = useState('idle')
    const [detailCopyState, setDetailCopyState] = useState('idle')
    const observation = state.observation
    const back = state.observationReturn === 'router' && state.selectedObservation?.role === 'router'
      ? { action: openRouterOverview, label: t('Back to Router') }
      : null
    const openDetail = (detailId, append = false) => {
      if (state.binding && state.selectedObservation) {
        void loadObservationDetail(state.binding, state.selectedObservation, detailId, { append })
      }
    }
    const copy = async () => {
      if (!observation || !state.binding) return
      try {
        await navigator.clipboard.writeText(JSON.stringify({ ...observation, instanceId: state.binding.instanceId }, null, 2))
        setCopyState('copied')
        setTimeout(() => setCopyState('idle'), 1600)
      } catch {
        setCopyState('failed')
      }
    }
    const copyDetail = async () => {
      if (!state.observationDetail) return
      try {
        await navigator.clipboard.writeText(state.observationDetail.text)
        setDetailCopyState('copied')
        setTimeout(() => setDetailCopyState('idle'), 1600)
      } catch {
        setDetailCopyState('failed')
      }
    }
    return h('section', { className: 'bt-observation', 'aria-label': t('Read-only work activity') },
      h('header', { className: 'bt-observation-header' },
        back ? h('button', { type: 'button', className: 'bt-soft', onClick: back.action }, back.label) : null,
        state.selectedObservation ? h('div', { className: 'bt-observation-heading' },
          h('span', { className: 'bt-observation-role' }, roleName(observation?.role === 'router' ? 'router' : 'worker')),
          h('strong', null, observation?.title ?? state.selectedObservation.title)) : h('strong', null, t('Work activity')),
        h('span', { className: 'bt-observation-readonly' }, t('Read-only'))),
      h('div', { className: 'bt-observation-body' },
        h(ActivityNavigation),
        state.observationLoading && !observation ? h('p', { role: 'status', className: 'bt-main-status' }, t('Loading history…')) : null,
        state.observationError ? h('p', { role: 'alert', className: 'bt-main-error' }, state.observationError) : null,
        observation ? h('div', { className: 'bt-observation-content' },
          h('div', { className: 'bt-observation-summary' },
            h('div', null, h('p', { className: 'bt-observation-status', role: 'status' },
              `${statusCopy(observation.status)}${observation.generation && !observation.current ? ` · ${t('Historical generation')}` : ''}`),
              h('p', null, t(observation.summary)),
              h('p', { className: 'bt-main-work-detail' }, `${t('Next step')}: ${t(observation.nextStep)}`)),
              observation.historyStatus === 'missing' ? h('p', { className: 'bt-main-error', role: 'alert' },
                t('The Session history is missing. Durable work facts remain available.')) : null,
              observation.historyStatus === 'not-started' ? h('p', { className: 'bt-main-status', role: 'status' },
                t('The assigned Session has not started.')) : null,
            h('div', { className: 'bt-observation-actions' },
              h('button', { type: 'button', className: 'bt-soft', onClick: copy },
                copyState === 'copied' ? t('Copied') : copyState === 'failed' ? t('Copy failed') : t('Copy details')))),
          h('dl', { className: 'bt-observation-facts' }, observation.facts.map((fact, index) => h('div', { key: `${fact.label}:${index}` },
            h('dt', null, t(fact.label)), h('dd', null,
              h('span', null, t(fact.value)),
              fact.detailId ? h('button', { type: 'button', className: 'bt-soft bt-observation-detail-open',
                onClick: () => openDetail(fact.detailId) },
              `${t('View full detail')}${fact.detailBytes ? ` · ${fact.detailBytes} ${t('bytes')}` : ''}`) : null)))),
          state.observationDetail ? h('section', { className: 'bt-observation-detail', 'aria-label': t('Full detail') },
            h('div', { className: 'bt-observation-detail-head' }, h('h2', null, t(state.observationDetail.label)),
              h('span', null, `${state.observationDetail.bytes} ${t('bytes')}`)),
            h('pre', null, redactObservationText(state.observationDetail.text)),
            h('div', { className: 'bt-observation-detail-actions' },
              state.observationDetail.hasMore ? h('button', { type: 'button', className: 'bt-soft',
                disabled: state.observationDetailLoading, onClick: () => openDetail(state.observationDetail.detailId, true) },
              state.observationDetailLoading ? t('Loading…') : t('Load more detail')) : null,
              h('button', { type: 'button', className: 'bt-soft', onClick: copyDetail },
                detailCopyState === 'copied' ? t('Copied') : detailCopyState === 'failed' ? t('Copy failed') : t('Copy loaded detail'))),
            state.observationDetailError ? h('p', { role: 'alert', className: 'bt-main-error' }, state.observationDetailError) : null) : null,
          observation.generations.length > 1 ? h('section', { className: 'bt-observation-generations', 'aria-label': t('Assignment generations') },
            h('h2', null, t('Assignment generations')),
            observation.generations.map(generation => h('button', { key: generation.assignmentId, type: 'button',
              className: 'bt-observation-generation', 'aria-current': generation.current ? 'true' : undefined,
              'aria-pressed': generation.generation === observation.generation ? 'true' : 'false',
              disabled: generation.generation === observation.generation,
              onClick: () => {
                if (!state.binding || !state.selectedObservation) return
                view.set(current => ({ ...current, observationGeneration: generation.generation, observationDetail: null,
                  observationDetailError: null }))
                void loadObservation(state.binding, state.selectedObservation, { reset: true })
              } },
            h('span', null, generation.generation), h('span', null,
              `${generation.configurationRevision ? `${t('Configuration')} v${generation.configurationRevision} · ` : ''}${generation.current ? t('Current generation') : t('Historical generation')}`),
            h('span', null, statusCopy(generation.state))))) : null,
          h('section', { className: 'bt-observation-history', 'aria-label': t('Observation history') },
            h('h2', null, t('Observation history')),
            observation.events.length ? observation.events.map(event => h('article', { key: event.seq, className: 'bt-observation-event' },
              h('div', { className: 'bt-observation-event-head' },
                h('span', null, event.kind === 'user-message' ? t('Input') : event.kind === 'assistant-message' ? t('Response')
                  : event.kind === 'tool-call' ? t('Tool call') : event.kind === 'tool-result' ? t('Tool result') : t('Turn')),
                h('time', null, event.time ? new Date(event.time).toLocaleTimeString() : '')),
              h('p', null, event.kind === 'tool-call' ? t('Called {tool}.', { tool: event.tool ?? 'tool' })
                : event.kind === 'tool-result' ? t(event.isError ? 'Tool call failed.' : 'Tool call completed.')
                  : event.kind === 'turn' && event.reason ? t('Turn ended: {reason}.', { reason: event.reason })
                    : redactObservationText(event.text)),
              event.detail ? h('p', { className: 'bt-main-work-detail' }, redactObservationText(event.detail)) : null,
              event.thinking ? h('details', { className: 'bt-observation-thinking' },
                h('summary', null, t('Thinking process')),
                h('div', { className: 'bt-think-text' }, redactObservationText(event.thinking)),
                event.thinkingDetailId ? h('button', { type: 'button', className: 'bt-soft bt-observation-detail-open',
                  onClick: () => openDetail(event.thinkingDetailId) },
                `${t('View full detail')} · ${event.thinkingBytes} ${t('bytes')}`) : null) : null,
              event.detailId ? h('button', { type: 'button', className: 'bt-soft bt-observation-detail-open',
                onClick: () => openDetail(event.detailId) },
              `${t('View full detail')}${event.detailBytes ? ` · ${event.detailBytes} ${t('bytes')}` : ''}`) : null,
              event.argumentKeys?.length ? h('p', { className: 'bt-main-work-detail' }, `${t('Arguments')}: ${event.argumentKeys.join(', ')}`) : null))
              : h('p', { className: 'bt-main-status' }, observation.historyStatus === 'missing'
                ? t('The Session history is missing. Durable work facts remain available.')
                : observation.historyStatus === 'not-started' ? t('The assigned Session has not started.')
                  : t('No execution history has been recorded yet.')),
            observation.hasMore ? h('button', { type: 'button', className: 'bt-soft bt-observation-more', onClick: () => {
              if (state.binding && state.selectedObservation) void loadObservation(state.binding, state.selectedObservation, { older: true })
            } }, t('Load more history')) : null)) : null))
  }

  function ActivityNavigation() {
    const state = useView()
    const [search, setSearch] = useState(state.observationQuery)
    const timer = useRef(null)
    useEffect(() => () => clearTimeout(timer.current), [])
    const changeSearch = value => {
      setSearch(value)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        if (!state.binding) return
        view.set(current => ({ ...current, observationQuery: value, observationCursor: null }))
        void loadObservations(state.binding, { reset: true })
      }, 180)
    }
    return h('nav', { className: 'bt-main-nav', 'aria-label': t('Work activity') },
      h('div', { className: 'bt-observation-search' },
        h('label', { htmlFor: 'work-observation-search' }, t('Find activity')),
        h('input', { id: 'work-observation-search', type: 'search', value: search, placeholder: t('Search Router and Worker history'),
          onChange: event => changeSearch(event.currentTarget.value) })),
      h('div', { className: 'bt-observation-nav-head' },
        h('span', null, t('Work activity')), h('span', null, t('Read-only'))),
      state.observations.length ? state.observations.map(item => h('button', {
        key: item.id,
        type: 'button',
        className: 'bt-observation-nav-item',
        'aria-current': state.route === 'observe' && state.selectedObservation?.id === item.id ? 'page' : undefined,
        onClick: () => openObservation(item),
      }, h('span', { className: 'bt-observation-role' }, roleName(item.role === 'router' ? 'router' : 'worker')),
        h('span', { className: 'bt-observation-nav-copy' }, h('strong', null, item.title), h('span', null, statusCopy(item.status)))))
        : h('p', { className: 'bt-observation-empty' }, t('No Router or Worker activity yet.')),
      state.activityError ? h('p', { role: 'alert', className: 'bt-main-error' }, state.activityError) : null,
      state.observationCursor ? h('button', { type: 'button', className: 'bt-soft bt-observation-more',
        disabled: state.activityLoading, onClick: () => { if (state.binding) void loadObservations(state.binding, { append: true }) } },
      state.activityLoading ? t('Loading…') : t('Load more activity')) : null)
  }

  function ClientSettings({ binding }) {
    const call = useDeviceCall(productCall)
    const [clients, setClients] = useState(null)
    const [gateway, setGateway] = useState(null)
    const [refresh, setRefresh] = useState(0)
    const [failed, setFailed] = useState(false)
    const [label, setLabel] = useState('')
    const [readOnly, setReadOnly] = useState(false)
    const [issued, setIssued] = useState(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)
    const pending = useRef(null)
    const load = async () => {
      try {
        const list = await call('clients-list', { instanceId: binding.instanceId })
        if (!Array.isArray(list)) throw new Error()
        setClients(list)
        setFailed(false)
      } catch {
        setClients(null)
        setFailed(true)
      }
    }
    useEffect(() => {
      let active = true
      setGateway(null)
      void load()
      void call('client-gateway-status', { instanceId: binding.instanceId }).then(status => {
        if (active) setGateway(status?.instanceId === binding.instanceId ? status : false)
      }).catch(() => { if (active) setGateway(false) })
      return () => { active = false }
    }, [binding.instanceId, call, refresh])
    const enroll = async event => {
      event.preventDefault()
      if (!label.trim() || busy) return
      setBusy(true); setError(null); setIssued(null)
      try {
        const capabilities = readOnly ? ['read'] : ['read', 'command']
        if (!pending.current || pending.current.label !== label.trim() || pending.current.readOnly !== readOnly) {
          pending.current = { commandId: crypto.randomUUID(), label: label.trim(), readOnly }
        }
        const result = await call('client-enroll', { instanceId: binding.instanceId, commandId: pending.current.commandId,
          label: pending.current.label, capabilities })
        pending.current = null
        setLabel('')
        if (result.token) setIssued(result.token)
        else setError(t('This enrollment already completed. Its credential cannot be shown again; revoke it and create a new client.'))
        await load()
      } catch { setError(t('Could not finish the request. Check the Host connection and try again.')) }
      finally { setBusy(false) }
    }
    const revoke = async client => {
      if (busy || !window.confirm([client.label, client.id, t('Revoke this client’s access now?')].join(' · '))) return
      setBusy(true); setError(null); setIssued(null)
      try {
        await call('client-revoke', { instanceId: binding.instanceId,
          commandId: `revoke-client:${client.id}`, clientId: client.id, reason: 'Revoked from the product settings.' })
        invalidateEvidence()
        await load()
      } catch { setError(t('Could not finish the request. Check the Host connection and try again.')) }
      finally { setBusy(false) }
    }
    return h(Card, { title: t('Authorized clients') },
      !clientBridge() ? h('p', { className: 'bt-ps-description' }, t('Web session · {address}', { address: window.location.origin })) : null,
      gateway ? h('div', { className: 'bt-ps-description', role: 'status', style: { overflowWrap: 'anywhere' } },
        h('strong', null, t('Client Gateway · {instance}', { instance: gateway.instanceId })),
        h('div', null, gateway.enabled ? [t(gateway.addressType === 'loopback' ? 'Loopback' : 'Network address'), gateway.url,
          gateway.secure ? 'TLS' : t('Local HTTP')].join(' · ') : t('Desktop gateway disabled'))) : null,
      failed || gateway === false ? h('div', { className: 'bt-ps-actions', role: 'alert' },
        t(failed ? 'Could not load this setting.' : 'Host status unavailable'),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: () => {
          setFailed(false); setClients(null); setGateway(null); setRefresh(value => value + 1)
        } }, t('Retry'))) : null,
      !clients && !failed ? h('p', { role: 'status' }, t('Loading…')) : null,
      clients && h('form', { className: 'bt-main-client-form', onSubmit: event => { void enroll(event) } },
        h('label', { htmlFor: 'client-label' }, t('Client name')),
        h('input', { id: 'client-label', className: 'bt-bs-input', value: label, maxLength: 128, required: true, disabled: busy,
          onChange: event => setLabel(event.currentTarget.value) }),
        h('label', { htmlFor: 'client-scope' }, t('Client access')),
        h(MenuSelect, { id: 'client-scope', label: t('Client access'), value: readOnly ? 'read' : 'command', disabled: busy,
          onChange: value => setReadOnly(value === 'read'),
          options: [{ value: 'command', label: t('Read and command') }, { value: 'read', label: t('Read-only') }] }),
        h('button', { type: 'submit', className: 'bt-soft', disabled: busy || !label.trim() }, t('Issue credential'))),
      issued ? h('div', { className: 'bt-main-client-issued', role: 'status' },
        h('p', null, t('This credential is shown once. Transfer it to the desktop client securely.')),
        h('input', { type: 'password', readOnly: true, value: issued, 'aria-label': t('Issued client credential') }),
        h('button', { type: 'button', className: 'bt-soft', onClick: () => {
          void navigator.clipboard.writeText(issued).catch(() => setError(t('Could not copy the credential.')))
        } }, t('Copy credential'))) : null,
      error ? h('p', { className: 'bt-main-error', role: 'alert' }, error) : null,
      clients?.map(client => h('div', { key: client.id, className: 'bt-main-client-row' },
        h('div', null, h('strong', null, client.label), h('span', null, client.id),
          h('span', null, client.revokedAt ? t('Revoked') : client.grants[0]?.capabilities.includes('command') ? t('Read and command') : t('Read-only'))),
        client.revokedAt ? null : h('button', { type: 'button', className: 'bt-soft', disabled: busy,
          onClick: () => { void revoke(client) } }, t('Revoke')))))
  }

  function ProductSettings({ binding, onClose, onModelReady, initialPage, renderSlot }) {
    const viewState = useView()
    const remote = Boolean(viewState.connection?.connected)
    const scope = JSON.stringify([viewState.connectionGeneration, runtimeConnectionKey(viewState.connection),
      viewState.conversationScope, binding.instanceId, binding.mainId, binding.generation])
    const [snapshot, setSnapshot] = useState(null)
    const [draft, setDraft] = useState(null)
    const [base, setBase] = useState(null)
    const [baseRevision, setBaseRevision] = useState(null)
    const [roleProblem, setRoleProblem] = useState(null)
    const [efforts, setEfforts] = useState({})
    const [error, setError] = useState(null)
    const [notice, setNotice] = useState(null)
    const [conflict, setConflict] = useState(null)
    const [directoryNotice, setDirectoryNotice] = useState('')
    const [directoryRefresh, setDirectoryRefresh] = useState(false)
    const savedRevision = useRef(0)
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [refreshFailed, setRefreshFailed] = useState(false)
    const mainModelField = useRef(null)
    const rebaseFocus = useRef(false)
    const rolesRetry = useRef(null)
    const guideLanding = useRef(Boolean(onModelReady))
    const guideRoles = useRef(Boolean(onModelReady))
    const draftRef = useRef(draft)
    const draftVersion = useRef(0)
    const savingRef = useRef(false)
    const loadRequest = useRef(0)
    const clone = value => JSON.parse(JSON.stringify(value))
    const roleRows = ROLE_IDS.map(id => [id, roleName(id)])
    const refOf = model => `${model.provider}/${model.model}`
    const roleRef = role => role?.model && refOf(role.model)
    const mainRef = roleRef(draft?.main)
    const routerRef = roleRef(draft?.router)
    const workerRef = roleRef(draft?.worker)
    useEffect(() => {
      if (remote || !snapshot) return
      const refs = new Set([mainRef, routerRef, workerRef].filter(Boolean))
      const controller = new AbortController()
      setEfforts({})
      for (const ref of refs) {
        const request = { instanceId: binding.instanceId, ...modelRoute(ref) }
        void productCall('settings-efforts', request, controller.signal).then(value => {
          if (!controller.signal.aborted) setEfforts(current => ({ ...current, [ref]: value }))
        }).catch(() => { /* The Host verifies saved levels against the effective route. */ })
      }
      return () => controller.abort()
    }, [binding.instanceId, remote, snapshot?.providers, mainRef, routerRef, workerRef])
    const applySnapshot = (value, preserve = false) => {
      setSnapshot(value)
      if (!preserve) {
        const nextDraft = clone(value.roles)
        draftRef.current = nextDraft
        draftVersion.current += 1
        setDraft(nextDraft)
        setBase(clone(value.roles))
        setBaseRevision(value.revision)
      }
    }
    const load = async ({ preserve = false } = {}) => {
      const request = ++loadRequest.current
      if (!preserve) setLoading(true)
      try {
        const value = await readModelSettings(binding, 50)
        if (request !== loadRequest.current) return false
        applySnapshot(value, preserve)
        setError(null)
        return true
      } catch (failure) {
        if (request === loadRequest.current && failure.name !== 'AbortError') setError(failure.message)
        return false
      } finally {
        if (request === loadRequest.current) setLoading(false)
      }
    }
    useEffect(() => {
      if (!remote) void load({ preserve: draftRef.current !== null })
      else setLoading(false)
      return () => { loadRequest.current++ }
    }, [binding.instanceId, remote, viewState.catalogGeneration])
    useEffect(() => {
      if (guideLanding.current && mainModelField.current) {
        guideLanding.current = false
        mainModelField.current.focus()
      }
    }, [loading, draft])
    useEffect(() => {
      if (!saving && rebaseFocus.current) {
        rebaseFocus.current = false
        mainModelField.current?.focus()
      }
    }, [saving, draft])
    const updateRole = (role, change) => {
      if (savingRef.current || !draftRef.current) return
      const current = draftRef.current
      const next = resolveRoleModels({ ...current, [role]: { ...current[role], ...change } })
      draftVersion.current += 1
      draftRef.current = next
      setDraft(next)
      setRoleProblem(null)
      setNotice(null)
    }
    const updateModel = async (role, ref) => {
      if (savingRef.current || !draftRef.current) return
      const profile = draftRef.current[role]
      if (role !== 'main' && ref === 'main') {
        updateRole(role, { modelSource: 'main' })
        return
      }
      updateRole(role, { model: { ...profile.model, ...modelRoute(ref) },
        ...(role === 'main' ? {} : { modelSource: 'custom' }) })
    }
    const updateEffort = (role, effort) => {
      const model = { ...draftRef.current[role].model }
      if (effort) model.effort = effort
      else delete model.effort
      updateRole(role, { model })
    }
    const refreshSavedRoles = async (returnToMain = true) => {
      try {
        const latest = await readModelSettings(binding, 50)
        if (rolesRetry.current?.matches(':focus')) mainModelField.current?.focus()
        setRefreshFailed(false)
        if (latest.revision > savedRevision.current) {
          setConflict(latest)
          setNotice(null)
          return false
        }
        applySnapshot(latest, true)
        if (returnToMain && guideRoles.current && !mainModelSetup(latest)) onModelReady()
        return true
      } catch {
        setRefreshFailed(true)
        return false
      }
    }
    const retrySavedRoles = async () => {
      if (savingRef.current) return
      savingRef.current = true
      setSaving(true)
      try { await refreshSavedRoles() }
      finally { savingRef.current = false; setSaving(false) }
    }
    const save = async (returnToMain = true) => {
      if (savingRef.current || conflict || refreshFailed) return false
      const problem = roleInstructionsProblem(draftRef.current)
      setRoleProblem(problem)
      if (problem) return false
      const submitted = clone(draftRef.current)
      const submittedVersion = draftVersion.current
      savingRef.current = true
      setSaving(true); setError(null); setNotice(null)
      try {
        const value = await productCall('settings-save', { instanceId: binding.instanceId, commandId: crypto.randomUUID(),
          expectedRevision: baseRevision, roles: submitted })
        invalidateEvidence()
        const editedDuringSave = draftVersion.current !== submittedVersion
        const nextDraft = editedDuringSave ? rebaseRoleDraft(submitted, draftRef.current, value.roles) : clone(value.roles)
        setSnapshot(current => ({ ...current, ...value, providers: current.providers, history: current.history }))
        setBase(clone(value.roles)); setDraft(nextDraft); draftRef.current = nextDraft
        setBaseRevision(value.revision)
        savedRevision.current = value.revision
        draftVersion.current += 1
        setConflict(null)
        setNotice(t('Configuration v{revision} is active for new turns.', { revision: value.revision }))
        return await refreshSavedRoles(returnToMain)
      } catch (failure) {
        if (failure.code === 'CONFIG_REVISION_CONFLICT') {
          try { setConflict(await readModelSettings(binding, 50)) }
          catch { setConflict({}) }
          setError(t('The configuration changed elsewhere. Your edits are still here.'))
        } else {
          const role = ROLE_IDS.find(id => failure.message?.startsWith(roleName(id) + ' '))
          if (!role || failure.code !== 'INVALID_CONFIG') setError(failure.message)
          else setRoleProblem({ role, field: failure.message.includes('thinking level') ? 'effort' : 'model' })
        }
      } finally { savingRef.current = false; setSaving(false) }
    }
    const rebase = async trigger => {
      if (savingRef.current) return
      savingRef.current = true
      setSaving(true); setError(null)
      try {
        const latest = await readModelSettings(binding, 50)
        if (!conflict?.roles || latest.revision !== conflict.revision) {
          setConflict(latest)
          return
        }
        const merged = rebaseRoleDraft(base, draft, latest.roles)
        applySnapshot(latest)
        draftRef.current = merged
        draftVersion.current += 1
        setDraft(merged); setBase(clone(latest.roles)); setConflict(null)
        rebaseFocus.current = trigger.matches(':focus')
        setNotice(t('Your changed fields were applied over configuration v{revision}. Review and save.', { revision: latest.revision }))
      } catch (failure) { setError(failure.message) }
      finally { savingRef.current = false; setSaving(false) }
    }
    const refreshAfterPreset = async () => {
      const latest = await readModelSettings(binding, 50)
      applySnapshot(latest)
      setConflict(null)
      setError(null)
    }
    const chooseDefaultDirectory = async path => {
      if (!path || viewState.directoryBusy) return
      view.set(current => ({ ...current, directoryBusy: true, directoryError: null }))
      try {
        const selected = await registerDirectory(binding, path)
        await productCall('directory-default-save', { instanceId: binding.instanceId, commandId: crypto.randomUUID(),
          expectedRevision: viewState.directoryOptions?.default?.revision ?? 0, environmentId: selected.id })
        setDirectoryNotice(t('Saved.'))
        try { await loadDirectories(binding) }
        catch { setDirectoryRefresh(true) }
      } catch (failure) {
        setDirectoryNotice('')
        await loadDirectories(binding).catch(() => {})
        view.set(current => ({ ...current, directoryError: failure.message }))
      }
      finally { view.set(current => ({ ...current, directoryBusy: false })) }
    }
    const modelOptions = modelChoices(snapshot?.providers ?? [], t('No models'))
    const modelCount = modelOptions.filter(option => !option.disabled).length
    const hasModels = modelCount > 0
    const viewWork = target => leaveSettingsFor(() => locateWork(target).catch(reportError))
    const openPluginList = useCallback(() => {
      const current = view.getSnapshot()
      if (!current.settingsOpen || !['built-in-plugins', 'extensions'].includes(current.settingsPage) || current.settingsVisit !== viewState.settingsVisit
        || current.connection?.connected || current.binding?.instanceId !== binding.instanceId) return false
      const navigation = ctx.get('pluginNavigation')
      if (typeof navigation?.openList !== 'function') return false
      navigation.openList()
      closeSettings({ restoreFocus: false })
      return true
    }, [binding.instanceId, viewState.settingsVisit])
    const loadingSettings = loading ? h(SettingsSectionState, { status: 'loading' }) : h(Fragment, null,
      h(SettingsSectionState, { status: 'error', message: error }),
      h('button', { type: 'button', className: 'bt-soft', onClick: () => { void load() } }, t('Retry')))
    const rolesDirty = Boolean(base && draft && ROLE_IDS.some(role => !sameProfile(base[role], draft[role])))
    const discardRoleDraft = () => {
      if (conflict?.roles) applySnapshot(conflict)
      const clean = clone(conflict?.roles ?? base)
      draftRef.current = clean
      draftVersion.current += 1
      setDraft(clean)
      setRoleProblem(null)
      setConflict(null)
      setError(null)
      setNotice(null)
      setRefreshFailed(false)
    }
    const roles = close => draft && !loading ? h(Fragment, null,
            error ? h('p', { className: 'bt-main-error', role: 'alert' }, error) : null,
            viewState.directoryError ? h('p', { className: 'bt-main-error', role: 'alert' }, viewState.directoryError) : null,
            conflict ? h('div', { className: 'bt-main-settings-conflict', role: 'status' },
              h('p', null, t('Settings changed elsewhere. Merge your edits into the latest version, then review and save.')),
              conflict.roles ? h(Fragment, null,
                h('strong', null, t('Latest configuration v{revision}', { revision: conflict.revision })),
                roleRows.map(([role, label]) => {
                  const latest = conflict.roles[role]
                  if (!latest || JSON.stringify(base[role]) === JSON.stringify(latest)) return null
                  return h('div', { key: role, className: 'bt-settings-latest' }, h('strong', null, label),
                    h('code', null, latest.modelSource === 'main' ? t('Follow Main') + ' · ' : '',
                      refOf(latest.model), ' · ', latest.model.effort || t('Provider default')),
                    h('p', null, latest.instructions || t('None')))
                })) : null,
              h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'aria-disabled': saving,
                onClick: event => { void rebase(event.currentTarget) } }, t(conflict.roles ? 'Merge my edits' : 'Retry')),
              conflict.roles ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: saving,
                onClick: discardRoleDraft }, t('Use latest values')) : null) : null,
            notice ? h('p', { className: 'bt-main-status', role: 'status' }, notice) : null,
            refreshFailed ? h('div', null,
              h('p', { className: 'bt-main-status', role: 'status' }, t('Configuration saved. Could not refresh model settings.')),
              h('button', { type: 'button', className: 'bt-soft', ref: rolesRetry, 'aria-disabled': saving,
                onClick: () => { void retrySavedRoles() } }, t('Retry'))) : null,
            h(RoleEditors, { snapshot, base, draft, modelOptions, efforts, saving,
              instanceId: binding.instanceId, call: productCall, remote, ctx, scope, catalogGeneration: viewState.catalogGeneration,
              mainModelField, updateModel, updateEffort, updateRole, problem: roleProblem }),
            h('div', { className: 'bt-actions bt-main-settings-save bt-settings-save' },
              rolesDirty ? h('span', { role: 'status' }, t('Unsaved role changes')) : null,
              h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: saving, onClick: close }, t('Cancel')),
              h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm', 'aria-busy': saving || undefined,
                disabled: saving || Boolean(conflict) || refreshFailed, onClick: () => { void save() } },
                saving ? t('Saving…') : t('Save configuration')))) : loadingSettings
    const providers = ({ navigate }) => h(ProviderSettingsPage, {
      leaveRequest: settingsLeaveRequest,
      catalogGeneration: viewState.catalogGeneration,
      initialProvider: viewState.initialProvider,
      mainRef,
      signIn: canSignIn() ? openSignIn : undefined,
      onChooseMain: draft && !saving && !refreshFailed && !conflict
        ? ref => navigate('roles', { onArrive: () => void updateModel('main', ref) }) : undefined,
      instanceId: binding.instanceId,
      roleRevision: snapshot?.revision,
      call: productCall,
      roles: snapshot ? roleRows.map(([id, label]) => ({ id, label, model: snapshot.roles[id]?.model })) : [],
      onChanged: () => load({ preserve: draft !== null }),
    })
    const pageProps = { binding, call: productCall, remote, readOnly: remote, scope, onRevoked: clearRevokedRead }
    const deviceProps = { ...pageProps, scopeKey: scope, connection: viewState.connection,
      runtime: viewState.runtime, openConnection: shellActions.openConnection }
    const retryDirectories = async () => {
      view.set(current => ({ ...current, directoryBusy: true, directoryError: null }))
      try { await loadDirectories(binding); setDirectoryRefresh(false) }
      catch { /* loadDirectories displays the directory error. */ }
      finally { view.set(current => ({ ...current, directoryBusy: false })) }
    }
    const defaultFolder = workDirectoryRoot(viewState.directoryOptions?.default)
    const directorySettings = h(Fragment, null,
      directoryRefresh ? h('div', { role: 'status' }, t('Saved. Refresh to see the latest values.'),
        h('button', { type: 'button', className: 'bt-soft', onClick: retryDirectories, disabled: viewState.directoryBusy }, t('Retry')))
        : directoryNotice ? h('p', { role: 'status' }, directoryNotice) : null,
      viewState.directoryError ? h('p', { className: 'bt-main-error', role: 'alert' }, viewState.directoryError) : null,
      viewState.directoryOptions ? h(Card, { title: t('Work directories') },
        viewState.directoryOptions.default?.unavailable ? h('p', { role: 'alert', className: 'bt-main-error' },
          t('The saved work directory is unavailable. Choose another directory.')) : null,
        h(Row, { label: t('Default work folder'), hint: defaultFolder ?? t('Choose a folder for new work. You can override it for one request.') },
          h(FolderMenu, { value: defaultFolder, team: true,
            fallbackLabel: t(viewState.directoryOptions.default?.unavailable ? 'Unavailable work directory' : 'No folder'),
            label: t('Default work folder'), actions: directoryActions(binding),
            run: promise => void Promise.resolve(promise).catch(directoryError),
            onPick: chooseDefaultDirectory, disabled: viewState.directoryBusy || directoryRefresh })))
        : viewState.directoryError ? h('button', { type: 'button', className: 'bt-soft', disabled: viewState.directoryBusy,
          onClick: retryDirectories }, t('Retry')) : h(SettingsSectionState, { status: 'loading' }))
    const sharedPages = {
      execution: h(ProductExecutionSettings, { ...deviceProps, onChanged: () => { void loadDirectories(binding) } }),
      workspaces: remote ? h(DeviceSettings, deviceProps) : h(Fragment, null, directorySettings,
        viewState.directoryOptions ? h(ProductWorkspacesSettings, { ...deviceProps,
          directories: viewState.directoryOptions.directories, defaultDirectory: viewState.directoryOptions.default }) : null),
      'remote-clients': h(Fragment, null, h(DeviceSettings, deviceProps), remote ? null : h(ClientSettings, { binding, key: scope })),
      connectors: h(ConnectorSettings, { ...pageProps, key: scope, scopeKey: scope, scope: { role: 'main' } }),
      im: h(ProductImSettings, { ...pageProps, scopeKey: scope }),
      providers: h(ProviderSettingsPage, { key: scope, instanceId: binding.instanceId, call: productCall, readOnly: true }),
      capabilities: h(CapabilitySettings, { ...pageProps, works: viewState.boardItems,
        ...viewState.initialCapability, onOpenWork: openMcpWork,
        environments: viewState.directoryOptions?.execution?.environments }),
    }
    const directoryPages = { connectors: sharedPages.connectors, im: sharedPages.im, capabilities: sharedPages.capabilities }
    const sections = Object.fromEntries(Object.entries(sharedPages).map(([id, content]) =>
      [id, { render: () => content, renderReadOnly: () => content }]))
    const nativeModels = !remote && renderSlot && hasNativeSettings('models')
    const useNativeModels = nativeModels && viewState.nativeModelsOpen
    if (!remote) {
      const localPages = {
        general: directorySettings,
        appearance: h(AppearanceSettings, { ctx }),
        'auxiliary-models': h(AuxiliaryModelSettings, { ...pageProps, leaveRequest: settingsLeaveRequest }),
        'built-in-plugins': h(BuiltinPluginSettings, { ...pageProps, key: scope, ctx, openList: openPluginList }),
        presets: snapshot ? h(ProductPresetSettings, { ...pageProps, settingsRevision: snapshot.revision,
          roleSettings: snapshot, rolesDirty, onApplied: refreshAfterPreset, onReload: refreshAfterPreset }) : loadingSettings,
        memory: h(ProductMemorySettings, { ...pageProps, works: viewState.works, conversations: viewState.conversations,
          conversationId: binding.conversationId ?? viewState.conversationId }),
        'browser-resources': h(ProductBrowserSettings, { ...pageProps, works: viewState.works,
          directoryOptions: viewState.directoryOptions, browserBridge: globalThis.dsSuperagentApp?.browser }),
        'browser-plugin': h(ProductBrowserPluginSettings, pageProps),
        'credential-resources': h(ProductCredentialResourceSettings, { ...pageProps,
          credentialImportBridge: globalThis.dsSuperagentApp?.browser?.credentialImport }),
        'chat-secrets': h(ProductChatSecretSettings, pageProps),
        phone: h(ProductPhoneConnectorSettings, pageProps),
        'operation-policy': h(ProductOperationPolicySettings, { ...pageProps, approvalId: viewState.approvalId }),
        computer: h(ProductComputerSettings, pageProps),
      }
      directoryPages['built-in-plugins'] = localPages['built-in-plugins']
      directoryPages.presets = localPages.presets
      for (const [id, content] of Object.entries(localPages)) sections[id] = { render: () => content }
      sections.roles = { render: ({ close }) => roles(close) }
      sections.providers = { render: props => h(Fragment, null,
        useNativeModels ? renderSlot('settings.section', { close: props.close }, { only: 'models', fallback: providers(props) }) : providers(props),
        nativeModels ? h('button', { type: 'button', className: 'bt-soft', onClick: event => {
          if (!useNativeModels) return openCustomModels(event)
          view.set(current => ({ ...current, nativeModelsOpen: false }))
          void load({ preserve: draft !== null })
        } }, t(useNativeModels ? 'Back to providers' : 'Open DSH model settings')) : null) }
    }
    const extensions = () => h(ExtensionDirectory, { ...pageProps, key: scope, ctx, pages: directoryPages })
    sections.extensions = { render: extensions, renderReadOnly: extensions }
    Object.assign(sections, createAutomationSections({ ...pageProps, works: viewState.works,
      onViewWork: viewWork, openHealth: shellActions.openHealth }))
    const overview = {
      loading, snapshot, modelSettingsError: viewState.modelSettingsError, retryModels: () => void load({ preserve: !!draft }),
      needsModel: !loading && snapshot !== null && !hasModels,
      modelCount,
      defaultDirectory: viewState.directoryOptions ? viewState.directoryOptions.default ?? null : undefined,
      signIn: canSignIn() ? openSignIn : undefined,
      openClassic: classicAvailable(viewState) ? shellActions.openClassic : undefined,
      roles: snapshot ? roleRows.map(([role, label]) => ({ id: role, label,
        model: snapshot.roles[role]?.model ? refOf(snapshot.roles[role].model) : '' })) : [],
    }
    return h(SettingsShell, { onClose, initialPage, renderSlot, sections, overview,
      appearanceContext: remote ? undefined : ctx, appearanceScope: scope,
      appearanceCall: productCall, appearanceInstanceId: binding.instanceId,
      appearanceMainModel: snapshot?.roles?.main?.model,
      backLabel: viewState.route === 'health' ? t('Back to dashboard') : undefined,
      readOnly: remote,
      roleDraft: { dirty: rolesDirty, saving: () => savingRef.current, save: () => save(false), discard: discardRoleDraft }, leaveRequest: settingsLeaveRequest,
      onNavigate: (previous, settingsPage) => {
        view.set(current => ({ ...current, settingsPage, nativeModelsOpen: false }))
        if (previous === 'roles') {
          guideLanding.current = false
          guideRoles.current = false
        }
        if (useNativeModels && previous === 'providers') void load({ preserve: draft !== null })
      } })
  }

  function HealthPage() {
    const state = useView()
    const conversationId = state.conversationId
    const mainId = state.conversations?.find(item => item.conversationId === conversationId)?.mainId ?? state.binding?.mainId
    const key = JSON.stringify([conversationEpoch, state.connectionGeneration, state.conversationScope, state.binding?.actorId])
    return h('section', { className: 'bt-workbench-panel', 'aria-label': t('Dashboard') }, h(Header),
      h(RuntimeHealth, { key, position: healthPosition, runtime: state.runtime, connection: state.connection,
        roleNavigation: state.roleNavigation, mainGeneration: state.binding?.generation,
        openRecent() {
          prepareRecentWork(boardPosition)
          shellActions.openWork()
        },
        openProgress: shellActions.openCollaboration,
        refreshMembers: refreshDashboardMembers, memberStatus: state.memberStatus,
        openContext: () => shellActions.openRoleCard({ id: 'context', role: 'context', conversationId }),
        openModels: trigger => shellActions.openSettings('roles', { trigger }),
        openChannels: (trigger, imOnly) => shellActions.openSettings(imOnly ? 'im' : 'connectors', { trigger }),
        instanceId: state.binding?.instanceId, conversationId, mainId, monitor, call: productCall, onRevoked: clearRevokedRead }))
  }

  function dashboardReturn() {
    if (!healthPosition.returnTo) return null
    return h(DashboardReturn, { onReturn: () => { workDetails.close(false); shellActions.openHealth() } })
  }

  function invalidateEvidence() {
    if (window.Event) window.dispatchEvent(new window.Event('bt-context-evidence-invalidated'))
  }

  async function refreshWork(binding) {
    const epoch = conversationEpoch
    if (boardFlight) await boardFlight
    if (stopped || epoch !== conversationEpoch || binding?.instanceId !== view.getSnapshot().binding?.instanceId) return
    view.set(state => ({ ...state, collaborationSummary: null, workRefresh: (state.workRefresh ?? 0) + 1 }))
    await Promise.all([refreshMain(binding), refreshBoard(binding), refreshMembers(binding)])
  }

  function workScope(state) {
    return JSON.stringify([state.connectionGeneration, state.binding?.instanceId, state.conversationId, state.binding?.mainId])
  }

  function openWorkRole(target) {
    if (target.role === 'main') return selectConversation(target.conversationId ?? view.getSnapshot().conversationId)
    shellActions.openRoleCard({ ...target, id: target.role === 'router' ? 'router' : 'worker:' + target.ticketId,
      routerSelected: target.role === 'router' && Boolean(target.workBriefId) })
  }

  function showWorkRow(workItemId, conversationId) {
    boardPosition.focusItem = workItemId
    if (conversationId && view.getSnapshot().conversationId !== conversationId) boardPosition.change({ scope: 'all' })
    boardPosition.showInList(workItemId)
    shellActions.openWork()
  }

  async function locateWork({ ticketIds = [], workBriefId, workItemId, conversationId } = {}) {
    if (workItemId) return showWorkRow(workItemId, conversationId)
    if (!workBriefId && !ticketIds.length) return shellActions.openWork()
    const state = view.getSnapshot()
    const epoch = conversationEpoch
    const navigation = navigationId
    const cursors = new Set()
    let after
    do {
      const page = await productCall('work-board', { instanceId: state.binding.instanceId, conversationId: state.conversationId,
        scope: 'all', limit: 50, ...(after ? { after } : {}) })
      if (stopped || epoch !== conversationEpoch || navigation !== navigationId || view.getSnapshot().settingsOpen) return
      const row = page.items.find(item => (!workBriefId || item.workBriefId === workBriefId)
        && (!ticketIds.length || ticketIds.includes(item.ticketId)))
      if (row) return showWorkRow(row.id, row.conversationId)
      after = page.cursor
      if (cursors.has(after)) break
      cursors.add(after)
    } while (after)
    reportError(t('This work item is no longer available.'))
  }

  function openMcpWork(work, trigger) {
    const state = view.getSnapshot()
    if (!state.binding || state.connection?.connected) return
    leaveSettingsFor(() => {
      const current = view.getSnapshot()
      if (current.connectionGeneration !== state.connectionGeneration || current.binding?.instanceId !== state.binding.instanceId) return
      if (!['work', 'main', 'collaboration'].includes(current.route)) navigate({ ...noObservationState(), route: 'work' })
      workDetails.open(trigger, { ...work, instanceId: state.binding.instanceId, section: 'mcp' })
    })
  }

  function openCenter(page, target, trigger) {
    const state = view.getSnapshot()
    const origin = trigger && { route: state.route, page: state.collaborationPage, card: state.roleTarget,
      action: trigger.dataset.collabAction, item: trigger.closest('[data-collab-item]')?.dataset.collabItem,
      detail: workDetails.selection.getSnapshot()?.target, section: workDetails.selection.getSnapshot()?.section }
    workDetails.close(false)
    navigate({ ...noObservationState(), route: 'collaboration', collaborationPage: { page, target, origin } })
  }

  function openSource(target, trigger) { openCenter('sources', target, trigger) }
  function openDecision(target, trigger) { openCenter('decisions', target, trigger) }

  function backFromCenter(origin) {
    workDetails.close(false)
    if (origin.card) return shellActions.openRoleCard(origin.card)
    navigate({ route: origin.route, collaborationPage: origin.page })
    const visit = navigationId
    requestAnimationFrame(() => {
      if (stopped || visit !== navigationId) return
      const buttons = [...document.querySelectorAll('[data-collab-action], [data-open-work]')]
      const button = buttons.find(node => origin.item && node.closest('[data-collab-item]')?.dataset.collabItem === origin.item
        && node.dataset.collabAction === origin.action) ?? buttons.find(node => origin.detail && node.dataset.openWork === origin.detail.workItemId)
      const anchor = button ?? document.querySelector('.bt-collab-nav [aria-current], .bt-work-filter, #main-message')
      if (origin.detail && anchor) workDetails.open(anchor, { ...origin.detail, section: origin.section })
      else anchor?.focus()
    })
  }

  function PreparationPage({ state, runId }) {
    const remote = Boolean(state.connection?.connected)
    const canStop = !remote || state.connection.capabilities.includes('command')
    return h(PreparationReview, { runId, instanceId: state.binding.instanceId, scopeKey: workScope(state),
      call: productCall, remote, canStop, readOnly: !canStop, onRevoked: clearRevokedRead,
      onViewWork: target => locateWork(target).catch(reportError), onViewSource: openSource,
      onChanged: () => refreshWork(state.binding) })
  }

  function CollaborationPage() {
    const state = useView()
    const glide = useGlide(state.collaborationPage?.page ?? 'overview', { selector: '[aria-current=page]' })
    if (!state.binding || !state.conversationId) return h(Header)
    const binding = { ...state.binding, conversationId: state.conversationId }
    const { page = 'overview', target = {}, origin } = state.collaborationPage ?? {}
    const common = { binding, scopeKey: workScope(state), call: productCall, onRevoked: clearRevokedRead }
    const open = (target, trigger) => {
      if (target.kind === 'conversation') return selectConversation(target.conversationId)
      if (target.kind === 'preparation') return openCenter('preparations', target, trigger)
      if (target.kind === 'approval' || target.kind === 'question') {
        return openDecision({ kind: target.kind, focusId: target.kind + ':' + (target.approvalId ?? target.attentionId) }, trigger)
      }
      workDetails.open(trigger, { ...target, section: target.kind === 'result' ? 'resultReview' : undefined })
    }
    const sections = [['overview', t('Overview')], ['decisions', t('Pending decisions')], ['sources', t('Sources')], ['preparations', t('Preparations')]]
    let content
    if (page === 'decisions') {
      content = h(DecisionCenter, { ...common, state, edits: questionEdits, redact: redactObservationText,
        openConnectors: trigger => shellActions.openSettings('connectors', { trigger }),
        position: state.journalPosition,
        initialKind: target.kind, focusId: target.focusId, notification: target.notification,
        visit: target.visit, onShowAll: () => openCenter('decisions'),
        onOpen: open, onSettled: async () => {
          await refreshWork(binding)
          await workDetails.read()
        } })
    } else if (page === 'sources') {
      content = h('div', { className: 'bt-work-results' }, h(SourceCenter, { ...common, ticketId: target.ticketId,
        eventId: target.eventId, refreshKey: state.journalPosition, onOpenWork: open,
        onOpenMain: item => selectConversation(item.conversationId) }))
    } else if (page === 'preparations') {
      content = h('div', { className: 'bt-work-results' }, h(PreparationPage, { state, runId: target.runId }))
    } else {
      const initialScope = healthPosition.returnTo?.card === 'progress' ? 'conversation' : 'all'
      content = h(CollaborationOverview, { ...common, initialScope, returnSummary: true, refreshKey: state.workRefresh,
        initialSummary: state.collaborationSummary, position: state.journalPosition, onOpen: open })
    }
    return h(WorkDetailFrame, { details: workDetails, work: true },
      h('section', { className: 'bt-workbench-panel', 'aria-label': t('Collaboration overview') }, h(Header),
        dashboardReturn(),
        h('nav', { className: 'bt-collab-nav', ref: glide.box, 'aria-label': t('Collaboration overview') },
          h('span', { ref: glide.thumb, className: 'bt-collab-indicator', 'aria-hidden': true }),
          origin && h('button', { type: 'button', className: 'bt-soft', onClick: () => backFromCenter(origin) }, t('Back')),
          sections.map(([key, label]) => h('button', { key, type: 'button', className: 'bt-soft', 'data-center': key,
            'aria-current': page === key ? 'page' : undefined, onClick: () => openCenter(key) }, label))), content))
  }

  function WorkPage() {
    const state = useView()
    if (state.route === 'collaboration') return h(CollaborationPage, { key: workScope(state) })
    return h(WorkDetailFrame, { details: workDetails, work: true },
      h('section', { className: 'bt-workbench-panel', 'aria-label': t('Work') }, h(Header),
        dashboardReturn(),
        h(BoardSurface)))
  }

  function ActivityPage() {
    const state = useView()
    return h('section', { className: 'bt-workbench-panel' }, h(Header),
      dashboardReturn(),
      state.roleTarget ? h(RoleConversationView) : h(ObservationConversation))
  }

  function emptyNavigation(state) {
    return Boolean(state.conversationsLoaded && !state.conversationId && state.organization)
  }

  function EmptyConversations() {
    const state = useView()
    return h('div', { className: 'bt-empty-conversations', 'data-workbench-ready': 'empty-conversations' },
      h('p', null, t('No active conversations')),
      state.connection?.connected ? null : h('button', { type: 'button', className: 'bt-soft',
        'aria-busy': state.conversationCreating || undefined, disabled: state.conversationCreating,
        onClick: () => createConversation().catch(reportError) }, t('New conversation')))
  }

  function ProductSurface() {
    const state = useView()
    if (!ctx.layout?.selectPanel) {
      if (state.route === 'health') return h(HealthPage)
      if (state.route === 'work' || state.route === 'collaboration') return h(WorkPage)
      if (state.route !== 'main') return h(ActivityPage)
    }
    if (emptyNavigation(state)) return h('section', { className: 'bt-workbench-panel' }, h(Header), h(EmptyConversations))
    if (state.binding?.conversationId && state.binding.conversationId !== state.conversationId) {
      return h('section', { className: 'bt-workbench-panel' }, h(Header),
        h('p', { className: 'bt-main-status', role: 'status' }, state.error || t('Loading…')))
    }
    return h(WorkDetailFrame, { details: workDetails }, h(MainConversation))
  }

  const nativeViews = createSource(null)
  function SessionViews({ sessionId, useConversationViews, useEntryPins, useStore, setPinned, selectView }) {
    const tabs = useConversationViews(value => value)
    const unpinned = useEntryPins(value => value)
    const active = useStore(state => state.view)
    useLayoutEffect(() => {
      if (sessionId !== view.getSnapshot().binding?.mainSessionId) return
      const entries = tabs.filter(tab => tab.id !== 'chat').map(tab => ({ ...tab,
        pinned: !unpinned.includes(tab.id), active: tab.id === active }))
      nativeViews.set({ entries, sessionId, selectView, setPinned })
      if (pendingView?.sessionId === sessionId) {
        const { id } = pendingView
        pendingView = null
        if (id !== active && tabs.some(tab => tab.id === id)) selectView(id)
      }
      return () => nativeViews.set(last => last?.sessionId === sessionId ? { ...last, selectView: null } : last)
    }, [sessionId, tabs, unpinned, active, selectView, setPinned])
    return null
  }

  function selectNativeView(id) {
    const state = view.getSnapshot()
    const sessionId = state.binding?.mainSessionId
    const native = nativeViews.getSnapshot()
    if (!sessionId || native?.sessionId !== sessionId || usesProductHistory(state)) return
    if (state.route === 'main' && native.selectView) native.selectView(id)
    else pendingView = { id, sessionId }
  }

  const usesProductHistory = state => state.connection?.connected || state.binding?.mainSessionMode === 'product-history'
  const openNativeMain = sessionId => {
    ctx.layout.beginNavigation()
    ctx.uiWorkspace.openSession(sessionId)
  }

  function NativeHeader() {
    const state = useView()
    const status = useSyncExternalStore(nativeStatus?.subscribe ?? noopSubscribe, nativeStatus?.getSnapshot ?? noEvents)
    const waiting = status?.get(state.binding?.mainSessionId)?.pendingInteraction
    return h(Header, null,
      waiting ? h('span', { role: 'status', className: 'bt-main-status', 'data-native-main-question': '' },
        t('Respond to the current session prompt to continue. Queued messages will follow in order.')) : null)
  }

  function NativeComposer({ sessionId, pendingInteraction }) {
    const state = useView()
    const binding = sessionId && ctx.sessions.binding(sessionId)
    const session = useNativeSnapshot(binding?.session)
    const sessionEvents = useNativeSnapshot(binding?.eventSource)
    if (pendingInteraction || sessionId !== state.binding?.mainSessionId) return null
    return h(MainConversation, { composerOnly: true, session, sessionEvents })
  }

  function useNativeSnapshot(source) {
    return useSyncExternalStore(source ? listener => source.subscribe(listener) : noopSubscribe,
      source ? () => source.getSnapshot() : noEvents)
  }

  function NativeTurnCards({ turn, seq }) {
    const state = useView()
    const sessionId = state.binding?.mainSessionId
    const events = useNativeSnapshot(sessionId && ctx.sessions.binding(sessionId)?.eventSource)
    const status = useSyncExternalStore(nativeStatus?.subscribe ?? noopSubscribe, nativeStatus?.getSnapshot ?? noEvents)
    if (!events || state.connection?.connected) return null
    const rows = events.entries.filter(({ event }) => event.seq > (turn.start?.seq ?? -1) && event.seq <= (turn.end?.seq ?? seq))
    const handoffs = state.messages.filter(message => isMainHandoff(message) && Number.isSafeInteger(turn.end?.seq)
      && handoffAnchor(message, events.entries) === turn.end.seq)
      .map(message => h(MainHandoff, { key: message.id, message, current: state.binding.generation }))
    const reply = nativeWorkReply(turn, rows, state.messages)
    if (reply) return h(Fragment, null, h('span', { hidden: true, 'data-native-work-reply': reply.id }), handoffs)
    const ids = new Set(rows.filter(({ event }) => event.type === 'user/message').map(({ event }) => event.data.id))
    const { works, sources, preparations } = projectNativeTurnCards(state, ids)
    const attachments = state.messages.filter(message => ids.has(message.id)).flatMap(message => message.attachments ?? [])
    const forkPoint = nativeForkMessage(state, events.entries, ids, turn)
    const messages = state.messages.filter(message => ids.has(message.id) || message.role === 'main'
      && message.id.startsWith('reply:') && ids.has(message.id.slice('reply:'.length)))
    if (!works.length && !sources.length && !preparations.length && !attachments.length && !messages.length && !forkPoint && !handoffs.length) return null
    const pending = status?.get(state.binding.mainSessionId)?.pendingInteraction
    const history = linkedMessages(state.messages, state.works, state.sources)
    const onQuote = !pending ? quoteMessage : undefined
    return h('div', { className: 'bt-native-turn-cards' },
      forkPoint ? h(MessageForkMenu, { state, message: forkPoint, onFork: forkConversation, onSelect: selectConversation }) : null,
      messages.length ? h('div', { className: 'bt-native-message-actions' },
        messages.map(message => h(MainMessageActions, { key: message.id, message, native: true,
          workIds: message.role === 'main' ? history.byMessage.get(message.id) : undefined,
          label: message.role === 'user' ? t('Input') : roleName('main'), onQuote }))) : null,
      sources.map(source => h(MainSourceCard, { key: source.id, source, instanceId: state.binding.instanceId, onRefresh: refresh, canCommand: true })),
      preparations.map(preparation => h(MainPreparationCard, { key: preparation.id, preparation })),
      attachments.length ? h(MainAttachmentLinks, { attachments }) : null,
      h(MainDelegations, { works, onQuote, showEvidence: true, history }), handoffs)
  }

  const slotEntries = name => ctx.slots.entries?.(name) ?? []
  const modelSlots = ['settings.section', DEEPSEEK_SIGN_IN_SLOT]
  const subscribeModelSlots = listener => {
    const subscriptions = modelSlots.map(name => ctx.slots.subscribe?.(name, listener))
    return () => { for (const unsubscribe of subscriptions) unsubscribe?.() }
  }
  const modelSlotVersion = () => modelSlots.map(name => ctx.slots.getVersion?.(name) ?? 0).join(':')
  const useModelSlots = () => useSyncExternalStore(subscribeModelSlots, modelSlotVersion)
  const hasNativeSettings = id => slotEntries('settings.section').some(entry => entry.options?.id === id)
  const canSignIn = () => slotEntries(DEEPSEEK_SIGN_IN_SLOT).length > 0 && !hasNativeSettings('account')
  const openSignIn = () => {
    const state = view.getSnapshot()
    if (!state.binding || state.connection?.connected || !canSignIn()) return
    signInTrigger = document.activeElement
    view.set({ ...state, signInOpen: true })
  }
  const closeSignIn = () => {
    const state = view.getSnapshot()
    if (!state.signInOpen) return
    view.set({ ...state, signInOpen: false })
    refreshCatalog()
  }
  const openCustomModels = event => shellActions.openSettings('providers', { nativeModels: true, trigger: event.currentTarget })

  function SignInDialog({ renderSlot }) {
    useEffect(() => {
      const trigger = signInTrigger
      return () => {
        if (trigger?.isConnected && trigger.closest('.bt-superagent-settings')) trigger.focus()
        else if (!view.getSnapshot().settingsOpen) returnTo(trigger)
      }
    }, [])
    return renderSlot(DEEPSEEK_SIGN_IN_SLOT, {
      complete: closeSignIn,
      useApiKey: () => {
        shellActions.openSettings('providers', { trigger: signInTrigger, initialProvider: 'deepseek-official' })
        closeSignIn()
      },
    })
  }

  function closeSettings({ restoreFocus = true, refreshModels = true } = {}) {
    const state = view.getSnapshot()
    if (!state.settingsOpen) return
    const navigation = navigationId
    const epoch = conversationEpoch
    const trigger = settingsTrigger
    const restoreDrawer = restoreSettingsDrawer
    settingsTrigger = restoreSettingsDrawer = undefined
    view.set({ ...state, settingsOpen: false, settingsPage: null, nativeModelsOpen: false, settingsFromModelGuide: false })
    if (refreshModels) void refreshModelSettings()
    if (!restoreFocus) { guideAction = undefined; return }
    const restore = () => {
      const current = view.getSnapshot()
      if (stopped || current.settingsOpen || current.settingsVisit !== state.settingsVisit) return
      const action = guideAction
      guideAction = undefined
      // The workbench can accept another click before this frame runs.
      if (navigation !== navigationId || epoch !== conversationEpoch) return
      const focused = document.activeElement
      if (!restoreDrawer && focused && focused !== document.body && focused !== trigger) return
      // A successful model setup can replace the original launcher.
      const guide = action && !trigger?.disabled && [...document.querySelectorAll('.bt-superagent-model-dock button')]
        .find(button => button.textContent === action.label)
      if (!restoreDrawer?.()) returnTo(guide || trigger)
    }
    if (window.requestAnimationFrame) window.requestAnimationFrame(restore)
    else setTimeout(restore, 0)
  }

  function SettingsPanel({ renderSlot, state }) {
    // The shell overlay is a body portal. Keep the workbench mounted and leave
    // separate portals (including the sign-in and folder dialogs) interactive.
    useLayoutEffect(() => {
      const background = [...document.body.children].filter(node => !node.hasAttribute('inert')
        && node.querySelector('.bt-product-side, .bt-product-footer, .bt-workbench-panel, .bt-island'))
      for (const node of background) node.setAttribute('inert', '')
      return () => { for (const node of background) node.removeAttribute('inert') }
    }, [])
    return h('div', { inert: state.signInOpen || state.connectOpen }, h(ProductSettings, {
      key: JSON.stringify([state.binding.instanceId, state.settingsVisit]),
      binding: state.binding, initialPage: state.settingsPage, renderSlot, onClose: closeSettings,
      onModelReady: state.settingsFromModelGuide ? () => {
        const current = view.getSnapshot()
        if (current.settingsOpen && current.settingsVisit === state.settingsVisit && !current.connection?.connected
          && current.binding?.instanceId === state.binding.instanceId && !current.mainModelSetup) {
          closeSettings({ refreshModels: false })
        }
      } : undefined }))
  }

  function Overlay({ renderSlot }) {
    useModelSlots()
    const state = useView()
    const signInAvailable = slotEntries(DEEPSEEK_SIGN_IN_SLOT).length > 0
    useEffect(() => {
      if (state.signInOpen && (!signInAvailable || state.connection?.connected)) closeSignIn()
    }, [state.signInOpen, signInAvailable, state.connection?.connected])
    return h(Fragment, null,
      state.settingsOpen && state.binding ? h(SettingsPanel, { renderSlot, state }) : null,
      h(ConversationSearch, { search, view, access: conversationAccess(state), organization: state.organization,
        earlier: () => loadEarlierMessages(view.getSnapshot().binding),
        onSelect: id => leaveSettingsFor(() => selectConversation(id)),
        onWork: hit => leaveSettingsFor(() => {
          selectConversation(hit.conversationId)
          boardPosition.focusItem = hit.workItemId
          shellActions.openWork()
        }) }),
      state.signInOpen && signInAvailable && !state.connection?.connected && renderSlot ? h(SignInDialog, { renderSlot }) : null,
      state.connectOpen && clientBridge() ? h(HostConnectionDialog, { connection: state.connection, instanceId: state.binding?.instanceId,
        runtime: state.runtime, scopeKey: state.connectionGeneration, call: productCall, onChanged: changeConnection,
        onClose: () => view.set(current => ({ ...current, connectOpen: false })) }) : null)
  }

  const classicAvailable = state => Boolean(nativeSession && nativeWorkspaces && classicBridge()?.call && state.binding
    && !emptyNavigation(state) && !state.connection?.connected)
  let classicTimer
  async function callClassic(endpoint, instanceId, conversationId) {
    const response = await classicBridge()?.call(endpoint, { instanceId, ...(conversationId ? { conversationId } : {}) })
    if (response?.ok === true) return response.value
    throw new Error(t(response?.error?.message ?? 'Classic Agent mode is unavailable here.'))
  }

  async function returnToMain() {
    await Promise.resolve(ctx.sessions.refresh?.()).catch(() => {})
    if (stopped) return
    view.set(current => ({ ...current, surface: 'product', route: 'main', conversationsLoaded: false, restoreMainFocus: true }))
    void refresh()
  }

  function renewClassic(instanceId, sessionId) {
    classicTimer = setTimeout(async () => {
      try {
        const renewed = await callClassic('classic-renew', instanceId)
        if (stopped || view.getSnapshot().surface !== 'classic' || view.getSnapshot().surfaceChanging) return
        if (renewed.sessionId !== sessionId) {
          await loadClassicSession(renewed.sessionId, renewed.workspaceId)
          if (stopped || view.getSnapshot().surface !== 'classic' || view.getSnapshot().surfaceChanging) return
          openNativeMain(renewed.sessionId)
        }
        renewClassic(instanceId, renewed.sessionId)
      } catch (error) {
        if (!stopped && view.getSnapshot().surface === 'classic' && !view.getSnapshot().surfaceChanging) {
          void setSurface('product', error)
        }
      }
    }, 20_000)
  }

  function waitForClassicWorkspace(sessionId, workspaceId) {
    const listed = () => nativeWorkspaces.getSnapshot().items.some(workspace =>
      workspace.workspaceId === workspaceId && workspace.sessionIds.includes(sessionId))
    if (listed()) return Promise.resolve(true)
    return new Promise(resolve => {
      const finish = found => { clearTimeout(timer); unsubscribe(); resolve(found) }
      const unsubscribe = nativeWorkspaces.subscribe(() => { if (listed()) finish(true) })
      const timer = setTimeout(() => finish(false), 5000)
    })
  }

  async function loadClassicSession(sessionId, workspaceId) {
    if (typeof sessionId !== 'string' || !sessionId || typeof workspaceId !== 'string' || !workspaceId) {
      throw new Error(t('Select an available Main conversation and reopen Classic Agent mode.'))
    }
    const [, hasWorkspace] = await Promise.all([ctx.sessions.refresh?.(), waitForClassicWorkspace(sessionId, workspaceId)])
    if (!hasWorkspace || !ctx.sessions.list.getSnapshot().byId?.[sessionId]) {
      throw new Error(t('Select an available Main conversation and reopen Classic Agent mode.'))
    }
  }

  async function setSurface(surface, failure) {
    const state = view.getSnapshot()
    if (!state.binding || state.surfaceChanging || state.surface === surface) return
    view.set(current => ({ ...current, surfaceChanging: true }))
    const instanceId = state.binding.instanceId
    let granted = false
    try {
      if (surface === 'classic') {
        if (!classicAvailable(state)) throw new Error(t('Classic Agent mode is unavailable here.'))
        const { sessionId, workspaceId } = await callClassic('classic-open', instanceId, state.conversationId)
        granted = true
        await loadClassicSession(sessionId, workspaceId)
        const current = view.getSnapshot()
        if (stopped || current.binding?.instanceId !== instanceId || current.conversationId !== state.conversationId || !classicAvailable(current)) {
          throw new Error(t('Classic Agent mode is unavailable here.'))
        }
        mainVoice.close()
        closeOverlays()
        view.set(latest => ({ ...latest, surface, settingsOpen: false, settingsPage: null, nativeModelsOpen: false, signInOpen: false,
          connectOpen: false, mainEvidence: null, mainEvidenceWorkItemId: null, restoreMainFocus: false }))
        await Promise.resolve()
        if (stopped) return
        openNativeMain(sessionId)
        renewClassic(instanceId, sessionId)
      } else {
        clearTimeout(classicTimer)
        await callClassic('classic-close', instanceId).catch(error => { failure ??= error })
        if (stopped) return
        await returnToMain()
        if (failure && !stopped) reportError(failure)
      }
    } catch (error) {
      if (granted) {
        await callClassic('classic-close', instanceId).catch(() => {})
        if (view.getSnapshot().surface === 'classic') await returnToMain()
        else if (!stopped) void Promise.resolve(ctx.sessions.refresh?.()).catch(() => {})
      }
      if (!stopped) reportError(error)
    } finally {
      if (!stopped) view.set(current => ({ ...current, surfaceChanging: false }))
    }
  }

  function ReturnToProduct({ wide }) {
    const state = useView()
    if (state.surface !== 'classic') return null
    return h(ClassicReturn, { wide, onReturn: () => void setSurface('product'), busy: state.surfaceChanging })
  }

  const panelIds = { health: 'superagent-health', work: 'superagent-work', collaboration: 'superagent-work',
    observe: 'superagent-activity', router: 'superagent-activity' }
  let navigationId = 0
  function navigate(change) {
    navigationId++
    const state = view.getSnapshot()
    if (state.route === 'main' && change.route !== 'main') {
      const history = document.querySelector('[data-conversation-scroll]')
      if (history) {
        rememberedMainScrollTop = history.scrollTop
        rememberedMainFollow = history.scrollHeight - history.scrollTop - history.clientHeight < 80
      }
    }
    const panel = panelIds[change.route] ?? null
    if (state.route !== 'health' && change.route !== 'health') healthPosition.returnTo = null
    if (state.settingsOpen && change.settingsOpen === false) view.set({ ...state, settingsOpen: false, settingsPage: null })
    ctx.layout?.selectPanel?.(panel)
    view.set(current => ({ ...current, collaborationSummary: null, collaborationPage: null, ...change, restoreMainFocus: !panel }))
  }
  const observationView = (item, returnTo = null) => ({ ...noObservationState(), route: 'observe',
    selectedObservation: item ?? null, observationReturn: returnTo, observationGeneration: item?.generation ?? null })
  const openObservation = (item, { returnTo = null } = {}) => {
    const state = view.getSnapshot()
    navigate(observationView(item, returnTo))
    if (state.binding) void loadObservation(state.binding, item, { reset: true })
  }
  const openRouterOverview = () => {
    const state = view.getSnapshot()
    const overview = projectRouterOverview({ observations: state.roleObservations, works: state.works })
    const item = overview.items.find(entry => entry.workBriefId === state.selectedObservation?.workBriefId) ?? overview.items[0]
    shellActions.openRoleCard({ ...item, role: 'router', id: 'router', routerSelected: Boolean(item) })
  }
  const openActivity = () => {
    const state = view.getSnapshot()
    navigate(observationView(null))
    if (state.binding) void loadObservations(state.binding, { reset: true })
  }

  const selectConversation = conversationId => {
    const state = view.getSnapshot()
    if (!conversationId) return
    if (conversationId === state.conversationId) { shellActions.openMain(); return }
    localStorage.setItem(selectionKey(state.binding?.instanceId, state.conversationScope), conversationId)
    navigate({ ...resetConversation(), conversationId })
    return refresh()
  }
  const forkConversation = createConversationFork({ view, currentEpoch: () => stopped ? null : conversationEpoch,
    selectConversation, clearRevokedRead })
  const placeholderConversation = item => item.titleSource === 'placeholder'
    || !item.titleSource && (!item.title || ['Main conversation', 'New conversation'].includes(item.title))
  const reusableConversation = state => {
    const item = state.conversations.find(row => row.conversationId === state.conversationId)
    const input = state.mainInput?.getSnapshot()
    const voice = mainVoice.getSnapshot()
    return Boolean(state.binding && state.conversationId && state.conversationsLoaded && item
      && state.binding.conversationId === state.conversationId && state.binding.mainId === item.mainId
      && !item.fork && placeholderConversation(item) && state.messagesComplete && !state.messagesLoading && !state.error
      && state.messages.length === 0 && state.works.length === 0 && state.sources.length === 0
      && state.preparations.length === 0 && !state.activeTurn && !state.health?.queuedInputs && !state.health?.failedInputs
      && !state.directoryBusy && !input?.lastAccepted
      && !state.mainEvidence && !state.mainEvidenceLoading && !state.mainEvidenceError && !nativeQuestion(state) && !mainBusy(state)
      && input && !input.draft?.text && !input.attachments?.length && !input.pending && !input.uploading && !input.dictating
      && !input.sending && !input.stopping && !input.receipts?.length && !input.error && !input.nextLocation
      && !input.directoryOverride && !input.executionTarget && !input.localEnvironmentOverride
      && !input.remoteEnvironmentOverride && !input.workspaceTarget && !input.directoryBusy && !input.directoryError
      && voice.phase === 'off')
  }
  const findCreatedConversation = async (state, conversationId) => {
    let after
    const cursors = new Set()
    while (true) {
      const page = await productCall('main-conversations', { instanceId: state.binding.instanceId, ...(after ? { after } : {}) })
      if (state.conversationScope && page.scope !== state.conversationScope) return null
      const created = page.items?.find(item => item.conversationId === conversationId && item.mainId)
      if (created) return created
      if (!page.cursor || cursors.has(page.cursor)) return null
      cursors.add(page.cursor)
      after = page.cursor
    }
  }
  const createConversationNow = async initial => {
    const epoch = conversationEpoch
    const navigation = navigationId
    view.set(state => ({ ...state, conversationCreating: true }))
    let state = initial
    if (!state.conversationsLoaded || state.error || state.conversationId && (!state.mainInput || state.messagesLoading)) {
      await refresh()
      if (stopped || epoch !== conversationEpoch || navigation !== navigationId) return
      state = view.getSnapshot()
      if (state.error) throw new Error(state.error)
      if (!state.conversationsLoaded || state.conversationId && (!state.mainInput || state.messagesLoading)) {
        throw new Error(t('Refresh the conversation list and try again.'))
      }
    }
    if (stopped || epoch !== conversationEpoch || !state.binding || state.connection?.connected) return
    if (state.conversationId && state.binding.conversationId !== state.conversationId) {
      throw new Error(t('Refresh the conversation list and try again.'))
    }
    if (!creationAttempt && reusableConversation(state)) {
      selectConversation(state.conversationId)
      return state.conversationId
    }
    const commandId = creationAttempt ??= crypto.randomUUID()
    const conversationId = 'new:' + commandId
    let created
    try {
      const response = await productCall('main-conversation-create', { instanceId: state.binding.instanceId, commandId })
      const candidate = response?.conversation ?? response
      if (candidate?.conversationId === conversationId && candidate.mainId) created = candidate
      else throw new Error(t('Refresh the conversation list and try again.'))
    } catch (error) {
      if (stopped || epoch !== conversationEpoch || clearRevokedRead(error)) return
      try { created = await findCreatedConversation(state, conversationId) } catch { created = null }
      if (!created) throw error
    }
    const current = view.getSnapshot()
    if (stopped || epoch !== conversationEpoch || current.binding?.instanceId !== state.binding.instanceId
      || current.conversationScope !== state.conversationScope) return
    creationAttempt = undefined
    view.set(latest => ({ ...latest,
      conversations: [created, ...latest.conversations.filter(item => item.mainId !== created.mainId)] }))
    if (navigation === navigationId) await selectConversation(created.conversationId)
    return created.conversationId
  }
  const createConversation = async () => {
    if (createConversationFlight) return createConversationFlight
    const state = view.getSnapshot()
    if (!state.binding || state.connection?.connected) return
    const flight = createConversationNow(state)
    let settled
    settled = flight.finally(() => {
      if (createConversationFlight === settled) createConversationFlight = undefined
      if (!stopped) view.set(current => ({ ...current, conversationCreating: false }))
    })
    createConversationFlight = settled
    return settled
  }
  const loadMoreConversations = async () => {
    try { await organizer.more() } catch (error) { reportError(error) }
  }
  const openForkOrigin = async fork => {
    const state = view.getSnapshot()
    const { binding, conversationScope: scope } = state
    if (!binding || !scope) return
    const visible = item => item.conversationId === fork.conversationId && item.mainId === fork.mainId
    if (state.conversations.some(visible)) { selectConversation(fork.conversationId); return }
    const epoch = conversationEpoch
    const visited = new Set()
    try {
      let current = state
      while (current.conversationCursor && !visited.has(current.conversationCursor)) {
        visited.add(current.conversationCursor)
        await organizer.more()
        current = view.getSnapshot()
        if (stopped || epoch !== conversationEpoch || current.conversationScope !== scope) return
        if (current.conversations.some(visible)) { selectConversation(fork.conversationId); return }
      }
      if (!stopped && epoch === conversationEpoch) reportError(new Error(t('The Main conversation is unavailable.')))
    } catch (error) {
      if (!stopped && epoch === conversationEpoch && !clearRevokedRead(error)) reportError(error)
    }
  }
  const renameConversation = async command => {
    const { binding, conversationScope } = view.getSnapshot()
    const epoch = conversationEpoch
    try {
      const result = await productCall('main-conversation-rename', { instanceId: binding.instanceId, scope: conversationScope, ...command })
      if (stopped || epoch !== conversationEpoch || view.getSnapshot().conversationScope !== conversationScope) return null
      view.set(state => ({ ...state, conversations: updateConversation(state.conversations, result.conversation) }))
      return result
    } catch (error) {
      if (!stopped && epoch === conversationEpoch) clearRevokedRead(error)
      throw error
    }
  }
  const conversationAccess = state => state.binding && state.conversationScope ? {
    instanceId: state.binding.instanceId, scope: state.conversationScope,
    remote: Boolean(state.connection?.connected), offerDownload, onRevoked: clearRevokedRead,
  } : null
  const ConversationNav = ({ wide }) => {
    const state = useView()
    const writable = !state.connection?.connected || state.connection.capabilities?.includes('command')
    return h(ConversationList, { key: `${state.conversationScope}:${conversationEpoch}`, wide, items: state.conversations,
      selected: state.conversationId, onSelect: id => leaveSettingsFor(() => selectConversation(id)),
      organization: state.organization, onOrganize: state.binding && state.conversationScope ? organizer.commit : null,
      archiveUndo: state.archiveUndo?.scope === state.conversationScope ? state.archiveUndo : null,
      dismissUndo: () => view.set(current => ({ ...current, archiveUndo: null })),
      onInspect: (id, reason) => leaveSettingsFor(() => {
        selectConversation(id)
        if (reason.workItemId) {
          boardPosition.filter = ''
          boardPosition.focusItem = reason.workItemId
          shellActions.openWork()
        } else if (reason.sourceId) {
          const epoch = conversationEpoch
          void refresh().then(() => requestAnimationFrame(() => {
            if (stopped || epoch !== conversationEpoch) return
            const node = [...document.querySelectorAll('[data-source-id]')].find(item => item.dataset.sourceId === reason.sourceId)
            node?.focus()
          }))
        }
      }),
      onFork: canFork(state) ? (...args) => leaveSettingsFor(() => forkConversation(...args)) : null,
      onMore: state.binding && state.conversationCursor ? loadMoreConversations : null,
      search, access: conversationAccess(state),
      onRename: state.binding && state.conversationScope && writable ? renameConversation : null })
  }

  // Guard sidebar navigation before changing selection or starting an asynchronous command.
  function leaveSettingsFor(action) {
    if (!view.getSnapshot().settingsOpen) return action()
    const proceed = () => {
      closeSettings({ restoreFocus: false })
      return action()
    }
    return settingsLeaveRequest.current ? settingsLeaveRequest.current(proceed) : proceed()
  }

  async function focusDecision(ids, epoch, expected) {
    if (stopped || epoch !== conversationEpoch) return
    navigate({ ...noObservationState(), route: 'main' })
    const navigation = navigationId
    const { binding, mainInput } = view.getSnapshot()
    const current = () => !stopped && epoch === conversationEpoch && navigation === navigationId
      && view.getSnapshot().mainInput === mainInput && !view.getSnapshot().settingsOpen
    if (!binding || !mainInput) return
    while (current()) {
      const state = view.getSnapshot()
      const target = state.works.find(({ control }) => control?.attention?.status === 'waiting' && ids.has(control.attention.id)
        && (!expected || control.workItemId === expected.workItemId && control.ticketId === expected.ticketId
          && control.attention.version === expected.attentionVersion && control.assignment?.id === expected.assignmentId
          && control.assignment?.generation === expected.generation))
      if (target) {
        window.requestAnimationFrame(() => {
          if (!current()) return
          const question = [...document.querySelectorAll('[data-main-question]')]
            .find(node => node.dataset.mainQuestion === target.control.attention.id
              && (!expected || node.dataset.questionVersion === String(expected.attentionVersion)))
          const header = question?.querySelector('.bt-question-header')
          header?.focus({ preventScroll: true })
          header?.scrollIntoView?.({ block: 'nearest' })
        })
        return
      }
      if (!state.messageBefore) break
      await loadEarlierMessages(binding)
      if (view.getSnapshot().messageBefore === state.messageBefore) break
    }
    if (current()) void refresh()
  }

  const shellActions = {
    openPendingWork(item, trigger) {
      const state = view.getSnapshot()
      if (stopped || state.settingsOpen || state.binding?.instanceId !== item.instanceId || state.conversationId !== item.conversationId
        || state.binding.mainId !== item.mainId || !trigger?.isConnected) return
      if (item.kind === 'question') {
        selectNativeView('chat')
        void focusDecision(new Set([item.attentionId]), conversationEpoch, item).catch(reportError)
      } else if (item.kind === 'approval') {
        openDecision({ kind: 'approval', focusId: item.focusId, visit: navigationId + 1 }, trigger)
      } else if (item.kind === 'result') {
        if (!['main', 'work', 'collaboration'].includes(state.route)) shellActions.openWork()
        workDetails.open(trigger, { ...item, goal: item.title, section: 'resultReview' })
      }
    },
    async readNotices(instanceId, signal) {
      try {
        const page = await productCall('decision-center', { instanceId, notices: true }, signal)
        return page.instanceId === instanceId ? page.notices : undefined
      } catch (error) {
        if (!signal?.aborted) clearRevokedRead(error)
        throw error
      }
    },
    openNotice(target) {
      const epoch = conversationEpoch
      return leaveSettingsFor(async () => {
        if (view.getSnapshot().surface === 'classic') await setSurface('product')
        if (stopped || epoch !== conversationEpoch) return
        const state = view.getSnapshot()
        if (!state.binding || target?.instanceId !== state.binding.instanceId) {
          reportError(t('This item is no longer available.'))
          return
        }
        closeOverlays()
        if (['failure', 'completion', 'information'].includes(target.kind)) {
          const page = await productCall('decision-center', { instanceId: target.instanceId, focusId: target.focusId, notice: target })
          if (stopped || epoch !== conversationEpoch) return
          if (page.noticeStatus === 'current' && page.noticeWork) return showWorkRow(page.noticeWork.workItemId, page.noticeWork.conversationId)
          reportError(t('This item is no longer available.'))
          return
        }
        openDecision({ focusId: target.focusId, kind: target.kind, notification: target, visit: navigationId + 1 })
      })
    },
    searchConversations() {
      if (!conversationAccess(view.getSnapshot())) return false
      search.open()
      return true
    },
    openDecisions(ids) {
      const epoch = conversationEpoch
      leaveSettingsFor(() => focusDecision(ids, epoch))
    },
    openMain() {
      if (view.getSnapshot().surface === 'classic') { void setSurface('product'); return }
      leaveSettingsFor(() => {
        selectNativeView('chat')
        navigate({ ...noObservationState(), route: 'main' })
        void refresh()
      })
    },
    openCollaboration() { leaveSettingsFor(() => navigate({ ...noObservationState(), route: 'collaboration' })) },
    openWork() { leaveSettingsFor(() => navigate({ ...noObservationState(), route: 'work' })) },
    openHealth() { leaveSettingsFor(() => navigate({ ...noObservationState(), route: 'health' })) },
    createConversation: () => leaveSettingsFor(createConversation),
    openClassic() { leaveSettingsFor(() => setSurface('classic')) },
    openActivity: () => leaveSettingsFor(openActivity),
    openRoleCard(card) {
      if (view.getSnapshot().settingsOpen) return leaveSettingsFor(() => shellActions.openRoleCard(card))
      const state = view.getSnapshot()
      // Older Hosts can return both a Main identity and role cards without the dedicated read APIs.
      const ownPage = state.roleNavigation?.observationPages?.includes(card.role) && !card.routerSelected
      const item = ownPage ? null : card.observation
      navigate({ ...observationView(item), roleTarget: card, route: card.role === 'router' ? 'router' : 'observe' })
      if (!state.binding || ownPage || card.role === 'context') return
      if (item) { void loadObservation(state.binding, item, { reset: true }); return }
      const query = card.ticketId ?? card.workBriefId ?? card.sessionId
      if (!query) return
      void productCall('observe-list', { instanceId: state.binding.instanceId, conversationId: card.conversationId ?? state.conversationId ?? 'main', query, limit: 100 })
        .then(page => {
          if (stopped || view.getSnapshot().roleTarget !== card) return
          const item = page.items.find(candidate => candidate.role === card.role
            && (card.ticketId ? candidate.ticketId === card.ticketId : card.workBriefId ? candidate.workBriefId === card.workBriefId : candidate.sessionId === card.sessionId))
          if (item) shellActions.openRoleCard({ ...card, id: roleCardIdForObservation(item), title: item.title,
            workBriefId: item.workBriefId, ticketId: item.ticketId, observation: { ...item, conversationId: card.conversationId } })
          else view.set(current => ({ ...current, observationError: t(card.role === 'router'
            ? 'Router activity is unavailable.' : 'Worker activity is unavailable.') }))
        })
        .catch(error => {
          if (!stopped && view.getSnapshot().roleTarget === card && !clearRevokedRead(error)) {
            view.set(current => ({ ...current, observationError: error.message }))
          }
        })
    },
    openSettings(settingsPage = 'overview', { nativeModels = false, trigger = document.activeElement, modelGuide = false,
      approvalId, initialProvider, initialCapability } = {}) {
      const state = view.getSnapshot()
      if (!state.binding || !settingsTarget(settingsPage)) {
        reportError(t('This setting is unavailable here.'))
        return
      }
      const open = () => {
        const current = view.getSnapshot()
        if (current.binding?.instanceId !== state.binding.instanceId || current.connectionGeneration !== state.connectionGeneration) return
        if (!current.settingsOpen) {
          settingsTrigger = trigger
          guideAction = trigger?.closest?.('.bt-superagent-model-dock')
            ? { label: trigger.textContent, expanded: Boolean(trigger.closest('[role=group]')) } : undefined
          restoreSettingsDrawer = leaveSidebarDrawer(ctx.layout, trigger)
        }
        view.set({ ...current, settingsOpen: true, settingsVisit: current.settingsVisit + 1, settingsPage, approvalId, initialProvider,
          initialCapability,
          nativeModelsOpen: nativeModels, settingsFromModelGuide: modelGuide, restoreMainFocus: false })
      }
      if (state.settingsOpen && settingsLeaveRequest.current) settingsLeaveRequest.current(nativeModels || modelGuide || initialProvider
        || initialCapability ? open : settingsPage, trigger)
      else open()
    },
    openConnection() { if (clientBridge()) view.set(current => ({ ...current, connectOpen: true })) },
  }
  function RoleCardList({ wide }) {
    const state = useView()
    if (emptyNavigation(state)) return null
    const roleCards = projectRoleCards({ observations: state.roleObservations, works: state.works,
      workerMembers: state.workerMembers, navigation: state.roleNavigation })
    const selectedId = state.roleTarget?.id ?? roleCardIdForObservation(state.selectedObservation)
    return h(RoleCards, { ...roleCards, key: conversationEpoch, wide, selectedId, call: productCall, navigation: state.roleNavigation,
      instanceId: state.binding?.instanceId, conversationId: state.conversationId ?? 'main',
      onOpen: card => shellActions.openRoleCard(card) })
  }
  function RoleConversationView() {
    const state = useView()
    const card = state.roleTarget
    if (!card) return null
    if (card.role === 'context') return h(RoleContextPage, { navigation: state.roleNavigation, call: productCall,
      mainGeneration: state.binding?.generation,
      scopeKey: workScope(state), readOnly: Boolean(state.connection?.connected),
      instanceId: state.binding?.instanceId, conversationId: state.conversationId ?? 'main', onOpenRole(target) {
        if (target.role === 'main') return shellActions.openMain()
        shellActions.openRoleCard({ ...target, id: target.role === 'router' ? 'router' : `worker:${target.ticketId}`,
          routerSelected: target.role === 'router' && Boolean(target.workBriefId) })
      } })
    const conversationId = card.conversationId ?? state.conversationId ?? 'main'
    const foreign = conversationId !== (state.conversationId ?? 'main')
    const mainId = state.roleNavigation?.observationPages?.includes(card.role)
      ? (foreign ? card.mainId : state.roleNavigation.mainId) : undefined
    if (card.role === 'worker' && mainId) return h(WorkerObservation, { state, card, call: productCall,
      revoke: clearRevokedRead, onMain: shellActions.openMain,
      onWork: ({ workItemId }) => showWorkRow(workItemId, conversationId) })
    const overview = card.role === 'router' ? projectRouterOverview({ observations: state.roleObservations, works: state.works }) : null
    return h(RoleConversation, { key: `${card.id}:${card.workBriefId ?? ''}:${state.observationGeneration ?? ''}`, card,
      mainId, onMain: shellActions.openMain, onRevoked: clearRevokedRead, localDetails: !state.connection?.connected,
      onOpenSource: openSource,
      call: productCall, instanceId: state.binding?.instanceId, conversationId,
      observation: state.observation, overview: foreign ? null : overview, loading: state.observationLoading, error: state.observationError,
      onBrief: item => shellActions.openRoleCard({ ...item, conversationId, mainId, role: 'router', id: 'router',
        observation: item.observation && { ...item.observation, conversationId } }),
      onGeneration: generation => {
        view.set(current => ({ ...current, observationGeneration: generation, observation: null }))
        void loadObservation(state.binding, state.selectedObservation, { reset: true })
      },
      onDetails: () => openObservation(state.selectedObservation, { returnTo: card.role === 'router' ? 'router' : null }),
    })
  }
  const shellSteps = []
  const { Header, closeOverlays, reportError } = installProductShell(ctx, { actions: shellActions, Overlay,
    collect: step => shellSteps.push(step),
    WorkDirectory: MainWorkDirectory,
    ConversationNav,
    RoleCards: RoleCardList,
    overlayChildren: { ...SETTINGS_CHILDREN, [DEEPSEEK_SIGN_IN_SLOT]: { kind: 'single', scope: 'root' } },
    useShell() {
      useModelSlots()
      const state = useView()
      const native = useSyncExternalStore(nativeViews.subscribe, nativeViews.getSnapshot)
      const item = state.conversations.find(row => row.conversationId === state.conversationId)
      const access = conversationAccess(state)
      const writable = canFork(state)
      const conversation = access && item && state.binding.conversationId === item.conversationId && state.binding.mainId === item.mainId
        ? { key: [access.instanceId, access.scope, item.mainId, state.binding.mainSessionId, state.connectionGeneration, writable],
          item, access, title: conversationTitle(item), onRename: writable ? renameConversation : null,
          onFork: writable ? forkConversation : null, onOpenOrigin: item.fork ? openForkOrigin : null }
        : null
      const views = conversation && !usesProductHistory(state) && native && native.sessionId === state.binding.mainSessionId ? {
        entries: native.entries,
        onOpen(id) {
          selectNativeView(id)
          if (state.route !== 'main') navigate({ ...noObservationState(), route: 'main' })
        },
        onPinnedChange(id, pinned) {
          native.setPinned(id, pinned)
          if (!native.selectView) nativeViews.set({ ...native, entries: native.entries.map(tab => tab.id === id ? { ...tab, pinned } : tab) })
        },
      } : null
      useMainInput(state.mainInput ?? idleMainInput)
      const lastReply = state.messages.findLast(message => message.role === 'main')
      const question = state.works.find(work => work.control?.attention?.status === 'waiting')
      // Board snapshots only refresh on the Work page. Main history stays live across pages.
      const boardPending = state.route === 'work' && !state.boardError && state.boardItems?.some(item =>
        ['waiting', 'review', 'waiting-human', 'waiting-delivery'].includes(item.state))
      const workPending = Boolean(question || boardPending || state.works.some(work => workStatusMark(work.status) === 'alert'))
      const summary = state.collaborationSummary
      const pendingDecision = summary?.counts?.questions > 0 && !(state.journalPosition > summary.position)
      const hasWork = state.journalPosition != null || state.works.length > 0 || state.boardItems?.length
        || state.roleNavigation?.active?.length || pendingDecision
      const roleActive = Boolean(state.roleTarget)
        || state.route === 'observe' && Boolean(roleCardIdForObservation(state.selectedObservation))
      return { conversation, views, remote: Boolean(state.connection?.connected), runtimeHealth: state.route === 'health', healthLabel: healthIndicator(state.runtime, state.health),
        roleNavigation: state.roleNavigation, mainGeneration: state.binding?.generation,
        collaboration: state.route === 'collaboration', work: state.route === 'work', canCreateConversation: Boolean(state.binding && !state.connection?.connected),
        observing: state.route === 'observe' || state.route === 'router',
        activity: state.route === 'observe' && !roleActive, roleActive,
        markState: mainMarkState(state),
        preview: lastReply?.text, unread: lastReply?.id === state.readReplyId ? undefined : lastReply?.id,
        conversationUnread: state.conversations.some(item => item.placement?.unread), pending: question?.control?.attention?.id,
        pendingDecision, workPending,
        workInbox: hasWork && state.binding?.mainId && state.conversationId && state.surface === 'product'
          && (!state.binding.conversationId || state.binding.conversationId === state.conversationId)
          && (!state.connection?.connected || state.connection.capabilities?.includes('read')) ? {
            identity: JSON.stringify([workScope(state), state.conversationScope, state.connection?.capabilities, state.binding.actorId]),
            position: JSON.stringify([state.journalPosition, state.workRefresh]),
            read: signal => readWorkInbox(productCall, { ...state.binding, conversationId: state.conversationId }, signal)
              .catch(error => { if (!signal.aborted) clearRevokedRead(error); throw error }),
            open: shellActions.openPendingWork,
          } : undefined,
        notificationScope: state.binding?.instanceId,
        notificationIdentity: state.binding && JSON.stringify([state.connectionGeneration, runtimeConnectionKey(state.connection),
          state.connection?.capabilities, state.binding.instanceId, state.conversationScope]),
        notificationPosition: JSON.stringify([state.journalPosition, state.workRefresh]), conversationCreating: state.conversationCreating,
        connectLabel: clientBridge() ? (state.connection?.connected ? t('Connection') : t('Connect to Host')) : null,
        settingsAvailable: Boolean(state.binding), signIn: !state.connection?.connected && canSignIn() ? openSignIn : undefined,
        classicAvailable: classicAvailable(state),
        modalOpen: state.settingsOpen || state.connectOpen || state.signInOpen }
    },
  })
  shellSteps.push(() => installSettingsSections(ctx.slots), () => installAppearance(ctx.get('theme')))
  const register = (name, component, options = {}) => ctx.slots.inject(name, () => ctx.slots.register({ name, priority: -200, ...options }, component))
  const conversationSteps = [() => installCompiledStyles(SHELL_CSS + NOTIFICATION_CSS + CONVERSATION_CSS + CONVERSATION_NAV_CSS + SETTINGS_SHELL_CSS + PRODUCT_SETTINGS_CSS + CONNECTOR_SETTINGS_CSS + IM_CSS + PROVIDER_SETTINGS_CSS + MENU_TRIGGER_CSS + FOLDER_CSS + MENU_SELECT_CSS + PRODUCT_CSS + MAIN_LOCATION_CSS + MAIN_CELL_CSS + MAIN_CHAT_CSS + MAIN_INPUT_CSS + WORKER_PROFILE_CSS + MODEL_ONBOARDING_CSS + PRODUCT_SCHEDULE_CSS + PRODUCT_CREDENTIAL_CSS + CHAT_SECRET_CSS + PRODUCT_PRESET_CSS + PRODUCT_PROACTIVE_CSS + PRODUCT_SUPERVISION_CSS + PRODUCT_MEMORY_CSS + ROLE_SETTINGS_CSS + CAPABILITY_SETTINGS_CSS + AUTOMATION_SETTINGS_CSS + PRODUCT_BROWSER_CSS + PRODUCT_COMPUTER_CSS + PRODUCT_EXECUTION_CSS + PRODUCT_OPERATIONS_CSS + USAGE_HEATMAP_CSS + WORK_BOARD_CSS + COLLABORATION_OVERVIEW_CSS + RUNTIME_HEALTH_CSS + ROLE_INSTRUCTIONS_CSS + ROLE_CARDS_CSS + ROLE_CONVERSATION_CSS + WORKER_OBSERVATION_CSS + ROLE_CONTEXT_CSS + MAIN_VOICE_CSS + MAIN_QUESTION_CSS, 'main')]
  conversationSteps.push(() => installWorkDetails(ctx, workDetails))
  if (ctx.layout?.selectPanel) conversationSteps.push(
    () => register('main', WorkPage, { key: panelIds.work }),
    () => register('main', HealthPage, { key: panelIds.health }),
    () => register('main', ActivityPage, { key: panelIds.observe }),
    () => {
      const info = ctx.layout.panelInfo
      const active = () => info?.getSnapshot().activePanelId
      const sync = () => {
        const state = view.getSnapshot()
        if (active() !== null && active() !== 'conversation') return
        if (state.surface === 'product' && state.route !== 'main') {
          view.set({ ...state, ...noObservationState(), route: 'main', restoreMainFocus: true })
        }
      }
      const unsubscribe = info?.subscribe(sync)
      return () => {
        unsubscribe?.()
        if (Object.values(panelIds).includes(active())) ctx.layout.selectPanel(null)
      }
    })
  if (!nativeSession) conversationSteps.push(() => register('main.conversation', ProductSurface))
  else {
    conversationSteps.push(() => installMainCells(ctx), () => register('conversation.header.leading', NativeHeader))
    // Share the public header's session store and injected view roster, including its visibility and pin policy.
    conversationSteps.push(() => ctx.slots.inject('conversation.session.header.actions', () => {
      const header = ctx.slots.entriesOfSlot?.('conversation.session.header')[0]
      if (!header?.store || !header.inject) return
      return ctx.slots.register({ name: 'conversation.session.header.actions', id: 'superagent-views',
        store: header.store, inject: header.inject }, SessionViews)
    }))
    // The native Session directory can differ from the execution target of the next message.
    conversationSteps.push(() => register('conversation.session.panel.environment.row', () => null, { id: 'project', order: 0 }))
    conversationSteps.push(() => register('conversation.composer', NativeComposer, { select: owner => {
      const state = view.getSnapshot()
      return !usesProductHistory(state) && state.binding?.mainSessionId === owner.sessionId && !owner.pendingInteraction ? true : null
    } }),
    () => register('conversation.chat.turnTail', NativeTurnCards, { id: 'superagent-cards', order: 900 }))
    conversationSteps.push(() => {
      let sessionId
      let catalogRequest
      let fallback
      const sync = () => {
        const state = view.getSnapshot()
        // During a reconnect the native workspace can forget the selected Session while its id stays the same.
        if (['offline', 'unreachable', 'bridge'].includes(state.runtime?.connection)) sessionId = undefined
        if (state.surface !== 'product' || state.settingsOpen || state.route !== 'main') return
        const switching = state.binding?.conversationId && state.binding.conversationId !== state.conversationId
        const catalog = ctx.sessions.list.getSnapshot()
        if (usesProductHistory(state) || switching || emptyNavigation(state) || !state.binding || catalog.phase !== 'ready'
          || ['offline', 'unreachable', 'bridge'].includes(state.runtime?.connection)) {
          fallback ??= register('main.conversation', ProductSurface)
          sessionId = undefined
        } else {
          const nextSessionId = state.binding?.mainSessionId
          if (!nextSessionId || nextSessionId === sessionId) return
          if (!catalog.byId?.[nextSessionId]) {
            // Creating a Main can commit before the native Session catalog observes it.
            fallback ??= register('main.conversation', ProductSurface)
            if (catalogRequest !== nextSessionId) {
              catalogRequest = nextSessionId
              void Promise.resolve(ctx.sessions.refresh?.()).catch(error => {
                if (!stopped && catalogRequest === nextSessionId) reportError(error)
              })
            }
            return
          }
          catalogRequest = undefined
          sessionId = nextSessionId
          fallback?.()
          fallback = undefined
          void Promise.resolve().then(() => {
            if (sessionId !== nextSessionId || stopped) return
            const latest = view.getSnapshot()
            const latestCatalog = ctx.sessions.list.getSnapshot()
            if (latest.surface !== 'product' || latest.settingsOpen || latest.route !== 'main' || usesProductHistory(latest) || latest.binding?.mainSessionId !== nextSessionId
              || latestCatalog.phase !== 'ready' || !latestCatalog.byId?.[nextSessionId]) {
              sessionId = undefined
              return
            }
            openNativeMain(nextSessionId)
          }).catch(error => {
            if (sessionId === nextSessionId) sessionId = undefined
            if (!stopped) reportError(error)
          })
        }
      }
      sync()
      const unsubscribe = view.subscribe(sync)
      const unsubscribeSessions = ctx.sessions.list.subscribe(sync)
      return () => { sessionId = undefined; unsubscribe(); unsubscribeSessions(); fallback?.() }
    })
  }
  register('sidebar.footer.action', ReturnToProduct, { id: 'superagent-return', order: -300 })
  ctx.effect(() => {
    const style = installStyles(RETURN_CSS, 'classic-return')
    const groups = surfaceGroups({ shell: shellSteps, conversation: conversationSteps }, reportError)
    let surface
    const sync = () => {
      const current = view.getSnapshot().surface
      if (surface === current) return
      surface = current
      groups.reconcile(surface === 'product')
    }
    const unsubscribe = view.subscribe(sync)
    sync()
    return () => {
      clearTimeout(classicTimer)
      const state = view.getSnapshot()
      if (state.surface === 'classic') void callClassic('classic-close', state.binding.instanceId).catch(() => {})
      unsubscribe()
      groups.dispose()
      style.remove()
    }
  }, 'superagent: active surface')
}

const noopSubscribe = () => () => {}
const noEvents = () => undefined

const PRODUCT_CSS = MAIN_HANDOFF_CSS + WORK_DETAIL_CSS + PREPARATION_REVIEW_CSS + SOURCE_CENTER_CSS + DECISION_CENTER_CSS + `
.bt-collab-nav{position:relative;display:flex;align-items:center;gap:clamp(4px,1vw,16px);padding:4px clamp(12px,2vw,32px);background:var(--bt-main);border-bottom:1px solid var(--bt-line);overflow-x:auto;flex:none}
.bt-collab-nav .bt-soft{flex:none;border:0;padding-inline:9px;font-size:13px;font-weight:500;background:transparent;color:var(--bt-ink-2)}
.bt-collab-nav .bt-soft:hover{background:var(--bt-surface-soft);color:var(--bt-ink)}
.bt-collab-nav [aria-current].bt-soft{color:var(--bt-accent-text);font-weight:600}
.bt-collab-indicator{position:absolute;inset:auto auto 0 0;height:2px;background:var(--bt-accent-text);border-radius:var(--bt-radius-pill);pointer-events:none}
.bt-collab-indicator[data-hidden]{display:none}
${DELEGATION_CSS}
${CONVERSATION_FORK_CSS}
.bt-native-main-input{width:100%}.bt-native-turn-cards{display:flex;flex-direction:column;gap:var(--bt-font-small);width:100%}.bt-native-main-actions{display:flex;align-items:center;gap:8px}
.bt-product-message{display:flex;margin:10px 0}.bt-product-message-bot{justify-content:flex-start}.bt-product-message-user{justify-content:flex-end}.bt-product-message .bt-bubble{max-width:min(720px,88%);box-sizing:border-box;padding:12px 14px;border-radius:16px;background:var(--bt-bubble);color:var(--bt-ink)}.bt-product-message-user .bt-bubble{background:var(--bt-user);color:var(--bt-user-ink)}
.bt-main-settings-nav-item{display:flex;width:100%;border:0;text-align:left;cursor:pointer;font:inherit}
.bt-main-settings-nav-item:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-main-conversation{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--bt-main);color:var(--bt-ink);font-family:var(--bt-font)}
.bt-empty-conversations{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;font:400 14px/21px var(--bt-font);color:var(--bt-ink-2)}
.bt-main-header{height:56px;flex-shrink:0;display:flex;align-items:center;gap:10px;padding:0 24px;border-bottom:.5px solid var(--bt-line-2);font-size:15px;font-weight:600}
.bt-main-health-detail{color:var(--bt-ink-2);font-size:11px;font-weight:400}
.bt-main-remote{max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bt-ink-2);font-size:11px;font-weight:400}
.bt-main-connect-dialog{--bt-set-w:min(480px,calc(100vw - 32px));--bt-set-h:auto;width:var(--bt-set-w);height:auto;max-height:calc(100vh - 32px);overflow:auto}
.bt-main-connect-dialog .bt-settings-main{width:100%;height:auto}
.bt-main-connect-body{display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:16px;color:var(--bt-ink);font-size:13px;line-height:18px}
.bt-main-connect-body label{font-size:12px;color:var(--bt-ink-2)}
.bt-main-connect-body input{width:100%;height:36px;box-sizing:border-box;padding:0 10px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-card);color:var(--bt-ink);font:inherit}
.bt-main-connect-body input:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-main-connect-body p{margin:4px 0;overflow-wrap:anywhere}
.bt-main-connect-body button{min-height:36px}
.bt-main-client-form{display:flex;align-items:flex-end;flex-wrap:wrap;gap:8px;padding:10px 12px;font-size:var(--bt-font-small)}
.bt-main-client-form label{align-self:center;color:var(--bt-ink-2)}
.bt-main-client-form input{max-width:190px}.bt-main-client-form .bt-choice{width:170px}
.bt-main-client-issued{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:10px 12px;border-top:1px solid var(--bt-line);font-size:var(--bt-font-small)}
.bt-main-client-issued p{width:100%;margin:0}.bt-main-client-issued input{max-width:300px;min-width:0;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-card);color:var(--bt-ink);padding:8px}
.bt-main-client-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-top:1px solid var(--bt-line);font-size:var(--bt-font-small)}
.bt-main-client-row>div{min-width:0;display:flex;flex-direction:column;gap:2px;overflow-wrap:anywhere}.bt-main-client-row span{color:var(--bt-ink-2)}
.bt-main-health-warning{margin:0;padding:8px 24px;border-bottom:.5px solid var(--bt-line-2);background:var(--bt-card);color:var(--bt-danger);font-size:12px;line-height:18px}
.bt-main-settings{margin-left:2px}
.bt-main-history{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:24px}
.bt-main-messages{max-width:880px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
.bt-main-history:has(.bt-main-blank){position:relative}
.bt-main-blank{position:absolute;inset:0;display:grid;place-items:center;box-sizing:border-box;padding:16px 24px;overflow:hidden;pointer-events:none;user-select:none}
:is(.bt-main-messages,.bt-native-main-input):has(>:is(.bt-main-source,.bt-ps-content))>.bt-main-blank{display:none}
[data-slot="conversation.header"] header:has(.bt-workbench-nav){anchor-name:--bt-welcome-header}
[data-slot="conversation.hero.frame"] :has(> [data-slot="conversation.composer"] > .bt-native-main-input){margin-block-start:auto}
.bt-native-main-input:has(.bt-main-blank){anchor-name:--bt-blank-composer}
.bt-native-main-input>.bt-main-blank{
  position:fixed;position-anchor:--bt-blank-composer;inset:56px auto max(180px,23vh) 50%;translate:-50% 0;width:min(52vw,720px);
  top:anchor(--bt-welcome-header bottom,56px);left:anchor(center,50%);bottom:anchor(top,max(180px,23vh));width:min(anchor-size(width,52vw),720px)
}
.bt-main-welcome{display:flex;flex-direction:column;align-items:center;gap:8px;min-width:0;max-width:min(100%,720px);font-family:var(--bt-font);color:var(--bt-ink);text-align:center;overflow-wrap:anywhere}
.bt-main-blank-mark{display:flex;margin-bottom:8px}
.bt-main-greeting,.bt-main-prompt,.bt-main-recent-project{max-width:100%;margin:0}
.bt-main-greeting{font:600 22px/28px var(--bt-font)}
.bt-main-prompt,.bt-main-recent-project{font:400 16px/22px var(--bt-font);color:var(--bt-ink-2)}
@keyframes bt-main-welcome-in{from{translate:0 8px;opacity:0}to{translate:0 0;opacity:1}}
@keyframes bt-main-blank-exit{to{opacity:0}}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-main-blank[data-entering] .bt-main-blank-mark{animation:bt-main-welcome-in .5s var(--bt-ease-spring) both}
  body:not([data-bt-motion=quiet]) .bt-main-blank[data-paused] .bt-main-blank-mark{animation-play-state:paused}
  body:not([data-bt-motion=quiet]) .bt-main-blank[data-fading]{animation:bt-main-blank-exit .16s ease-out both}
}
.bt-main-composer{box-sizing:border-box;min-width:0;width:min(880px,100% - 32px);margin:16px auto 20px;padding:12px;border:1px solid var(--bt-control-edge);border-radius:var(--bt-radius-popover);background:var(--bt-card);box-shadow:var(--bt-card-shadow)}
.bt-main-composer textarea{display:block;width:100%;resize:vertical;min-height:80px;max-height:200px;padding:4px;border:0;background:transparent;color:var(--bt-ink);font:inherit;font-size:14px;line-height:22px;box-sizing:border-box}
.bt-main-composer:focus-within{outline:2px solid var(--bt-focus);outline-offset:1px}.bt-main-composer textarea:focus-visible{outline:none}
.bt-main-composer-form{display:flex;flex-direction:column;gap:8px;padding:8px 12px;margin:8px auto 16px;max-height:min(44vh,360px);overflow:auto;overscroll-behavior:contain}
.bt-main-composer-form .bt-main-input-label,.bt-main-context .bt-main-label{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.bt-main-composer-form textarea{min-height:32px;max-height:144px;resize:none;overflow-y:hidden;padding:5px 6px}
.bt-main-context{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.bt-main-context .bt-model-trigger{min-height:32px;max-width:min(260px,52vw);padding:4px 8px}
.bt-main-context .bt-model-provider{display:none}
.bt-main-attachments,.bt-main-message-attachments{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.bt-main-attachment{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:4px 7px;border:1px solid var(--bt-line);border-radius:6px;color:var(--bt-ink-2);font-size:12px;overflow-wrap:anywhere}
.bt-main-attachment button{border:0;background:transparent;color:var(--bt-ink);cursor:pointer;font:inherit}
.bt-main-attachment button:focus-visible,.bt-main-message-attachments button:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-main-read-aloud{margin:4px 0 4px 12px}.bt-main-read-aloud:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-main-send button:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-main-directory{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px}.bt-main-directory .bt-main-label{margin:0}.bt-main-directory-note{color:var(--bt-ink-2);font-size:12px;line-height:18px}.bt-main-directory-warning{color:var(--bt-warn)}.bt-main-directory .bt-main-error{width:100%;margin:0}
.bt-main-send{display:flex;align-items:center;gap:8px;margin-top:2px}
.bt-main-tools{display:flex;align-items:center;flex:1 1 auto;flex-wrap:wrap;gap:6px;min-width:0}
.bt-main-tools>.bt-main-context{flex:1 1 130px;gap:6px}
.bt-main-send button{height:36px;min-width:64px}
.bt-main-send .bt-main-icon-btn,.bt-main-send .bt-main-submit{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;min-width:36px;padding:0;border:0;border-radius:50%;cursor:pointer}
.bt-main-send .bt-main-icon-btn{background:var(--bt-hover);color:var(--bt-ink-2)}
.bt-main-send .bt-main-icon-btn:hover:not(:disabled){background:var(--bt-active);color:var(--bt-ink)}
.bt-main-send .bt-main-voice-toggle{background:var(--bt-accent);color:var(--bt-accent-ink)}
.bt-main-send .bt-main-submit{background:var(--bt-accent);color:var(--bt-accent-ink)}
.bt-main-send .bt-main-submit:disabled{opacity:.42;cursor:default}
.bt-main-label{display:block;margin:0 0 6px;font-size:12px;color:var(--bt-ink-2)}
.bt-main-empty{margin:48px 0;color:var(--bt-ink-2);font-size:14px;line-height:22px;text-align:center}
.bt-main-error{margin:8px 0;color:var(--bt-danger);font-size:13px;line-height:18px}
.bt-main-error-action{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}.bt-main-error-action p{margin:0;min-width:0}.bt-main-error-action button{flex:none}
.bt-main-status{color:var(--bt-ink-2);font-size:13px;line-height:18px}
.bt-main-system-fact{padding:10px 12px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-card);color:var(--bt-ink-2);font-size:12px;line-height:18px}
.bt-main-system-fact>span{display:block;margin-bottom:3px;text-transform:uppercase;letter-spacing:.05em;font-size:10px}.bt-main-system-fact p{margin:0;color:var(--bt-ink)}
.bt-main-work,.bt-main-source{max-width:800px;margin:0 auto;width:calc(100% - 32px);padding:12px;border:1px solid var(--bt-line);border-radius:6px;background:var(--bt-card);box-sizing:border-box}
.bt-main-work:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-main-work-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;color:var(--bt-ink);font-size:14px;line-height:20px}
.bt-main-work-title{min-width:0;display:flex;flex-direction:column;gap:2px}
.bt-main-work-source{color:var(--bt-ink-2);font-size:10px;line-height:14px;text-transform:uppercase;letter-spacing:.05em}
.bt-main-work-head strong{min-width:0;overflow-wrap:anywhere;font-weight:600}
.bt-main-work-status{flex:none;color:var(--bt-ink-2);font-size:12px;line-height:16px}
.bt-main-work-id,.bt-main-work-detail,.bt-main-work-artifact,.bt-main-source-label{margin:6px 0 0;color:var(--bt-ink-2);font-size:12px;line-height:16px;overflow-wrap:anywhere}
.bt-main-source-label{font-weight:600}
.bt-main-source-reference{display:block;margin:6px 0 0;overflow-wrap:anywhere;color:var(--bt-ink-2);font:11px/16px ui-monospace,SFMono-Regular,Consolas,monospace}
.bt-main-source-deliveries{display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin-top:8px;padding-top:6px;border-top:1px solid var(--bt-line)}
.bt-main-source-deliveries p{margin:0}
.bt-main-work-followups{margin-top:8px;padding-top:8px;border-top:.5px solid var(--bt-line-2)}
.bt-main-work-followup{padding:6px 0;color:var(--bt-ink);font-size:12px;line-height:16px;overflow-wrap:anywhere}
.bt-main-work-followup+.bt-main-work-followup{border-top:.5px solid var(--bt-line-2)}
.bt-main-work-followup p{margin:0}
.bt-main-work-controls{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;padding-top:8px;border-top:.5px solid var(--bt-line-2)}
.bt-main-work-controls button{height:32px}
.bt-main-work-handoff{margin-top:10px;padding:10px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-main);font-size:13px;line-height:18px;overflow-wrap:anywhere}
.bt-main-work-handoff h3{margin:0 0 6px;font-size:13px;line-height:18px}
.bt-main-work-handoff p{margin:0 0 6px}.bt-main-work-handoff-copy p{margin:6px 0 0}
.bt-main-work-handoff ul{max-height:240px;overflow:auto;margin:8px 0 0;padding-left:20px}
.bt-main-work-handoff li{margin:4px 0}.bt-main-work-handoff-blockers{color:var(--bt-danger)}
.bt-main-work-handoff button:focus-visible,.bt-main-work-handoff select:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-main-work-result{margin-top:8px;padding-top:8px;border-top:.5px solid var(--bt-line-2);color:var(--bt-ink);font-size:13px;line-height:18px;overflow-wrap:anywhere}
.bt-main-work-result p{margin:0 0 6px}.bt-main-work-result p:last-child{margin-bottom:0}
.bt-main-work-artifact code{font:inherit;color:var(--bt-ink)}
.bt-main-work-evidence-actions{margin-top:10px}.bt-main-work-evidence-actions button:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-main-evidence{grid-column:1/-1;padding:14px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-card)}
.bt-main-evidence-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.bt-main-evidence-head>div{min-width:0}
.bt-main-evidence-head strong{font-size:13px}.bt-main-evidence-head p{margin:3px 0 0;color:var(--bt-ink-2);font-size:12px;line-height:18px}.bt-main-evidence-head>span{flex:none;color:var(--bt-ink-2);font-size:11px}
.bt-main-evidence pre{margin:10px 0;padding:10px;max-height:360px;overflow:auto;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-main);color:var(--bt-ink);font:12px/18px ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.bt-main-history-more{display:block;margin:0 auto 8px}
.bt-main-nav{padding:12px;display:flex;flex-direction:column;gap:6px}
.bt-main-nav>button,.bt-observation-nav-item{width:100%;display:flex;align-items:center;gap:10px;justify-content:flex-start;min-height:40px;text-align:left}
.bt-observation-search{margin:8px 0 4px;color:var(--bt-ink-2);font-size:12px}
.bt-observation-search label{display:block;margin:0 0 5px}
.bt-observation-search input{width:100%;height:36px;box-sizing:border-box;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-card);color:var(--bt-ink);padding:0 9px;font:inherit;font-size:13px}
.bt-observation-search input:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-observation-nav-head{display:flex;justify-content:space-between;gap:8px;margin:8px 2px 2px;color:var(--bt-ink-2);font-size:11px;line-height:16px;text-transform:uppercase;letter-spacing:.04em}
.bt-observation-nav-item{align-items:flex-start;padding:8px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--bt-ink)}
.bt-observation-nav-item:hover,.bt-observation-nav-item:focus-visible,.bt-observation-nav-item[aria-current=page]{border-color:var(--bt-line);background:var(--bt-card)}
.bt-observation-nav-item:focus-visible,.bt-observation-generation:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-observation-role{flex:none;padding:1px 6px;border:1px solid var(--bt-line);border-radius:999px;color:var(--bt-ink-2);font-size:11px;line-height:16px;text-transform:uppercase;letter-spacing:.04em}
.bt-observation-nav-copy{min-width:0;display:flex;flex-direction:column;gap:2px;font-size:12px;line-height:16px}
.bt-observation-nav-copy strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.bt-observation-nav-copy>span{color:var(--bt-ink-2);font-size:11px}
.bt-observation-empty{margin:8px;color:var(--bt-ink-2);font-size:12px;line-height:18px}
.bt-observation-more{margin-top:8px}
.bt-observation{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--bt-main);color:var(--bt-ink);font-family:var(--bt-font)}
.bt-observation-header{min-height:56px;flex-shrink:0;display:flex;align-items:center;gap:12px;padding:8px 24px;border-bottom:.5px solid var(--bt-line-2);box-sizing:border-box}
.bt-observation-heading{min-width:0;flex:1;display:flex;align-items:center;gap:8px}
.bt-observation-heading strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px}
.bt-observation-readonly{flex:none;padding:2px 8px;border:1px solid var(--bt-line);border-radius:999px;color:var(--bt-ink-2);font-size:11px}
.bt-observation-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:24px}
.bt-observation-content{max-width:880px;margin:0 auto;display:flex;flex-direction:column;gap:18px}
.bt-observation-summary{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:16px;border:1px solid var(--bt-line);border-radius:10px;background:var(--bt-card);font-size:14px;line-height:22px}
.bt-observation-summary>div:first-child{min-width:0}
.bt-observation-summary p{margin:0 0 6px;overflow-wrap:anywhere}.bt-observation-summary p:last-child{margin-bottom:0}
.bt-observation-status{font-size:12px;line-height:18px;color:var(--bt-ink-2);font-weight:600}
.bt-observation-actions{flex:none}
.bt-observation-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;margin:0;overflow:hidden;border:1px solid var(--bt-line);border-radius:10px;background:var(--bt-line)}
.bt-observation-facts>div{min-width:0;padding:10px 12px;background:var(--bt-card)}
.bt-observation-facts dt{color:var(--bt-ink-2);font-size:11px;line-height:16px}
.bt-observation-facts dd{margin:2px 0 0;overflow-wrap:anywhere;font-size:12px;line-height:18px}
.bt-observation-detail-open{display:block;margin-top:8px}.bt-observation-detail-open:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-observation-detail{padding:12px;border:1px solid var(--bt-line);border-radius:10px;background:var(--bt-card)}
.bt-observation-detail-head,.bt-observation-detail-actions{display:flex;align-items:center;justify-content:space-between;gap:12px}
.bt-observation-detail-head h2{margin:0;font-size:13px;line-height:20px}.bt-observation-detail-head span{color:var(--bt-ink-2);font-size:11px}
.bt-observation-detail pre{margin:10px 0;padding:10px;max-height:360px;overflow:auto;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-main);color:var(--bt-ink);font:12px/18px ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.bt-observation-detail-actions{justify-content:flex-end;flex-wrap:wrap}
.bt-observation-generations,.bt-observation-history{display:flex;flex-direction:column;gap:8px}
.bt-observation-generations h2,.bt-observation-history h2{margin:0;font-size:13px;line-height:20px}
.bt-observation-generation{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:12px;padding:8px 10px;border:1px solid var(--bt-line);border-radius:8px;background:transparent;color:var(--bt-ink-2);font:inherit;font-size:11px;text-align:left;overflow-wrap:anywhere}
.bt-observation-generation:not(:disabled):hover,.bt-observation-generation:not(:disabled):focus-visible{border-color:var(--bt-accent);color:var(--bt-ink)}
.bt-observation-generation[aria-current=true]{border-color:var(--bt-accent);color:var(--bt-ink)}
.bt-observation-event{padding:10px 12px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-card)}
.bt-observation-event-head{display:flex;justify-content:space-between;gap:12px;color:var(--bt-ink-2);font-size:11px;line-height:16px}
.bt-observation-event-head>span{font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.bt-observation-event p{margin:5px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:20px}
.bt-observation-thinking{margin-top:8px;padding:8px 10px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-main)}
.bt-observation-thinking summary{color:var(--bt-ink-2);font-size:12px;cursor:pointer}
.bt-observation-thinking .bt-think-text{max-height:320px;overflow:auto;margin-top:8px;color:var(--bt-ink-2);font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere}
.bt-main-settings-select{max-width:min(100%,360px)}
.bt-main-settings-prompt{width:100%;min-height:120px;box-sizing:border-box;resize:vertical;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-main);color:var(--bt-ink);padding:9px;font:inherit;font-size:var(--bt-font-body);line-height:19px}
.bt-main-settings-prompt:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-main-settings-save{justify-content:flex-end;gap:8px}
.bt-main-settings-conflict{margin:0;padding:10px 12px;border:1px solid var(--bt-danger);border-radius:var(--bt-radius-row);background:color-mix(in srgb,var(--bt-danger) 7%,transparent);font-size:var(--bt-font-body);line-height:19px}
.bt-main-settings-conflict p{margin:0 0 8px}
.bt-main-provider{padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.bt-main-provider+.bt-main-provider{border-top:.5px solid var(--bt-line)}
.bt-main-provider-copy{min-width:0;display:flex;flex-direction:column;gap:2px}
.bt-main-provider-copy strong{font-size:var(--bt-font-body)}.bt-main-provider-copy span,.bt-main-provider-key>span{color:var(--bt-ink-2);font-size:var(--bt-font-caption);line-height:16px}
.bt-main-provider-key{min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap}
.bt-main-provider-key input{width:160px;height:32px;box-sizing:border-box;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-main);color:var(--bt-ink);padding:0 8px;font:inherit;font-size:var(--bt-font-small)}
.bt-main-settings-use{display:grid;grid-template-columns:auto auto minmax(0,1fr) minmax(80px,1.5fr) auto;align-items:center;gap:8px;padding:8px 12px;font-size:var(--bt-font-caption);line-height:16px;color:var(--bt-ink-2)}
.bt-main-settings-use+.bt-main-settings-use{border-top:.5px solid var(--bt-line)}
.bt-main-settings-use-session{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(max-width:640px){.bt-main-history,.bt-observation-body{padding:16px}.bt-main-header,.bt-observation-header{padding-left:16px;padding-right:16px}.bt-main-header{flex-wrap:wrap;height:auto;min-height:56px}.bt-main-health-detail{width:100%;margin-left:38px}.bt-main-health-warning{padding-left:16px;padding-right:16px}.bt-main-context{gap:4px}.bt-main-context .bt-model-trigger{max-width:56vw}.bt-main-context .bt-main-directory-note{flex:1 0 100%}.bt-main-composer-form{width:calc(100% - 24px);padding:8px 10px;margin:8px auto 10px}.bt-main-send{gap:6px}.bt-main-send .bt-main-icon-btn,.bt-main-send .bt-main-submit{width:34px;height:34px;min-width:34px}.bt-observation-header{align-items:flex-start;flex-wrap:wrap}.bt-observation-heading{order:3;width:100%}.bt-observation-summary{flex-direction:column}.bt-observation-facts{grid-template-columns:1fr}.bt-observation-generation{grid-template-columns:1fr}.bt-main-settings-dialog .bt-settings-nav{height:auto}.bt-main-settings-revision{padding:4px 8px}.bt-main-provider{align-items:stretch;flex-direction:column}.bt-main-provider-key{justify-content:flex-start}.bt-main-settings-use{grid-template-columns:auto auto minmax(0,1fr)}.bt-main-settings-use-session,.bt-main-settings-use time{grid-column:1/-1}.bt-main-settings-route{max-width:100%}}
`
