import { createElement as h, useEffect, useRef, useState } from 'react'
import { ArrowUpIcon, MicIcon, PaperclipIcon, WaveIcon } from './icons.js'
import { openCapture, speechCatalog, transcribeWave } from './speech.js'
import { t } from './i18n.js'
import { VoiceMode } from './main-voice.js'
import { mainInputStatus } from './main-inputs.js'

function InputProgress({ messages, receipts, pending, busy, draft, activeMessageId, stopping, native, renderAttachments }) {
  const known = new Set(messages.map(message => message.id))
  const inputs = messages.filter(message => message.role === 'user' && (message.id.startsWith('main-input-')
    || message.id === activeMessageId || ['queued', 'running', 'stopping'].includes(message.status)))
  inputs.push(...receipts.filter(item => !known.has(item.id)))
  const current = inputs.find(message => message.id === activeMessageId)
  const queued = inputs.filter(message => message.status === 'queued' && message.id !== activeMessageId)
  const recent = native ? inputs.filter(message => ['completed', 'stopped', 'interrupted', 'failed'].includes(message.status)).reverse() : []
  const detail = message => message.text || message.attachments?.map(item => item.name).join(', ')
  const list = (items, showStatus) => h('ol', null, items.map(message => h('li', { key: message.id },
    showStatus ? h('span', { className: 'bt-main-receipt' }, mainInputStatus(message.status)) : null,
    h('span', null, detail(message)), message.attachments?.length ? renderAttachments?.(message.attachments) : null)))
  if (!draft && !pending && !activeMessageId && !queued.length && !recent.length) return null
  return h('div', { className: 'bt-main-progress' },
    h('div', { className: 'bt-main-progress-line', role: 'status' },
      activeMessageId ? h('span', { className: 'bt-main-current', id: 'bt-main-current' },
        stopping ? t('Stopping this Main reply…') : t('Main is replying…'),
        current ? h('span', { title: detail(current) }, detail(current)) : null) : null,
      busy ? h('span', null, t('Sending…')) : pending ? h('span', null, t('Awaiting confirmation'))
        : draft ? h('span', null, t('Draft')) : null),
    recent.length ? h('details', { className: 'bt-main-recent' },
      h('summary', null, t('Recent inputs'), !activeMessageId && !queued.length ? ` · ${mainInputStatus(recent[0].status)}` : null),
      list(recent, true)) : null,
    queued.length ? h('details', { className: 'bt-main-queue' },
      h('summary', null, queued.length === 1 ? t('1 input queued') : t('{count} inputs queued', { count: queued.length })),
      list(queued, false)) : null)
}

