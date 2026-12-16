import { createElement as h, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { CheckIcon, CloseIcon, DotsIcon, PencilIcon } from './icons.js'
import { t } from './i18n.js'
import { productCall } from './api.js'

export function conversationTitle(item) {
  const legacy = !item?.titleSource && ['Main conversation', 'New conversation'].includes(item?.title)
  return !item?.title || item.titleSource === 'placeholder' || legacy ? t('New conversation') : item.title
}

export function updateConversation(items, incoming) {
  if (!incoming) return items
  return items.map(item => {
    if (item.conversationId !== incoming.conversationId || item.mainId !== incoming.mainId
      || item.revision > incoming.revision) return item
    return { ...item, ...incoming }
  })
}

export const selectionKey = (instanceId, scope) => `ds-superagent-main-conversation:${instanceId}${scope ? `:${scope}` : ''}`

export function mergeConversationPage(items, incoming) {
  const rows = new Map(items.map(item => [item.conversationId, item]))
  for (const item of incoming) {
    const prior = rows.get(item.conversationId)
    if (!prior || prior.mainId === item.mainId && !(prior.revision > item.revision)) rows.set(item.conversationId, item)
  }
  return [...rows.values()]
}

export async function readConversationList(instanceId, previous, isCurrent) {
  let { items, cursor, scope } = await productCall('main-conversations', { instanceId })
  if (!isCurrent()) return null
  const selected = previous.conversationScope === scope && previous.conversationId
    ? previous.conversationId : localStorage.getItem(selectionKey(instanceId, scope)) ?? 'main'
  // Returning from Classic keeps the selected Main even when it is on a later page.
  while (cursor && !items.some(item => item.conversationId === selected)) {
    const page = await productCall('main-conversations', { instanceId, after: cursor })
    if (!isCurrent() || scope !== page.scope || cursor === page.cursor) return null
    items = mergeConversationPage(items, page.items)
    cursor = page.cursor
  }
  const conversationId = items.some(item => item.conversationId === selected) ? selected : 'main'
  return { conversations: items, conversationId, conversationScope: scope, conversationCursor: cursor, conversationsLoaded: true }
}

function RenameField({ item, onCancel, onSave }) {
  const input = useRef(null)
  const command = useRef(null)
  const feedback = useId()
  const [draft, setDraft] = useState(conversationTitle(item))
  const [current, setCurrent] = useState(item)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  useLayoutEffect(() => {
    input.current.focus()
    input.current.select()
  }, [])
  const save = async () => {
    if (pending || !draft.trim()) return
    setPending(true)
    setError('')
    command.current ??= { commandId: crypto.randomUUID(), conversationId: item.conversationId, mainId: item.mainId,
      expectedRevision: current.revision, title: draft }
    try {
      const result = await onSave(command.current)
      if (!input.current || !result) return
      if (result.status === 'conflict' || result.savedRevision < result.conversation.revision) {
        command.current = null
        setCurrent(result.conversation)
        setError(t('The name changed to “{name}”. Review your edit and save again.', { name: conversationTitle(result.conversation) }))
        input.current.focus()
      } else onCancel()
    } catch (failure) {
      setError(t(failure.message || 'Could not save the conversation name.'))
      input.current?.focus()
    } finally { setPending(false) }
  }
  return h('div', { className: 'bt-conversation-edit', 'aria-busy': pending,
    onKeyDown: event => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape' && !pending) { event.preventDefault(); onCancel() }
      if (event.key === 'Enter' && event.target === input.current) { event.preventDefault(); void save() }
    } },
  h('input', { ref: input, value: draft, readOnly: pending, 'aria-label': t('Conversation name'),
    'aria-describedby': error ? feedback : undefined,
    onChange: event => { command.current = null; setDraft(event.target.value) } }),
  h('button', { type: 'button', className: 'bt-conversation-tool', 'aria-label': t('Save'), title: t('Save'),
    disabled: pending || !draft.trim(), onClick: save }, h(CheckIcon)),
  h('button', { type: 'button', className: 'bt-conversation-tool', 'aria-label': t('Cancel'), title: t('Cancel'),
    disabled: pending, onClick: onCancel }, h(CloseIcon)),
  error ? h('span', { id: feedback, role: 'alert' }, error) : null)
}

