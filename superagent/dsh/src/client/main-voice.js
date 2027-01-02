// Adapted from DS Bot v0.3.8 (Apache-2.0), ds-bot/src/client/voice.js.
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CloseIcon, MicIcon } from './icons.js'
import { BotMark } from './mark.js'
import { plainSpeech } from './product-speech.js'
import { SPRING_POP } from './motion.js'
import { createSource } from './sources.js'
import { monitorAudioDevices, openCapture, recognitionInput, speechCatalog, transcribeWave, turnDetector } from './speech.js'
import { captureProblem, VoiceDevices } from './voice-devices.js'
import { t } from './i18n.js'
import { roleName } from './roles.js'

const closed = { phase: 'off', caption: '', note: '', level: 0, captions: [] }
const captureNotes = { blocked: 'Microphone access is blocked', unavailable: 'Voice chat is not available in this browser',
  'too-long': 'The recording is too long.' }
const endedInputs = { failed: 'Main could not finish this reply. Your message is saved.',
  interrupted: 'The reply was interrupted.', stopped: 'The reply was stopped.' }

export function createMainVoice({ speechRemote, readMain }) {
  const state = createSource(closed)
  let send
  let turn
  let owner
  let deviceId = ''

  const set = patch => state.set(current => ({ ...current, ...patch }))
  function updateCaption(current, patch) {
    if (!current || turn !== current) return
    const captions = state.getSnapshot().captions.slice()
    current.index ??= captions.length
    captions[current.index] = { ...captions[current.index], ...patch }
    set({ captions })
  }
  const release = current => {
    const dispose = current.dispose
    current.dispose = undefined
    dispose?.()
  }
  const discard = () => {
    const previous = turn
    turn = undefined
    if (!previous) return
    previous.stopMonitoring?.()
    previous.controller.abort()
    release(previous)
  }
  const close = () => {
    discard()
    send = undefined
    owner = undefined
    deviceId = ''
    state.set(closed)
  }
  const pause = (note = '', outcome = note ? 'Failed' : 'Interrupted') => {
    if (state.getSnapshot().phase === 'off') return
    if (turn?.index !== undefined || note) updateCaption(turn, { outcome, note })
    discard()
    set({ phase: 'paused', note, level: 0 })
  }

  function inScope({ input, question, active }) {
    if (!active || input !== owner) { close(); return false }
    if (document.hidden || question) {
      if (state.getSnapshot().phase !== 'paused') pause()
      return false
    }
    return true
  }
  const live = current => turn === current && inScope(readMain())
  const interrupted = current => {
    if (live(current)) pause(captureProblem('disconnected'), 'Interrupted')
  }
  function accept(current, receipt) {
    current.messageId = receipt.messageId
    updateCaption(current, { status: 'Submitted' })
    if (Object.hasOwn(endedInputs, receipt.status)) pause(t(endedInputs[receipt.status]), receipt.status === 'failed' ? 'Failed' : 'Interrupted')
  }

  function sync() {
    if (state.getSnapshot().phase === 'off') return
    const main = readMain()
    if (!inScope(main)) return
    const current = turn
    if (!current || state.getSnapshot().phase !== 'thinking') return
    if (!current.messageId && current.commandId) {
      const { lastAccepted, pending, sending, error } = owner.getSnapshot()
      if (lastAccepted?.commandId !== current.commandId) {
        if (!sending && pending?.request.commandId !== current.commandId) pause(error || t('Could not submit voice input.'))
        return
      }
      release(current)
      accept(current, lastAccepted)
      if (turn !== current) return
    }
    if (!current.messageId) return
    const input = main.messages.find(message => message.role === 'user' && message.id === current.messageId)
    if (Object.hasOwn(endedInputs, input?.status)) { accept(current, { messageId: current.messageId, status: input.status }); return }
    const reply = main.messages.find(message => message.role === 'main' && message.status === 'completed'
      && message.id === `reply:${current.messageId}`)
    if (!reply) return
    const caption = plainSpeech(reply.text)
    updateCaption(current, { answer: caption })
    if (!caption) { listen(); return }
    const synthesis = window.speechSynthesis
    if (!synthesis || !window.SpeechSynthesisUtterance) { pause(t('Reading aloud is unavailable.')); return }
    set({ phase: 'speaking', caption })
    try {
      const utterance = new window.SpeechSynthesisUtterance(caption)
      utterance.lang = /[\u3400-\u9fff]/u.test(caption) ? 'zh-CN' : 'en-US'
      utterance.onend = () => {
        if (!live(current)) return
        current.dispose = undefined
        listen()
      }
      utterance.onerror = () => { if (live(current)) pause(t('Could not read the reply aloud.')) }
      synthesis.cancel()
      current.dispose = () => synthesis.cancel()
      synthesis.speak(utterance)
    } catch { pause(t('Could not read the reply aloud.')) }
  }

  async function submit(current, words) {
    const text = words.trim()
    if (!text || !live(current) || current.submitted) return
    current.submitted = true
    updateCaption(current, { words: text, status: 'Sending…' })
    set({ phase: 'thinking', caption: text, level: 0 })
    release(current)
    if (readMain().busy) { pause(t('Main is replying…')); return }
    try {
      const submitting = send(text)
      // Main records the command synchronously, before waiting for the Host's acceptance.
      current.commandId = owner?.pendingRequest()?.request.commandId
      const receipt = await submitting
      if (!live(current)) return
      if (current.commandId) { sync(); return }
      if (!receipt?.messageId) { pause(t('Could not submit voice input.')); return }
      accept(current, receipt)
      sync()
    } catch (error) {
      if (!live(current)) return
      if (current.commandId && owner.pendingRequest()?.request.commandId === current.commandId) {
        // A reconnect or explicit retry can settle this exact command while voice stays open.
        current.dispose = owner.subscribe(sync)
        sync()
      } else pause(error?.message || t('Could not submit voice input.'))
    }
  }

  async function recognize(current) {
    const Api = window.SpeechRecognition ?? window.webkitSpeechRecognition
    if (!Api) { pause(t(captureNotes.unavailable)); return }
    try {
      const recognition = new Api()
      const input = deviceId ? await recognitionInput(current.controller.signal, deviceId, () => interrupted(current)) : undefined
      if (!live(current)) { input?.close(); return }
      current.dispose = () => { input?.close(); try { recognition.abort() } catch {} }
      recognition.lang = navigator.language || 'en-US'
      recognition.interimResults = true
      recognition.continuous = false
      recognition.onresult = event => {
        if (!live(current) || current.ended || state.getSnapshot().phase !== 'listening') return
        const results = Array.from(event.results).slice(event.resultIndex)
        const words = results.filter(result => result.isFinal).map(result => result[0]?.transcript ?? '').join(' ')
        if (words.trim()) { void submit(current, words); return }
        const caption = Array.from(event.results, result => result[0]?.transcript ?? '').join(' ')
        updateCaption(current, { words: caption, status: 'Interim' })
        set({ caption })
      }
      recognition.onerror = ({ error }) => {
        if (!live(current) || current.ended || state.getSnapshot().phase !== 'listening' || error === 'no-speech') return
        pause(t(error === 'not-allowed' || error === 'service-not-allowed' ? captureNotes.blocked : "Couldn't hear that"))
      }
      recognition.onend = () => {
        if (!live(current) || current.ended || state.getSnapshot().phase !== 'listening') return
        current.ended = true
        input?.close()
        if (current.index !== undefined) updateCaption(current, { outcome: 'Interrupted' })
        const timer = setTimeout(() => { if (live(current)) listen() }, 250)
        current.dispose = () => clearTimeout(timer)
      }
      if (input) recognition.start(input.track)
      else recognition.start()
    } catch (error) {
      if (live(current)) pause(error?.kind ? captureProblem(error.kind) : t("Couldn't start dictation"))
    }
  }

  async function record(current, speech) {
    try {
      const { catalog, usable } = await speechCatalog(speech)
      if (!live(current)) return
      if (!usable) { pause(t('The speech provider is not ready.')); return }
      const capture = await openCapture(current.controller.signal, { deviceId, onInterrupted: () => interrupted(current) })
      if (!live(current)) { capture.cancel(); return }
      let frame
      current.dispose = () => { cancelAnimationFrame(frame); capture.cancel() }
      const began = performance.now()
      const limit = Math.max(1, catalog.maxDurationSeconds - 1) * 1000
      const detect = turnDetector()
      const finish = async () => {
        set({ phase: 'thinking', level: 0 })
        try {
          const wave = await capture.finish(catalog.maxDurationSeconds)
          if (!live(current)) return
          const words = wave ? await transcribeWave(speech, catalog, wave, current.controller.signal) : ''
          if (!live(current)) return
          if (!words) { listen(); return }
          await submit(current, words)
        } catch (error) {
          if (live(current)) pause(t(captureNotes[error?.kind] ?? "Couldn't hear that"))
        }
      }
      const tick = now => {
        if (!live(current)) return
        const level = capture.level()
        const detected = detect(level, now)
        if (detected === 'done' || (detected === 'speech' && now - began >= limit)) { void finish(); return }
        if (detected === 'waiting' && now - began >= limit) { listen(); return }
        const rounded = Math.round(level * 100) / 100
        if (rounded !== state.getSnapshot().level) set({ level: rounded })
        frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
    } catch (error) {
      if (live(current)) pause(error?.kind ? captureProblem(error.kind) : t("Couldn't start dictation"))
    }
  }

  function listen() {
    const main = readMain()
    if (!send || !inScope(main)) return
    if (main.busy) { pause(t('Main is replying…')); return }
    discard()
    const current = { controller: new AbortController() }
    turn = current
    set({ phase: 'listening', caption: '', note: '', level: 0 })
    current.stopMonitoring = monitorAudioDevices(kind => {
      if (live(current)) pause(captureProblem(kind), 'Interrupted')
    })
    const speech = speechRemote()
    if (speech) void record(current, speech)
    else void recognize(current)
  }

  return { subscribe: state.subscribe, getSnapshot: state.getSnapshot,
    start(submitInput, microphone = '') {
      owner = readMain().input
      send = submitInput
      deviceId = microphone
      listen()
    }, pause, close, sync }
}

const labels = { listening: 'Listening', thinking: 'Waiting for Main…', speaking: 'Speaking', paused: 'Paused' }

function CallCaptions({ captions }) {
  const log = useRef(null)
  const follow = useRef(true)
  const latest = () => {
    follow.current = true
    log.current.scrollTop = log.current.scrollHeight
  }
  useLayoutEffect(() => { if (follow.current) latest() }, [captions])
  return h('section', { className: 'bt-call-captions' },
    h('ol', { ref: log, tabIndex: 0, 'aria-label': t('Call captions'), onScroll: event => {
      const node = event.currentTarget
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 2
    } }, captions.map((entry, index) => h('li', { key: index },
      entry.words ? h('div', null, h('strong', null, t('You'), ' · ', t(entry.status)), ' ', entry.words) : null,
      entry.answer ? h('div', null, h('strong', null, roleName('main')), ' ', entry.answer) : null,
      entry.outcome ? h('div', null, t(entry.outcome), entry.note ? ' · ' + entry.note : null) : null))),
    captions.length ? h('button', { type: 'button', className: 'bt-soft', onClick: latest }, t('Latest caption'))
      : h('span', null, t('Waiting for speech…')))
}

export function VoiceMode({ state, error, errorAction, onPause, onResume, onClose, busy, onStop, stopping, deviceOptions }) {
  const toggle = useRef(null)
  const deviceTrigger = useRef(null)
  const [checking, setChecking] = useState(false)
  const [showCaptions, setShowCaptions] = useState(false)
  useEffect(() => { toggle.current?.focus() }, [])
  const paused = state.phase === 'paused'
  return h('section', { className: 'bt-main-composer bt-main-voice', 'aria-label': t('Voice chat with {name}', { name: roleName('main') }),
    onKeyDown: event => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose() }
    } },
  h('div', { className: 'bt-voice-stage', 'data-phase': state.phase },
    h('div', { className: 'bt-voice-orb', style: { '--bt-level': state.level }, 'aria-hidden': true },
      h('span', { className: 'bt-voice-ring' }), h('span', { className: 'bt-voice-ring bt-voice-ring-2' }),
      h(BotMark, { size: 48, state: state.phase === 'thinking' ? 'thinking' : state.phase === 'speaking' ? 'sending' : 'idle' })),
    h('div', { className: 'bt-voice-status', role: 'status' }, t(labels[state.phase])),
    state.caption && !showCaptions ? h('div', { className: 'bt-voice-caption' }, state.caption) : null,
    error || state.note ? h('div', { className: 'bt-voice-note', role: 'alert' }, error ?? state.note) : null),
  showCaptions ? h(CallCaptions, { captions: state.captions }) : null,
  checking && paused ? h(VoiceDevices, { ...deviceOptions, onClose: () => {
    setChecking(false)
    deviceTrigger.current?.focus({ preventScroll: true })
  } }) : null,
  h('div', { className: 'bt-voice-bar' },
    h('button', { ref: toggle, type: 'button', className: 'bt-voice-btn', 'aria-pressed': paused, disabled: paused && (busy || checking),
      'aria-label': t(paused ? 'Resume voice chat' : 'Pause voice chat'), onClick: paused ? onResume : onPause },
    h(MicIcon, { size: 20 }), paused ? h('span', { className: 'bt-voice-slash', 'aria-hidden': true }) : null),
    h('button', { type: 'button', className: 'bt-voice-btn bt-voice-end', 'aria-label': t('End voice chat'), onClick: onClose }, h(CloseIcon)),
    h('button', { type: 'button', className: 'bt-soft', 'aria-expanded': showCaptions,
      onClick: () => setShowCaptions(value => !value) }, t('Captions')),
    h('button', { type: 'button', className: 'bt-soft', ref: deviceTrigger, 'aria-expanded': checking,
      onClick: () => { if (!paused) onPause(); setChecking(value => !value) } }, t('Check voice devices')),
    errorAction ? h('button', { className: 'bt-soft', type: 'button', onClick: errorAction }, t('Send again')) : null,
    onStop ? h('button', { className: 'bt-soft', type: 'button', 'data-action': 'stop-main', disabled: stopping, onClick: onStop },
      t(stopping ? 'Stopping…' : 'Stop reply')) : null))
}

