// Gives the page that the app's Host serves the app's own bridge. On Windows it also marks the
// page for the frameless window the way DSH Desktop's preload does
// (apps/desktop/src/preload-windows.ts, preload-platform.ts and preload-theme.ts; see NOTICE),
// but without data-platform: that puts DSH's shortcuts on native menu input, which this
// window does not have.
const { contextBridge, ipcRenderer } = require('electron')

const host = process.argv.find(value => value.startsWith('--ds-superagent-origin='))?.slice('--ds-superagent-origin='.length)
if (process.isMainFrame && host !== undefined && location.origin === host) {
  globalThis.window?.addEventListener('DOMContentLoaded', () => {
    const reportMotion = () => {
      const motion = document.body?.dataset.btMotion
      if (motion) ipcRenderer.send('ds-superagent:quiet-motion', motion === 'quiet')
    }
    new MutationObserver(reportMotion).observe(document.body, { attributeFilter: ['data-bt-motion'] })
    reportMotion()
  }, { once: true })
  const notifications = notificationBridge()
  // Product settings show and move the app's data location through this.
  contextBridge.exposeInMainWorld('dsSuperagentApp', {
    dataLocation: () => ipcRenderer.invoke('ds-superagent:data-location'),
    moveData: (workspace) => ipcRenderer.invoke('ds-superagent:move-data', typeof workspace === 'string' ? workspace : undefined),
    pickDirectory: () => ipcRenderer.invoke('ds-superagent:directory-pick'),
    conversationDirectory: (target, open = false) => ipcRenderer.invoke('ds-superagent:conversation-directory', target, open),
    teamWorkspaceChanged: (path) => { ipcRenderer.send('ds-superagent:team-workspace', String(path)) },
    // Product browsers, in the shape of DSH Desktop's browser bridge so the same client works in both
    // alike; `forget` clears a key's storage, which here outlives the app.
    browser: browserBridge(),
    productClient: {
      connect: connection => ipcRenderer.invoke('ds-superagent:client-connect', connection),
      disconnect: () => ipcRenderer.invoke('ds-superagent:client-disconnect'),
      status: () => ipcRenderer.invoke('ds-superagent:client-status'),
      call: (endpoint, payload) => ipcRenderer.invoke('ds-superagent:client-call', endpoint, payload),
      events: () => ipcRenderer.invoke('ds-superagent:client-events'),
    },
    classicAgent: { call: (endpoint, payload) => ipcRenderer.invoke('ds-superagent:classic-agent', endpoint, payload) },
    // The app's own updater, for the About row's state and buttons.
    updates: updatesBridge(),
    backups: {
      list: () => ipcRenderer.invoke('ds-superagent:backup-list'),
      create: () => ipcRenderer.invoke('ds-superagent:backup-create'),
      restore: id => ipcRenderer.invoke('ds-superagent:backup-restore', id),
    },
    diagnostics: () => ipcRenderer.invoke('ds-superagent:diagnostics-read'),
    resetApp: () => ipcRenderer.invoke('ds-superagent:reset-app'),
    notify: notice => ipcRenderer.invoke('ds-superagent:notify', notice),
    clearNotifications: notifications.clear,
    setBadge: count => ipcRenderer.send('ds-superagent:badge', count),
    onOpenSession: notifications.subscribe,
  })
  const caption = process.argv.find(value => value.startsWith('--ds-superagent-caption='))
  if (caption !== undefined) {
    ipcRenderer.on('ds-superagent:fullscreen', (_event, fullscreen) => {
      const root = document.documentElement
      if (root === null) return
      if (fullscreen) root.dataset.fullscreen = 'true'
      else delete root.dataset.fullscreen
    })
    const start = () => { frameless(caption.slice('--ds-superagent-caption='.length), process.argv.includes('--ds-superagent-mica')) }
    // A preload runs before the document root exists.
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true })
    else start()
  }
}

