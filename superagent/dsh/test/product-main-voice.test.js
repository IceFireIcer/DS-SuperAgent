import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'

function voiceFixture() {
  const recognitions = []
  const spoken = []
  let stoppedReading = 0
  const extensions = window => {
    window.SpeechRecognition = class {
      start() { recognitions.push(this) }
      stop() { this.onend() }
      abort() { this.aborted = true }
      speak(text) {
        this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] })
      }
    }
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
    window.speechSynthesis = { speak: utterance => spoken.push(utterance), cancel() { stoppedReading += 1 } }
  }
  return { recognitions, spoken, extensions, stoppedReading: () => stoppedReading }
}

const voiceDirectory = { id: 'local-fixture', root: 'D:/Fixture', title: 'Fixture' }
const voiceEnvironment = { ...voiceDirectory, kind: 'local', target: 'local-only', permissions: ['read', 'write'], online: true }
const voiceHost = {
  'main-conversations': () => ({ items: ['main', 'second'].map(conversationId => ({ conversationId, title: 'Same title' })) }),
  'directory-options': () => ({ directories: [voiceDirectory], default: { environmentId: voiceDirectory.id, root: voiceDirectory.root } }),
  'execution-options': () => ({ policy: { defaultTarget: 'local', requiredPermissions: ['read'] }, environments: [voiceEnvironment] }),
}
const voiceHistory = (conversationId, messages = []) => ({ instanceId: 'fixture', conversationId, mainId: `logical-${conversationId}`,
  inputScope: `scope-${conversationId}`,
  mainSessionId: `session-${conversationId}`, messages, works: [], health: { state: 'ready' } })

async function waitForRefresh(act, ready) {
  const deadline = Date.now() + 3_000
  while (!ready() && Date.now() < deadline) await act(async () => delay(30))
}

test('active dictation fades the whale and prevents reuse of a blank conversation', async context => {
  const { extensions } = voiceFixture()
  const { click, document, findButton, requests } = await mountProduct(context, {
    extensions(window) {
      extensions(window)
      window.matchMedia = () => ({ matches: false })
    }, responses: { ...voiceHost,
      'main-conversations': () => ({ items: [{ conversationId: 'main', mainId: 'logical-main', titleSource: 'placeholder' }] }),
      history: ({ conversationId }) => voiceHistory(conversationId),
      'main-conversation-create': ({ commandId }) => ({ conversationId: 'new:' + commandId, mainId: 'logical-new:' + commandId }),
    },
  })
  await click(findButton('Start dictation'))
  assert.equal(document.querySelector('.bt-main-blank').dataset.fading, '')
  await click(findButton('New conversation'))
  assert.equal(requests.filter(request => request.endpoint === 'main-conversation-create').length, 1)
})

