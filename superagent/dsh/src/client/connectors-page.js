// A service keeps its identity when a sign-in moves it from discovery to Connected.
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cliSetupText, ConnectorMark, ConnectorRow, AddMenu, openSignIn, SignInPanel, useAutoOpenCliSignIn } from './connectors.js'
import { useMorph } from './motion.js'
import { reserveWindow } from './open-window.js'
import { ChevronLeftIcon, ChevronRightIcon, CheckIcon, PlusIcon, SearchIcon } from './icons.js'
import { hostText, t } from './i18n.js'

const CATEGORIES = [['dev', 'Developer'], ['docs', 'Docs & files'], ['work', 'Work'], ['design', 'Design'], ['data', 'Data'], ['commerce', 'Commerce'], ['search', 'Search']]
const FEATURED = ['github', 'mail', 'notion', 'linear', 'figma', 'slack']
const PREVIEW = 6

const matches = (query, ...texts) => query === '' || texts.join(' ').toLowerCase().includes(query.toLowerCase())

// Loading an already connected row should not replay the completion feedback.
function useJustConnected(state) {
  const last = useRef(state)
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    const was = last.current
    last.current = state
    if (state !== 'ready' || was === 'ready') { setFresh(false); return undefined }
    setFresh(true)
    const timer = setTimeout(() => setFresh(false), 300)
    return () => clearTimeout(timer)
  }, [state])
  return fresh
}

function AppIcon({ app, size = 36 }) {
  return h('span', { className: 'bt-app-icon', style: { width: size, height: size } }, h(ConnectorMark, { connector: app }))
}

function tileStatus(app) {
  if (app.pending) return t('Waiting for sign-in…')
  if (app.state === 'ready') return app.account ?? null
  if (app.state === 'connecting') {
    return cliSetupText(app.cli?.setup) ?? t('Connecting…')
  }
  if (app.state === 'needs-sign-in') return t('Sign in again')
  if (app.state === 'needs-client') return t('This service needs an app client ID')
  if (app.state === 'error') return t('Could not connect: {error}', { error: hostText(app.error ?? '') })
  return null
}

function AppTile({ app, actions, onOpen, readOnly = false }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const fresh = useJustConnected(app.state)
  useAutoOpenCliSignIn(app, !readOnly && app.auth?.kind === 'cli')
  const run = (task, after, failed) => {
    setBusy(true); setError(null)
    return Promise.resolve(task).then(value => after?.(value), (failure) => { failed?.(failure); setError(failure?.message ?? String(failure)) }).finally(() => setBusy(false))
  }
  // Connects in place when no form is needed; a browser sign-in gets its window
  // inside the click so it is not blocked.
  const connect = () => {
    if (readOnly) return undefined
    const auth = app.auth ?? {}
    if (app.id === 'x' || app.id === 'mail' || auth.kind === 'key' || (auth.kind === 'oauth' && auth.token && !auth.client?.id)) return onOpen()
    if (auth.kind === 'cli') {
      if (app.state === 'off' || app.mode === 'api' || app.mode === 'oauth') return onOpen()
      const win = reserveWindow()
      return void run(actions.connectorConnect(app.id, { mode: 'cli' }), view => openSignIn(win, app.id, view), (failure) => { win.close(); onOpen(failure?.message ?? String(failure)) })
    }
    if (auth.kind === 'oauth') {
      const win = reserveWindow()
      return void run(actions.connectorConnect(app.id, {}), view => openSignIn(win, app.id, view), () => win.close())
    }
    return void run(actions.connectorConnect(app.id, {}))
  }
  const ready = app.state === 'ready' && !app.pending
  const off = app.state === 'off'
  const installingCli = app.state === 'connecting' && Boolean(app.cli?.setup) && !app.pending
  const status = error ? hostText(error) : tileStatus(app) || (app.about && t(app.about))
  const canRetry = app.state === 'error'
  const canCliSignIn = app.state === 'needs-sign-in' && app.auth?.kind === 'cli'
  const label = busy
    ? t('Connecting…')
    : ready
      ? t('Connected')
      : off
        ? t('Connect')
        : installingCli
          ? t('Cancel')
          : canRetry
            ? t('Try again')
            : app.state === 'needs-sign-in'
              ? t('Sign in again')
              : t('Open')
  const actionDisabled = busy || (readOnly && (off || canRetry || canCliSignIn || installingCli))
  const press = () => {
    if (actionDisabled) return undefined
    if (off || canCliSignIn) return connect()
    if (installingCli) return void run(actions.connectorCancel(app.id))
    if (canRetry) {
      if (app.auth?.kind === 'cli') return connect()
      return void run(actions.connectorRetry(app.id), undefined, (failure) => onOpen(failure?.message ?? String(failure)))
    }
    return onOpen()
  }
  const signIn = readOnly ? undefined : app.pending?.kind
  const tile = useRef(null)
  useMorph(tile, typeof ResizeObserver === 'function' ? signIn ?? '' : '')
  return h('div', { ref: tile, className: 'bt-app', 'data-service': app.id, 'data-state': app.state,
    'data-fresh': fresh ? '' : undefined, 'data-error': error ? '' : undefined, 'data-signing': signIn ? '' : undefined },
    h('button', { type: 'button', className: 'bt-app-main', onClick: () => onOpen() },
      h(AppIcon, { app }),
      h('span', { className: 'bt-app-text' },
        h('span', { className: 'bt-app-name' }, app.name, app.custom ? h('span', { className: 'bt-tag' }, t('Added')) : null),
        status ? h('span', { className: 'bt-app-status', title: status }, status) : null)),
    signIn ? null : h('button', { type: 'button', className: ready ? 'bt-app-btn bt-app-btn-done' : 'bt-app-btn',
      'aria-label': label + ' · ' + app.name, disabled: actionDisabled, onClick: press },
      ready ? h(CheckIcon) : null, label),
    signIn ? h(SignInPanel, { connector: app, actions, run }) : null)
}

