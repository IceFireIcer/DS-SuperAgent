import { createElement as h, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { Segmented } from './motion.js'
import { ChannelAccess, ConnectorPage, SensitiveField, settingsConflict, takeSecret } from './connector-settings-access.js'
import { useSettingsForm } from './settings-edits.js'
import { SettingsSectionContext } from './settings-sections.js'
import { EmptyState, FieldRow, InlineNotice, SectionCard, StatusChip } from './product-settings-components.js'

import { CONNECTOR_SETTINGS_CSS as ACCESS_CSS } from './connector-settings-access.js'
import { CONNECTOR_CSS } from './connectors.js'
import { CONNECTORS_PAGE_CSS } from './connectors-page.js'
import { ServiceCatalog } from './connector-services.js'
import { MailForm, MailPending, MailRules, MAIL_CSS } from './mail-settings.js'

export const CONNECTOR_SETTINGS_CSS = ACCESS_CSS + CONNECTOR_CSS + CONNECTORS_PAGE_CSS + MAIL_CSS

const connectorNames = { github: 'GitHub', feishu: 'Feishu' }
const sourceNames = { github: 'GitHub source', feishu: 'Feishu source' }
const connectorStates = {
  'not-configured': 'Not configured', configured: 'Ready to authorize', authorized: 'Authorized',
  expired: 'Authorization expired', 'credential-unavailable': 'Credential unavailable',
}
const oauthStates = {
  CONNECTOR_OAUTH_DENIED: 'Authorization was cancelled at the provider.',
  CONNECTOR_OAUTH_UNAVAILABLE: 'The local authorization port is unavailable.',
  CONNECTOR_OAUTH_BUSY: 'Finish or cancel the current authorization first.',
  CONNECTOR_OAUTH_FAILED: 'Authorization failed. Check the OAuth app and callback URL.',
  CONNECTOR_LOGIN_NOT_FOUND: 'Start a new authorization on this Host.',
  CONNECTOR_NOT_CONFIGURED: 'Save the OAuth app before authorizing it.',
  CONNECTOR_IMPORT_FAILED: 'The provider could not verify the selected credential.',
  CONNECTOR_IMPORT_UNAVAILABLE: 'Import is available in the desktop app.',
  CONNECTOR_SCOPE_DENIED: 'The provider grant does not cover the configured repository or tenant.',
  CONNECTOR_VAULT_UNAVAILABLE: 'This Host has no secure credential store.',
  RESOURCE_UNAVAILABLE: 'The stored credential is unavailable.',
  CONFIG_REVISION_CONFLICT: 'The settings changed. Review the latest values before saving.',
  SOURCE_NOT_AUTHORIZED: 'Open these settings on the Host to continue.',
  MAILBOX_CONNECTION_FAILED: 'Check the mail server settings and credentials.',
  MAILBOX_IMAP_FAILED: 'IMAP failed. Check the incoming server and app password.',
  MAILBOX_SMTP_FAILED: 'SMTP failed. Check the outgoing server and app password.',
  MAILBOX_HOST_DENIED: 'Use a public mail server hostname.',
  MAILBOX_NOT_FOUND: 'The selected mailbox account is unavailable.',
  MAILBOX_RULE_NOT_FOUND: 'The selected mailbox rule is unavailable.',
  MAILBOX_BUSY: 'Wait for the current mailbox operation to finish.',
  MAILBOX_LIMIT: 'The mailbox settings limit has been reached.',
  MAILBOX_MESSAGE_STALE: 'Refresh the inbox before replying to this message.',
  MAILBOX_REPLY_UNKNOWN: 'Delivery could not be confirmed. Check Sent mail before starting another reply.',
  CREDENTIAL_WRITE_FAILED: 'The credential could not be saved.',
}

function failureMessage(failure) {
  return t(oauthStates[failure?.code] ?? 'Could not finish the request. Check the Host connection and try again.')
}

function Action({ label, action, disabled, submit = false, danger = false }) {
  return h('button', { type: submit ? 'submit' : 'button', className: `bt-soft${danger ? ' bt-bs-danger' : ''}`,
    disabled, onClick: action ? () => { void action() } : undefined }, t(label))
}

function Field({ label, hint, value, update, type = 'text', required, disabled, maxLength, autoComplete, min, max }) {
  return h(FieldRow, { label: t(label), hint: hint ? t(hint) : undefined,
    control: h('input', { className: 'bt-bs-input', type, value, required, disabled, maxLength, autoComplete, min, max,
      onChange: event => update(event.target.value) }) })
}

function selectControl(value, onChange, options, disabled, label) {
  return h(MenuSelect, { value, onChange, disabled, label,
    options: options.map(([id, text]) => ({ value: id, label: text })) })
}

function SourceConnectionControl({ provider, instanceId, call, run, locked, recheck, expectedRevision }) {
  const [status, setStatus] = useState(null)
  const [readFailed, setReadFailed] = useState(false)
  useEffect(() => {
    if (locked) return
    const controller = new AbortController()
    let pending = false
    const refresh = async () => {
      if (pending) return
      pending = true
      try {
        const value = await call(`${provider}-status`, { instanceId }, controller.signal)
        if (!controller.signal.aborted) { setStatus(value); setReadFailed(false) }
      } catch {
        if (!controller.signal.aborted) setReadFailed(true)
      } finally { pending = false }
    }
    void refresh()
    const timer = setInterval(() => { void refresh() }, 5000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [provider, instanceId, call, locked])
  if (readFailed) return h(InlineNotice, { tone: 'danger' }, t('Could not read source status.'))
  if (!status?.configured) return null
  const running = status.state === 'polling' || status.state === 'setup'
  const label = ({ polling: 'Receiving messages', setup: 'Connecting', stopped: 'Stopped', failed: 'Needs attention' })[status.state] ?? 'Idle'
  const toggle = () => run(async () => {
    await recheck({ provider, expectedRevision, sourceStatus: status })
    setStatus(await call(`${provider}-${running ? 'stop' : 'start'}`, { instanceId }))
  })
  return h(FieldRow, { label: t('Source status'), hint: status.lastError ? failureMessage({ code: status.lastError }) : null,
    control: h('div', { className: 'bt-ps-actions' }, h(StatusChip, { tone: running ? 'success' : status.lastError ? 'warn' : 'neutral' }, t(label)),
      h(Action, { label: running ? 'Stop source' : 'Start source', disabled: locked, action: toggle })) })
}

function OAuthForm({ item, disabled, save }) {
  const [clientId, setClientId] = useState(item.clientId ?? '')
  const [expectedRevision] = useState(item.revision)
  const [repositoryAccess, setRepositoryAccess] = useState(item.repositoryAccess ?? 'public')
  const changed = expectedRevision !== item.revision
  const form = useSettingsForm({ busy: disabled, valid: !changed, submit: () => {
    const clientSecret = takeSecret(form.ref.current.elements.namedItem('clientSecret'))
    return save({ expectedRevision, clientId, ...(clientSecret ? { clientSecret } : {}), ...(item.repository ? { repositoryAccess } : {}) })
  } })
  return h('form', { ...form, autoComplete: 'off', 'aria-label': t('{provider} OAuth app', { provider: connectorNames[item.provider] }) },
    h(Field, { label: 'OAuth client ID', value: clientId, update: setClientId, required: true, maxLength: 160, disabled }),
    h(SensitiveField, { label: t('OAuth client secret'), name: 'clientSecret', resetKey: item.revision,
      required: !item.hasClientSecret || item.clientId !== clientId,
      hint: item.hasClientSecret ? t('Leave blank to keep the saved secret.') : undefined, maxLength: 4096, disabled: disabled || changed }),
    item.repository ? h(FieldRow, { label: t('GitHub repository permissions'),
      hint: repositoryAccess === 'private' ? t('GitHub grants the OAuth app access to your private repositories. This Host uses the configured repository.') : null,
      control: selectControl(repositoryAccess, setRepositoryAccess, [['public', t('Public repositories')], ['private', t('Private repositories')]], disabled) }) : null,
    h(FieldRow, { label: t('Save OAuth settings'), control: h(Action, { label: 'Save', submit: true, disabled: disabled || changed }) }))
}

function OAuthApp({ provider, item, compact, canStore, canImport, readOnly, locked, login, run, invoke, reload, afterSave, setLogin,
  credentialImportBridge, call, instanceId, recheck, onOpenReceipts, editing, setEditor, initiallyOpen }) {
  const [batch, setBatch] = useState(null)
  const [selected, setSelected] = useState('')
  const preview = useRef(null)
  const live = useRef(false)
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
      if (preview.current) void credentialImportBridge?.cancel(preview.current).catch(() => {})
    }
  }, [credentialImportBridge])
  useLayoutEffect(() => {
    if (preview.current) {
      void credentialImportBridge?.cancel(preview.current).catch(() => {})
      preview.current = null
      setBatch(null)
    }
  }, [item.revision, readOnly, canImport])
  const trustedLink = login?.provider === provider && login.openUrl
    && /^http:\/\/127\.0\.0\.1:\d{1,5}\/superagent\/oauth\/open\/[\da-f-]{36}$/u.test(login.openUrl) ? login.openUrl : null
  const start = () => run(async () => setLogin(await invoke('connector-auth', { action: 'start', provider })))
  const cancel = () => run(async () => setLogin(await invoke('connector-auth', { action: 'cancel', provider, loginId: login.loginId })))
  const disconnect = () => run(async () => {
    await invoke('connector-auth', { action: 'disconnect', provider, commandId: crypto.randomUUID(), expectedRevision: item.revision })
    await afterSave(reload)
  }, 'Provider disconnected.')
  const save = fields => run(async () => {
    await invoke('connector-save', { provider, commandId: crypto.randomUUID(), ...fields })
    await afterSave(reload)
  }, 'OAuth app saved.')
  const pick = () => run(async () => {
    await recheck({ provider, importing: true, expectedRevision: item.revision })
    const choice = await credentialImportBridge.pick()
    if (choice.canceled) return
    if (!live.current) { if (choice.id) await credentialImportBridge.cancel(choice.id); return }
    if (choice.error) throw Object.assign(new Error(), { code: 'CONNECTOR_IMPORT_FAILED' })
    const entries = choice.preview.entries.filter(entry => entry.type === 'token')
    if (!entries.length) {
      await credentialImportBridge.cancel(choice.id)
      throw Object.assign(new Error(), { code: 'CONNECTOR_IMPORT_FAILED' })
    }
    preview.current = choice.id
    setBatch({ id: choice.id, entries })
    setSelected(entries[0].id)
  })
  const importSelected = () => run(async () => {
    const entry = batch.entries.find(value => value.id === selected)
    if (!entry) return
    try {
      await invoke('connector-import', { provider, commandId: crypto.randomUUID(), expectedRevision: item.revision,
        pendingId: batch.id, sourceRef: entry.sourceRef, credentialId: entry.id })
    } finally {
      preview.current = null
      setBatch(null)
      await credentialImportBridge.cancel(batch.id).catch(() => {})
    }
    await afterSave(reload)
  }, 'Credential authorized.')
  const closeImport = () => run(async () => { await credentialImportBridge.cancel(batch.id); preview.current = null; setBatch(null) })
  const authorizing = login?.state === 'pending'
  const disabled = locked || authorizing || readOnly
  const audience = provider === 'github' ? t('Configured repository participants') : t('Authorized Feishu conversations')

  const signingIn = authorizing && login.provider === provider
  const needsAttention = signingIn || item.state === 'expired' || item.state === 'credential-unavailable'
  const status = h(StatusChip, { tone: needsAttention ? 'warn' : item.state === 'authorized' ? 'success' : 'neutral' },
    t(signingIn ? 'Authorization pending' : connectorStates[item.state] ?? 'Unavailable'))
  const fields = h(SectionCard, { title: compact ? null : t(connectorNames[provider]) },
    compact ? null : h(FieldRow, { label: t('Connection status'), control: status }),
    h(ChannelAccess, { audience: item.sourceConfigured ? audience : t('No configured source'), readOnly: readOnly || !canStore,
      target: item.sourceConfigured ? { instanceId, channel: provider } : null, onOpenReceipts }),
    !readOnly && item.repository ? h(FieldRow, { label: t('GitHub source repository'), hint: item.repository,
      control: h(StatusChip, null, t(item.repositoryAccess === 'private' ? 'Private repository access' : 'Public repository access')) }) : null,
    item.sourceConfigured && !readOnly ? h(SourceConnectionControl, { provider, instanceId, call, run, locked, recheck,
      expectedRevision: item.revision }) : null,
    editing && canStore && !readOnly && item.redirectUri ? h(FieldRow, { label: t('OAuth callback URL'), hint: t('Register this URL with your OAuth app.'),
      control: h('code', null, item.redirectUri) }) : null,
    !readOnly ? h(FieldRow, { label: t('OAuth app'), hint: !editing && item.clientId,
      control: h('div', { className: 'bt-ps-actions' },
        h(Action, { label: editing ? 'Close' : 'Configure OAuth', disabled: disabled || !canStore,
          action: () => setEditor(editing ? null : provider) }),
        h(Action, { label: 'Authorize', action: start, disabled: disabled || editing || !canStore || !item.hasClientSecret }),
        item.authorization ? h(Action, { label: 'Disconnect', action: disconnect, disabled: disabled || !canStore, danger: true }) : null) }) : null,
    editing && canStore && !readOnly ? h(OAuthForm, { item, disabled, save }) : null,
    !readOnly && signingIn ? h(InlineNotice, { title: t('Authorization pending'), action: [
      trustedLink ? h('a', { href: trustedLink, 'data-sensitive': '', target: '_blank', rel: 'noreferrer', className: 'bt-soft', key: 'open' },
        t('Open provider authorization')) : null,
      h(Action, { key: 'cancel', label: 'Cancel', action: cancel, disabled: locked }),
    ] }, t('Complete authorization in the browser on this Host.')) : null,
    !readOnly ? h(FieldRow, { label: t('Import a credential'), hint: !canImport || !credentialImportBridge
      ? t('Import is available in the desktop app.') : undefined,
    control: h(Action, { label: 'Choose export', action: pick, disabled: disabled || editing || !!batch || !canImport || !credentialImportBridge }) }) : null,
    !readOnly && canImport && batch ? h(FieldRow, { label: t('Exported token'), control: h('div', { className: 'bt-ps-actions' },
      selectControl(selected, setSelected, batch.entries.map(entry => [entry.id, entry.label]), disabled, t('Exported token')),
      h(Action, { label: 'Verify and import', action: importSelected, disabled }),
      h(Action, { label: 'Cancel', action: closeImport, disabled })) }) : null)
  if (!compact) return fields
  return h('details', { className: 'bt-source-access', open: initiallyOpen || undefined },
    h('summary', null, h('span', null, t(sourceNames[provider]), status)), fields)
}

