import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CloseIcon } from './icons.js'
import { t } from './i18n.js'
import { monitorAudioDevices, openCapture, speechCatalog } from './speech.js'

const problems = {
  changed: 'Audio devices changed. Check your devices and resume when ready.',
  'default-only': 'Browser recognition needs the system default input here. Choose it and retry.',
  blocked: 'Allow microphone access in device settings, then retry.',
  missing: 'Microphone not found. Connect or choose another input.',
  busy: 'Microphone is busy. Close other audio apps and retry.',
  unavailable: 'Recording is unavailable here. Try another browser.',
  failed: 'Recording failed. Check the input and retry.',
  silent: 'No sound detected. Check mute and try speaking closer.',
  playback: 'Playback failed. Check the speaker and try again.',
  disconnected: 'The microphone disconnected. Choose an input and retry.',
}

export function captureProblem(kind) {
  return t(problems[kind] ?? problems.failed)
}

function deviceSelect(label, devices, value, onChange) {
  return h('label', null, label,
    h('select', { 'aria-label': label, value, onChange: event => onChange(event.target.value) },
      h('option', { value: '' }, t('System default')),
      value && !devices.some(item => item.deviceId === value)
        ? h('option', { value, disabled: true }, t('Disconnected')) : null,
      devices.map((item, index) => h('option', { key: item.deviceId, value: item.deviceId }, item.label || label + ' ' + (index + 1)))))
}

function releaseTest(test) {
  if (!test) return
  clearTimeout(test.timer)
  cancelAnimationFrame(test.frame)
  test.stopMonitoring?.()
  test.controller.abort()
  test.capture?.cancel()
  if (test.player) {
    test.player.onended = test.player.onerror = null
    test.player.pause()
    test.player.removeAttribute('src')
  }
  if (test.url) window.URL.revokeObjectURL(test.url)
}

const blockers = {
  HOST_VERSION_UNKNOWN: 'Host version unknown.',
  HOST_VERSION_UNVERIFIED: 'Host version has not been verified.',
  MAIN_COMMAND_REQUIRED: 'Main command access is required.',
  MAIN_MODEL_REQUIRED: 'Choose a Main model.',
  RECOGNITION_UNAVAILABLE: 'Host recognition is unavailable.',
  RECOGNITION_VERSION_UNKNOWN: 'Recognition version is unknown.',
  RECOGNITION_VERSION_UNVERIFIED: 'Recognition version has not been verified.',
  RECOGNITION_NOT_READY: 'The speech provider is not ready.',
  SYNTHESIS_VERSION_UNKNOWN: 'Read-aloud version is unknown.',
  SYNTHESIS_VERSION_UNVERIFIED: 'Read-aloud version has not been verified.',
  DUPLEX_CONTRACT_MISSING: 'No continuous audio input or call cancellation contract.',
  CALL_METERING_MISSING: 'Call metering and billing source are unconfirmed.',
}

function voiceService(label, status, version) {
  if (!status?.provider) return null
  const { name, id, location } = status.provider
  const availability = status.ready ? t('Ready') : status.reason === 'sign-in-required' ? t('Sign-in required') : t('Unavailable')
  return h('div', null, [label, name || id, location === 'host-local' ? t('Local Host') : t('Cloud'), version, availability].filter(Boolean).join(' · '))
}

