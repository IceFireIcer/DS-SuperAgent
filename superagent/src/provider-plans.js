import { createHash } from 'node:crypto'
import { CoreError } from './model.js'
import { CHATGPT_PROVIDER, install as installChatGPT } from './chatgpt.js'
import { XAI_PLAN_PROVIDER, install as installXai } from './xai-plan.js'

const unavailable = () => new CoreError('INVALID_CONFIG', 'Check the subscription connection and try again.')
const planMessage = new Set([
  'SpaceXSI sign-in timed out. Try again.',
  'SpaceXSI sign-in code expired. Try again.',
  'SpaceXSI sign-in was canceled.',
])

function publicResult(result) {
  if (Array.isArray(result)) return result
  const { account, error, ...status } = result
  const email = account?.email?.replace(/^(.).*(@[^@]+)$/u, '$1…$2')
  return {
    ...status,
    ...(account ? { account: { name: account.name, email } } : {}),
    ...(error ? { error: planMessage.has(error) ? error : unavailable().message } : {}),
  }
}

/** The desktop owns the ChatGPT registration. xAI's OAuth grants stay in this Host's DSH records. */
export function createProviderPlans(ctx, desktopIpc, stateRoot, instanceId, productProviders) {
  const credentials = ctx.get('credentials')
  const settings = ctx.get('settings')
  const scope = createHash('sha256').update(instanceId).digest('hex')
  const secretKey = name => 'ds-superagent-profile/xai-plan-' + scope + '-' + name.toLowerCase().replaceAll('_', '-')
  const supported = !!(settings?.describe && settings.mutate && credentials?.set && credentials.unset)
  const supportsXai = supported && !!(credentials.readRecord && credentials.modifyRecord && credentials.deleteRecord)
  const supportsChatGPT = supported && desktopIpc
  const profiles = () => settings.describe({ redactSecrets: true }).find(entry => entry.ns === 'llm-pi-ai')?.value?.providers ?? {}

  const rt = {
    ctx,
    home: stateRoot,
    metadataFile: 'xai-plan-' + scope + '.json',
    saveProviderModels: body => productProviders.savePlanModels(body),
    async readSecret(name) {
      const record = await credentials.readRecord(secretKey(name))
      if (record === undefined) return undefined
      if (record.kind !== 'api-key' || typeof record.key !== 'string' || record.env) throw unavailable()
      return record.key
    },
    async writeSecret(name, value) {
      await credentials.modifyRecord(secretKey(name), async () => ({ kind: 'api-key', key: value }))
    },
    deleteSecret: name => credentials.deleteRecord(secretKey(name)),
    assertPlanRoute(provider, reference, previous) {
      // An existing custom profile may already have taken this provider id or reference.
      if (previous && (previous.apiKeyEnv !== reference || previous.api !== 'openai-responses'
        || !/^http:\/\/127\.0\.0\.1:\d+\/v1$/u.test(previous.baseURL))) throw unavailable()
      if (Object.entries(profiles()).some(([id, profile]) => id !== provider && profile?.apiKeyEnv === reference)) throw unavailable()
    },
  }
  const chatgpt = installChatGPT(rt, supportsChatGPT)
  const xai = installXai(rt)

  async function dispatch({ provider, action, flow, input, consent }, remote) {
    if (provider !== CHATGPT_PROVIDER && provider !== XAI_PLAN_PROVIDER) throw new CoreError('INVALID_INPUT', 'Choose a subscription plan.')
    const chat = provider === CHATGPT_PROVIDER
    if (remote || !(chat ? supportsChatGPT : supportsXai)) {
      if (action === 'status') return { state: 'unsupported' }
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Manage this connection on the local Host.')
    }
    if (!['status', 'sign-in', 'sign-out', 'models', 'cancel', 'code'].includes(action)
      || (action === 'code' && (chat || typeof input !== 'string' || input.length > 8192))
      || (flow !== undefined && !['browser', 'device'].includes(flow))) {
      throw new CoreError('INVALID_INPUT', 'Choose an available subscription action.')
    }
    try {
      if (!chat) {
        const endpoint = action === 'status' ? 'xai-plan' : 'xai-plan-' + action
        return publicResult(await xai.endpoint(endpoint, { method: flow, input }))
      }
      const request = { status: rt.chatgpt, 'sign-in': rt.chatgptSignIn, 'sign-out': rt.chatgptSignOut,
        models: rt.chatgptModels, cancel: rt.chatgptCancel }[action]
      return publicResult(await request({ consent }))
    } catch {
      throw unavailable()
    }
  }

  return {
    dispatch,
    async restore() {
      if (!supported) return
      // Restore routes serially because they share the llm-pi-ai settings revision.
      const saved = profiles()
      if (supportsChatGPT && saved[CHATGPT_PROVIDER]) await chatgpt.restore().catch(() => {})
      if (supportsXai && saved[XAI_PLAN_PROVIDER]) await xai.restore().catch(() => {})
    },
    async close() {
      chatgpt.close()
      await xai.close()
    },
  }
}
