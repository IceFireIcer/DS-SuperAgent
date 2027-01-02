import { createElement as h, useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { ChevronDownIcon } from './icons.js'
import { DetailList, StatusChip } from './product-settings-components.js'
import { usePluginAccess } from './settings-builtin-plugins.js'
import { useSettingsEdit } from './settings-edits.js'
import { SettingsSectionContext } from './settings-sections.js'
import { roleName } from './roles.js'

const engineNames = { dsh: 'DSH', 'dsh-sdk': 'DSH SDK', 'claude-code': 'Claude Code', codex: 'Codex', pi: 'Pi' }
const external = ['claude-code', 'codex']
const engineBlockers = {
  PACKAGE_UNAVAILABLE: 'Package information unavailable', PROVIDER_UNAVAILABLE: 'Execution service unavailable',
  DELEGATION_DISABLED: 'Delegation disabled', UNVERIFIED_PLATFORM: 'Unverified platform',
  UNVERIFIED_API_VERSION: 'Unverified package or API version', AGENT_RUNTIME_UNAVAILABLE: 'Agent runtime unavailable',
  TOOL_SCOPE_UNAVAILABLE: 'Tool and path limits unavailable', USAGE_UNAVAILABLE: 'Usage and budget tracking unavailable',
  DEPTH_SCOPE_UNAVAILABLE: 'Delegation depth limit unavailable', WORKER_LIFECYCLE_UNAVAILABLE: 'Worker lifecycle unsupported',
  PATH_SCOPE_UNAVAILABLE: 'Path grants unavailable', CANCELLATION_UNAVAILABLE: 'Per-run cancellation unavailable',
  RESULT_OWNER_UNAVAILABLE: 'Result ownership unavailable', CONFIGURATION_INVALID: 'Engine configuration failed to load',
  PRODUCT_CODE_MODE_UNVERIFIED: 'Product authorization and usage integration needs verification',
  ROLE_CODE_MODE_UNVERIFIED: 'This role has no verified Code Mode policy',
  CODE_MODE_RUNTIME_UNAVAILABLE: 'PTC runtime unavailable', CODE_MODE_ENTRY_UNAVAILABLE: 'No run_code entry',
  CODE_MODE_LIMIT_UNAVAILABLE: 'Execution timeout unavailable', CODE_MODE_ISOLATION_UNVERIFIED: 'Execution isolation unverified',
  CODE_MODE_SESSION_UNVERIFIED: 'No verified live session', CODE_MODE_DISABLED: 'Disabled by policy',
  CODE_MODE_MODEL_UNVERIFIED: 'Model support unverified', CODE_MODE_BUDGET_EXCEEDED: 'Usage budget exhausted',
  CODE_MODE_BUDGET_UNVERIFIED: 'Usage budget unverified',
  CODE_MODE_TASK_ISOLATION_UNAVAILABLE: 'The file policy cannot confine reads, network access and processes to the work grant.',
  WORKER_OWNER_UNAVAILABLE: 'No Assignment owner', WORKER_INPUT_UNAVAILABLE: 'No ordered input or correction inbox',
  WORKER_QUESTION_UNAVAILABLE: 'Questions cannot return to the same Worker', WORKER_REPORT_UNAVAILABLE: 'No verifiable Worker report identity',
  WORKER_STOP_UNAVAILABLE: 'No persistent Worker stop', WORKER_RESUME_UNAVAILABLE: 'Worker recovery unavailable',
  WORKER_GENERATION_UNAVAILABLE: 'No guard against reports from earlier generations',
}
const button = (text, onClick, props) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick, ...props }, text)
const registration = value => t(value === true ? 'Registered' : value === false ? 'Not registered' : 'Unknown')

function Admission({ value, expanded }) {
  if (value?.status === 'available') return h(StatusChip, { tone: 'success' }, t('Available'))
  if (value?.status !== 'blocked') return t('Unknown')
  const reasons = Array.isArray(value.blockers) ? value.blockers.filter(item => typeof item?.code === 'string') : []
  if (!reasons.length) return t('Blocked')
  return h('details', { open: expanded }, h('summary', null, t('Blocked')),
    h('ul', { className: 'bt-ps-hint' }, reasons.map(({ code }) =>
      h('li', { key: code }, Object.hasOwn(engineBlockers, code) ? t(engineBlockers[code]) : code))))
}

