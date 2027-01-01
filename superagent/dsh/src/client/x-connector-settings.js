import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import { ConnectorRow } from './connectors.js'
import { t } from './i18n.js'

const failures = {
  CONFIG_REVISION_CONFLICT: 'The settings changed. Review the latest values before saving.',
  CONNECTOR_VAULT_UNAVAILABLE: 'This Host has no secure credential store.',
  X_SIGN_IN: 'Sign in again',
  X_OLD_CLI: 'Update Grok CLI to isolate this sign-in.',
  X_LIMIT: 'Check the X rate limit and account credits.',
  X_SCOPE: 'Check the permissions for this X account.',
}

export function XConnectorSettings({ call, readOnly, onChanged }) {
  const [view, setView] = useState(null)
  const [failed, setFailed] = useState(false)
  const sequence = useRef(0)
  const refresh = useRef(onChanged)
  const changing = useRef(false)
  useEffect(() => { refresh.current = onChanged }, [onChanged])
  const refreshCatalog = useCallback(() => {
    void Promise.resolve(refresh.current?.()).catch(() => setFailed(true))
  }, [])
  const request = useCallback(async (payload, signal) => {
    const number = ++sequence.current
    try {
      const next = await call('connector-x', { ...payload, scope: { role: 'main' } }, signal)
      if (signal?.aborted || sequence.current !== number) return
      setView(next)
      setFailed(false)
      return next
    } catch (error) {
      if (signal?.aborted || sequence.current !== number) return
      if (payload.action === 'status') { setFailed(true); return }
      if (error?.code === 'CONFIG_REVISION_CONFLICT') setFailed(true)
      throw new Error(t(failures[error?.code] ?? 'Could not finish the request. Check the Host connection and try again.'))
    }
  }, [call])
  useEffect(() => {
    const controller = new AbortController()
    void request({ action: 'status' }, controller.signal)
    return () => { sequence.current++; controller.abort() }
  }, [request])
  useEffect(() => {
    if (failed || view?.connector.state !== 'connecting') return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      if (changing.current) return
      const next = await request({ action: 'status' }, controller.signal)
      if (next && next.connector.state !== 'connecting') refreshCatalog()
    }, 1200)
    return () => { clearTimeout(timer); controller.abort() }
  }, [request, failed, view, refreshCatalog])
  if (failed) return h('button', { type: 'button', className: 'bt-soft',
    onClick: () => { void request({ action: 'status' }) } }, t('Try again'))
  if (!view) return h('p', { role: 'status' }, t('Loading…'))
  const { connector, revision } = view
  const change = async (action, body) => {
    if (changing.current || readOnly || view.readOnly) return
    changing.current = true
    try {
      const next = await request({ action, expectedRevision: revision, ...(connector.loginId ? { loginId: connector.loginId } : {}),
        ...(body !== undefined ? { body } : {}) })
      if (!next) return
      if (next.connector.state !== 'connecting') refreshCatalog()
      return { connectors: [next.connector] }
    } catch (error) {
      if (connector.state === 'connecting' || error.message === t(failures.X_OLD_CLI)) void request({ action: 'status' })
      throw error
    } finally { changing.current = false }
  }
  const actions = {
    connectorConnect: (_id, body) => change('connect', body),
    connectorSet: (_id, body) => change('set', body),
    connectorSignInCode: (_id, address) => change('complete', address),
    connectorCancel: () => change('cancel'),
    connectorDisconnect: () => change('disconnect'),
    connectorRetry: () => change('retry'),
  }
  const locked = readOnly || view.readOnly
  return h('div', null,
    h(ConnectorRow, { connector, actions, readOnly: locked }),
    connector.toolNames?.length ? h('details', null, h('summary', null, t('{count} tools', { count: connector.tools })),
      h('ul', null, connector.toolNames.map(name => h('li', { key: name }, h('code', null, name))))) : null,
    !locked && connector.mode === 'cli' && connector.state !== 'connecting' && connector.cli?.installed
      ? h('button', { type: 'button', className: 'bt-soft', onClick: () => {
        void change('connect', { mode: 'cli', install: true }).catch(() => setFailed(true))
      } }, t('Update Grok CLI')) : null)
}