function notificationBridge() {
  const listeners = new Set()
  const newBatch = () => ({ draining: false, requested: false, held: null })
  let batch = newBatch()
  ipcRenderer.on('ds-superagent:notification-clear', () => { batch = newBatch() })
  // A wake-up may arrive during an empty take. Keep polling until that wake-up and
  // every earlier click have been handed off, including clicks from before mount.
  const open = async () => {
    const current = batch
    current.requested = true
    if (current.draining) return
    current.draining = true
    try {
      while (current === batch && current.requested && listeners.size) {
        current.requested = false
        const target = current.held ?? await ipcRenderer.invoke('ds-superagent:notification-take')
        if (current !== batch || target == null) continue
        if (!listeners.size) {
          current.held = target
          return
        }
        current.held = null
        current.requested = true
        for (const listener of [...listeners]) {
          if (current !== batch || !listeners.has(listener)) continue
          try { await listener(target) } catch { /* A failed lookup must not block later clicks. */ }
        }
      }
    } catch { /* The owning window may have gone away. */ }
    finally { current.draining = false }
  }
  return {
    subscribe(listener) {
      if (!listeners.size) ipcRenderer.on('ds-superagent:notification-open', open)
      listeners.add(listener)
      void open()
      return () => {
        listeners.delete(listener)
        if (!listeners.size) ipcRenderer.removeListener('ds-superagent:notification-open', open)
      }
    },
    clear() {
      batch = newBatch()
      return ipcRenderer.invoke('ds-superagent:notification-clear')
    },
  }
}

function browserBridge() {
  const listeners = new Map()
  const viewListeners = new Set()
  ipcRenderer.on('ds-superagent:browser-view-changed', (_event, change) => {
    for (const listener of [...viewListeners]) {
      try { listener(change) } catch (error) { console.error('DS SuperAgent: a browser view listener failed', error) }
    }
  })
  ipcRenderer.on('ds-superagent:browser-open-requested', (_event, request) => {
    if (typeof request?.lease !== 'string' || typeof request.url !== 'string') return
    for (const listener of [...(listeners.get(request.lease) ?? [])]) {
      try { listener(request.url) } catch (error) { console.error('DS SuperAgent: a browser link handler failed', error) }
    }
  })
  return {
    acquire: key => ipcRenderer.invoke('ds-superagent:browser-acquire', String(key)),
    release: lease => ipcRenderer.invoke('ds-superagent:browser-release', String(lease)),
    forget: key => ipcRenderer.invoke('ds-superagent:browser-forget', String(key)),
    views: {
      create: (botId, tabId, url) => ipcRenderer.invoke('ds-superagent:browser-view-create', String(botId), String(tabId), typeof url === 'string' ? url : undefined),
      sync: botId => ipcRenderer.invoke('ds-superagent:browser-view-sync', String(botId)),
      place: (tabId, rect, visible) => ipcRenderer.invoke('ds-superagent:browser-view-place', String(tabId), rect, visible === true),
      navigate: (botId, tabId, url) => ipcRenderer.invoke('ds-superagent:browser-view-navigate', String(botId), String(tabId), String(url)),
      command: (botId, tabId, command) => ipcRenderer.invoke('ds-superagent:browser-view-command', String(botId), String(tabId), String(command)),
      focus: (botId, tabId) => ipcRenderer.invoke('ds-superagent:browser-view-focus', String(botId), String(tabId)),
      read: (botId, tabId, script) => ipcRenderer.invoke('ds-superagent:browser-view-read', String(botId), String(tabId), String(script)),
      close: (botId, tabId) => ipcRenderer.invoke('ds-superagent:browser-view-close', String(botId), String(tabId)),
      hold: (botId, held) => ipcRenderer.invoke('ds-superagent:browser-view-hold', String(botId), held === true),
      subscribe(listener) { viewListeners.add(listener); return () => viewListeners.delete(listener) },
    },
    // Cookie imports, only in the app: sources and a two-step pick/harvest → preview → apply.
    importSources: () => ipcRenderer.invoke('ds-superagent:browser-import-sources'),
    importPick: () => ipcRenderer.invoke('ds-superagent:browser-import-pick'),
    importLive: (source, close) => ipcRenderer.invoke('ds-superagent:browser-import-live', String(source), close === true),
    importCancel: (pending) => ipcRenderer.invoke('ds-superagent:browser-import-cancel', String(pending)),
    credentialImport: {
      pick: () => ipcRenderer.invoke('ds-superagent:credential-import-pick'),
      cancel: pending => ipcRenderer.invoke('ds-superagent:credential-import-cancel', String(pending)),
    },
    onOpenRequested(lease, listener) {
      const id = String(lease)
      let set = listeners.get(id)
      if (set === undefined) { set = new Set(); listeners.set(id, set) }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0 && listeners.get(id) === set) listeners.delete(id)
      }
    },
  }
}