function draftAccount(account) {
  return { label: account?.label ?? '', email: account?.email ?? '', username: account?.username ?? '',
    incomingHost: account?.incoming?.host ?? '', incomingPort: String(account?.incoming?.port ?? 993),
    outgoingHost: account?.outgoing?.host ?? '', outgoingPort: String(account?.outgoing?.port ?? 465),
    security: account?.outgoing?.security ?? 'tls' }
}

function AccountForm({ account, address, run, invoke, reload, afterSave, close, disabled }) {
  const [draft, setDraft] = useState(() => draftAccount(account))
  const [expectedRevision] = useState(account?.revision ?? 0)
  const changed = expectedRevision !== (account?.revision ?? 0)
  const [confirm, setConfirm] = useState(false)
  const change = (name, value) => setDraft(current => ({ ...current, [name]: value }))
  const field = (name, label, extras = {}) => h(Field, { key: name, label, value: draft[name], update: value => change(name, value),
    disabled, required: true, ...extras })
  const save = () => run(async () => {
      const password = takeSecret(form.ref.current.elements.namedItem('password'))
      await invoke('mailbox-account', { action: 'save', commandId: crypto.randomUUID(), expectedRevision,
        ...(account ? { accountId: account.id } : {}), ...(password ? { password } : {}),
        account: { label: draft.label, email: address ?? draft.email, username: draft.username || address,
          incoming: { host: draft.incomingHost, port: Number(draft.incomingPort) },
          outgoing: { host: draft.outgoingHost, port: Number(draft.outgoingPort), security: draft.security } } })
      close(); await afterSave(reload)
    }, 'Mailbox settings saved.')
  const form = useSettingsForm({ submit: save, busy: disabled, valid: !changed })
  const remove = () => run(async () => {
    form.ref.current.elements.namedItem('password').value = ''
    await invoke('mailbox-account', { action: 'remove', accountId: account.id, commandId: crypto.randomUUID(), expectedRevision })
    close(); await afterSave(reload)
  }, 'Mailbox removed.')
  return h(SectionCard, { title: t(account ? 'Edit mailbox' : 'Add mailbox') },
    h('form', { ...form, autoComplete: 'off', 'aria-label': t(account ? 'Edit mailbox' : 'Add mailbox') },
      field('label', 'Mailbox name', { maxLength: 254 }), address === undefined ? field('email', 'Email address', { type: 'email', maxLength: 254 }) : null,
      field('username', 'Mail username', { maxLength: 254, required: !address, hint: address }), field('incomingHost', 'IMAP hostname', { maxLength: 253 }),
      field('incomingPort', 'IMAP over TLS port', { type: 'number', min: 1, max: 65535 }),
      field('outgoingHost', 'SMTP hostname', { maxLength: 253 }), field('outgoingPort', 'SMTP port', { type: 'number', min: 1, max: 65535 }),
      h(FieldRow, { label: t('SMTP security'), control: selectControl(draft.security, value => {
        change('security', value)
        if (draft.outgoingPort === '465' || draft.outgoingPort === '587') change('outgoingPort', value === 'tls' ? '465' : '587')
      }, [['tls', 'TLS'], ['starttls', 'STARTTLS']], disabled) }),
      h(SensitiveField, { label: t('Mail password'), name: 'password', resetKey: account?.revision, maxLength: 4096,
        disabled: disabled || changed, required: !account, hint: account ? t('Enter the password again when changing server settings.') : undefined }),
      h(FieldRow, { label: t('Mailbox settings'), control: h('div', { className: 'bt-ps-actions' },
        h(Action, { label: 'Save', submit: true, disabled: disabled || changed }), h(Action, { label: 'Cancel', action: close, disabled }),
        account ? h(Action, { label: confirm ? 'Confirm mailbox removal' : 'Remove mailbox', action: confirm ? remove : () => setConfirm(true),
          danger: true, disabled: disabled || changed }) : null) })))
}