export function catalogEntries(catalog) {
  // The service dispatcher addresses the first matching ID, never a display name.
  const entries = new Map()
  for (const entry of catalog) if (!entries.has(entry.id)) entries.set(entry.id, entry)
  return [...entries.values()]
}

function catalogGroups(catalog) {
  const attention = []
  const connected = []
  const available = []
  for (const entry of catalogEntries(catalog)) {
    const app = entry.id === 'mail' ? { ...entry, name: t('Mailbox'), category: 'work' }
      : entry.id === 'amap' ? { ...entry, name: t('Amap') } : entry
    if (app.pending || ['error', 'needs-client', 'needs-sign-in', 'connecting'].includes(app.state)) attention.push(app)
    else if (app.state === 'ready') connected.push(app)
    else available.push(app)
  }
  return { attention, connected, available }
}

// One keyed list keeps the same focused tile and sign-in form across status changes.
function Grid({ groups, actions, open, readOnly }) {
  return h('div', { className: 'bt-app-grid', 'data-tour': 'conn-grid' }, groups.flatMap(({ id, title, apps, onAll }) => {
    if (!apps.length) return []
    const more = onAll && apps.length > PREVIEW
    const rows = (more ? apps.slice(0, PREVIEW) : apps).map(app => h(AppTile, {
      key: 'app:' + app.id, app, actions, readOnly, onOpen: initialError => open(app.id, initialError),
    }))
    if (title) rows.unshift(h('div', { key: 'group:' + id, className: 'bt-app-section-head' },
      h('h3', null, title),
      more ? h('button', { type: 'button', className: 'bt-app-all', onClick: onAll }, t('See all')) : null))
    return rows
  }))
}

function Subview({ title, onBack, rootRef, children }) {
  return h('div', { ref: rootRef, className: 'bt-app-sub' },
    h('div', { className: 'bt-app-sub-head' },
      h('button', { type: 'button', className: 'bt-icon-btn', 'aria-label': t('Back'), onClick: onBack }, h(ChevronLeftIcon)),
      h('h3', null, title)),
    children)
}

function ConnectedSummary({ apps, count, onClick }) {
  if (count === 0) return null
  return h('button', { type: 'button', className: 'bt-app-summary', onClick },
    h('span', { className: 'bt-app-stack', 'aria-hidden': true }, apps.slice(0, 3).map(app => h(AppIcon, { key: app.id, app, size: 22 }))),
    h('span', null, t('{count} connected', { count })), h(ChevronRightIcon))
}

