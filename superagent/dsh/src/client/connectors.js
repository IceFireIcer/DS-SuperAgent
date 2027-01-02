// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.
import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { SwitchRow } from './product-card.js'
import { Segmented, useMorph } from './motion.js'
import { openPage, reserveWindow } from './open-window.js'
import { MaskedInput } from './chat-secrets.js'
import { hostText, t } from './i18n.js'
import { CheckIcon } from './icons.js'
import { MARKS } from './connector-marks.js'


function lruSet(map, key, value, max) {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > max) map.delete(map.keys().next().value)
}

function Switch({ on, label, disabled = false, className = '', onChange }) {
  return h('button', {
    type: 'button',
    role: 'switch',
    className: className ? `bt-switch ${className}` : 'bt-switch',
    'aria-checked': on,
    'aria-label': label,
    disabled,
    onClick: () => onChange(!on),
  }, h('span', { className: 'bt-switch-knob', 'aria-hidden': true }))
}

const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new'
// Rows show the service mark, or a generated monogram for custom entries.
export function ConnectorMark({ connector }) {
  const Mark = Object.hasOwn(MARKS, connector.id) && MARKS[connector.id]
  if (Mark) return h(Mark)
  let hash = 0
  for (const ch of String(connector.id)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return h('span', { className: 'bt-connector-mono', style: { '--bt-hue': hash % 360 }, 'aria-hidden': true }, (connector.name ?? '?').slice(0, 1).toUpperCase())
}


export function cliSetupText(setup) {
  if (!setup) return null
  if (setup.phase === 'downloading') {
    return typeof setup.progress === 'number'
      ? t('Downloading Grok CLI… {percent}%', { percent: setup.progress })
      : t('Downloading Grok CLI…')
  }
  if (setup.phase === 'verifying') return t('Setting up Grok CLI…')
  return null
}

function statusText(connector) {
  if (connector.state === 'connecting') {
    if (connector.pending) return t('Waiting for sign-in…')
    return cliSetupText(connector.cli?.setup) ?? t('Connecting…')
  }
  if (connector.state === 'needs-sign-in') return t('Sign in again')
  if (connector.state === 'needs-client') return t('This service needs an app client ID')
  if (connector.state === 'error') return t('Could not connect: {error}', { error: hostText(connector.error ?? '') })
  if (connector.state === 'ready') {
    const who = connector.account ? t('Connected as {account}', { account: connector.account }) : t('Connected')
    return connector.tools > 0 ? `${who} · ${t('{count} tools', { count: connector.tools })}` : who
  }
  return connector.about ? t(connector.about) : ''
}

// Sign-in pages open on their own when Connect is clicked; these panels say what
// is happening and keep a way back if the page was closed or never came back.
function BrowserPanel({ connector, actions, run }) {
  const [pasting, setPasting] = useState(false)
  const [input, setInput] = useState('')
  const controls = h('span', { className: 'bt-connector-form-actions' },
    h('button', { type: 'button', className: 'bt-connector-link', onClick: () => openPage(connector.pending.url) }, t('Open again')),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => void run(actions.connectorCancel(connector.id)) }, t('Cancel')))
  return h('div', { className: 'bt-connector-form' },
    h('span', { className: 'bt-connector-wait' }, t('Finish signing in in your browser.')),
    pasting
      ? [
        h('div', { key: 'paste', className: 'bt-connector-form-row' },
          h('input', { className: 'bt-input', 'aria-label': t('Paste the address you land on'), placeholder: t('Paste the address you land on'), value: input, spellCheck: false, autoComplete: 'off', autoFocus: true, onChange: e => setInput(e.target.value) }),
          h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: input.trim() === '', onClick: () => void run(actions.connectorSignInCode(connector.id, input.trim())) }, t('Finish sign-in'))),
        h('div', { key: 'actions', className: 'bt-connector-form-row bt-connector-form-end' }, controls),
      ]
      : h('div', { className: 'bt-connector-form-row' },
        h('button', { type: 'button', className: 'bt-connector-link', onClick: () => setPasting(true) }, t('Did not come back here?')),
        controls))
}

// The copy has to start before the sign-in page takes the focus, and the host's
// update can mount the panel before or after it ends. The panel watches this
// count, so it says "copied" only for a write that worked, in either order.
const MAX_CODE_COPIES = 50
export const codeCopies = new Map()
const copyWatchers = new Set()
const copyCode = code => navigator.clipboard?.writeText(code).then(() => {
  lruSet(codeCopies, code, (codeCopies.get(code) ?? 0) + 1, MAX_CODE_COPIES)
  for (const watcher of copyWatchers) watcher()
}, () => {})
const watchCopies = (watcher) => { copyWatchers.add(watcher); return () => copyWatchers.delete(watcher) }

