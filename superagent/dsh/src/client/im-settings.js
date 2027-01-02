// Adapted from DS Bot v0.4.14, ds-bot/src/client/im-page.js (Apache-2.0). See NOTICE.
import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from './icons.js'
import { MARKS } from './connector-marks.js'
import { Segmented } from './motion.js'
import { Switch } from './model-editor.js'
import { withPlacements } from './conversation-organization.js'
import { dateLocale, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { EmptyState, FieldRow, InlineNotice } from './product-settings-components.js'
import { ChannelAccess, ConnectorPage, SensitiveField, settingsConflict, takeSecret } from './connector-settings-access.js'

export const imPlatformNames = {
  feishu: 'Feishu / Lark', dingtalk: 'DingTalk', wecom: 'WeCom', qq: 'QQ',
  wechat: 'WeChat', discord: 'Discord', slack: 'Slack', telegram: 'Telegram',
}
const names = imPlatformNames
export const imAccountStates = {
  paused: 'Disabled', disconnected: 'Disconnected', connecting: 'Connecting…', connected: 'Connected', retrying: 'Reconnecting…',
  'login-expired': 'Sign-in expired', attention: 'Check credentials', 'remove-pending': 'Removal needs attention',
}
const errors = {
  IM_WEBHOOK_CONFLICT: 'Disable the existing Telegram webhook, then reconnect.',
  IM_SCOPE_DENIED: 'Review the app permissions in the setup guide, then reconnect.',
  IM_UNAVAILABLE: 'The messaging provider is unavailable.',
  IM_PAIRING_EXPIRED: 'Start a new messaging pairing.',
  IM_ALREADY_PAIRED: 'Revoke the current pairing before pairing another conversation.',
  IM_ACCOUNT_EXISTS: 'Disconnect the existing account before signing in again.',
  IM_AUTH_FAILED: 'The messaging provider rejected the login.',
  UNAVAILABLE: 'Messaging accounts are unavailable on this Host.',
  SOURCE_NOT_AUTHORIZED: 'Messaging accounts can only be managed on the Host.',
  CONFIG_REVISION_CONFLICT: 'The settings changed. Review the latest values before saving.',
}
const button = (label, props = {}) => h('button', { type: 'button', className: 'bt-soft', ...props }, t(label))
const expiresAt = value => t('Expires at {time}', { time: new Date(value).toLocaleTimeString(dateLocale()) })

export function ProductImSettings(props) {
  return h(ConnectorPage, { ...props, component: ImSettings })
}

// Brand marks where Simple Icons has one; the others get a plain monogram tile.
const BRAND = { telegram: 'telegram', wechat: 'wechat', qq: 'qq', discord: 'discord', slack: 'slack' }
const MONO = { feishu: '飞', dingtalk: '钉', wecom: '企' }

const GUIDES = {
  telegram: {
    link: ['https://t.me/BotFather', 'BotFather'],
    steps: ['In Telegram, open @BotFather and send /newbot.', 'Give the bot a name and a username.', 'Paste the token that BotFather sends.'],
  },
  wechat: {
    steps: ['Scan the code with WeChat on your phone and confirm.'],
  },
  feishu: {
    link: ['https://open.feishu.cn/app', 'open.feishu.cn'],
    lark: ['https://open.larksuite.com/app', 'open.larksuite.com'],
    steps: [
      'Create a custom app in the developer console and add the bot capability.',
      'Grant the permissions to read and send messages.',
      'Paste the App ID and App Secret from Credentials, then connect.',
      'Under Events & callbacks, receive events through a long connection, add the receive message event, and publish a version.',
    ],
  },
  dingtalk: {
    link: ['https://open-dev.dingtalk.com/', 'open-dev.dingtalk.com'],
    steps: ['Create an app in the developer console and add a robot.', 'Set the robot to receive messages in Stream mode, then publish it.', 'Paste the Client ID and Client Secret.'],
  },
  wecom: {
    link: ['https://work.weixin.qq.com/', 'work.weixin.qq.com'],
    steps: ['In WeCom, create an intelligent robot in API mode with a long connection.', 'Paste the Bot ID and Secret.'],
  },
  qq: {
    link: ['https://q.qq.com/qqbot/', 'q.qq.com'],
    steps: ['Create a bot on the QQ Open Platform.', 'Paste the App ID and App Secret from the development settings.', 'Until the bot is published, add your QQ account to its sandbox.'],
  },
  discord: {
    link: ['https://discord.com/developers/applications', 'Developer Portal'],
    steps: ['Create an application in the Developer Portal and open Bot.', 'Turn on Message Content Intent, then reset and copy the token.', 'Invite the bot to your server with the bot scope.'],
  },
  slack: {
    link: ['https://api.slack.com/apps', 'api.slack.com'],
    steps: [
      'Create an app and turn on Socket Mode.',
      'Make an app-level token with connections:write.',
      'Add the scopes app_mentions:read, chat:write, im:history and files:read, and subscribe to app_mention and message.im.',
      'Install the app to the workspace and paste both tokens.',
    ],
  },
}

function ImMark({ id, size = 36 }) {
  const Brand = MARKS[BRAND[id]]
  return h('span', { className: 'bt-app-icon bt-im-icon', style: { width: size, height: size }, 'data-small': size < 30 || undefined },
    Brand ? h(Brand) : h('span', { className: 'bt-im-mono', style: { background: `var(--bt-im-${id}, var(--bt-accent))` }, 'aria-hidden': true }, MONO[id] ?? id.slice(0, 1).toUpperCase()))
}

const Dot = ({ state }) => h('span', { className: 'bt-im-dot', 'data-state': state, 'aria-hidden': true })

function Subview({ title, onBack, children }) {
  const back = useRef(null)
  useLayoutEffect(() => { back.current?.focus() }, [])
  return h('div', { className: 'bt-app-sub bt-im-sub', onKeyDown: event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
    event.preventDefault()
    onBack()
  } },
    h('div', { className: 'bt-app-sub-head' },
      h('button', { type: 'button', className: 'bt-icon-btn', ref: back, 'aria-label': t('Back'), onClick: onBack }, h(ChevronLeftIcon)),
      h('h3', null, title)),
    children)
}

