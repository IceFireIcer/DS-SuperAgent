// The recognizer of DSH's Voice Input plugin (local or cloud). Its `speech` Remote
// exists only while that plugin is on; the browser's own speech service stays the
// fallback. The plugin takes one complete 16 kHz mono PCM16 WAV per request.
export const VOICE_BUNDLE = '@deepseek-ai/dsh-experimental-voice-input-bundle'
const USABLE = new Set(['ready', 'standby', 'waking'])

export async function speechCatalog(speech) {
  const result = await speech.catalog()
  if (!result?.ok) throw new Error(result?.error?.message ?? 'Speech catalog failed')
  const catalog = result.value
  const provider = catalog.providers.find(item => item.id === catalog.selection.providerId)
  return { catalog, usable: USABLE.has(provider?.preparation?.phase) }
}

// Ask the provider to prepare. A refused request resolves as a result, not a
// rejection, so both shapes come back as false: no preparation task started.
export async function requestPreparation(speech, providerId) {
  try {
    const result = await speech.prepare(providerId)
    return result?.ok !== false
  } catch {
    return false
  }
}

// One catalog poll while the voice pane waits on preparation: 'usable' starts
// listening; 'done' is a terminal state that left the provider unusable —
// cancelled, failed, back at unprepared, or the provider gone — where the
// setup step shows again and can be retried; anything else keeps waiting,
// 'pct' carrying download progress when the provider reports byte totals.
export function preparationStep(catalog) {
  const preparation = catalog.providers.find(item => item.id === catalog.selection.providerId)?.preparation
  if (preparation === undefined) return { state: 'done', failed: false }
  if (USABLE.has(preparation.phase)) return { state: 'usable' }
  if (preparation.phase === 'failed' || preparation.phase === 'cancelled' || preparation.phase === 'unprepared') {
    return { state: 'done', failed: preparation.phase === 'failed' }
  }
  const pct = preparation.phase === 'downloading' && preparation.totalBytes
    ? Math.floor((preparation.completedBytes / preparation.totalBytes) * 100)
    : undefined
  return { state: 'waiting', pct }
}

export function waveBytes(samples, rate = 16000) {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (at, text) => { for (let index = 0; index < text.length; index += 1) bytes[at + index] = text.charCodeAt(index) }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  ascii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((sample, index) => {
    const value = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + index * 2, value < 0 ? Math.round(value * 0x8000) : Math.round(value * 0x7fff), true)
  })
  return bytes
}

export function base64Of(bytes) {
  let text = ''
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(text)
}

const captureError = (kind, cause) => Object.assign(new Error(kind), { kind, cause })

// Browsers that only support start() silently ignore the track argument. Refuse a
// selected microphone there instead of opening the system default by mistake.
export async function recognitionInput(signal, deviceId, onInterrupted) {
  const agent = navigator.userAgent ?? ''
  const chromium = Number(/Chrome\/(\d+)/u.exec(agent)?.[1])
  const firefox = Number(/Firefox\/(\d+)/u.exec(agent)?.[1])
  if (/Android|Mobile/u.test(agent) || !(chromium >= 135 || firefox >= 160)) throw captureError('default-only')
  const stream = await openMicrophone(signal, deviceId)
  const track = stream.getAudioTracks()[0]
  const close = () => {
    track?.removeEventListener('ended', onInterrupted)
    stream.getTracks().forEach(item => item.stop())
  }
  if (!track || track.readyState === 'ended' || signal.aborted) { close(); throw captureError('missing') }
  track.addEventListener('ended', onInterrupted)
  return { track, close }
}

export function monitorAudioDevices(interrupt) {
  const media = navigator.mediaDevices
  let permission
  let disposed = false
  const change = () => { if (!disposed) interrupt('changed') }
  const revoke = () => { if (!disposed && permission?.state !== 'granted') interrupt('blocked') }
  media?.addEventListener?.('devicechange', change)
  if (navigator.permissions?.query) {
    void navigator.permissions.query({ name: 'microphone' }).then(status => {
      if (disposed) return
      permission = status
      status.addEventListener?.('change', revoke)
      if (status.state === 'denied') revoke()
    }).catch(() => {})
  }
  return () => {
    disposed = true
    media?.removeEventListener?.('devicechange', change)
    permission?.removeEventListener?.('change', revoke)
  }
}

async function openMicrophone(signal, deviceId) {
  signal?.throwIfAborted()
  const devices = navigator.mediaDevices
  if (!devices?.getUserMedia) throw captureError('unavailable')
  const audio = { echoCancellation: true, noiseSuppression: true }
  if (deviceId) audio.deviceId = { exact: deviceId }
  let stream
  try {
    stream = await devices.getUserMedia({ audio, video: false })
  } catch (error) {
    const reasons = { NotAllowedError: 'blocked', SecurityError: 'blocked', NotFoundError: 'missing',
      OverconstrainedError: 'missing', NotReadableError: 'busy', AbortError: 'busy' }
    throw captureError(reasons[error?.name] ?? 'failed', error)
  }
  if (signal?.aborted) {
    stream.getTracks().forEach(track => track.stop())
    signal.throwIfAborted()
  }
  const track = stream.getAudioTracks?.()[0]
  const actual = track?.getSettings?.().deviceId
  if (track?.readyState === 'ended' || deviceId && actual && actual !== deviceId) {
    stream.getTracks().forEach(item => item.stop())
    throw captureError('missing')
  }
  return stream
}

