import { cloneElement, createElement as h, useContext, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from './icons.js'
import { t } from './i18n.js'
import { accountRows, imAccountStates, imPlatformNames } from './im-settings.js'
import { catalogEntries } from './connectors-page.js'
import { MenuSelect } from './menu-select.js'
import { activation, phaseName, pluginKey, pluginScope, usePluginAccess } from './settings-builtin-plugins.js'
import { EmptyState, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { SettingsSectionContext } from './settings-sections.js'

const sourceNames = { github: 'GitHub', feishu: 'Feishu' }
const terms = {
  feishu: '飞书 飛書 lark', wechat: '微信 weixin', wecom: '企业微信 企業微信', dingtalk: '钉钉 釘釘', amap: '高德地图 高德地圖',
  source: '来源 事件 資料來源', service: '数据连接 连接器 連接器 connector', mail: '邮箱 郵箱 信箱 邮件 電子郵件 mail gmail imap smtp',
  im: 'IM chat 机器人 機器人 即时通讯 即時通訊 消息', capability: 'skill tool 能力 技能 工具', mcp: 'MCP server tool 工具 服务器 伺服器',
  plugin: '内置插件 內置外掛 plugin', preset: '角色预设 智能体预设 角色預設 preset', request: '申请 申請 审批 審批 approval',
}
const purpose = { source: 'Event source', service: 'Data connection', mail: 'Mailbox', im: 'Message channel',
  capability: 'Capability', mcp: 'MCP tool', plugin: 'Built-in plugins', preset: 'Agent presets', request: 'Extension requests' }
const filters = { all: 'All', attention: 'Needs attention', connected: 'Connected', enabled: 'Enabled', approved: 'Approved',
  bound: 'Bound', available: 'Available' }
const sourceStates = { authorized: 'Authorized', expired: 'Authorization expired', configured: 'Ready to authorize',
  'credential-unavailable': 'Credential unavailable', 'not-configured': 'Not configured' }
const serviceStates = { ready: 'Connected', 'needs-sign-in': 'Sign in again', error: 'Connection failed',
  'needs-client': 'This service needs an app client ID', connecting: 'Connecting…', off: 'Not connected' }
const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[\s_-]+/gu, ' ').trim()
const action = (label, onClick, props) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick, ...props }, t(label))

function connectors({ items, catalog = [], login }) {
  const sources = items.map(item => ({ kind: 'source', id: item.provider, name: sourceNames[item.provider] ?? item.provider,
    state: login?.provider === item.provider && login.state === 'pending' ? 'Authorization pending' : sourceStates[item.state],
    attention: ['expired', 'credential-unavailable'].includes(item.state) || login?.provider === item.provider && login.state === 'pending',
    page: 'connectors', props: { initialProvider: item.provider } }))
  const services = catalogEntries(catalog).map(item => ({ kind: item.id === 'mail' ? 'mail' : item.custom ? 'mcp' : 'service', id: item.id,
    name: item.id === 'mail' ? 'Mailbox' : item.name, state: item.pending ? 'Authorization pending' : serviceStates[item.state],
    connected: item.state === 'ready' && !item.pending, bound: Boolean(item.grants?.length),
    attention: Boolean(item.pending) || ['needs-client', 'needs-sign-in', 'error'].includes(item.state),
    page: 'connectors', props: item.id === 'mail' ? { section: 'mailboxes' } : { initialService: item.id } }))
  return [...sources, ...services]
}

function mailboxes({ items }) {
  return items.map(item => ({ kind: 'mail', id: item.id, scope: 'account', name: item.label,
    enabled: item.disabled === false,
    state: typeof item.disabled === 'boolean' ? item.disabled ? 'Disabled' : 'Enabled' : undefined,
    page: 'connectors', props: { section: 'mailboxes', initialAccount: item.id } }))
}

function messages(result, readOnly) {
  return accountRows(result, readOnly).map(row => ({ kind: 'im', id: row.accountId ?? row.id, scope: row.platform,
    name: row.configured ? row.title : imPlatformNames[row.platform], detail: row.configured ? imPlatformNames[row.platform] : null,
    state: imAccountStates[row.state], connected: row.state === 'connected', bound: row.paired === true,
    attention: ['attention', 'login-expired', 'remove-pending', 'retrying'].includes(row.state)
      || Boolean(row.pairing?.proposalId && row.pairing.expiresAt > Date.now()),
    page: 'im', props: { platform: row.platform, initialAccount: row.id } }))
}