function Guide({ platform, domain }) {
  const guide = GUIDES[platform]
  if (!guide) return null
  const link = platform === 'feishu' && domain === 'lark' ? guide.lark : guide.link
  return h('div', { className: 'bt-im-guide' },
    h('ol', null, guide.steps.map(step => h('li', { key: step }, t(step)))),
    link ? h('a', { className: 'bt-connector-link', href: link[0], target: '_blank', rel: 'noopener noreferrer' }, t('Open {site}', { site: link[1] })) : null)
}

function BotRow({ conn, busy, waiting, onOpen }) {
  const shown = { name: names[conn.platform] }
  const state = stateOf(conn)
  return h('button', { type: 'button', className: 'bt-set-row bt-im-bot', 'data-state': state, 'data-account': conn.id, disabled: busy, onClick: onOpen },
    h(ImMark, { id: conn.platform, size: 36 }),
    h('span', { className: 'bt-set-copy' },
      h('span', { className: 'bt-im-title' }, conn.title),
      h('span', { className: 'bt-im-status' }, h(Dot, { state }), [t(shown.name), stateText(conn), t(conn.paired ? 'Paired' : 'Not paired')].join(' · '))),
    waiting > 0 ? h('span', { className: 'bt-im-count', 'aria-label': t('{count} waiting for approval', { count: waiting }) }, waiting) : null,
    h('span', { className: 'bt-chevron' }, h(ChevronRightIcon)))
}

function PlatformTile({ platform, count, onOpen, disabled = false }) {
  return h('div', { className: 'bt-app', 'data-platform': platform.id, 'data-state': count > 0 ? 'ready' : 'off' },
    h('button', { type: 'button', className: 'bt-app-main', disabled, onClick: onOpen },
      h(ImMark, { id: platform.id }),
      h('span', { className: 'bt-app-text' },
        h('span', { className: 'bt-app-name' }, t(platform.name)),
        count > 0 ? h('span', { className: 'bt-app-status' }, t('{count} added', { count })) : null)),
    h('button', { type: 'button', className: 'bt-app-btn', 'aria-label': t('Connect {platform}', { platform: t(platform.name) }), disabled, onClick: onOpen }, t('Connect')))
}

