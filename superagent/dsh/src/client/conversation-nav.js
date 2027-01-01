import { createElement as h, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { ArchiveIcon, ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, CloseIcon, DotsIcon,
  FolderIcon, PencilIcon, PinIcon, PlusIcon, SearchIcon, SlidersIcon, TrashIcon, UnreadIcon } from './icons.js'
import { GroupEditor, useOrganizationActions } from './conversation-group.js'
import { t } from './i18n.js'
import { conversationSections, groupName, groupPosition, rowIdentity, rowPosition, viewNames } from './conversation-organization.js'
export { updateConversation, selectionKey, mergeConversationPage, readConversationList } from './conversation-organization.js'
import { ConversationActions, CONVERSATION_ACTIONS_CSS } from './conversation-actions.js'
import { ConversationForkAction } from './conversation-fork.js'
import { ArchiveNotice, RemovedAttention, RemovedConversations, REMOVED_CSS } from './conversation-removed.js'
import { CONVERSATION_SEARCH_CSS } from './conversation-search-style.js'

export function conversationTitle(item) {
  const legacy = !item?.titleSource && ['Main conversation', 'New conversation'].includes(item?.title)
  return !item?.title || item.titleSource === 'placeholder' || legacy ? t('New conversation') : item.title
}

export function RenameField({ item, onCancel, onSave }) {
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

export function ConversationNav({ wide, items, selected, onSelect, onRename, onMore, organization, onOrganize, access, onFork, extraActions,
  archiveUndo, dismissUndo, onInspect, search }) {
  const id = useId()
  const root = useRef(null)
  const [loading, setLoading] = useState(false)
  const [target, setTarget] = useState(null)
  const [editing, setEditing] = useState(null)
  const [drop, setDrop] = useState(null)
  const drag = useRef(null)
  const restore = useRef(null)
  const controls = useOrganizationActions(organization, items, onOrganize, root, onInspect)
  const managed = Boolean(organization && onOrganize)
  const writable = managed && Boolean(onRename)
  const busy = Boolean(controls.blocked || controls.edit || editing || loading)
  const sections = conversationSections(items, organization)
  const names = viewNames()
  const { button, menu, open, close, isOpen, leaving, shownPlace } = useAnchoredMenu({
    minWidth: 228, align: 'start', point: target?.point, dismiss: !wide || (!managed && !onRename && !access && !onFork),
  })
  useLayoutEffect(() => {
    if (isOpen && shownPlace && !leaving) menu.current?.querySelector('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })
  }, [isOpen, Boolean(shownPlace), leaving, target])
  useLayoutEffect(() => {
    if (editing || !restore.current) return
    restore.current.focus({ preventScroll: true })
    restore.current = null
  }, [editing])
  const showMenu = (event, entry) => {
    event.preventDefault()
    event.stopPropagation()
    if (busy) return
    const trigger = event.currentTarget
    const { clientX: x, clientY: y } = event
    const pointer = event.type === 'contextmenu' && (event.button === 2 || x || y)
    const point = pointer ? { top: y, bottom: y, left: x, right: x, width: 0 } : null
    button.current = trigger
    // The Web sidebar drawer traps focus and covers portals mounted outside its dialog.
    const container = trigger.closest('[role="dialog"][aria-modal="true"]') ?? document.body
    setTarget({ ...entry, revision: organization?.revision, point, container })
    open()
  }
  const menuProps = entry => {
    const expanded = isOpen && target?.key === entry.key
    return { 'aria-haspopup': 'menu', 'aria-expanded': expanded, 'aria-controls': expanded ? id : undefined,
      onContextMenu: event => showMenu(event, entry),
      onKeyDown: event => {
        if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
          event.preventDefault()
          event.stopPropagation()
          if (!busy) showMenu(event, entry)
        }
      } }
  }
  const moreButton = entry => {
    const more = t('More actions for {name}', { name: entry.name })
    return h('button', { ...menuProps(entry), type: 'button', className: 'bt-conversation-tool bt-conversation-more',
      disabled: busy, 'aria-label': more, title: more,
      onClick: event => isOpen && target?.key === entry.key ? close() : showMenu(event, entry) }, h(DotsIcon))
  }
  const canEdit = item => onRename && item?.mainId && Number.isSafeInteger(item.revision)
  const makeAction = (label, icon, run, options) => ({ id: label, label, icon, run, ...options })
  const moves = (entries, current, move) => {
    const index = entries.indexOf(current)
    const result = []
    if (index > 0) result.push(makeAction(t('Move up'), ArrowUpIcon, () => move(entries[index - 1], 'before', t('Move up'))))
    if (index >= 0 && index + 1 < entries.length) result.push(makeAction(t('Move down'), ArrowDownIcon,
      () => move(entries[index + 1], 'after', t('Move down'))))
    return result
  }
  const groupActions = group => {
    const { revision, container } = target
    const node = button.current
    const back = { node, key: group.id }
    const actions = []
    const custom = group.id !== 'ungrouped'
    if (custom) actions.push(makeAction(t('Rename conversation group'), PencilIcon, () => controls.editGroup(group, node, revision)))
    const toggle = group.collapsed ? t('Expand group') : t('Collapse group')
    actions.push(makeAction(toggle, group.collapsed ? ChevronRightIcon : ChevronDownIcon,
      () => controls.groupChange({ action: 'collapse', groupId: group.id, collapsed: !group.collapsed }, back, toggle, revision)))
    if (group.manual) actions.push(makeAction(t('Sort by recent activity'), ClockIcon, () => controls.groupChange(
      { action: 'automatic', groupId: group.id }, back, t('Sort by recent activity'), revision)))
    if (custom) {
      actions.push(...moves(organization.groups.filter(entry => entry.id !== 'ungrouped'), group, (anchor, side, label) =>
        controls.groupChange(groupPosition(group, anchor, side), back, label, revision)))
      actions.push(makeAction(t('Delete conversation group'), TrashIcon,
        () => controls.setDeleting({ group, node, revision, container }), { danger: true }))
    }
    return actions
  }
  const rowActions = item => {
    const entry = item.placement
    const actions = []
    const back = { node: button.current, key: item.mainId, groupId: entry?.groupId }
    const organize = (payload, label) => controls.change('conversation-organize', { ...rowIdentity(item), ...payload },
      { ...back, groupId: payload.groupId ?? entry.groupId }, label, target.revision)
    if (target.moving) {
      return [makeAction(t('Back'), ChevronLeftIcon, () => setTarget({ ...target, moving: false }), { keep: true }),
        ...organization.groups.map(group => makeAction(groupName(group), group.id === entry.groupId ? CheckIcon : FolderIcon,
          () => organize({ action: 'move', groupId: group.id }, t('Move to {name}', { name: groupName(group) })),
          { id: group.id, disabled: group.id === entry.groupId }))]
    }
    if (canEdit(item)) actions.push(makeAction(t('Rename'), PencilIcon, () => {
      restore.current = button.current
      setEditing(item)
    }))
    if (writable && entry) {
      const label = entry.pinned ? t('Unpin') : t('Pin')
      actions.push(makeAction(label, PinIcon, () => organize({ action: entry.pinned ? 'unpin' : 'pin' }, label)),
        makeAction(t('Move to group'), FolderIcon, () => setTarget({ ...target, moving: true }), { keep: true, submenu: true }))
    }
    if (managed && entry) {
      const label = entry.unread ? t('Mark as read') : t('Mark as unread')
      actions.push(makeAction(label, entry.unread ? CheckIcon : UnreadIcon,
        () => controls.change('conversation-reading', { ...rowIdentity(item), action: entry.unread ? 'read' : 'unread',
          through: entry.through }, back, label, entry.readingRevision)))
    }
    if (writable && entry && (entry.pinned || organization.view === 'grouped')) {
      const section = sections.find(part => part.items.includes(item))
      if (section) actions.push(...moves(section.items, item, (anchor, side, label) =>
        organize(rowPosition(item, section.id, anchor, side), label)))
    }
    for (const action of extraActions?.(item) ?? []) {
      actions.push({ ...action, run: () => action.onSelect(item) })
    }
    return actions
  }
  const active = target?.item && items.find(item => item.mainId === target.key && item.conversationId === target.item.conversationId)
  const menuActions = () => {
    if (!target) return []
    if (target.key === 'view') return Object.entries(names).map(([view, label]) => makeAction(label,
      view === organization.view ? CheckIcon : null, () => {
        if (view !== organization.view) controls.change('conversation-organize', { action: 'view', view }, { key: 'view' }, label, target.revision)
      }, { id: view }))
    if (target.group) {
      const group = organization?.groups.find(entry => entry.id === target.key)
      return group && writable ? groupActions(group) : []
    }
    return active ? rowActions(active) : []
  }
  const actions = shownPlace ? menuActions() : []
  const rowMenu = shownPlace && active && !target.moving && (access || onFork)
  const onRestore = item => controls.change('conversation-organize', { ...rowIdentity(item), action: 'restore' },
    { key: item.mainId }, t('Restore'))
  const removal = writable && active?.placement && !target.moving ? [
    h('button', { key: 'archive', type: 'button', role: 'menuitem', tabIndex: -1, onClick: () => {
      close()
      controls.change('conversation-organize', { ...rowIdentity(active), action: 'archive' }, { key: 'view' }, t('Archive'), target.revision)
    } }, h(ArchiveIcon), t('Archive')),
    h('button', { key: 'trash', type: 'button', role: 'menuitem', className: 'bt-danger', tabIndex: -1, onClick: () => {
      controls.setDeleting({ conversation: { ...rowIdentity(active), name: conversationTitle(active) },
        node: button.current, container: target.container, revision: target.revision })
      close()
    } }, h(TrashIcon), t('Move to Trash')),
  ] : null
  const buttons = actions.map(action => h('button', { type: 'button', key: action.id, role: 'menuitem', tabIndex: -1,
    disabled: action.disabled, className: action.danger ? 'bt-danger' : undefined, 'aria-haspopup': action.submenu ? 'menu' : undefined,
    onClick: () => {
      if (!action.keep) close()
      action.run()
    } }, action.icon ? h(action.icon) : null, action.label, action.submenu ? h(ChevronRightIcon) : null))
  const popup = actions.length || rowMenu ? createPortal(h('div', {
    id, ref: menu, role: 'menu', 'aria-label': target.moving ? t('Move to group') : t('More actions for {name}', { name: target.name }),
    className: `bt-menu bt-conversation-menu${shownPlace.bottom === undefined ? '' : ' bt-menu-up'}`,
    style: shownPlace, inert: leaving, 'aria-hidden': leaving || undefined, 'data-leaving': leaving || undefined,
    // Export replaces its button before the outside-click listener sees the event.
    onClick: event => event.stopPropagation(),
    onKeyDown: event => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing) return
      if (target.moving && ['ArrowLeft', 'Escape'].includes(event.key)) { event.preventDefault(); setTarget({ ...target, moving: false }) }
      else if (event.key === 'ArrowRight' && event.target.hasAttribute('aria-haspopup')) { event.preventDefault(); event.target.click() }
      else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close() }
      else focusMenuItem(event, menu.current)
    },
  }, rowMenu ? h(ConversationActions, { key: active.mainId, item: active, access, open: isOpen, close, removal }, buttons,
    onFork ? h(ConversationForkAction, { item: active, onFork, close }) : null) : [buttons, removal]), target.container) : null

  const dragProps = (entry, section) => {
    if (!writable || busy || !(organization.view === 'grouped' || section.id === 'pinned')) return {}
    const draggable = entry.group ? entry.group.id !== 'ungrouped' : Boolean(entry.item?.placement)
    const sideOf = event => {
      const box = event.currentTarget.getBoundingClientRect()
      return event.clientY < box.top + box.height / 2 ? 'before' : 'after'
    }
    const accepts = () => drag.current && drag.current.key !== entry.key && (drag.current.group
      ? entry.group && entry.group.id !== 'ungrouped' : entry.group || entry.item?.placement)
    return { draggable, 'data-drop': drop?.key === entry.key ? drop.side : undefined,
      onDragStart: event => {
        if (!draggable) return
        if (isOpen) close()
        drag.current = { ...entry, revision: organization.revision }
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-conversation-navigation', 'move')
      },
      onDragOver: event => {
        if (!accepts()) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        const side = drag.current.item && entry.group ? 'inside' : sideOf(event)
        if (drop?.key !== entry.key || drop.side !== side) setDrop({ key: entry.key, side })
      },
      onDragEnd: () => { drag.current = null; setDrop(null) },
      onDrop: event => {
        if (!accepts()) return
        event.preventDefault()
        const { item, group, revision, key } = drag.current
        drag.current = null
        setDrop(null)
        const side = sideOf(event)
        const label = t('Move to {name}', { name: entry.name })
        if (group) controls.groupChange(groupPosition(group, entry.group, side), { key }, label, revision)
        else controls.change('conversation-organize', entry.group
          ? { ...rowIdentity(item), action: 'move', groupId: section.id }
          : rowPosition(item, section.id, entry.item, side), { key, groupId: section.id }, label, revision)
      } }
  }
  const renderRow = (item, section) => {
    const name = conversationTitle(item)
    const entry = { item, key: item.mainId, name }
    const current = item.conversationId === selected
    const editHere = editing && editing.mainId === item.mainId && editing.conversationId === item.conversationId
    const options = canEdit(item) || managed && item.placement || extraActions || (access || onFork) && item.mainId && item.conversationId
    return h('div', { key: item.conversationId, className: 'bt-conversation-item' },
      h('div', { ...dragProps(entry, section), className: 'bt-conversation-tools', hidden: Boolean(editHere), 'data-selected': current || undefined },
        h('button', { ...(options ? menuProps(entry) : {}), type: 'button', className: `bt-conversation-row${current ? ' is-selected' : ''}`,
          'data-nav-key': item.mainId, 'aria-current': current ? 'page' : undefined, title: name,
          onClick: () => { if (isOpen) close(); onSelect(item.conversationId) } },
        item.placement?.unread ? h('span', { className: 'bt-conversation-unread', role: 'img', 'aria-label': t('Unread') }) : null,
        h('span', { className: 'bt-conversation-title' }, name)),
        options ? moreButton(entry) : null),
      editHere ? h(RenameField, { item: editing, onSave: onRename, onCancel: () => setEditing(null) }) : null)
  }
  const groupEditor = () => h(GroupEditor, { group: controls.edit.group, onSave: controls.saveEdit,
    onCancel: controls.cancelEdit, disabled: controls.blocked })
  const sectionHeader = section => {
    const { group, name } = section
    if (!group) return name ? h('div', { className: 'bt-conversation-heading bt-conversation-section-title' },
      h(section.id === 'pinned' ? PinIcon : FolderIcon), h('span', { title: name }, name)) : null
    if (controls.edit?.group?.id === group.id) return groupEditor()
    const entry = { name, group, key: group.id }
    const toggle = () => controls.groupChange({ action: 'collapse', groupId: group.id, collapsed: !group.collapsed }, { key: group.id }, name)
    return h('div', { ...dragProps(entry, section), className: 'bt-conversation-tools bt-conversation-folder' },
      h('button', { ...(writable ? menuProps(entry) : {}), type: 'button', 'data-nav-key': group.id, className: 'bt-conversation-toggle',
        disabled: !writable || busy, 'aria-expanded': !group.collapsed, title: name, onClick: toggle },
      writable ? h(ChevronRightIcon) : h(FolderIcon),
      h('span', null, name), h('small', null, group.visibleCount)), writable ? moreButton(entry) : null)
  }
  if (!wide) return null
  const viewEntry = { key: 'view', name: t('Conversation view') }
  return h('section', { ref: root, className: 'bt-conversation-nav', 'aria-label': t('Conversations'), 'aria-busy': controls.pending },
    h('div', { className: 'bt-conversation-heading bt-conversation-bar' }, h('span', null, t('Conversations')),
      search && access ? h('button', { type: 'button', className: 'bt-conversation-tool', 'data-nav-key': 'search',
        'aria-label': t('Search conversations'), 'aria-haspopup': 'dialog', 'aria-keyshortcuts': 'Control+k Meta+k',
        title: t('Search conversations'), disabled: busy,
        onClick: event => search.open(event.currentTarget) }, h(SearchIcon)) : null,
      writable ? h('button', { ...menuProps(viewEntry), type: 'button', 'data-nav-key': 'view', className: 'bt-conversation-view',
        'aria-label': viewEntry.name, title: [viewEntry.name, names[organization.view]].join(' · '), disabled: busy,
        onClick: event => isOpen && target?.key === 'view' ? close() : showMenu(event, viewEntry) },
      h(SlidersIcon), h('span', null, names[organization.view]), h(ChevronDownIcon)) : null,
      writable ? h('button', { type: 'button', 'data-nav-key': 'create', className: 'bt-conversation-tool',
        'aria-label': t('New conversation group'), title: t('New conversation group'), disabled: busy,
        onClick: event => controls.editGroup(null, event.currentTarget) }, h(PlusIcon)) : null),
    controls.feedbackView,
    writable && archiveUndo ? h(ArchiveNotice, { undo: archiveUndo, onDismiss: dismissUndo, onRestore, busy }) : null,
    writable ? h(RemovedAttention, { items: organization.attention, title: conversationTitle, onRestore, busy }) : null,
    controls.edit && !controls.edit.group ? groupEditor() : null,
    sections.map(section => h('div', { key: section.id, className: 'bt-conversation-section' }, sectionHeader(section),
      section.group?.collapsed ? null : section.items.map(item => renderRow(item, section)))),
    onMore ? h('button', { type: 'button', className: 'bt-conversation-load', disabled: busy,
      onClick: async () => {
        setLoading(true)
        try { await onMore() } finally { setLoading(false) }
      } }, t('Load more')) : null,
    writable && access ? h(RemovedConversations, { organization, access, title: conversationTitle, onRestore, busy }) : null,
    popup, controls.dialog)
}

