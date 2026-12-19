// Adapted from DS Bot v0.3.8 (Apache-2.0), ds-bot/src/client/{folder-menu,model-menu}.js.
import { createElement as h, Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusMenuItem, useAnchoredMenu } from './anchored-menu.js'
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, FolderIcon, PencilIcon } from './icons.js'
import { t } from './i18n.js'

// The last segment of a host path, Windows or POSIX; a root keeps its own spelling.
export const folderName = path => String(path).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(path)

const Tick = ({ on }) => h('span', { className: 'bt-model-tick', 'aria-hidden': true }, on ? h(CheckIcon) : null)

// A one-time choice belongs to the next accepted message. An empty pick restores the saved default.
export function FolderMenu({ value, defaultPath, group = false, team = false, actions, run, onPick, onNativePick,
  oneTime = false, wide = false, compact = false, disabled = false, dismiss = false, fallbackLabel, label,
  renderTrigger, renderChoices, minWidth, onOpen, choicesLoading = false }) {
  const { isOpen, shownPlace, leaving, button, menu, open, close } = useAnchoredMenu({ compact, minWidth, dismiss: dismiss || disabled })
  const id = useId()
  const [info, setInfo] = useState(null)
  const [view, setView] = useState('list')
  const [draft, setDraft] = useState('')
  const [listing, setListing] = useState(null)
  const [problem, setProblem] = useState('')
  const [loading, setLoading] = useState(false)
  const browseRequest = useRef(0)
  const folderRequest = useRef(0)
  const currentPath = value ?? defaultPath
  const scope = oneTime && value ? t('Next message only') : undefined
  const fallback = fallbackLabel ?? (group ? t("Each Worker's own folder") : t('SuperAgent workspace'))
  const menuLabel = label ?? (team ? t('SuperAgent workspace') : t('Working folder'))
  const menuItems = () => [...(menu.current?.querySelectorAll('button[role^="menuitem"]:not(:disabled)') ?? [])]
  const showProblem = reason => setProblem(reason?.message ?? String(reason))
  const waiting = choicesLoading || Boolean(renderChoices && actions && loading)
  useLayoutEffect(() => {
    if (actions || !isOpen || view === 'list') return
    browseRequest.current++
    close()
  }, [Boolean(actions), isOpen, view])
  useLayoutEffect(() => {
    if (!isOpen || !shownPlace || menu.current !== document.activeElement && menu.current?.contains(document.activeElement)) return
    if (waiting && view === 'list') { menu.current?.focus(); return }
    const selected = menu.current?.querySelector('input, [aria-checked=true]:not(:disabled)') ?? menuItems()[0]
    ;(selected ?? menu.current)?.focus()
  }, [isOpen, Boolean(shownPlace), view, listing, info, waiting])
  const onKeyDown = event => {
    if (event.defaultPrevented) return
    if (event.key === 'Tab' && isOpen) {
      if (view === 'type' && menu.current?.contains(event.target)) {
        // The parent dialog's focus trap sees this portal as outside its DOM tree.
        event.preventDefault()
        event.stopPropagation()
        const next = event.shiftKey ? event.target.previousElementSibling : event.target.nextElementSibling
        if (next && !next.disabled) {
          next.focus()
          return
        }
      }
      close()
      return
    }
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    focusMenuItem(event, menu.current)
  }
  const toggle = () => {
    if (disabled || dismiss) return
    if (isOpen) { close(); return }
    browseRequest.current++
    setView('list')
    setProblem('')
    onOpen?.()
    const request = ++folderRequest.current
    setInfo(null)
    setLoading(Boolean(actions))
    if (actions) {
      void Promise.resolve(actions.folders()).then(result => {
        if (request === folderRequest.current) setInfo(result)
      }).catch(error => {
        if (request === folderRequest.current) showProblem(error)
      }).finally(() => {
        if (request === folderRequest.current) setLoading(false)
      })
    }
    open()
  }
  const choose = (path) => {
    if (!actions || disabled || dismiss) return
    close()
    const selection = oneTime && path === defaultPath ? '' : path
    if (renderChoices || selection !== (value ?? '')) void onPick(selection)
  }
  const browse = async path => {
    const request = ++browseRequest.current
    setProblem('')
    try {
      const next = await actions.folderList(path)
      if (request !== browseRequest.current) return
      setListing(next)
      setView('browse')
    } catch (error) {
      if (request === browseRequest.current) showProblem(error)
    }
  }
  const pickNative = () => {
    close()
    if (onNativePick) void onNativePick()
    else void run(Promise.resolve(actions.folderPick()).then(path => (path ? onPick(path) : undefined)))
  }
  const typed = () => {
    const path = draft.trim()
    if (path !== '') choose(path)
  }
  const known = (info?.folders ?? []).filter(folder => team || folder.path !== defaultPath || folder.path === value)
  const folders = value && !known.some(folder => folder.path === value) ? [{ path: value, title: folderName(value) }, ...known] : known
  const choices = !shownPlace ? null : renderChoices ? renderChoices({ close, trigger: button.current, loading }) : h(Fragment, null,
    team ? null : h('button', { type: 'button', role: 'menuitemradio', tabIndex: -1, 'aria-checked': !value,
      title: group ? undefined : defaultPath ?? info?.team ?? undefined, onClick: () => choose('') },
      h('span', { className: 'bt-folder-copy' }, h('span', { className: 'bt-menu-label' }, fallback),
        defaultPath ? h('span', { className: 'bt-folder-path' }, defaultPath) : null), h(Tick, { on: !value })),
    oneTime || folders.length > 0 ? h('div', { className: 'bt-model-group', role: 'presentation' },
      oneTime ? t('Next message only') : t('Folders')) : null,
    folders.map(folder => h('button', { key: folder.path, type: 'button', role: 'menuitemradio', tabIndex: -1, 'aria-checked': folder.path === value, title: folder.path, onClick: () => choose(folder.path) },
      h('span', { className: 'bt-folder-copy' }, h('span', { className: 'bt-menu-label' }, folder.title), h('span', { className: 'bt-folder-path' }, folder.path)),
      h(Tick, { on: folder.path === value }))),
    h('div', { className: 'bt-menu-sep', role: 'separator' }))
  const listView = h('div', { key: 'list', className: 'bt-folder-view' }, choices, actions ? h(Fragment, null,
    loading ? h('div', { className: 'bt-model-none', role: 'status' }, t('Loading…')) : null,
    info?.picker === 'native' ? h('button', { type: 'button', role: 'menuitem', tabIndex: -1, onClick: pickNative }, h(FolderIcon), h('span', { className: 'bt-menu-label' }, t('Choose a folder…'))) : null,
    info?.picker === 'browse' ? h('button', { type: 'button', role: 'menuitem', tabIndex: -1, onClick: () => browse(currentPath) }, h(FolderIcon), h('span', { className: 'bt-menu-label' }, t('Browse folders…'))) : null,
    h('button', { type: 'button', role: 'menuitem', tabIndex: -1, onClick: () => { browseRequest.current++; setDraft(currentPath ?? ''); setView('type') } }, h(PencilIcon), h('span', { className: 'bt-menu-label' }, t('Enter a path…')))) : null)
  const typeView = h('div', { key: 'type', className: 'bt-folder-view' },
    h('button', { type: 'button', role: 'menuitem', className: 'bt-folder-back', onClick: () => setView('list') }, h(ChevronLeftIcon), h('span', { className: 'bt-menu-label' }, t('Back'))),
    h('input', {
      className: 'bt-folder-input', value: draft, spellCheck: false, 'aria-label': t('Folder path'), placeholder: t('Full path of a folder'),
      onChange: event => setDraft(event.target.value),
      onKeyDown: event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        typed()
      },
    }),
    h('button', { type: 'button', role: 'menuitem', className: 'bt-folder-use', disabled: draft.trim() === '', onClick: typed }, t('Use this folder')))
  const parent = listing?.crumbs?.length > 1 ? listing.crumbs.at(-2) : undefined
  const inside = listing?.entries?.filter(entry => !entry.hidden) ?? []
  const browseView = listing ? h('div', { key: `browse:${listing.path}`, className: 'bt-folder-view' },
    h('button', { type: 'button', role: 'menuitem', className: 'bt-folder-back', onClick: () => { browseRequest.current++; setView('list') } }, h(ChevronLeftIcon), h('span', { className: 'bt-menu-label' }, t('Back'))),
    h('div', { className: 'bt-folder-path bt-folder-here' }, listing.path),
    parent ? h('button', { type: 'button', role: 'menuitem', title: parent.path, onClick: () => browse(parent.path) }, h(FolderIcon), h('span', { className: 'bt-menu-label' }, t('Up one level'))) : null,
    inside.map(entry => h('button', { key: entry.path, type: 'button', role: 'menuitem', onClick: () => browse(entry.path) },
      h(FolderIcon), h('span', { className: 'bt-menu-label' }, entry.name), h(ChevronRightIcon))),
    inside.length === 0 ? h('div', { className: 'bt-model-none' }, t('No folders inside.')) : null,
    listing.truncated ? h('div', { className: 'bt-folder-path bt-folder-here' }, t('Some folders are not shown.')) : null,
    h('div', { className: 'bt-menu-sep', role: 'separator' }),
    h('button', { type: 'button', role: 'menuitem', className: 'bt-folder-use', onClick: () => choose(listing.path) }, t('Use this folder'))) : null
  const shownView = view === 'type' ? typeView : view === 'browse' && browseView ? browseView : listView
  const trigger = {
    ref: button, type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': isOpen, 'aria-controls': isOpen ? id : undefined,
    'aria-disabled': disabled || undefined, onClick: toggle,
    onKeyDown: event => {
      if (!isOpen && !disabled && !dismiss && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault(); toggle()
      } else if (isOpen) onKeyDown(event)
    },
  }
  return h(Fragment, null,
    renderTrigger ? renderTrigger(trigger) : h('button', { ...trigger,
      className: compact ? 'bt-round bt-folder-trigger' : 'bt-model-trigger bt-folder-trigger', 'data-wide': wide || undefined,
      'aria-label': `${menuLabel}: ${currentPath ?? fallback}`, 'aria-description': scope,
      title: scope ? `${currentPath} · ${scope}` : currentPath ?? menuLabel },
    compact ? h(FolderIcon) : h(Fragment, null, h('span', { className: 'bt-model-copy' },
      h('span', { className: 'bt-model-name' }, currentPath ? folderName(currentPath) : fallback, scope ? ` · ${scope}` : null),
      currentPath ? h('span', { className: 'bt-model-provider' }, currentPath) : null), h(ChevronDownIcon, { className: 'bt-model-caret' }))),
    shownPlace ? createPortal(h('div', { ref: menu, id, className: `bt-menu bt-folder-menu${shownPlace.bottom !== undefined ? ' bt-menu-up' : ''}`,
      role: 'menu', tabIndex: -1, 'aria-label': menuLabel, style: shownPlace, 'data-leaving': leaving || undefined,
      'aria-hidden': leaving || undefined, inert: leaving, onKeyDown },
      shownView,
      problem ? h('div', { className: 'bt-folder-error', role: 'alert' }, problem) : null), document.body) : null)
}