function DevicePanel({ connector, actions, run, onUseToken }) {
  const { userCode, verificationUri, verificationUriComplete } = connector.pending
  const openUrl = verificationUriComplete || verificationUri
  const hostLabel = verificationUri.replace(/^https?:\/\//, '').split('?')[0]
  const copies = useSyncExternalStore(watchCopies, () => codeCopies.get(userCode) ?? 0)
  return h('div', { className: 'bt-connector-form' },
    h('div', { className: 'bt-connector-device' },
      h('code', { className: 'bt-connector-code' }, userCode),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => void copyCode(userCode) }, t('Copy')),
      h('span', { className: 'bt-connector-copied', role: 'status' },
        copies > 0 ? h('span', { key: copies, className: 'bt-connector-copied-text' }, h(CheckIcon), t('Copied to clipboard')) : null)),
    h('div', { className: 'bt-connector-form-row' },
      h('span', { className: 'bt-connector-wait' }, t('Paste the code on {host} and authorize.', { host: hostLabel })),
      h('button', { type: 'button', className: 'bt-connector-link', onClick: () => openPage(openUrl) }, t('Open again')),
      connector.auth?.token === true && onUseToken ? h('button', { type: 'button', className: 'bt-connector-link', onClick: () => void run(actions.connectorCancel(connector.id), onUseToken) }, t('Use a token instead')) : null,
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => void run(actions.connectorCancel(connector.id)) }, t('Cancel'))))
}

// What a sign-in in progress shows, on a catalog tile and in the app's own view.
export function SignInPanel({ connector, actions, run, onUseToken }) {
  const kind = connector.pending?.kind
  if (kind === 'browser') return h(BrowserPanel, { connector, actions, run })
  if (kind === 'device') return h(DevicePanel, { connector, actions, run, onUseToken })
  return null
}

function ClientPanel({ connector, actions, run }) {
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const setup = connector.auth?.clientSetup
  const app = setup?.appUrl?.replace(/^https?:\/\//, '')
  const uri = connector.redirectUri
  const copies = useSyncExternalStore(watchCopies, () => codeCopies.get(uri) ?? 0)
  return h('div', { className: 'bt-connector-form' },
    // The app on the service side has to know the address the browser comes back
    // to, and its own MCP features, before the pasted client can sign in.
    h('div', { className: 'bt-connector-setup' },
      h('ol', { className: 'bt-connector-steps' },
        h('li', null,
          h('span', null, setup?.kind === 'slack'
            ? t('In OAuth & Permissions at {app}, add this redirect URL:', { app })
            : t('In the app settings, add this redirect URL:')),
          uri ? h('div', { className: 'bt-connector-setup-uri' },
            h('code', { className: 'bt-connector-uri' }, uri),
            h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => void copyCode(uri) }, t('Copy')),
            copies > 0 ? h('span', { className: 'bt-connector-copied', role: 'status' },
              h('span', { key: copies, className: 'bt-connector-copied-text' }, h(CheckIcon), t('Copied to clipboard'))) : null) : null),
        setup?.kind === 'slack' ? h('li', null, t('Turn on the MCP features and scopes the app needs.')) : null,
        h('li', null, t('Copy the Client ID and Client Secret here.')))),
    h('input', { className: 'bt-input', 'aria-label': t('Client ID'), placeholder: t('Client ID'), value: clientId, spellCheck: false, autoComplete: 'off', onChange: e => setClientId(e.target.value) }),
    h('label', { className: 'bt-q-field bt-secret-field' }, h(MaskedInput, { value: clientSecret, onChange: setClientSecret, label: t('Optional client secret') })),
    h('div', { className: 'bt-connector-form-row' },
      setup?.appUrl
        ? h('button', { type: 'button', className: 'bt-connector-link', onClick: () => openPage(setup.appUrl) }, t('Open app settings'))
        : h('span', { className: 'bt-connector-wait' }),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => void run(actions.connectorCancel(connector.id)) }, t('Cancel')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: clientId.trim() === '', onClick: () => void run(actions.connectorClient(connector.id, clientId.trim(), clientSecret.trim() || undefined)) }, t('Continue'))))
}

function TokenPanel({ connector, actions, run, onDone }) {
  const [token, setToken] = useState('')
  const isKey = connector.auth?.kind === 'key'
  const connect = () => {
    if (token.trim() === '') return
    void run(isKey ? actions.connectorConnect(connector.id, { key: token.trim() }) : actions.connectorConnect(connector.id, { token: token.trim() }), () => { setToken(''); onDone?.() })
  }
  return h('div', { className: 'bt-connector-form' },
    h('label', { className: 'bt-q-field bt-secret-field' }, h(MaskedInput, { value: token, onChange: setToken, onEnter: connect, label: isKey ? t('{name} key', { name: connector.name }) : t('{name} token', { name: connector.name }), autoFocus: true })),
    h('div', { className: 'bt-connector-form-row' },
      (connector.id === 'github' ? h('a', { className: 'bt-connector-link', href: TOKEN_URL, target: '_blank', rel: 'noopener noreferrer' }, t('Create a token on GitHub'))
        : connector.auth?.keyUrl ? h('a', { className: 'bt-connector-link', href: connector.auth.keyUrl, target: '_blank', rel: 'noopener noreferrer' }, t('Get a key')) : h('span', { className: 'bt-connector-wait' })),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: onDone }, t('Cancel')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: token.trim() === '', onClick: connect }, t('Connect'))))
}

// Opens the sign-in page the host answers with: the browser page for OAuth, or the
// device page with the code already on the clipboard. The write has to finish
// first: the page takes the focus as it opens, and an unfocused page is refused.
export const openSignIn = (win, id, view) => {
  const pending = view?.connectors?.find(entry => entry.id === id)?.pending
  if (pending?.kind === 'browser') return void win.go(pending.url)
  if (pending?.kind === 'device') {
    const target = pending.verificationUriComplete || pending.verificationUri
    return void Promise.resolve(copyCode(pending.userCode)).then(() => win.go(target))
  }
  win.close()
}

