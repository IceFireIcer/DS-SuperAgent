// Adapted from DS Bot v0.4.14 connectors.js and ui/deep-view-blocks.js (Apache-2.0). See NOTICE.
import { createElement as h, useEffect, useRef, useState } from 'react'
import { hostText, language, t } from './i18n.js'
import { openPage, reserveWindow } from './open-window.js'
import { Segmented, useLinger } from './motion.js'
import { CheckIcon, ChevronDownIcon } from './icons.js'
import { ConnectorMark } from './connectors.js'
import { takeSecret } from './connector-settings-access.js'
import { MaskedInput } from './chat-secrets.js'
import { DeepView, DeepViewActions, useCardAction } from './deep-view-card.js'

export function clientFacts() {
  return {
    surface: globalThis.dsSuperagentApp ? 'DS SuperAgent Desktop' : 'DS SuperAgent Web',
    language: language(),
    userAgent: navigator.userAgent,
  }
}
const isImeComposing = event => Boolean(
  event?.isComposing || event?.nativeEvent?.isComposing || event?.keyCode === 229 || event?.nativeEvent?.keyCode === 229,
)

// Where each mail provider's authorization code or app password comes from.
const NETEASE_STEPS = [
  'Sign in at {host} and open Settings → POP3/SMTP/IMAP.',
  'Turn on IMAP/SMTP and send the text message it asks for.',
  'Paste the 16-character code below. It is shown only once.',
]
const NETEASE_HELP = 'https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b66796d3b'
const MAIL_GUIDES = {
  qq: {
    host: 'mail.qq.com',
    open: 'https://mail.qq.com',
    help: 'https://help.mail.qq.com/detail/106/985',
    label: 'Authorization code',
    steps: [
      'Sign in at mail.qq.com, click your avatar at the top right, and open Settings → Account and Security → Security Settings.',
      'Turn on the POP3/IMAP/SMTP service, then click Generate authorization code and verify yourself.',
      'Paste the 16-letter code below. Changing your QQ password cancels it.',
    ],
  },
  '163': { host: 'mail.163.com', open: 'https://mail.163.com', help: NETEASE_HELP, label: 'Authorization code', steps: NETEASE_STEPS },
  '126': { host: 'mail.126.com', open: 'https://mail.126.com', help: NETEASE_HELP, label: 'Authorization code', steps: NETEASE_STEPS },
  gmail: {
    host: 'myaccount.google.com',
    open: 'https://myaccount.google.com/apppasswords',
    help: 'https://support.google.com/accounts/answer/185833',
    label: 'App password',
    steps: [
      'Turn on 2-Step Verification for your Google Account.',
      'Open App passwords, create one, and paste the 16-character password below.',
      'Work and school accounts cannot use app passwords.',
    ],
  },
  icloud: {
    host: 'account.apple.com',
    open: 'https://account.apple.com',
    help: 'https://support.apple.com/102654',
    label: 'App password',
    steps: [
      'Your Apple Account needs two-factor authentication.',
      'Sign in at account.apple.com and open Sign-In and Security → App-Specific Passwords.',
      'Generate a password and paste it below.',
    ],
  },
}

// A Google sign-in the host started; its page opened with the click.
export function MailPending({ pending, cancel }) {
  return h('div', { className: 'bt-connector', 'data-state': 'connecting' },
    h('div', { className: 'bt-connector-head' },
      h('span', { className: 'bt-connector-mark' }, h(ConnectorMark, { connector: { id: 'mail-gmail', name: 'Google' } })),
      h('span', { className: 'bt-connector-text' },
        h('span', { className: 'bt-connector-name' }, pending.address ?? 'Gmail'),
        h('span', { className: 'bt-connector-status' }, t('Finish signing in in your browser.'))),
      h('span', { className: 'bt-connector-actions' },
        h('button', { type: 'button', className: 'bt-connector-link', onClick: () => openPage(pending.openUrl) }, t('Open again')),
        h('button', { type: 'button', className: 'bt-soft', onClick: cancel }, t('Cancel')))))
}

