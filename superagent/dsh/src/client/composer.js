import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpIcon, ChevronDownIcon, CloseIcon, MicIcon, PaperclipIcon, SlidersIcon, WaveIcon } from './icons.js'
import { captureProblem, RealtimeReadiness, VoiceDevices, VOICE_DEVICE_CSS } from './voice-devices.js'
import { monitorAudioDevices, openCapture, recognitionInput, speechCatalog, transcribeWave } from './speech.js'
import { t } from './i18n.js'
import { VoiceMode } from './main-voice.js'
import { mainInputStatus } from './main-inputs.js'
import { attachmentBusy, attachmentMismatch } from './main-input-attachments.js'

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
    message.text || !renderAttachments ? h('span', null, detail(message)) : null,
    message.attachments?.length ? renderAttachments?.(message.attachments) : null)))
  if (!draft && !busy && !pending && !activeMessageId && !queued.length && !recent.length) return null
  return h('div', { className: 'bt-main-progress' },
    h('div', { className: 'bt-main-progress-line', role: 'status' },
      activeMessageId ? h('span', { className: 'bt-main-current', id: 'bt-main-current' },
        stopping ? t('Stopping this Main reply…') : t('Main is replying…'),
        current ? h('span', { title: detail(current) }, detail(current)) : null) : null,
      busy ? h('span', null, t('Sending…')) : pending ? h('span', null, t('Awaiting confirmation'))
        : draft ? h('span', null, t('Draft')) : null),
    recent.length ? h('details', { className: 'bt-main-recent' },
      h('summary', null, t('Recent inputs'), !activeMessageId && !queued.length ? ` · ${mainInputStatus(recent[0].status)}` : null, h(ChevronDownIcon)),
      list(recent, true)) : null,
    queued.length ? h('details', { className: 'bt-main-queue' },
      h('summary', null, queued.length === 1 ? t('1 input queued') : t('{count} inputs queued', { count: queued.length }), h(ChevronDownIcon)),
      list(queued, false)) : null)
}

function InputAttachment({ item, mismatch, disabled, onRetry, onRemove, textInput }) {
  const working = attachmentBusy(item)
  const status = item.phase === 'reading' ? t('Reading {name}', { name: item.name })
    : item.phase === 'uploading' ? t('Uploading…') : item.phase === 'removing' ? t('Removing…') : t('Uploaded')
  const retry = () => {
    textInput.current?.focus()
    onRetry(item)
  }
  return h('div', { className: 'bt-main-attachment', 'data-phase': item.phase ?? 'ready', 'data-error': Boolean(mismatch || item.error) || undefined },
    h(PaperclipIcon),
    h('span', { className: 'bt-main-file-name', title: item.name }, item.name),
    h('span', null, `${item.bytes} ${t('bytes')}`),
    working ? h('progress', { 'aria-label': `${item.name} · ${status}` }) : null,
    h('span', { role: 'status' }, mismatch || item.error || status),
    item.error && onRetry && (!mismatch || item.id) ? h('button', { type: 'button', disabled,
      'aria-label': t('Retry {action}', { action: item.name }), onClick: retry }, t('Retry')) : null,
    onRemove && !working ? h('button', { type: 'button', disabled,
      'aria-label': t('Remove {name}', { name: item.name }), onClick: () => {
        textInput.current?.focus({ preventScroll: true })
        onRemove(item)
      } }, h(CloseIcon)) : null)
}

