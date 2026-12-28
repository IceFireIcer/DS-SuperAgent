const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'data:') {
  window.addEventListener('DOMContentLoaded', () => {
    if (document.body.dataset.status === 'loading') {
      contextBridge.exposeInMainWorld('startupAnimation', startAnimation())
      return
    }
    document.querySelector('button[autofocus]')?.focus()
    window.addEventListener('click', event => {
      const button = event.target.closest?.('button[data-startup-action]')
      if (event.isTrusted && button) ipcRenderer.send('ds-superagent:startup-action', button.dataset.startupAction)
    })
  }, { once: true })
}

const asset = kind => ipcRenderer.invoke('ds-superagent:startup-assets', kind).catch(() => null)

function soundtrack(button) {
  const state = document.body.dataset
  let context
  let gain
  let source
  let startedAt
  let muted = state.sound === 'muted'

  function close(fade = false) {
    const current = context
    const started = startedAt !== undefined
    startedAt = undefined
    if (!current) return
    context = undefined
    const playing = source
    const volume = gain
    source = gain = undefined
    function dispose() {
      playing?.disconnect()
      volume?.disconnect()
      void current.close().catch(() => {})
    }
    if (fade && playing && started && current.state === 'running') {
      const now = current.currentTime
      volume.gain.cancelScheduledValues(now)
      volume.gain.setValueAtTime(volume.gain.value, now)
      volume.gain.linearRampToValueAtTime(0, now + .06)
      playing.stop(now + .06)
      return new Promise(resolve => setTimeout(() => {
        dispose()
        resolve()
      }, 60))
    }
    if (started) playing?.stop()
    dispose()
  }

  async function prepare() {
    if (startedAt === undefined || context || muted || !window.AudioContext) return
    let current
    try {
      current = context = new window.AudioContext({ latencyHint: 'interactive' })
      const bytes = await asset('sound')
      if (current !== context) return
      if (!bytes) return close()
      const buffer = await current.decodeAudioData(new Uint8Array(bytes).buffer)
      if (current !== context) return
      await current.resume()
      if (current !== context) return
      const latency = (current.baseLatency || 0) + (current.outputLatency || 0)
      const elapsed = Math.max(0, (performance.now() - startedAt) / 1000 + latency)
      if (elapsed >= buffer.duration) return close()
      const track = current.createBufferSource()
      track.buffer = buffer
      gain = current.createGain()
      gain.gain.value = muted ? 0 : 1
      track.connect(gain)
      gain.connect(current.destination)
      track.start(0, elapsed)
      source = track
      performance.mark('startup-sound-start', { detail: { offset: elapsed, latency } })
    } catch {
      if (current === context) close()
    }
  }

  return {
    start(time) {
      startedAt = time
      // Opening the output device can block a cold renderer for hundreds
      // of milliseconds. Let Chromium present the frame before opening it.
      function afterPaint() {
        if (startedAt !== time || muted) return
        if (performance.getEntriesByName('first-contentful-paint').length || performance.now() - time >= 250) {
          void prepare()
        } else {
          requestAnimationFrame(afterPaint)
        }
      }
      requestAnimationFrame(afterPaint)
    },
    close,
    toggle() {
      muted = !muted
      state.sound = muted ? 'muted' : 'on'
      button.textContent = muted ? button.dataset.off : button.dataset.on
      button.setAttribute('aria-pressed', String(!muted))
      if (gain) gain.gain.setTargetAtTime(muted ? 0 : 1, context.currentTime, .004)
      else if (!muted) void prepare()
      ipcRenderer.send('ds-superagent:startup-sound', muted)
    },
  }
}