export function MailRules({ mail, actions, run, readOnly = false }) {
  const allowed = mail?.allowedRecipients ?? []
  const direct = mail?.noDraftFor ?? []
  if (allowed.length === 0 && direct.length === 0) return null
  const rule = (key, name, kind, onRemove) => h('div', { key, className: 'bt-mail-rule' },
    h('span', { className: 'bt-connector-text' },
      h('span', { className: 'bt-mail-rule-name' }, name),
      h('span', { className: 'bt-connector-status' }, kind)),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: readOnly, onClick: () => { if (!readOnly) onRemove() } }, t('Remove')))
  return h('div', { className: 'bt-connector bt-mail-rules', 'data-state': 'ready' },
    h('div', { className: 'bt-mail-rules-title' }, t('Sending rules')),
    allowed.map(addr => rule(`r:${addr}`, addr, t('Allow recipient'), () => void run(actions.mailRuleSet({ removeRecipient: addr })))),
    direct.map(botId => rule(`b:${botId}`, mail.scope, t('Send directly in this scope'), () => void run(actions.mailRuleSet({ botId, noDraft: false })))))
}

const PROVIDERS = [['qq', 'QQ'], ['163', '163'], ['126', '126'], ['gmail', 'Gmail'], ['icloud', 'iCloud'], ['other', 'Other']]
const guessProvider = (address) => {
  const domain = address.split('@')[1]?.toLowerCase() ?? ''
  if (['qq.com', 'foxmail.com'].includes(domain)) return 'qq'
  if (['163.com', '126.com'].includes(domain)) return domain.slice(0, 3)
  if (['gmail.com', 'googlemail.com'].includes(domain)) return 'gmail'
  if (['icloud.com', 'me.com', 'mac.com'].includes(domain)) return 'icloud'
  return ''
}

// The host's Gmail verification failures, by code. Copied diagnostics carry the code
// and the client facts only, never the address, the password or the host's text.
const GMAIL_FAILURES = {
  'bot/mail-gmail-timeout': 'Gmail did not answer within 20 seconds. Check that your network or proxy can reach Gmail, then try again.',
  'bot/mail-gmail-network': 'Could not reach Gmail. Check your network, firewall, or proxy, then try again.',
  'bot/mail-gmail-tls': 'Could not open a secure connection to Gmail. Check your network or proxy settings, then try again.',
  'bot/mail-gmail-auth': 'Gmail refused the sign-in. Check your app password, then try again.',
  'bot/mail-gmail-signin': 'Gmail needs a browser sign-in. Sign in to Google in your browser, complete any security checks, then try Add again.',
  'bot/mail-gmail-verification': 'Could not verify Gmail. Try again, or copy the diagnostics for support.',
}

export function mailDiagnostics(code, provider) {
  const facts = clientFacts()
  return [
    'DS SuperAgent mailbox add diagnostics',
    `Code: ${code}`,
    `Provider: ${provider}`,
    `Surface: ${facts.surface}`,
    `Language: ${facts.language}`,
    `User agent: ${facts.userAgent}`,
    `Time: ${new Date().toISOString()}`,
  ].join('\n')
}