test('captions revise one turn in place, respect the reading position, and clear on exit', async context => {
  const { recognitions, spoken, extensions } = voiceFixture()
  const messages = []
  const answer = 'Mixed languages 中文 '.repeat(100).trim()
  const { act, click, document, findButton, requests, window } = await mountProduct(context, { extensions, responses: {
    ...voiceHost,
    history: query => voiceHistory(query.conversationId, messages),
    send: request => {
      const messageId = 'spoken-' + messages.length
      messages.push({ role: 'main', status: 'completed', id: 'reply:' + messageId, sequence: messages.length + 1, text: answer })
      return { commandId: request.commandId, messageId, status: 'completed' }
    },
  } })
  await click(findButton('Start voice chat'))
  assert.ok(findButton('Captions'))
  await click(findButton('Captions'))
  const log = document.querySelector('ol[aria-label="Call captions"]')
  const revise = text => act(async () => recognitions.at(-1).onresult({ resultIndex: 0, results: [[{ transcript: text }]] }))
  await revise('hello')
  await revise('您好 audio')
  assert.equal(log.children.length, 1)
  assert.match(log.textContent, /Interim.*您好 audio/u)
  assert.doesNotMatch(log.textContent, /hello/u)
  await act(async () => {
    recognitions[0].speak('您好 audio test')
    recognitions[0].speak('duplicate')
  })
  assert.equal(log.children.length, 1)
  assert.match(log.textContent, /Submitted.*您好 audio test.*Main/u)
  assert.ok(log.textContent.includes(answer))
  assert.equal(spoken.length, 1)
  Object.defineProperties(log, { scrollHeight: { value: 900 }, clientHeight: { value: 160 } })
  log.scrollTop = 40
  await act(async () => log.dispatchEvent(new window.Event('scroll')))
  await act(async () => spoken[0].onend())
  await revise('second')
  assert.equal(log.children.length, 2)
  assert.equal(log.scrollTop, 40)
  await click(findButton('Latest caption'))
  assert.ok(log.scrollTop >= 740)
  await click(findButton('Pause voice chat'))
  assert.match(log.lastElementChild.textContent, /Interrupted/u)
  await click(findButton('Resume voice chat'))
  await revise('third')
  await act(async () => recognitions.at(-1).onerror({ error: 'network' }))
  assert.match(log.lastElementChild.textContent, /Failed/u)
  await click(findButton('End voice chat'))
  await click(findButton('Start voice chat'))
  await click(findButton('Captions'))
  assert.equal(document.querySelector('ol[aria-label="Call captions"]').children.length, 0)
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 1)
})

test('audio device changes pause recognition and playback until an explicit resume', async context => {
  const { recognitions, spoken, extensions } = voiceFixture()
  let devices
  const messages = []
  const { act, click, document, findButton, window, requests } = await mountProduct(context, {
    extensions(window) {
      extensions(window)
      devices = new window.EventTarget()
      devices.enumerateDevices = async () => []
      Object.defineProperty(window.navigator, 'mediaDevices', { value: devices })
    }, responses: { ...voiceHost, history: query => voiceHistory(query.conversationId, messages), send: request => {
      messages.push({ role: 'main', id: 'reply:input', status: 'completed', sequence: 2, text: 'Read this' })
      return { commandId: request.commandId, messageId: 'input', status: 'completed' }
    } },
  })
  await click(findButton('Start voice chat'))
  await act(async () => devices.dispatchEvent(new window.Event('devicechange')))
  assert.ok(recognitions[0].aborted)
  assert.match(document.querySelector('.bt-voice-note').textContent, /Audio devices changed/u)
  await act(async () => recognitions[0].speak('stale'))
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
  await click(findButton('Resume voice chat'))
  await act(async () => recognitions[1].speak('Current input'))
  assert.equal(spoken.length, 1)
  await act(async () => devices.dispatchEvent(new window.Event('devicechange')))
  await act(async () => spoken[0].onend())
  assert.equal(recognitions.length, 2)
  assert.ok(findButton('Resume voice chat'))
})

test('dictation replaces the selection without sending and releases recognition on a switch or hide', async context => {
  const { recognitions, extensions } = voiceFixture()
  const { act, click, document, fill, findButton, requests, window } = await mountProduct(context, {
    extensions, responses: { ...voiceHost,
      history: ({ conversationId }) => voiceHistory(conversationId) },
  })
  const choose = index => click(document.querySelectorAll('.bt-conversation-row')[index])
  const field = () => document.querySelector('#main-message')
  await fill(field(), 'Keep old text')
  await act(async () => {
    field().focus()
    field().setSelectionRange(5, 8, 'backward')
  })
  await click(findButton('Start dictation'))
  await act(async () => recognitions[0].speak('字'.repeat(11000)))
  assert.equal(field().value, 'Keep old text')
  assert.match(document.querySelector('.bt-main-composer').textContent, /would exceed the Main message limit/u)
  await act(async () => recognitions[0].speak('new'))
  assert.equal(field().value, 'Keep new text')
  assert.deepEqual([field().selectionStart, field().selectionEnd], [8, 8])
  await choose(1)
  assert.equal(recognitions[0].aborted, true)
  await fill(field(), 'Other draft')
  await click(findButton('Start dictation'))
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  await act(async () => document.dispatchEvent(new window.Event('visibilitychange')))
  assert.equal(recognitions[1].aborted, true)
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  await act(async () => {
    recognitions[0].speak('Late after switching')
    recognitions[1].speak('Late after hiding')
  })
  assert.equal(field().value, 'Other draft')
  await choose(0)
  assert.equal(field().value, 'Keep new text')
  assert.deepEqual([field().selectionStart, field().selectionEnd], [8, 8])
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 0)
})

