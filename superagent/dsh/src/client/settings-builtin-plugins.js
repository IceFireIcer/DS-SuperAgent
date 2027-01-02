import { createElement as h, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { ChevronRightIcon, SearchIcon } from './icons.js'
import { DetailList, EmptyState, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { useSettingsEdit } from './settings-edits.js'
import { SettingsSectionContext, SettingsSectionState } from './settings-sections.js'

const phases = { pending: 'Pending', loading: 'Loading…', active: 'Active', failed: 'Load failed', unloading: 'Unloading' }
export const phaseName = row => row.phase === null ? 'Not loaded' : phases[row.phase] ?? 'Unknown'
export const activation = row => row.enabled === 'conditional' ? 'Conditional' : row.enabled ? 'Enabled' : 'Disabled'
export const pluginScope = row => (row.scope ?? 'Host').replace(/ [(]conditional[)]$/u, '')
export const pluginKey = row => JSON.stringify([pluginScope(row), row.id])
const button = (name, onClick, props) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick, ...props }, t(name))

export function usePluginAccess(ctx, action) {
  const access = ctx?.get('remoteAccess')
  const [allowed, setAllowed] = useState(!access)
  useLayoutEffect(() => {
    if (!access) return
    return access.whenAccess(action, () => {
      setAllowed(true)
      return () => setAllowed(false)
    })
  }, [access, action])
  return allowed
}

async function managedRows(manager) {
  if (!manager?.listPlugins || !manager.setPluginEnabled) return null
  const result = await manager.listPlugins()
  if (!result?.ok || !Array.isArray(result.value)) return null
  const rows = new Map()
  for (const entry of result.value) {
    if (rows.has(entry.entryId) || !entry.patchId || entry.readOnlyReason) rows.set(entry.entryId, null)
    else rows.set(entry.entryId, { name: entry.moduleName, enabled: entry.enabled, patchId: entry.patchId })
  }
  return rows
}

function toggleTarget(row, managed) {
  if (!row || row.scope !== 'Host' || typeof row.enabled !== 'boolean' || row.name === 'ds-superagent') return null
  const match = managed?.get(row.id)
  return match && match.name === row.name && match.enabled === row.enabled ? match : null
}

const outcomes = {
  'restart-required': 'Saved. Restart DSH to apply this change.',
  overridden: 'A higher-priority setting overrides this change.',
  failed: 'Could not change this plugin. Check its state and try again.',
  cancelled: 'Change cancelled.',
}

