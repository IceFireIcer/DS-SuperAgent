import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountProduct } from './helpers/mount-product.js'

const responses = {
  'directory-options': () => ({ directories: [{ id: 'local', root: 'D:/Fixture', title: 'Fixture' }],
    default: { environmentId: 'local', root: 'D:/Fixture' } }),
  'execution-options': () => ({ policy: { defaultTarget: 'local', requiredPermissions: ['read'] },
    environments: [{ id: 'local', kind: 'local', target: 'local-only', root: 'D:/Fixture', permissions: ['read', 'write'], online: true }] }),
  'main-conversations': () => ({ items: ['main', 'other'].map(conversationId => ({ conversationId })) }),
  history: ({ conversationId }) => ({ instanceId: 'fixture', conversationId, mainId: conversationId,
    inputScope: conversationId, mainSessionId: 'session-' + conversationId, messages: [], works: [], health: { state: 'ready' } }),
}

function audioFixture() {
  const audio = { inputs: [], tracks: [], playback: [], released: [], level: 0.1, contexts: 0 }
  function extensions(window) {
    const devices = new window.EventTarget()
    audio.devices = devices
    devices.enumerateDevices = async () => [
      { kind: 'audioinput', deviceId: 'desk', label: 'Desk mic' },
      { kind: 'audioinput', deviceId: 'headset', label: 'Headset mic' },
      { kind: 'audiooutput', deviceId: 'headphones', label: 'Headphones' },
    ]
    devices.getUserMedia = async constraints => {
      audio.inputs.push(constraints.audio.deviceId?.exact ?? 'default')
      if (audio.error) throw new window.DOMException('Capture failed', audio.error)
      const track = new window.EventTarget()
      track.stop = () => { track.stopped = true }
      audio.tracks.push(track)
      return { getTracks: () => [track], getAudioTracks: () => [track] }
    }
    Object.defineProperty(window.navigator, 'mediaDevices', { value: devices })
    window.MediaRecorder = class {
      state = 'inactive'
      mimeType = 'audio/webm'
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new window.Blob(['sample']) })
        this.onstop?.()
      }
    }
    window.AudioContext = class {
      constructor() { audio.contexts++ }
      createAnalyser() { return { getFloatTimeDomainData(samples) { samples.fill(audio.level) } } }
      createMediaStreamSource() { return { connect() {} } }
      async decodeAudioData() { return { duration: 0.1 } }
      async close() { audio.contexts-- }
    }
    window.OfflineAudioContext = class {
      createBufferSource() { return { connect() {}, start() {} } }
      async startRendering() { return { getChannelData: () => new Float32Array(1600) } }
    }
    window.URL.createObjectURL = () => 'blob:local-preview'
    window.URL.revokeObjectURL = url => audio.released.push(url)
    window.HTMLMediaElement.prototype.setSinkId = async function (id) { this.sinkId = id }
    window.HTMLMediaElement.prototype.play = async function () {
      if (audio.playbackError) throw new Error('Playback blocked')
      audio.playback.push(this)
    }
    window.HTMLMediaElement.prototype.pause = function () { this.wasPaused = true }
    window.SpeechRecognition = class {}
  }
  return { audio, extensions }
}

async function choose(host, name, id) {
  const input = host.document.querySelector('select[aria-label="' + name + '"]')
  await host.act(async () => {
    input.value = id
    input.dispatchEvent(new host.window.Event('change', { bubbles: true }))
  })
}

