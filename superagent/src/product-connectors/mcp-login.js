// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { preferredCallbackLang, sendOAuthCallbackPage } from '../oauth-callback-page.js'
import * as oauth from './mcp-oauth.js'

const CHECK_TIMEOUT_MS = 15_000
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
const GITHUB_API = 'https://api.github.com'

// Asks GitHub who the token belongs to. Any token GitHub accepts passes.
export async function signIn(token, { api = GITHUB_API, fetch: request = fetch } = {}) {
  let response
  try {
    response = await request(`${api.replace(/\/$/, '')}/user`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ds-superagent', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
  } catch {
    throw new Error('Could not reach GitHub')
  }
  if (response.status === 401) throw new Error('GitHub did not accept this token')
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  const user = await response.json().catch(() => ({}))
  if (typeof user?.login !== 'string') throw new Error('GitHub did not say who this token belongs to')
  return { login: user.login }
}

export function connectorLogins(request) {
  const pendings = new Map()
  const statuses = new Map()
  const reason = () => 'Authorization failed. Check the OAuth app and callback URL.'
  let stopped = false

  // close() waits for the connections still open on the listener, and a browser
  // keeps one alive: the callback port would stay bound after the attempt ends.
  // When tearing down right after sending the callback HTML (`response`), wait
  // for the response to flush cleanly with `Connection: close` before forcing
  // any lingering sockets closed so the browser never receives a TCP RST.
  const closeListener = (listener, { response } = {}) => new Promise(resolve => {
    if (listener?.listening !== true) { resolve(); return }
    const forceCloseSockets = () => {
      for (const socket of listener.loopbackSockets ?? []) socket.destroy()
      listener.loopbackSockets?.clear()
    }
    if (!response) {
      forceCloseSockets()
      try { listener.close(() => resolve()) } catch { resolve() }
      return
    }
    let settled = false
    let grace = null
    const done = () => {
      if (settled) return
      settled = true
      if (grace !== null) clearTimeout(grace)
      resolve()
    }
    try { listener.close(done) } catch { done(); return }
    listener.closeIdleConnections?.()
    let scheduled = false
    const scheduleForce = () => {
      if (scheduled || settled) return
      scheduled = true
      grace = setTimeout(() => {
        forceCloseSockets()
        done()
      }, 250)
      grace.unref?.()
    }
    if (!response.writableFinished && !response.destroyed) {
      response.once('finish', scheduleForce)
      response.once('close', scheduleForce)
    } else {
      scheduleForce()
    }
  })

  async function endPending(id, status, expectedPending, { response } = {}) {
    const pending = pendings.get(id)
    if (expectedPending !== undefined && pending !== expectedPending) return false
    pendings.delete(id)
    if (pending?.timer !== undefined) clearTimeout(pending.timer)
    // Update status synchronously before awaiting listener teardown so a newer
    // attempt started while sockets drain can never have its status clobbered.
    if (status !== undefined) statuses.set(id, status)
    else statuses.delete(id)
    await closeListener(pending?.listener, { response })
    return true
  }

  // The loopback server for the browser flow: fixed port first, else a random one.
  async function loopback(ready) {
    const listener = createServer((req, res) => {
      req.on('error', () => res.destroy())
      res.on('error', () => req.destroy())
      let url
      try { url = new URL(req.url ?? '/', 'http://127.0.0.1') } catch { res.writeHead(400); res.end(); return }
      if (url.pathname !== '/callback') { res.writeHead(404); res.end(); return }
      const lang = preferredCallbackLang(req.headers['accept-language'])
      if (!ready.matches(url.searchParams.get('state'))) { res.writeHead(400); res.end(); return }
      const failed = Boolean(url.searchParams.get('error')) || !url.searchParams.get('code')
      sendOAuthCallbackPage(res, {
        status: 200,
        ok: !failed,
        title: failed
          ? (lang === 'zh' ? '未完成登录' : 'Sign-in not completed')
          : (lang === 'zh' ? '已登录 DS SuperAgent' : 'Signed in'),
        body: lang === 'zh'
          ? '你可以关闭此标签页并返回 DS SuperAgent。'
          : 'You can close this tab and return to DS SuperAgent.',
        lang,
        closeConnection: true,
      })
      void ready({ code: url.searchParams.get('code'), state: url.searchParams.get('state'), iss: url.searchParams.get('iss'), error: url.searchParams.get('error'), errorDescription: url.searchParams.get('error_description'), response: res }).catch(() => {})
    })
    const sockets = new Set()
    listener.loopbackSockets = sockets
    listener.on('connection', socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })

    const listen = port => new Promise((resolve, reject) => {
      const onError = error => { listener.off('listening', onOk); reject(error) }
      const onOk = () => { listener.off('error', onError); resolve() }
      listener.once('error', onError)
      listener.once('listening', onOk)
      listener.listen(port, '127.0.0.1')
    })
    try {
      await listen(oauth.FIXED_CALLBACK_PORT)
      return { listener, fixed: true, redirectUri: `http://127.0.0.1:${oauth.FIXED_CALLBACK_PORT}/callback` }
    } catch {
      await listen(0)
      const port = listener.address().port
      return { listener, fixed: false, redirectUri: `http://127.0.0.1:${port}/callback` }
    }
  }

  async function startBrowserFlow(id, entry, pending, expectedPending) {
    const callback = result => completeBrowser(id, result)
    callback.matches = state => !!state && pendings.get(id)?.expectedState === state
    const bound = pending.listener === undefined ? await loopback(callback) : pending
    const { listener, fixed, redirectUri } = bound
    // A reused listener arrives with the replaced attempt's timeout, which would
    // otherwise end this one when it fires.
    const { timer: previousTimer, pendingClient: explicitClient, ...rest } = pending
    if (previousTimer !== undefined) clearTimeout(previousTimer)
    if (stopped || (expectedPending !== undefined && pendings.get(id) !== expectedPending)) {
      if (pending.listener === undefined) await closeListener(listener)
      return
    }
    const attempt = { ...rest, listener, fixed, redirectUri }
    pendings.set(id, attempt)
    try {
      const storedClient = explicitClient ?? pending.storedClient
      // Hold any newly registered or selected client in memory until token
      // exchange succeeds so a cancelled or failed re-sign-in never overwrites
      // the active connection's client or secret.
      let registeredClient
      const persist = async (client) => { registeredClient = client }
      const resolved = await oauth.resolveClient(entry, pending.discovery, redirectUri, fixed, storedClient, { persist, fetch: request })
      if (stopped || pendings.get(id) !== attempt) {
        if (stopped) await endPending(id, undefined, attempt)
        return
      }
      if (resolved === null) {
        const timer = setTimeout(() => void expire(id, attempt), SIGN_IN_TIMEOUT_MS)
        timer.unref?.()
        attempt.timer = timer
        statuses.set(id, { state: 'needs-client', owner: 'sign-in' })
        return
      }
      const trustScope = oauth.clientTrustScope(pending.discovery)
      const pendingClient = registeredClient ?? (resolved.via === 'dcr' && storedClient !== undefined
        ? {
          ...storedClient,
          ...trustScope,
          via: 'dcr',
          clientId: resolved.clientInformation.client_id,
          ...(resolved.clientInformation.client_secret !== undefined ? { clientSecret: resolved.clientInformation.client_secret } : {}),
        }
        : {
          via: resolved.via,
          clientId: resolved.clientInformation.client_id,
          ...(resolved.via !== 'cimd' && resolved.via !== 'catalog' && resolved.clientInformation.client_secret !== undefined ? { clientSecret: resolved.clientInformation.client_secret } : {}),
          ...trustScope,
        })
      const stateParam = randomBytes(16).toString('base64url')
      const { url, codeVerifier } = await oauth.beginBrowser(pending.discovery, resolved.clientInformation, redirectUri, { state: stateParam })
      if (stopped || pendings.get(id) !== attempt) {
        if (stopped) await endPending(id, undefined, attempt)
        return
      }
      if (new URL(url).protocol !== 'https:') throw new Error('Invalid sign-in URL')
      const timer = setTimeout(() => void expire(id, attempt), SIGN_IN_TIMEOUT_MS)
      timer.unref?.()
      Object.assign(attempt, {
        kind: 'browser',
        codeVerifier,
        expectedState: stateParam,
        clientInformation: resolved.clientInformation,
        pendingClient,
        row: { kind: 'browser', url },
        timer,
      })
      statuses.set(id, { state: 'connecting', owner: 'sign-in' })
    } catch (error) {
      await endPending(id, { state: 'error', error: reason(error), owner: 'sign-in' }, attempt)
      throw error
    }
  }

  async function expire(id, expectedPending) {
    await endPending(id, { state: 'error', error: 'Sign-in timed out', owner: 'sign-in' }, expectedPending)
  }

  async function completeBrowser(id, result) {
    const pending = pendings.get(id)
    if (!pending || pending.kind !== 'browser' || pending.committing || result.state !== pending.expectedState) return
    pending.committing = true
    try {
      if (result.error !== null && result.error !== undefined) throw new Error(result.errorDescription ?? result.error)
      if (!result.code) throw new Error('No sign-in code')
      const tokens = await oauth.exchange(pending.discovery, pending.clientInformation, { code: result.code, codeVerifier: pending.codeVerifier, redirectUri: pending.redirectUri, iss: result.iss ?? undefined }, { fetch: request })
      // Re-confirm this attempt was not cancelled or superseded while `exchange()`
      // was in flight so a late callback can never overwrite credentials or wipe a
      // newer sign-in attempt.
      if (stopped || pendings.get(id) !== pending) return
      await pending.save({ tokens, client: pending.pendingClient, oauth: pending.pendingOauth }, () => !stopped && pendings.get(id) === pending)
      await endPending(id, undefined, pending, { response: result.response })
    } catch (error) {
      await endPending(id, { state: 'error', error: reason(error) }, pending, { response: result.response })
    }
  }

  async function startDeviceFlow(id, entry, pending) {
    const clientId = entry.auth.client.id
    const device = await oauth.deviceBegin(clientId, (entry.auth.scopes ?? []).join(' '), { fetch: request })
    if (stopped || pendings.get(id) !== pending) return
    if (new URL(device.verificationUri).protocol !== 'https:') throw new Error('Invalid device URL')
    const poll = async () => {
      const current = pendings.get(id)
      if (current !== pending || stopped) return
      if (Date.now() >= current.device.expiresAt) { await expire(id, current); return }
      try {
        const step = await oauth.devicePoll(clientId, current.device, { fetch: request })
        if (pendings.get(id) !== current || stopped) return
        if (step.state === 'done') {
          await current.save({ tokens: { access_token: step.token } }, () => !stopped && pendings.get(id) === current)
          await endPending(id, undefined, current)
          return
        }
        if (step.state === 'error') { await endPending(id, { state: 'error', error: reason(step.error) }, current); return }
        if (step.state === 'slow_down') current.interval += 5
      } catch (error) {
        await endPending(id, { state: 'error', error: reason(error) }, current)
        return
      }
      current.timer = setTimeout(() => void poll(), current.interval * 1000)
      current.timer.unref?.()
    }
    const timer = setTimeout(() => void poll(), device.interval * 1000)
    timer.unref?.()
    Object.assign(pending, {
      kind: 'device', device, interval: device.interval,
      row: { kind: 'device', userCode: device.userCode, verificationUri: device.verificationUri, expiresAt: device.expiresAt },
      timer,
    })
  }

  async function start(entry, storedClient, save) {
    const { id } = entry
    if (stopped) throw new Error('Host closed')
    if (pendings.has(id)) throw new Error('Authorization pending')
    const marker = { loginId: randomUUID(), entry, storedClient, save }
    pendings.set(id, marker)
    statuses.set(id, { state: 'connecting' })
    try {
      if (entry.auth.client?.deviceFlow === true) {
        if (!entry.auth.client.id) throw new Error('Missing client ID')
        await startDeviceFlow(id, entry, marker)
        return
      }
      const remote = entry.remote.url
      const discovery = await oauth.discover(remote, { fetch: request })
      if (stopped || pendings.get(id) !== marker) return
      if (discovery.metadata === undefined) throw new Error('This service does not publish OAuth sign-in metadata')
      // Hold the prospective pin on the pending sign-in session in memory; it
      // is committed atomically with the new tokens once authorization finishes,
      // so a cancelled or failed re-sign-in leaves the existing pin untouched.
      const pendingOauth = {
        authorizationServerUrl: discovery.authorizationServerUrl,
        resource: discovery.resource,
        scope: discovery.scope,
        issuer: typeof discovery.metadata.issuer === 'string' ? discovery.metadata.issuer : undefined,
        tokenEndpointOrigin: oauth.tokenEndpointOrigin(discovery.authorizationServerUrl, discovery.metadata),
      }
      await startBrowserFlow(id, entry, { ...marker, discovery, pendingOauth }, marker)
    } catch (error) {
      await endPending(id, { state: 'error', error: reason(error) }, marker)
    }
  }

  function view(id, remote) {
    const pending = pendings.get(id)
    return { ...statuses.get(id), ...(!remote && pending ? { loginId: pending.loginId, pending: pending.row, redirectUri: pending.redirectUri } : {}) }
  }

  async function answer(id, loginId, action, body) {
    const pending = pendings.get(id)
    if (!pending || pending.loginId !== loginId) throw new Error('No sign-in is waiting')
    if (action === 'cancel') return endPending(id, undefined, pending)
    if (action === 'client' && pending.discovery && !pending.kind) {
      const clientId = String(body.clientId ?? '').trim()
      if (!clientId || typeof body.clientSecret !== 'string' && body.clientSecret !== undefined) throw new Error('Invalid client ID')
      const pendingClient = { via: 'manual', clientId, clientSecret: body.clientSecret, ...oauth.clientTrustScope(pending.discovery) }
      return startBrowserFlow(id, pending.entry, { ...pending, pendingClient }, pending)
    }
    if (action !== 'code' || pending.kind !== 'browser') throw new Error('No browser sign-in is waiting')
    const url = new URL(body.input)
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    if (!code || state !== pending.expectedState || url.origin + url.pathname !== pending.redirectUri) throw new Error('Wrong callback')
    await completeBrowser(id, { code, state, iss: url.searchParams.get('iss') })
  }

  function close() {
    stopped = true
    for (const [id, pending] of pendings) void endPending(id, undefined, pending)
  }

  return { view, start, answer, close, forget: id => endPending(id) }
}

export async function refreshGrant(saved, request) {
  const discovery = await oauth.rediscover(saved.oauth, { fetch: request })
  if (!oauth.clientScopeMatches(saved.client, discovery)) throw oauth.lockError()
  const client = { client_id: saved.client.clientId, ...(saved.client.clientSecret ? { client_secret: saved.client.clientSecret } : {}) }
  return oauth.refreshTokens(discovery, client, saved.refreshToken, {
    scope: saved.oauth.scope, expectedTokenEndpointOrigin: saved.oauth.tokenEndpointOrigin, fetch: request,
  })
}
