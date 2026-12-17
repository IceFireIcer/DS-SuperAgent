import { createElement as h, useEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'
import { ChannelAccess, ConnectorPage, SensitiveField, settingsConflict, takeSecret } from './connector-settings-access.js'

const names = {
  feishu: 'Feishu', dingtalk: 'DingTalk', wecom: 'WeCom', qq: 'QQ',
  wechat: 'WeChat', discord: 'Discord', slack: 'Slack', telegram: 'Telegram',
}
const setup = {
  feishu: 'Use a Feishu app with bot access to an existing direct chat.',
  dingtalk: 'Enable Stream mode and direct bot messaging for this DingTalk app.',
  wecom: 'Use an intelligent bot with long connection enabled.',
  qq: 'Enable direct messages for your QQ bot.',
  discord: 'Use the application bot token and enable direct messages.',
  slack: 'Enable Socket Mode and subscribe to message.im. Grant im:history and chat:write to the bot.',
  telegram: 'Use a bot token from BotFather and disable any existing webhook for the bot.',
}
const statuses = {
  disconnected: 'Disconnected', connecting: 'Connecting…', connected: 'Connected', retrying: 'Reconnecting…',
  'login-expired': 'Sign-in expired', attention: 'Check credentials', 'remove-pending': 'Removal needs attention',
}
const errors = {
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

const accountKey = account => JSON.stringify([account.platform, account.revision, account.configured, account.paired, account.state,
  account.pairing?.proposalId, account.pairing?.expiresAt, account.qrState, account.qrExpiresAt, account.loginExpiresAt])

function ImSettings({ instanceId, call, readOnly, onOpenReceipts, platform: initialPlatform }) {
  const [accounts, setAccounts] = useState(null)
  const [selection, setPlatform] = useState(initialPlatform)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [readError, setReadError] = useState(null)
  const [clock, setClock] = useState(() => Date.now())
  const mounted = useRef(false)
  const working = useRef(false)
  const reading = useRef(null)
  const list = async signal => {
    const result = await call('im-accounts', { operation: 'list' }, signal)
    return result.accounts.filter(item => Object.hasOwn(names, item.platform)).map(item =>
      readOnly || result.readOnly || item.readOnly || !Array.isArray(item.fields)
        ? { platform: item.platform, state: item.state, configured: item.configured, paired: item.paired, readOnly: true } : item)
  }
  const account = selection ? accounts?.find(candidate => candidate.platform === selection) : accounts?.[0]
  const platform = account?.platform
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
      const target = current.find(row => row.platform === platform)
      if (!target || target.readOnly || accountKey(account) !== accountKey(target)) {
        setAccounts(current)
        throw settingsConflict()
      }
      const result = await call('im-accounts', { operation, platform, ...extra })
      setSaved(true)
      return result
    } catch (failure) {
      if (mounted.current) setError(t(errors[failure?.code] ?? 'Could not update the messaging account.'))
      return null
    } finally {
      if (mounted.current) await load(true)
      working.current = false
      if (mounted.current) { setBusy(false); setClock(Date.now()) }
    }
  }
  return h('div', { className: 'bt-ps-content' },
    readError || error ? h(InlineNotice, { tone: 'danger' }, saved && readError ? t('Saved. Refresh to see the latest values.') : error ?? readError) : null,
    accounts ? h(SectionCard, { title: t('Messaging accounts') },
      accounts.some(item => item.configured) ? h('div', { className: 'bt-channel-list' }, accounts.filter(item => item.configured).map(item =>
        h('button', { key: item.platform, type: 'button', disabled: busy, 'aria-pressed': item.platform === platform,
          onClick: () => { setPlatform(item.platform); setError(null) } }, h('strong', null, t(names[item.platform])),
        h('span', null, t(statuses[item.state] ?? 'Unavailable'), ' · ', t(item.paired ? 'Paired' : 'Not paired'))))) : null,
      accounts.length ? h(FieldRow, { label: t('Platform'), control: h('select', { className: 'bt-bs-input', value: platform ?? '', disabled: busy,
        'aria-label': t('Platform'), onChange: event => { setPlatform(event.target.value); setError(null) } },
      !account ? h('option', { value: '', disabled: true }, t('Unavailable')) : null,
      accounts.map(candidate => h('option', { value: candidate.platform, key: candidate.platform }, t(names[candidate.platform])))) }) : null,
      account ? h(ChannelAccess, { audience: t(account.paired ? 'Paired direct chat' : 'No paired conversation'),
        target: account.configured ? { instanceId, channel: 'im', platform } : null, readOnly: account.readOnly, onOpenReceipts }) : null,
      account ? h(AccountSettings, { key: `${platform}:${!!account.readOnly}`, account, busy, clock, run })
        : h(EmptyState, { title: t('Messaging accounts are unavailable.') }))
      : readError ? h(EmptyState, { title: t('Messaging accounts are unavailable.'), action: button(saved ? 'Refresh' : 'Retry', { onClick: () => void load() }) })
        : h('p', { role: 'status' }, t('Loading…')))
}