export function ConversationNav({ wide, items, selected, onSelect, onRename, onMore }) {
  const id = useId()
  const [loading, setLoading] = useState(false)
  const [target, setTarget] = useState(null)
  const [editing, setEditing] = useState(null)
  const restore = useRef(null)
  const { button, menu, open, close, isOpen, leaving, shownPlace } = useAnchoredMenu({
    minWidth: 168, align: 'start', point: target?.point, dismiss: !wide || !onRename,
  })
  useLayoutEffect(() => {
    if (isOpen && shownPlace && !leaving) menu.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true })
  }, [isOpen, Boolean(shownPlace), leaving, target])
  useLayoutEffect(() => {
    if (editing || !restore.current) return
    restore.current.focus({ preventScroll: true })
    restore.current = null
  }, [editing])
  const showMenu = (event, item) => {
    event.preventDefault()
    event.stopPropagation()
    const trigger = event.currentTarget
    const { clientX: x, clientY: y } = event
    const pointer = event.type === 'contextmenu' && (event.button === 2 || x || y)
    const point = pointer ? { top: y, bottom: y, left: x, right: x, width: 0 } : null
    button.current = trigger
    // The Web sidebar drawer traps focus and covers portals mounted outside its dialog.
    const container = trigger.closest('[role="dialog"][aria-modal="true"]') ?? document.body
    setTarget({ item, point, container })
    if (!isOpen) open()
  }
  const canEdit = item => onRename && item?.mainId && Number.isSafeInteger(item.revision)
  const active = target && items.find(item => item.mainId === target.item.mainId && item.conversationId === target.item.conversationId)
  if (!wide) return null
  return h('section', { className: 'bt-conversation-nav', 'aria-label': t('Conversations') },
    h('div', { className: 'bt-conversation-heading' }, t('Conversations')),
    items.map(item => {
      const name = conversationTitle(item)
      const current = item.conversationId === selected
      const openHere = active === item && isOpen
      const editHere = editing && editing.mainId === item.mainId && editing.conversationId === item.conversationId
      const menuProps = canEdit(item) && !editing ? {
        'aria-haspopup': 'menu', 'aria-expanded': openHere, 'aria-controls': openHere ? id : undefined,
        onContextMenu: event => showMenu(event, item),
        onKeyDown: event => {
          if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') showMenu(event, item)
        },
      } : null
      const more = t('More actions for {name}', { name })
      return h('div', { key: item.conversationId, className: 'bt-conversation-item' },
        h('div', { className: 'bt-conversation-tools', hidden: Boolean(editHere), 'data-selected': current || undefined },
          h('button', { ...menuProps, type: 'button', className: `bt-conversation-row${current ? ' is-selected' : ''}`,
            'aria-current': current ? 'page' : undefined, title: name,
            onClick: () => { if (isOpen) close(); onSelect(item.conversationId) } }, name),
          canEdit(item) ? h('button', { ...menuProps, type: 'button', className: 'bt-conversation-tool bt-conversation-more',
            disabled: Boolean(editing), 'aria-label': more, title: more,
            onClick: event => openHere ? close() : showMenu(event, item) }, h(DotsIcon)) : null),
        editHere ? h(RenameField, { item: editing, onSave: onRename, onCancel: () => setEditing(null) }) : null)
    }),
    onMore ? h('button', { type: 'button', className: 'bt-conversation-load', disabled: loading,
      onClick: async () => {
        setLoading(true)
        try { await onMore() } finally { setLoading(false) }
      } }, t('Load more')) : null,
    active && shownPlace && canEdit(active) ? createPortal(h('div', {
      id, ref: menu, role: 'menu', 'aria-label': t('More actions for {name}', { name: conversationTitle(active) }),
      className: `bt-menu bt-conversation-menu${shownPlace.bottom === undefined ? '' : ' bt-menu-up'}`,
      style: shownPlace, inert: leaving, 'aria-hidden': leaving || undefined, 'data-leaving': leaving || undefined,
      onKeyDown: event => {
        event.stopPropagation()
        if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close() }
        else focusMenuItem(event, menu.current)
      },
    }, h('button', { type: 'button', role: 'menuitem', tabIndex: -1, onClick: () => {
      restore.current = button.current
      close()
      setEditing(active)
    } }, h(PencilIcon), t('Rename'))), target.container) : null)
}