export function MainComposer({ onSend, onStop, busy, stopping, ready = true, readOnly = false, error, value, onValueChange, directoryControl, workerProfiles,
  errorAction, replying, activeMessageId, messages = [], receipts = [], pending, selection, native, renderAttachments,
  directoryBusy = false, attachments = [], environmentId, onFiles, onRetryAttachment, onRemoveAttachment, uploading = false,
  speechRemote, dictationActive = true, onDictationChange, checkVoice, onVoiceSettings,
  voice, onVoiceStart, onVoicePause, onVoiceResume, onVoiceClose }) {
  const [draft, setDraft] = useState('')
  const [voiceState, setVoiceState] = useState('idle')
  const [voiceError, setVoiceError] = useState(null)
  const [checking, setChecking] = useState(false)
  const [microphone, setMicrophone] = useState('')
  const deviceTrigger = useRef(null)
  const fileInput = useRef(null)
  const capture = useRef(null)
  const voiceStart = useRef(null)
  const textInput = useRef(null)
  const composing = useRef(false)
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
  const caret = useRef(null)
  const remember = field => {
    caret.current = [field.selectionStart, field.selectionEnd, field.selectionDirection]
    selection?.remember(caret.current)
  }
  useLayoutEffect(() => {
    const range = selection ? selection.current : caret.current
    if (range && textInput.current && !composing.current) textInput.current.setSelectionRange(...range)
  }, [selection, voiceOpen, text])
  useLayoutEffect(() => {
    const input = textInput.current
    if (!input || 'fieldSizing' in input.style) return
    input.style.height = '0px'
    const height = Math.max(32, Math.min(144, input.scrollHeight))
    input.style.height = `${height}px`
    input.style.overflowY = input.scrollHeight > 144 ? 'auto' : 'hidden'
  }, [text, voiceOpen])
  const insertTranscript = words => {
    if (!words || !textInput.current || composing.current) return
    const current = latestText.current
    const [start, end] = (selection ? selection.current : caret.current) ?? [current.length, current.length]
    const before = current.slice(0, start)
    const after = current.slice(end)
    const prefix = before && !/\s$/u.test(before) && start === current.length ? ' ' : ''
    const next = `${before}${prefix}${words}${after}`
    if (new window.Blob([next]).size > 32768) {
      setVoiceError(t('The transcript would exceed the Main message limit.'))
      return
    }
    const offset = before.length + prefix.length + words.length
    caret.current = [offset, offset, 'none']
    selection?.remember(caret.current)
    if (current === next) textInput.current.setSelectionRange(...caret.current)
    latestText.current = next
    setVoiceError(null)
    setText(next)
  }
  const dictation = useDictation((words, final) => { if (final) insertTranscript(words.trim()) })
  const canCheck = dictationActive && !voiceOpen && !readOnly
  const canDictate = canCheck && !checking
  useLayoutEffect(() => { if (!canCheck) setChecking(false) }, [canCheck])
  const closeCheck = () => {
    setChecking(false)
    deviceTrigger.current?.focus({ preventScroll: true })
  }
  const dictating = voiceState !== 'idle' || dictation.listening
  const discardDictation = () => {
    dictation.discard()
    const active = capture.current
    capture.current = null
    if (active) {
      clearTimeout(active.timer)
      active.controller.abort()
      active.handle?.cancel()
      setVoiceState('idle')
    }
  }
  const interrupt = kind => {
    discardDictation()
    setVoiceError(captureProblem(kind))
  }
  useLayoutEffect(() => {
    if (dictating) return monitorAudioDevices(interrupt)
  }, [dictating])
  useLayoutEffect(() => {
    if (!dictating || !onDictationChange) return
    onDictationChange(true)
    return () => onDictationChange(false)
  }, [dictating, onDictationChange])
  useLayoutEffect(() => {
    const visibility = () => { if (document.hidden) discardDictation() }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', discardDictation)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', discardDictation)
      discardDictation()
    }
  }, [selection, canDictate])
  const finishCapture = async () => {
    const active = capture.current
    if (!active?.handle || active.finishing) return
    active.finishing = true
    clearTimeout(active.timer)
    setVoiceState('transcribing')
    try {
      const wave = await active.handle.finish(active.catalog.maxDurationSeconds)
      if (capture.current !== active) return
      const words = wave ? await transcribeWave(active.speech, active.catalog, wave, active.controller.signal) : ''
      if (capture.current === active) insertTranscript(words.trim())
    } catch (reason) {
      if (capture.current === active) setVoiceError(t(reason?.kind === 'too-long'
        ? 'The recording is too long.' : "Couldn't hear that"))
    } finally {
      if (capture.current === active) { capture.current = null; setVoiceState('idle') }
    }
  }
  const toggleVoice = async () => {
    if (!canDictate || voiceState === 'preparing' || voiceState === 'transcribing') return
    if (dictation.listening) { dictation.stop(); return }
    if (capture.current) { await finishCapture(); return }
    setVoiceError(null)
    const speech = speechRemote?.()
    if (!speech && !microphone) { dictation.start(); return }
    setVoiceState('preparing')
    const active = { speech, controller: new AbortController() }
    capture.current = active
    const onInterrupted = () => { if (capture.current === active) interrupt('disconnected') }
    try {
      if (!speech) {
        const input = await recognitionInput(active.controller.signal, microphone, onInterrupted)
        if (capture.current !== active) { input.close(); return }
        active.handle = { cancel: input.close }
        const release = () => {
          input.close()
          if (capture.current === active) capture.current = null
        }
        if (!dictation.start({ track: input.track, onEnd: release })) release()
        setVoiceState('idle')
        return
      }
      const { catalog, usable } = await speechCatalog(speech)
      if (capture.current !== active) return
      if (!usable) { capture.current = null; setVoiceError(t('The speech provider is not ready.')); setVoiceState('idle'); return }
      active.catalog = catalog
      active.handle = await openCapture(active.controller.signal, { deviceId: microphone, onInterrupted })
      if (capture.current !== active) { active.handle.cancel(); return }
      active.timer = setTimeout(() => { if (capture.current === active) void finishCapture() }, catalog.maxDurationSeconds * 1000)
      setVoiceState('recording')
    } catch (reason) {
      if (capture.current === active) {
        capture.current = null
        setVoiceError(reason?.kind ? captureProblem(reason.kind) : t("Couldn't start dictation"))
        setVoiceState('idle')
      }
    }
  }
  const hasContent = Boolean(text.trim() || attachments.length)
  const showVoiceStart = onVoiceStart && canDictate && !hasContent && !busy && !replying && !pending
  const mismatches = attachments.map(item => attachmentMismatch(item, pending ? pending.request.environmentId : environmentId))
  const filesReady = attachments.every((item, index) => item.id && !item.error && !mismatches[index] && !attachmentBusy(item))
  const canSubmit = ready && !busy && !directoryBusy && !uploading && !dictating && !checking
    && !readOnly && hasContent && filesReady && (!pending || pending.request.text === text)
  const submit = async event => {
    event.preventDefault()
    if (!canSubmit || composing.current || event.nativeEvent.isComposing) return
    if (event.nativeEvent.submitter === document.activeElement) textInput.current?.focus({ preventScroll: true })
    if (await onSend(text) && !onValueChange) setDraft(current => current === text ? '' : current)
  }
  if (voiceOpen) return h(VoiceMode, { state: voice, error, errorAction, onPause: onVoicePause, onResume: () => onVoiceResume(microphone),
    deviceOptions: { microphone, onMicrophone: setMicrophone, speechRemote, checkVoice, onVoiceSettings },
    onClose: () => { restoreFocus.current = true; onVoiceClose() }, busy: busy || replying || directoryBusy || uploading || Boolean(pending), onStop, stopping })

  const sendLabel = t(readOnly ? 'Read-only' : uploading ? 'Uploading…' : busy ? 'Sending…' : 'Send')
  return h('form', { className: 'bt-main-composer bt-main-composer-form', 'data-main-input-ready': ready ? '' : undefined, onSubmit: submit },
    readOnly && dictationActive && checkVoice ? h(RealtimeReadiness, { checkVoice, readOnly }) : null,
    checking && canCheck ? h(VoiceDevices, { speechRemote, microphone, onMicrophone: setMicrophone, onClose: closeCheck,
      checkVoice, onVoiceSettings }) : null,
    h(InputProgress, { messages, receipts, pending, busy, draft: hasContent, activeMessageId, stopping, native, renderAttachments }),
    error || errorAction ? h('div', { className: `bt-main-error${errorAction ? ' bt-main-error-action' : ''}`, role: 'alert' },
      h('p', null, error, pending && pending.request.text !== text
        ? h('span', { className: 'bt-main-pending-text', tabIndex: 0 }, pending.request.text) : null),
      errorAction ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => { if (!composing.current) errorAction() } }, t('Send again')) : null) : null,
    voiceError || dictation.note ? h('p', { className: 'bt-main-error', role: 'status' }, voiceError ?? dictation.note) : null,
    h('label', { className: 'bt-main-label bt-main-input-label', htmlFor: 'main-message' }, t('Message Main')),
    h('textarea', {
      id: 'main-message', ref: textInput, value: text, rows: 1, maxLength: 32768, placeholder: readOnly ? t('Read-only connection') : t('Message Main'), disabled: readOnly,
      onChange: event => { remember(event.target); setText(event.target.value) },
      onSelect: event => remember(event.target),
      onBlur: event => { remember(event.target); composing.current = false },
      onCompositionStart: () => { composing.current = true },
      onCompositionEnd: event => { composing.current = false; remember(event.target) },
      onKeyDown: event => {
        if (event.key === 'Enter' && !event.shiftKey && !composing.current && !event.nativeEvent.isComposing
          && event.nativeEvent.keyCode !== 229) void submit(event)
      },
    }),
    attachments.length ? h('div', { className: 'bt-main-attachments', 'aria-label': t('Attached files') },
      attachments.map((item, index) => h(InputAttachment, { key: item.localId ?? item.id, item, mismatch: mismatches[index],
        disabled: readOnly || busy || directoryBusy || Boolean(pending), onRetry: item.id || onFiles ? onRetryAttachment : undefined,
        onRemove: onRemoveAttachment, textInput }))) : null,
    h('div', { className: 'bt-main-send' },
      directoryControl,
      !readOnly ? h('div', { className: 'bt-main-tools' },
        workerProfiles,
        onFiles ? h('input', { type: 'file', ref: fileInput, multiple: true, hidden: true,
          onChange: event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) onFiles(files) } }) : null,
        onFiles ? h('button', { type: 'button', className: 'bt-soft bt-main-icon-btn', disabled: busy || directoryBusy,
          'aria-label': t('Add files'), title: t('Add files'), onClick: () => fileInput.current?.click() }, h(PaperclipIcon)) : null,
        h('button', { type: 'button', className: 'bt-soft bt-main-icon-btn', ref: deviceTrigger, disabled: !canCheck || dictating,
          'aria-label': t('Check voice devices'), title: t('Check voice devices'), 'aria-expanded': checking,
          onClick: () => checking ? closeCheck() : setChecking(true) }, h(SlidersIcon)),
        h('button', { type: 'button', className: 'bt-soft bt-main-icon-btn', disabled: !canDictate || busy || voiceState === 'preparing' || voiceState === 'transcribing',
          'aria-pressed': voiceState === 'recording' || dictation.listening,
          'aria-label': t(voiceState === 'recording' || dictation.listening ? 'Stop dictation' : 'Start dictation'),
          title: t(voiceState === 'recording' || dictation.listening ? 'Stop dictation' : 'Start dictation'), onClick: () => void toggleVoice() }, h(MicIcon)),
        showVoiceStart ? h('button', { className: 'bt-soft bt-main-icon-btn bt-main-voice-toggle', type: 'button', ref: voiceStart,
          disabled: !ready || directoryBusy || uploading || voiceState !== 'idle' || dictation.listening,
          'aria-label': t('Start voice chat'), title: t('Voice chat'), onClick: () => onVoiceStart(microphone) }, h(WaveIcon)) : null) : null,
      h('div', { className: 'bt-main-submit-group' },
        onStop && !readOnly ? h('button', { className: 'bt-soft', type: 'button', 'data-action': 'stop-main',
          'aria-describedby': activeMessageId ? 'bt-main-current' : undefined, disabled: stopping, onClick: onStop },
          stopping ? t('Stopping…') : t('Stop reply')) : null,
        h('button', { className: 'bt-main-submit', type: 'submit', disabled: !canSubmit,
          'aria-label': sendLabel, title: sendLabel }, h(ArrowUpIcon))))
  )
}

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
  const start = ({ continuous = true, onEnd, track } = {}) => {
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
      discard()
      onEnd?.()
      setNote(event.error === 'not-allowed' || event.error === 'service-not-allowed' ? t('Microphone access is blocked') : t("Couldn't hear that"))
    }
    engine.onend = () => {
      if (generation.current !== own) return
      generation.current += 1
      setListening(false)
      recognition.current = null
      onEnd?.()
    }
    recognition.current = engine
    try {
      if (track) engine.start(track)
      else engine.start()
      setListening(true)
      return true
    } catch { discard(); setNote(t("Couldn't start dictation")); return false }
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
${VOICE_DEVICE_CSS}
.bt-main-above-input{display:flex;flex:1;flex-direction:column;min-height:0;overflow:auto}
.bt-main-above-input .bt-main-history{min-height:80px}
.bt-native-main-input{display:flex;flex-direction:column;min-width:0;max-height:calc(100vh - 160px);overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.bt-main-composer.bt-main-composer-form,.bt-superagent-model-dock{width:min(880px,100% - 32px)}
.bt-main-composer.bt-main-composer-form{
  container:bt-input/inline-size;box-sizing:border-box;flex:none;gap:4px;margin:8px auto 16px;padding:8px 12px;
  max-height:min(50vh,448px);overflow:auto;scrollbar-width:thin;scroll-padding:8px;
  border:1px solid var(--bt-line);border-radius:var(--bt-radius-composer);background:var(--bt-surface-raised);
  color:var(--bt-ink);box-shadow:var(--bt-shadow-md)
}
.bt-main-composer-form:focus-within{outline:none}
.bt-main-composer-form:has(>textarea:focus){border-color:var(--bt-focus);box-shadow:0 0 0 3px var(--bt-accent-soft),var(--bt-shadow-md)}
.bt-main-composer-form>textarea{
  flex:none;field-sizing:content;min-width:0;min-height:32px;max-height:144px;overflow-y:auto;scrollbar-width:thin;
  padding:4px 8px;font:400 var(--dsh-content-font-size,var(--bt-font-heading))/1.6 var(--bt-font);caret-color:var(--bt-accent-text);overflow-wrap:anywhere
}
.bt-main-composer-form>textarea::placeholder{color:var(--bt-ink-3);opacity:1}
.bt-main-composer-form>textarea:disabled{color:var(--bt-ink-2);cursor:default}
.bt-main-composer-form>.bt-main-error{flex:none;margin:4px 8px;line-height:20px;overflow-wrap:anywhere;white-space:pre-wrap}
.bt-main-composer-form>.bt-main-error p{min-width:0;max-width:100%;margin:0}
.bt-main-composer-form>.bt-main-error-action p{flex:1 1 200px}
.bt-main-composer-form>.bt-main-send{flex:none;flex-wrap:wrap;gap:8px;margin:0;align-items:center}
.bt-main-send>.bt-main-location,.bt-main-send>.bt-main-error{flex:1 1 144px;min-width:0;overflow-wrap:anywhere}
.bt-main-send>.bt-main-tools,.bt-main-submit-group{display:flex;flex:0 0 auto;align-items:center;gap:4px;max-width:100%;margin-inline-start:auto}
.bt-main-submit-group{gap:8px;flex-wrap:wrap;justify-content:flex-end}
.bt-main-tools+.bt-main-submit-group{margin-inline-start:0}
.bt-main-tools>button[aria-haspopup=dialog]{height:auto;min-height:36px;background:var(--bt-surface-soft);border:0;border-radius:var(--bt-radius-pill);padding-inline:12px}
.bt-main-tools>button[aria-haspopup=dialog]:enabled:hover{background:var(--bt-surface-hover)}
.bt-main-composer-form .bt-main-send :is(.bt-main-icon-btn,.bt-main-submit){flex:none;border-radius:var(--bt-radius-round);corner-shape:round;box-sizing:border-box}
.bt-main-composer-form .bt-main-icon-btn svg,.bt-main-submit svg{width:18px;height:18px}
.bt-main-composer-form .bt-main-send .bt-main-icon-btn{background:transparent;color:var(--bt-ink-2)}
.bt-main-composer-form .bt-main-icon-btn:hover:not(:disabled){background:var(--bt-surface-hover);color:var(--bt-ink)}
.bt-main-composer-form .bt-main-send .bt-main-icon-btn[aria-pressed=true]{background:var(--bt-danger-soft);color:var(--bt-danger)}
.bt-main-composer-form .bt-main-send .bt-main-voice-toggle:enabled{color:var(--bt-accent-text)}
.bt-main-composer-form .bt-main-submit:enabled{box-shadow:var(--bt-shadow-sm)}
.bt-main-composer-form .bt-main-submit:disabled{background:var(--bt-surface-soft);color:var(--bt-ink-3);opacity:1}
.bt-main-submit-group [data-action=stop-main]{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:36px;height:auto;padding:4px 12px;color:var(--bt-ink);font-size:13px;background:var(--bt-surface-soft);border:0;border-radius:var(--bt-radius-pill)}
.bt-main-submit-group [data-action=stop-main]::before{content:'';width:10px;height:10px;flex:none;background:currentColor;border-radius:var(--bt-radius-hairline)}
.bt-main-submit-group [data-action=stop-main]:enabled:hover{background:var(--bt-surface-hover)}
.bt-main-composer-form :is(button,summary,.bt-main-pending-text):focus-visible{outline:2px solid var(--bt-focus);outline-offset:1px}

.bt-main-composer-form .bt-main-attachments{gap:8px;min-height:36px;max-height:min(18vh,136px);overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;margin:0;padding:4px 8px}
.bt-main-composer-form .bt-main-attachment{box-sizing:border-box;flex-wrap:wrap;min-width:0;padding:4px 4px 4px 8px;gap:4px 8px;border:0;background:var(--bt-surface-soft);border-radius:var(--bt-radius-row);line-height:18px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.bt-main-composer-form .bt-main-attachment>svg{flex:none;color:var(--bt-ink-2)}
.bt-main-file-name{min-width:0;max-width:min(40ch,100%);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500;color:var(--bt-ink)}
.bt-main-composer-form .bt-main-attachment progress{width:52px;accent-color:var(--bt-accent)}
.bt-main-composer-form .bt-main-attachment button{min-width:28px;min-height:28px;display:inline-grid;place-items:center;border-radius:var(--bt-radius-menu-item);color:var(--bt-ink-2)}
.bt-main-attachment button:enabled:hover{background:var(--bt-surface-hover);color:var(--bt-ink)}
.bt-main-composer-form .bt-main-attachment[data-error]{background:var(--bt-danger-soft)}
.bt-main-composer-form .bt-main-attachment[data-error] [role=status]{min-width:0;white-space:pre-wrap;color:var(--bt-danger)}

.bt-main-input-status,.bt-main-progress{font-size:12px;line-height:18px;color:var(--bt-ink-2)}
.bt-main-input-status{display:block;text-align:end;margin:0 4px}
.bt-main-progress{display:flex;align-items:baseline;justify-content:flex-end;gap:4px 8px;flex-wrap:wrap;min-width:0;min-height:28px;max-height:min(24vh,184px);overflow:auto;scrollbar-width:thin;overscroll-behavior:contain}
.bt-main-progress-line{display:flex;gap:4px 8px;padding:4px 8px;align-items:baseline;flex:1 1 144px;min-width:0;flex-wrap:wrap}
.bt-main-progress-line:empty{display:none}
.bt-main-progress:has(>.bt-main-progress-line:only-child){min-height:18px}
.bt-main-progress-line:only-child{padding-block:0}
.bt-main-current{display:flex;gap:8px;align-items:baseline;flex:1 1 144px;min-width:0;color:var(--bt-ink);font-weight:500;overflow-wrap:anywhere}
.bt-main-current::before{content:'';width:6px;height:6px;align-self:center;flex:none;border-radius:var(--bt-radius-round);corner-shape:round;background:var(--bt-accent)}
.bt-main-current>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bt-ink-2);font-weight:400}
.bt-main-pending-text{display:block;margin-top:4px;max-height:6lh;overflow:auto;scrollbar-width:thin;white-space:pre-wrap;color:var(--bt-ink-2)}
.bt-main-progress details{min-width:0;max-width:100%;overflow-wrap:anywhere}
.bt-main-progress details[open]{flex-basis:100%}
.bt-main-progress summary{display:flex;align-items:center;gap:4px;min-height:28px;box-sizing:border-box;cursor:pointer;color:var(--bt-ink-2);padding:4px 8px;width:fit-content;max-width:100%;list-style:none;border-radius:var(--bt-radius-menu-item)}
.bt-main-progress summary:hover{color:var(--bt-ink);background:var(--bt-surface-hover)}
.bt-main-progress summary:focus-visible{outline-offset:-2px}
.bt-main-progress summary svg{flex:none;width:14px;height:14px}
.bt-main-progress details[open] summary svg{transform:rotate(180deg)}
.bt-main-queue summary{color:var(--bt-accent-text);font-weight:500}
.bt-main-progress ol{margin:4px 0 0;padding:4px 12px 4px 32px;background:var(--bt-surface-soft);border-radius:var(--bt-radius-input)}
.bt-main-progress li{padding:4px 0;color:var(--bt-ink);font-size:13px;line-height:20px}
.bt-main-receipt{color:var(--bt-ink-2);margin-inline-end:8px;font-size:12px}
.bt-main-recent ol{list-style:none;padding-inline-start:12px}
.bt-main-progress .bt-main-message-attachments{margin:4px 0;gap:4px}
.bt-main-progress .bt-main-message-attachments button{min-height:32px;font-size:13px;white-space:normal;text-align:start}
@container bt-input (max-width:460px){
  .bt-main-composer-form>.bt-main-send{row-gap:4px}
  .bt-main-send>.bt-main-location,.bt-main-send>.bt-main-error{flex-basis:100%}
  .bt-main-send>.bt-main-tools{margin-inline-start:0}
  .bt-main-tools+.bt-main-submit-group{margin-inline-start:auto}
}
@container bt-input (max-width:320px){
  .bt-main-progress{gap:0 4px;justify-content:flex-start}
  .bt-main-progress-line{flex-basis:100%}
  .bt-main-progress summary{padding-inline:4px}
  .bt-main-submit-group [data-action=stop-main]{padding-inline:8px}
}
@keyframes bt-main-reveal{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:translateY(0)}}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-main-composer-form{transition:border-color var(--bt-duration-fast) var(--bt-ease-out),box-shadow var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) :is(.bt-main-progress summary svg,.bt-main-submit svg){transition:transform var(--bt-duration-base) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) .bt-main-submit{transition:scale var(--bt-duration-base) var(--bt-ease-spring),background-color var(--bt-duration-fast) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-main-submit:enabled:active{scale:.96}
  body:not([data-bt-motion=quiet]) .bt-main-submit:enabled:hover svg{transform:translateY(-2px)}
  body:not([data-bt-motion=quiet]) :is(.bt-main-progress details[open]>ol,.bt-main-attachments>.bt-main-attachment){animation:bt-main-reveal var(--bt-duration-enter) var(--bt-ease-out)}
}
`