export function ConnectorsPage({ catalog, actions, readOnly, detail, initialService, addCustom, onBack }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [view, setView] = useState(() => initialService ? { app: initialService } : addCustom && !readOnly ? 'custom' : null)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState(null)
  const rootRef = useRef(null)
  const savedScroll = useRef(null)
  const scrollIntent = useRef(null)
  const scrollBox = () => rootRef.current?.closest?.('.bt-settings-scroll') ?? null
  useLayoutEffect(() => {
    const intent = scrollIntent.current
    if (!intent) return
    scrollIntent.current = null
    const box = scrollBox()
    if (!box) return
    const part = rootRef.current?.closest?.('[data-part]')
    const top = intent.kind === 'restore' && typeof intent.top === 'number'
      ? intent.top
      : (!part || part.previousElementSibling === null
        ? 0
        : part.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop)
    const clamped = Math.max(0, top)
    if (typeof box.scrollTo === 'function') box.scrollTo({ top: clamped, behavior: 'auto' })
    else box.scrollTop = clamped
  }, [view, category])
  const enterView = (next) => {
    if (view === null) savedScroll.current = scrollBox()?.scrollTop ?? null
    scrollIntent.current = { kind: 'top' }
    setView(next)
  }
  const selectCategory = (next) => {
    if (next !== category) scrollIntent.current = { kind: 'top' }
    setCategory(next)
  }
  const run = (task, onDone) => Promise.resolve(task).then((value) => { setError(null); onDone?.(value) }, failure => setError(failure?.message ?? String(failure)))
  const { attention, connected, available } = catalogGroups(catalog)
  const apps = [...attention, ...connected, ...available]
  const open = (id, initialError = null) => enterView({ app: id, ...(typeof initialError === 'string' && initialError !== '' ? { initialError } : {}) })
  const back = () => {
    if (onBack) return onBack()
    scrollIntent.current = { kind: 'restore', top: savedScroll.current }
    savedScroll.current = null
    setView(null)
  }
  const banner = error ? h('div', { className: 'bt-connector-error bt-connector-banner', role: 'alert' }, hostText(error)) : null

  const shown = view?.app ? apps.find(app => app.id === view.app) : null
  if (shown?.custom && editing && !readOnly) {
    const cancel = () => { setEditing(false); setError(null) }
    return h(Subview, { title: shown.name, onBack: cancel, rootRef }, banner,
      h('div', { className: 'bt-set-card bt-connectors-card' }, h(AddMenu, { actions, run, existing: shown,
        initialKind: shown.environmentId ? 'command' : 'url', onCancel: cancel })))
  }
  if (shown) {
    return h(Subview, { title: shown.name, onBack: back, rootRef },
      shown.custom && !readOnly && !shown.loginId ? h('button', { type: 'button', className: 'bt-soft',
        onClick: () => setEditing(true) }, t('Edit server')) : null,
      detail(shown, h('div', { className: 'bt-set-card bt-connectors-card bt-app-detail' },
        h(ConnectorRow, { connector: shown, actions, readOnly, initialError: view.initialError ?? null }))),
      shown.about && shown.state !== 'off' ? h('p', { className: 'bt-app-about' }, t(shown.about)) : null)
  }
  if (view === 'connected') {
    return h(Subview, { title: t('Connected'), onBack: back, rootRef }, banner,
      connected.length ? h(Grid, { groups: [{ apps: connected }], actions, open, readOnly })
        : h('p', { className: 'bt-app-empty' }, t('No connectors connected')))
  }
  if (view === 'custom') {
    return h(Subview, { title: t('Other MCP server'), onBack: back, rootRef }, banner,
      h('div', { className: 'bt-set-card bt-connectors-card' }, h(AddMenu, { actions, run, initialKind: 'url', onCancel: back, readOnly })))
  }

  let groups
  if (query.trim() || category) {
    const found = apps.filter(app => (!category || app.category === category)
      && matches(query.trim(), app.name, app.id, app.about ?? '', t(app.about ?? ''), app.account ?? ''))
    groups = [{ apps: found }]
  } else {
    const featured = FEATURED.map(id => available.find(app => app.id === id)).filter(Boolean)
    const others = available.filter(app => !FEATURED.includes(app.id))
    groups = [
      { id: 'attention', title: t('Needs attention'), apps: attention },
      { id: 'connected', title: t('Connected'), apps: connected },
      { id: 'custom', title: t('Other MCP server'), apps: others.filter(app => app.custom || app.category === 'custom') },
      { id: 'featured', title: t('Recommended'), apps: featured },
      ...CATEGORIES.map(([id, label]) => ({ id, title: t(label),
        apps: others.filter(app => !app.custom && app.category === id), onAll: () => selectCategory(id) })),
      { id: 'other', title: t('Other'), apps: others.filter(app => !app.custom && app.category !== 'custom'
        && !CATEGORIES.some(([id]) => id === app.category)) },
    ]
  }
  return h('div', { ref: rootRef, className: 'bt-apps' },
    banner,
    h('div', { className: 'bt-app-bar', 'data-tour': 'conn-search' },
      h('label', { className: 'bt-app-search' },
        h(SearchIcon),
        h('input', { type: 'search', 'aria-label': t('Search connectors'), placeholder: t('Search connectors'), value: query, onChange: e => setQuery(e.target.value) })),
      h('button', { type: 'button', className: 'bt-app-pill', disabled: readOnly, onClick: () => { if (!readOnly) enterView('custom') } }, h(PlusIcon), t('Custom')),
      h(ConnectedSummary, { apps: connected, count: connected.length, onClick: () => enterView('connected') })),
    h('div', { className: 'bt-app-chips', role: 'group', 'aria-label': t('Category') },
      [['', 'All'], ...CATEGORIES].map(([id, label]) => h('button', { key: id || 'all', type: 'button', 'aria-pressed': category === id, onClick: () => selectCategory(id) }, t(label)))),
    groups.some(group => group.apps.length) ? h(Grid, { groups, actions, open, readOnly })
      : h('p', { className: 'bt-app-empty', role: 'status' }, t(apps.length ? 'Nothing matches' : 'No connectors')))
}