export const CONVERSATION_NAV_CSS = `${CONVERSATION_ACTIONS_CSS}${REMOVED_CSS}${CONVERSATION_SEARCH_CSS}
.bt-conversation-nav{display:flex;flex-direction:column;min-width:0;gap:4px;padding:0 0 4px;box-sizing:border-box;container:bt-chats/inline-size}
.bt-conversation-heading{padding:4px 8px;color:var(--bt-ink-2);font:500 13px/18px var(--bt-font)}
.bt-conversation-item{min-width:0}
.bt-conversation-load{align-self:start;min-height:32px;padding:4px 8px;border:0;border-radius:var(--bt-radius-input);background:transparent;color:var(--bt-ink-2);font:500 13px/18px var(--bt-font);cursor:pointer}
.bt-conversation-load:hover{color:var(--bt-ink);background:var(--bt-surface-hover,var(--bt-hover))}
.bt-conversation-tools:not([hidden]),.bt-conversation-edit{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;min-width:0;min-height:36px;border-radius:var(--bt-radius-row)}
.bt-conversation-tools:is(:hover,:focus-within,:has(>.bt-conversation-more[aria-expanded=true])){background:var(--bt-surface-hover)}
.bt-conversation-nav .bt-conversation-tools[data-selected]{background:var(--bt-active)}
.bt-conversation-tools .bt-conversation-row,.bt-conversation-tool{box-sizing:border-box;min-width:0;border:0;border-radius:var(--bt-radius-input);background:transparent;color:var(--bt-ink);font:400 var(--bt-font-body)/var(--bt-line-heading) var(--bt-font);cursor:pointer}
.bt-conversation-tools .bt-conversation-row{display:flex;align-items:center;gap:8px;text-align:start;min-height:36px;padding:8px 12px}
.bt-conversation-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.bt-conversation-tools .bt-conversation-row.is-selected,.bt-conversation-tools .bt-conversation-row:hover{background:transparent}
.bt-conversation-tools .bt-conversation-row.is-selected{color:var(--bt-accent-text);font-weight:600}
.bt-conversation-tool{display:grid;place-items:center;height:32px;width:32px;color:var(--bt-ink-2);padding:0;flex:none}
.bt-conversation-tool svg{width:16px;height:16px}
.bt-conversation-tool:disabled{opacity:.5;cursor:default}
.bt-conversation-tool:is(:hover:enabled,[aria-expanded=true]){color:var(--bt-ink);background:var(--bt-surface-hover,var(--bt-hover))}
.bt-conversation-tools .bt-conversation-more{margin-inline-end:4px}
.bt-conversation-more:is(:hover:enabled,[aria-expanded=true]){background:var(--bt-surface-raised,var(--bt-main));color:var(--bt-ink);box-shadow:var(--bt-shadow-sm)}
.bt-conversation-edit{grid-template-columns:minmax(0,1fr) auto auto;gap:4px}
.bt-conversation-edit input{width:100%;min-width:0;box-sizing:border-box;min-height:36px;border:1px solid var(--bt-line-2);border-radius:var(--bt-radius-input);background:var(--bt-main);color:var(--bt-ink);font:400 14px/20px var(--bt-font);padding:4px 8px}
.bt-conversation-edit [role=alert]{grid-column:1/-1;color:var(--bt-ink);font-size:12px;line-height:18px;overflow-wrap:anywhere;padding:4px 8px;border-inline-start:2px solid var(--bt-danger)}
.bt-conversation-menu.bt-menu{min-width:0;overflow:auto;overscroll-behavior:contain;background:var(--bt-surface-raised,var(--bt-card));box-shadow:var(--bt-shadow-md,var(--bt-glass-shadow))}
.bt-conversation-menu.bt-menu button{min-height:36px;gap:10px;overflow-wrap:anywhere}
.bt-conversation-nav :is(button,input):focus-visible,.bt-conversation-menu button:focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:-2px}
.bt-conversation-bar,.bt-conversation-section-title,.bt-conversation-toggle,.bt-conversation-view{display:flex;align-items:center;min-width:0;gap:8px}
.bt-conversation-bar{padding:0 0 0 8px;min-height:32px;gap:4px;color:var(--bt-ink);font:600 14px/20px var(--bt-font)}
.bt-conversation-bar>span{margin-inline-end:auto}
.bt-sidebar-conversations .bt-conversation-bar{padding-inline:4px;gap:4px}
.bt-sidebar-conversations .bt-conversation-bar>span,.bt-sidebar-conversations .bt-conversation-bar:not(:has(button)){display:none}
.bt-sidebar-conversations .bt-conversation-bar [data-nav-key=create]{margin-inline-start:auto}
:is(.bt-conversation-bar,.bt-conversation-section-title,.bt-conversation-toggle,.bt-conversation-view)>span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-conversation-toggle,.bt-conversation-view{box-sizing:border-box;min-height:32px;border:0;padding:4px 8px;background:transparent;color:var(--bt-ink-2);border-radius:var(--bt-radius-input);font:500 13px/18px var(--bt-font);cursor:pointer}
.bt-conversation-toggle{text-align:start}
.bt-conversation-toggle:disabled{cursor:default}
.bt-conversation-toggle small{flex:none;color:var(--bt-ink-3);font:400 12px/16px var(--bt-font);font-variant-numeric:tabular-nums}
.bt-conversation-view{max-width:40%;gap:4px;font-size:12px}
.bt-sidebar-conversations .bt-conversation-view{max-width:calc(100% - 72px)}
.bt-conversation-view:is(:hover,[aria-expanded=true]){background:var(--bt-surface-hover,var(--bt-hover));color:var(--bt-ink)}
.bt-conversation-section{min-width:0;display:flex;flex-direction:column;gap:2px}
.bt-conversation-section+.bt-conversation-section{margin-block-start:8px}
.bt-conversation-section-title{min-height:24px}
:is(.bt-conversation-toggle,.bt-conversation-view,.bt-conversation-section-title) svg{width:14px;height:14px;flex:none}
.bt-conversation-view>svg:first-child{display:none}
.bt-conversation-nav .bt-conversation-folder{min-height:32px}
.bt-conversation-folder .bt-conversation-toggle[aria-expanded=true][aria-haspopup=menu]>svg{rotate:90deg}
.bt-conversation-folder:hover .bt-conversation-toggle:enabled{color:var(--bt-ink)}
.bt-conversation-section:has(.bt-conversation-folder,.bt-conversation-section-title) .bt-conversation-tools .bt-conversation-row{padding-inline-start:30px}
.bt-conversation-unread{flex:none;width:6px;height:6px;border-radius:var(--bt-radius-round);corner-shape:round;background:var(--bt-accent)}
.bt-conversation-tools .bt-conversation-row:has(.bt-conversation-unread){font-weight:600}
.bt-conversation-section:has(.bt-conversation-folder,.bt-conversation-section-title) .bt-conversation-unread{margin-inline-start:-14px}
.bt-conversation-tools[data-drop=before]{box-shadow:inset 0 2px var(--bt-accent)}
.bt-conversation-tools[data-drop=after]{box-shadow:inset 0 -2px var(--bt-accent)}
.bt-conversation-tools[data-drop=inside]{outline:2px solid var(--bt-accent);outline-offset:-2px}
@container bt-chats (width < 180px){
  .bt-conversation-view{flex:none;width:32px;justify-content:center;padding:0}
  .bt-conversation-view>svg:first-child{display:block;width:16px;height:16px}
  .bt-conversation-view>:not(:first-child){display:none}
}
.bt-conversation-review,.bt-conversation-confirm{font:400 13px/20px var(--bt-font);color:var(--bt-ink);background:var(--bt-main);overflow-wrap:anywhere;border:1px solid var(--bt-line-2);border-radius:var(--bt-radius-card);padding:12px}
.bt-conversation-review{position:sticky;top:0;z-index:1}
.bt-conversation-confirm{box-sizing:border-box;width:min(360px,calc(100vw - 32px));max-height:calc(100dvh - 32px);padding:20px}
.bt-conversation-confirm::backdrop{background:color-mix(in srgb,var(--bt-shadow-ink) 32%,transparent)}
.bt-conversation-confirm strong{font-size:15px}
.bt-conversation-confirm .bt-danger{color:var(--bt-danger)}
:is(.bt-conversation-review,.bt-conversation-confirm)>div{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:12px}
.bt-conversation-menu.bt-menu button{flex:none;text-align:start}
.bt-conversation-menu.bt-menu button:disabled{opacity:.6;cursor:default}
.bt-conversation-menu.bt-menu button[aria-haspopup] svg:last-child{margin-inline-start:auto}
@media (pointer:coarse){.bt-conversation-menu.bt-menu button{min-height:44px}.bt-conversation-nav .bt-conversation-edit input{font-size:16px}}
@media (hover:hover) and (pointer:fine){
  .bt-conversation-tools:has(>.bt-conversation-more){grid-template-columns:minmax(0,1fr)}
  .bt-conversation-tools>.bt-conversation-more{position:absolute;inset-inline-end:0;inset-block:0;margin-block:auto}
  .bt-conversation-tools:not(:hover,:focus-within)>.bt-conversation-more:not([aria-expanded=true]){opacity:0;pointer-events:none}
  .bt-conversation-tools>:first-child:has(+.bt-conversation-more){padding-inline-end:40px}
}
@media (prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-conversation-nav :is(.bt-conversation-tools,.bt-conversation-tool,.bt-conversation-view){transition:background-color var(--bt-duration-fast) var(--bt-ease-out),color var(--bt-duration-fast) var(--bt-ease-out),opacity var(--bt-duration-fast) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-conversation-folder .bt-conversation-toggle>svg{transition:rotate var(--bt-duration-base) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) .bt-conversation-tool:enabled:active{scale:.94;transition:scale var(--bt-duration-fast) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) .bt-conversation-tools:is(:hover,:focus-within)>.bt-conversation-more:not([aria-expanded=true]) svg{animation:bt-conversation-more-in var(--bt-duration-base) var(--bt-ease-out)}
}
@keyframes bt-conversation-more-in{from{translate:4px 0}}
body[data-bt-motion=quiet] :is(.bt-conversation-tools,.bt-conversation-menu){animation:none!important;transition:none!important}
@media (prefers-reduced-motion:reduce){:is(.bt-conversation-tools,.bt-conversation-menu){animation:none!important;transition:none!important}}
`