function RuleForm({ rule, accountId, changeRule, editing, disabled, close }) {
  const [expectedRevision] = useState(rule?.revision ?? 0)
  const [label, setLabel] = useState(rule?.label ?? '')
  const [sender, setSender] = useState(rule?.sender ?? '')
  const [subjectContains, setSubject] = useState(rule?.subjectContains ?? '')
  const [enabled, setEnabled] = useState(rule?.enabled ?? true)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const form = useSettingsForm({ busy: disabled, valid: !!(sender.trim() || subjectContains.trim()),
    submit: () => changeRule(accountId, rule, expectedRevision, { label, sender, subjectContains, enabled }) })
  return h('form', { ...form, 'aria-label': t(editing ? 'Edit mailbox rule' : 'Add mailbox rule') },
  h(Field, { label: 'Rule name', value: label, update: setLabel, required: true, maxLength: 100, disabled }),
  h(Field, { label: 'Sender address', value: sender, update: setSender, type: 'email', maxLength: 254, disabled }),
  h(Field, { label: 'Subject contains', value: subjectContains, update: setSubject, maxLength: 200, disabled }),
  h(FieldRow, { label: t('Rule active'), control: h('input', { type: 'checkbox', checked: enabled,
    disabled, onChange: event => setEnabled(event.target.checked) }) }),
  h(FieldRow, { label: t('Rule settings'), control: h('div', { className: 'bt-ps-actions' },
    h(Action, { label: 'Save rule', submit: true, disabled: disabled || !(sender.trim() || subjectContains.trim()) }),
    h(Action, { label: 'Cancel', action: close, disabled }),
    editing ? h(Action, { label: confirmRemoval ? 'Confirm rule removal' : 'Remove rule',
      action: confirmRemoval ? () => changeRule(accountId, rule, expectedRevision) : () => setConfirmRemoval(true), disabled, danger: true }) : null) }))
}