export function MainComposer({ onSend, onStop, busy, stopping, ready = true, readOnly = false, error, value, onValueChange, directoryControl,
  errorAction, replying, activeMessageId, messages = [], receipts = [], pending, selection, native, renderAttachments,
  directoryBusy = false, attachments = [], onFiles, onRemoveAttachment, uploading = false, speechRemote,
  voice, onVoiceStart, onVoicePause, onVoiceResume, onVoiceClose }) {
  const [draft, setDraft] = useState('')
  const [voiceState, setVoiceState] = useState('idle')
  const [voiceError, setVoiceError] = useState(null)
  const fileInput = useRef(null)
  const capture = useRef(null)
  const voiceGeneration = useRef(0)
  const voiceStart = useRef(null)
  const textInput = useRef(null)
  const restoreFocus = useRef(false)
  const voiceOpen = Boolean(voice && voice.phase !== 'off')
  useEffect(() => {
    if (!voiceOpen && restoreFocus.current) {
      restoreFocus.current = false
      ;(voiceStart.current ?? textInput.current)?.focus()
    }
  }, [voiceOpen])
  const text = value ?? draft
  const setText = next => onValueChange ? onValueChange(next) : setDraft(next)
  const latestText = useRef(text)
  latestText.current = text
  useEffect(() => {
    if (selection?.current && textInput.current) textInput.current.setSelectionRange(...selection.current)
  }, [selection, voiceOpen])
  useEffect(() => {
    const input = textInput.current
    if (!input) return
    input.style.height = '0px'
    const height = Math.max(32, Math.min(144, input.scrollHeight))
    input.style.height = `${height}px`
    input.style.overflowY = input.scrollHeight > 144 ? 'auto' : 'hidden'
  }, [text])
  const insertTranscript = words => {
    const current = latestText.current
    const next = `${current}${current && !/\s$/u.test(current) ? ' ' : ''}${words}`
    latestText.current = next
    setText(next)
  }
  const dictation = useDictation((words, final) => { if (final) insertTranscript(words.trim()) })
  useEffect(() => () => {
    voiceGeneration.current += 1
    if (capture.current?.timer) clearTimeout(capture.current.timer)
    capture.current?.controller.abort()
    capture.current?.handle.cancel()
  }, [])
  const finishCapture = async () => {
    const active = capture.current
    if (!active) return
    capture.current = null
    clearTimeout(active.timer)
    setVoiceState('transcribing')
    try {
      const wave = await active.handle.finish(active.catalog.maxDurationSeconds)
      const words = wave ? await transcribeWave(active.speech, active.catalog, wave, active.controller.signal) : ''
      if (voiceGeneration.current === active.generation && words.trim()) insertTranscript(words.trim())
    } catch (reason) {
      if (voiceGeneration.current === active.generation) setVoiceError(t(reason?.kind === 'too-long'
        ? 'The recording is too long.' : "Couldn't hear that"))
    } finally { if (voiceGeneration.current === active.generation) setVoiceState('idle') }
  }
  const toggleVoice = async () => {
    if (voiceState === 'preparing' || voiceState === 'transcribing') return
    if (capture.current) { await finishCapture(); return }
    const speech = speechRemote?.()
    if (!speech) {
      if (dictation.listening) dictation.stop()
      else dictation.start()
      return
    }
    setVoiceError(null)
    setVoiceState('preparing')
    const generation = ++voiceGeneration.current
    try {
      const { catalog, usable } = await speechCatalog(speech)
      if (voiceGeneration.current !== generation) return
      if (!usable) { setVoiceError(t('The speech provider is not ready.')); setVoiceState('idle'); return }
      const handle = await openCapture()
      if (voiceGeneration.current !== generation) { handle.cancel(); return }
      const timer = setTimeout(() => { void finishCapture() }, catalog.maxDurationSeconds * 1000)
      capture.current = { handle, catalog, speech, generation, controller: new AbortController(), timer }
      setVoiceState('recording')
    } catch (reason) {
      if (voiceGeneration.current === generation) {
        setVoiceError(t(reason?.kind === 'blocked' ? 'Microphone access is blocked' : "Couldn't start dictation"))
        setVoiceState('idle')
      }
    }
  }
  const hasContent = Boolean(text.trim() || attachments.length)
  const showVoiceStart = onVoiceStart && !hasContent && !readOnly && !busy && !replying && !pending
  const canSubmit = ready && !busy && !directoryBusy && !uploading && voiceState === 'idle' && !dictation.listening
    && !readOnly && hasContent && (!pending || pending.request.text === text)
  const submit = async event => {
    event.preventDefault()
    if (!canSubmit) return
    if (await onSend(text) && !onValueChange) setDraft(current => current === text ? '' : current)
  }
  if (voiceOpen) return h(VoiceMode, { state: voice, error, onPause: onVoicePause, onResume: onVoiceResume,
    onClose: () => { restoreFocus.current = true; onVoiceClose() }, busy: busy || replying || directoryBusy || uploading || Boolean(pending), onStop, stopping })

  const sendLabel = t(readOnly ? 'Read-only' : uploading ? 'Uploading…' : busy ? 'Sending…' : 'Send')
  return h('form', { className: 'bt-main-composer bt-main-composer-form', 'data-main-input-ready': ready ? '' : undefined, onSubmit: submit },
    h(InputProgress, { messages, receipts, pending, busy, draft: hasContent, activeMessageId, stopping, native, renderAttachments }),
    error || errorAction ? h('div', { className: `bt-main-error${errorAction ? ' bt-main-error-action' : ''}`, role: 'alert' },
      h('p', null, error, pending && pending.request.text !== text ? h('span', { className: 'bt-main-pending-text', title: pending.request.text }, pending.request.text) : null),
      errorAction ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: errorAction }, t('Send again')) : null) : null,
    voiceError || dictation.note ? h('p', { className: 'bt-main-error', role: 'status' }, voiceError ?? dictation.note) : null,
    h('label', { className: 'bt-main-label bt-main-input-label', htmlFor: 'main-message' }, t('Message Main')),
    h('textarea', {
      id: 'main-message', ref: textInput, value: text, rows: 1, maxLength: 32768, placeholder: readOnly ? t('Read-only connection') : t('Message Main'), disabled: readOnly,
      onChange: event => setText(event.target.value),
      onSelect: event => selection?.remember([event.target.selectionStart, event.target.selectionEnd, event.target.selectionDirection]),
      onKeyDown: event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(event) } },
    }),
    attachments.length ? h('div', { className: 'bt-main-attachments', 'aria-label': t('Attached files') },
      attachments.map(attachment => h('span', { className: 'bt-main-attachment', key: attachment.id },
        `${attachment.name} · ${attachment.bytes} ${t('bytes')}`,
        onRemoveAttachment ? h('button', { type: 'button', disabled: busy || uploading || Boolean(pending),
          'aria-label': t('Remove {name}', { name: attachment.name }), onClick: () => onRemoveAttachment(attachment) }, '×') : null))) : null,
    h('div', { className: 'bt-main-send' },
      h('div', { className: 'bt-main-tools' },
      directoryControl,
      !readOnly ? h('button', { type: 'button', className: 'bt-soft bt-main-icon-btn', disabled: busy || uploading || voiceState === 'preparing' || voiceState === 'transcribing',
        'aria-pressed': voiceState === 'recording' || dictation.listening,
        'aria-label': t(voiceState === 'recording' || dictation.listening ? 'Stop dictation' : 'Start dictation'),
        title: t(voiceState === 'recording' ? 'Stop dictation' : 'Start dictation'), onClick: () => void toggleVoice() }, h(MicIcon)) : null,
      onFiles && !readOnly ? h('span', null,
        h('input', { type: 'file', ref: fileInput, multiple: true, hidden: true,
          onChange: event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) onFiles(files) } }),
        h('button', { type: 'button', className: 'bt-soft bt-main-icon-btn', disabled: busy || directoryBusy || uploading,
          'aria-label': t('Add files'), title: t('Add files'), onClick: () => fileInput.current?.click() }, h(PaperclipIcon))) : null,
      showVoiceStart ? h('button', { className: 'bt-soft bt-main-icon-btn bt-main-voice-toggle', type: 'button', ref: voiceStart,
        disabled: !ready || directoryBusy || uploading || voiceState !== 'idle' || dictation.listening,
        'aria-label': t('Start voice chat'), title: t('Voice chat'), onClick: onVoiceStart }, h(WaveIcon)) : null),
      onStop && !readOnly ? h('button', { className: 'bt-soft', type: 'button', 'data-action': 'stop-main',
        'aria-describedby': activeMessageId ? 'bt-main-current' : undefined, disabled: stopping, onClick: onStop },
        stopping ? t('Stopping…') : t('Stop reply')) : null,
      h('button', { className: 'bt-main-submit', type: 'submit', disabled: !canSubmit,
        'aria-label': sendLabel, title: sendLabel }, h(ArrowUpIcon)))
  )
}