test('Main checks the selected microphone locally, previews the sample and preserves draft and focus', async context => {
  const { audio, extensions } = audioFixture()
  const host = await mountProduct(context, { extensions, responses })
  const { click, document, fill, findButton, key, requests } = host
  await fill(document.querySelector('#main-message'), 'keep this text')
  const open = findButton('Check voice devices')
  assert.ok(open)
  await click(open)
  assert.equal(audio.inputs.length, 0)
  assert.match(document.querySelector('.bt-voice-devices').textContent, /Browser recognition/u)
  await choose(host, 'Microphone', 'headset')
  await choose(host, 'Test speaker', 'headphones')
  await click(findButton('Test microphone'))
  assert.deepEqual(audio.inputs, ['headset'])
  assert.ok(document.querySelector('meter').value > 0)
  audio.level = 0.25
  await host.act(async () => new Promise(resolve => host.window.requestAnimationFrame(resolve)))
  assert.equal(document.querySelector('meter').value, 100)
  await click(findButton('Finish test'))
  assert.ok(audio.tracks[0].stopped)
  assert.equal(audio.contexts, 0)
  await click(findButton('Play sample'))
  assert.equal(audio.playback[0].sinkId, 'headphones')
  await key(findButton('Stop playback'), 'Escape')
  assert.ok(audio.playback[0].wasPaused)
  assert.deepEqual(audio.released, ['blob:local-preview'])
  assert.equal(document.activeElement, open)
  assert.equal(document.querySelector('#main-message').value, 'keep this text')
  assert.equal(requests.some(request => request.endpoint === 'send'), false)
})

test('device tests distinguish denial, disconnected input, contention, silence and failed playback with local retry', async context => {
  const { audio, extensions } = audioFixture()
  const { click, document, findButton } = await mountProduct(context, {
    extensions(window) {
      extensions(window)
      delete window.HTMLMediaElement.prototype.setSinkId
    }, responses,
  })
  await click(findButton('Check voice devices'))
  assert.equal(document.querySelector('select[aria-label="Test speaker"]'), null)
  const status = () => document.querySelector('.bt-voice-devices [role=status]').textContent
  for (const [name, note] of [['NotAllowedError', /Allow microphone/u], ['NotFoundError', /not found/u], ['NotReadableError', /busy/u]]) {
    audio.error = name
    await click(findButton('Test microphone'))
    assert.match(status(), note)
  }
  audio.error = undefined
  audio.level = 0
  await click(findButton('Test microphone'))
  await click(findButton('Finish test'))
  assert.match(status(), /No sound/u)
  audio.level = 0.5
  await click(findButton('Test microphone'))
  await click(findButton('Finish test'))
  audio.playbackError = true
  await click(findButton('Play sample'))
  assert.match(status(), /Playback failed/u)
  audio.playbackError = false
  await click(findButton('Play sample'))
  assert.equal(audio.playback.length, 1)
  await click(findButton('Close device check'))
  assert.ok(audio.tracks.every(track => track.stopped))
  assert.equal(audio.contexts, 0)
})

test('switching Main or hiding the page releases the microphone, including late permission responses', async context => {
  const { audio, extensions } = audioFixture()
  const { act, click, document, window, findButton } = await mountProduct(context, { extensions, responses })
  await click(findButton('Check voice devices'))
  await click(findButton('Test microphone'))
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  assert.equal(document.querySelector('.bt-voice-devices'), null)
  assert.ok(audio.tracks[0].stopped)
  assert.equal(audio.contexts, 0)
  const pending = Promise.withResolvers()
  const open = audio.devices.getUserMedia
  audio.devices.getUserMedia = () => pending.promise
  await click(findButton('Check voice devices'))
  await click(findButton('Test microphone'))
  Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  await act(async () => document.dispatchEvent(new window.Event('visibilitychange')))
  await act(async () => pending.resolve(await open({ audio: {} })))
  assert.ok(audio.tracks[1].stopped)
  assert.equal(document.querySelector('.bt-voice-devices'), null)
})

