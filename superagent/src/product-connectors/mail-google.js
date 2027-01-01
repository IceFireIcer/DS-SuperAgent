// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.
import { randomUUID } from 'node:crypto'
import { refreshTokens, rediscover, beginBrowser, exchange } from './mcp-oauth.js'

const GOOGLE_ISSUER = 'https://accounts.google.com'
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const GOOGLE_TOKEN_ORIGIN = new URL(GOOGLE_TOKEN_ENDPOINT).origin
const GOOGLE_SCOPES = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify'

export function googleSignIn(fetcher = fetch) {
  let googleDiscovery
  let disposed = false
  const results = new Map()
  const googleClient = () => ({
    id: process.env.DS_SUPERAGENT_GOOGLE_OAUTH_CLIENT_ID,
    secret: process.env.DS_SUPERAGENT_GOOGLE_OAUTH_CLIENT_SECRET,
  })
  const googleReady = () => Boolean(googleClient().id && googleClient().secret)
  const request = (url, init) => fetcher(url, { ...init, redirect: 'error' })


  async function resolveGoogleDiscovery() {
    if (googleDiscovery !== undefined) return googleDiscovery
    try {
      const found = await rediscover(
        {
          authorizationServerUrl: GOOGLE_ISSUER,
          issuer: GOOGLE_ISSUER,
          tokenEndpointOrigin: GOOGLE_TOKEN_ORIGIN,
          resource: undefined,
          scope: GOOGLE_SCOPES,
        },
        { fetch: request },
      )
      if (found.metadata?.token_endpoint === GOOGLE_TOKEN_ENDPOINT && found.metadata?.issuer === GOOGLE_ISSUER
        && new URL(found.metadata.authorization_endpoint).origin === GOOGLE_ISSUER) {
        googleDiscovery = found
        return found
      }
    } catch (error) {
      if (error?.code !== 'oauth-discovery') throw error
    }
    // Without metadata the OAuth SDK falls back to accounts.google.com/token, which returns 400.
    return {
      authorizationServerUrl: GOOGLE_ISSUER,
      metadata: {
        issuer: GOOGLE_ISSUER,
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_endpoint: GOOGLE_TOKEN_ENDPOINT,
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      },
      tokenEndpointOrigin: GOOGLE_TOKEN_ORIGIN,
      resource: undefined,
      scope: GOOGLE_SCOPES,
    }
  }

  const SIGN_IN_TIMEOUT_MS = 10 * 60_000
  const googlePendings = new Map()
  const activeGoogleListeners = new Set()
  const closeGoogleListener = (listener, { immediate = false, response } = {}) => {
    if (!listener) return
    listener.close()
    if (immediate) {
      listener.closeAllConnections?.()
      return
    }
    listener.closeIdleConnections?.()
    let scheduled = false
    const scheduleForceClose = () => {
      if (scheduled) return
      scheduled = true
      const grace = setTimeout(() => listener.closeAllConnections?.(), 250)
      grace.unref?.()
      listener.once('close', () => clearTimeout(grace))
    }
    if (response && !response.writableFinished) {
      response.once('finish', scheduleForceClose)
      response.once('close', scheduleForceClose)
    } else {
      scheduleForceClose()
    }
  }
  const dropGooglePending = (key, status = 'cancelled', response) => {
    const pending = googlePendings.get(key)
    if (pending === undefined) return
    googlePendings.delete(key)
    results.set(pending.id, status)
    if (results.size > 64) results.delete(results.keys().next().value)
    pending.controller.abort()
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    closeGoogleListener(pending.listener, { immediate: !response, response })
  }

  async function beginGoogle(address, accept) {
    if (disposed || !googleReady()) throw new Error('Google sign-in is unavailable')
    const client = googleClient()
    const discovery = await resolveGoogleDiscovery()
    if (disposed || googlePendings.size >= 20) throw new Error('Google sign-in is unavailable')
    dropGooglePending(address)
    const pending = { id: randomUUID(), controller: new AbortController() }
    googlePendings.set(address, pending)
    let listener
    try {
      const { createServer } = await import('node:http')
      if (disposed) throw new Error('Mail connector is closed')
      listener = createServer({ maxHeaderSize: 8192, headersTimeout: 5000 }, (req, res) => {
        req.on('error', () => res.destroy())
        res.on('error', () => req.destroy())
        res.setHeader('cache-control', 'no-store')
        res.setHeader('referrer-policy', 'no-referrer')
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        if (req.method !== 'GET' || !pending.url || pending.exchanging || req.headers.host !== new URL(pending.redirectUri).host
          || req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']
          || !req.url?.startsWith('/') || req.url.startsWith('//')) { res.writeHead(403); res.end(); return }
        let url
        try { url = new URL(req.url ?? '/', 'http://127.0.0.1') } catch { res.writeHead(400); res.end(); return }
        if (url.pathname === '/superagent/oauth/open/' + pending.id && !url.search && !req.headers.origin) {
          res.writeHead(302, { location: pending.url }); res.end(); return
        }
        if (url.pathname !== '/callback' || url.searchParams.getAll('state').length !== 1
          || url.searchParams.get('state') !== pending.state || googlePendings.get(address) !== pending) {
          res.writeHead(400); res.end('Invalid sign-in attempt.'); return
        }
        pending.exchanging = true
        const finish = ok => {
          if (googlePendings.get(address) !== pending) return
          dropGooglePending(address, ok ? 'authorized' : 'failed', res)
          res.writeHead(ok ? 200 : 400)
          res.end(ok ? 'Signed in. Return to DS SuperAgent.' : 'Google sign-in failed. Return to DS SuperAgent and try again.')
        }
        const complete = async () => {
          const code = url.searchParams.get('code')
          if (!code || url.searchParams.getAll('code').length !== 1 || url.searchParams.has('error')) return false
          const { signal } = pending.controller
          const tokens = await exchange(discovery, { client_id: client.id, client_secret: client.secret }, {
            code, codeVerifier: pending.codeVerifier, redirectUri: pending.redirectUri, iss: url.searchParams.get('iss') ?? undefined,
          }, { fetch: request })
          signal.throwIfAborted()
          const email = await googleEmail(tokens.access_token)
          signal.throwIfAborted()
          if (address && email !== address || !tokens.refresh_token) return false
          await accept(email, JSON.stringify({ access: tokens.access_token, refresh: tokens.refresh_token }), signal)
          return true
        }
        void complete().then(finish, () => finish(false))
      })
      activeGoogleListeners.add(listener)
      listener.once('close', () => activeGoogleListeners.delete(listener))
      listener.on('error', () => { if (googlePendings.get(address) === pending) dropGooglePending(address, 'failed') })
      await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve) })
      if (disposed || googlePendings.get(address) !== pending) {
        closeGoogleListener(listener, { immediate: true })
        if (disposed) throw new Error('Mail connector is closed')
        throw new Error('Google sign-in was superseded')
      }
      pending.listener = listener
      pending.redirectUri = `http://127.0.0.1:${listener.address().port}/callback`
      const state = randomUUID()
      const { url, codeVerifier } = await beginBrowser(discovery, { client_id: client.id, client_secret: client.secret }, pending.redirectUri, { state, scope: GOOGLE_SCOPES })
      if (disposed || googlePendings.get(address) !== pending) {
        closeGoogleListener(listener, { immediate: true })
        if (disposed) throw new Error('Mail connector is closed')
        throw new Error('Google sign-in was superseded')
      }
      const authUrl = new URL(url)
      authUrl.searchParams.set('access_type', 'offline')
      authUrl.searchParams.set('prompt', 'consent')
      if (address) authUrl.searchParams.set('login_hint', address)
      pending.codeVerifier = codeVerifier
      pending.state = state
      if (authUrl.origin !== GOOGLE_ISSUER) throw new Error('Unexpected Google sign-in endpoint')
      pending.url = authUrl.toString()
      pending.timer = setTimeout(() => dropGooglePending(address, 'expired'), SIGN_IN_TIMEOUT_MS)
      pending.timer.unref?.()
    } catch (error) {
      closeGoogleListener(listener, { immediate: true })
      if (googlePendings.get(address) === pending) dropGooglePending(address)
      throw error
    }
    return { loginId: pending.id, openUrl: 'http://127.0.0.1:' + listener.address().port + '/superagent/oauth/open/' + pending.id }
  }

  async function googleEmail(token) {
    const response = await request('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {})
      throw new Error(`Google userinfo answered ${response.status}`)
    }
    const body = await response.json().catch(() => ({}))
    if (body.email_verified !== true || typeof body.email !== 'string' || body.email.trim() === '') throw new Error('Google did not say which account this is')
    return body.email.trim().toLowerCase()
  }

  async function refreshGoogle(credentials, address) {
    if (disposed || !googleReady()) throw new Error('Sign in again')
    const client = googleClient()
    const discovery = await resolveGoogleDiscovery()
    const tokens = await refreshTokens(discovery, { client_id: client.id, client_secret: client.secret },
      credentials.refresh, { scope: GOOGLE_SCOPES, expectedTokenEndpointOrigin: GOOGLE_TOKEN_ORIGIN, fetch: request })
    if (disposed || await googleEmail(tokens.access_token) !== address) throw new Error('Sign in again')
    return { access: tokens.access_token, refresh: tokens.refresh_token || credentials.refresh }
  }

  return {
    ready: googleReady,
    start: beginGoogle,
    refresh: refreshGoogle,
    status(id, cancel = false) {
      for (const [address, pending] of googlePendings) {
        if (pending.id !== id) continue
        if (cancel && !pending.exchanging) dropGooglePending(address)
        else return 'pending'
      }
      return results.get(id) ?? 'expired'
    },
    disconnect: dropGooglePending,
    close() {
      disposed = true
      for (const address of googlePendings.keys()) dropGooglePending(address)
      for (const listener of activeGoogleListeners) closeGoogleListener(listener, { immediate: true })
      activeGoogleListeners.clear()
    },
  }
}