function ImPage({ accounts, platforms, busy, clock, open }) {
  const list = accounts.filter(account => account.configured)
  const waiting = []
  const attention = []
  const others = []
  for (const account of list) {
    if (account.pairing?.proposalId && account.pairing.expiresAt > clock) waiting.push(account)
    else if (stateOf(account) === 'error') attention.push(account)
    else others.push(account)
  }
  const section = (title, rows, pending = false) => rows.length ? h('section', { className: 'bt-set-section' },
    h('h3', null, t(title)),
    h('div', { className: 'bt-set-card' }, rows.map(conn => h(BotRow, { key: conn.id, conn, waiting: Number(pending), busy,
      onOpen: () => open({ id: conn.id, platform: conn.platform }) })))) : null
  return h('div', { className: 'bt-apps bt-im-page' },
    section('Waiting for approval', waiting, true),
    section('Needs attention', attention),
    section('Your IM bots', others.toSorted((a, b) => Number(b.state === 'connected') - Number(a.state === 'connected'))),
    h('section', { className: 'bt-app-section', 'data-tour': 'im-platforms' },
      h('div', { className: 'bt-app-section-head' }, h('h3', null, list.length > 0 ? t('Add an IM bot') : t('Choose a platform'))),
      h('div', { className: 'bt-app-grid' }, platforms.map(id => h(PlatformTile, {
        key: id, platform: { id, name: names[id] }, count: list.filter(conn => conn.platform === id).length,
        disabled: busy || !accounts.some(item => item.platform === id && !item.readOnly),
        onOpen: event => open({ add: true, platform: id }, event),
      })))))
}

const normalizePlatform = platform => platform === 'weixin' ? 'wechat' : platform
const stateText = account => t(imAccountStates[account.state] ?? 'Unavailable')
const stateOf = account => ({ connected: 'ready', paused: 'off', disconnected: 'off', connecting: 'connecting', retrying: 'retrying' })[account.state] ?? 'error'
const accountKey = account => JSON.stringify([account.id, account.revision, account.configured, account.paired, account.state,
  account.pairing?.proposalId, account.pairing?.expiresAt, account.pairs?.map(pair => pair.pairId), account.qrState, account.qrExpiresAt])

export function accountRows(result, readOnly) {
  const counts = new Map()
  const seen = new Set()
  const rows = []
  for (const item of result.accounts) {
    const platform = normalizePlatform(item.platform)
    if (!Object.hasOwn(names, platform)) continue
    if (item.accountId) {
      const key = JSON.stringify([platform, item.accountId])
      if (seen.has(key)) continue
      seen.add(key)
    }
    const index = (counts.get(platform) ?? 0) + 1
    counts.set(platform, index)
    const row = readOnly || result.readOnly || item.readOnly || !Array.isArray(item.fields)
      ? { state: item.state, configured: item.configured, paired: item.paired, readOnly: true } : item
    const id = JSON.stringify([platform, row.accountId ?? index])
    const title = row.label || [t(names[platform]), index].join(' · ')
    rows.push({ ...row, id, platform, title })
  }
  return rows
}