// One microphone recording. Only transcription converts the local sample to PCM.
export async function openCapture(signal, { deviceId, onInterrupted } = {}) {
  const platform = globalThis.window ?? globalThis
  if (!platform.MediaRecorder || !platform.AudioContext) throw captureError('unavailable')
  const stream = await openMicrophone(signal, deviceId)
  let audio
  let recorder
  try {
    signal?.throwIfAborted()
    audio = new platform.AudioContext()
    const analyser = audio.createAnalyser()
    analyser.fftSize = 512
    audio.createMediaStreamSource(stream).connect(analyser)
    const frame = new Float32Array(analyser.fftSize)
    recorder = new platform.MediaRecorder(stream)
    const chunks = []
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data) }
    recorder.start()
    return captureHandle(stream, audio, analyser, frame, recorder, chunks, onInterrupted)
  } catch (error) {
    // The microphone is already open: a failed recorder leaves its track live
    // until the page goes away, and nothing else holds the stream to stop it.
    try { if (recorder && recorder.state !== 'inactive') recorder.stop() } catch {}
    stream.getTracks().forEach(track => track.stop())
    try { void audio?.close().catch(() => {}) } catch {}
    throw captureError('failed', error)
  }
}

function captureHandle(stream, audio, analyser, frame, recorder, chunks, onInterrupted) {
  let closed = false
  const interrupted = () => { if (!closed) onInterrupted?.() }
  for (const track of stream.getTracks()) track.addEventListener?.('ended', interrupted)
  recorder.onerror = interrupted
  const close = () => {
    if (closed) return
    closed = true
    try { if (recorder.state !== 'inactive') recorder.stop() } catch {}
    for (const track of stream.getTracks()) {
      track.removeEventListener?.('ended', interrupted)
      track.stop()
    }
    void audio.close().catch(() => {})
  }
  async function sample() {
    if (closed || recorder.state === 'inactive') return null
    await new Promise(resolve => { recorder.onstop = resolve; recorder.stop() })
    if (closed) return null
    stream.getTracks().forEach(track => track.stop())
    const blob = new (globalThis.window ?? globalThis).Blob(chunks, { type: recorder.mimeType })
    chunks.length = 0
    return blob.size ? blob : null
  }
  return {
    level() {
      if (closed) return 0
      analyser.getFloatTimeDomainData(frame)
      let sum = 0
      for (const sample of frame) sum += sample * sample
      return Math.min(1, Math.sqrt(sum / frame.length) * 4)
    },
    cancel: close,
    async finishSample() {
      try { return await sample() } finally { close() }
    },
    async finish(maxSeconds) {
      try {
        const blob = await sample()
        if (!blob) return null
        const decoded = await audio.decodeAudioData(await blob.arrayBuffer())
        const length = Math.max(1, Math.floor(Math.min(decoded.duration, maxSeconds) * 16000))
        const offline = new (globalThis.window ?? globalThis).OfflineAudioContext(1, length, 16000)
        const source = offline.createBufferSource()
        source.buffer = decoded
        source.connect(offline.destination)
        source.start()
        return waveBytes((await offline.startRendering()).getChannelData(0))
      } finally { close() }
    },
  }
}

export async function transcribeWave(speech, catalog, wave, signal) {
  if (wave.byteLength > catalog.maxAudioBytes) throw captureError('too-long')
  const result = await speech.transcribe({ audioBase64: base64Of(wave), ...catalog.selection }, signal)
  if (!result?.ok) throw Object.assign(new Error(result?.error?.message ?? 'Transcription failed'), { kind: 'service' })
  return String(result.value?.text ?? '').trim()
}

// The full closing Assistant text of a finished turn: what voice chat speaks.
// undefined while the chat view has not materialized the turn; '' when the turn
// closed without assistant text.
export function closingReplyText(chat, turn) {
  const location = chat?.timeline?.turns?.get(turn)
  if (location === undefined) return undefined
  const closing = location.data?.get('turn-tail')?.closing
  if (closing === undefined) return undefined
  if (closing === null) return ''
  return (closing.blocks ?? []).filter(block => block.kind === 'text' && block.text.trim() !== '').map(block => block.text).join('\n\n')
}

// Voice activity on the loudness of each animation frame: speech starts above
// `loud`, and the turn ends after `quietMs` below `quiet`.
export function turnDetector({ loud = 0.12, quiet = 0.06, quietMs = 1200 } = {}) {
  let spokeAt = 0
  let quietSince = 0
  return (level, now) => {
    if (level >= loud) { spokeAt ||= now; quietSince = 0; return 'speech' }
    if (!spokeAt) return 'waiting'
    if (level < quiet) quietSince ||= now
    return quietSince && now - quietSince >= quietMs ? 'done' : 'speech'
  }
}