test('realtime check reads the exact Main and its current model without capturing or calling a model', async context => {
  const { audio, extensions } = audioFixture()
  const status = { ready: false, authorized: true, paired: false, hostVersion: '0.3.0-rc.1', mainModel: { provider: 'alpha', model: 'first' },
    blockers: [{ code: 'DUPLEX_CONTRACT_MISSING' }, { code: 'CALL_METERING_MISSING' }], account: 'signed-out' }
  const { click, document, requests, findButton } = await mountProduct(context, {
    extensions(window) {
      extensions(window)
      Object.defineProperty(window.navigator, 'permissions', { value: { query: async () => ({ state: 'granted' }) } })
    }, responses: { ...responses, 'voice-capabilities': () => status },
  })
  await click(findButton('Check voice devices'))
  assert.ok(findButton('Check realtime voice'))
  await click(findButton('Check realtime voice'))
  const result = () => document.querySelector('.bt-voice-readiness').textContent
  assert.ok(result().includes('alpha/first'))
  assert.ok(result().includes('0.3.0-rc.1'))
  assert.match(result(), /No continuous audio/u)
  assert.match(result(), /billing source/u)
  assert.match(result(), /Signed out/u)
  assert.deepEqual(requests.find(item => item.endpoint === 'voice-capabilities').payload, { instanceId: 'fixture', conversationId: 'main' })
  Object.assign(status, { ready: true, account: 'signed-in', mainModel: { provider: 'beta', model: 'second' },
    contract: { continuousInput: true, streamedReplyAudio: true, callCancellation: true, callUsage: true }, blockers: [],
    service: { provider: 'Lab', model: 'talk', destination: 'Lab cloud', billingSource: 'Test plan' } })
  await click(findButton('Check realtime voice'))
  assert.ok(!result().includes('alpha/first'))
  assert.ok(result().includes('beta/second'))
  assert.match(result(), /Realtime voice ready/u)
  assert.match(result(), /Lab cloud/u)
  assert.match(result(), /Test plan/u)
  assert.equal(audio.inputs.length, 0)
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
})

test('paired and permission-denied devices cannot borrow the local Host microphone or billing route', async context => {
  const { audio, extensions } = audioFixture()
  const connection = { connected: true, client: { id: 'workstation' }, address: 'https://fixture.invalid',
    instanceId: 'fixture', capabilities: ['read', 'command'] }
  const { click, document, requests, findButton } = await mountProduct(context, { connection,
    extensions(window) {
      extensions(window)
      Object.defineProperty(window.navigator, 'permissions', { value: { query: async () => ({ state: 'denied' }) } })
    }, responses: { ...responses, 'voice-capabilities': () => ({ ready: false, paired: true, authorized: false,
      blockers: [{ code: 'MAIN_COMMAND_REQUIRED' }, { code: 'CALL_METERING_MISSING' }] }) },
  })
  await click(findButton('Check voice devices'))
  await click(findButton('Check realtime voice'))
  const result = document.querySelector('.bt-voice-readiness').textContent
  assert.match(result, /Paired device/u)
  assert.match(result, /Allow microphone/u)
  assert.match(result, /Main command access/u)
  assert.equal(findButton('Open product status'), undefined)
  assert.ok(findButton('Check realtime voice'))
  assert.equal(audio.inputs.length, 0)
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
})

test('a read-only pairing can check the missing authorization without touching local devices', async context => {
  const { audio, extensions } = audioFixture()
  const connection = { connected: true, client: { id: 'viewer' }, address: 'https://fixture.invalid', instanceId: 'fixture', capabilities: ['read'] }
  const { click, document, findButton } = await mountProduct(context, { connection, extensions, responses: { ...responses,
    'voice-capabilities': () => ({ ready: false, paired: true, authorized: false, blockers: [{ code: 'MAIN_COMMAND_REQUIRED' }] }),
  } })
  assert.equal(findButton('Start voice chat'), undefined)
  assert.equal(findButton('Test microphone'), undefined)
  assert.ok(findButton('Check realtime voice'))
  await click(findButton('Check realtime voice'))
  assert.match(document.querySelector('.bt-voice-readiness').textContent, /Main command access is required/u)
  assert.equal(audio.inputs.length, 0)
})