test('a confirmed voice command can recover its reply after a lost receipt without sending again', async context => {
  const { recognitions, spoken, extensions } = voiceFixture()
  let receipt
  const messages = []
  const { act, click, findButton, requests, window } = await mountProduct(context, { extensions, responses: {
    ...voiceHost,
    history: query => query.commandId ? { ...query, receipt } : voiceHistory(query.conversationId, messages),
    send: () => { throw Object.assign(new Error('Lost acceptance'), { code: 'COMMIT_UNKNOWN' }) },
  } })
  const wake = () => act(async () => window.dispatchEvent(new window.Event('online')))
  await click(findButton('Start voice chat'))
  await act(async () => recognitions[0].speak('Read my result'))
  const command = requests.find(item => item.endpoint === 'send').payload
  const address = { instanceId: 'fixture', conversationId: 'main', commandId: command.commandId }
  assert.ok(command.commandId)
  assert.deepEqual(command, { ...address, text: 'Read my result', target: 'local-only', environmentId: voiceDirectory.id, waitFor: 'accepted' })
  assert.ok(findButton('Send again'))
  messages.push({ id: 'reply:mine', sequence: 2, role: 'main', status: 'completed', text: 'Recovered reply' })
  receipt = { commandId: 'a different command', messageId: 'mine', status: 'completed' }
  await wake()
  assert.equal(spoken.length, 0)
  receipt = { messageId: 'mine', status: 'completed', userSequence: 1 }
  await wake()
  assert.deepEqual(requests.filter(item => item.endpoint === 'history' && item.payload.commandId).map(item => item.payload), [address, address])
  assert.deepEqual(spoken.map(item => item.text), ['Recovered reply'])
  assert.equal(requests.filter(item => item.endpoint === 'send').length, 1)
  assert.equal(findButton('Send again'), undefined)
  await act(async () => spoken[0].onend())
  assert.equal(recognitions.length, 2)
})

test('explicit voice retry checks the receipt before resending the original command and speaking once', async context => {
  const { recognitions, spoken, extensions } = voiceFixture()
  const other = { ...voiceEnvironment, id: 'other', root: 'D:/Other', title: 'Other' }
  let attempts = 0
  const messages = []
  const { act, click, document, findButton, requests } = await mountProduct(context, { extensions, responses: {
    ...voiceHost,
    'execution-options': () => ({ ...voiceHost['execution-options'](), environments: [voiceEnvironment, other] }),
    'workspace-list': () => ({ workspaces: [], projects: [], targets: [] }),
    history: query => query.commandId ? { ...query, receipt: null } : voiceHistory(query.conversationId, messages),
    send: request => {
      if (++attempts === 1) throw Object.assign(new Error('No receipt'), { code: 'COMMIT_UNKNOWN' })
      messages.push({ role: 'main', id: 'reply:confirmed', sequence: 2, status: 'completed', text: 'Only once' })
      return { commandId: request.commandId, messageId: 'confirmed', status: 'completed', userSequence: 1 }
    },
  } })
  const location = () => document.querySelector('button.bt-location')
  await click(location())
  const choices = document.querySelectorAll('[role="menu"]:not([inert]) button[role="menuitemradio"]')
  await click([...choices].find(choice => choice.title === other.root))
  assert.equal(location().title, other.root)
  await click(findButton('Start voice chat'))
  await act(async () => recognitions[0].speak('Retry with this identity'))
  assert.equal(attempts, 1)
  await click(findButton('Send again'))
  const commands = requests.filter(item => item.payload?.commandId && ['history', 'send'].includes(item.endpoint))
  assert.deepEqual(commands.map(item => item.endpoint), ['send', 'history', 'send'])
  assert.equal(commands[0].payload.environmentId, other.id)
  assert.deepEqual(commands[1].payload, { instanceId: 'fixture', conversationId: 'main', commandId: commands[0].payload.commandId })
  assert.deepEqual(commands[2].payload, commands[0].payload)
  assert.deepEqual(spoken.map(item => item.text), ['Only once'])
  await click(findButton('End voice chat'))
  assert.equal(location().title, voiceDirectory.root)
})