// -------------------------------------------------------------------------
// Composer: dictation mic and the voice-chat button. The shell's send
// button stays the submit path; CSS swaps it with the voice button while the draft is
// empty (the send button is disabled then).

export const speechApi = () => window.SpeechRecognition ?? window.webkitSpeechRecognition

export function useDictation(onText) {
  const [listening, setListening] = useState(false)
  const [note, setNote] = useState('')
  const recognition = useRef(null)
  // A new recognition makes the previous one's late results stale: after Pause,
  // or after a restart, the browser may still deliver its last final result.
  const generation = useRef(0)
  const latest = useRef(onText)
  latest.current = onText
  useEffect(() => () => { generation.current += 1; recognition.current?.abort() }, [])
  useEffect(() => {
    if (!note) return undefined
    const timer = setTimeout(() => setNote(''), 2600)
    return () => clearTimeout(timer)
  }, [note])
  const start = ({ continuous = true, onEnd } = {}) => {
    const Api = speechApi()
    if (!Api) { setNote(t('Dictation is not available in this browser')); return false }
    const engine = new Api()
    const own = ++generation.current
    engine.lang = navigator.language || 'zh-CN'
    engine.interimResults = true
    engine.continuous = continuous
    engine.onresult = (event) => {
      if (generation.current !== own) return
      let interim = ''
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]
        const text = result[0]?.transcript ?? ''
        if (result.isFinal) { if (text.trim()) latest.current(text, true) } else interim += text
      }
      if (interim) latest.current(interim, false)
    }
    engine.onerror = (event) => {
      if (generation.current !== own) return
      if (event.error === 'aborted' || event.error === 'no-speech') return
      setNote(event.error === 'not-allowed' || event.error === 'service-not-allowed' ? t('Microphone access is blocked') : t("Couldn't hear that"))
    }
    engine.onend = () => {
      if (generation.current === own) { setListening(false); recognition.current = null }
      onEnd?.()
    }
    recognition.current = engine
    try { engine.start(); setListening(true); return true } catch { setNote(t("Couldn't start dictation")); return false }
  }
  const stop = () => recognition.current?.stop()
  // Drops anything the engine still owes us: Pause and Close use it, while a
  // natural stop keeps the final result the user just spoke.
  const discard = () => {
    generation.current += 1
    const engine = recognition.current
    recognition.current = null
    setListening(false)
    try { engine?.abort() } catch {}
  }
  return { listening, note, start, stop, discard }
}