export function RealtimeReadiness({ checkVoice, onVoiceSettings, inputAvailable, readOnly = false }) {
  const [report, setReport] = useState(null)
  const [checking, setChecking] = useState(false)
  const [permission, setPermission] = useState('unknown')
  const revision = useRef(0)
  const microphoneAccess = useRef(null)
  const permissionChanged = useRef(() => setPermission(microphoneAccess.current?.state ?? 'unknown')).current
  useEffect(() => () => {
    revision.current++
    microphoneAccess.current?.removeEventListener?.('change', permissionChanged)
  }, [])
  const check = async () => {
    const request = ++revision.current
    setChecking(true)
    setReport(null)
    try {
      const [status, mic] = await Promise.allSettled([checkVoice(), readOnly ? undefined : navigator.permissions?.query({ name: 'microphone' })])
      if (request !== revision.current) return
      microphoneAccess.current?.removeEventListener?.('change', permissionChanged)
      microphoneAccess.current = mic.value
      microphoneAccess.current?.addEventListener?.('change', permissionChanged)
      permissionChanged()
      setReport(status.value ?? { error: true })
    } catch { if (request === revision.current) setReport({ error: true }) }
    finally { if (request === revision.current) setChecking(false) }
  }
  const contract = report?.contract
  const service = report?.service
  const model = report?.mainModel
  const ready = !readOnly && report?.ready === true && report.authorized === true && report.blockers?.length === 0
    && contract?.continuousInput && contract.streamedReplyAudio && contract.callCancellation && contract.callUsage
    && service?.provider && service.model && service.destination && service.billingSource
    && model?.provider && model.model && inputAvailable && permission === 'granted'
  return h('div', { className: 'bt-voice-readiness' },
    h('div', { className: 'bt-device-line' },
      h('button', { type: 'button', className: 'bt-soft', onClick: check, disabled: checking }, t('Check realtime voice')),
      report && !report.paired && onVoiceSettings ? h('button', { type: 'button', className: 'bt-soft',
        onClick: event => onVoiceSettings('status', event.currentTarget) }, t('Open product status')) : null,
      report?.blockers?.some(item => item.code === 'MAIN_MODEL_REQUIRED') && onVoiceSettings ? h('button', { type: 'button', className: 'bt-soft',
        onClick: event => onVoiceSettings('roles', event.currentTarget) }, t('Open role settings')) : null,
      report?.blockers?.some(item => item.code === 'RECOGNITION_UNAVAILABLE') && onVoiceSettings ? h('button', { type: 'button', className: 'bt-soft',
        onClick: event => onVoiceSettings('built-in-plugins', event.currentTarget) }, t('Built-in plugins')) : null),
    report?.error ? h('div', { role: 'alert' }, t('Could not check voice services. Try again.')) : report ? h('div', { role: 'status' },
      h('strong', null, t(ready ? 'Realtime voice ready' : 'Realtime voice unavailable')),
      h('div', null, report.paired ? t('Paired device') : t('Local Host'), ' · DSH ', report.hostVersion ?? t('Unknown'), ' · ',
        model ? 'Main ' + model.provider + '/' + model.model : t('Choose a Main model.'), ' · ',
        t('DeepSeek account {state}', { state: t(report.account === 'signed-in' ? 'Signed in'
          : report.account === 'signed-out' ? 'Signed out' : 'Unknown') })),
      voiceService(t('Host recognition'), report.recognition, report.versions?.recognition),
      voiceService(t('Host read-aloud'), report.synthesis, report.versions?.synthesis),
      service ? h('div', null, [service.provider, service.model, service.destination, service.billingSource].filter(Boolean).join(' · '))
        : h('div', null, t('No realtime voice service configured.')),
      readOnly ? null : permission !== 'granted' ? h('div', null, permission === 'denied' ? captureProblem('blocked') : t('Test the microphone to confirm access.'))
        : !inputAvailable ? h('div', null, captureProblem('missing')) : null,
      (report.blockers ?? []).map(({ code }) => h('div', { key: code }, t(blockers[code] ?? 'Could not check voice services. Try again.'))),
      !service?.billingSource && !report.blockers?.some(item => item.code === 'CALL_METERING_MISSING')
        ? h('div', null, t(blockers.CALL_METERING_MISSING)) : null,
      h('div', null, t('Continuous audio starts only after confirmation. Pause or end the call to stop sending.')),
      !ready && !readOnly && report.authorized ? h('div', null, t('You can still try dictation or turn-based voice.')) : null) : null)
}