function updatesBridge() {
  const listeners = new Set()
  ipcRenderer.on('ds-superagent:app-update-changed', (_event, state) => {
    for (const listener of [...listeners]) {
      try { listener(state) } catch (error) { console.error('DS SuperAgent: an update state handler failed', error) }
    }
  })
  return {
    state: () => ipcRenderer.invoke('ds-superagent:app-update-state'),
    history: () => ipcRenderer.invoke('ds-superagent:app-update-history'),
    preflight: version => ipcRenderer.invoke('ds-superagent:app-update-preflight', version),
    prepareRollback: request => ipcRenderer.invoke('ds-superagent:app-update-prepare-rollback', request),
    rollbackState: () => ipcRenderer.invoke('ds-superagent:app-rollback-state'),
    cancelRollback: () => ipcRenderer.invoke('ds-superagent:app-rollback-cancel'),
    openRollback: id => ipcRenderer.invoke('ds-superagent:app-rollback-open', id),
    check: () => ipcRenderer.invoke('ds-superagent:app-update-check'),
    install: () => ipcRenderer.invoke('ds-superagent:app-update-install'),
    open: () => ipcRenderer.invoke('ds-superagent:app-update-open'),
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

function frameless(height, mica) {
  const root = document.documentElement
  root.dataset.windowsTitlebar = ''
  root.style.setProperty('--dsh-windows-titlebar-height', `${height}px`)
  // DSH keeps the dialog mask off the caption band, which then stays bright above a dimmed
  // page; here the band is part of the page, so the mask covers it too.
  root.style.setProperty('--dsh-frame-chrome-top', '0px')
  let theme
  const sendTheme = () => {
    const value = root.getAttribute('data-ds-theme-source')
    if (value === null || value === theme) return
    theme = value
    ipcRenderer.send('ds-superagent:native-theme', value)
  }
  new MutationObserver(sendTheme).observe(root, { attributeFilter: ['data-ds-theme-source'] })
  sendTheme()
  captionColors(mica)
}

// The caption buttons stand on the rightmost open column with Mica (the right sidebar or the
// conversation) and on the sidebar-colored band without it. Theme variables can resolve apart
// from what is painted, so the color comes from the element itself: the first one up from it
// that is not transparent.
function captionColors(mica) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (context === null) return
  const opaque = (color) => {
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = color
    context.fillRect(0, 0, 1, 1)
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data
    return alpha === 0 ? undefined : `rgb(${red}, ${green}, ${blue})`
  }
  // The surface's color with the layers above the caption buttons (a dialog's mask) painted over it.
  const covered = (base, frame) => {
    const layers = []
    for (const element of document.elementsFromPoint(innerWidth - 1, 1)) {
      if (frame !== null && (element === frame || element.contains(frame) || frame.contains(element))) break
      for (const pseudo of ['::after', null, '::before']) layers.push(getComputedStyle(element, pseudo).backgroundColor)
    }
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = base
    context.fillRect(0, 0, 1, 1)
    for (const color of layers.reverse()) {
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
    }
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
    return `rgb(${red}, ${green}, ${blue})`
  }
  const column = () => {
    if (!mica) return document.querySelector('div[class*="_sidebarCol"]')
    const right = document.querySelector('div[class*="_rightbarCol"]')
    return right !== null && right.getBoundingClientRect().width > 0 ? right : document.querySelector('div[class*="_centerCol"]')
  }
  let frame
  const surface = () => {
    const start = column()
    // Opening or closing the right sidebar changes the frame's columns.
    if (start !== null && frame === undefined) {
      frame = start.parentElement
      observer.observe(frame, { attributes: true, attributeFilter: ['style'] })
    }
    for (let element = start; element !== null; element = element.parentElement) {
      const color = opaque(getComputedStyle(element).backgroundColor)
      if (color !== undefined) return [covered(color, frame ?? null), opaque(getComputedStyle(element).color)]
    }
    return undefined
  }
  let sent = ''
  let tries = 0
  const send = () => {
    const colors = surface()
    // The frame appears once DSH has booted; until then the main process's colors hold.
    if (colors === undefined || colors[1] === undefined) {
      if (tries++ < 120) setTimeout(send, 250)
      return
    }
    const current = colors.join()
    if (current === sent) return
    sent = current
    ipcRenderer.send('ds-superagent:caption-colors', ...colors)
  }
  // A dialog mounts anywhere in the page, which changes all the time; one look per frame.
  let queued = false
  const queue = () => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => { queued = false; send() })
  }
  const observer = new MutationObserver(queue)
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'], childList: true, subtree: true })
  observer.observe(document.head, { childList: true, subtree: true, characterData: true })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ds-theme-source', 'style'] })
  // A stylesheet link is added before it loads; its rules apply without another mutation.
  document.head.addEventListener('load', send, true)
  send()
}
