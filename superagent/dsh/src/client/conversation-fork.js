import { createElement as h, Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { ChatsIcon, DotsIcon } from './icons.js'
import { t } from './i18n.js'
import { productCall } from './api.js'

export const canFork = state => Boolean(state.binding && state.conversationScope
  && (!state.connection?.connected || state.connection.capabilities?.includes('command')))

export function nativeForkMessage(state, entries, ids, turn) {
  if (!canFork(state)) return
  const user = entries.find(({ event }) => event.type === 'user/message' && ids.has(event.data.id)
    && event.data.source?.kind === 'user' && !/^(?:main-update|main-continue|main-source-recovery):/u.test(event.data.id))?.event.data
  if (!user) return
  return state.messages.find(entry => entry.id === user.id) ?? { id: user.id, role: 'user',
    turn: turn.start?.data?.turn, text: user.content?.find(part => part.type === 'text')?.text }
}

// Keep only the command identity across a reload, never the source transcript.
export function createConversationFork({ view, currentEpoch, selectConversation, clearRevokedRead }) {
  const pending = new Map()
  return async (item, messageId) => {
    const state = view.getSnapshot()
    if (!canFork(state) || !state.conversations.some(row => row.mainId === item.mainId && row.conversationId === item.conversationId)) return
    const epoch = currentEpoch()
    const { conversationScope: scope, binding: { instanceId } } = state
    const { conversationId, mainId } = item
    const key = `ds-superagent-fork:${JSON.stringify([instanceId, scope, conversationId, mainId, messageId])}`
    let attempt = pending.get(key)
    if (attempt?.running) return
    if (!attempt) {
      let commandId
      try { commandId = sessionStorage.getItem(key) } catch { /* Private windows may disable storage. */ }
      attempt = { commandId: commandId || crypto.randomUUID() }
      pending.set(key, attempt)
    }
    attempt.running = true
    try { sessionStorage.setItem(key, attempt.commandId) } catch { /* The in-memory retry still works. */ }
    const current = () => currentEpoch() === epoch && view.getSnapshot().conversationScope === scope
    try {
      const result = await productCall('main-conversation-fork', { instanceId, scope, conversationId, mainId,
        commandId: attempt.commandId, ...(messageId ? { messageId } : {}) })
      if (!current()) return
      if (result.status === 'created') {
        const created = result.conversation
        view.set(previous => ({ ...previous, conversations: [created, ...previous.conversations.filter(row => row.mainId !== created.mainId)] }))
        selectConversation(created.conversationId)
      }
      pending.delete(key)
      try { sessionStorage.removeItem(key) } catch { /* Storage is optional. */ }
      return result
    } catch (error) {
      if (current() && !clearRevokedRead(error)) throw error
    } finally { attempt.running = false }
  }
}

export function ConversationForkAction({ item, message, onFork, close }) {
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState(false)
  const [unavailable, setUnavailable] = useState(null)
  const execute = async () => {
    if (pending) return
    setPending(true)
    setFailure(false)
    try {
      const result = await onFork(item, unavailable?.boundary?.messageId ?? message?.id)
      if (result?.status === 'unavailable') setUnavailable(result)
      else if (result?.status === 'created') close()
    } catch { setFailure(true) }
    finally { setPending(false) }
  }
  let label = t('Branch from last complete turn')
  if (message) label = message.role === 'main' ? t('Branch after this reply') : t('Branch after the reply to this message')
  if (unavailable?.boundary) label = t('Branch after message {number}', { number: unavailable.boundary.sequence })
  if (failure) label = t('Retry branch')
  return h(Fragment, null,
    h('button', { type: 'button', role: 'menuitem', tabIndex: -1, className: 'bt-fork-action', onClick: execute,
      'aria-busy': pending, 'aria-disabled': pending || undefined }, h(ChatsIcon), pending ? t('Creating branch…') : label),
    failure || unavailable ? h('span', { className: 'bt-fork-note', role: 'status' }, failure
      ? t('Branch not confirmed. Retry to check the original request.')
      : unavailable.boundary ? t('This turn is incomplete or unavailable. You can use the earlier reply.')
        : t('No complete turn is available yet.')) : null)
}

export function BranchOrigin({ state, onSelect }) {
  const fork = state.conversations.find(row => row.conversationId === state.conversationId)?.fork
  if (!fork) return null
  const label = t('Branched after message {number}', { number: fork.sequence })
  return h('button', { type: 'button', className: 'bt-branch-origin',
    onClick: () => onSelect(fork), title: t('Open original conversation') }, h(ChatsIcon), label)
}

function ForkMenu({ trigger, id, label, item, message, branches, onSelect, onFork, onClose }) {
  const { button, menu, open, close, shownPlace, leaving, isOpen } = useAnchoredMenu({ minWidth: 268,
    align: message.role === 'main' ? 'start' : 'end' })
  const opened = useRef(false)
  useLayoutEffect(() => {
    button.current = trigger.current
    open()
  }, [])
  useLayoutEffect(() => {
    if (shownPlace && !leaving) menu.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true })
    if (isOpen) opened.current = true
    else if (opened.current && !shownPlace) onClose()
  }, [isOpen, Boolean(shownPlace), leaving])
  if (!shownPlace) return null
  const container = trigger.current?.closest('[role="dialog"][aria-modal="true"]') ?? document.body
  return createPortal(h('div', { id, role: 'menu', ref: menu, 'aria-label': label,
    className: `bt-menu bt-conversation-menu bt-fork-menu${shownPlace.bottom === undefined ? '' : ' bt-menu-up'}`,
    inert: leaving, 'aria-hidden': leaving || undefined, 'data-leaving': leaving || undefined, style: shownPlace,
    onKeyDown: event => {
      event.stopPropagation()
      if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close() }
      else focusMenuItem(event, menu.current)
    } },
  h('span', { className: 'bt-fork-note' }, label),
  h(ConversationForkAction, { item, message, onFork, close }),
  branches.map(branch => h('button', { key: branch.mainId, type: 'button', role: 'menuitem', tabIndex: -1,
    onClick: () => { close(); onSelect(branch.conversationId) } }, h(ChatsIcon), t('Open branch “{name}”', { name: branch.title })))), container)
}