export const CONNECTORS_PAGE_CSS = `
.bt-connector-sections{justify-self:start;max-width:100%;box-sizing:border-box}
.bt-connector-sections button{flex:1 0 auto;min-width:88px;padding-inline:12px}
.bt-source-access+.bt-source-access{border-top:1px solid var(--bt-line)}
.bt-source-access>summary{padding-block:8px;color:var(--bt-ink-2);cursor:pointer}
.bt-source-access>summary>span{display:inline-flex;vertical-align:middle;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;width:calc(100% - 20px);color:var(--bt-ink);font-weight:500}
.bt-source-access>summary:hover>span{color:var(--bt-accent-text)}
.bt-source-access[open]{padding-block-end:12px}
.bt-apps{display:flex;flex-direction:column;gap:12px;min-width:0;container-type:inline-size}
.bt-app-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bt-app-search{flex:1 1 200px;min-width:0;display:flex;align-items:center;gap:8px;height:36px;padding:0 12px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-surface-soft);color:var(--bt-ink-2);cursor:text}
.bt-app-search:focus-within{border-color:var(--bt-focus);outline:1px solid var(--bt-focus)}
.bt-connector-page .bt-app-search input:focus-visible{outline:none}
.bt-app-search svg{flex:none;width:15px;height:15px}
.bt-app-search input{flex:1;min-width:0;border:0;outline:none;background:none;color:var(--bt-ink);font:inherit;font-size:13px}
.bt-app-pill,.bt-app-summary{flex:none;display:inline-flex;align-items:center;gap:6px;min-height:34px;max-width:100%;padding:0 12px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-surface-raised);color:var(--bt-ink);font:inherit;font-size:var(--bt-ps-small);cursor:pointer}
.bt-app-pill:enabled:hover,.bt-app-summary:hover{background:var(--bt-hover)}
.bt-app-pill:disabled{cursor:default;opacity:.5}
.bt-app-pill svg{width:14px;height:14px}
.bt-app-summary{padding:0 10px 0 6px;border-color:transparent;background:none;color:var(--bt-ink-2)}
.bt-app-summary svg{width:12px;height:12px}
.bt-app-stack{display:inline-flex}
.bt-app-stack .bt-app-icon{border-radius:6px;box-shadow:0 0 0 1.5px var(--bt-main)}
.bt-app-stack .bt-app-icon+.bt-app-icon{margin-left:-6px}
.bt-app-stack .bt-app-icon svg,.bt-app-stack .bt-connector-mono{width:13px;height:13px;font-size:9px}
.bt-app-chips{display:flex;flex-wrap:wrap;gap:4px}
.bt-app-chips button{min-height:28px;padding:0 10px;border:0;border-radius:var(--bt-radius-pill);background:none;color:var(--bt-ink-2);font:inherit;font-size:var(--bt-ps-small);cursor:pointer}
.bt-app-chips button:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-app-chips button[aria-pressed=true]{background:var(--bt-active);color:var(--bt-accent-text);font-weight:500}
.bt-app-section{display:flex;flex-direction:column;gap:4px}
.bt-app-section-head{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;min-height:28px}
.bt-app-section-head:not(:first-child){margin-top:var(--bt-ps-gap)}
.bt-app-section-head h3{margin:0;font-size:var(--bt-font-heading);line-height:var(--bt-line-control);font-weight:600}
.bt-app-all{display:inline-flex;align-items:center;min-height:28px;border:0;border-radius:var(--bt-radius-tag);background:none;padding:0 8px;color:var(--bt-ink-2);font:inherit;font-size:var(--bt-ps-small);cursor:pointer}
.bt-app-all:hover{color:var(--bt-ink);background:var(--bt-hover)}
.bt-app-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 32px;align-items:start;min-width:0}
@container (max-width:560px){.bt-app-grid{grid-template-columns:minmax(0,1fr)}}
.bt-app{position:relative;display:flex;align-items:center;gap:8px;min-width:0;min-height:60px;padding:8px 10px;border-radius:var(--bt-radius-row);box-sizing:border-box}
.bt-app:is(:hover,:focus-within){background:var(--bt-hover)}
.bt-app-main{flex:1;min-width:0;display:flex;align-items:center;gap:12px;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.bt-app-icon{--bt-mark-ink:var(--bt-ink);flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:var(--bt-radius-input);background:var(--bt-card);box-shadow:inset 0 0 0 .5px var(--bt-line-2)}
.bt-app-icon svg{width:22px;height:22px}
.bt-app-text{min-width:0;display:flex;flex-direction:column;gap:1px}
.bt-app-name{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:var(--bt-font-body);line-height:20px;font-weight:500;color:var(--bt-ink);overflow-wrap:anywhere}
.bt-app-status{font-size:var(--bt-font-small);line-height:16px;color:var(--bt-ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-app:is([data-state=needs-sign-in],[data-state=needs-client]) .bt-app-status{color:var(--bt-warn);white-space:normal}
.bt-app[data-state=error] .bt-app-status,.bt-app[data-error] .bt-app-status{color:var(--bt-danger);white-space:normal}
.bt-app-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:30px;max-width:45%;padding:4px 10px;border:0;border-radius:var(--bt-radius-input);background:var(--bt-hover);color:var(--bt-ink);font:inherit;font-size:var(--bt-ps-small);cursor:pointer;box-sizing:border-box;overflow-wrap:anywhere}
.bt-app-btn:hover:not(:disabled){background:var(--bt-active)}
.bt-app-btn:disabled{opacity:.5;cursor:default}
.bt-app-btn svg{width:13px;height:13px}
.bt-app-btn-done{background:none;color:var(--bt-ink-2)}
.bt-app-btn-done svg{color:var(--bt-green)}
@media (prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) :is(.bt-app,.bt-app-btn,.bt-app-all,.bt-app-chips button,.bt-app-summary,.bt-app-pill){transition:background-color var(--bt-duration-fast),color var(--bt-duration-fast),scale var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-apps button:enabled:active{scale:.98}
  body:not([data-bt-motion=quiet]) .bt-app[data-fresh] .bt-app-btn-done{animation:bt-app-done var(--bt-duration-enter) var(--bt-ease-out)}
}
@keyframes bt-app-done{0%{opacity:.4;transform:scale(.94)}100%{opacity:1;transform:none}}
.bt-app[data-signing]{grid-column:1/-1;flex-wrap:wrap;padding-bottom:12px}
.bt-app[data-signing] .bt-app-main{flex-basis:100%;min-height:39px}
.bt-app[data-signing] .bt-connector-form{flex:1 0 100%;min-width:0;padding-left:0}
.bt-app[data-signing] .bt-connector-form-row{justify-content:flex-end}
.bt-app[data-signing] .bt-connector-form-row>.bt-connector-wait{flex-basis:100%}
.bt-app-empty{margin:24px 0;text-align:center;font-size:13px;color:var(--bt-ink-3)}
.bt-app-sub{display:flex;flex-direction:column;gap:12px;min-width:0;container-type:inline-size}
.bt-app-sub-head{display:flex;align-items:center;gap:4px;margin-left:-6px}
.bt-app-sub-head h3{margin:0;font-size:var(--bt-font-heading);line-height:var(--bt-line-control);font-weight:600}
.bt-app-about{margin:0 4px;font-size:13px;line-height:20px;color:var(--bt-ink-2)}
.bt-connector-mark{--bt-mark-ink:var(--bt-ink)}
[data-bt-effects=off] .bt-app,[data-bt-effects=off] .bt-app *,[data-bt-effects=off] .bt-app::after{animation:none!important;transition:none!important}
body[data-bt-motion=quiet] .bt-connector-page .bt-connector-form{animation:none}
@container bt-settings-content (width < 640px){
  .bt-connector-page :is(.bt-connector-head,.bt-connector-actions,.bt-connector-form-actions){flex-wrap:wrap;max-width:100%}
  .bt-connector-page :is(.bt-connector-actions,.bt-connector-form-actions){margin-inline-start:auto;justify-content:flex-end}
  .bt-connector-page :is(.bt-connector-form,.bt-connector-ro,.bt-connector-error){padding-inline-start:0}
}
`