function EngineTable({ rows, select }) {
  if (!rows.length) return h('span', { role: 'status' }, t('No engines reported by this Host.'))
  return h('table', { className: 'bt-role-table bt-engine-status', 'aria-label': t('Agent engine status') },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('Agent engine')),
      h('th', { scope: 'col' }, t('Delegation')), h('th', { scope: 'col' }, t('Independent Worker')))),
    h('tbody', null, rows.map(({ engine, version, registered, delegation, worker }) => h('tr', { key: engine },
      h('th', { scope: 'row' }, external.includes(engine)
        ? button(engineNames[engine], () => select(engine), { className: 'bt-engine-open' })
        : Object.hasOwn(engineNames, engine) ? engineNames[engine] : engine,
      h('span', { className: 'bt-ps-hint' }, [registration(registered), version].filter(Boolean).join(' · '))),
      h('td', null, h(Admission, { value: delegation })), h('td', null, h(Admission, { value: worker }))))))
}

function CodeMode({ result, refresh }) {
  const { runtime, roles } = result
  const names = { ordinary: 'Other model sessions', classic: 'Classic Agent', external: 'External engines' }
  return h('div', { className: 'bt-code-mode-status bt-engine-body' },
    h('div', { className: 'bt-engine-head' }, h('h3', null, t('Code Mode availability')), button(t('Refresh'), refresh)),
    h('p', { className: 'bt-ps-description' }, ['DSH ' + (runtime?.hostVersion ?? t('Unknown')),
      runtime?.runner, runtime?.enforcement].filter(Boolean).join(' · ')),
    h('p', { className: 'bt-ps-description' }, t('Runtime {version} · Registry {registry} · File policy {policy}', {
      version: runtime?.version ?? t('Unknown'), registry: runtime?.registryVersion ?? t('Unknown'),
      policy: runtime?.sandboxMode ?? t('Unavailable'),
    })),
    h('table', { className: 'bt-role-table', 'aria-label': t('Code Mode availability') },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('Role')), h('th', { scope: 'col' }, t('Model source')),
        h('th', { scope: 'col' }, t('Code Mode availability')))),
      h('tbody', null, roles.map(item => {
        const model = item.model ?? item.configuredModel
        return h('tr', { key: item.role },
          h('th', { scope: 'row' }, Object.hasOwn(names, item.role) ? t(names[item.role]) : roleName(item.role)),
          h('td', null, model ? model.provider + '/' + model.model : t('Unknown'),
            model && h('span', { className: 'bt-ps-hint' }, [t(item.model ? 'Live session' : 'Saved configuration'),
              item.sessionId].filter(Boolean).join(' · '))),
          h('td', null, h(Admission, { value: item })))
      }))))
}

async function readBundle(manager, name, version) {
  const response = await manager.listBundles({ names: [name] })
  const bundle = response?.ok && response.value?.length === 1 && response.value[0]
  if (!bundle || bundle.name !== name || bundle.version !== version || bundle.official !== true
      || !['profile', 'installation'].includes(bundle.availability) || bundle.readOnlyReason) return null
  return bundle
}