function ImSettings({ instanceId, call, readOnly, onOpenReceipts, platform: initialPlatform, initialAccount, onBack }) {
  const [accounts, setAccounts] = useState(null)
  const [selection, setSelection] = useState(() => initialPlatform && { platform: normalizePlatform(initialPlatform), id: initialAccount })
  const root = useRef(null)
  const launcher = useRef(null)
  const previous = useRef(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [readError, setReadError] = useState(null)
  const [clock, setClock] = useState(() => Date.now())
  const mounted = useRef(false)
  const working = useRef(false)
  const reading = useRef(null)
  const list = async signal => accountRows(await call('im-accounts', { operation: 'list' }, signal), readOnly)
  const platforms = [...new Set(accounts?.map(item => item.platform))]
  const samePlatform = accounts?.filter(item => item.platform === selection?.platform) ?? []
  const account = selection?.id ? samePlatform.find(item => item.id === selection.id)
    : selection?.add ? samePlatform.find(item => !item.configured) ?? samePlatform[0] : samePlatform[0]
  const add = account && !account.readOnly && (selection?.add || !account.configured)
  const open = (target, event) => {
    launcher.current = event?.currentTarget?.closest?.('[data-platform]')?.dataset.platform ?? target.id
    setSelection(target)
    setError(null)
  }
  const back = () => {
    if (working.current) return
    if (onBack) return onBack()
    setSelection(null)
    setError(null)
  }
  useLayoutEffect(() => {
    if (selection || !previous.current) { previous.current = selection; return }
    const buttons = [...root.current.querySelectorAll('[data-account], [data-platform]')]
    const button = buttons.find(node => (node.dataset.account ?? node.dataset.platform) === launcher.current)
    const target = button?.matches('button') ? button : button?.querySelector('button')
    if (!busy) {
      ;(target ?? root.current.querySelector('button'))?.focus()
      previous.current = null
    }
  }, [selection, busy])
  useEffect(() => {
    if (!selection || !accounts || busy) return
    if (!account || selection.add && account.readOnly) setSelection(null)
    if (selection.qr && samePlatform.some(item => item.configured && !selection.qr.includes(item.id))) setSelection(null)
  }, [accounts, selection, busy])
  const load = async (afterCommand = false) => {
    if (reading.current || working.current && !afterCommand) return
    const controller = new AbortController()
    reading.current = controller
    try {
      const result = await list(controller.signal)
      if (!controller.signal.aborted) { setAccounts(result); setReadError(null); setSaved(false) }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setAccounts(null)
        setReadError(t(errors[failure?.code] ?? 'Could not read messaging accounts.'))
      }
    } finally { if (reading.current === controller) reading.current = null }
  }
  const cancelRead = () => {
    reading.current?.abort()
    reading.current = null
  }
  useEffect(() => {
    mounted.current = true
    void load()
    const timer = window.setInterval(() => { setClock(Date.now()); void load() }, 1500)
    return () => { mounted.current = false; cancelRead(); window.clearInterval(timer) }
  }, [call, instanceId])
  const run = async (operation, extra = {}) => {
    if (working.current || !account || account.readOnly) return null
    working.current = true
    cancelRead()
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      const current = await list()
      const target = current.find(row => row.id === account.id)
      if (!target || target.readOnly || accountKey(account) !== accountKey(target)) {
        setAccounts(current)
        throw settingsConflict()
      }
      const { platform, accountId } = target
      const result = await call('im-accounts', { operation, platform, ...(!add && accountId ? { accountId } : {}), ...extra })
      if (!mounted.current) return null
      setSaved(true)
      if (operation === 'connect') {
        setSelection(result?.accountId ? { platform, id: JSON.stringify([platform, result.accountId]) } : { platform })
      } else if (operation === 'qr-start') {
        setSelection({ platform, add: true, qr: samePlatform.filter(row => row.configured).map(row => row.id) })
      } else if (operation === 'disconnect') setSelection(null)
      return result ?? {}
    } catch (failure) {
      if (mounted.current) setError(t(errors[failure?.code] ?? 'Could not update the messaging account.'))
      return null
    } finally {
      if (mounted.current) await load(true)
      working.current = false
      if (mounted.current) { setBusy(false); setClock(Date.now()) }
    }
  }
  const control = { busy, clock, run, call, account, onBack: back }
  const summary = account && !add && account.configured ? h(ChannelAccess, {
    audience: account.pairs?.length ? t('Paired chats') : t(account.paired ? 'Paired direct chat' : 'No paired conversation'),
    readOnly: account.readOnly, onOpenReceipts,
    target: account.accountId || samePlatform.length === 1 ? { instanceId, channel: 'im', platform: account.platform,
      ...(account.accountId ? { accountId: account.accountId } : {}) } : null,
  }) : null
  return h('div', { ref: root, className: 'bt-ps-content' },
    readError || error ? h(InlineNotice, { tone: 'danger' }, saved && readError ? t('Saved. Refresh to see the latest values.') : error ?? readError) : null,
    !accounts ? readError ? h(EmptyState, { title: t('Messaging accounts are unavailable.'), action: button(saved ? 'Refresh' : 'Retry', { onClick: () => void load() }) })
      : h('p', { role: 'status' }, t('Loading…'))
      : !platforms.length ? h(EmptyState, { title: t('Messaging accounts are unavailable.') })
        : add ? h(AddView, { ...control, key: account.platform })
          : account ? h(DetailView, { ...control, key: account.id }, summary)
            : h(ImPage, { accounts, platforms, busy, clock, open }))
}

function AddView({ account, run, busy, clock, onBack }) {
  const { platform } = account
  const [domain, setDomain] = useState('feishu')
  const label = useRef(null)
  const nameField = () => label.current?.value.trim() ? { label: label.current.value.trim() } : {}
  const connect = event => {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const credentials = Object.fromEntries(account.fields.map(field => {
      if (platform === 'feishu' && ['region', 'domain'].includes(field.name)) return [field.name, domain]
      const input = form.elements.namedItem(field.name)
      return [field.name, field.secret ? takeSecret(input) : input.value]
    }))
    void run('connect', { credentials, ...nameField() })
  }
  const fieldRow = field => {
    if (platform === 'feishu' && ['region', 'domain'].includes(field.name)) {
      return h(FieldRow, { key: field.name, label: t('Edition'), control: h(Segmented, { label: t('Edition'), value: domain },
        [['feishu', 'Feishu'], ['lark', 'Lark']].map(([id, name]) => h('button', { key: id, type: 'button', disabled: busy,
          'aria-pressed': domain === id, onClick: () => setDomain(id) }, t(name)))) })
    }
    return field.secret
      ? h(SensitiveField, { key: field.name, name: field.name, label: t(field.label), required: true, maxLength: 2048, disabled: busy })
      : h(FieldRow, { key: field.name, label: t(field.label), control: h('input', { name: field.name, className: 'bt-bs-input',
        required: true, maxLength: 2048, disabled: busy, autoComplete: 'off', spellCheck: false }) })
  }
  return h(Subview, { title: t(names[platform]), onBack },
    h('div', { className: 'bt-im-hero' }, h(ImMark, { id: platform, size: 44 }), h(Guide, { platform, domain })),
    h('div', { className: 'bt-set-card bt-im-form' },
      h(FieldRow, { label: t('Account name (optional)'), control: h('input', { ref: label, className: 'bt-bs-input',
        maxLength: 80, autoComplete: 'off', disabled: busy || ['waiting', 'scanned', 'verify'].includes(account.qrState) }) }),
      platform === 'wechat' ? h(QrLogin, { account, run, busy, clock, nameField })
        : h('form', { autoComplete: 'off', onSubmit: connect }, account.fields.map(fieldRow),
          h('div', { className: 'bt-im-foot' }, button(busy ? 'Connecting…' : 'Connect', { type: 'submit', className: 'bt-send bt-soft-sm', disabled: busy })))))
}