function ReplyForm({ item, send, close, disabled }) {
  const [text, setText] = useState('')
  const [confirm, setConfirm] = useState(false)
  return h('form', { 'aria-label': t('Reply to message'), onSubmit: event => {
    event.preventDefault()
    if (confirm) void send(text)
    else setConfirm(true)
  } },
  h(FieldRow, { label: t('Reply recipient'), control: h('strong', null, item.replyTo) }),
  h(FieldRow, { label: t('Reply text'), layout: 'stack', control: h('textarea', { className: 'bt-bs-input', rows: 4,
    required: true, maxLength: 8000, value: text, disabled,
    onChange: event => { setText(event.target.value); setConfirm(false) } }) }),
  h(FieldRow, { label: t('Mail reply'), control: h('div', { className: 'bt-ps-actions' },
    h(Action, { label: confirm ? 'Confirm send reply' : 'Review reply', submit: true, disabled: disabled || !text.trim() }),
    h(Action, { label: 'Cancel', action: close, disabled })) }))
}

function MailboxSettings({ state, readOnly: pageReadOnly, invoke, run, locked, reload, instanceId, onOpenReceipts, afterSave, recheck, initialAccount }) {
  const [pending, setPending] = useState(null)
  const [sending, setSending] = useState([])
  const [selected, setSelected] = useState(initialAccount)
  const [editor, setEditor] = useState(null)
  const [rules, setRules] = useState(null)
  const [ruleEditor, setRuleEditor] = useState(null)
  const [messages, setMessages] = useState(null)
  const [reply, setReply] = useState(null)
  const account = state.items.find(item => item.id === selected) ?? (initialAccount && selected === initialAccount ? null : state.items[0])
  const readOnly = Boolean(pageReadOnly || state.readOnly || !state.canStoreCredentials)
  const refreshRules = async accountId => {
    const next = await invoke('mailbox-rule', { action: 'list', accountId })
    setSending(next.sending ?? [])
    setRules(next.items)
    return next.items
  }

  useLayoutEffect(() => {
    const controller = new AbortController()
    setRules(null); setSending([]); setMessages(null); setReply(null); setRuleEditor(null)
    if (account?.id) void invoke('mailbox-rule', { action: 'list', accountId: account.id }, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setRules(result.items); setSending(result.sending ?? []) } })
      .catch(() => { if (!controller.signal.aborted) setRules(false) })
    return () => controller.abort()
  }, [account?.id, account?.revision, readOnly])

  useEffect(() => {
    if (readOnly || !pending || locked) return
    const controller = new AbortController()
    let checking = false
    const timer = setInterval(async () => {
      if (checking) return
      checking = true
      try {
        const result = await invoke('mailbox-account', { action: 'google-status', loginId: pending.loginId }, controller.signal)
        if (controller.signal.aborted || result.state === 'pending') return
        setPending(null)
        void run(async () => {
          if (result.state !== 'authorized') throw Object.assign(new Error(), { code: 'CONNECTOR_OAUTH_FAILED' })
          await reload()
        }, 'Provider authorized.')
      } catch (failure) {
        if (!controller.signal.aborted) { setPending(null); void run(() => Promise.reject(failure)) }
      } finally { checking = false }
    }, 1200)
    return () => { clearInterval(timer); controller.abort() }
  }, [readOnly, pending, locked])

  const add = async ({ address, google, password, provider, commandId }) => {
    if (google) {
      const current = state.items.find(item => item.email?.toLowerCase() === address.toLowerCase())
      const login = await invoke('mailbox-account', { action: 'google', email: address, expectedRevision: current?.revision ?? 0,
        ...(current ? { accountId: current.id } : {}) })
      if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/superagent\/oauth\/open\/[\da-f-]{36}$/u.test(login.openUrl)) throw settingsConflict()
      setPending({ ...login, address })
      return login
    }
    const saved = await invoke('mailbox-account', { action: 'save', commandId, expectedRevision: 0, account: { email: address, provider }, password })
    setSelected(saved.id)
    await reload()
    return saved
  }
  const toggle = () => run(async () => {
    await invoke('mailbox-account', { action: account.disabled ? 'enable' : 'disable', accountId: account.id,
      expectedRevision: account.revision, commandId: crypto.randomUUID() })
    setEditor(null)
    await reload()
  })
  const revoke = (rule, recipient) => async () => {
    await invoke('mailbox-rule', { action: 'revoke', accountId: account.id, ruleId: rule.id, expectedRevision: rule.revision,
      ...(recipient ? { recipient } : {}) })
    await refreshRules(account.id)
  }
  const check = () => run(async () => {
    await invoke('mailbox-account', { action: 'check', accountId: account.id })
  }, account?.auth === 'google' ? 'Gmail connected.' : 'IMAP and SMTP connected.')
  const read = () => run(async () => {
    setReply(null)
    setMessages((await invoke('mailbox-reply', { action: 'inbox', accountId: account.id })).items)
  })
  const changeRule = (accountId, rule, expectedRevision, draft) => run(async () => {
    await recheck({ accountId, expectedRevision: account.revision })
    if (rule && (await refreshRules(accountId)).find(item => item.id === rule.id)?.revision !== expectedRevision) throw settingsConflict()
    await invoke('mailbox-rule', { action: draft ? 'save' : 'remove', accountId, commandId: crypto.randomUUID(), expectedRevision,
      ...(rule ? { ruleId: rule.id } : {}), ...(draft ? { rule: draft } : {}) })
    setRuleEditor(null); setMessages(null); setReply(null); setRules(null)
    try { await refreshRules(accountId) }
    catch { setRules('saved') }
  }, draft ? 'Mailbox rule saved.' : 'Mailbox rule removed.')
  const send = text => run(async () => {
    try {
      await invoke('mailbox-reply', { action: 'send', accountId: account.id, messageKey: reply.key, commandId: crypto.randomUUID(), text })
    } catch (error) {
      if (error?.code !== 'MAILBOX_REPLY_UNKNOWN' && error?.code !== 'MAILBOX_MESSAGE_STALE') throw error
      setMessages(null); setReply(null)
      throw error
    }
    setMessages(current => current.map(item => item.key === reply.key ? { ...item, canReply: false } : item))
    setReply(null)
  }, 'Reply sent.')

  return h('div', { className: 'bt-ps-content' },
    h(SectionCard, { title: t('Mailbox accounts') },
      account ? h(FieldRow, { label: t('Mailbox account'),
        control: selectControl(account.id, id => {
          setSelected(id); setEditor(null); setReply(null); setRules(null); setMessages(null); setRuleEditor(null)
        }, state.items.map(item => [item.id, item.email && !readOnly ? `${item.label} · ${item.email}` : item.label]), locked) })
        : selected && selected === initialAccount ? h(InlineNotice, { tone: 'warn' }, t('The selected mailbox account is unavailable.'))
          : h(EmptyState, { title: t('No mailbox accounts'), detail: t('Add an account with TLS-enabled IMAP and SMTP servers.') }),
      account ? h(ChannelAccess, { audience: t('Selected mailbox and reply recipient'), readOnly, onOpenReceipts,
        target: { instanceId, channel: 'mailbox', accountId: account.id } }) : null,
      !readOnly ? h(FieldRow, { label: t('Manage mailboxes'), control: h('div', { className: 'bt-ps-actions' },
        h(Action, { label: 'Add mailbox', action: () => setEditor('new'), disabled: locked || !!pending || !state.canStoreCredentials }),
        account ? h(Action, { label: 'Edit mailbox', action: () => setEditor(account.id), disabled: locked || !state.canStoreCredentials }) : null,
        account ? h(Action, { label: account.disabled ? 'Enable mailbox' : 'Disable mailbox', action: toggle, disabled: locked }) : null,
        account && !account.disabled ? h(Action, { label: 'Check connection', action: check, disabled: locked || !state.canStoreCredentials }) : null) }) : null),
    pending && !readOnly ? h(MailPending, { pending, cancel: () => run(async () => {
      const result = await invoke('mailbox-account', { action: 'google-cancel', loginId: pending.loginId })
      if (result.state !== 'pending') setPending(null)
    }) }) : null,
    editor === 'new' && !readOnly ? h(MailForm, { mail: state, disabled: locked, onClose: () => setEditor(null),
      actions: { mailAccountAdd: add, failureMessage,
        cancel: commandId => run(() => invoke('mailbox-account', { action: 'cancel', commandId })) },
      custom: address => h(AccountForm, { address, run, invoke, reload, afterSave, close: () => setEditor(null), disabled: locked }) }) : null,
    editor && !readOnly && editor === account?.id ? h(AccountForm, { key: editor, account, run, invoke,
      reload, afterSave, close: () => setEditor(null), disabled: locked }) : null,
    !readOnly && account ? sending.map(rule => h(MailRules, { key: rule.id, mail: { ...rule, noDraftFor: rule.direct ? [rule.id] : [] },
      actions: { mailRuleSet: patch => revoke(rule, patch.removeRecipient) }, run, readOnly: locked })) : null,
    account ? h(SectionCard, { title: t('Mailbox rules'), description: t('Rules label incoming messages by sender or subject.') },
      rules === 'saved' ? h(InlineNotice, { tone: 'warn', action: h(Action, { label: 'Refresh', action: () => run(() => refreshRules(account.id)), disabled: locked }) },
        t('Saved. Refresh to see the latest values.'))
        : rules === false ? h(InlineNotice, { tone: 'danger', action: h(Action, { label: 'Retry', action: () => run(() => refreshRules(account.id)), disabled: locked }) },
        t('Could not read mailbox rules.')) : rules === null ? h('p', { role: 'status' }, t('Loading mailbox rules…'))
          : rules.length ? rules.map(rule => h(FieldRow, { key: rule.id, label: rule.label, hint: readOnly ? null : [rule.sender, rule.subjectContains].filter(Boolean).join(' · '),
            control: h('div', { className: 'bt-ps-actions' }, h(StatusChip, { tone: rule.enabled ? 'success' : 'neutral' },
              t(rule.enabled ? 'Enabled' : 'Disabled')), !readOnly ? h(Action, { label: 'Edit rule', action: () => setRuleEditor(rule.id), disabled: locked }) : null) }))
            : h(EmptyState, { title: t('No mailbox rules') }),
      !readOnly && Array.isArray(rules) && (ruleEditor === 'new' || rules.some(row => row.id === ruleEditor)) ? h(RuleForm, { key: ruleEditor, rule: rules.find(rule => rule.id === ruleEditor),
        editing: ruleEditor !== 'new', accountId: account.id, changeRule, disabled: locked, close: () => setRuleEditor(null) })
        : !readOnly && Array.isArray(rules) ? h(Action, { label: 'Add mailbox rule', action: () => setRuleEditor('new'), disabled: locked }) : null) : null,
    account && !account.disabled && !readOnly ? h(SectionCard, { title: t('Inbox') },
      h(FieldRow, { label: t('Latest messages'), control: h(Action, { label: 'Refresh inbox', action: read, disabled: locked }) }),
      messages === null ? null : messages.length ? messages.map(item => h('div', { key: item.key },
        h(FieldRow, { label: item.subject || t('No subject'), hint: [item.from, item.receivedAt ? new Date(item.receivedAt).toLocaleString() : null].filter(Boolean).join(' · '),
          control: h('div', { className: 'bt-ps-actions' }, ...item.rules.map((rule, index) => h(StatusChip, { key: `${index}:${rule}` }, rule)),
            item.canReply ? h(Action, { label: 'Reply', action: () => setReply(item), disabled: locked }) : null) }),
        item.preview ? h('p', { className: 'bt-ps-description' }, item.preview) : null,
        reply?.key === item.key ? h(ReplyForm, { item, send, disabled: locked, close: () => setReply(null) }) : null))
        : h(EmptyState, { title: t('No messages in the inbox') })) : null)
}