export const CONVERSATION_NAV_CSS = `
.bt-conversation-nav{display:flex;flex-direction:column;min-width:0;gap:4px;padding:4px;box-sizing:border-box}
.bt-conversation-heading{padding:4px 8px;color:var(--bt-ink-2);font:inherit;font-size:12px;font-weight:600;line-height:18px}
.bt-conversation-item{min-width:0}
.bt-conversation-load{align-self:start;min-height:32px;padding:4px 8px;border:0;border-radius:8px;background:transparent;color:var(--bt-ink-2);font:inherit;font-size:13px;cursor:pointer}
.bt-conversation-load:hover{color:var(--bt-ink);background:var(--bt-hover)}
.bt-conversation-tools:not([hidden]),.bt-conversation-edit{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;min-width:0;min-height:36px;border-radius:8px;transition:background-color .12s ease}
.bt-conversation-tools:hover,.bt-conversation-tools:focus-within{background:var(--bt-hover)}
.bt-conversation-tools[data-selected]{background:color-mix(in srgb,var(--bt-accent) 10%,var(--bt-sidebar))}
.bt-conversation-tools .bt-conversation-row,.bt-conversation-tool{box-sizing:border-box;border:0;border-radius:8px;background:transparent;color:var(--bt-ink);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
.bt-conversation-tools .bt-conversation-row{min-width:0;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-height:36px;padding:8px}
.bt-conversation-tools .bt-conversation-row.is-selected,.bt-conversation-tools .bt-conversation-row:hover{background:transparent}
.bt-conversation-row.is-selected{font-weight:600}
.bt-conversation-tool{display:grid;place-items:center;height:32px;width:32px;color:var(--bt-ink-2);padding:0}
.bt-conversation-tool svg{width:16px;height:16px}
.bt-conversation-tool:disabled{opacity:.5;cursor:default}
.bt-conversation-tool:hover:enabled{color:var(--bt-ink);background:var(--bt-active)}
.bt-conversation-edit{grid-template-columns:minmax(0,1fr) auto auto;gap:4px}
.bt-conversation-edit input{width:100%;min-width:0;box-sizing:border-box;min-height:36px;border:1px solid var(--bt-line-2);border-radius:8px;background:var(--bt-main);color:var(--bt-ink);font:inherit;font-size:13px;padding:4px 8px}
.bt-conversation-edit [role=alert]{grid-column:1/-1;color:var(--bt-ink);font-size:12px;line-height:18px;overflow-wrap:anywhere;padding:4px 8px;border-inline-start:2px solid var(--bt-danger)}
.bt-conversation-menu.bt-menu{min-width:0;overflow:auto}
.bt-conversation-menu.bt-menu button{min-height:34px;gap:8px;overflow-wrap:anywhere}
.bt-conversation-nav :is(button,input):focus-visible,.bt-conversation-menu button:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
@media (hover:hover){.bt-conversation-tools:not(:hover,:focus-within) .bt-conversation-more:not([aria-expanded=true]){opacity:0}}
body[data-bt-motion=quiet] :is(.bt-conversation-tools,.bt-conversation-menu){animation:none!important;transition:none!important}
@media (prefers-reduced-motion:reduce){:is(.bt-conversation-tools,.bt-conversation-menu){animation:none!important;transition:none!important}}
`