export function BuiltinPluginSettings({ binding, call, ctx, openList, readOnly, onRevoked, initialPlugin }) {
  const workspace = useContext(SettingsSectionContext)
  const control = workspace?.control
  const searchTarget = control === 'plugin-claude' || control === 'plugin-codex' ? control : undefined
  const [query, setQuery] = useState(searchTarget?.slice(7) ?? '')
  const [selected, setSelected] = useState(initialPlugin)
  const [snapshot, setSnapshot] = useState(null)
  const [version, setVersion] = useState(null)
  const [error, setError] = useState(false)
  const [notice, setNotice] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const updating = useRef(false)
  const instanceId = binding.instanceId
  const readable = usePluginAccess(ctx, 'pluginInventory/list')
  const canList = usePluginAccess(ctx, 'pluginManager/listPlugins')
  const canSet = usePluginAccess(ctx, 'pluginManager/setPluginEnabled')
  const editable = !readOnly && readable && canList && canSet
  const owner = useRef(null)
  const retry = () => { setConfirm(false); setNotice(null); setAttempt(value => value + 1) }
  useSettingsEdit({ saving: () => updating.current })
  useEffect(() => {
    let live = true
    const app = window.dsSuperagentApp
    if (app?.diagnostics) void Promise.resolve().then(() => app.diagnostics()).then(value => {
      if (live && /^\d+[.]\d+[.]\d+(?:-[\w.-]+)?$/u.test(value?.dshVersion)) setVersion(value.dshVersion)
    }).catch(() => {})
    return () => { live = false }
  }, [])
  useEffect(() => {
    setSelected(initialPlugin)
    setConfirm(false)
  }, [initialPlugin])
  useLayoutEffect(() => {
    setSnapshot(null)
    setError(false)
    setConfirm(false)
    if (!readable) { setSelected(undefined); return }
    const controller = new AbortController()
    const { signal } = controller
    owner.current = signal
    const load = async () => {
      const inventory = await call('builtin-plugins', { instanceId }, signal)
      signal.throwIfAborted()
      if (!Array.isArray(inventory?.entries)) throw new Error()
      const rows = [...new Map(inventory.entries.map(row => [pluginKey(row), row])).values()]
      const manager = editable && inventory.managementAvailable === true ? ctx.get('remote.pluginManager') : null
      const managed = await managedRows(manager).catch(() => null)
      if (!signal.aborted) setSnapshot({ rows, managed, management: inventory.managementAvailable })
    }
    void load().catch(failure => {
      if (!signal.aborted && !onRevoked?.(failure)) setError(true)
    })
    return () => controller.abort()
  }, [instanceId, call, editable, readable, ctx, attempt, onRevoked])

  const current = snapshot?.rows.find(row => pluginKey(row) === selected)
  const target = editable && toggleTarget(current, snapshot?.managed)
  const apply = async () => {
    const signal = owner.current
    if (!confirm || !target || updating.current || signal.aborted) return
    updating.current = true
    setBusy(true)
    setConfirm(false)
    let message = outcomes.failed
    try {
      const manager = ctx.get('remote.pluginManager')
      const latest = await managedRows(manager)
      signal.throwIfAborted()
      if (ctx.get('remote.pluginManager') === manager && toggleTarget(current, latest)?.patchId === target.patchId) {
        const result = await manager.setPluginEnabled(current.id, !current.enabled)
        if (result?.ok && result.value?.target === current.id && result.value.enabled === !current.enabled) {
          const outcome = result.value.application
          message = outcome === 'applied' ? null : outcomes[outcome] ?? outcomes.failed
        }
      } else message = 'Plugin settings changed. Review the current state.'
    } catch { /* Always read the current inventory before allowing another change. */ }
    finally {
      updating.current = false
      setBusy(false)
      if (!signal.aborted) {
        setNotice(message)
        setAttempt(value => value + 1)
      }
    }
  }
  const handoff = () => {
    const open = () => {
      try { if (openList()) return } catch { /* A Peer may have just lost the native manager. */ }
      setNotice('Plugin management unavailable.')
    }
    if (workspace) workspace.requestLeave(open)
    else open()
  }
  if (!readable) return h(SettingsSectionState, { status: 'unavailable' })
  const canOpen = !readOnly && typeof ctx.get('pluginNavigation')?.openList === 'function'
  const phrase = query.trim().normalize('NFKC').toLowerCase()
  const rows = snapshot?.rows.filter(row => [row.name, row.id, row.scope ?? 'Host', t(phaseName(row)), t(activation(row))]
    .join(' ').normalize('NFKC').toLowerCase().includes(phrase))
  const scopeLabel = current && pluginScope(current)
  return h('div', { className: 'bt-ps-content bt-extension-list' },
    h('div', { className: 'bt-ps-actions' },
      h('label', { className: 'bt-app-search' }, h(SearchIcon), h('input', { type: 'search', 'aria-label': t('Search plugins'),
        'data-plugin-search': '', 'data-settings-target': searchTarget, placeholder: t('Search plugins'), value: query,
        disabled: busy, onChange: event => { setQuery(event.target.value); setSelected(undefined); setConfirm(false) } })),
      !error ? button('Refresh', retry, { disabled: busy || !snapshot }) : null,
      canOpen ? button('Open DSH plugin manager', handoff, { 'data-plugin-manager': '', disabled: busy }) : null),
    notice ? h(InlineNotice, { tone: notice === outcomes.failed ? 'danger' : 'warn' }, t(notice)) : null,
    error ? h(InlineNotice, { tone: 'danger', action: button('Retry', retry) }, t('Could not load this setting.'))
      : !snapshot ? h(SettingsSectionState, { status: 'loading' }) : null,
    snapshot && !snapshot.managed ? h(InlineNotice, null, version ? t('DSH {version}', { version }) : t('DSH version unknown'),
      ' · ', t(canOpen && snapshot.management !== false ? 'Manage plugin switches in DSH.' : 'Plugin management unavailable.')) : null,
    current ? h(SectionCard, { title: current.name },
      h(DetailList, { items: [
        { label: t('Scope'), value: scopeLabel }, { label: t('Entry ID'), value: current.id, mono: true },
        { label: t('Activation'), value: t(activation(current)) }, { label: t('Load state'), value: t(phaseName(current)) },
        { label: t('Approval'), value: t(typeof current.approved === 'boolean' ? current.approved ? 'Approved' : 'Needs approval' : 'Unknown') },
      ] }),
      h('div', { className: 'bt-ps-actions' },
        !target ? h(StatusChip, null, t('Read-only')) : confirm ? [
          h('span', { key: 'scope' }, t('This changes the Host profile for all sessions.')),
          button('Cancel', () => setConfirm(false), { key: 'cancel' }),
          button('Confirm change', apply, { key: 'confirm' }),
        ] : button(current.enabled ? 'Disable plugin' : 'Enable plugin', () => setConfirm(true), { disabled: busy }))) : null,
    rows?.length ? h(SectionCard, null, rows.map(row => h('button', {
      className: 'bt-set-row bt-extension-row', key: pluginKey(row), type: 'button', disabled: busy,
      'data-plugin-name': row.name, 'data-plugin-id': row.id, 'data-plugin-scope': pluginScope(row),
      'data-plugin-enabled': String(row.enabled), 'data-plugin-phase': row.phase ?? 'unloaded',
      'aria-pressed': current === row, onClick: () => {
        setSelected(current === row ? undefined : pluginKey(row)); setConfirm(false)
        const container = document.querySelector('.bt-superagent-settings .bt-settings-scroll')
        if (container) container.scrollTop = 0
      },
    }, h('span', { className: 'bt-set-copy' }, row.name,
      h('span', { className: 'bt-set-hint' }, [pluginScope(row), row.id, t(activation(row))].join(' · '))),
    h(StatusChip, { tone: row.phase === 'failed' ? 'warn' : row.phase === 'active' ? 'success' : 'neutral' }, t(phaseName(row))),
    h(ChevronRightIcon)))) : rows ? h(EmptyState, { title: t(phrase ? 'No results' : 'No built-in plugins are listed.') }) : null)
}