export function VoiceDevices({ speechRemote, microphone, onMicrophone, onClose, checkVoice, onVoiceSettings }) {
  const [devices, setDevices] = useState([])
  const [speaker, setSpeaker] = useState('')
  const [level, setLevel] = useState(0)
  const [phase, setPhase] = useState('idle')
  const [problem, setProblem] = useState('')
  const [source, setSource] = useState('')
  const current = useRef(null)
  const trigger = useRef(null)
  const refresh = useRef(0)
  const media = navigator.mediaDevices
  const byKind = kind => devices.filter(item => item.kind === kind)
  const inputAvailable = byKind('audioinput').some(device => !microphone || device.deviceId === microphone)
  const canChooseSpeaker = typeof window.HTMLMediaElement?.prototype.setSinkId === 'function'
  const list = async () => {
    const request = ++refresh.current
    try {
      const items = await media?.enumerateDevices?.()
      if (request === refresh.current) setDevices(items ?? [])
    } catch { if (request === refresh.current) setDevices([]) }
  }
  const reset = (issue = '') => {
    const test = current.current
    current.current = null
    releaseTest(test)
    setProblem(issue)
    setPhase('idle')
    setLevel(0)
  }
  useLayoutEffect(() => {
    trigger.current?.focus()
    void list()
    const hidden = () => { if (document.hidden) onClose() }
    media?.addEventListener?.('devicechange', list)
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', onClose)
    return () => {
      refresh.current++
      media?.removeEventListener?.('devicechange', list)
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', onClose)
      const test = current.current
      current.current = null
      releaseTest(test)
    }
  }, [])
  useEffect(() => {
    let live = true
    const speech = speechRemote?.()
    if (!speech) {
      setSource(t(window.SpeechRecognition || window.webkitSpeechRecognition ? 'Browser recognition' : 'Recognition unavailable'))
      return
    }
    void speechCatalog(speech).then(({ catalog, usable }) => {
      if (!live) return
      const provider = catalog.providers.find(item => item.id === catalog.selection.providerId)
      const name = provider?.name ?? catalog.selection.providerId
      const location = provider?.location === 'cloud' ? t('Cloud') : provider?.location === 'host-local' ? t('Local Host') : ''
      const status = usable ? t('Ready') : provider?.preparation?.reason === 'sign-in-required'
        ? t('Sign-in required') : t('The speech provider is not ready.')
      setSource([name, location, status].filter(Boolean).join(' · '))
    }).catch(() => { if (live) setSource(t('Recognition unavailable')) })
    return () => { live = false }
  }, [])

  const finish = async test => {
    if (current.current !== test || !test.capture || test.finishing) return
    test.finishing = true
    clearTimeout(test.timer)
    cancelAnimationFrame(test.frame)
    setPhase('finishing')
    setLevel(0)
    try {
      const sample = await test.capture.finishSample()
      if (current.current !== test) return
      test.capture = null
      if (!sample || !test.heard) { reset('silent'); return }
      test.url = window.URL.createObjectURL(sample)
      setPhase('ready')
    } catch { if (current.current === test) reset('failed') }
  }

  const start = async () => {
    reset()
    const test = { controller: new AbortController() }
    current.current = test
    setPhase('requesting')
    try {
      const capture = await openCapture(test.controller.signal, { deviceId: microphone,
        onInterrupted: () => { if (current.current === test) reset('disconnected') } })
      if (current.current !== test) { capture.cancel(); return }
      test.capture = capture
      test.stopMonitoring = monitorAudioDevices(kind => { if (current.current === test) reset(kind) })
      setPhase('recording')
      void list()
      const tick = () => {
        if (current.current !== test || test.finishing) return
        const value = Math.round(capture.level() * 100)
        if (value >= 2) test.heard = true
        setLevel(value)
        test.frame = requestAnimationFrame(tick)
      }
      test.timer = setTimeout(() => void finish(test), 5000)
      tick()
    } catch (error) { if (current.current === test) reset(error.kind ?? 'failed') }
  }

  const stopPlayback = (test, player, issue = '') => {
    if (current.current !== test || test.player !== player) return
    test.player = null
    player.onended = player.onerror = null
    player.pause()
    player.removeAttribute('src')
    setProblem(issue)
    setPhase('ready')
  }
  const play = async () => {
    const test = current.current
    if (!test?.url) return
    if (test.player) { stopPlayback(test, test.player); return }
    setProblem('')
    setPhase('playing')
    const player = new window.Audio(test.url)
    test.player = player
    player.onended = () => stopPlayback(test, player)
    player.onerror = () => stopPlayback(test, player, 'playback')
    try {
      if (speaker) await player.setSinkId(speaker)
      if (test === current.current && test.player === player) await player.play()
    } catch { stopPlayback(test, player, 'playback') }
  }
  const recording = phase === 'recording'
  const testing = phase === 'requesting' || recording
  const choices = kind => byKind(kind).filter(item => item.deviceId && item.deviceId !== 'default')
  return h('section', { className: 'bt-voice-devices', 'aria-label': t('Check voice devices'), onKeyDown: event => {
    if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose() }
  } },
  h('div', { className: 'bt-device-line' },
    h('strong', null, t('Check voice devices')),
    h('button', { type: 'button', className: 'bt-soft', onClick: onClose, 'aria-label': t('Close device check') }, h(CloseIcon))),
  h('div', { className: 'bt-device-line' },
    deviceSelect(t('Microphone'), choices('audioinput'), microphone, id => { reset(); onMicrophone(id) }),
    canChooseSpeaker && choices('audiooutput').length ? deviceSelect(t('Test speaker'), choices('audiooutput'), speaker, id => {
      const test = current.current
      if (test?.player) stopPlayback(test, test.player)
      setSpeaker(id)
    }) : null),
  h('div', { className: 'bt-device-line' },
    h('button', { ref: trigger, type: 'button', className: 'bt-soft', disabled: phase === 'finishing', onClick: () => {
      if (recording) void finish(current.current)
      else if (testing) reset()
      else void start()
    } }, t(recording ? 'Finish test' : testing ? 'Cancel' : 'Test microphone')),
    recording ? h('button', { type: 'button', className: 'bt-soft', onClick: () => reset() }, t('Discard sample')) : null,
    h('meter', { min: 0, max: 100, value: level, 'aria-label': t('Input level') }),
    phase === 'playing' || phase === 'ready' ? h('button', { type: 'button', className: 'bt-soft', onClick: () => void play() },
      t(phase === 'playing' ? 'Stop playback' : 'Play sample')) : null),
  h('div', { role: 'status' }, problem ? captureProblem(problem) : t(recording ? 'Recording locally for up to 5 seconds.'
    : phase === 'requesting' ? 'Waiting for microphone permission…' : 'The test sample stays on this device until you leave.')),
  h('div', { className: 'bt-device-source' }, source, ' · ', t(window.speechSynthesis && window.SpeechSynthesisUtterance
    ? 'Browser read-aloud' : 'Reading aloud is unavailable.')),
  checkVoice ? h(RealtimeReadiness, { checkVoice, onVoiceSettings, inputAvailable: !!media?.getUserMedia && inputAvailable }) : null)
}

export const VOICE_DEVICE_CSS = `
.bt-voice-devices{display:grid;flex:none;gap:8px;max-height:36vh;overflow:auto;overscroll-behavior:contain;padding:8px;color:var(--bt-ink);font-size:var(--bt-font-body);overflow-wrap:anywhere}
.bt-voice-devices .bt-device-line{display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-width:0}
.bt-voice-devices strong{flex:1}
.bt-voice-devices label{display:grid;min-width:0;gap:4px;flex:1 1 180px}
.bt-voice-devices select{min-width:0;max-width:100%;padding:6px;color:inherit;background:var(--bt-surface-soft);border:1px solid var(--bt-line);border-radius:var(--bt-radius-sm)}
.bt-voice-devices meter{flex:1;min-width:72px;accent-color:var(--bt-accent)}
.bt-device-source{color:var(--bt-ink-2)}
.bt-voice-readiness{display:grid;gap:6px;min-width:0;border-top:1px solid var(--bt-line);padding-top:8px}
.bt-voice-readiness [role=status]{line-height:1.5}
.bt-voice-devices :is(button,select):focus-visible{outline:2px solid var(--bt-focus);outline-offset:1px}
`
