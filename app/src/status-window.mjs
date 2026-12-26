import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PRODUCT_NAME } from './product.mjs'

const stylesheet = readFileSync(new URL('./status-window.css', import.meta.url), 'utf8')
const startupStylesheet = readFileSync(new URL('./startup-window.css', import.meta.url), 'utf8')
const startupTemplate = readFileSync(new URL('./startup-window.html', import.meta.url), 'utf8')
const startupLogo = readFileSync(new URL('../assets/logo.svg', import.meta.url), 'utf8')
const startupPreload = fileURLToPath(new URL('./startup-preload.cjs', import.meta.url))
const escapeHtml = value => value.replace(/[&<>"]/gu, character => `&#${character.codePointAt(0)};`)
// The packaged app icon embeds the same, unframed mark as logo/whale.svg.
const whale = startupLogo.match(/<svg [^>]*viewBox="0 0 1600 945">(.*?)<\/svg>/su)[1]
const logoMarkup = `<svg class="whale-svg" viewBox="0 0 1600 945" aria-hidden="true" focusable="false">${whale}</svg>`

export function startupColors(dark) {
  return dark ? { color: '#101c34', symbolColor: '#f2f6ff' } : { color: '#dceaff', symbolColor: '#142343' }
}

export function startupText(locale) {
  if (/^zh[-_](?:hant|tw|hk|mo)/iu.test(locale)) return {
    lang: 'zh-Hant', starting: '啟動中', notStarted: `${PRODUCT_NAME} 未能啟動。`, tryAgain: '重試', quit: '退出', rollback: '復原未完成的還原',
  }
  return /^zh/iu.test(locale) ? { lang: 'zh', starting: '启动中' } : { lang: 'en', starting: 'Starting…' }
}

export function statusPage(message, { loading = true, lang = 'en', image = '', detail, actions = [] } = {}) {
  const failure = detail !== undefined
  const markup = `<!doctype html><html lang="${lang === 'zh' ? 'zh' : 'en'}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${PRODUCT_NAME}</title><style>${stylesheet}</style>
<body data-status="${failure ? 'failure' : loading ? 'loading' : 'notice'}"><main${failure ? '' : ' role="status"'}>
${image && !failure ? `<img src="data:image/png;base64,${image}" alt="" width="48" height="48">` : ''}
<span id="status-label"${failure ? ' role="alert"' : ''}>${escapeHtml(message)}</span>
${failure ? `<p class="status-detail">${escapeHtml(detail)}</p>` : ''}
${loading ? '<progress aria-labelledby="status-label"></progress>' : ''}
${actions.length ? `<div class="status-actions">${actions.map(({ action, label }, index) => `<button type="button" data-startup-action="${action}"${index === 0 ? ' autofocus' : ''}>${escapeHtml(label)}</button>`).join('')}</div>` : ''}</main></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(markup)}`
}

export function startupPage(message, { loading = true, lang = 'en', detail, actions = [], page = 0, quiet = false } = {}) {
  const failure = detail !== undefined
  const kind = failure ? 'failure' : loading ? 'loading' : 'notice'
  const skip = { zh: '跳过动画', 'zh-Hant': '跳過動畫' }[lang] ?? 'Skip animation'
  const buttons = actions.map(({ action, label }, index) =>
    `<button type="button" data-startup-action="${escapeHtml(action)}"${index === 0 ? ' autofocus' : ''}>${escapeHtml(label)}</button>`).join('')
  const status = loading && !failure
    ? `<div class="startup-feedback">
<p class="startup-status" role="status">${escapeHtml(message)}</p>
<button type="button" data-startup-action="skip" hidden>${skip}</button>
</div>`
    : `<section class="status-panel" role="${failure ? 'alert' : 'status'}">
<p class="status-message">${escapeHtml(message)}</p>
${failure ? `<p class="status-detail">${escapeHtml(detail)}</p>` : ''}
${buttons ? `<div class="status-actions">${buttons}</div>` : ''}
</section>`
  const markup = startupTemplate
    .replace('__LANG__', ['zh', 'zh-Hant'].includes(lang) ? lang : 'en')
    .replace('__PAGE__', String(page))
    .replace('__TITLE__', escapeHtml(PRODUCT_NAME))
    .replace('__STYLE__', startupStylesheet)
    .replace('__STATUS__', kind)
    .replace('__MOTION__', quiet ? 'reduced' : 'normal')
    .replace('__LOGO__', logoMarkup)
    .replace('__STATUS_PANEL__', () => status)
  return `data:text/html;charset=utf-8,${encodeURIComponent(markup)}`
}

export function statusWindow(BrowserWindow, options, preload) {
  const window = new BrowserWindow({ ...options, show: false, resizable: false, maximizable: false, fullscreenable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, ...(preload ? { preload } : {}) } })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  return window
}

export function createStartupScreen({ WebContentsView, ipcMain, quitting, onFailure, nativeTheme }) {
  let layer
  let sequence = 0
  let page

  ipcMain.on('ds-superagent:startup-action', (event, action) => {
    const contents = layer?.view.webContents
    if (!contents || contents.isDestroyed() || !page || quitting() || event.sender !== contents
      || event.senderFrame !== contents.mainFrame || event.senderFrame?.url !== page.url
      || !page.actions.some(choice => choice.action === action)) return
    page.answer.resolve(action)
  })

  function close() {
    if (!layer) return
    const { win, view, layout } = layer
    layer = undefined
    page?.answer.resolve(undefined)
    page = undefined
    if (!win.isDestroyed()) {
      win.contentView.off('bounds-changed', layout)
      win.contentView.removeChildView(view)
      if (!win.webContents.isDestroyed()) win.webContents.setBackgroundThrottling(true)
    }
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }

  function focus() {
    if (!layer || quitting()) return
    const { win, view } = layer
    if (!win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused() && win.isEnabled()) view.webContents.focus()
  }

  async function motion(script) {
    const current = page
    if (!current || current.actions.length || quitting()) return
    try {
      await Promise.race([current.loaded, current.answer.promise])
      if (current !== page || quitting()) return
      // Replacement and close settle the old page even when its JS context has gone.
      return await Promise.race([layer.view.webContents.executeJavaScript(script), current.answer.promise])
    } catch { /* A failed animation must not block a ready workbench. */ }
  }

  function attach(win) {
    const view = new WebContentsView({ webPreferences: {
      preload: startupPreload, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webviewTag: false, devTools: false, partition: 'ds-superagent-startup',
    } })
    const contents = view.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('render-process-gone', (_event, { reason = 'unknown', exitCode = 'unknown' } = {}) => {
      if (layer?.view !== view) return
      const recovering = page?.actions.length > 0
      close()
      if (!recovering && !quitting()) onFailure(new Error(`Startup renderer stopped (${reason}, exit ${exitCode}).`))
    })
    const layout = () => {
      const { width, height } = win.contentView.getBounds()
      view.setBounds({ x: 0, y: 0, width, height })
    }
    layer = { win, view, layout }
    win.contentView.addChildView(view)
    win.contentView.on('bounds-changed', layout)
    layout()
  }

  return {
    active: () => Boolean(layer),
    close,
    focus,
    reduceMotion() { void motion('window.startupAnimation?.reduce()') },
    cancelAnimation() {
      layer?.view.setBackgroundColor(startupColors(nativeTheme.shouldUseDarkColors).color)
      void motion('window.startupAnimation?.cancel()')
    },
    async waitForIntro() {
      const loading = page
      if (!loading || !layer.win.isVisible() || layer.win.isMinimized()) return false
      const play = await motion('window.startupAnimation?.wait()')
      return play === true && loading === page
    },
    async handoff(anchor) {
      if (!layer || !layer.win.isVisible() || layer.win.isMinimized() || page?.actions.length || quitting()) return
      // Keep the native surface opaque until its CSS backdrop can fade over the product.
      layer.view.setBackgroundColor('#00000000')
      await motion(`window.startupAnimation?.handoff(${JSON.stringify(anchor)})`)
    },
    raise() {
      if (layer) layer.win.contentView.addChildView(layer.view)
    },
    async show(win, message, { detail, actions = [], lang, quiet } = {}) {
      if (quitting() || win.isDestroyed()) return
      if (layer && layer.win !== win) close()
      if (!layer) attach(win)
      page?.answer.resolve(undefined)
      const url = startupPage(message, { detail, actions, lang, quiet, page: ++sequence })
      const current = { actions, answer: Promise.withResolvers(), url }
      page = current
      layer.view.setBackgroundColor(startupColors(nativeTheme.shouldUseDarkColors).color)
      try {
        current.loaded = layer.view.webContents.loadURL(url)
        await current.loaded
      } catch (error) {
        if (page !== current || quitting()) return
        close()
        if (!actions.length) onFailure(new Error(`Startup view could not load (${error.code ?? 'load failed'}).`))
        return
      }
      if (page !== current || quitting()) return
      focus()
      if (actions.length) return current.answer.promise
    },
  }
}

export function createComputerIndicator({ BrowserWindow, screen, icon, message, lang }) {
  let window
  const hide = () => {
    const active = window
    window = undefined
    if (active && !active.isDestroyed()) active.destroy()
  }
  return {
    hide,
    async show() {
      if (window) return window.isVisible()
      const work = screen.getPrimaryDisplay().workArea
      const width = Math.min(320, work.width)
      const height = 54
      const overlay = statusWindow(BrowserWindow, { title: PRODUCT_NAME, icon, width, height,
        x: work.x + Math.round((work.width - width) / 2), y: work.y + 12, frame: false, focusable: false,
        hasShadow: true, skipTaskbar: true, alwaysOnTop: true, roundedCorners: true })
      window = overlay
      overlay.once('closed', () => { if (window === overlay) window = undefined })
      overlay.setIgnoreMouseEvents(true)
      overlay.setContentProtection?.(true)
      try {
        await overlay.loadURL(statusPage(message(), { loading: false, lang: lang() }))
        if (window !== overlay || overlay.isDestroyed()) return false
        overlay.showInactive()
        return overlay.isVisible()
      } catch { if (window === overlay) hide(); return false }
    },
  }
}