function startAnimation() {
  const body = document.body
  const state = body.dataset
  const status = document.querySelector('.startup-status')
  const showDelay = () => {
    status.textContent = status.dataset.delayed
    state.delayed = 'true'
  }
  let delayed = setTimeout(showDelay, 6000)
  if (state.motion === 'static') {
    state.phase = 'wait'
    return { wait: () => false }
  }
  const whale = document.querySelector('.whale')
  const film = document.querySelector('.cinema-film')
  const poster = document.querySelector('.cinema-poster')
  const controls = document.querySelector('.startup-controls')
  const skip = document.querySelector('[data-startup-action="skip"]')
  const manual = document.querySelector('[data-startup-action="play"]')
  const soundButton = document.querySelector('[data-startup-action="sound"]')
  const sound = soundtrack(soundButton)
  const media = matchMedia('(prefers-reduced-motion: reduce)')
  const exit = Promise.withResolvers()
  const handoffDuration = 320
  const timers = new Set()
  let intro = Promise.withResolvers()
  let signature = Promise.withResolvers()
  let playbackEnded = false
  let watched = false
  let finishAt
  let generation = 0
  let cancelFilmLoad

  function later(ms, callback) {
    timers.add(setTimeout(callback, ms))
  }

  function clearPlayback() {
    generation++
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    cancelFilmLoad?.()
    if (film.src) URL.revokeObjectURL(film.src)
    film.removeAttribute('src')
    state.film = 'static'
    skip.hidden = true
  }

  async function settle(reason) {
    if (state.phase === 'done') return
    clearPlayback()
    watched = state.clip === 'intro' && (reason === 'normal' || reason === 'skipped')
    controls.hidden = reason !== 'normal' || state.clip !== 'daily'
    state.motion = reason
    state.phase = state.phase === 'handoff' ? 'done' : 'wait'
    if (reason !== 'normal') {
      // Let the gain ramp finish before a ready window destroys this renderer.
      await sound.close(reason === 'skipped')
      signature.resolve()
      intro.resolve(false)
      exit.resolve()
      return
    }
    // The last 320 ms belong to the native view. Audio finishes over the flight.
    later(handoffDuration, () => sound.close())
    playbackEnded = true
    intro.resolve(true)
  }

  async function load(image, kind, id) {
    const data = await asset(kind)
    if (!data?.length || (image === film && id !== generation)) return false
    const url = URL.createObjectURL(new Blob([data], { type: 'image/webp' }))
    // Wait for the WebP stream to load, then let Chromium paint its first
    // frame synchronously. decode() defers animated images an extra paint.
    return new Promise(resolve => {
      function finish(ready) {
        image.onload = image.onerror = null
        if (image === film) cancelFilmLoad = undefined
        else URL.revokeObjectURL(url)
        resolve(ready)
      }
      image.onload = () => finish(true)
      image.onerror = () => finish(false)
      if (image === film) cancelFilmLoad = image.onerror
      image.src = url
    })
  }

  const ocean = load(poster, 'poster').then(ready => {
    if (ready) state.ocean = 'ready'
    return ready
  })

  async function play(clip = 'intro') {
    const onPoster = state.phase === 'wait' && !controls.hidden && !manual.hidden
    const switching = state.clip === 'daily' && ['loading-media', 'story', 'signature'].includes(state.phase)
    if (onPoster || switching) {
      clearPlayback()
      if (playbackEnded) {
        signature = Promise.withResolvers()
        intro = Promise.withResolvers()
      }
      playbackEnded = false
    } else if (state.phase) return
    const id = generation
    const daily = clip === 'daily'
    const duration = daily ? 2000 : 6000
    state.clip = clip
    delete state.delayed
    manual.hidden = !daily
    soundButton.hidden = daily
    state.motion = 'normal'
    state.phase = 'loading-media'
    // A stalled IPC or image decoder must never hold a ready workspace indefinitely.
    const deadline = setTimeout(() => settle('fallback'), 1800)
    timers.add(deadline)
    const [background, ready] = await Promise.all([ocean, load(film, clip, id)])
    if (generation !== id) return
    if (!background || !ready) return settle('fallback')
    requestAnimationFrame(function begin() {
      if (generation !== id) return
      // Chromium can advance several WebP frames while presenting a cold
      // window. Let the poster reach the screen before starting the short swim.
      if (daily && !performance.getEntriesByName('first-contentful-paint').length) {
        requestAnimationFrame(begin)
        return
      }
      clearTimeout(deadline)
      state.phase = 'story'
      state.film = 'playing'
      const start = performance.mark('startup-first-frame')
      clearTimeout(delayed)
      delayed = setTimeout(showDelay, 6000)
      if (!daily) {
        sound.start(start.startTime)
        later(3000, () => { skip.hidden = false })
      }
      later(duration - 500, () => {
        // The daily film folds into the mark during the title fade.
        // Keep it visible until settle() hands the last frame to the SVG.
        if (!daily) state.film = 'static'
        state.phase = 'signature'
        performance.mark('startup-signature')
        signature.resolve()
      })
      later(duration - handoffDuration, () => settle('normal'))
    })
  }

  function reduce() {
    if (state.phase === 'handoff' || (state.phase === 'wait' && state.motion === 'normal')) return settle('reduced')
    if (state.phase === 'done' || state.phase === 'wait') return
    clearPlayback()
    sound.close()
    state.motion = 'reduced'
    state.phase = 'wait'
    manual.hidden = false
    soundButton.hidden = true
    later(600, () => {
      playbackEnded = true
      signature.resolve()
      intro.resolve(false)
    })
  }

  function requestSkip() {
    if (['loading-media', 'story', 'signature', 'handoff'].includes(state.phase)) settle('skipped')
  }

  async function wait() {
    const ready = await intro.promise
    // A slow boot can leave the daily poster up for several seconds. Keep
    // Play full available until Main claims this cut for the sidebar flight.
    if (ready) controls.hidden = true
    return ready
  }

  function handoff(anchor) {
    if (state.phase !== 'wait' || state.motion !== 'normal') return exit.promise
    clearTimeout(delayed)
    const from = whale.getBoundingClientRect()
    body.style.setProperty('--brand-left', `${from.left}px`)
    body.style.setProperty('--brand-top', `${from.top}px`)
    body.style.setProperty('--duration', `${handoffDuration}ms`)
    state.handoff = 'fade'
    if (anchor && from.width && from.height) {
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
    state.phase = 'handoff'
    later(handoffDuration, () => {
      state.phase = 'done'
      exit.resolve()
    })
    return exit.promise
  }

  function toggleSound() {
    if (!soundButton.hidden && !controls.hidden) sound.toggle()
  }

  window.addEventListener('click', event => {
    if (!event.isTrusted) return
    const action = event.target.closest?.('button[data-startup-action]')?.dataset.startupAction
    if (action === 'sound') toggleSound()
    if (action === 'play') void play()
    if (action === 'skip') requestSkip()
  })
  function skipOnInput(event) {
    if (!event.isTrusted || event.key === 'Tab') return
    if (event.target.closest?.('button[data-startup-action]') && event.key !== 'Escape') return
    requestSkip()
  }
  window.addEventListener('keydown', skipOnInput)
  window.addEventListener('pointerdown', skipOnInput)
  window.addEventListener('pagehide', () => {
    clearTimeout(delayed)
    poster.removeAttribute('src')
    settle('canceled')
  }, { once: true })
  document.addEventListener('visibilitychange', () => { if (document.hidden) settle('canceled') })
  window.addEventListener('resize', () => {
    if (state.phase !== 'handoff' || state.handoff !== 'anchor') return
    const visual = getComputedStyle(whale)
    whale.style.transform = visual.transform
    whale.style.opacity = visual.opacity
    whale.style.setProperty('--fade-time', `${Math.max(0, finishAt - performance.now())}ms`)
    state.handoff = 'fade'
  })
  media.addEventListener('change', () => { if (media.matches) reduce() })
  // The first document can start hidden while its native window prepares
  // the first paint. Subsequent hides are handled by visibilitychange and Main.
  if (state.motion !== 'manual' && (state.motion === 'reduced' || media.matches)) reduce()
  else void play(state.clip)
  return { waitForSignature: () => signature.promise, wait, handoff, reduce, cancel: () => settle('canceled'),
    play: () => play(), skip: requestSkip, toggleSound, watched: () => watched }
}