function QrLogin({ account, run, busy, clock, nameField }) {
  const [qr, setQr] = useState(null)
  const verifyForm = event => {
    event.preventDefault()
    if (busy) return
    const code = takeSecret(event.currentTarget.elements.namedItem('code'))
    void run('qr-verify', { code })
  }
  const qrActive = qr?.expiresAt > clock && qr.expiresAt === account.qrExpiresAt && account.qrState !== 'expired' && account.qrState !== 'failed'
  return h('div', { className: 'bt-im-qr-box', 'data-state': account.qrState },
    qrActive && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/u.test(qr.qrImage) ? h(Fragment, null,
      h('div', { className: 'bt-im-qr-frame' },
        h('img', { className: 'bt-im-qr', src: qr.qrImage, 'data-sensitive': '', alt: t('WeChat sign-in QR code') }),
        account.qrState === 'scanned' ? h('span', { className: 'bt-im-qr-done', 'aria-hidden': true }, h(CheckIcon)) : null),
      h('p', { className: 'bt-im-qr-caption', role: 'status' }, t(account.qrState === 'scanned' ? 'Confirm the sign-in on your phone.' : 'Scan with WeChat'), ' · ', expiresAt(qr.expiresAt))) : null,
    account.qrState === 'expired' || qr && qr.expiresAt <= clock ? h(InlineNotice, null, t('Sign-in expired')) : null,
    account.qrState === 'failed' ? h(InlineNotice, { tone: 'danger' }, t('The messaging provider rejected the login.')) : null,
    account.qrState === 'verify' && account.qrExpiresAt > clock ? h('form', { autoComplete: 'off', onSubmit: verifyForm },
      h(SensitiveField, { label: t('Verification code'), hint: t('Enter the code shown by WeChat.'),
        name: 'code', resetKey: account.qrExpiresAt, required: true, disabled: busy,
        maxLength: 8, pattern: '[0-9]{4,8}', autoComplete: 'one-time-code', inputMode: 'numeric' }),
      button('Verify', { type: 'submit', disabled: busy })) : null,
    h('div', { className: 'bt-ps-actions' },
      button(qr || account.qrState ? 'Get a new code' : 'Start WeChat sign-in', { disabled: busy, onClick: async () => { setQr(null); setQr(await run('qr-start', nameField())) } }),
      ['waiting', 'scanned', 'verify'].includes(account.qrState) ? button('Cancel sign-in', { disabled: busy,
        onClick: () => { setQr(null); void run('qr-cancel') } }) : null))
}

async function bindingOptions(call, signal) {
  const { workspaces } = await call('workspace-list', {}, signal)
  const conversations = []
  const cursors = new Set()
  let page = await call('main-conversations', {}, signal)
  const { scope, organization } = page
  for (;;) {
    conversations.push(...withPlacements(page.items, page.organization))
    if (!page.cursor) return { workspaces, conversations }
    if (cursors.has(page.cursor)) throw settingsConflict()
    cursors.add(page.cursor)
    page = await call('main-conversations', { after: page.cursor }, signal)
    if (page.scope !== scope || page.organization?.revision !== organization?.revision) throw settingsConflict()
  }
}