export function MailForm({ mail, actions, onClose, custom, disabled }) {
  const [fields, setFields] = useState({ address: '', provider: '' })
  const password = useRef(null)
  const pending = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [copies, setCopies] = useState(0)
  const busyRef = useRef(false)
  const set = (key, value) => setFields(current => ({ ...current, [key]: value }))
  const chosen = fields.provider || guessProvider(fields.address) || (fields.address.includes('@') ? 'other' : 'qq')
  const guide = MAIL_GUIDES[chosen]
  const google = chosen === 'gmail' && mail?.google === true
  const go = (task, done) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    setCopies(0)
    void Promise.resolve().then(task).then(done, (failure) => {
      const code = typeof failure?.code === 'string' ? failure.code : undefined
      setError({ message: actions.failureMessage(failure), code, provider: chosen })
    }).finally(() => { busyRef.current = false; setBusy(false) })
  }
  const gmailFailure = error && Object.hasOwn(GMAIL_FAILURES, error.code ?? '') ? GMAIL_FAILURES[error.code] : null
  const copyDiagnostics = () => {
    void navigator.clipboard?.writeText(mailDiagnostics(error.code, error.provider)).then(() => setCopies(n => n + 1), () => {})
  }
  const add = () => {
    if (!fields.address.includes('@') || busyRef.current || !password.current?.value) return
    const value = takeSecret(password.current)
    pending.current = crypto.randomUUID()
    go(() => actions.mailAccountAdd({ address: fields.address.trim(), password: value, provider: chosen,
      commandId: pending.current }), onClose)
  }
  const signInWithGoogle = () => {
    const win = reserveWindow()
    go(() => actions.mailAccountAdd({ address: fields.address.trim(), google: true }).catch((failure) => { win.close(); throw failure }), (view) => {
      const url = view?.openUrl
      if (url && /^http:\/\/127\.0\.0\.1:\d{1,5}\/superagent\/oauth\/open\/[\da-f-]{36}$/u.test(url)) win.go(url)
      else win.close()
      onClose()
    })
  }
  const input = (key, label, extra = {}) => h('input', { className: 'bt-bs-input', 'aria-label': label, placeholder: label, value: fields[key], autoComplete: 'off', spellCheck: false, disabled: disabled || busy, onChange: e => set(key, e.target.value), ...extra })
  return h('div', { className: 'bt-connector-form bt-mail-form', role: 'group', 'aria-label': t('Add mailbox') },
    h(Segmented, { label: t('Provider'), value: chosen, className: 'bt-mail-seg' },
      PROVIDERS.map(([id, label]) => h('button', { key: id, type: 'button', 'aria-pressed': chosen === id, disabled: disabled || busy, onClick: () => { if (password.current) password.current.value = ''; set('provider', id) } }, id === 'other' ? t(label) : label))),
    guide ? h('div', { className: 'bt-mail-guide' },
      h('ol', null, guide.steps.map(step => h('li', { key: step }, t(step, { host: guide.host })))),
      h('div', { className: 'bt-mail-links' },
        h('button', { type: 'button', className: 'bt-connector-link', onClick: () => openPage(guide.open) }, t('Open {host}', { host: guide.host })),
        h('button', { type: 'button', className: 'bt-connector-link', onClick: () => openPage(guide.help) }, t('Official help')))) : null,
    input('address', t('Email address'), { type: 'email', maxLength: 254 }),
    chosen === 'other' ? custom(fields.address) : h('label', { className: 'bt-q-field bt-secret-field' },
      h('input', { type: 'password', className: 'bt-secret-input', ref: password, autoComplete: 'new-password', maxLength: 4096,
        placeholder: t(guide?.label ?? 'Password or app password'), 'aria-label': t(guide?.label ?? 'Password or app password'),
        disabled: disabled || busy, 'data-sensitive': '', onKeyDown: event => { if (event.key === 'Enter' && !isImeComposing(event)) add() } })),
    busy && chosen === 'gmail' ? h('div', { className: 'bt-set-hint', role: 'status' }, t('Checking Gmail. This can take up to 20 seconds.')) : null,
    error ? h('div', { className: 'bt-mail-error', role: 'alert' }, gmailFailure ? t(gmailFailure) : hostText(error.message)) : null,
    gmailFailure ? h('div', { className: 'bt-mail-links' },
      h('button', { type: 'button', className: 'bt-connector-link', onClick: copyDiagnostics }, t('Copy diagnostics')),
      h('span', { className: 'bt-connector-copied', role: 'status' },
        copies > 0 ? h('span', { key: copies, className: 'bt-connector-copied-text' }, h(CheckIcon), t('Copied to clipboard')) : null)) : null,
    chosen === 'other' ? null : h('div', { className: 'bt-secret-row-actions' },
      google ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: disabled || busy, onClick: signInWithGoogle }, t('Sign in with Google')) : null,
      h('span', { className: 'bt-set-hint' }),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: disabled || busy && !pending.current, onClick: () => busy ? actions.cancel(pending.current) : onClose() }, t('Cancel')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm bt-send', disabled: disabled || busy || !fields.address.includes('@'), onClick: add }, busy ? t('Verifying…') : t('Add'))))
}