// Auto-opens the device sign-in page once when an async CLI download finishes
// and transitions directly into device-code authorization.
export function useAutoOpenCliSignIn(connector, enabled = true) {
  const sawInstall = useRef(false)
  const openedCode = useRef('')
  const phase = connector?.cli?.setup?.phase
  const pending = connector?.pending
  useEffect(() => {
    if (!enabled) return
    if (phase === 'downloading' || phase === 'verifying') {
      sawInstall.current = true
      return
    }
    if (sawInstall.current && pending?.kind === 'device' && pending.userCode && openedCode.current !== pending.userCode) {
      sawInstall.current = false
      openedCode.current = pending.userCode
      const target = pending.verificationUriComplete || pending.verificationUri
      void Promise.resolve(copyCode(pending.userCode)).then(() => { if (target) openPage(target) })
      return
    }
    if (!pending && connector?.state !== 'connecting') {
      sawInstall.current = false
    }
  }, [enabled, phase, pending?.kind, pending?.userCode, pending?.verificationUri, pending?.verificationUriComplete, connector?.state])
}

const X_MODES = [['cli', 'Grok CLI'], ['api', 'X Platform API']]
const X_CONSOLE_URL = 'https://console.x.com'
const X_DEFAULT_REDIRECT_URI = 'http://127.0.0.1:56122/callback'

