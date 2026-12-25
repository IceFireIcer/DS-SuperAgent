const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'data:') {
  window.addEventListener('DOMContentLoaded', () => {
    if (document.body.dataset.status === 'loading') startAnimation()
    document.querySelector('button[autofocus]')?.focus()
  }, { once: true })
  window.addEventListener('click', event => {
    const button = event.target.closest?.('button[data-startup-action]')
    if (!button || !event.isTrusted || button.dataset.startupAction === 'skip') return
    ipcRenderer.send('ds-superagent:startup-action', button.dataset.startupAction)
  })
}

function startAnimation() {
  const body = document.body
  const state = body.dataset
  const whale = document.querySelector('.whale')
  const skip = document.querySelector('[data-startup-action="skip"]')
  const media = matchMedia('(prefers-reduced-motion: reduce)')
  const intro = Promise.withResolvers()
  const exit = Promise.withResolvers()
  const handoffDuration = 600
  let timer
  let skipTimer
  let finishAt

  function phase(name, duration, next) {
    body.style.setProperty('--duration', `${duration}ms`)
    state.phase = name
    timer = setTimeout(next, duration)
  }

  function stop(reason) {
    clearTimeout(timer)
    clearTimeout(skipTimer)
    skip.hidden = true
    state.motion = reason
    state.phase = state.phase === 'handoff' && reason !== 'canceled' ? 'done' : 'wait'
    intro.resolve(false)
    exit.resolve()
  }

  function handoff(anchor) {
    if (state.motion === 'canceled' || state.phase !== 'wait') return exit.promise
    if (state.motion !== 'normal') {
      state.phase = 'done'
      return exit.promise
    }
    clearTimeout(skipTimer)
    skip.hidden = true
    const from = whale.getBoundingClientRect()
    // Keep the departure point fixed if a resize interrupts the flight.
    body.style.setProperty('--brand-left', `${from.left}px`)
    body.style.setProperty('--brand-top', `${from.top}px`)
    state.handoff = 'fade'
    if (anchor && from.width && from.height) {
      // The two renderers may have different CSS zoom factors on the same display.
      const x = anchor.x * innerWidth - from.left
      const y = anchor.y * innerHeight - from.top
      const scale = anchor.width * innerWidth / from.width
      if (Number.isFinite(x) && Number.isFinite(y) && scale > 0 && scale <= 1
        && Math.abs(scale * from.height - anchor.height * innerHeight) < 2) {
        whale.style.setProperty('--destination', `translate(${x}px, ${y}px) scale(${scale})`)
        state.handoff = 'anchor'
      }
    }
    finishAt = performance.now() + handoffDuration
    phase('handoff', handoffDuration, () => {
      state.phase = 'done'
      exit.resolve()
    })
    return exit.promise
  }

  // Only the isolated startup view exposes these presentation controls. The
  // product renderer never receives the startup preload or its recovery IPC.
  contextBridge.exposeInMainWorld('startupAnimation', {
    wait: () => state.motion === 'normal' ? intro.promise : false,
    handoff,
    reduce: () => stop('reduced'),
    cancel: () => stop('canceled'),
  })
  window.addEventListener('pagehide', () => stop('canceled'), { once: true })
  if (state.motion === 'reduced' || media.matches) return stop('reduced')
  media.addEventListener('change', () => { if (media.matches) stop('reduced') })
  window.addEventListener('resize', () => {
    if (state.phase !== 'handoff' || state.handoff !== 'anchor') return
    const visual = getComputedStyle(whale)
    whale.style.transform = visual.transform
    whale.style.opacity = visual.opacity
    whale.style.setProperty('--fade-time', `${Math.max(0, finishAt - performance.now())}ms`)
    state.handoff = 'fade'
  })
  skip.addEventListener('click', event => {
    if (event.isTrusted && !skip.hidden) stop('skipped')
  })
  skipTimer = setTimeout(() => { skip.hidden = false }, 3001)
  const sequence = [
    ['enter', 800],
    ['enlarge', 500],
    ['fly-to-brand', 800],
    ['reveal-name', 650],
    ['show-status', 450],
  ]
  function advance() {
    if (!sequence.length) {
      state.phase = 'wait'
      return intro.resolve(true)
    }
    const [name, duration] = sequence.shift()
    phase(name, duration, advance)
  }
  advance()
}
