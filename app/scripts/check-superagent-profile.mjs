// Boot the app's ds-superagent profile without the Electron shell: the real
// profile bundles, the production Engine host and the existing chat UI.
// Uses throwaway data and a mock model route; stops the Host before it exits.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { createProductHost } from 'ds-superagent'
import { INSTALL_ANCHOR, SUPERAGENT_PROFILE, appProfileLaunch, assertLocalBackupProfile, desktopEntryUrl, loadAppProfile } from '../src/profile.mjs'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, rmdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import WebSocket from 'ws'
import { setTimeout as sleep } from 'node:timers/promises'
import { routerResponse, textResponse, toolResponse } from '../../superagent/dev/native-mock.mjs'
import { checkAdoptedTurns } from './check-adopted-turn.mjs'
import { checkConnectionProfile } from './check-connection-profile.mjs'
import { backupBeforeProfileChange, completeProductRestore, restoreProductBackup } from '../src/product-backups.mjs'

const log = console.log
console.log = (...values) => log(...values.map(value => typeof value === 'string' ? value.replace(/([?&]token=)[^\s]+/gu, '$1[redacted]') : value))

const sandbox = mkdtempSync(join(tmpdir(), 'ds-superagent-profile-check-'))
const home = join(sandbox, 'profile-home')
const checkClassic = process.argv.includes('--check-classic')
// The smoke always supplies its own profile and routes.
for (const name of Object.keys(process.env)) if (/^(?:DS_SUPERAGENT_|DSH_|DEEPSEEK_)/iu.test(name)) delete process.env[name]
process.env.DSH_HOME = home
process.env.DSH_TELEMETRY_DISABLED = '1'
if (checkClassic) process.env.DS_SUPERAGENT_APP = '1'
const workspacePath = join(home, 'workspace')
mkdirSync(workspacePath, { recursive: true })
const workspace = await realpath(workspacePath)
process.env.DS_SUPERAGENT_WORKSPACE = workspace
mkdirSync(join(home, 'profiles'), { recursive: true })
const routePatch = join(home, 'profiles', 'superagent-mock-route.patch.yml')
writeFileSync(routePatch, [
  '- id: superagent',
  '  config:',
  '    main: { provider: mock, model: main }',
  '    router: { provider: mock, model: router }',
  '    worker: { provider: mock, model: worker }',
  '',
].join('\n'))

let application
async function boot() {
  const profile = loadAppProfile()
  const { environment, patchFiles } = appProfileLaunch(profile, {
    desktop: checkClassic, environment: loadLayeredEnv('dsh', workspace),
  })
  return runProfile({
    environment,
    profile: SUPERAGENT_PROFILE,
    resolvedProfile: { profile, installAnchor: INSTALL_ANCHOR },
    patchFiles: [...patchFiles, routePatch],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
  })
}