function capabilities({ items }, readOnly) {
  return items.map(item => ({ kind: 'capability', id: item.id, name: item.name,
    detail: ({ skill: 'Skill', bundle: 'Capability bundle', mcp: 'MCP tool' })[item.kind ?? item.definition?.kind],
    state: item.approved === undefined ? 'Unknown' : item.approved ? 'Approved' : 'Needs approval',
    revision: item.revision, approved: item.approved, bound: !readOnly && Boolean(item.bindings?.length), attention: item.approved === false,
    page: 'capabilities', props: { initialPage: 'access', initialId: item.id } }))
}

function hostTool(item) {
  return !item.configured ? [] : [{ kind: 'mcp', scope: 'Host', id: JSON.stringify([item.serverName, item.toolName]),
    name: [item.serverName, item.toolName].join(' / '), state: item.connected ? 'Connected' : item.approved ? 'Approved' : 'Needs approval',
    connected: item.connected, approved: item.approved,
    attention: item.state === 'error' || !item.approved, page: 'capabilities', props: { initialPage: 'mcp' } }]
}

function plugins({ entries }) {
  return entries.map(item => ({ kind: 'plugin', id: item.id, scope: pluginScope(item), name: item.name,
    detail: [pluginScope(item), t(activation(item))].join(' · '), state: phaseName(item), approved: item.approved,
    attention: item.phase === 'failed' || item.approved === false, enabled: item.enabled === true,
    page: 'built-in-plugins', props: { initialPlugin: pluginKey(item) } }))
}

function presets({ items }) {
  return items.map(entry => ({ kind: 'preset', id: entry.id, name: entry.preset.name, detail: 'v' + entry.revision,
    state: entry.status === 'active' ? 'Available' : 'Deleted', available: entry.status === 'active',
    page: 'presets', props: { initialId: entry.id } }))
}

function extensionRequests({ requests }) {
  return requests.map(item => ({ kind: 'request', id: item.id, name: item.candidate.name, detail: item.candidate.version,
    state: ({ pending: 'Needs approval', approved: 'Approved', rejected: 'Rejected' })[item.decision],
    approved: item.decision === 'approved', enabled: item.stages.enablement === 'complete',
    attention: item.decision === 'pending' || item.decision === 'approved' && Boolean(item.blocker),
    available: item.decision === 'approved' && !item.blocker && item.stages.actionGrant === 'complete',
    page: 'capabilities', props: { initialPage: 'requests', initialId: item.id } }))
}

const sources = [
  { key: 'service', label: 'Connectors', endpoint: 'connector-registry', payload: { scope: { role: 'main' } }, rows: connectors },
  { key: 'mail', label: 'Mailbox', endpoint: 'mailbox-account', payload: { scope: { role: 'main' }, action: 'list' }, rows: mailboxes },
  { key: 'im', label: 'IM', endpoint: 'im-accounts', payload: { operation: 'list' }, rows: messages },
  { key: 'capability', label: 'Capability library', endpoint: 'capability-list', rows: capabilities },
  { key: 'mcp', label: 'MCP tool', endpoint: 'mcp-status', rows: hostTool, local: true },
  { key: 'plugin', label: 'Built-in plugins', endpoint: 'builtin-plugins', rows: plugins, local: true },
  { key: 'preset', label: 'Agent presets', endpoint: 'preset-list', payload: { limit: 50 }, rows: presets, local: true },
  { key: 'request', label: 'Extension requests', endpoint: 'capability-request-list', rows: extensionRequests, local: true },
  { key: 'main', label: 'Main', endpoint: 'capability-resolve', payload: { scope: { role: 'main' } }, local: true },
]