function ConnectorContent({ instanceId, call, readOnly, onOpenReceipts,
  credentialImportBridge = globalThis.dsSuperagentApp?.browser?.credentialImport, initialSection = 'connectors',
  initialService, initialProvider, initialAccount, addCustom, onBack }) {
  const workspace = useContext(SettingsSectionContext)
  const [section, setSection] = useState(initialSection)
  const [editor, setEditor] = useState(null)
  const [registry, setRegistry] = useState(null)
  const [mailboxes, setMailboxes] = useState(null)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [refreshPending, setRefreshPending] = useState(false)
  const refreshFailed = useRef(false)
  const [locked, setLocked] = useState(false)
  const [login, setLogin] = useState(null)
  const pending = useRef(false)
  const readGeneration = useRef(0)
  const acceptRegistry = value => {
    setRegistry(value)
    setLogin(!readOnly && !value.readOnly && value.canStoreCredentials && value.login?.provider ? value.login : null)
  }
  const loadRegistry = async signal => {
    const generation = ++readGeneration.current
    const value = await call('connector-registry', {}, signal)
    if (signal?.aborted) return
    if (generation !== readGeneration.current) return
    acceptRegistry(value)
    return value
  }
  const loadMailboxes = async signal => {
    const generation = ++readGeneration.current
    const value = await call('mailbox-account', { action: 'list' }, signal)
    if (!signal?.aborted && generation === readGeneration.current) setMailboxes(value)
    return value
  }

  const recheck = async ({ provider, accountId, expectedRevision, importing, sourceStatus } = {}) => {
    if (provider) {
      const value = await loadRegistry()
      if (!value) throw settingsConflict()
      if (value.readOnly || !value.canStoreCredentials || importing && !value.canImport) {
        throw Object.assign(new Error(), { code: 'SOURCE_NOT_AUTHORIZED' })
      }
      const item = value.items?.find(candidate => candidate.provider === provider)
      if (!item || item.revision !== expectedRevision) throw settingsConflict()
      if (sourceStatus) {
        const latestStatus = await call(`${provider}-status`)
        if (!item.sourceConfigured || !latestStatus.configured || latestStatus.state !== sourceStatus.state
          || latestStatus.sourceInstanceId !== sourceStatus.sourceInstanceId || latestStatus.resourceId !== sourceStatus.resourceId) throw settingsConflict()
      }
      return
    }
    const value = await loadMailboxes()
    if (value.readOnly || !value.canStoreCredentials) throw Object.assign(new Error(), { code: 'SOURCE_NOT_AUTHORIZED' })
    const item = accountId ? value.items?.find(candidate => candidate.id === accountId) : null
    if (accountId ? !item || item.revision !== expectedRevision : expectedRevision !== 0) throw settingsConflict()
  }

  const invoke = async (endpoint, fields = {}, signal) => {
    if (endpoint === 'mailbox-account' && ['google-status', 'google-cancel', 'cancel'].includes(fields.action)) return call(endpoint, fields, signal)
    if (fields.provider) {
      const displayed = registry.items.find(item => item.provider === fields.provider)
      await recheck({ provider: fields.provider, expectedRevision: fields.expectedRevision ?? displayed?.revision,
        importing: endpoint === 'connector-import' })
    } else if (endpoint === 'mailbox-account' || endpoint === 'mailbox-reply') {
      const displayed = mailboxes.items.find(item => item.id === fields.accountId)
      await recheck({ accountId: fields.accountId, expectedRevision: fields.expectedRevision ?? displayed?.revision })
    }
    return call(endpoint, fields, signal)
  }

  const afterSave = async reload => {
    setRefreshPending(false)
    refreshFailed.current = false
    if (section === 'connectors') { setRegistry(null); setEditor(null); setLogin(null) }
    else setMailboxes(null)
    try {
      return await reload()
    } catch {
      refreshFailed.current = true
      setRefreshPending(true)
      setNotice(t('Saved. Refresh to see the latest values.'))
      return null
    }
  }

  useEffect(() => {
    if (!instanceId) return undefined
    const controller = new AbortController()
    const load = section === 'connectors' ? loadRegistry : loadMailboxes
    void load(controller.signal).catch(failure => { if (!controller.signal.aborted) setError(failureMessage(failure)) })
    return () => controller.abort()
  }, [instanceId, call, section])

  useEffect(() => {
    if (section !== 'connectors' || readOnly || locked || login?.state !== 'pending') return undefined
    const controller = new AbortController()
    let checking = false
    const check = async () => {
      if (pending.current || checking) return
      checking = true
      const generation = readGeneration.current
      try {
        const next = await call('connector-auth', { action: 'status', provider: login.provider, loginId: login.loginId }, controller.signal)
        if (controller.signal.aborted || generation !== readGeneration.current || next.loginId !== login.loginId || next.state === 'pending') return
        if (next.state === 'authorized') {
          setLogin(null)
          await run(() => afterSave(loadRegistry), 'Provider authorized.')
          return
        } else if (next.state === 'failed') setError(failureMessage({ code: next.error }))
        else if (next.state === 'expired') setError(t('Authorization expired. Start again.'))
        setLogin(next)
      } catch (failure) {
        if (controller.signal.aborted || generation !== readGeneration.current) return
        setError(failureMessage(failure))
        if (failure?.code === 'CONNECTOR_LOGIN_NOT_FOUND' || Date.now() >= login.expiresAt) setLogin(null)
      } finally { checking = false }
    }
    const timer = setInterval(() => { void check() }, 1200)
    return () => { controller.abort(); clearInterval(timer) }
  }, [call, section, readOnly, locked, login?.loginId, login?.state])

  const run = async (operation, success) => {
    if (pending.current) return false
    pending.current = true
    readGeneration.current++
    refreshFailed.current = false
    setRefreshPending(false)
    setLocked(true); setError(null); setNotice(null)
    try {
      await operation()
      if (success && !refreshFailed.current) setNotice(t(success))
      return true
    } catch (failure) { setError(failureMessage(failure)) }
    finally { pending.current = false; setLocked(false) }
    return false
  }
  const leaveEditor = change => {
    if (workspace?.requestLeave) return workspace.requestLeave(change)
    change()
  }
  const switchTo = next => {
    if (section === next) return
    leaveEditor(() => {
      readGeneration.current++
      setError(null); setNotice(null); setRefreshPending(false); setLogin(null); setEditor(null)
      setMailboxes(null); setRegistry(null); setSection(next)
    })
  }
  const current = section === 'connectors' ? registry : mailboxes
  const hasFrames = typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function'
  const group = hasFrames ? { value: section, className: 'bt-connector-sections', label: t('Connection settings') }
    : { role: 'group', className: 'bt-seg bt-connector-sections', 'aria-label': t('Connection settings') }
  return h('div', { className: 'bt-ps-content' },
    h(hasFrames ? Segmented : 'div', group,
      h('button', { type: 'button', 'aria-pressed': section === 'connectors', disabled: locked,
        onClick: () => switchTo('connectors') }, t('Connectors')),
      h('button', { type: 'button', 'data-settings-target': 'mailbox', 'aria-pressed': section === 'mailboxes', disabled: locked,
        onClick: () => switchTo('mailboxes') }, t('Mailbox'))),
    error ? h(InlineNotice, { tone: 'danger', action: !current ? h(Action, { label: 'Retry', disabled: locked,
      action: () => run(() => (section === 'connectors' ? loadRegistry() : loadMailboxes())) }) : null }, error) : null,
    notice ? h(InlineNotice, { tone: 'success' }, notice) : null,
    refreshPending ? h(Action, { label: 'Refresh', disabled: locked, action: () => run(async () => {
      await (section === 'connectors' ? loadRegistry() : loadMailboxes())
      refreshFailed.current = false
      setRefreshPending(false)
      setNotice(null)
    }) }) : null,
    !error && !current && !refreshPending ? h('p', { role: 'status' }, t('Loading connection settings…')) : null,
    current && !current.canStoreCredentials ? h(InlineNotice, { tone: 'warn' }, t(readOnly || current.readOnly
      ? 'Open these settings on the Host to continue.' : 'This Host has no secure credential store.')) : null,
    section === 'connectors' && registry?.items?.length ? h('div', { className: registry.catalog ? 'bt-source-list' : 'bt-ps-content' },
      registry.items.map(item => h(OAuthApp, { key: item.provider, provider: item.provider,
        item, compact: Boolean(registry.catalog), canStore: registry.canStoreCredentials, canImport: registry.canImport,
        readOnly: readOnly || registry.readOnly, locked, login, run, invoke, call, instanceId, recheck, onOpenReceipts,
        editing: editor === item.provider, initiallyOpen: initialProvider === item.provider,
        setEditor: next => leaveEditor(() => setEditor(next)),
        reload: loadRegistry, afterSave, setLogin, credentialImportBridge }))) : null,
    section === 'connectors' && registry?.catalog ? h(ServiceCatalog, { catalog: registry.catalog, call,
      readOnly: readOnly || registry.readOnly || locked, reload: loadRegistry, openMail: () => switchTo('mailboxes'), initialService, addCustom,
      onBack }) : null,
    section === 'mailboxes' && mailboxes ? h(MailboxSettings, { state: mailboxes, readOnly, invoke, run, locked, reload: loadMailboxes,
      afterSave, instanceId, onOpenReceipts, recheck, initialAccount }) : null)
}

export function ConnectorSettings({ binding, call, remote, readOnly, scope, onRevoked, onOpenReceipts,
  section = 'connectors', credentialImportBridge = globalThis.dsSuperagentApp?.browser?.credentialImport,
  initialService, initialProvider, initialAccount, addCustom, onBack }) {
  if (scope && (scope.role !== 'main' || Object.hasOwn(scope, 'workItemId'))) return h('p', { role: 'alert' }, t('Access denied.'))
  return h(ConnectorPage, { binding, call, remote, readOnly, onRevoked, onOpenReceipts, component: ConnectorContent,
    initialSection: section, credentialImportBridge, initialService, initialProvider, initialAccount, addCustom, onBack })
}

export { ConnectorSettings as ProductConnectorSettings }
