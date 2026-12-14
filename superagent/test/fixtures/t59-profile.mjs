import * as Profile from '../../dist/profile.js'
import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { nativeContext, textResponse } from '../../dev/native-mock.mjs'

const args = process.argv.slice(2)
const argument = name => args[args.indexOf(`--${name}`) + 1]
const home = argument('home')
const sessionsPath = argument('sessions')
if (!home || !sessionsPath) throw new Error('Pass isolated --home and --sessions directories.')
process.env.DSH_HOME = home
const workspacePath = join(home, 'workspace')
await mkdir(workspacePath, { recursive: true })
const workspace = await realpath(workspacePath)
let native
try {
  native = await nativeContext(sessionsPath, function* (request) {
    if (request.model !== 'main') throw new Error('Ordinary chat must call Main.')
    yield* textResponse('Hello from the independent Main.')
  })
  await native.plugin(LocalCredentials, { path: join(home, 'fixture-credentials.yaml'), watch: false })
  await native.plugin(Profile, {
    workspaceRoot: workspace,
    main: { provider: 'mock', model: 'main' },
    router: { provider: 'mock', model: 'router' },
    worker: { provider: 'mock', model: 'worker' },
  })
  const product = native.get('superagentProduct')
  const binding = await product.dispatch('open')
  const otherWindow = await product.dispatch('open')
  await product.dispatch('send', { instanceId: binding.instanceId, commandId: 'profile-message', text: 'Hello Main.' })
  const history = await product.dispatch('history', { instanceId: binding.instanceId })
  const latest = await product.dispatch('history', { instanceId: binding.instanceId, limit: 1 })
  const earlier = await product.dispatch('history', { instanceId: binding.instanceId, limit: 1, before: latest.cursor })
  const ordinaryId = 'profile-ordinary-session'
  if (!await native.sessionPersistence.stat(ordinaryId)) {
    const ordinary = await native.agents.create({ sessionId: ordinaryId, meta: { cwd: workspace },
      agentOptions: { provider: 'mock', model: 'main' } })
    try {
      ordinary.agent.followup({ id: 'profile-ordinary-input', role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: 'Before adoption.' }] })
      await ordinary.agent.whenIdle()
      if (!await native.sessions.flush(ordinary.agent.session)) throw new Error('The ordinary transcript was not persisted.')
    } finally { await ordinary.dispose() }
  }
  const adopted = await product.dispatch('main-session-adopt', { instanceId: binding.instanceId, sessionId: ordinaryId })
  const address = { instanceId: binding.instanceId, conversationId: adopted.conversationId }
  await product.dispatch('send', { ...address, commandId: 'profile-after-adoption', text: 'Continue the adopted Main.' })
  const adoptedLatest = await product.dispatch('history', { ...address, limit: 1 })
  const adoptedEarlier = await product.dispatch('history', { ...address, limit: 1, before: adoptedLatest.cursor })
  const adoptedHistory = await product.dispatch('history', { ...address, limit: 100 })
  let directionConflictDenied = false
  try { await product.dispatch('history', { instanceId: binding.instanceId, after: 0, before: 2 }) }
  catch (error) { directionConflictDenied = error.code === 'INVALID_INPUT' }
  const observations = await product.dispatch('observe-list', { instanceId: binding.instanceId, limit: 10 })
  let crossInstanceDenied = false
  try { await product.dispatch('history', { instanceId: 'another-private-scope' }) }
  catch (error) { crossInstanceDenied = error.code === 'SOURCE_NOT_AUTHORIZED' }
  let observationWriteDenied = false
  try { await product.dispatch('observe-read', { instanceId: binding.instanceId, observationId: 'guessed', text: 'write' }) }
  catch (error) { observationWriteDenied = error.code === 'INVALID_INPUT' }
  let unknownCommandDenied = false
  try { await product.dispatch('send-from-observation', { instanceId: binding.instanceId }) }
  catch (error) { unknownCommandDenied = error.code === 'UNAVAILABLE' }
  console.log(JSON.stringify({ mainId: binding.mainId, sameMain: otherWindow.mainId === binding.mainId,
    adopted: { mainId: adopted.mainId, routerSessionId: adopted.routerSessionId,
      messages: adoptedHistory.messages.map(({ id, role, text }) => ({ id, role, text })),
      pagedMessages: [...adoptedEarlier.messages, ...adoptedLatest.messages].map(({ id, role, text }) => ({ id, role, text })) },
    userMessages: history.messages.filter(message => message.role === 'user').length,
    mainMessages: history.messages.filter(message => message.role === 'main').length,
    latestRole: latest.messages[0]?.role, earlierRole: earlier.messages[0]?.role, directionConflictDenied,
    observationItems: observations.items.length, observationWriteDenied, unknownCommandDenied,
    legacyAdapter: native.get('botExecutionAdapter') !== undefined, crossInstanceDenied }))
} finally { await native?.fiber.dispose() }