function distinctRows(directories, allowed) {
  const unique = new Map()
  const main = new Map(directories.main?.statuses?.map(status => [status.id, status]))
  for (const { key } of allowed) {
    for (const item of directories[key]?.rows ?? []) {
      const id = JSON.stringify([key, item.kind, item.scope, item.id])
      const previous = unique.get(id)
      if (previous && !(item.revision > previous.revision)) continue
      const status = key === 'capability' && main.get(item.id)
      const resolved = status && status.revision === item.revision
      unique.set(id, { ...item, key: id, ...(resolved ? { enabled: status.enabled,
        available: item.approved && status.authorized && status.enabled && status.discoverable,
      } : {}) })
    }
  }
  return [...unique.values()].sort((a, b) => Number(Boolean(b.attention)) - Number(Boolean(a.attention)) || a.name.localeCompare(b.name))
}

function matches(item, words) {
  const labels = [item.name, t(item.name), item.id, t(purpose[item.kind]), purpose[item.kind], item.detail,
    terms[item.kind], terms[item.scope], terms[item.id], item.scope, item.detail && t(item.detail)]
  const text = normalize(labels.join(' '))
  return words.every(word => text.includes(word))
}

function move(event) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
  const search = event.target.matches('[data-extension-search]')
  if (!search && !event.target.matches('[data-extension-id]')) return
  const rows = [...event.currentTarget.querySelectorAll('[data-extension-id]')]
  if (!rows.length) return
  const index = rows.indexOf(event.target)
  let next
  if (event.key === 'ArrowDown') next = rows[(index + 1) % rows.length]
  else if (event.key === 'ArrowUp') next = search ? rows.at(-1) : rows.at(index - 1)
  else if (event.key === 'Enter' && search) { event.preventDefault(); rows[0].click(); return }
  else return
  event.preventDefault()
  next.focus()
}

