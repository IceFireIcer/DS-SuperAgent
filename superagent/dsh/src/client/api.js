import { t } from './i18n.js'
import { createUpstreamAdapter } from './product-api-upstream.js'
import { getAppearance, setAppearance } from './appearance.js'

const productEndpoints = new Set(`
  open runtime-health history send stop-main evidence observe-list observe-read observe-detail voice-capabilities
  main-conversations main-conversation-create main-conversation-rename main-conversation-export main-conversation-fork
  conversation-group conversation-organize conversation-reading
  work-stop work-reconcile-stop work-handoff-prepare work-handoff-verify work-handoff work-retry work-resume
  work-control-read work-control-command delivery-review delivery-review-check work-review work-adjustment work-adjustment-receipt
  return-summary activity-cursor work-history decision-center source-center context-evidence-chain result-preview
  preparation-review preparation-review-list preparation-review-command preparation-review-preview
  work-answer work-answer-view work-question-read work-board collaboration-summary work-timeline work-detail work-members work-follow-up supervision supervision-inspect supervision-decide
  router-observation worker-observation main-conversation-search
  settings settings-save settings-efforts providers provider-key provider-check provider-recover provider-models provider-add provider-models-save
  provider-remove provider-detail provider-update provider-probe provider-cancel provider-plan
  builtin-plugins directory-options directory-pick directory-list
  directory-register directory-default-save execution-options execution-policy-save
  project-index-save project-index-share project-index-forget project-index-query project-index-read
  proactive-approve
  usage-budget-list usage-budget-save usage-budget-delete source-classification source-classification-save source-classification-history work-checkpoints
  execution-pause-list execution-pause-set
  operation-receipt-list operation-receipt-decide
  observe-context observe-context-evidence
  workspace-list workspace-save workspace-project-save auxiliary-models auxiliary-model-save auxiliary-model-check
  appearance-propose appearance-proposal-cancel
  remote-environment-pair remote-environment-pair-read remote-environment-pair-abandon remote-environment-revoke
  artifact-read attachment-read attachment-upload attachment-revoke product-status product-usage
  clients-list client-gateway-status client-enroll client-revoke feishu-status feishu-start feishu-stop github-status github-start github-stop
  reconcile-delivery source-deliveries
  browser-list browser-read browser-create browser-grant browser-revoke browser-resolve browser-take browser-return
  browser-plugin browser-plugin-save
  computer-status computer-policy computer-control
  browser-import-list browser-import-read browser-import browser-import-cancel browser-control-view browser-reconcile-take
  credential-import-list credential-import-preview credential-import-commit credential-import-cancel
  mcp-status mcp-save mcp-approve mcp-connect mcp-disconnect mcp-retry
  resource-list resource-read resource-create resource-rename resource-rotate resource-delete resource-cleanup
  resource-request resource-request-read resource-request-list resource-rotation-read resource-grant resource-revoke
  resource-cancel resource-select-feishu resource-select-github
  memory-list memory-read memory-side-query memory-side-read memory-import-list memory-import-preview memory-import-read
  memory-import-commit memory-import-cancel memory-import-retry memory-save memory-share memory-forget memory-correct memory-undo
  memory-access-read memory-grant memory-proposals memory-decide
  preset-list preset-create preset-preview preset-select preset-apply preset-application-read preset-applications
  preset-preview-read preset-imports preset-import-read
  preset-run-preview preset-run-apply
  proactive-rules proactive-control proactive-list proactive-read proactive-artifact proactive-work-artifact
  proactive-save proactive-pause proactive-stop schedule-list schedule-read schedule-create schedule-cancel
  schedule-source-read schedule-source-set
  scheduled-task-list scheduled-task-read scheduled-task-create scheduled-task-cancel scheduled-task-source-read scheduled-task-source-set
  usage-breakdown
  phone-status phone-set phone-pair phone-pair-cancel phone-remove
  capability-list capability-resolve capability-preview capability-mcp-history capability-save capability-delete capability-approve capability-bind capability-policy capability-select
  worker-engine-status code-mode-status worker-profile-list worker-profile-create worker-profile-update capability-request-list
  capability-request-review capability-request-install capability-request-verify capability-request-enable
  operation-policy-list operation-policy-save operation-policy-delete operation-authorization
  operation-approval-list operation-approval-decide operation-approval-revoke
  channel-receipts connector-registry connector-service connector-save connector-auth connector-import connector-x
  mailbox-account mailbox-rule mailbox-reply im-accounts
`.trim().split(/\s+/u))