export const FOLDER_CSS = `
.bt-menu.bt-folder-menu{min-width:0;overflow:auto;scrollbar-width:thin}
.bt-folder-trigger:focus-visible,.bt-menu.bt-folder-menu :is(button,input):focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-folder-view{display:flex;flex-direction:column;gap:2px;animation:bt-veil-in .14s ease-out}
.bt-model-group{flex:none;padding:8px 8px 2px;font-size:11px;line-height:14px;font-weight:500;color:var(--bt-ink-3)}
.bt-model-group:first-child{padding-top:2px}
.bt-model-none{padding:8px;font-size:13px;line-height:18px;color:var(--bt-ink-2)}
.bt-folder-copy{flex:1;display:flex;flex-direction:column;min-width:0}
.bt-folder-copy .bt-menu-label{flex:none}
.bt-folder-path{min-width:0;font-size:11px;line-height:14px;color:var(--bt-ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-folder-here{padding:0 8px 4px;white-space:normal;overflow-wrap:anywhere}
.bt-menu .bt-folder-back{color:var(--bt-ink-2);font-weight:500}
.bt-folder-input{height:30px;margin:2px 4px;padding:0 8px;border:1px solid var(--bt-line-2);border-radius:8px;background:var(--bt-main);color:var(--bt-ink);font:inherit;font-size:13px;outline:none;box-sizing:border-box}
.bt-folder-input:focus{border-color:var(--bt-accent)}
.bt-menu .bt-folder-use{justify-content:center;font-weight:500;color:var(--bt-accent)}
.bt-menu .bt-folder-use:disabled{color:var(--bt-ink-3);cursor:default;background:none}
.bt-folder-trigger[aria-disabled=true]{opacity:.6;cursor:default}
.bt-folder-error{padding:4px 8px;font-size:12px;line-height:16px;color:var(--bt-danger);overflow-wrap:anywhere}
body[data-bt-motion=quiet] :is(.bt-folder-menu,.bt-folder-view,.bt-folder-trigger,.bt-folder-trigger .bt-model-caret){animation:none!important;transition:none!important}
@media (prefers-reduced-motion:reduce){:is(.bt-folder-menu,.bt-folder-view,.bt-folder-trigger,.bt-folder-trigger .bt-model-caret){animation:none!important;transition:none!important}}
`
