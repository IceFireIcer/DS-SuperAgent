// These two functions run in the trusted product document. Read the same signals at
// handoff as during loading, since the product may restore a different landing page.
function inspectMain(focus) {
  if (document.querySelector('[data-startup-pending]')) return { ready: false }
  const rendered = element => element.getClientRects().length > 0
    && element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const find = selector => Array.from(document.querySelectorAll(selector)).find(rendered)
  const composer = find('.bt-main-composer[data-main-input-ready] #main-message')
  const questions = ':is(.bt-q-dock, [data-main-question][data-state="waiting"], [data-native-main-question])'
  const question = find(questions)
  const landing = find('[data-workbench-ready]')
  const neutralFocus = !document.activeElement || [document.body, document.documentElement].includes(document.activeElement)
  if (focus && neutralFocus && document.hasFocus() && !find('[aria-modal="true"], dialog[open], [role="dialog"]')) {
    const controls = ':is(textarea, input, select, button):enabled:not([aria-disabled="true"])'
    const target = find(`${questions} .bt-question-fields ${controls}`)
      ?? find(`${questions} ${controls}`)
      ?? find('[data-workbench-ready="work"] [data-open-work][aria-current="true"]:enabled')
      ?? find('[data-workbench-ready="collaboration"] [data-collab-action]:enabled')
      ?? find(`[data-workbench-ready] ${controls}`)
      ?? (composer?.disabled ? undefined : composer)
    target?.focus({ preventScroll: true, focusVisible: true })
  }
  return {
    ready: Boolean(composer || question || landing),
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches || document.body?.dataset.btMotion === 'quiet',
  }
}

function awaitMainView(inspect) {
  return new Promise(resolve => {
    let frame
    const observer = new MutationObserver(check)
    const events = ['resize', 'visibilitychange', 'transitionend', 'animationend']
    function finish(state) {
      observer.disconnect()
      cancelAnimationFrame(frame)
      for (const name of events) window.removeEventListener(name, check, true)
      window.removeEventListener('pagehide', leave)
      resolve(state)
    }
    function leave() { finish({ ready: false }) }
    function check() {
      if (document.hidden) {
        const state = inspect(false)
        if (state.ready) finish(state)
        return
      }
      if (frame !== undefined) return
      // Give the restored page a paint before uncovering it. The hidden renderer
      // above can be throttled by Chromium and must not depend on an animation frame.
      frame = requestAnimationFrame(() => {
        frame = undefined
        if (!inspect(false).ready) return
        frame = requestAnimationFrame(() => {
          frame = undefined
          const state = inspect(false)
          if (state.ready) finish(state)
        })
      })
    }
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'disabled', 'data-state', 'data-startup-pending', 'data-main-input-ready',
        'data-main-question', 'data-native-main-question', 'data-workbench-ready'] })
    for (const name of events) window.addEventListener(name, check, true)
    window.addEventListener('pagehide', leave)
    check()
  })
}

export async function waitForMainView(contents, signal = new AbortController().signal) {
  if (signal.aborted) return
  const canceled = Promise.withResolvers()
  const cancel = () => canceled.resolve(undefined)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const ready = contents.executeJavaScript(`(${awaitMainView.toString()})(${inspectMain.toString()})`)
    return await Promise.race([ready, canceled.promise])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

// Run at the end of the intro, when the sidebar and product zoom have settled.
// Fractions of the shared content area also account for different renderer zooms.
function sidebarAnchor() {
  const mark = document.querySelector('[data-slot="sidebar"] .bt-brand-whale')
  if (!mark?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null
  const { left, top, width, height, right, bottom } = mark.getBoundingClientRect()
  if (!width || !height || left < 0 || top < 0 || right > innerWidth / 2 || bottom > innerHeight / 2) return null
  const hit = document.elementFromPoint(left + width / 2, top + height / 2)
  if (!hit || !(mark.contains(hit) || hit.contains(mark))) return null
  for (let node = mark; node; node = node.parentElement) {
    if (node.getAnimations().some(animation => animation.playState === 'running')) return null
  }
  return { x: left / innerWidth, y: top / innerHeight, width: width / innerWidth, height: height / innerHeight }
}

export function measureBrandAnchor(contents) {
  return contents.executeJavaScript(`(${sidebarAnchor.toString()})()`).catch(() => null)
}

export async function handoffMain(main, screen, current, foreground) {
  if (!current()) return
  // A background window must be ready when the user returns, without being raised.
  screen.close()
  if (!current() || !foreground() || !main.isVisible() || main.isMinimized() || !main.isFocused() || !main.isEnabled()) return
  main.webContents.focus()
  await main.webContents.executeJavaScript(`(${inspectMain.toString()})(true)`).catch(() => {})
}
