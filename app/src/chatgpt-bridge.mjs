// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.
export const CHATGPT_METHODS = new Set(['chatgpt:status', 'chatgpt:sign-in', 'chatgpt:cancel', 'chatgpt:sign-out', 'chatgpt:models', 'chatgpt:route'])
const METHODS = CHATGPT_METHODS

export function createChatGPTBridge({ signIn, relay, getSignIn, getRelay, openExternal }) {
  let signingIn
  let closed = false
  let resolvedSignIn = signIn
  let resolvedRelay = relay
  let signInPromise
  let relayPromise

  const ensureSignIn = () => {
    if (resolvedSignIn) return Promise.resolve(resolvedSignIn)
    signInPromise ??= Promise.resolve().then(getSignIn).then((value) => {
      resolvedSignIn = value
      return value
    }, (error) => {
      signInPromise = undefined
      throw error
    })
    return signInPromise
  }

  const ensureRelay = () => {
    if (closed) return Promise.reject(new Error('ChatGPT bridge closed.'))
    if (resolvedRelay) return Promise.resolve(resolvedRelay)
    if (relayPromise) return relayPromise
    const current = ensureSignIn().then(si => getRelay(si)).then(async (value) => {
      if (closed || current !== relayPromise) {
        await Promise.resolve(value.close()).catch(() => {})
        throw new Error('ChatGPT bridge closed.')
      }
      resolvedRelay = value
      return value
    }, (error) => {
      if (current === relayPromise) relayPromise = undefined
      throw error
    })
    relayPromise = current
    return relayPromise
  }

  const retireRelay = () => {
    const active = resolvedRelay
    const starting = relayPromise
    resolvedRelay = undefined
    relayPromise = undefined
    return active ? Promise.resolve(active.close()) : starting?.catch(() => {}) ?? Promise.resolve()
  }

  const request = async (method, body = {}) => {
    switch (method) {
      case 'chatgpt:status': return (await ensureSignIn()).status()
      case 'chatgpt:route': return (await ensureRelay()).route()
      case 'chatgpt:models': return (await ensureSignIn()).listModels()
      case 'chatgpt:cancel': {
        signingIn?.abort()
        return (await ensureSignIn()).status()
      }
      case 'chatgpt:sign-out': {
        signingIn?.abort()
        const si = await ensureSignIn()
        const [status] = await Promise.all([si.signOut(), retireRelay()])
        return status
      }
      case 'chatgpt:sign-in': {
        if (signingIn) throw new Error('Sign-in is already running.')
        const controller = new AbortController()
        signingIn = controller
        try {
          const si = await ensureSignIn()
          return await si.signIn({ openExternal, signal: controller.signal, consent: body?.consent === true })
        } finally {
          signingIn = undefined
        }
      }
      default: throw new Error('Unknown ChatGPT request.')
    }
  }
  return {
    handle(message, send) {
      if (closed || message?.type !== 'ds-superagent:chatgpt' || typeof message.id !== 'string' || !METHODS.has(message.method)) return false
      const reply = response => { try { send(response) } catch {} }
      void request(message.method, message.body).then(result => reply({ type: 'ds-superagent:chatgpt-response', id: message.id, result }),
        () => reply({ type: 'ds-superagent:chatgpt-response', id: message.id, error: { ...(resolvedSignIn?.status() ?? { state: 'temporarily-unavailable' }), message: 'ChatGPT request could not complete. Check the connection status.' } }))
      return true
    },
    close() {
      closed = true
      signingIn?.abort()
      return retireRelay()
    },
  }
}