test('switching identically named Mains drops the old voice turn even when reply IDs coincide', async context => {
  const { recognitions, spoken, extensions } = voiceFixture()
  const delayed = Promise.withResolvers()
  const replies = { main: [], second: [] }
  const { act, click, document, findButton, requests, window } = await mountProduct(context, { extensions, responses: {
    ...voiceHost,
    history: ({ conversationId }) => voiceHistory(conversationId, replies[conversationId]),
    send: request => request.conversationId === 'main' ? delayed.promise
      : { ...request, messageId: 'shared-id', status: 'queued' },
  } })
  await click(findButton('Start voice chat'))
  await act(async () => recognitions[0].speak('First Main'))
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  await click(findButton('Start voice chat'))
  const reply = { role: 'main', id: 'reply:shared-id', sequence: 2, status: 'completed', text: 'Late first reply' }
  replies.main.push(reply)
  await act(async () => {
    delayed.resolve({ messageId: 'shared-id', status: 'completed' })
    recognitions[0].speak('Late transcript')
  })
  assert.equal(spoken.length, 0)
  await act(async () => recognitions[1].speak('Second Main'))
  replies.second.push({ ...reply, text: 'Second reply' })
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.deepEqual(spoken.map(item => item.text), ['Second reply'])
  await click(document.querySelectorAll('.bt-conversation-row')[0])
  await act(async () => spoken[0].onend())
  assert.equal(recognitions.length, 2)
  assert.deepEqual(requests.filter(item => item.endpoint === 'send').map(({ payload }) => [payload.conversationId, payload.text]),
    [['main', 'First Main'], ['second', 'Second Main']])
})

test('voice follows a logical Main through Session rollover and stops when the Host replaces its scope', async context => {
  const { recognitions, extensions } = voiceFixture()
  let inputScope = 'original'
  let generation = 1
  const messages = []
  const { act, click, document, findButton, requests, window } = await mountProduct(context, { extensions, responses: {
    ...voiceHost,
    history: query => ({ ...voiceHistory(query.conversationId, messages), inputScope, generation, mainSessionId: `physical-${generation}` }),
  } })
  const wake = () => act(async () => window.dispatchEvent(new window.Event('online')))
  await click(findButton('Start voice chat'))
  generation++
  messages.push({ id: 'reply:previous', sequence: 2, role: 'main', status: 'completed', text: 'After rollover' })
  await wake()
  assert.match(document.querySelector('.bt-main-history').textContent, /After rollover/u)
  assert.ok(findButton('Pause voice chat'))
  assert.equal(recognitions.length, 1)
  assert.ok(!recognitions[0].aborted)
  inputScope = 'replacement'
  await wake()
  assert.equal(recognitions[0].aborted, true)
  assert.ok(findButton('Start voice chat'))
  await act(async () => recognitions[0].speak('Stale transcript'))
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
})

test('losing command access aborts the current microphone and discards a delayed transcript', async context => {
  const { recognitions, extensions } = voiceFixture()
  const connection = { connected: true, client: { id: 'laptop', label: 'Laptop' }, capabilities: ['read', 'command'],
    instanceId: 'fixture', address: 'https://fixture.invalid' }
  const { act, click, document, findButton, requests, window } = await mountProduct(context, { connection, extensions,
    responses: { ...voiceHost, history: query => voiceHistory(query.conversationId) } })
  await click(findButton('Start voice chat'))
  window.dsSuperagentApp.productClient.status = async () => ({ ...connection, capabilities: ['read'] })
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.equal(recognitions[0].aborted, true)
  assert.equal(document.querySelector('.bt-main-voice'), null)
  await act(async () => recognitions[0].speak('Discard after revocation'))
  assert.equal(requests.some(item => item.endpoint === 'send'), false)
})