function Binding({ pair, busy, call, run, onClose }) {
  const [options, setOptions] = useState(null)
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [workspaceId, setWorkspace] = useState(pair.workspaceId ?? '')
  const [mainId, setMain] = useState(pair.mainId ?? '')
  useEffect(() => {
    const controller = new AbortController()
    setFailed(false)
    void bindingOptions(call, controller.signal).then(result => {
      if (!controller.signal.aborted) setOptions(result)
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [call, refresh])
  if (failed) return h(InlineNotice, { tone: 'danger', action: button('Retry', { onClick: () => setRefresh(refresh + 1) }) },
    t('Could not load workspaces and conversations.'))
  if (!options) return h('p', { role: 'status' }, t('Loading…'))
  const workspace = options.workspaces.find(item => item.id === workspaceId)
  const available = options.conversations.filter(item => {
    const projectId = item.placement?.projectId ?? item.projectId
    return item.mainId && !item.collection && (!projectId || workspace?.projectIds.includes(projectId))
  })
  const pending = Boolean(pair.proposalId)
  const invalid = workspaceId && !workspace || mainId && !available.some(item => item.mainId === mainId)
  const save = async () => {
    const target = { ...(workspaceId && { workspaceId }), ...(mainId && { mainId }) }
    const saved = pending ? await run('pair-approve', { proposalId: pair.proposalId, ...target })
      : await run('pair-bind', { pairId: pair.pairId, ...target })
    if (saved) onClose()
  }
  return h('div', { className: 'bt-set-card' },
    h(FieldRow, { label: t('Workspace'), control: h(MenuSelect, { value: workspaceId, disabled: busy,
      onChange: id => { setWorkspace(id); setMain('') }, options: [{ value: '', label: t('No workspace') },
        ...options.workspaces.map(item => ({ value: item.id, label: item.name }))] }) }),
    h(FieldRow, { label: t('Main conversation'), control: h(MenuSelect, { value: mainId, onChange: setMain, disabled: busy,
      options: [{ value: '', label: t('New independent conversation') }, ...available.map(item => ({
        value: item.mainId, label: item.title || t('New conversation'), detail: item.conversationId,
      }))] }) }),
    invalid ? h(InlineNotice, { tone: 'danger' }, t('The selected workspace or conversation is unavailable.')) : null,
    mainId ? h(InlineNotice, { tone: 'warn' }, t('This chat will share the selected Main conversation.')) : null,
    h('div', { className: 'bt-im-foot' }, button('Cancel', { disabled: busy, onClick: onClose }),
      button(pending ? 'Approve pairing' : 'Save binding', { disabled: busy || Boolean(invalid), onClick: save })))
}

function DetailView({ account, call, busy, clock, run, onBack, children }) {
  const [confirm, setConfirm] = useState(null)
  const [editing, setEditing] = useState(null)
  const [pairCode, setPairCode] = useState(null)
  const state = stateOf(account)
  const { readOnly, pairing, platform, pairs = [] } = account
  const pairActive = pairing?.expiresAt > clock
  const group = pairing?.chatType === 'group'
  const startPair = async chatType => {
    setConfirm(null)
    setEditing(null)
    setPairCode(await run('pair-start', { chatType }))
  }
  const ask = (key, action, label, question) => button(confirm === key ? question : label, {
    disabled: busy, className: 'bt-soft bt-bs-danger', onClick: () => {
      if (confirm !== key) { setConfirm(key); return }
      setConfirm(null)
      void action()
    },
  })
  const pending = pairActive && pairing.proposalId
  const binding = pair => h(Binding, { key: pair.proposalId ?? pair.pairId, pair, call, run, busy, onClose: () => setEditing(null) })
  const bindButton = pair => button('Choose workspace and conversation', { disabled: busy,
    onClick: () => setEditing(pair.proposalId ?? pair.pairId) })
  return h(Subview, { title: account.title, onBack },
    h('div', { className: 'bt-set-card' },
      h('div', { className: 'bt-set-row bt-im-head', 'data-state': state },
        h(ImMark, { id: platform, size: 40 }),
        h('span', { className: 'bt-set-copy' },
          h('span', { className: 'bt-im-title' }, account.title),
          h('span', { className: 'bt-im-status' }, h(Dot, { state }), [t(names[platform]), stateText(account),
            t(account.paired ? 'Paired' : 'Not paired'), account.loginExpiresAt > clock ? expiresAt(account.loginExpiresAt) : null].filter(Boolean).join(' · '))),
        readOnly || account.state === 'remove-pending' ? null : h('span', { className: 'bt-set-control' },
          !account.paused ? button('Reconnect', { disabled: busy || state === 'connecting', onClick: () => run('reconnect') }) : null,
          h(Switch, { on: !account.paused, label: t('Enabled'), disabled: busy,
            onChange: on => run(on ? 'reconnect' : 'pause') }))), children),
    readOnly ? null : h(Fragment, null,
      account.error ? h(InlineNotice, { tone: 'danger' }, t(errors[account.error] ?? 'The messaging provider is unavailable.'),
        h(Guide, { platform, domain: account.region })) : null,
      pending ? h('section', { className: 'bt-set-section' },
        h('h3', null, t('Waiting for approval')),
        h('div', { className: 'bt-set-card bt-im-attn' },
          h('div', { className: 'bt-set-row bt-im-request' },
            h('span', { className: 'bt-set-copy' }, h('strong', null, t(group ? 'Approve this group?' : 'Approve this direct chat?')),
              h('span', null, t('Sender ID {id}', { id: pairing.senderId })),
              pairing.conversationId ? h('span', null, t('Chat ID {id}', { id: pairing.conversationId })) : null,
              h('span', { className: 'bt-set-hint' }, expiresAt(pairing.expiresAt)))),
          group ? h(InlineNotice, { tone: 'warn' }, t('Every member can mention the bot to start work in a shared conversation.')) : null,
          editing === pending ? binding(pairing) : h('div', { className: 'bt-im-foot' }, bindButton(pairing),
            button('Approve pairing', { disabled: busy, onClick: () => run('pair-approve', { proposalId: pending }) })))) : null,
      pairActive && !pending && pairCode?.expiresAt === pairing.expiresAt ? h(InlineNotice, {
        title: t(group ? 'Mention the bot and send this in the group' : 'Send this in a direct message to the bot') },
      h('p', null, h('code', { 'data-sensitive': '' }, 'pair ' + pairCode.code)), h('p', null, expiresAt(pairCode.expiresAt))) : null,
      h('div', { className: 'bt-ps-actions' },
        !pairActive && state === 'ready' ? h(Fragment, null,
          button('Start pairing', { disabled: busy, onClick: () => startPair('direct') }),
          platform !== 'wechat' ? button('Pair group', { disabled: busy, onClick: () => startPair('group') }) : null) : null,
        pairActive ? button(pending ? 'Deny' : 'Cancel pairing', { disabled: busy,
          onClick: () => { setPairCode(null); void run('pair-cancel') } }) : null),
      pairs.length > 0 ? h('section', { className: 'bt-set-section' }, h('h3', null, t('Chats')),
        h('div', { className: 'bt-set-card' }, pairs.map(pair => h(Fragment, { key: pair.pairId },
          h('div', { className: 'bt-set-row bt-im-chat' },
            h('span', { className: 'bt-set-copy' },
              h('span', { className: 'bt-im-name' }, t(pair.chatType === 'group' ? 'Group' : 'Direct message'), ' · ', pair.conversationId),
              h('span', { className: 'bt-set-hint' }, pair.workspaceId || t('No workspace'), ' · ', pair.mainId || t('New independent conversation'))),
            h('span', { className: 'bt-set-control' }, editing === pair.pairId ? null : bindButton(pair),
              ask(pair.pairId, () => run('pair-revoke', { pairId: pair.pairId }), 'Revoke pairing', 'Confirm revoke pairing'))),
          editing === pair.pairId ? binding(pair) : null)))) : null,
      h('div', { className: 'bt-ps-actions' },
        ask('disconnect', () => run('disconnect'), 'Disconnect', 'Confirm disconnect'),
        confirm ? button('Cancel', { disabled: busy, onClick: () => setConfirm(null) }) : null)))
}

export const IM_CSS = `
.bt-im-page{gap:var(--bt-ps-gap)}
.bt-superagent-settings .bt-set-part .bt-set-row:is(.bt-im-head,.bt-im-request){display:flex;flex-wrap:wrap;gap:10px}
.bt-superagent-settings .bt-set-part :is(.bt-im-head,.bt-im-request) .bt-set-control{width:auto}
.bt-im-sub .bt-app-sub-head h3{overflow-wrap:anywhere}
.bt-im-page .bt-im-bot .bt-set-copy,.bt-im-page .bt-im-bot .bt-im-status{min-width:0}
.bt-im-sub .bt-im-chat{flex-wrap:wrap}
.bt-im-sub .bt-im-hero .bt-connector-link{overflow-wrap:anywhere}
.bt-im-sub .bt-im-error{color:var(--bt-danger)}
body[data-bt-motion=quiet] .bt-im-dot,body[data-bt-motion=quiet] .bt-im-qr{animation:none}
.bt-im-page .bt-app-main:disabled{cursor:default}
.bt-im-icon{overflow:hidden}
.bt-im-icon svg{width:22px;height:22px}
.bt-im-icon[data-small] svg{width:16px;height:16px}
.bt-im-mono{display:inline-flex;align-items:center;justify-content:center;width:62%;height:62%;border-radius:6px;color:var(--bt-accent-ink);font-size:13px;line-height:1;font-weight:600}
.bt-im-icon[data-small] .bt-im-mono{font-size:10px;border-radius:4px}
.bt-im-title{font-size:14px;line-height:20px;font-weight:500;color:var(--bt-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-im-name{font-size:13px;line-height:18px;color:var(--bt-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.bt-im-status{display:flex;align-items:center;gap:6px;min-width:0;font-size:var(--bt-font-small);line-height:16px;color:var(--bt-ink-2);overflow-wrap:anywhere}
[data-state=error]>.bt-set-copy>.bt-im-status{color:var(--bt-danger);white-space:normal}
.bt-im-dot{flex:none;width:7px;height:7px;border-radius:50%;corner-shape:round;background:var(--bt-ink-3)}
.bt-im-dot[data-state=ready]{background:var(--bt-green)}
.bt-im-dot[data-state=error]{background:var(--bt-danger)}
.bt-im-dot[data-state=retrying]{background:var(--bt-star)}
.bt-im-dot[data-state=off]{background:none;box-shadow:inset 0 0 0 1.5px var(--bt-ink-3)}
.bt-im-dot[data-state=connecting]{animation:bt-im-breathe 1.4s ease-in-out infinite}
@keyframes bt-im-breathe{50%{opacity:.35}}
.bt-im-bot{gap:12px;padding:10px var(--bt-ps-inset,12px)}
.bt-im-bot .bt-chevron svg{width:14px;height:14px}
.bt-im-count{flex:none;min-width:20px;height:20px;padding:0 6px;box-sizing:border-box;border-radius:999px;background:var(--bt-accent);color:var(--bt-accent-ink);font-size:11px;line-height:20px;font-weight:600;text-align:center;font-variant-numeric:tabular-nums}
.bt-im-request{gap:12px}
.bt-im-initial{flex:none;width:28px;height:28px;border-radius:50%;corner-shape:round;display:inline-flex;align-items:center;justify-content:center;background:var(--bt-hover);color:var(--bt-ink-2);font-size:12px;font-weight:600}
.bt-im-sub{gap:16px}
.bt-im-hero{display:flex;align-items:flex-start;gap:14px;padding:0 4px}
.bt-im-hero .bt-app-icon{flex:none}
.bt-im-guide{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;font-size:13px;line-height:20px;color:var(--bt-ink-2)}
.bt-im-guide ol{margin:0;padding:0;list-style:none;counter-reset:bt-im-step;display:flex;flex-direction:column;gap:6px}
.bt-im-guide li{counter-increment:bt-im-step;display:flex;gap:10px}
.bt-im-guide li::before{content:counter(bt-im-step);flex:none;width:20px;height:20px;margin-top:0;border-radius:50%;corner-shape:round;background:var(--bt-hover);color:var(--bt-ink-2);font-size:11px;line-height:20px;font-weight:600;text-align:center;font-variant-numeric:tabular-nums}
.bt-im-guide .bt-connector-link{align-self:flex-start;margin-left:30px}
.bt-im-foot{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding:10px var(--bt-ps-inset,12px)}
.bt-im-foot>:first-child{margin-inline-end:auto}
.bt-im-qr-box{display:flex;flex-direction:column;align-items:center;gap:12px}
.bt-im-qr-frame{position:relative;width:184px;height:184px;padding:8px;box-sizing:border-box;border-radius:12px;background:var(--bt-card);box-shadow:inset 0 0 0 1px var(--bt-line)}
.bt-im-qr{display:block;width:100%;height:100%;animation:bt-veil-in var(--bt-duration-enter) var(--bt-ease-out)}
.bt-im-qr-done{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;border-radius:12px;background:color-mix(in srgb,var(--bt-card) 82%,transparent);color:var(--bt-green)}
.bt-im-qr-done svg{width:40px;height:40px}
.bt-im-qr-caption{margin:0;font-size:13px;line-height:18px;color:var(--bt-ink-2);text-align:center}
.bt-im-chat .bt-set-control{gap:8px}
.bt-im-remove{justify-content:center;color:var(--bt-danger)}
.bt-im-remove[data-confirm]{background:var(--bt-danger-soft)}
@media (prefers-reduced-motion:reduce){.bt-im-dot[data-state=connecting],.bt-im-qr{animation:none}}
`