export const MAIN_VOICE_CSS = `
.bt-main-voice{max-height:65vh;overflow:auto;overscroll-behavior:contain}
.bt-main-voice .bt-voice-stage{min-width:0;padding:8px;margin-inline:auto;overflow-wrap:anywhere}
.bt-main-voice .bt-voice-orb{width:72px;height:64px;margin:0}
.bt-main-voice .bt-voice-ring{inset:2px}.bt-main-voice .bt-voice-ring-2{inset:-4px}
.bt-main-voice .bt-voice-caption{min-height:0;font-size:var(--bt-font-body)}
.bt-call-captions{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:8px;min-width:0;padding:4px 8px;color:var(--bt-ink);font-size:var(--bt-font-body)}
.bt-call-captions ol{margin:0;padding-inline-start:28px;overflow:auto;max-height:20vh;overflow-wrap:anywhere;overscroll-behavior:contain;overflow-anchor:none}
.bt-call-captions ol:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-call-captions li+li{margin-top:8px;padding-top:8px;border-top:1px solid var(--bt-line)}
.bt-call-captions strong{color:var(--bt-accent-text)}
.bt-main-voice .bt-voice-bar{justify-content:center;align-items:center;flex-wrap:wrap;gap:8px;padding:4px 0}
.bt-main-voice .bt-voice-btn{width:36px;height:36px}
.bt-main-voice-toggle{display:inline-flex;align-items:center;justify-content:center;gap:6px;animation:bt-icon-swap ${SPRING_POP.duration}ms ${SPRING_POP.easing}}
:is(.bt-main-voice button,.bt-main-voice-toggle):focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
body[data-bt-motion=quiet] :is(.bt-main-voice .bt-voice-ring,.bt-main-voice .bt-voice-caption,.bt-main-voice .bt-voice-btn,.bt-main-voice-toggle){animation:none;transition:none}
@media(prefers-reduced-motion:reduce){:is(.bt-main-voice .bt-voice-ring,.bt-main-voice .bt-voice-btn,.bt-main-voice-toggle){animation:none;transition:none}.bt-main-voice .bt-voice-ring{transform:none}}
`