const MailIcon = () => h('svg', { width: 14, height: 14, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
  h('rect', { x: 2.5, y: 4.5, width: 15, height: 11, rx: 2 }),
  h('path', { d: 'M3 5.5l7 5 7-5' }))
const humanSize = bytes => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`

const RULE_LABELS = {
  'allow-recipient': 'Allow recipient',
  'require-approval': 'Needs approval',
  'no-draft': 'Send directly in this scope',
}

function MailApprovalMenu({ rule, onPick, actions, disabled = false }) {
  const [open, setOpen] = useState(false)
  const [shown, leaving] = useLinger(open, 120)
  const root = useRef(null)
  useEffect(() => {
    if (!open) return
    const escape = event => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); root.current?.querySelector('button')?.focus() } }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [open])
  useEffect(() => {
    if (!open) return undefined
    const away = (event) => { if (!root.current?.contains(event.target)) setOpen(false) }
    document.addEventListener('pointerdown', away, true)
    return () => { document.removeEventListener('pointerdown', away, true) }
  }, [open])
  const choose = (mode) => {
    setOpen(false)
    root.current?.querySelector('button')?.focus()
    onPick(mode)
  }
  return h('div', { ref: root, className: 'bt-mail-rule-wrap' },
    h('button', {
      type: 'button', className: 'bt-mail-rule-btn', disabled,
      'aria-haspopup': 'menu', 'aria-expanded': open,
      onClick: () => setOpen(v => !v),
    }, t(RULE_LABELS[rule] ?? 'Needs approval'), h(ChevronDownIcon)),
    shown ? h('div', { className: 'bt-menu bt-menu-up bt-mail-rule-menu', role: 'menu',
      inert: leaving, 'data-leaving': leaving || undefined },
      ['allow-recipient', 'require-approval', 'no-draft'].map(mode => h('button', {
        key: mode, type: 'button', role: 'menuitemradio', 'aria-checked': rule === mode,
        onClick: () => choose(mode),
      }, h('span', { className: 'bt-mail-rule-item-text' }, t(RULE_LABELS[mode])), rule === mode ? h(CheckIcon) : null)),
      h('div', { className: 'bt-menu-sep', role: 'separator' }),
      h('button', {
        type: 'button', role: 'menuitem',
        onClick: () => { setOpen(false); actions.openConnectors?.() },
      }, h('span', { className: 'bt-mail-rule-item-text' }, t('Manage rules')))) : null)
}
function DeepViewFields({ fields = [], busy = false, onSubmit = null, dense = false, className = '' }) {
  const visible = Array.isArray(fields) ? fields.filter(Boolean) : []
  if (visible.length === 0) return null
  return h('div', { className: ['bt-q-fields', dense ? 'bt-q-fields-dense' : '', className].filter(Boolean).join(' ') },
    visible.map((field) => {
      const disabled = Boolean(busy || field.disabled)
      const invalid = typeof field.validate === 'function' ? field.validate(field.value) : null
      let control = null
      if (field.kind === 'custom') {
        control = field.render?.(field) ?? null
      } else if (field.kind === 'segmented') {
        control = h(Segmented, {
          label: field.ariaLabel ?? field.label ?? '',
          value: field.value,
          className: field.controlClassName ?? '',
        }, (field.options ?? []).map(([id, text]) => h('button', {
          key: id,
          type: 'button',
          disabled,
          'aria-pressed': field.value === id,
          onClick: () => { if (!disabled) field.onChange?.(id) },
        }, text)))
      } else if (field.kind === 'secret' || field.kind === 'multiline-secret') {
        const multiline = field.kind === 'multiline-secret'
        control = h('label', {
          className: ['bt-q-field', 'bt-secret-field', multiline ? 'bt-secret-field-multi' : '', field.controlClassName ?? ''].filter(Boolean).join(' '),
        }, h(MaskedInput, {
          value: field.value ?? '',
          onChange: next => field.onChange?.(next),
          onEnter: () => onSubmit?.(),
          label: field.ariaLabel ?? field.label ?? '',
          placeholder: field.placeholder,
          autoFocus: field.autoFocus === true,
          disabled,
          multiline,
        }))
      } else if (field.kind === 'textarea') {
        control = h('textarea', {
          className: ['bt-q-field-textarea', field.controlClassName ?? ''].filter(Boolean).join(' '),
          value: field.value ?? '',
          placeholder: field.placeholder,
          'aria-label': field.ariaLabel ?? field.label,
          autoFocus: field.autoFocus === true,
          disabled,
          readOnly: field.readOnly === true,
          rows: field.rows ?? 3,
          spellCheck: field.spellCheck ?? true,
          onChange: event => field.onChange?.(event.target.value),
          onKeyDown: (event) => {
            if (event.key !== 'Enter' || isImeComposing(event)) return
            if (!event.metaKey && !event.ctrlKey) return
            event.preventDefault()
            onSubmit?.()
          },
        })
      } else {
        control = h('input', {
          type: field.kind === 'email' ? 'email' : 'text',
          className: ['bt-bs-input', field.controlClassName ?? ''].filter(Boolean).join(' '),
          value: field.value ?? '',
          placeholder: field.placeholder,
          'aria-label': field.ariaLabel ?? field.label,
          autoFocus: field.autoFocus === true,
          disabled,
          readOnly: field.readOnly === true,
          autoComplete: 'off',
          spellCheck: false,
          onChange: event => field.onChange?.(event.target.value),
          onKeyDown: (event) => {
            if (event.key !== 'Enter' || isImeComposing(event)) return
            if (!onSubmit) return
            event.preventDefault()
            onSubmit()
          },
        })
      }

      const showHead = Boolean(field.label && field.inlineLabel !== true) || Boolean(field.headerRight)
      return h('div', {
        key: field.id,
        className: ['bt-q-field-row', field.inlineLabel ? 'bt-q-field-row-inline' : '', field.className ?? ''].filter(Boolean).join(' '),
        'data-field-id': field.id,
      },
      showHead
        ? h('div', { className: 'bt-q-field-bar' },
            field.label && field.inlineLabel !== true ? h('span', { className: 'bt-q-field-label' }, field.label) : null,
            field.headerRight ?? null)
        : null,
      field.inlineLabel && field.label
        ? h('div', { className: 'bt-q-field-inline' },
            h('span', { className: 'bt-q-field-inline-label' }, field.label),
            control)
        : control,
      invalid ? h('div', { className: 'bt-q-field-err', role: 'alert' }, invalid) : null,
      field.note ?? null)
    }))
}

export function MailSendCard({ request, actions }) {
  const from = request.from
  const [subject, setSubject] = useState(() => String(request.subject ?? ''))
  const [to, setTo] = useState(() => String(request.to ?? ''))
  const [cc, setCc] = useState(() => String(request.cc ?? ''))
  const [bcc, setBcc] = useState(() => String(request.bcc ?? ''))
  const [body, setBody] = useState(() => String(request.body ?? ''))
  const [rule, setRule] = useState('require-approval')
  const [included, setIncluded] = useState(() => request.attachmentDetails?.map(entry => entry.name) ?? [])
  const { busy, error, run } = useCardAction((choice, extra) => {
    return actions.mailSendAnswer(request.id, choice, extra)
  })
  const send = () => {
    const fields = { subject, from: String(from), to, cc, bcc, body, attachments: included }
    void run('send', { fields, rule })
  }
  const discard = () => { void run('cancel', { rule }) }
  const attachments = request.attachmentDetails?.length
    ? t('Attachments: {names}', { names: request.attachmentDetails.map(a => a.size !== undefined ? `${a.name} (${humanSize(a.size)})` : a.name).join(', ') })
    : ''
  const fields = [
    { id: 'subject', kind: 'text', ariaLabel: t('Subject'), placeholder: t('Subject'), value: subject, onChange: next => { setSubject(next) } },
    { id: 'from', kind: 'text', label: t('From'), inlineLabel: true, value: String(from), readOnly: true },
    { id: 'to', kind: 'text', label: t('To'), inlineLabel: true, placeholder: 'name@example.com', value: to, onChange: next => { setTo(next) } },
    { id: 'cc', kind: 'text', label: t('Cc'), inlineLabel: true, placeholder: 'name@example.com', value: cc, onChange: next => { setCc(next) } },
    { id: 'bcc', kind: 'text', label: t('Bcc'), inlineLabel: true, placeholder: 'name@example.com', value: bcc, onChange: next => { setBcc(next) } },
    { id: 'body', kind: 'textarea', ariaLabel: t('Message'), placeholder: t('Write a message…'), value: body, rows: 4, onChange: next => { setBody(next) } },
  ]
  return h(DeepView, {
    wide: true,
    className: 'bt-mail-card',
    title: t('Mail'),
    detail: request.goal,
    icon: h(MailIcon),
    busy,
    error,
    onDismiss: busy ? null : discard,
    footer: h(DeepViewActions, {
      start: h(MailApprovalMenu, { rule, onPick: setRule, actions, disabled: busy }),
      actions: [
        { key: 'discard', label: t('Discard'), variant: 'secondary', disabled: busy, onClick: discard },
        { key: 'send', label: t('Send'), variant: 'primary', disabled: busy, onClick: send },
      ],
    }),
  },
  h(DeepViewFields, { dense: true, fields, busy }),
  attachments ? h('div', { className: 'bt-mail-attachments', 'aria-label': attachments },
    request.attachmentDetails.map(({ name, size }) => h('label', { key: name }, h('input', {
      type: 'checkbox', checked: included.includes(name), disabled: busy,
      onChange: event => setIncluded(event.target.checked ? [...included, name] : included.filter(item => item !== name)),
    }), name, ' (', humanSize(size), ')'))) : null)
}

export function MailConfirmations({ works, instanceId, call, openConnectors }) {
  const [items, setItems] = useState([])
  const [notice, setNotice] = useState('')
  const workItemIds = JSON.stringify(works.map(item => item.brief?.workItemId).filter(Boolean).slice(-100))
  useEffect(() => {
    const ids = JSON.parse(workItemIds)
    if (!ids.length) return
    const controller = new AbortController()
    let checking = false
    const refresh = async () => {
      if (checking || document.hidden) return
      checking = true
      try {
        const result = await call('mailbox-reply', { instanceId, scope: { role: 'main' }, action: 'requests', workItemIds: ids }, controller.signal)
        if (!controller.signal.aborted) setItems(result.items ?? [])
      } catch { if (!controller.signal.aborted) setItems([]) }
      finally { checking = false }
    }
    void refresh()
    const timer = setInterval(refresh, 3000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [instanceId, workItemIds, call])
  const actions = { openConnectors, async mailSendAnswer(requestId, choice, extra) {
    try {
      await call('mailbox-reply', { instanceId, scope: { role: 'main' }, action: choice === 'send' ? 'confirm' : 'discard', requestId, ...extra })
      setNotice(t(choice === 'send' ? 'Sent' : 'Discarded'))
    } catch (error) {
      if (error.code !== 'MAILBOX_REPLY_UNKNOWN') throw error
      setNotice(t('Delivery could not be confirmed. Check Sent mail before starting another reply.'))
    }
    setItems(current => current.filter(item => item.id !== requestId))
  } }
  const visible = items.flatMap(item => {
    const work = works.find(row => row.brief.workItemId === item.workItemId)
    return work ? [h(MailSendCard, { key: item.id, request: { ...item, goal: work.brief.goal }, actions })] : []
  })
  return visible.length || notice ? h('section', { className: 'bt-main-questions', 'aria-label': t('Mail') },
    notice ? h('p', { role: 'status' }, notice) : null, ...visible) : null
}

export const MAIL_CSS = `
.bt-mail-form{gap:12px;padding-inline-start:0;min-width:0;container-type:inline-size}
.bt-mail-form .bt-secret-row-actions,.bt-mail-rule{flex-wrap:wrap}
.bt-mail-form .bt-secret-field{min-width:0;max-width:100%}
.bt-mail-seg{align-self:flex-start;max-width:100%;box-sizing:border-box}
.bt-mail-seg button{padding-inline:10px;min-width:0}
.bt-mail-guide{display:flex;flex-direction:column;gap:8px;font-size:var(--bt-ps-small);line-height:20px;color:var(--bt-ink-2)}
.bt-mail-guide ol{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px}
.bt-mail-links{display:flex;flex-wrap:wrap;gap:8px 16px}
@container (width < 420px){
  .bt-mail-form .bt-mail-seg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));width:100%}
  .bt-mail-form .bt-mail-seg .bt-thumb{display:none}
  .bt-mail-form .bt-mail-seg button[aria-pressed=true]{background:var(--bt-card);box-shadow:var(--bt-shadow-sm)}
}
.bt-mail-error{font-size:12px;line-height:16px;color:var(--bt-danger)}
.bt-q-fields{display:flex;flex-direction:column;gap:8px;min-width:0}
.bt-q-fields-dense{gap:6px}
.bt-q-field-row{display:flex;flex-direction:column;gap:4px;min-width:0}
.bt-q-field-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.bt-q-field-label{font-size:12px;line-height:16px;font-weight:500;color:var(--bt-ink-2)}
.bt-q-field-inline{display:flex;align-items:center;gap:8px;min-width:0}
.bt-q-field-inline-label{flex:none;min-width:44px;font-size:12.5px;line-height:18px;color:var(--bt-ink-2)}
.bt-q-field-inline>*:last-child{flex:1 1 auto;min-width:0}
.bt-q-field-textarea{width:100%;min-height:66px;max-height:240px;padding:8px 10px;border:.5px solid var(--bt-line-2);border-radius:8px;background:var(--bt-main);color:var(--bt-ink);font:inherit;font-size:13.5px;line-height:20px;resize:vertical;box-sizing:border-box;outline:none}
.bt-q-field-textarea:focus{border-color:var(--bt-accent)}
.bt-q-field-err{font-size:12px;line-height:16px;color:var(--bt-danger)}
.bt-mail-card .bt-mail-attachments{display:grid;gap:4px}
.bt-mail-card .bt-q-foot-split,.bt-mail-card .bt-q-foot-end{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.bt-mail-card .bt-q-foot-start{margin-inline-end:auto}
`