function CliPanel({ connector, actions, run, onCliConnect, readOnly, busy = false, xMode = 'cli', onModeChange }) {
  const cli = connector.cli ?? {}
  const redirectUri = connector.redirectUri || X_DEFAULT_REDIRECT_URI
  const [command, setCommand] = useState(cli.command ?? '')
  const [showPath, setShowPath] = useState(Boolean(cli.command))
  const [apiAuth, setApiAuth] = useState(connector.mode === 'api' ? 'bearer' : 'oauth')
  const [bearerToken, setBearerToken] = useState('')
  const [clientId, setClientId] = useState(connector.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [includeDms, setIncludeDms] = useState(connector.includeDms === true)
  const uriCopies = useSyncExternalStore(watchCopies, () => codeCopies.get(redirectUri) ?? 0)
  useEffect(() => {
    setCommand(cli.command ?? '')
    if (cli.command) setShowPath(true)
  }, [cli.command])
  useEffect(() => {
    if (connector.mode === 'api') setApiAuth('bearer')
    else if (connector.mode === 'oauth') setApiAuth('oauth')
  }, [connector.mode])
  useEffect(() => {
    if (connector.clientId) setClientId(connector.clientId)
  }, [connector.clientId])
  useEffect(() => {
    setIncludeDms(connector.includeDms === true)
  }, [connector.includeDms])

  const dirty = command.trim() !== (cli.command ?? '')
  const settingUp = connector.state === 'connecting' && Boolean(cli.setup)
  if (settingUp || connector.pending) return null

  const ready = connector.state === 'ready'
  if (ready) {
    if (readOnly || connector.mode === 'api' || connector.mode === 'oauth') return null
    return h('div', { className: 'bt-connector-form' },
      !showPath ? h('div', { className: 'bt-connector-form-row' },
        h('button', { type: 'button', className: 'bt-connector-link', onClick: () => setShowPath(true) }, t('Custom CLI path'))) : null,
      showPath ? h('div', { className: 'bt-connector-form-row' },
        h('input', {
          className: 'bt-input',
          'aria-label': t('Grok CLI path'),
          placeholder: 'grok',
          value: command,
          spellCheck: false,
          autoComplete: 'off',
          onChange: e => setCommand(e.target.value),
        }),
        dirty ? h('button', {
          type: 'button',
          className: 'bt-soft bt-soft-sm',
          disabled: busy,
          onClick: () => void run(actions.connectorSet(connector.id, { command: command.trim() }), () => { if (!command.trim()) setShowPath(false) }),
        }, t('Save')) : null,
        !cli.command && !dirty ? h('button', {
          type: 'button',
          className: 'bt-soft bt-soft-sm',
          onClick: () => setShowPath(false),
        }, t('Cancel')) : null) : null)
  }

  if (readOnly) return null

  const canInstallManaged = Boolean(cli.command) && cli.installed === false
  const consoleUrl = connector.consoleUrl || X_CONSOLE_URL
  const cliSummary = t('Auto-installs Grok CLI and signs in with SpaceXSI')
  const cliHint = t('Uses your SpaceXSI plan — no X API credits required')
  const apiHint = t('console.x.com → Keys and tokens → Bearer Token')
  const cliActionLabel = busy
    ? t('Connecting…')
    : connector.state === 'needs-sign-in'
      ? t('Sign in again')
      : connector.state === 'error'
        ? t('Try again')
        : t('Connect')
  const oauthReady = clientId.trim() !== ''
  const secretPlaceholder = connector.hasClientSecret && clientId.trim() === (connector.clientId ?? '')
    ? t('Client secret (saved)')
    : t('Client secret (optional)')

  const connectApi = () => {
    if (busy || bearerToken.trim() === '') return
    void run(actions.connectorConnect(connector.id, { mode: 'api', bearerToken: bearerToken.trim() }), () => { setBearerToken('') })
  }

  const connectOAuth = () => {
    if (busy || !oauthReady) return
    const win = reserveWindow()
    const payload = {
      mode: 'oauth',
      clientId: clientId.trim(),
      includeDms,
      ...(clientSecret.trim() !== '' ? { clientSecret: clientSecret.trim() } : {}),
    }
    void run(
      actions.connectorConnect(connector.id, payload),
      (view) => { setClientSecret(''); openSignIn(win, connector.id, view) },
      () => win.close(),
    )
  }

  return h('div', { className: 'bt-connector-form bt-x-form' },
    h(Segmented, { label: t('Connection method'), value: xMode, className: 'bt-x-seg' },
      X_MODES.map(([id, label]) => h('button', {
        key: id,
        type: 'button',
        'aria-pressed': xMode === id,
        disabled: busy,
        onClick: () => onModeChange?.(id),
      }, t(label)))),
    h('div', { className: 'bt-x-body' },
      xMode === 'api'
        ? (apiAuth === 'oauth'
          ? [
            h('div', { key: 'uri', className: 'bt-x-uri-row' },
              h('span', { className: 'bt-x-uri-label' }, t('Callback URL')),
              h('code', { className: 'bt-connector-uri bt-x-uri' }, redirectUri),
              h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => void copyCode(redirectUri) }, t('Copy')),
              h('span', { className: 'bt-connector-copied', role: 'status' },
                uriCopies > 0 ? h('span', { key: uriCopies, className: 'bt-connector-copied-text' }, h(CheckIcon), t('Copied')) : null)),
            h('div', { key: 'creds', className: 'bt-provider-pair' },
              h('input', {
                className: 'bt-input',
                'aria-label': t('Client ID'),
                placeholder: t('Client ID'),
                value: clientId,
                spellCheck: false,
                autoComplete: 'off',
                disabled: busy,
                onChange: e => setClientId(e.target.value),
                onKeyDown: e => { if (e.key === 'Enter' && oauthReady) connectOAuth() },
              }),
              h('label', { className: 'bt-q-field bt-secret-field bt-x-field' },
                h(MaskedInput, {
                  value: clientSecret,
                  onChange: setClientSecret,
                  onEnter: connectOAuth,
                  label: secretPlaceholder,
                  disabled: busy,
                }))),
            h('div', { key: 'opts', className: 'bt-x-subrow' },
              h('span', { className: 'bt-x-dm-toggle' },
                h(Switch, { label: t('Direct messages'), on: includeDms, disabled: busy, onChange: setIncludeDms }),
                h('span', { className: 'bt-x-hint' }, t('Direct messages'))),
              h('button', { type: 'button', className: 'bt-connector-link', disabled: busy, onClick: () => setApiAuth('bearer') }, t('Use Bearer Token instead'))),
          ]
          : [
            h('label', { key: 'token', className: 'bt-q-field bt-secret-field bt-x-field' },
              h(MaskedInput, {
                value: bearerToken,
                onChange: setBearerToken,
                onEnter: connectApi,
                label: t('X API Bearer Token'),
                disabled: busy,
              })),
            h('div', { key: 'hint', className: 'bt-x-subrow' },
              h('span', { className: 'bt-x-hint', title: apiHint }, apiHint),
              h('button', { type: 'button', className: 'bt-connector-link', disabled: busy, onClick: () => setApiAuth('oauth') }, t('Use OAuth 2.0 instead'))),
          ])
        : showPath
          ? [
            h('div', { key: 'path', className: 'bt-x-path-row' },
              h('input', {
                className: 'bt-input',
                'aria-label': t('Grok CLI path'),
                placeholder: 'grok',
                value: command,
                spellCheck: false,
                autoComplete: 'off',
                disabled: busy,
                onChange: e => setCommand(e.target.value),
              }),
              dirty ? h('button', {
                type: 'button',
                className: 'bt-soft bt-soft-sm',
                disabled: busy,
                onClick: () => void run(actions.connectorSet(connector.id, { command: command.trim() }), () => { if (!command.trim()) setShowPath(false) }),
              }, t('Save')) : null,
              !cli.command && !dirty ? h('button', {
                type: 'button',
                className: 'bt-soft bt-soft-sm',
                onClick: () => setShowPath(false),
              }, t('Cancel')) : null),
            h('span', { key: 'hint', className: 'bt-x-hint', title: cliHint }, cliHint),
          ]
          : [
            h('span', { key: 'summary', className: 'bt-x-summary', title: cliSummary }, cliSummary),
            h('span', { key: 'hint', className: 'bt-x-hint', title: cliHint }, cliHint),
          ]),
    h('div', { className: 'bt-connector-form-row bt-x-foot' },
      h('span', { className: 'bt-x-links' },
        xMode === 'api'
          ? h('button', { type: 'button', className: 'bt-connector-link', onClick: () => openPage(consoleUrl) }, t('Open X Developer Console'))
          : [
            canInstallManaged ? h('button', { key: 'install', type: 'button', className: 'bt-connector-link', disabled: busy, onClick: () => void run(actions.connectorConnect(connector.id, { mode: 'cli', install: true })) }, t('Install Grok CLI')) : null,
            !showPath ? h('button', { key: 'path', type: 'button', className: 'bt-connector-link', onClick: () => setShowPath(true) }, t('Custom CLI path')) : null,
          ]),
      xMode === 'api'
        ? (apiAuth === 'oauth'
          ? h('button', {
            type: 'button',
            className: 'bt-soft bt-soft-sm',
            disabled: busy || !oauthReady,
            onClick: connectOAuth,
          }, busy ? t('Connecting…') : t('Sign in with X'))
          : h('button', {
            type: 'button',
            className: 'bt-soft bt-soft-sm',
            disabled: busy || bearerToken.trim() === '',
            onClick: connectApi,
          }, busy ? t('Connecting…') : t('Connect')))
        : h('button', {
          type: 'button',
          className: 'bt-soft bt-soft-sm',
          disabled: busy,
          onClick: onCliConnect,
        }, cliActionLabel)))
}