test('dictation uses the tested input and discards a delayed transcript after device interruption', async context => {
  const { audio, extensions } = audioFixture()
  const transcript = Promise.withResolvers()
  let transcriptions = 0
  const host = await mountProduct(context, { extensions, responses, remotes: { 'remote.speech': {
    catalog: async () => ({ ok: true, value: { providers: [{ id: 'local', name: 'Local ASR', location: 'host-local', preparation: { phase: 'ready' } }],
      selection: { providerId: 'local' }, maxDurationSeconds: 30, maxAudioBytes: 10000 } }),
    transcribe: () => { transcriptions++; return transcript.promise },
  } } })
  const { act, click, document, fill, findButton, window, requests } = host
  await fill(document.querySelector('#main-message'), 'Confirmed draft')
  await click(findButton('Check voice devices'))
  await choose(host, 'Microphone', 'headset')
  await click(findButton('Close device check'))
  await click(findButton('Start dictation'))
  assert.deepEqual(audio.inputs, ['headset'])
  await click(findButton('Stop dictation'))
  assert.equal(transcriptions, 1)
  await act(async () => audio.devices.dispatchEvent(new window.Event('devicechange')))
  await act(async () => transcript.resolve({ ok: true, value: { text: 'late audio' } }))
  assert.equal(document.querySelector('#main-message').value, 'Confirmed draft')
  assert.match(document.querySelector('.bt-main-composer').textContent, /Audio devices changed/u)
  assert.ok(audio.tracks[0].stopped)
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
})

test('a call releases unplugged and revoked tracks, lets the user test a replacement and waits for resume', async context => {
  const { audio, extensions } = audioFixture()
  let permission
  const tracks = []
  const host = await mountProduct(context, { extensions(window) {
    extensions(window)
    Object.defineProperty(window.navigator, 'userAgent', { value: 'Chrome/146.0' })
    permission = Object.assign(new window.EventTarget(), { state: 'granted' })
    Object.defineProperty(window.navigator, 'permissions', { value: { query: async () => permission } })
    window.SpeechRecognition = class {
      start(track) { tracks.push(track) }
      abort() {}
      stop() { this.onend() }
    }
  }, responses })
  const { act, click, document, findButton, window, requests } = host
  await click(findButton('Check voice devices'))
  await choose(host, 'Microphone', 'headset')
  await click(findButton('Close device check'))
  await click(findButton('Start voice chat'))
  assert.deepEqual(audio.inputs, ['headset'])
  assert.equal(tracks[0], audio.tracks[0])
  await act(async () => tracks[0].dispatchEvent(new window.Event('ended')))
  assert.ok(tracks[0].stopped)
  assert.match(document.querySelector('.bt-voice-note').textContent, /microphone disconnected/u)
  await click(findButton('Check voice devices'))
  await choose(host, 'Microphone', 'desk')
  await click(findButton('Test microphone'))
  assert.ok(findButton('Resume voice chat').disabled)
  await click(findButton('Close device check'))
  assert.ok(audio.tracks[1].stopped)
  assert.equal(tracks.length, 1)
  await click(findButton('Resume voice chat'))
  assert.equal(tracks[1], audio.tracks[2])
  permission.state = 'denied'
  await act(async () => permission.dispatchEvent(new window.Event('change')))
  assert.ok(tracks[1].stopped)
  assert.match(document.querySelector('.bt-voice-note').textContent, /Allow microphone/u)
  permission.state = 'granted'
  await act(async () => permission.dispatchEvent(new window.Event('change')))
  assert.equal(tracks.length, 2)
  await click(findButton('Resume voice chat'))
  assert.deepEqual(audio.inputs, ['headset', 'desk', 'desk', 'desk'])
  await click(findButton('End voice chat'))
  assert.ok(audio.tracks.every(item => item.stopped))
  await click(findButton('Start dictation'))
  assert.equal(tracks.at(-1), audio.tracks.at(-1))
  await click(findButton('Stop dictation'))
  assert.ok(tracks.at(-1).stopped)
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
})