test('continuous voice reads only the complete Main reply for its accepted input and then listens again', async context => {
  const { recognitions, spoken, extensions } = voiceFixture()
  const receipt = Promise.withResolvers()
  const messages = [{ id: 'reply:some-other-input', sequence: 1, role: 'main', status: 'completed', text: 'Unrelated reply' }]
  const { act, click, document, findButton, requests } = await mountProduct(context, {
    extensions,
    responses: {
      send: () => receipt.promise,
      history: () => ({ mainSessionId: 'main-fixture', messages, works: [], health: { state: 'ready' } }),
      ...voiceHost,
    },
  })
  const enable = findButton('Start voice chat')
  assert.ok(enable, 'the Main input offers continuous voice')
  await click(enable)
  assert.match(document.querySelector('.bt-voice-status').textContent, /Listening/u)
  assert.equal(document.activeElement, findButton('Pause voice chat'))
  await act(async () => {
    recognitions[0].speak('One transcript')
    recognitions[0].speak('Duplicate transcript')
  })
  assert.match(document.querySelector('.bt-voice-status').textContent, /Waiting for Main/u)
  assert.equal(recognitions[0].aborted, true)
  assert.deepEqual(requests.filter(request => request.endpoint === 'send').map(request => request.payload.text), ['One transcript'])
  assert.equal(spoken.length, 0)
  messages.push({ id: 'reply:voice-input', sequence: 2, role: 'main', status: 'running', text: 'Partial reply' })
  await act(async () => receipt.resolve({ messageId: 'voice-input', status: 'queued' }))
  assert.equal(spoken.length, 0, 'an accepted input and partial reply are not spoken')
  messages[1] = { ...messages[1], status: 'completed', text: 'Here is **your** reply.' }
  await act(async () => delay(1000))
  assert.deepEqual(spoken.map(utterance => utterance.text), ['Here is your reply.'])
  assert.match(document.querySelector('.bt-voice-status').textContent, /Speaking/u)
  await act(async () => spoken[0].onend())
  assert.equal(recognitions.length, 2)
  assert.match(document.querySelector('.bt-voice-status').textContent, /Listening/u)
})

test('pause and window visibility drop stale audio and a late Main receipt, and Escape restores input focus', async context => {
  const { recognitions, spoken, extensions } = voiceFixture()
  const receipt = Promise.withResolvers()
  const messages = []
  const { act, click, document, findButton, key, window, requests } = await mountProduct(context, {
    extensions,
    responses: {
      send: () => receipt.promise,
      history: () => ({ mainSessionId: 'main-fixture', messages, works: [], health: { state: 'ready' } }),
      ...voiceHost,
    },
  })
  await click(findButton('Start voice chat'))
  await act(async () => recognitions[0].speak('Accepted while voice was waiting'))
  await click(findButton('Pause voice chat'))
  messages.push({ id: 'reply:late-receipt', sequence: 2, role: 'main', status: 'completed', text: 'Too late' })
  await act(async () => receipt.resolve({ messageId: 'late-receipt', status: 'completed' }))
  assert.equal(spoken.length, 0)
  await click(findButton('Resume voice chat'))
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  await act(async () => document.dispatchEvent(new window.Event('visibilitychange')))
  assert.equal(recognitions[1].aborted, true)
  await act(async () => recognitions[1].speak('Discarded final transcript'))
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  await act(async () => document.dispatchEvent(new window.Event('visibilitychange')))
  assert.equal(recognitions.length, 2, 'becoming visible requires a new user action')
  assert.equal(requests.filter(request => request.endpoint === 'send').length, 1)
  await key(findButton('Resume voice chat'), 'Escape')
  assert.ok(!document.querySelector('.bt-main-voice'))
  assert.equal(document.activeElement, findButton('Start voice chat'))
})