function AccountSettings({ account, busy, clock, run }) {
  const [qr, setQr] = useState(null)
  const [pairCode, setPairCode] = useState(null)
  const [confirmation, setConfirmation] = useState(null)
  const status = account.state
  const wechat = account.platform === 'wechat'
  const candidate = account.pairing?.proposalId
  const confirm = (operation, label, confirmed) => button(confirmation === operation ? confirmed : label, {
    disabled: busy, className: 'bt-soft bt-bs-danger',
    onClick: () => {
      if (confirmation !== operation) { setConfirmation(operation); return }
      setConfirmation(null)
      setPairCode(null)
      void run(operation)
    },
  })
  const credentialForm = event => {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const fields = Object.fromEntries(account.fields.map(field => {
      const input = form.elements.namedItem(field.name)
      return [field.name, field.secret ? takeSecret(input) : input.value]
    }))
    void run('connect', { credentials: fields })
  }
  const verifyForm = event => {
    event.preventDefault()
    if (busy) return
    const code = takeSecret(event.currentTarget.elements.namedItem('code'))
    void run('qr-verify', { code })
  }
  const qrActive = qr?.expiresAt > clock && qr.expiresAt === account.qrExpiresAt && account.qrState !== 'expired' && account.qrState !== 'failed'
  const pairActive = account.pairing?.expiresAt > clock
  return h('div', null,
    h(FieldRow, { label: t('Connection status'), hint: account.loginExpiresAt > clock ? expiresAt(account.loginExpiresAt) : null,
      control: h(StatusChip, { tone: status === 'connected' ? 'accent' : 'neutral' }, t(statuses[status] ?? 'Unavailable')) }),
    account.readOnly ? null : account.configured ? h('div', { className: 'bt-ps-content' },
      h(FieldRow, { label: t('Pairing status'), control: h(StatusChip, { tone: account.paired ? 'accent' : 'neutral' },
        t(account.paired ? 'Paired' : 'Not paired')) }),
      account.error ? h(InlineNotice, { tone: 'danger' }, t(errors[account.error] ?? 'The messaging provider is unavailable.')) : null,
      pairActive && pairCode?.expiresAt === account.pairing.expiresAt && !candidate ? h(InlineNotice, { title: t('Send this in a direct message to the bot') },
        h('p', null, h('code', { 'data-sensitive': '' }, `pair ${pairCode.code}`)), h('p', null, expiresAt(pairCode.expiresAt))) : null,
      pairActive && candidate ? h(InlineNotice, { title: t('Approve this direct chat?') },
        h('p', null, t('Sender ID {id}', { id: account.pairing.senderId })),
        button('Approve pairing', { disabled: busy, onClick: () => { setPairCode(null); void run('pair-approve', { proposalId: candidate }) } })) : null,
      h('div', { className: 'bt-ps-actions' },
        status === 'connected' && !account.paired && !pairActive ? button('Start pairing', { disabled: busy,
          onClick: async () => { setConfirmation(null); setPairCode(await run('pair-start')) } }) : null,
        pairActive ? button('Cancel pairing', { disabled: busy,
          onClick: () => { setPairCode(null); void run('pair-cancel') } }) : null,
        account.paired ? confirm('pair-revoke', 'Revoke pairing', 'Confirm revoke pairing') : null,
        status !== 'remove-pending' ? button('Reconnect', { disabled: busy || status === 'connecting',
          onClick: () => { setConfirmation(null); void run('reconnect') } }) : null,
        confirm('disconnect', 'Disconnect', 'Confirm disconnect'),
        confirmation ? button('Cancel', { disabled: busy, onClick: () => setConfirmation(null) }) : null))
      : wechat ? h('div', { className: 'bt-ps-content' },
        qrActive && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/u.test(qr.qrImage) ? h(InlineNotice, { title: t('Scan with WeChat') },
          h('img', { src: qr.qrImage, 'data-sensitive': '', alt: t('WeChat sign-in QR code'), width: 256, height: 256 }),
          h('p', null, expiresAt(qr.expiresAt))) : null,
        account.qrState === 'scanned' ? h(InlineNotice, null, t('Confirm the sign-in on your phone.')) : null,
        account.qrState === 'expired' || qr && qr.expiresAt <= clock ? h(InlineNotice, null, t('Sign-in expired')) : null,
        account.qrState === 'failed' ? h(InlineNotice, { tone: 'danger' }, t('The messaging provider rejected the login.')) : null,
        account.qrState === 'verify' && account.qrExpiresAt > clock ? h('form', { autoComplete: 'off', onSubmit: verifyForm },
          h(SensitiveField, { label: t('Verification code'), hint: t('Enter the code shown by WeChat.'),
            name: 'code', resetKey: account.qrExpiresAt, required: true, disabled: busy,
            maxLength: 8, pattern: '[0-9]{4,8}', autoComplete: 'one-time-code', inputMode: 'numeric' }),
          button('Verify', { type: 'submit', disabled: busy })) : null,
        h('div', { className: 'bt-ps-actions' },
          button('Start WeChat sign-in', { disabled: busy, onClick: async () => { setQr(null); setQr(await run('qr-start')) } }),
          ['waiting', 'scanned', 'verify'].includes(account.qrState) ? button('Cancel sign-in', { disabled: busy,
            onClick: () => { setQr(null); void run('qr-cancel') } }) : null))
        : h('form', { autoComplete: 'off', onSubmit: credentialForm, className: 'bt-ps-content' },
          h('p', { className: 'bt-ps-description' }, t(setup[account.platform])),
          account.fields.map(field => field.secret
            ? h(SensitiveField, { key: field.name, name: field.name, label: t(field.label), layout: 'stack', required: true, maxLength: 2048, disabled: busy })
            : h(FieldRow, { key: field.name, label: t(field.label), layout: 'stack',
              control: h('input', { name: field.name, className: 'bt-bs-input', required: true, maxLength: 2048,
                disabled: busy, autoComplete: 'off', spellCheck: false }) })),
          h('div', { className: 'bt-ps-actions' }, button('Connect', { type: 'submit', disabled: busy }))))
}