export function ConnectorRow({ connector, actions, readOnly = false, initialError = null }) {
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(initialError)
  const [xMode, setXMode] = useState(connector.mode === 'api' || connector.mode === 'oauth' ? 'api' : 'cli')
  useEffect(() => {
    if (initialError) setError(initialError)
  }, [initialError])
  useEffect(() => {
    if (connector.state === 'ready') setError(null)
  }, [connector.state])
  useEffect(() => {
    if (connector.mode === 'api' || connector.mode === 'oauth') setXMode('api')
    else if (connector.mode === 'cli') setXMode('cli')
  }, [connector.mode])
  useAutoOpenCliSignIn(connector, connector.auth?.kind === 'cli')
  const run = (task, after, failed) => {
    setBusy(true); setError(null)
    return Promise.resolve(task).then(value => { after?.(value) }, (failure) => { failed?.(); setError(failure?.message ?? String(failure)) }).finally(() => setBusy(false))
  }
  const on = connector.state !== 'off' && connector.state !== 'needs-client'
  const pending = connector.pending
  const installingCli = connector.state === 'connecting' && Boolean(connector.cli?.setup) && !pending
  const isDualSetup = connector.auth?.kind === 'cli' && !readOnly && connector.state !== 'ready' && !installingCli && !pending
  const locked = busy || readOnly
  const row = useRef(null)
  useMorph(row, `${form}:${error !== null}:${connector.state}:${pending?.kind ?? ''}`)
  const signIn = () => {
    if (readOnly) return
    const win = reserveWindow()
    void run(actions.connectorConnect(connector.id, connector.auth?.kind === 'cli' ? { mode: 'cli' } : {}), view => openSignIn(win, connector.id, view), () => win.close())
  }
  const connect = () => {
    if (readOnly) return undefined
    if (connector.auth?.kind === 'none') return void run(actions.connectorConnect(connector.id, {}))
    if (connector.auth?.kind === 'cli') return signIn()
    if (connector.auth?.kind === 'key') return setForm('token')
    if (connector.auth?.kind === 'oauth') return connector.auth.client?.id || !connector.auth.token ? signIn() : setForm('token')
    return undefined
  }
  const button = (label, onClick) => h('button', { key: label, type: 'button', className: 'bt-soft bt-soft-sm', disabled: locked, onClick: () => { if (!readOnly) onClick() } }, label)
  let actionsNode = null
  if (pending || form || connector.state === 'needs-client') actionsNode = null
  else if (installingCli) actionsNode = button(t('Cancel'), () => void run(actions.connectorCancel(connector.id)))
  else if (isDualSetup) actionsNode = on ? button(t('Disconnect'), () => void run(actions.connectorDisconnect(connector.id))) : null
  else if (connector.state === 'needs-sign-in') actionsNode = [button(t('Sign in again'), signIn), button(t('Disconnect'), () => void run(actions.connectorDisconnect(connector.id)))]
  else if (connector.state === 'error') actionsNode = [button(t('Try again'), connector.auth?.kind === 'cli' ? signIn : () => void run(actions.connectorRetry(connector.id))), button(connector.custom ? t('Remove') : t('Disconnect'), () => void run(actions.connectorDisconnect(connector.id)))]
  else if (on) actionsNode = [
    connector.auth.kind === 'key' ? h('button', { key: 'key', type: 'button', className: 'bt-connector-link', disabled: locked,
      onClick: () => setForm('token') }, t('Replace key')) : null,
    button(connector.custom ? t('Remove') : t('Disconnect'), () => void run(actions.connectorDisconnect(connector.id))),
  ]
  else {
    actionsNode = [
      connector.auth?.kind === 'oauth' && connector.auth.token === true && connector.auth.client?.id
        ? h('button', { key: 'token', type: 'button', className: 'bt-connector-link', disabled: locked, onClick: () => { if (!readOnly) setForm('token') } }, t('Use a token instead'))
        : null,
      h('button', { key: 'connect', type: 'button', className: 'bt-soft bt-soft-sm', disabled: locked, onClick: connect }, busy ? t('Connecting…') : t('Connect')),
      // An added server that has no sign-in token yet still needs a way to be removed.
      connector.custom ? h('button', { key: 'remove', type: 'button', className: 'bt-soft bt-soft-sm', disabled: locked, onClick: () => { if (!readOnly) void run(actions.connectorDisconnect(connector.id)) } }, t('Remove')) : null,
    ]
  }
  return h('div', { ref: row, className: 'bt-connector', 'data-state': connector.state },
    h('div', { className: 'bt-connector-head' },
      h('span', { className: 'bt-connector-mark' }, h(ConnectorMark, { connector })),
      h('span', { className: 'bt-connector-text' },
        h('span', { className: 'bt-connector-name' }, connector.name, connector.custom ? h('span', { className: 'bt-tag' }, t('Added')) : null),
        h('span', { className: 'bt-connector-status' }, statusText(connector))),
      actionsNode ? h('span', { className: 'bt-connector-actions' }, actionsNode) : null),
    connector.readOnly !== undefined && on && connector.state === 'ready' ? h('div', { className: 'bt-connector-ro' },
      h(SwitchRow, { label: t('Read-only'), on: connector.readOnly === true, disabled: readOnly, onChange: checked => { if (!readOnly) void run(actions.connectorSet(connector.id, { readOnly: checked })) } })) : null,
    h(SignInPanel, { connector, actions, run, onUseToken: () => { if (!readOnly) setForm('token') } }),
    connector.auth?.kind === 'cli' ? h(CliPanel, { connector, actions, run, onCliConnect: signIn, readOnly, busy, xMode, onModeChange: (next) => { setXMode(next); setError(null) } }) : null,
    !readOnly && connector.state === 'needs-client' && !pending?.kind ? h(ClientPanel, { connector, actions, run }) : null,
    !readOnly && form === 'token' ? h(TokenPanel, { connector, actions, run, onDone: () => { setForm(null); setError(null) } }) : null,
    error ? h('div', { className: 'bt-connector-error', role: 'alert' }, hostText(error)) : null)
}