test('microphone denial and Main refusal pause continuous voice for an explicit retry', async context => {
  const { recognitions, extensions } = voiceFixture()
  const { act, click, document, findButton, requests } = await mountProduct(context, {
    extensions,
    responses: { ...voiceHost, send: () => { throw Object.assign(new Error('Main cannot accept this input.'), { code: 'INVALID_INPUT' }) } },
  })
  await click(findButton('Start voice chat'))
  await act(async () => recognitions[0].onerror({ error: 'not-allowed' }))
  assert.match(document.querySelector('.bt-voice-note').textContent, /Microphone access is blocked/u)
  assert.equal(recognitions[0].aborted, true)
  await act(async () => recognitions[0].speak('Ignored after denial'))
  assert.equal(requests.filter(request => request.endpoint === 'send').length, 0)
  await click(findButton('Resume voice chat'))
  await act(async () => recognitions[1].speak('Retry from the same Main'))
  assert.match(document.querySelector('.bt-voice-note').textContent, /Main cannot accept this input/u)
  assert.ok(findButton('Resume voice chat'))
  assert.equal(recognitions.length, 2)
})

test('a Ticket question leaves the Main input and continuous voice available', async context => {
  const { recognitions, spoken, extensions, stoppedReading } = voiceFixture()
  const messages = []
  const works = []
  const question = { brief: { id: 'brief', workItemId: 'item', goal: 'Review a note' },
    receipt: { status: 'accepted', ticketId: 'ticket' }, status: 'waiting',
    control: { workItemId: 'item', ticketId: 'ticket', assignment: { generation: 'generation' },
      permissions: { actorId: 'fixture', canAnswer: true },
      attention: { id: 'attention', status: 'waiting', version: 1, question: 'Keep the heading?', options: ['Keep it'] } } }
  const { act, click, document, findButton, requests } = await mountProduct(context, {
    extensions,
    responses: {
      send: () => {
        messages.push({ role: 'main', status: 'completed', id: 'reply:voice-input', sequence: 2, text: 'Reviewing the note' })
        return { messageId: 'voice-input', status: 'completed' }
      },
      history: () => ({ mainSessionId: 'main-fixture', messages, works, health: { state: 'ready' } }),
      'work-answer': () => { works.length = 0; return { status: 'answered' } },
      ...voiceHost,
    },
  })
  await click(findButton('Start voice chat'))
  await act(async () => recognitions[0].speak('Review the note'))
  assert.equal(spoken.length, 1)
  const cancels = stoppedReading()
  const composer = document.querySelector('.bt-main-voice')
  works.push(question)
  await waitForRefresh(act, () => document.querySelector('[data-main-question]'))
  assert.equal(stoppedReading(), cancels)
  assert.match(document.querySelector('.bt-voice-status').textContent, /Speaking/u)
  assert.ok(composer)
  assert.equal(document.querySelector('.bt-main-voice'), composer)
  assert.match(document.querySelector('[data-main-question]').textContent, /Keep the heading/u)
  await click(findButton('Keep it'))
  await click(findButton('Send answer'))
  assert.equal(requests.find(request => request.endpoint === 'work-answer')?.payload.ticketId, 'ticket')
  await act(async () => spoken[0].onend())
  assert.equal(recognitions.length, 2)
  await act(async () => document.querySelector('.bt-island [data-page=main]').focus())
  await click(document.querySelector('.bt-island [data-page=activity]'))
  assert.equal(recognitions[1].aborted, true)
  await act(async () => recognitions[1].speak('Discarded after leaving Main'))
  assert.equal(requests.filter(request => request.endpoint === 'send').length, 1)
})