export const MAIN_INPUT_CSS = `
.bt-main-above-input{display:flex;flex:1;flex-direction:column;min-height:0;overflow:auto}
.bt-main-above-input .bt-main-history{min-height:80px}
.bt-main-composer-form{container:bt-input/inline-size;box-sizing:border-box;max-height:76%;overflow:auto;flex:none}
.bt-main-composer-form>.bt-main-send{flex:none}
.bt-main-composer-form:has(.bt-main-progress){gap:6px}
.bt-main-input-status,.bt-main-progress{font-size:12px;line-height:18px;color:var(--bt-ink-2)}
.bt-main-input-status{display:block;text-align:end;margin:-6px 4px 0}
.bt-main-progress{display:flex;align-items:baseline;gap:4px 12px;flex-wrap:wrap;min-width:0;min-height:26px;overflow:auto;padding:0 6px}
.bt-main-progress-line{display:flex;gap:8px;align-items:baseline;flex:1 1 135px;min-width:0;flex-wrap:wrap}
.bt-main-progress-line:empty{display:none}
.bt-main-current{display:flex;gap:8px;flex:1 1 144px;min-width:0;color:var(--bt-ink);overflow-wrap:anywhere}
.bt-main-current>span,.bt-main-pending-text{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bt-ink-2)}
.bt-main-current>span{flex:1}
.bt-main-progress details{max-width:100%;margin-inline-start:auto;overflow-wrap:anywhere}
.bt-main-progress details[open]{flex-basis:100%}
.bt-main-progress summary{cursor:pointer;color:var(--bt-ink);padding:4px 0}
.bt-main-progress summary:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-main-progress ol{margin:0;padding-inline-start:24px;overflow:auto;max-height:min(20vh,144px);overscroll-behavior:contain}
.bt-main-progress li{padding:4px 0;color:var(--bt-ink)}
.bt-main-receipt{color:var(--bt-ink-2);margin-inline-end:8px}
.bt-main-recent ol{list-style:none;padding-inline-start:0}
@container bt-input (max-width:460px){
  .bt-main-composer-form .bt-main-send{flex-wrap:wrap;gap:4px}
  .bt-main-composer-form .bt-main-tools{display:contents}
  .bt-main-composer-form .bt-main-tools>.bt-main-context{flex:1 0 100%}
  .bt-main-composer-form [data-action=stop-main],.bt-main-composer-form .bt-main-submit{margin-inline-start:auto}
  .bt-main-composer-form [data-action=stop-main]+.bt-main-submit{margin-inline-start:0}
}
@container bt-input (max-width:320px){
  .bt-main-progress{gap:0 6px;padding-inline:0}
  .bt-main-progress-line{flex-basis:100%;align-items:center;gap:4px}
  .bt-main-progress summary{padding:0}
  .bt-main-composer-form .bt-main-send button{height:32px}
  .bt-main-composer-form .bt-main-context .bt-model-trigger{height:32px;max-width:100%}
}
`