try {
  application = await boot()
  const { ctx } = application
  const services = ['superagentProduct', 'webServer', 'connection', 'workspaceRegistry', 'sessions', 'sessionData',
    'sessionPersistence', 'sessionController', 'superagentSessionReader', 'typertGateway', 'officeKit']
  const missing = services.filter(name => ctx.get(name) === undefined)
  if (missing.length) throw new Error(`The ds-superagent profile did not start: ${missing.join(', ')}`)
  const launchUrl = desktopEntryUrl(ctx)
  const modelCalls = []
  const existingMainText = 'Continue the original Main from Classic.'
  const createdMainText = 'Create and use a Main from Classic.'
  const classicInputs = []
  const classicMainEntered = Promise.withResolvers()
  const classicMainRelease = Promise.withResolvers()
  class MockRoleAdapter extends LlmAdapter {
    async listModels(provider) {
      return ['main', 'router', 'worker'].map(id => ({ provider, id, name: id }))
    }

    async *stream(request) {
      if (request.purpose) {
        yield* textResponse('Profile fixture')
        return
      }
      modelCalls.push({ model: request.model,
        text: request.messages.filter(message => message.role === 'user').at(-1)?.content?.filter(block => block.type === 'text').map(block => block.text).join(''),
        tools: request.tools?.map(tool => tool.name) })
      if (request.model === 'main') {
        const turn = request.messages.slice(request.messages.findLastIndex(item => item.role === 'assistant') + 1)
        const hasPrompt = prompt => turn.some(message => message.role === 'user'
          && message.content?.some(block => block.type === 'text' && block.text.includes(prompt)))
        for (const message of turn) {
          if (message.role !== 'user') continue
          for (const block of message.content ?? []) {
            if (block.type === 'text' && [existingMainText, createdMainText].includes(block.text)) classicInputs.push(block.text)
          }
        }
        const user = request.messages.filter(message => message.role === 'user').at(-1)
        const text = user?.content?.filter(block => block.type === 'text').map(block => block.text).join('') ?? ''
        if (text === 'Fill the profile context.') {
          for (const chunk of textResponse('Reached the context limit.')) {
            yield chunk.type === 'finish' ? { ...chunk, reason: { kind: 'max-tokens' } } : chunk
          }
          return
        }
        if (text === 'Finish while Classic Agent is open.') {
          classicMainEntered.resolve()
          await classicMainRelease.promise
          yield* textResponse('Main completed without resubmission.')
          return
        }
        if (hasPrompt('Hello from the browser check.')) {
          const reasoning = 'Consider the browser fixture.'
          yield { type: 'block-start', index: 0, blockType: 'reasoning' }
          yield { type: 'reasoning-delta', index: 0, text: reasoning }
          yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: reasoning } }
          for (const chunk of textResponse('Main answered the browser check.')) {
            yield 'index' in chunk ? { ...chunk, index: 1 } : chunk
          }
          return
        }
        if (hasPrompt('Wait for the browser to stop this reply.')) await sleep(20000, undefined, { signal: request.signal })
        if (text === 'Fail this browser fixture turn.') throw new Error('Browser fixture model failure.')
        if (text === 'Keep the draft across model setup.') {
          yield* textResponse('Main received the draft after model setup.')
          return
        }
        if (text.startsWith('[Work update]')) {
          const notification = JSON.parse(text.split('\n').at(-1))
          yield* textResponse(notification.outcome?.summary ?? notification.update.summary)
          return
        }
        const toolCalls = request.messages.slice(request.messages.lastIndexOf(user) + 1).filter(message => message.role === 'tool').length
        if (text === 'Create and verify two local notes independently.' && toolCalls === 0) {
          yield* toolResponse('delegate_work', { items: [
            { goal: 'Create profile-alpha.txt with the exact accepted text.', constraints: 'Only write inside the configured local workspace.',
              acceptanceCriteria: 'Read profile-alpha.txt and confirm its exact contents.' },
            { goal: 'Create profile-beta.txt with the exact accepted text.', constraints: 'Only write inside the configured local workspace.',
              acceptanceCriteria: 'Read profile-beta.txt and confirm its exact contents.' },
          ] })
        } else if (text === 'Wait for a remote device.' && toolCalls === 0) {
          yield* toolResponse('delegate_work', { goal: 'Check the remote fixture.', constraints: 'Wait for the remote device.',
            acceptanceCriteria: 'Read the remote fixture.' })
        } else if (text === 'Ask a browser fixture question.' && toolCalls === 0) {
          yield* toolResponse('delegate_work', { goal: 'Ask which browser label to use.', constraints: 'Wait for the human answer.',
            acceptanceCriteria: 'Record the selected label.' })
        } else yield* textResponse('The independent Main answered through the public DSH loop.', { inputTokens: 3, outputTokens: 2, totalTokens: 5 })
        return
      }
      if (request.model === 'router') {
        yield* routerResponse(request)
        return
      }
      if (request.model !== 'worker') throw new Error(`Unexpected role route ${request.model}.`)
      const userIndex = request.messages.findLastIndex(message => message.role === 'user')
      const completed = request.messages.slice(userIndex + 1).filter(message => message.role === 'tool').length
      const questionWork = request.messages.some(message => message.role === 'user'
        && message.content.some(block => block.type === 'text' && block.text.includes('Ask which browser label to use.')))
      const alreadyAsked = request.messages.some(message => message.role === 'assistant'
        && message.content.some(block => block.type === 'tool-call' && block.id === 'browser-question'))
      if (questionWork && !alreadyAsked) {
        yield* toolResponse('ask_human', { question: 'Which browser label?', options: 'Blue\nGreen' }, 'browser-question')
        return
      }
      const userText = request.messages.filter(message => message.role === 'user')
        .flatMap(message => message.content?.filter(block => block.type === 'text').map(block => block.text) ?? [])
        .findLast(text => text.includes('Goal:\n') && text.includes('profile-')) ?? ''
      if (!userText) {
        yield* textResponse('No verified result was recorded.')
        return
      }
      const file = userText.includes('profile-alpha') ? 'profile-alpha.txt' : 'profile-beta.txt'
      const plan = [
        ['write_file', { path: file, text: `${file} written and verified\n` }],
        ['read_file', { path: file }],
        ['run_shell', { command: `node -e "const fs=require('node:fs'); if (fs.readFileSync(process.argv[1], 'utf8').trim() !== process.argv[2]) process.exit(1)" ${file} "${file} written and verified"` }],
        ['report_ready', { result: `Created ${file}.`, evidence: `Read back and verified the accepted text in ${file}.`, artifacts: file }],
      ][completed]
      if (plan) yield* toolResponse(plan[0], plan[1], `profile-worker-${completed}`)
      else yield* textResponse('No result was recorded.')
    }
  }
  ctx.llm.registerAdapter(['mock'], new MockRoleAdapter())
  const binding = await ctx.superagentProduct.dispatch('open')
  if (!checkClassic) {
    await checkConnectionProfile(ctx)
    log('Verified independent MCP mounts and a cancellable Responses relay through the product profile settings.')
  }
  assert.ok(ctx.get('sessionController') !== ctx.get('superagentSessionReader'), 'the native controller stays isolated')
  assert.equal(ctx.get('sessionReferenceResolver'), undefined, 'native Session discovery is unavailable')
  const nativeCreated = await ctx.typertGateway.invoke({ namespace: 'session', method: 'create', args: {
    request: { cwd: workspace },
  }, peer: ctx.connection.browserPeer })
  assert.ok(nativeCreated.sessionId && nativeCreated.sessionId !== binding.mainSessionId,
    'the native new-session action starts a new Main conversation')
  assert.equal((await ctx.sessionPersistence.stat(nativeCreated.sessionId)).header.cwd, workspace,
    'the created Main Session lives in the authorized workspace')
  const nativeMain = await ctx.superagentProduct.dispatch('main-session-read', { instanceId: binding.instanceId,
    sessionId: nativeCreated.sessionId })
  assert.ok(nativeMain?.conversationId && nativeMain.mainSessionId === nativeCreated.sessionId,
    'the native Session is associated with its logical Main before accepting input')
  const productCreated = await ctx.superagentProduct.dispatch('main-conversation-create', { instanceId: binding.instanceId })
  assert.ok(productCreated.binding.mainSessionId && productCreated.binding.mainSessionId !== nativeCreated.sessionId,
    'the existing new-conversation action allocates its own DSH-backed Main Session')
  const productMain = await ctx.superagentProduct.dispatch('main-session-read', { instanceId: binding.instanceId,
    sessionId: productCreated.binding.mainSessionId })
  assert.equal(productMain?.mainSessionId, productCreated.binding.mainSessionId,
    'the product-created Session retains its native DSH identity')
  assert.equal(productMain.conversationId, productCreated.conversationId)
  assert.equal(productMain.mainId, productCreated.mainId)
  assert.equal(new Set([binding, nativeMain, productMain].map(main => main.routerSessionId)).size, 3)
  for (const [{ conversationId, mainSessionId }, commandId, text] of [
    [nativeMain, 'profile-native-main-input', 'Input through the native-created Main.'],
    [productMain, 'profile-product-main-input', 'Input through the product-created Main.'],
  ]) {
    const result = await ctx.superagentProduct.dispatch('send', { instanceId: binding.instanceId, conversationId, commandId, text })
    assert.equal(result.status, 'completed')
    const history = await ctx.superagentProduct.dispatch('history', { instanceId: binding.instanceId, conversationId })
    assert.equal(result.mainSessionId, mainSessionId)
    assert.equal(history.mainSessionId, mainSessionId)
    assert.equal(history.messages.some(message => message.text === text), true,
      'input is retained by the Main associated with the selected DSH Session')
  }
  await assert.rejects(ctx.typertGateway.invoke({ namespace: 'session', method: 'cancel', args: {
    request: { sessionId: binding.mainSessionId },
  }, peer: ctx.connection.browserPeer }))
  for (const method of ['events', 'page']) {
    await assert.rejects(ctx.typertGateway.invoke({ namespace: 'session', method, args: {
      request: { address: { kind: 'session', sessionId: binding.routerSessionId } },
    }, peer: ctx.connection.browserPeer }))
  }
  await assert.rejects(ctx.typertGateway.invoke({ namespace: 'session', method: 'fork', args: {
    request: { sessionId: binding.routerSessionId, origin: 'side' },
  }, peer: ctx.connection.browserPeer }))
  const shared = ctx.connection.createSharedFetchHandler('/api')
  for (const path of ['session.export', 'session.markdown']) {
    const response = await shared.fetch(new Request('http://localhost/api/' + path + '?sessionId=' + binding.mainSessionId),
      ctx.connection.browserPeer)
    assert.equal(response.status, 404, path)
  }
  for (const path of ['archive', 'account']) {
    const response = await shared.fetch(new Request('http://localhost/api/deepseek-chat-import/' + path, { method: 'POST' }),
      ctx.connection.browserPeer)
    assert.equal(response.status, 404, path)
  }
  const firstReply = await ctx.typertGateway.invoke({ namespace: 'session', method: 'prompt', args: {
    request: { requestId: 'profile-smoke', sessionId: binding.mainSessionId, mode: 'queue', content: [{ type: 'text', text: 'Hello Main.' }] },
  }, peer: ctx.connection.browserPeer })
  assert.equal(firstReply.accepted, true)
  let history
  const nativeReplyDeadline = Date.now() + 10000
  while (Date.now() < nativeReplyDeadline) {
    history = await ctx.superagentProduct.dispatch('history', { instanceId: binding.instanceId })
    if (!history.activeTurn && history.messages.length === 2 && history.messages[1].role === 'main') break
    await sleep(50)
  }
  assert.deepEqual(history.messages.map(message => message.text),
    ['Hello Main.', 'The independent Main answered through the public DSH loop.'])
  const address = { kind: 'session', sessionId: binding.mainSessionId }
  assert.ok(await ctx.sessionPersistence.stat(binding.mainSessionId), 'the product Main Session is persisted')
  const nativeHistory = await ctx.typertGateway.invoke({ namespace: 'session', method: 'events', args: { request: { address } }, peer: ctx.connection.browserPeer })
  assert.ok(nativeHistory.records.length > 0)
  const nativeCatalog = await ctx.typertGateway.invoke({ namespace: 'session', method: 'list', args: { _request: {} }, peer: ctx.connection.browserPeer })
  assert.deepEqual(nativeCatalog.items.map(item => item.sessionId).sort(),
    [binding.mainSessionId, nativeCreated.sessionId, productCreated.binding.mainSessionId].sort())
  await ctx.superagentProduct.dispatch('send', { instanceId: binding.instanceId, commandId: 'profile-delegation', text: 'Create and verify two local notes independently.' })
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    history = await ctx.superagentProduct.dispatch('history', { instanceId: binding.instanceId })
    if (history.works?.length === 2 && history.works.every(work => work.status === 'success')) break
    await sleep(50)
  }
  assert.equal(history.works?.length, 2, JSON.stringify({ messages: history.messages, works: history.works, modelCalls }, null, 2))
  assert.equal(history.works.every(work => work.receipt.status === 'accepted' && work.status === 'success'), true)
  assert.equal(new Set(history.works.map(work => work.brief.workItemId)).size, 2)
  assert.equal(new Set(history.works.map(work => work.brief.sourceEventId)).size, 1)
  assert.deepEqual(history.works.map(work => work.outcome.artifacts[0].path).sort(), ['profile-alpha.txt', 'profile-beta.txt'], JSON.stringify({ works: history.works, modelCalls }, null, 2))
  assert.equal(await readFile(join(workspace, 'profile-alpha.txt'), 'utf8'), 'profile-alpha.txt written and verified\n')
  assert.equal(await readFile(join(workspace, 'profile-beta.txt'), 'utf8'), 'profile-beta.txt written and verified\n')
  const observations = await ctx.superagentProduct.dispatch('observe-list', { instanceId: binding.instanceId, limit: 10 })
  assert.equal(observations.items.length, 3, JSON.stringify({ observations, modelCalls }, null, 2))
  const workerObservation = observations.items.find(item => item.role === 'worker' && item.title.includes('alpha'))
  assert.ok(workerObservation?.generation)
  const observationHistory = await ctx.superagentProduct.dispatch('observe-read', { instanceId: binding.instanceId,
    observationId: workerObservation.id, generation: workerObservation.generation, limit: 100 })
  assert.equal(observationHistory.current, true)
  assert.equal(observationHistory.historyStatus, 'available')
  assert.equal(observationHistory.events.some(event => event.kind === 'tool-call'), true)
  const usage = await ctx.superagentProduct.dispatch('product-usage', { instanceId: binding.instanceId })
  assert.ok(usage.roles.main.totalTokens >= 5)
  assert.ok(usage.planning.some(item => item.total.calls > 0))
  assert.ok(usage.works.some(item => item.id === `item:${history.works[0].brief.workItemId}` && item.total.calls > 0))
  await assert.rejects(ctx.superagentProduct.dispatch('observe-read', {
    instanceId: binding.instanceId, observationId: workerObservation.id, text: 'This must be refused.',
  }), { code: 'INVALID_INPUT' })
  await assert.rejects(ctx.superagentProduct.dispatch('observe-detail', {
    instanceId: binding.instanceId, observationId: workerObservation.id, generation: workerObservation.generation,
    detailId: 'guessed-detail',
  }), { code: 'NOT_FOUND' })
  await assert.rejects(ctx.superagentProduct.dispatch('observe-detail', {
    instanceId: binding.instanceId, observationId: workerObservation.id, detailId: 'guessed-detail', write: true,
  }), { code: 'INVALID_INPUT' })
  if (ctx.get('botExecutionAdapter') !== undefined) throw new Error('The old execution adapter must not mount in the product profile.')
  async function rollAndResume(main, commandId) {
    const input = { instanceId: binding.instanceId, conversationId: main.conversationId, commandId, text: 'Fill the profile context.' }
    const rolled = await ctx.superagentProduct.dispatch('send', input)
    assert.equal(rolled.status, 'interrupted')
    assert.equal(rolled.mainId, main.mainId)
    assert.equal(rolled.routerSessionId, main.routerSessionId)
    assert.notEqual(rolled.mainSessionId, main.mainSessionId)
    // A new input leaves the interrupted command unresolved and blocks backup restoration.
    const resumed = await ctx.superagentProduct.dispatch('send', input)
    assert.equal(resumed.status, 'completed')
    assert.equal(resumed.messageId, rolled.messageId)
    assert.equal(resumed.mainSessionId, rolled.mainSessionId)
    return resumed
  }
  const rolledAddress = { instanceId: binding.instanceId, conversationId: productMain.conversationId }
  const rolled = await rollAndResume(productMain, 'profile-roll')
  await ctx.superagentProduct.dispatch('send', { ...rolledAddress, commandId: 'profile-after-roll', text: 'Continue the profile conversation.' })
  const sessionCall = (method, args) => ctx.typertGateway.invoke({ namespace: 'session', method, args, peer: ctx.connection.browserPeer })
  const catalog = await sessionCall('list', { _request: {} })
  assert.deepEqual(catalog.items.map(item => item.sessionId).sort(), [binding.mainSessionId, nativeCreated.sessionId, rolled.mainSessionId].sort())
  for (const sessionId of [productMain.mainSessionId, rolled.mainSessionId]) {
    assert.equal((await sessionCall('create', { request: { sessionId } })).sessionId, rolled.mainSessionId)
    const events = await sessionCall('events', { request: { address: { kind: 'session', sessionId } } })
    const userIds = events.records.filter(record => record.event.type === 'user/message').map(record => record.event.data.id)
    const page = await ctx.superagentProduct.dispatch('history', rolledAddress)
    const inputs = page.messages.filter(message => message.role === 'user')
    assert.deepEqual(inputs.map(input => input.text), ['Input through the product-created Main.', 'Fill the profile context.', 'Continue the profile conversation.'])
    assert.deepEqual(userIds.filter(id => inputs.some(input => input.id === id)), inputs.map(input => input.id))
  }
  if (checkClassic) {
    const { instanceId, mainSessionId, routerSessionId } = binding
    const origin = `http://127.0.0.1:${ctx.webServer.port}`
    const connect = async () => {
      const url = new URL(launchUrl)
      url.pathname = '/connect'
      url.searchParams.set('interactions', 'answer')
      const response = await fetch(url, { redirect: 'manual' })
      assert.equal(response.status, 302)
      const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
      const admission = ctx.connection.admit({ headers: { host: new URL(origin).host, cookie } })
      assert.ok('peer' in admission)
      assert.ok(admission.peer !== ctx.connection.browserPeer, 'the desktop connection has its own Peer')
      return { peer: admission.peer, cookie }
    }
    const desktop = await connect()
    let otherOwner = await connect()
    const browserLogin = await fetch(launchUrl, { redirect: 'manual' })
    assert.equal(browserLogin.status, 303)
    const browserCookie = browserLogin.headers.get('set-cookie')?.split(';', 1)[0]
    const desktopGate = ctx.get('superagentDesktopSessionGate')
    assert.ok(desktopGate)
    const proof = randomUUID()
    assert.equal(desktopGate.bindDesktop(desktop.peer, proof), true)
    const muxUrl = new URL('/api/remote.mux', origin)
    muxUrl.protocol = 'ws:'
    const openMux = cookie => new WebSocket(muxUrl, { headers: { cookie }, handshakeTimeout: 4000 })
    for (const cookie of [browserCookie, otherOwner.cookie]) {
      const socket = openMux(cookie)
      const [, response] = await once(socket, 'unexpected-response')
      assert.equal(response.statusCode, 403)
      response.resume()
    }
    otherOwner = await connect()
    const desktopMux = openMux(desktop.cookie)
    const notifications = []
    const workspaceFrames = []
    const workspaceStreamId = randomUUID()
    desktopMux.on('message', data => {
      const frame = JSON.parse(data.toString())
      if (frame.streamId === workspaceStreamId) workspaceFrames.push(frame.value)
      else notifications.push(frame.value)
    })
    await once(desktopMux, 'open')
    desktopMux.send(JSON.stringify({ type: 'open', streamId: randomUUID(), endpoint: '$events', payload: { args: {} } }))
    const awaitNotification = async (predicate, after = 0) => {
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        if (notifications.slice(after).some(predicate)) return
        await sleep(20)
      }
      assert.fail('The desktop stream did not publish the expected notification.')
    }
    await awaitNotification(event => event?.type === 'ready')
    const requestClassic = async (endpoint, desktopProof = proof, caller = desktop, conversationId) => {
      const response = await fetch(`${origin}/api/product`, { method: 'POST', headers: { 'content-type': 'application/json',
        cookie: caller.cookie, 'x-ds-superagent-desktop-proof': desktopProof }, body: JSON.stringify({ endpoint, payload: { instanceId, conversationId } }) })
      return response.json()
    }
    const invoke = (method, args, peer = desktop.peer) => ctx.typertGateway.invoke({ namespace: 'session', method, args, peer })
    const sessionRequest = async (method, args, cookie = desktop.cookie) => {
      const response = await fetch(`${origin}/api/session/${method}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: `session/${method}`, payload: { args } }) })
      return (await response.json()).result
    }
    const sessionEvents = sessionId => ({ request: { address: { kind: 'session', sessionId } } })
    const prompt = (sessionId, text) => ({ request: { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] } })
    const list = async peer => (await invoke('list', { _request: {} }, peer)).items.map(item => item.sessionId)
    const mainInput = { instanceId, commandId: 'classic-roundtrip-main', text: 'Finish while Classic Agent is open.' }
    const inFlight = ctx.superagentProduct.dispatch('send', mainInput)
    try {
      await Promise.race([classicMainEntered.promise, sleep(8000, undefined, { ref: false }).then(() => { throw new Error('Main did not start.') })])
      const native = await sessionRequest('create', { request: { cwd: workspace } })
      assert.equal(native.ok, true, JSON.stringify(native.error))
      const nativeMain = await ctx.superagentProduct.dispatch('main-session-read', { instanceId, sessionId: native.value.sessionId })
      assert.equal(nativeMain.mainSessionMode, 'native')
      assert.equal(nativeMain.mainSessionId, native.value.sessionId)
      assert.notEqual(nativeMain.mainId, binding.mainId)
      assert.notEqual(nativeMain.routerSessionId, binding.routerSessionId)
      const mainSessionsBeforeClassic = new Set((await ctx.superagentProduct.dispatch('main-sessions', { instanceId })).items
        .map(item => item.sessionId))
      assert.ok(mainSessionsBeforeClassic.has(native.value.sessionId))
      assert.equal((await requestClassic('classic-open', '')).error.code, 'CLASSIC_DENIED')
      assert.equal((await requestClassic('classic-open', proof, otherOwner)).error.code, 'CLASSIC_DENIED')
      const open = await requestClassic('classic-open')
      assert.equal(open.ok, true, JSON.stringify(open.error))
      const { sessionId, workspaceId } = open.value
      assert.equal(sessionId, mainSessionId, 'Classic continues the existing default Main conversation')
      const classicWorkspace = ctx.workspaceRegistry.get(workspaceId)
      assert.equal(classicWorkspace.path, await realpath(workspace))
      assert.ok(classicWorkspace.sessionIds.includes(sessionId))
      const created = await sessionRequest('create', { request: { workspaceId } })
      assert.equal(created.ok, true, JSON.stringify(created.error))
      const createdSessionId = created.value.sessionId
      assert.ok(createdSessionId && createdSessionId !== sessionId && createdSessionId !== routerSessionId)
      const createdMain = await ctx.superagentProduct.dispatch('main-session-read', { instanceId, sessionId: createdSessionId })
      assert.ok(createdMain?.mainId && createdMain.mainSessionMode === 'native')
      assert.notEqual(createdMain.mainId, binding.mainId)
      assert.notEqual(createdMain.routerSessionId, binding.routerSessionId)
      assert.equal((await sessionRequest('create', { request: { sessionId: mainSessionId } })).value.sessionId, mainSessionId,
        'continuing from Classic keeps the original Main and Router association')
      assert.ok((await list(desktop.peer)).includes(createdSessionId))
      const existingMainRequest = prompt(mainSessionId, existingMainText)
      const createdMainRequest = prompt(createdSessionId, createdMainText)
      assert.equal((await sessionRequest('prompt', existingMainRequest)).value.accepted, true)
      assert.equal((await sessionRequest('prompt', createdMainRequest)).value.accepted, true)
      desktopMux.send(JSON.stringify({ type: 'open', streamId: workspaceStreamId, endpoint: 'workspace/follow', payload: { args: {} } }))
      const workspaceDeadline = Date.now() + 4000
      while (workspaceFrames.length === 0 && Date.now() < workspaceDeadline) await sleep(20)
      const classicWorkspaceRow = workspaceFrames[0]?.value?.items.find(item => item.workspaceId === workspaceId)
      assert.ok(classicWorkspaceRow?.sessionIds.includes(sessionId), 'the Classic workspace contains the existing Main Session')
      assert.ok(classicWorkspaceRow?.sessionIds.includes(createdSessionId), 'the Classic workspace contains the new Main Session')
      const expectedMainSessions = [...mainSessionsBeforeClassic, createdSessionId].sort()
      assert.deepEqual((await list(desktop.peer)).sort(), expectedMainSessions)
      for (const peer of [ctx.connection.browserPeer, otherOwner.peer]) {
        assert.deepEqual((await list(peer)).sort(), expectedMainSessions)
      }
      const nonOwner = { principal: { kind: 'remote' }, signal: new AbortController().signal }
      await assert.rejects(invoke('prompt', prompt(mainSessionId, 'A non-owner cannot write Main.'), nonOwner))
      await assert.rejects(invoke('create', { request: { workspaceId } }, nonOwner))
      assert.ok(workerObservation.sessionId)
      for (const forbiddenId of [routerSessionId, workerObservation.sessionId]) {
        await assert.rejects(invoke('create', { request: { sessionId: forbiddenId } }))
        await assert.rejects(invoke('prompt', prompt(forbiddenId, 'Do not write internal Sessions.')))
        await assert.rejects(invoke('cancel', { request: { sessionId: forbiddenId } }))
        await assert.rejects(invoke('events', sessionEvents(forbiddenId)))
      }
      const archive = await fetch(`${origin}/api/workspace/archiveSession`, { method: 'POST', headers: { cookie: desktop.cookie },
        body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: 'workspace/archiveSession',
          payload: { args: { request: { sessionId: mainSessionId, stopActivity: true } } } }) })
      assert.equal(archive.status, 403)
      await awaitNotification(event => event?.event === 'api-session/status' && event.args[0] === createdSessionId)
      const start = notifications.length
      ctx.emit('api-session/status', routerSessionId, true)
      ctx.emit('api-session/status', createdSessionId, true)
      await awaitNotification(event => event?.event === 'api-session/status' && event.args[0] === createdSessionId && event.args[1] === true, start)
      assert.equal(notifications.slice(start).some(event => event?.event === 'api-session/status' && event.args[0] === routerSessionId), false)
      await assert.rejects(invoke('attachment', { request: { sessionId: createdSessionId, attachment: {} } }))
      classicMainRelease.resolve()
      await inFlight
      const waitForReply = async (conversationId, text) => {
        const deadline = Date.now() + 8000
        let history
        while (Date.now() < deadline) {
          history = await ctx.superagentProduct.dispatch('history', { instanceId, conversationId })
          const input = history.messages.findIndex(message => message.role === 'user' && message.text === text)
          if (!history.activeTurn && input >= 0 && history.messages.slice(input + 1).some(message => message.role === 'main'
            && message.text === 'The independent Main answered through the public DSH loop.')) return history
          await sleep(30)
        }
        assert.fail(`Main did not receive the Classic input ${text}.`)
      }
      const existingHistory = await waitForReply('main', existingMainText)
      const createdHistory = await waitForReply(createdMain.conversationId, createdMainText)
      assert.equal(existingHistory.mainId, binding.mainId)
      assert.equal(createdHistory.mainId, createdMain.mainId)
      assert.ok((await invoke('events', sessionEvents(createdSessionId))).records.length > 0,
        'the Classic surface reads the Main DSH event transcript')
      for (const [request, text] of [[existingMainRequest, existingMainText], [createdMainRequest, createdMainText]]) {
        const events = await invoke('events', sessionEvents(request.request.sessionId))
        assert.equal(events.records.filter(record => record.event?.type === 'user/message'
          && record.event.data.source?.rpcId === request.request.requestId
          && record.event.data.content?.some(part => part.type === 'text' && part.text === text)).length, 1)
      }
      assert.deepEqual(classicInputs.sort(), [existingMainText, createdMainText].sort())
      assert.equal((await requestClassic('classic-renew')).value.sessionId, mainSessionId)
      assert.equal((await requestClassic('classic-close')).value.closed, true)
      assert.deepEqual((await list(desktop.peer)).sort(), expectedMainSessions)
      const selected = await requestClassic('classic-open', proof, desktop, createdMain.conversationId)
      assert.deepEqual(selected.value, { sessionId: createdSessionId, workspaceId })
      assert.equal((await requestClassic('classic-renew')).value.sessionId, createdSessionId)
      const next = await rollAndResume(createdMain, 'classic-roll')
      assert.equal((await requestClassic('classic-renew')).value.sessionId, next.mainSessionId)
      const afterRollover = [...mainSessionsBeforeClassic, next.mainSessionId].sort()
      assert.deepEqual((await list(desktop.peer)).sort(), afterRollover)
      assert.equal((await requestClassic('classic-close')).value.closed, true)
      const initialDirectory = (await ctx.superagentProduct.dispatch('directory-options', { instanceId })).default
      const newDirectory = join(sandbox, 'classic-unavailable')
      await mkdir(newDirectory)
      const registered = await ctx.superagentProduct.dispatch('directory-register', { instanceId, path: newDirectory, commandId: 'classic-fixture-register' })
      const unavailable = await ctx.superagentProduct.dispatch('directory-default-save', { instanceId,
        commandId: 'classic-fixture-directory', environmentId: registered.id, expectedRevision: initialDirectory.revision })
      await rmdir(newDirectory)
      assert.equal((await requestClassic('classic-open')).error.code, 'CLASSIC_UNAVAILABLE')
      await ctx.superagentProduct.dispatch('directory-default-save', { instanceId, commandId: 'classic-fixture-directory-restore',
        environmentId: initialDirectory.environmentId, expectedRevision: unavailable.revision })
      assert.deepEqual((await requestClassic('classic-open')).value, { sessionId: mainSessionId, workspaceId })
      const desktopClosed = once(desktopMux, 'close')
      desktopMux.close()
      await desktopClosed
      if (!desktop.peer.signal.aborted) await once(desktop.peer.signal, 'abort', { signal: AbortSignal.timeout(4000) })
      assert.equal((await requestClassic('classic-renew', proof, otherOwner)).error.code, 'CLASSIC_DENIED')
      assert.deepEqual((await list(otherOwner.peer)).sort(), afterRollover)
      await otherOwner.peer.dispose()
      assert.equal((await ctx.superagentProduct.dispatch('open')).mainSessionId, mainSessionId)
    } finally {
      classicMainRelease.resolve()
      await inFlight.finally(() => desktopMux.close())
    }
    await ctx.superagentProduct.dispatch('send', mainInput)
    assert.equal(modelCalls.filter(call => call.text === mainInput.text && call.model === 'main').length, 1)
    console.log('Classic Agent creation and continuation use Main commands, share Main transcripts, and exclude internal Sessions.')
  }
  if (process.argv.includes('--check-ui')) {
    const im = await ctx.superagentProduct.dispatch('im-accounts', { instanceId: binding.instanceId, operation: 'list' })
    assert.equal(im.accounts.length, 8)
    const { checkProductUi } = await import('./check-superagent-ui.mjs')
    await checkProductUi(ctx)
  }
  if (process.argv.includes('--check-upgrade')) {
    const { instanceId } = binding
    const call = (endpoint, payload = {}) => ctx.superagentProduct.dispatch(endpoint, { instanceId, ...payload })
    await call('send', { commandId: 'wait-for-device', text: 'Wait for a remote device.', target: 'remote-only' })
    let waiting
    for (let attempt = 0; attempt < 200; attempt++) {
      waiting = (await call('history')).works.find(work => work.brief.goal === 'Check the remote fixture.')
      if (waiting?.executionSelection?.status === 'waiting') break
      await sleep(50)
    }
    assert.equal(waiting?.executionSelection?.status, 'waiting')
    await call('work-stop', { commandId: 'stop-before-upgrade', workItemId: waiting.control.workItemId,
      ticketId: waiting.control.ticketId, expectedTicketVersion: waiting.control.ticketVersion, reason: 'Keep this work stopped after upgrading.' })
    assert.equal((await call('schedule-source-set', { commandId: 'disable-schedule-before-upgrade', enabled: false })).enabled, false)
    let effects
    for (let attempt = 0; attempt < 200; attempt++) {
      effects = (await call('product-status')).effects
      if (!effects.pending && !effects.running) break
      await sleep(50)
    }
    assert.equal(effects.pending + effects.running + effects.unknown, 0, JSON.stringify(effects))
    const before = await call('history')
    assert.equal(before.works.find(work => work.brief.workItemId === waiting.brief.workItemId).control.stop.state, 'stopped')
    const roles = await call('settings', { limit: 1 })
    await application.ctx.fiber.dispose()
    application = undefined
    const backupRoot = join(sandbox, 'backups')
    const saved = await backupBeforeProfileChange({ home, backupRoot, version: 'profile-upgrade-fixture', assertProfile: () => assertLocalBackupProfile(home) })
    assert.ok(saved?.sessions.sessionCount >= 3)
    assert.ok(saved?.business.recordCount > 0)
    assert.equal(saved.restorable, true, JSON.stringify(saved.blockers))
    await restoreProductBackup({ home, backupRoot, backupId: saved.id })
    application = await boot()
    const restored = application.ctx.superagentProduct
    assert.deepEqual(await restored.dispatch('open'), binding)
    const after = await restored.dispatch('history', { instanceId })
    assert.deepEqual(after.works.map(work => [work.brief.workItemId, work.status]), before.works.map(work => [work.brief.workItemId, work.status]))
    assert.deepEqual(after.messages.map(message => message.id), before.messages.map(message => message.id))
    assert.equal(after.works.find(work => work.brief.workItemId === waiting.brief.workItemId).control.stop.state, 'stopped')
    assert.equal((await restored.dispatch('schedule-source-read', { instanceId })).enabled, false)
    assert.deepEqual((await restored.dispatch('settings', { instanceId, limit: 1 })).roles, roles.roles)
    assert.ok(await completeProductRestore({ home }))
    log('Verified product backup, restore and public profile restart with the original work history, stop and schedule authorization.')
  }
  const profileContext = application.ctx
  const unavailableInstance = 'profile-without-work-directory'
  const unavailableHost = await createProductHost(profileContext, { databasePath: join(sandbox, 'without-work-directory.sqlite'),
    instanceId: unavailableInstance, actorId: 'profile-check', main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  try {
    const before = await unavailableHost.dispatch('main-conversations', { instanceId: unavailableInstance })
    const nativeBefore = (await profileContext.sessionPersistence.list()).map(session => String(session.header.id)).sort()
    await assert.rejects(unavailableHost.dispatch('main-conversation-create', { instanceId: unavailableInstance }), {
      code: 'MAIN_SESSION_UNAVAILABLE', message: /authorized work directory/u,
    })
    assert.deepEqual(await unavailableHost.dispatch('main-conversations', { instanceId: unavailableInstance }), before,
      'unavailable creation leaves the product Main index unchanged')
    assert.deepEqual((await profileContext.sessionPersistence.list()).map(session => String(session.header.id)).sort(), nativeBefore,
      'unavailable creation leaves native DSH Session persistence unchanged')
  } finally { await unavailableHost.close() }
  const noPersistenceContext = new Proxy(profileContext, { get(target, property, receiver) {
    if (property === 'get') return name => name === 'sessionPersistence' ? undefined : target.get(name)
    const value = Reflect.get(target, property, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  } })
  const persistenceInstance = 'profile-without-session-persistence'
  const persistenceState = join(home, 'without-session-persistence-state')
  mkdirSync(persistenceState, { recursive: true })
  const persistenceHost = await createProductHost(noPersistenceContext, { databasePath: join(persistenceState, 'state.sqlite'),
    instanceId: persistenceInstance, actorId: 'profile-check', workspaceRoot: workspace,
    main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  try {
    const before = await persistenceHost.dispatch('main-conversations', { instanceId: persistenceInstance })
    const nativeBefore = (await profileContext.sessionPersistence.list()).map(session => String(session.header.id)).sort()
    await assert.rejects(persistenceHost.dispatch('main-conversation-create', { instanceId: persistenceInstance }), {
      code: 'PERSISTENCE_REQUIRED', message: 'Native Session persistence is unavailable.',
    })
    assert.deepEqual(await persistenceHost.dispatch('main-conversations', { instanceId: persistenceInstance }), before,
      'missing native persistence leaves the product Main index unchanged')
    assert.deepEqual((await profileContext.sessionPersistence.list()).map(session => String(session.header.id)).sort(), nativeBefore,
      'missing native persistence leaves DSH Session persistence unchanged')
  } finally { await persistenceHost.close() }
  const { instanceId } = binding
  const adoptionHost = application.ctx.superagentProduct
  const adoptionOwner = await adoptionHost.dispatch('main-conversation-create', { instanceId })
  const sessionVersion = (await profileContext.sessionPersistence.stat(binding.mainSessionId)).header.version
  const seedAdoptionSession = async (id, meta) => {
    const handle = await profileContext.sessionPersistence.create({ id, version: sessionVersion, createdAt: Date.now(), isSeeded: false, ...meta })
    try {
      await handle.append([
        { type: 'user/message', seq: 0, time: 1, surfaceOp: 'append', data: { id: `${id}-message`, role: 'user',
          content: [{ type: 'text', text: 'Keep this original conversation.' }], source: { kind: 'user' } } },
        { type: 'session/title', seq: 1, time: 2, data: { title: id, messageSeqs: [], source: { kind: 'user' } } },
      ])
      await handle.flush()
    } finally { await handle.close() }
  }
  const adoptionCases = [
    ['profile-adopt-ordinary', { cwd: workspace }],
    ['profile-adopt-canonical', { cwd: workspace + '/.' }],
    ['profile-adopt-outside', { cwd: sandbox }],
    ['profile-adopt-unknown', {}],
    ['profile-adopt-child', { cwd: workspace, parentSession: binding.mainSessionId }],
    ['profile-adopt-origin', { cwd: workspace, origin: 'subagent' }],
    ['profile-adopt-side', { cwd: workspace, origin: 'side', parentSession: binding.mainSessionId }],
    ['profile-adopt-rewind', { cwd: workspace, origin: 'rewind', parentSession: binding.mainSessionId }],
    ['profile-adopt-depth', { cwd: workspace, delegationDepth: 1 }],
    [adoptionOwner.binding.routerSessionId, { cwd: workspace }],
  ]
  for (const [id, meta] of adoptionCases) await seedAdoptionSession(id, meta)
  const snapshotSession = async (context, id) => {
    const handle = await context.sessionPersistence.open(id, 'read')
    try { return { header: handle.header, events: (await handle.read()).events } }
    finally { await handle.close() }
  }
  const originalSessions = new Map()
  for (const [id] of adoptionCases) originalSessions.set(id, await snapshotSession(profileContext, id))
  const eligibleIds = adoptionCases.slice(0, 2).map(([id]) => id)
  const excludedIds = [...adoptionCases.slice(2).map(([id]) => id),
    ...observations.items.filter(item => item.role === 'worker').map(item => item.sessionId).filter(Boolean)]
  const nativeAdoptionList = context => context.typertGateway.invoke({ namespace: 'session', method: 'list',
    args: { _request: {} }, peer: context.connection.browserPeer })
  const nativeDiscovered = await nativeAdoptionList(profileContext)
  const discovered = await adoptionHost.dispatch('main-sessions', { instanceId })
  const checkDiscoveredSessions = async host => {
    const { items } = await host.dispatch('main-sessions', { instanceId })
    // A delegated result can advance the original Main while the adoption checks are running.
    const latest = items.find(item => item.mainId === binding.mainId)
    const expected = discovered.items.map(item => {
      if (item.mainId !== binding.mainId) return item
      assert.ok(latest?.updatedAt >= item.updatedAt)
      return { ...item, updatedAt: latest.updatedAt }
    })
    expected.sort((a, b) => b.updatedAt - a.updatedAt
      || (a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0))
    assert.deepEqual(items, expected)
  }
  const adoptedBindings = new Map()
  for (const id of eligibleIds) {
    assert.equal(discovered.items.filter(item => item.sessionId === id).length, 1)
    assert.equal(nativeDiscovered.items.filter(item => item.sessionId === id).length, 1)
    const adopted = await adoptionHost.dispatch('main-session-adopt', { instanceId, sessionId: id })
    assert.equal(adopted.mainSessionId, id)
    assert.ok(adopted.routerSessionId)
    assert.notEqual(adopted.routerSessionId, id)
    adoptedBindings.set(id, adopted)
    const reader = await profileContext.typertGateway.invoke({ namespace: 'session', method: 'events',
      args: { request: { address: { kind: 'session', sessionId: id } } }, peer: profileContext.connection.browserPeer })
    assert.equal(reader.records.find(record => record.event?.data?.id === `${id}-message`)?.event.data.content[0].text,
      'Keep this original conversation.')
  }
  for (const id of excludedIds) {
    assert.ok(!discovered.items.some(item => item.sessionId === id), id)
    assert.ok(!nativeDiscovered.items.some(item => item.sessionId === id), id)
    await assert.rejects(adoptionHost.dispatch('main-session-adopt', { instanceId, sessionId: id }), { code: 'SOURCE_NOT_AUTHORIZED' })
    await assert.rejects(profileContext.typertGateway.invoke({ namespace: 'session', method: 'prompt', peer: profileContext.connection.browserPeer,
      args: { request: { sessionId: id, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: 'Forbidden input.' }] } } }))
  }
  await checkDiscoveredSessions(adoptionHost)
  for (const [id, snapshot] of originalSessions) assert.deepEqual(await snapshotSession(profileContext, id), snapshot)
  const restartProfile = async () => {
    await application.ctx.fiber.dispose()
    application = undefined
    application = await boot()
    return application.ctx
  }
  await checkAdoptedTurns(application.ctx, sandbox, restartProfile)
  const restartedAdoptionHost = application.ctx.superagentProduct
  assert.deepEqual((await nativeAdoptionList(application.ctx)).items.map(item => item.sessionId).sort(),
    nativeDiscovered.items.map(item => item.sessionId).sort())
  await checkDiscoveredSessions(restartedAdoptionHost)
  for (const [id, adopted] of adoptedBindings) {
    assert.deepEqual(await restartedAdoptionHost.dispatch('main-session-adopt', { instanceId, sessionId: id }), adopted)
  }
  for (const [id, snapshot] of originalSessions) assert.deepEqual(await snapshotSession(application.ctx, id), snapshot)
  log('Verified in-place ordinary Session adoption, internal and ambiguous Session exclusion, unchanged DSH events and stable identities after profile restart.')
  console.log(JSON.stringify({ profile: SUPERAGENT_PROFILE, services, messages: history.messages.filter(message => !message.id.startsWith('reply:main-update:')).length,
    localWorkStatus: history.works.every(work => work.status === 'success') ? 'success' : 'failed', localWorkItems: history.works.length,
    observationItems: observations.items.length, observationHistoryEvents: observationHistory.events.length, observationWriteRejected: true,
    nativeSessionAccessDenied: true, nativeSessionExportDenied: true, nativeSessionReferenceDenied: true,
    nativeSessionImportDenied: true, nativeSessionMarkdownDenied: true,
    adoptedExistingSessions: adoptedBindings.size, sessionAdoptionRestartVerified: true,
    ...(checkClassic ? { classicMainConverged: true } : {}) }))
} finally {
  try { await application?.shutdown?.shutdown?.(0) } catch {}
  rmSync(sandbox, { recursive: true, force: true })
  console.log = log
}
