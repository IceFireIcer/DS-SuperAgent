// Adapted from DS Bot v0.4.14. Catalog updates use the product Host lifecycle. See NOTICE.
import { randomUUID } from 'node:crypto'

export const CHATGPT_PROVIDER = 'openai-chatgpt'
const KEY_REF = 'OPENAI_CHATGPT_API_KEY'
const unsupported = () => ({ state: 'unsupported' })
const unavailable = () => Object.assign(new Error('The desktop ChatGPT connection did not respond.'), { code: 'bot/refused' })

export function appChatGPTRequest(method, body, ipc = process, signal) {
  if (typeof ipc.send !== 'function' || signal?.aborted) return Promise.reject(unavailable())
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const abort = () => receive({ type: 'ds-superagent:chatgpt-response', id, error: true })
    const timeout = setTimeout(abort, method === 'chatgpt:sign-in' ? 310_000 : 120_000)
    const receive = message => {
      if (message?.type !== 'ds-superagent:chatgpt-response' || message.id !== id) return
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      ipc.off('message', receive)
      if (message.error) reject(Object.assign(new Error('ChatGPT request could not complete. Check the connection status.'), { code: 'bot/refused', state: message.error.state }))
      else resolve(message.result)
    }
    ipc.on('message', receive)
    signal?.addEventListener('abort', abort, { once: true })
    try { ipc.send({ type: 'ds-superagent:chatgpt', id, method, body }, error => { if (error) receive({ type: 'ds-superagent:chatgpt-response', id, error: true }) }) }
    catch { receive({ type: 'ds-superagent:chatgpt-response', id, error: true }) }
  })
}

export function install(rt, enabled) {
  const lifetime = new AbortController()
  const call = (method, body) => enabled ? appChatGPTRequest(method, body, process, lifetime.signal) : Promise.resolve(unsupported())
  let pending = Promise.resolve()
  const section = settings => settings.describe({ redactSecrets: true }).find(item => item.ns === 'llm-pi-ai')
  const synchronize = (status, refreshModels = false) => {
    const work = async () => {
      lifetime.signal.throwIfAborted()
      const settings = rt.ctx.get('settings')
      const credentials = rt.ctx.get('credentials')
      if (!settings || !credentials) throw unavailable()
      const current = section(settings)
      const previous = current?.value?.providers?.[CHATGPT_PROVIDER]
      rt.assertPlanRoute(CHATGPT_PROVIDER, KEY_REF, previous)
      if (status.state !== 'connected' && !refreshModels) {
        if (previous) await credentials.unset(KEY_REF)
        return []
      }
      let models = previous?.models ?? []
      const route = await call('chatgpt:route')
      lifetime.signal.throwIfAborted()
      await credentials.set(KEY_REF, route.secret)
      const write = async list => {
        lifetime.signal.throwIfAborted()
        // The sync owns the route's connection and models; what the provider page set
        // beside them (its retry policy) stays.
        const stored = section(settings)?.user?.providers?.[CHATGPT_PROVIDER]
        const { displayName: _name, api: _api, baseURL: _url, apiKeyEnv: _ref, models: _models, compat: _compat, ...kept } = stored && typeof stored === 'object' ? stored : {}
        const profile = { ...kept, displayName: 'ChatGPT Plan', api: 'openai-responses', baseURL: route.baseURL,
          apiKeyEnv: KEY_REF, models: list, compat: { supportsDeveloperRole: true },
        }
        await settings.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', CHATGPT_PROVIDER], value: profile }], section(settings)?.revision)
      }
      if (previous) await write(models)
      if (refreshModels || !models.length) models = await call('chatgpt:models')
      lifetime.signal.throwIfAborted()
      // Seed the route with bare ids/names so saveProviderModels writes the normalized
      // pi-ai fields (input, contextWindow, reasoningEfforts) without leaving extra keys.
      if (!previous && models.length) {
        await write(models.map(({ id, name }) => ({ id, ...(typeof name === 'string' && name.trim() !== '' ? { name: name.trim() } : {}) })))
      }
      if ((refreshModels || !previous) && models.length) await rt.saveProviderModels({ provider: CHATGPT_PROVIDER, models })
      return models
    }
    const result = pending.then(work)
    pending = result.catch(() => {})
    return result
  }
  const chatgpt = () => call('chatgpt:status')
  const chatgptSignIn = async body => {
    const status = await call('chatgpt:sign-in', { consent: body?.consent === true })
    if (enabled) await synchronize(status, status.state === 'connected')
    return status
  }
  const chatgptModels = async () => {
    if (!enabled) return unsupported()
    return synchronize(await chatgpt(), true)
  }
  Object.assign(rt, { chatgpt, chatgptSignIn, chatgptModels,
    chatgptCancel: () => call('chatgpt:cancel'),
    chatgptSignOut: async () => {
      const status = await call('chatgpt:sign-out')
      if (enabled) await synchronize(status)
      return status
    },
  })
  return {
    restore: async () => synchronize(await chatgpt()),
    close: () => lifetime.abort(),
  }
}