function connectionKey(connection) {
  if (connection?.connected === false) return 'local'
  if (connection?.connected !== true) return null
  const { address, instanceId, client, capabilities } = connection
  if (capabilities !== undefined && (!Array.isArray(capabilities) || !capabilities.includes('read'))) return null
  return JSON.stringify([address, instanceId, client?.id, capabilities?.slice().sort()])
}

export function createProductApi({ fetch: request = (...args) => globalThis.fetch(...args),
  bridge: getBridge = () => globalThis.window?.dsSuperagentApp?.productClient,
  storage = () => globalThis.window?.localStorage, appearance } = {}) {
  let current = createScope(0)

  function createScope(generation, key) {
    const scope = { generation, key, hasState: false, probingDesktop: false }
    // An adapter can issue several requests after open. Keep every continuation on its original connection.
    scope.call = createUpstreamAdapter((...args) => requestInScope(scope, ...args), storage, appearance)
    return scope
  }

  function setProductConnection(next) {
    current = createScope(current.generation + 1, connectionKey(next))
    return current.generation
  }

  function checkScope(scope, signal) {
    signal?.throwIfAborted()
    if (scope !== current) throw Object.assign(new Error(t('The remote Host connection is unavailable.')), { name: 'AbortError' })
  }

  async function requestInScope(scope, endpoint, payload = {}, signal) {
    checkScope(scope, signal)
    if (!productEndpoints.has(endpoint)) {
      throw Object.assign(new Error(t('This product capability is not connected yet.')), { code: 'UNAVAILABLE' })
    }
    try {
      const bridge = getBridge()
      if (bridge && scope.key === undefined) scope.probingDesktop = true
      const status = bridge ? await bridge.status() : { connected: false }
      checkScope(scope, signal)
      const key = connectionKey(status)
      if (!key || (!bridge && scope.probingDesktop) || (scope.key !== undefined && key !== scope.key)) {
        throw Object.assign(new Error(t('The remote Host connection is unavailable.')), { code: 'NETWORK' })
      }
      scope.key = key
      scope.probingDesktop = false
      if (!status.connected) return await localCall(scope, endpoint, payload, signal)
      if (status.instanceId && payload?.instanceId !== undefined && payload.instanceId !== status.instanceId) {
        throw Object.assign(new Error(t('The remote Host connection is unavailable.')), { code: 'INSTANCE_NOT_AUTHORIZED' })
      }
      const value = await bridge.call(endpoint, payload)
      if (endpoint === 'open' && status.instanceId && value?.instanceId !== status.instanceId) {
        throw Object.assign(new Error(t('The remote Host connection is unavailable.')), { code: 'INSTANCE_NOT_AUTHORIZED' })
      }
      return value
    } finally {
      checkScope(scope, signal)
    }
  }

  async function localCall(scope, endpoint, payload, signal) {
    let response
    try {
      response = await request('api/product', { method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint, payload }), signal })
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      throw Object.assign(new Error(t('Could not reach Main. Check that the app is running.')), { code: 'NETWORK' })
    }
    checkScope(scope, signal)
    let result
    try { result = await response.json() } catch (error) {
      if (error?.name === 'AbortError') throw error
      const code = response.ok ? 'PRODUCT_UNAVAILABLE' : `HTTP_${response.status}`
      throw Object.assign(new Error(t('Could not reach Main. Check that the app is running.')), { code })
    }
    checkScope(scope, signal)
    if (response.ok && result?.ok === true && Object.hasOwn(result, 'value')) return result.value
    const fault = result?.ok === false ? result.error : null
    throw Object.assign(new Error(t(typeof fault?.message === 'string' ? fault.message : 'Main is unavailable.')),
      { code: typeof fault?.code === 'string' ? fault.code : response.ok ? 'PRODUCT_UNAVAILABLE' : `HTTP_${response.status}` })
  }

  async function call(endpoint, input, signal) {
    const scope = current
    // Revisions restart at one, so a cursor from the previous Host cannot validate the first snapshot.
    if (endpoint === 'state' && !scope.hasState && input?.since !== undefined && !Array.isArray(input)) {
      input = { ...input, since: undefined }
    }
    try {
      const value = await scope.call(endpoint, input, signal)
      if (endpoint === 'state') scope.hasState = true
      return value
    } finally {
      checkScope(scope, signal)
    }
  }

  return { productCall: (...args) => requestInScope(current, ...args), call, setProductConnection }
}

export const { productCall, call, setProductConnection } = createProductApi({ appearance: { read: getAppearance, write: setAppearance } })