export function MessageForkMenu({ state, message, onFork, onSelect }) {
  const id = useId()
  const trigger = useRef(null)
  const [show, setShow] = useState(false)
  if (!canFork(state) || !message?.id || message.id.startsWith('reply:main-update:')) return null
  const item = state.conversations.find(row => row.conversationId === state.conversationId)
  if (!item?.mainId) return null
  const branches = state.conversations.filter(row => row.fork?.mainId === item.mainId
    && (row.fork.messageId === message.id || row.fork.replyId === message.id))
  const text = message.text?.trim().slice(0, 72) ?? ''
  const label = message.sequence ? t('Message {number} · {text}', { number: message.sequence, text })
    : message.turn ? t('Turn {number} · {text}', { number: message.turn, text }) : text || t('Message actions')
  return h(Fragment, null,
    h('button', { ref: trigger, type: 'button', className: 'bt-conversation-tool bt-fork-trigger', title: t('Message actions'),
      'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': show, 'aria-controls': show ? id : undefined,
      onClick: () => setShow(!show), onKeyDown: event => {
        if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10' || event.key === 'ArrowDown') {
          event.preventDefault()
          setShow(true)
        }
      } }, h(branches.length ? ChatsIcon : DotsIcon)),
    show ? h(ForkMenu, { trigger, id, label, item, message, branches, onSelect, onFork, onClose: () => setShow(false) }) : null)
}

export const CONVERSATION_FORK_CSS = `
.bt-fork-trigger.bt-conversation-tool{display:inline-grid;vertical-align:middle;min-width:32px;margin-inline:4px;color:var(--bt-ink-2)}
.bt-product-message-user+.bt-fork-trigger.bt-conversation-tool{display:grid;margin-inline-start:auto}
.bt-fork-trigger.bt-conversation-tool[aria-expanded=true]{background:var(--bt-active);color:var(--bt-ink)}
.bt-conversation-row .bt-fork-mark{display:inline-flex;vertical-align:middle;margin-inline-end:6px;color:var(--bt-ink-2)}
.bt-fork-mark svg{width:16px;height:16px}
.bt-fork-note{padding:4px 8px;color:var(--bt-ink-2);font-size:var(--bt-font-small);line-height:18px;overflow-wrap:anywhere}
.bt-fork-action[aria-busy=true]{cursor:progress}
.bt-branch-origin{display:inline-flex;align-items:center;gap:4px;box-sizing:border-box;min-height:32px;padding:4px 8px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:var(--bt-ink-2);font:inherit;font-size:var(--bt-font-small);line-height:18px}
.bt-branch-origin svg{height:16px;width:16px;flex:none}
button.bt-branch-origin:hover{background:var(--bt-hover);cursor:pointer;color:var(--bt-ink)}
:is(.bt-branch-origin,.bt-fork-trigger):focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
`
