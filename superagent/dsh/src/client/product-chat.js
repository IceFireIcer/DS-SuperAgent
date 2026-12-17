import { Fragment, createElement as h, useEffect, useState } from 'react'
import { MarkdownText } from './dsh-primitives.js'
import { t } from './i18n.js'

export function CopyText({ text, label = t('Copy') }) {
  const [result, setResult] = useState('')
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(''), 1800)
    return () => clearTimeout(timer)
  }, [result])
  return h('button', { type: 'button', className: 'bt-soft', onClick: async () => {
    try { await navigator.clipboard.writeText(text); setResult(t('Copied')) }
    catch { setResult(t('Copy failed')) }
  }, onBlur: () => setResult('') }, result || label)
}

export function MainMessageActions({ message, workIds, onQuote, label, native, children }) {
  const [error, setError] = useState('')
  return h('div', { className: 'bt-message-actions', 'data-main-message-id': native ? message.id : undefined },
    label ? h('span', null, label) : null,
    message.text && !(native && message.role === 'user') ? h(CopyText, { text: message.text }) : null,
    message.text && onQuote ? h('button', { type: 'button', className: 'bt-soft',
      onClick: () => setError(onQuote(message.text) ?? '') }, t('Quote message')) : null,
    children,
    [...(workIds ?? [])].map((id, index) => h('button', { type: 'button', className: 'bt-soft', key: id, onClick: () => {
      const card = [...document.querySelectorAll('[data-work-brief-id]')].find(node => node.dataset.workBriefId === id)
      if (!card) { setError(t('Load the original turn to view this delegation.')); return }
      setError('')
      const parent = card.closest('details')
      if (parent) parent.open = true
      card.focus({ preventScroll: true })
      card.scrollIntoView({ block: 'center' })
    } }, workIds.size > 1 ? t('Locate delegation {number}', { number: index + 1 }) : t('Locate work'))),
    error ? h('span', { role: 'status' }, error) : null)
}

function showThinking() {
  try { return JSON.parse(localStorage.getItem('ds-superagent:prefs'))?.thinking === true }
  catch { return false }
}

export function ProductChatRow({ kind, text, message, workIds, onQuote, children }) {
  const body = h('div', { className: `bt-product-message bt-product-message-${kind}` },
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
        h('summary', null, detail.kind === 'reasoning' ? t('Thinking process') : t('Tool output')),
        h('pre', null, detail.text), detail.truncated ? h('p', null, t('Only the first part of this turn is available here.')) : null)),
    text ? body : !message.attachments?.length && !message.nativeAttachments?.length && message.status === 'completed'
      ? h('p', { className: 'bt-main-status' }, t('Message text unavailable in this history.')) : null,
    !message.attachments?.length ? message.nativeAttachments?.map(({ type, attachment }, index) =>
      h('span', { key: index, className: 'bt-main-attachment' }, attachment.name || (type === 'file' ? t('File attachment') : t('Image attachment')))) : null,
    text || workIds?.size ? h(MainMessageActions, { message, workIds, onQuote }, children) : null)
}