export function ExtensionDirectory({ binding, call, readOnly, onRevoked, pages, ctx }) {
  const workspace = useContext(SettingsSectionContext)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [filter, setFilter] = useState('all')
  const [detail, setDetail] = useState(null)
  const [directories, setDirectories] = useState({})
  const root = useRef(null)
  const restore = useRef(null)
  const requests = useRef(new Map())
  const canReadPlugins = usePluginAccess(ctx, 'pluginInventory/list')
  const allowed = sources.filter(source => !source.local || !readOnly && (source.key !== 'plugin' || canReadPlugins))
  const instanceId = binding.instanceId
  const load = async source => {
    const { key, endpoint, payload } = source
    const controller = new AbortController()
    requests.current.get(key)?.abort()
    requests.current.set(key, controller)
    const update = value => {
      if (!controller.signal.aborted) setDirectories(old => ({ ...old, [key]: value }))
    }
    update({ loading: true })
    try {
      const rows = []
      const cursors = new Set()
      let after
      do {
        const result = await call(endpoint, { instanceId, ...payload, ...(after ? { after } : {}) }, controller.signal)
        controller.signal.throwIfAborted()
        if (result?.instanceId && result.instanceId !== instanceId) {
          onRevoked('INSTANCE_NOT_AUTHORIZED')
          return
        }
        if (key === 'main') {
          update({ statuses: result.statuses })
          return
        }
        rows.push(...source.rows(result, readOnly))
        after = key === 'preset' ? result.cursor : undefined
        if (cursors.has(after)) throw new Error()
        cursors.add(after)
      } while (after)
      update({ rows })
    } catch (failure) {
      if (!controller.signal.aborted && !onRevoked(failure)) update({ failed: true })
    }
  }
  const refresh = () => { for (const source of allowed) void load(source) }
  useLayoutEffect(() => {
    if (detail) {
      const back = root.current.querySelector('[data-extension-back]')
      if (!root.current.contains(document.activeElement)) back.focus({ preventScroll: true })
      return
    }
    if (kind === 'plugin' && !canReadPlugins) setKind('')
    setDirectories({})
    refresh()
    return () => {
      for (const request of requests.current.values()) request.abort()
      requests.current.clear()
    }
  }, [instanceId, call, readOnly, detail, canReadPlugins])
  const loading = allowed.some(source => !directories[source.key] || directories[source.key].loading)
  const words = normalize(query).split(' ')
  const matchesQuery = distinctRows(directories, allowed).filter(item => (!kind || item.kind === kind) && matches(item, words))
  const rows = matchesQuery.filter(item => filter === 'all' || item[filter])
  const options = Object.entries(purpose).filter(([key]) => key === 'source' || key === 'mcp' || allowed.some(source => source.key === key))
    .map(([value, label]) => ({ value, label: t(label) }))
  useLayoutEffect(() => {
    if (detail || !restore.current || !root.current) return
    const { key, top } = restore.current
    const box = root.current.closest('.bt-settings-scroll')
    if (box) box.scrollTop = top
    const target = [...root.current.querySelectorAll('[data-extension-key]')].find(node => node.dataset.extensionKey === key)
    if (loading) return
    restore.current = null
    ;(target ?? root.current.querySelector('[data-extension-search]')).focus({ preventScroll: true })
  }, [detail, directories, loading])
  const show = item => {
    const box = root.current.closest('.bt-settings-scroll')
    restore.current = { key: item.key, top: box?.scrollTop ?? 0 }
    if (box) box.scrollTop = 0
    setDetail(item)
    setDirectories({})
  }
  const back = () => workspace.requestLeave(() => setDetail(null))
  if (detail) return h('div', { className: 'bt-ps-content', ref: root, onKeyDown: event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.target.closest('[role=dialog],dialog,[role=alertdialog]') !== root.current.closest('[role=dialog]')) return
    event.preventDefault()
    back()
  } }, h('div', { className: 'bt-ps-actions' }, h('button', { className: 'bt-soft bt-soft-sm', type: 'button',
    onClick: back, 'data-extension-back': '' }, h(ChevronLeftIcon), t('Back to extensions'))),
  cloneElement(pages[detail.page], { ...detail.props,
    ...(detail.page === 'im' || detail.props.initialService || detail.props.addCustom ? { onBack: back } : {}) }))
  return h('div', { className: 'bt-ps-content bt-extension-list', ref: root, onKeyDown: move },
    h('div', { className: 'bt-ps-actions' },
      h('label', { className: 'bt-app-search' }, h(SearchIcon), h('input', { type: 'search', 'data-extension-search': '',
        value: query, placeholder: t('Search extensions'), 'aria-label': t('Search extensions'), onChange: event => setQuery(event.target.value) })),
      h(MenuSelect, { label: t('Purpose'), value: kind, onChange: setKind, options: [{ value: '', label: t('All purposes') }, ...options] }),
      action('Refresh', refresh),
      !readOnly ? action('Add capability', () => show({ key: 'new', page: 'capabilities', props: { initialPage: 'new' } }),
        { 'data-extension-add': 'capability', 'data-extension-key': 'new' }) : null,
      !readOnly ? action('Other MCP server', () => show({ key: 'custom', page: 'connectors', props: { addCustom: true } }),
        { 'data-extension-add': 'mcp', 'data-extension-key': 'custom' }) : null),
    h('div', { className: 'bt-app-chips', role: 'group', 'aria-label': t('Extension status') },
      Object.entries(filters).map(([value, label]) => h('button', { type: 'button', key: value,
        'data-extension-filter': value, 'aria-pressed': value === filter, onClick: () => setFilter(value) },
      t(label), ' · ', value === 'all' ? matchesQuery.length : matchesQuery.filter(item => item[value]).length))),
    allowed.filter(source => directories[source.key]?.failed).map(source => h('div', { key: source.key, 'data-extension-source-error': source.key },
      h(InlineNotice, { tone: 'warn', action: action('Retry', () => void load(source)) }, t(source.label), ' · ', t('Could not load this setting.')))),
    loading ? h('p', { role: 'status' }, t('Loading…')) : null,
    rows.length ? h(SectionCard, null, rows.map(item => h('button', { key: item.key, type: 'button', className: 'bt-set-row bt-extension-row',
      'data-extension-id': item.id, 'data-extension-kind': item.kind, 'data-extension-key': item.key, onClick: () => show(item) },
    h('span', { className: 'bt-set-copy' }, t(item.name), h('span', { className: 'bt-set-hint' },
      [t(purpose[item.kind]), item.detail && t(item.detail), item.bound && t('Bound'),
        item.kind === 'capability' && item.available && t('Available to Main'),
        item.approved && item.state !== 'Approved' && t('Approved')].filter(Boolean).join(' · '))),
    item.state ? h(StatusChip, { tone: item.attention ? 'warn' : 'neutral' }, t(item.state)) : null, h(ChevronRightIcon))))
      : loading ? null : h(EmptyState, { title: t('No results') }))
}