test('stopping a background Ticket leaves voice waiting, while stopping Main pauses it', async context => {
  const { recognitions, spoken, extensions } = voiceFixture()
  const messages = []
  const works = [{ brief: { id: 'brief', workItemId: 'item', goal: 'Write a note' },
    receipt: { status: 'accepted', ticketId: 'ticket' }, status: 'running',
    control: { workItemId: 'item', ticketId: 'ticket', ticketVersion: 1, permissions: { canStop: true },
      assignment: { generation: 'generation', state: 'running' } } }]
  let activeTurn
  let refuseStop = true
  let workers = [{ sessionId: 'worker', state: 'running', item: { id: 'item', ticketId: 'ticket', goal: 'Write a note',
    stop: { expectedTicketVersion: 1, expectedGeneration: 'generation' } } }]
  const { act, click, document, findButton, requests } = await mountProduct(context, {
    extensions,
    responses: {
      send: () => { activeTurn = { messageId: 'voice-turn', status: 'running' }; return { messageId: 'voice-turn', status: 'queued' } },
      history: () => ({ mainSessionId: 'main-fixture', messages, works, health: { state: 'ready' }, activeTurn }),
      'work-members': () => ({ workers }),
      'work-stop': () => {
        workers = []
        works.splice(0, 1, { brief: { id: 'brief', workItemId: 'item', goal: 'Write a note' },
          receipt: { status: 'accepted', ticketId: 'ticket' }, status: 'stopped',
          control: { workItemId: 'item', ticketId: 'ticket', permissions: { canResume: false, canRetry: false },
            stop: { state: 'stopped', pendingDeviceConfirmation: true } } })
        return { ticketId: 'ticket', state: 'stopped', pendingDeviceConfirmation: true }
      },
      'stop-main': () => {
        if (refuseStop) throw new Error('Main did not stop this reply.')
        activeTurn = { messageId: 'voice-turn', status: 'stopping' }
        return { messageId: 'voice-turn', status: 'stopping' }
      },
      ...voiceHost,
    },
  })
  await click(findButton('Start voice chat'))
  await act(async () => recognitions[0].speak('Check the note'))
  await click(findButton('Stop work', document.querySelector('[data-ticket-id="ticket"]')))
  const stopped = requests.find(request => request.endpoint === 'work-stop').payload
  assert.equal(stopped.expectedGeneration, 'generation')
  assert.equal(stopped.expectedTicketVersion, 1)
  const ticket = () => document.querySelector('[data-ticket-id="ticket"]')
  await waitForRefresh(act, () => ticket()?.textContent.includes('waiting for device cancellation confirmation'))
  assert.match(document.querySelector('.bt-voice-status').textContent, /Waiting for Main/u)
  assert.match(ticket().textContent, /Receipt: Accepted by Router/u)
  assert.match(ticket().textContent, /waiting for device cancellation confirmation/u)
  await click(findButton('Stop reply'))
  assert.match(document.querySelector('.bt-voice-note').textContent, /Main did not stop this reply/u)
  refuseStop = false
  await click(findButton('Stop reply'))
  assert.match(document.querySelector('.bt-voice-status').textContent, /Paused/u)
  assert.equal(findButton('Stopping…').disabled, true)
  assert.equal(findButton('Resume voice chat').disabled, true)
  activeTurn = undefined
  messages.push({ role: 'user', id: 'voice-turn', sequence: 1, status: 'stopped', text: 'Check the note' },
    { role: 'main', id: 'reply:voice-turn', sequence: 2, status: 'completed', text: 'Too late to read' })
  await waitForRefresh(act, () => findButton('Resume voice chat')?.disabled === false)
  assert.equal(findButton('Resume voice chat').disabled, false)
  assert.equal(spoken.length, 0)
  assert.match(ticket().textContent, /waiting for device cancellation confirmation/u)
  const stops = requests.filter(request => ['work-stop', 'stop-main'].includes(request.endpoint))
  assert.deepEqual(stops.map(({ endpoint, payload }) => [endpoint, payload.ticketId ?? payload.messageId]), [
    ['work-stop', 'ticket'], ['stop-main', 'voice-turn'], ['stop-main', 'voice-turn'],
  ])
})
