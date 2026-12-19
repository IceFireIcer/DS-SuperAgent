import { Fragment, createElement as h, useState } from 'react'
import { MarkdownText } from './dsh-primitives.js'
import { ChevronDownIcon, ChevronRightIcon, PaperclipIcon, ReplyIcon } from './icons.js'
import { t } from './i18n.js'
import { CopyText } from './copy-text.js'

export { CopyText }

export function MainMessageActions({ message, workIds, onQuote, label, native, children }) {
  const [error, setError] = useState('')
  const copy = message.text && !(native && message.role === 'user')
  const quote = message.text && onQuote
  return h('div', { className: 'bt-message-actions', 'data-main-message-id': native ? message.id : undefined,
    'data-message-role': message.role, role: label ? 'group' : undefined, 'aria-label': label },
    label ? h('span', { className: 'bt-message-speaker' }, label) : null,
    copy ? h(CopyText, { text: message.text }) : null,
    quote ? h('button', { type: 'button', className: 'bt-soft bt-message-quote', title: t('Quote message'),
      onClick: () => setError(onQuote(message.text) ?? '') }, h(ReplyIcon), h('span', null, t('Quote message'))) : null,
    children,
    [...(workIds ?? [])].map((id, index) => h('button', { type: 'button', className: 'bt-soft', key: id, onClick: () => {
      const card = [...document.querySelectorAll('[data-work-brief-id]')].find(node => node.dataset.workBriefId === id)
      if (!card) { setError(t('Load the original turn to view this delegation.')); return }
      setError('')
      const parent = card.closest('details')
      if (parent) parent.open = true
      card.focus({ preventScroll: true })
      card.scrollIntoView({ block: 'center' })
    } }, workIds.size > 1 ? t('Locate delegation {number}', { number: index + 1 }) : t('Locate work'), h(ChevronRightIcon))),
    error ? h('span', { className: 'bt-message-feedback', role: 'status' }, error) : null)
}

function showThinking() {
  try { return JSON.parse(localStorage.getItem('ds-superagent:prefs'))?.thinking === true }
  catch { return false }
}

export function ProductChatRow({ kind, text, message, workIds, onQuote, children }) {
  const body = h('div', { className: `bt-product-message bt-product-message-${kind}`, 'data-main-chat': message ? kind : undefined },
    h('div', { className: 'bt-bubble' }, h(MarkdownText, {
      text,
      labels: { code: { copyLabel: t('Copy'), copiedLabel: t('Copied') }, footnotes: t('Footnotes') },
      variant: 'compact',
    })))
  if (!message) return body
  const thinking = message.details?.length && showThinking()
  return h(Fragment, null,
    message.details?.map((detail, index) => detail.kind === 'reasoning' && !thinking ? null
      : h('details', { key: index, className: 'bt-message-extra' },
        h('summary', null, detail.kind === 'reasoning' ? t('Thinking process') : t('Tool output'), h(ChevronDownIcon)),
        h('pre', { tabIndex: 0 }, detail.text), detail.truncated ? h('p', null, t('Only the first part of this turn is available here.')) : null)),
    text ? body : !message.attachments?.length && !message.nativeAttachments?.length && message.status === 'completed'
      ? h('p', { className: 'bt-main-status' }, t('Message text unavailable in this history.')) : null,
    !message.attachments?.length ? message.nativeAttachments?.map(({ type, attachment }, index) =>
      h('span', { key: index, className: 'bt-main-attachment bt-message-file' }, h(PaperclipIcon),
        attachment.name || (type === 'file' ? t('File attachment') : t('Image attachment')))) : null,
    text || workIds?.size ? h(MainMessageActions, { message, workIds, onQuote }, children) : null)
}

export const MAIN_CHAT_CSS = `
.bt-main-conversation:has(.bt-main-composer-form) .bt-main-messages>.bt-main-empty{display:none}
.bt-main-messages>[data-main-message-id]{min-width:0}
.bt-main-messages .bt-main-source-label{margin:0 0 4px;font-weight:500;line-height:18px}
.bt-product-message[data-main-chat]>.bt-bubble{min-width:0;font-size:var(--dsh-content-font-size,15px);line-height:1.6;overflow-wrap:anywhere}
.bt-product-message[data-main-chat=bot]>.bt-bubble{max-width:min(100%,760px);padding:0;background:none;border-radius:0}
.bt-product-message[data-main-chat=user]>.bt-bubble{max-width:min(86%,680px);padding:8px 16px;border-radius:var(--bt-radius-popover);border-end-end-radius:var(--bt-radius-menu-item)}
.bt-main-attachment.bt-message-file{margin:4px 4px 0 0;padding:8px 12px;border:0;border-radius:var(--bt-radius-input);background:var(--bt-surface-soft)}
.bt-message-file svg,.bt-message-actions svg,.bt-message-extra summary svg{flex:none}
.bt-native-turn-cards .bt-native-message-actions{gap:4px 16px;min-width:0}
.bt-message-actions[data-message-role]{min-width:0;max-width:100%;gap:4px;line-height:18px;font-size:12px}
.bt-message-actions[data-message-role=user]:not([data-main-message-id]){justify-content:flex-end}
.bt-message-speaker{margin-inline-end:4px;font-weight:600;overflow-wrap:anywhere}
.bt-message-actions[data-message-role] button.bt-soft{display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:4px 8px;min-height:32px;line-height:20px;font-size:13px;font-weight:400;border:0;border-radius:var(--bt-radius-input);color:var(--bt-ink-2)}
.bt-message-actions[data-message-role] button.bt-soft:enabled:hover,.bt-message-extra summary:hover{background:var(--bt-surface-hover);color:var(--bt-ink)}
.bt-native-message-actions .bt-message-quote>span{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden;white-space:nowrap}
.bt-message-feedback{flex-basis:100%;overflow-wrap:anywhere;color:var(--bt-danger);font-size:13px;line-height:20px}
.bt-message-extra>summary{display:inline-flex;max-width:100%;min-height:32px;align-items:center;gap:4px;padding:4px 8px;border-radius:var(--bt-radius-menu-item);list-style:none}
.bt-message-extra[open]>summary svg{transform:rotate(180deg)}
.bt-message-extra>pre{margin:4px 0 8px;padding:12px 16px;border-radius:var(--bt-radius-input);background:var(--bt-surface-soft);overscroll-behavior:contain;scrollbar-width:thin;font-size:13px}
.bt-message-actions[data-message-role] button:focus-visible,.bt-message-extra :is(summary,pre):focus-visible{outline:2px solid var(--bt-focus);outline-offset:1px}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-message-extra summary svg{transition:transform var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-message-extra[open]>pre{animation:bt-main-reveal var(--bt-duration-enter) var(--bt-ease-out)}
}
`