// Your own MCP servers: an address, a command, or ones found in other apps.
export function AddMenu({ actions, run, initialKind = null, onCancel = null, readOnly = false, existing }) {
  const [kind, setKind] = useState(initialKind)
  const [name, setName] = useState(existing?.name ?? '')
  const [url, setUrl] = useState(existing?.url ?? '')
  const [oauth, setOauth] = useState(existing?.auth.kind === 'oauth')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [environmentId, setEnvironment] = useState(existing?.environmentId ?? '')
  const [directories, setDirectories] = useState([])
  const [variables, setVariables] = useState('')
  const [header, setHeader] = useState('')
  const [prefix, setPrefix] = useState('')
  const [credential, setCredential] = useState('')
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState(null)
  const [picked, setPicked] = useState([])
  const row = useRef(null)
  const local = kind === 'command' || kind === 'import' && picked.some(p => found?.some(item => item.previewId === p.previewId && item.kind === 'Command'))
  useEffect(() => {
    if (!local || readOnly) return
    const controller = new AbortController()
    void actions.workspaces(controller.signal).then(({ targets }) => {
      if (!controller.signal.aborted) setDirectories((targets ?? []).filter(target => target.kind === 'local' && target.status === 'available'))
    }).catch(() => { if (!controller.signal.aborted) setDirectories([]) })
    return () => controller.abort()
  }, [local, readOnly, actions.workspaces])
  useMorph(row, `${kind}:${found === null}`)
  const reset = () => {
    setKind(initialKind)
    setName('')
    setUrl('')
    setOauth(false)
    setCommand('')
    setArgs('')
    setCredential('')
    setVariables('')
    setEnvironment('')
    setFound(null)
    setPicked([])
    if (initialKind !== null) onCancel?.()
  }
  const choose = (next) => {
    setKind(next)
    setVariables('')
    setCredential('')
    // Only an address can sign in, so leaving that kind drops the choice with it.
    if (next !== 'url') setOauth(false)
    if (next === 'import' && found === null) void Promise.resolve(actions.connectorImportScan()).then(list => setFound(Array.isArray(list) ? list : list?.items ?? []), () => setFound([]))
  }
  const key = (item) => `${item.source}:${item.name}`
  const ready = kind === 'import' ? picked.length > 0 : name.trim() !== '' && (kind === 'url' ? url.trim() !== ''
    && (!header.trim() || credential !== '') : command.trim() !== '')
  const submit = async () => {
    if (kind === 'import') return actions.connectorImport(picked.map(item => ({ ...item, environmentId })))
    let values = {}
    let argv = []
    try {
      if (variables.trim()) values = JSON.parse(variables)
      if (kind === 'command' && args.trim()) argv = JSON.parse(args)
    } catch { throw new Error(t('Check the JSON format.')) }
    const save = settings => existing ? actions.connectorEdit(existing.id, settings) : actions.connectorAdd(settings)
    if (kind === 'command') return save({ name: name.trim(), command: command.trim(), args: argv, env: values, environmentId })
    if (header.trim()) values = { ...values, [header.trim()]: prefix + credential }
    return save({ name: name.trim(), url: url.trim(), oauth, headers: values })
  }
  return h('div', { ref: row, className: 'bt-connector', 'data-state': 'off' },
    h('div', { className: 'bt-connector-head' },
      h('span', { className: 'bt-connector-mark' }, h(ConnectorMark, { connector: { id: 'custom', name: '+' } })),
      h('span', { className: 'bt-connector-text' },
        h('span', { className: 'bt-connector-name' }, t('Other MCP server')),
        h('span', { className: 'bt-connector-status' }, t('An address, a command, or one from Claude Desktop, Cursor, or VS Code'))),
      kind === null ? h('span', { className: 'bt-connector-actions' }, h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: readOnly, onClick: () => { if (!readOnly) choose('url') } }, t('Add'))) : null),
    kind === null ? null : h('div', { className: 'bt-connector-form' },
      existing ? h('p', { className: 'bt-connector-wait' }, t('Enter credentials again. Saving clears previous grants.'))
        : h(Segmented, { label: t('Kind of server'), value: kind },
        [['url', t('Address')], ['command', t('Command')], ['import', t('Import from other apps')]].map(([id, label]) => h('button', { key: id, type: 'button', 'aria-pressed': kind === id, disabled: readOnly, onClick: () => { if (!readOnly) choose(id) } }, label))),
      kind === 'import'
        ? (found === null ? h('span', { className: 'bt-set-hint' }, t('Scanning…'))
          : found.length === 0 ? h('span', { className: 'bt-set-hint' }, t('No MCP servers found in Claude Desktop, Cursor, or VS Code settings.'))
            : h('div', { className: 'bt-mail-rules' }, found.map(item => h('div', { key: key(item), className: 'bt-mail-rule' },
              h('span', { className: 'bt-connector-text' },
                h('span', { className: 'bt-mail-rule-name' }, item.name),
                h('span', { className: 'bt-connector-status' }, `${item.source} · ${t(item.kind)}${item.conflict ? ` · ${t('Name conflict')}` : ''}`)),
              h(Switch, { label: item.name, disabled: readOnly, on: picked.some(p => key(p) === key(item)), onChange: on => setPicked(list => on ? [...list.filter(p => p.name !== item.name), { source: item.source, name: item.name, previewId: item.previewId }] : list.filter(p => key(p) !== key(item))) })))))
        : [
          h('input', { key: 'name', className: 'bt-input', 'aria-label': t('Name'), placeholder: t('Name'), value: name, disabled: readOnly, onChange: e => setName(e.target.value) }),
          kind === 'url'
            ? h('input', { key: 'url', className: 'bt-input', 'aria-label': t('Server address'), placeholder: 'https://…', value: url, spellCheck: false, disabled: readOnly, onChange: e => setUrl(e.target.value) })
            : h('input', { key: 'cmd', className: 'bt-input', 'aria-label': t('Command'), placeholder: t('Executable path'), value: command, spellCheck: false, disabled: readOnly, onChange: e => setCommand(e.target.value) }),
          kind === 'command' ? h(MaskedInput, { key: 'args', value: args, onChange: setArgs, label: t('Arguments (JSON array)'), disabled: readOnly }) : null,
          h(MaskedInput, { key: 'variables', value: variables, onChange: setVariables, disabled: readOnly,
            label: t(kind === 'url' ? 'Headers (JSON object)' : 'Environment variables (JSON object)') }),
          kind === 'url' ? h('div', { key: 'header', className: 'bt-connector-form-row' },
            h('input', { className: 'bt-input', 'aria-label': t('API key header'), placeholder: t('API key header'), value: header,
              disabled: readOnly, onChange: e => setHeader(e.target.value) }),
            h('input', { className: 'bt-input', 'aria-label': t('Prefix'), placeholder: t('Prefix'), value: prefix,
              disabled: readOnly, onChange: e => setPrefix(e.target.value) })) : null,
          kind === 'url' && header.trim() ? h(MaskedInput, { key: 'credential', value: credential, onChange: setCredential, label: t('API key'), disabled: readOnly }) : null,
          // A command has nowhere to send a browser sign-in; only an address offers it.
          kind === 'url' ? h(SwitchRow, { key: 'oauth', label: t('Sign in'), on: oauth, disabled: readOnly, onChange: setOauth }) : null,
        ],
      local ? h('select', { className: 'bt-input', 'aria-label': t('Working directory'), value: environmentId,
        disabled: readOnly, onChange: event => setEnvironment(event.target.value) },
      h('option', { value: '' }, t('Choose a local directory with command permission.')),
      directories.map(item => h('option', { key: item.id, value: item.id }, item.label || item.id))) : null,
      local ? h('div', { className: 'bt-connector-wait' }, t('Adding this server runs its command on this Host.')) : null,
      h('div', { className: 'bt-secret-row-actions' },
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: reset }, t('Cancel')),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy || readOnly || !ready || local && !environmentId,
          onClick: () => { setBusy(true); void run(submit(), reset).finally(() => setBusy(false)) } },
        kind === 'import' ? t('Import {count}', { count: picked.length }) : t(existing ? 'Update and clear access' : 'Add')))))
}