function EngineDetail({ row, result, ctx, back, refresh, read, onDirty }) {
  const workspace = useContext(SettingsSectionContext)
  const canRead = usePluginAccess(ctx, 'pluginManager/listBundles')
  const canWrite = usePluginAccess(ctx, 'pluginManager/setBundleEnabled')
  const manager = canRead && canWrite && ctx?.get('remote.pluginManager')
  const saved = row.configuration?.enabled
  const writable = manager?.listBundles && manager.setBundleEnabled && row.configuration?.editable === true && typeof saved === 'boolean'
  const [enabled, setEnabled] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const owner = useRef(null)
  const pending = useRef(false)
  const dirty = Boolean(writable && saved !== enabled)
  useLayoutEffect(() => {
    const controller = new AbortController()
    owner.current = controller.signal
    setEnabled(saved)
    return () => controller.abort()
  }, [manager, saved, row.version])
  useLayoutEffect(() => { onDirty(dirty || busy); return () => onDirty(false) }, [dirty, busy, onDirty])
  const name = '@deepseek-ai/dsh-subagent-' + row.engine
  const save = async () => {
    const signal = owner.current
    if (!dirty || pending.current || signal.aborted) return false
    pending.current = true
    setBusy(true)
    setNotice(null)
    try {
      const before = await readBundle(manager, name, row.version)
      signal.throwIfAborted()
      if (ctx.get('remote.pluginManager') !== manager || before?.enabled !== saved) {
        setNotice('Bundle settings changed. Refresh and review the new selection.')
        return false
      }
      let application
      try {
        const response = await manager.setBundleEnabled(name, enabled)
        if (response?.ok && response.value?.target === name && response.value.enabled === enabled) application = response.value.application
      } catch { /* Read the persisted selection even when the change receipt was lost. */ }
      signal.throwIfAborted()
      const after = await readBundle(manager, name, row.version)
      signal.throwIfAborted()
      const current = await read(signal)
      signal.throwIfAborted()
      const actual = current?.engines?.find(item => item.engine === row.engine)
      const verified = after?.enabled === enabled && actual?.configuration?.enabled === enabled && actual.version === row.version
      if (!verified || !['applied', 'restart-required'].includes(application)) {
        setNotice('Could not verify the bundle change. Refresh the Host inventory.')
        return false
      }
      setNotice(application === 'restart-required' ? 'Saved. Restart required.' : 'Bundle selection saved.')
      return true
    } catch {
      if (!signal.aborted) setNotice('Could not verify the bundle change. Refresh the Host inventory.')
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  useSettingsEdit({ dirty, saving: () => pending.current, save, discard: () => setEnabled(saved) })
  const manage = () => workspace.navigate('built-in-plugins', { fromPalette: true, control: row.engine === 'codex' ? 'plugin-codex' : 'plugin-claude' })
  const installation = { missing: 'Not installed', profile: 'Host profile', installation: 'DSH installation', manifest: 'Package manifest' }
  const documentation = 'https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/subagent/subagent-' + row.engine + '/README.md#configuration'
  return h('section', { 'data-engine-detail': row.engine, className: 'bt-engine-body' },
    h('header', { className: 'bt-engine-head' }, h('h3', null, engineNames[row.engine]),
      button(t('Refresh'), refresh, { disabled: busy || dirty && !notice }),
      workspace?.sections?.['built-in-plugins'] && button(t('Manage bundle'), manage, { disabled: busy }),
      button(t('Back to engines'), back, { disabled: busy || dirty })),
    h('a', { href: documentation, rel: 'noopener noreferrer', target: '_blank' }, t('Official configuration guide')),
    row.configuration?.invalid && h('p', { role: 'alert', className: 'bt-main-error' }, t('Engine configuration failed to load')),
    writable ? h('div', { className: 'bt-engine-scope' },
      h('label', null, h('input', { type: 'checkbox', checked: enabled, disabled: busy, onChange: event => setEnabled(event.target.checked) }), t('Enable bundle for this Host')),
      button(t('Save engine configuration'), save, { disabled: !dirty || busy }),
      dirty && button(t('Discard'), () => setEnabled(saved), { disabled: busy }))
      : h('p', { className: 'bt-ps-description' }, t(saved === true ? 'Enabled in the Host profile.'
        : saved === false ? 'Disabled in the Host profile.' : 'Bundle selection is not exposed by the public Host inventory.')),
    dirty && h('p', { className: 'bt-ps-description' }, t('This changes the Host profile for all sessions.')),
    notice && h('p', { role: 'status', className: 'bt-main-status' }, t(notice)),
    h(DetailList, { items: [
      { label: t('Installation'), value: t(installation[row.installation] ?? 'Unknown') },
      { label: t('Package version'), value: row.version ?? t('Unknown') },
      { label: t('Registration'), value: registration(row.registered) },
      { label: t('Account'), value: t('Unknown. The external engine retains its native account settings.') },
      { label: t('Model source'), value: t('Unknown. The Host profile may override the native model.') },
      { label: t('Permission mode'), value: t('Unknown. Managed by the Host profile.') },
      { label: t('Platform'), value: [result.platform, result.arch].filter(Boolean).join(' ') || t('Unknown') },
      { label: t('API version'), value: result.apiVersion ?? t('Unknown') },
    ] }),
    h('strong', null, t('Limited one-time delegation')), h(Admission, { value: row.delegation, expanded: true }),
    h('strong', null, t('Independent Worker')), h(Admission, { value: row.worker }),
    row.delegation?.status === 'available' ? h('p', { className: 'bt-ps-description' }, t('Choose an authorized work item to delegate.'))
      : button(t('Start delegation'), undefined, { disabled: true }))
}

function EnginePanel({ instanceId, call, ctx, codeMode, selected, select, onDirty }) {
  const [result, setResult] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const refresh = () => setAttempt(value => value + 1)
  const read = async signal => {
    try {
      const status = await call(codeMode ? 'code-mode-status' : 'worker-engine-status', { instanceId }, signal)
      if (signal.aborted) return
      const rows = codeMode ? status?.roles : status?.engines
      const valid = Array.isArray(rows) && rows.every(row => typeof (codeMode ? row?.role : row?.engine) === 'string')
      setResult(valid ? status : undefined)
      return valid ? status : undefined
    } catch (error) {
      if (!signal.aborted) setResult(error?.code === 'SOURCE_NOT_AUTHORIZED' ? 'denied' : undefined)
    }
  }
  useLayoutEffect(() => {
    const controller = new AbortController()
    setResult(null)
    void read(controller.signal)
    return () => controller.abort()
  }, [instanceId, call, codeMode, attempt])
  if (result === null) return h('span', { role: 'status' }, t('Loading…'))
  if (result === 'denied') return h('span', { role: 'alert' }, t('Access denied.'))
  if (!result) return h('div', { className: 'bt-ps-actions' }, h('span', { role: 'alert' }, t('Capability status unavailable')),
    button(t('Retry'), refresh))
  if (codeMode) return h(CodeMode, { result, refresh })
  if (!selected) return h(EngineTable, { rows: result.engines, select })
  const row = result.engines.find(item => item.engine === selected) ?? { engine: selected }
  return h(EngineDetail, { key: selected, row, result, ctx, back: () => select('list'), refresh, read, onDirty })
}

export function AgentEngines({ instanceId, call, ctx, revision, catalogGeneration }) {
  const [panel, setPanel] = useState(null)
  const [dirty, setDirty] = useState(false)
  const id = useId()
  const box = useRef(null)
  const select = target => {
    if (dirty) return
    setPanel(target)
    const control = target === 'list' ? 'agent-engines' : 'engine-' + target
    box.current.querySelector('[data-settings-target=' + control + ']')?.focus()
  }
  return h('div', { ref: box, className: 'bt-agent-engines' },
    h('div', { className: 'bt-engine-head' },
      button([t('Agent engine status'), h(ChevronDownIcon, { key: 'icon' })], () => setPanel(panel === 'list' ? null : 'list'), {
        className: 'bt-set-row bt-engine-toggle', 'data-settings-target': 'agent-engines', disabled: dirty,
        'aria-expanded': panel === 'list', 'aria-controls': id,
      }),
      external.map(engine => button(engineNames[engine], () => setPanel(panel === engine ? null : engine), {
        key: engine, disabled: dirty, 'data-settings-target': 'engine-' + engine, 'aria-expanded': panel === engine, 'aria-controls': id,
      })),
      button(t('Code Mode availability'), () => setPanel(panel === 'code-mode' ? null : 'code-mode'), {
        'data-settings-target': 'code-mode', disabled: dirty, 'aria-expanded': panel === 'code-mode', 'aria-controls': id,
      })),
    h('div', { id, hidden: !panel }, panel && h(EnginePanel, {
      key: JSON.stringify([revision, catalogGeneration, panel === 'code-mode']), instanceId, call, ctx, codeMode: panel === 'code-mode',
      selected: external.includes(panel) ? panel : null, select, onDirty: setDirty,
    })))
}