export const CONNECTOR_CSS = `
.bt-connector-form-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}
.bt-connector-form-row>:first-child{margin-right:auto}
.bt-connector-form-row>.bt-input{flex:1 1 160px;min-width:0}
.bt-connector-form-end{justify-content:flex-end}
.bt-connector-form-end>:first-child{margin-right:0}
.bt-connector-form-actions{flex:none;display:inline-flex;align-items:center;gap:8px}
.bt-connector-link{flex:none;max-width:100%;padding:0;border:0;background:none;font:inherit;font-size:12px;text-align:left;color:var(--bt-ink-2);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.bt-connector-link:hover:not(:disabled){color:var(--bt-ink)}
.bt-connector-wait{min-width:0;font-size:12px;line-height:16px;color:var(--bt-ink-2)}
.bt-connector-form-row>.bt-connector-wait{flex:1 1 180px}
.bt-connector-form-row>.bt-connector-wait:empty{flex:1 1 0}
.bt-connector-setup{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:10px;background:var(--bt-hover);box-shadow:inset 0 0 0 .5px var(--bt-line);font-size:12px;line-height:18px;color:var(--bt-ink-2)}
.bt-connector-steps{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:6px}
.bt-connector-steps li::marker{color:var(--bt-ink-3);font-weight:500}
.bt-connector-setup-uri{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px;min-width:0}
.bt-connector-uri{flex:1;min-width:180px;padding:5px 8px;border-radius:6px;background:var(--bt-card);box-shadow:inset 0 0 0 .5px var(--bt-line-2);font-family:var(--bt-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;line-height:16px;color:var(--bt-ink);word-break:break-all;user-select:all}
.bt-mail-rules{gap:4px}
.bt-mail-rules-title{font-size:12px;line-height:16px;font-weight:500;color:var(--bt-ink-2)}
.bt-mail-rule{display:flex;align-items:center;gap:12px;min-height:36px}
.bt-mail-rule-name{font-size:13px;line-height:18px;color:var(--bt-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.bt-connector-mark{--bt-mark-ink:var(--bt-ink)}
.bt-provider-pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.bt-provider-pair .bt-sel{height:36px}
.bt-connector-form .bt-set-row{padding:0}
.bt-connector-mono{display:inline-flex;width:20px;height:20px;border-radius:6px;align-items:center;justify-content:center;background:var(--bt-accent);color:var(--bt-card);font-size:12px;font-weight:600;filter:hue-rotate(calc(var(--bt-hue,0)*1deg))}
.bt-connector-name{display:inline-flex;align-items:center;gap:6px}
.bt-connector-search{display:flex;flex-direction:column;gap:8px;padding:12px}
.bt-connector-chips{display:flex;flex-wrap:wrap;gap:6px}
.bt-connector-chips .bt-secret-seg{height:26px;padding:0 10px;border:.5px solid var(--bt-line)}
.bt-connector-chips .bt-secret-seg[aria-pressed=true]{background:var(--bt-active)}
.bt-connector-ro{padding-left:48px}
.bt-connector-device{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.bt-connector-copied:empty{display:none}
.bt-connector-copied-text{display:inline-flex;align-items:center;gap:4px;font-size:12px;line-height:16px;color:var(--bt-ink-2);animation:bt-veil-in .2s ease-out}
.bt-connector-copied-text svg{flex:none;width:13px;height:13px;color:var(--bt-green)}
.bt-connector-code{font-family:ui-monospace,Menlo,monospace;font-size:16px;letter-spacing:.12em;padding:4px 10px;border-radius:8px;background:var(--bt-hover)}
.bt-connector-bot .bt-set-copy{min-width:0}
.bt-x-form{gap:10px}
.bt-x-seg{align-self:flex-start}
.bt-x-body{display:flex;flex-direction:column;justify-content:center;gap:8px;height:108px;min-width:0}
.bt-x-field{flex:none;height:36px;align-items:center}
.bt-x-uri-row{display:flex;align-items:center;gap:8px;height:28px;min-width:0}
.bt-x-uri-label{flex:none;font-size:12px;line-height:16px;color:var(--bt-ink-2)}
.bt-x-uri{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;word-break:normal}
.bt-x-subrow{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:22px;min-width:0}
.bt-x-dm-toggle{display:inline-flex;align-items:center;gap:8px;min-width:0}
.bt-x-path-row{display:flex;align-items:center;gap:6px;height:36px;min-width:0}
.bt-x-path-row .bt-input{flex:1;min-width:0}
.bt-x-summary{font-size:13px;line-height:18px;font-weight:500;color:var(--bt-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-x-hint{font-size:12px;line-height:16px;color:var(--bt-ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-x-links{display:inline-flex;align-items:center;gap:12px;min-width:0}
.bt-x-foot{min-height:28px}
.bt-mail-rule-wrap{position:relative;display:inline-flex;align-items:center}
.bt-mail-rule-btn{display:inline-flex;align-items:center;gap:4px;height:30px;padding:0 8px;border:0;border-radius:8px;background:none;color:var(--bt-ink-2);font:inherit;font-size:13px;font-weight:500;cursor:pointer;transition:background-color .12s ease,color .12s ease}
.bt-mail-rule-btn:hover:not(:disabled){background:var(--bt-hover);color:var(--bt-ink)}
.bt-mail-rule-btn:disabled{opacity:.4;cursor:default}
.bt-mail-rule-btn svg{width:13px;height:13px;color:var(--bt-ink-2)}
.bt-menu.bt-mail-rule-menu{position:absolute;left:0;bottom:calc(100% + 6px);z-index:20;min-width:190px;--bt-origin:bottom left}
.bt-menu.bt-mail-rule-menu button{justify-content:space-between;gap:12px}
.bt-mail-rule-item-text{flex:1 1 auto;min-width:0}
.bt-mail-attachments{font-size:12px;line-height:17px;color:var(--bt-ink-2);overflow-wrap:anywhere}
`
