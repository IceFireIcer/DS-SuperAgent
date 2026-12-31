import { fork } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NativeSessions, NativeWorkerNode, RemoteDevice } from '../../dist/index.js'
import { SqliteStorage } from '../../dist/storage.js'
import { nativeContext, textResponse, toolResponse } from '../../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from '../input-support.mjs'
import { integrationBudget } from '../integration-budget.mjs'

// The Host has no shared runtime, Session log, or model adapter with either child.
async function serve({ directory, environmentId, instanceId, actorId, capacity = 1, gate, scenario, observe }) {
  const root = join(directory, environmentId)
  const deviceId = 'device-' + environmentId
  const permissions = ['read', 'write', 'search', ...(scenario === 'joint' ? ['command'] : [])]
  await mkdir(root)
  await writeFile(join(root, 'input.txt'), 'input for ' + environmentId)
  const device = await RemoteDevice.open({ deviceId, root, statePath: join(directory, environmentId + '-device.json'),
    grants: [{ instanceId, environmentId, allowedActorIds: [actorId], permissions }],
    ...(scenario === 'joint' ? { jobsPath: join(directory, environmentId + '-jobs'), commands: {
      inspect: { argv: [process.execPath, '-e', "require('node:fs').readFileSync('input.txt','utf8')"], timeoutMs: 5000 },
      integration: { argv: [process.execPath, '-e',
        "const fs=require('node:fs');process.exit(fs.readFileSync('alpha.txt','utf8')==='A2'&&fs.readFileSync('beta.txt','utf8')==='B1'?0:1)"],
      timeoutMs: 5000 },
    } } : {}) })
  const endpoint = await device.start()
  const ledger = await SqliteStorage.open(join(directory, environmentId + '-worker.sqlite'))
  let sequence = 0
  let gateUsed = false
  let gateReleased = false
  let releaseGate
  const turns = new Map()
  // All joint checks need the same device-wide command resource. Let one branch finish its write and check first.
  let commandReady = Promise.resolve()
  const completedChecks = new Map()
  const observers = new Map()
  let observed = 0
  const observeRuntime = runtime => {
    const adapter = { status: () => runtime.status(), close: () => runtime.close() }
    for (const operation of ['start', 'poll', 'reply', 'stop']) adapter[operation] = async request => {
      const result = await runtime[operation](request)
      const { runId, assignmentId, generation, pid, physicalSessionId, state, startedAt, endedAt, hostEpoch } = result
      const id = ++observed
      await new Promise(resolve => {
        observers.set(id, resolve)
        process.send({ kind: 'observed', id, entry: { operation, runId, assignmentId, generation, pid, physicalSessionId, state,
          event: result.event?.kind, tool: result.event?.name, startedAt, endedAt, hostEpoch } })
      })
      return result
    }
    return adapter
  }
  const waitForRelease = signal => new Promise((resolve, reject) => {
    if (gateReleased) return resolve()
    const abort = () => { signal.removeEventListener('abort', abort); releaseGate = undefined; reject(signal.reason) }
    releaseGate = () => { signal.removeEventListener('abort', abort); releaseGate = undefined; resolve() }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
  const native = await nativeContext(join(directory, environmentId + '-sessions'), async function* (request) {
    const completed = completedToolCount(request)
    const index = ++sequence
    const text = lastUserText(request)
    const texts = request.messages.filter(message => message.role === 'user')
      .flatMap(message => message.content.filter(block => block.type === 'text').map(block => block.text))
    process.send({ kind: 'model', entry: { pid: process.pid, model: request.model, index, sessionId: request.sessionId,
      text, texts, tools: request.tools.map(tool => tool.name),
      errors: request.messages.filter(row => row.role === 'tool' && row.isError).slice(-1)
        .flatMap(row => JSON.stringify(row.content).match(/[A-Z_]{5,}/gu) ?? []) } })
    if (!gateUsed && (gate === 'first-model' || gate === 'before-write' && completed === 1 || gate === 'after-write' && completed === 2)) {
      gateUsed = true
      process.send({ kind: 'gated', index, sessionId: request.sessionId, pid: process.pid })
      await waitForRelease(request.signal)
    }
    let calls = scenario === 'handoff-target' ? [
      ['read_file', { path: 'output.txt' }],
      ['write_file', { path: 'final.txt', text: 'handoff result' }],
      ['read_file', { path: 'final.txt' }],
      ['report_ready', { result: 'Handoff complete.', evidence: 'Verified final.txt after reading output.txt.', artifacts: 'final.txt' }],
    ] : [
      ['read_file', { path: 'input.txt' }],
      ['write_file', { path: 'output.txt', text: 'worker result' }],
      ['read_file', { path: 'output.txt' }],
      ['report_ready', { result: 'Worker result is ready.', evidence: 'Read output.txt and verified worker result.', artifacts: 'output.txt' }],
    ]
    if (scenario === 'handoff-source') calls = calls.slice(0, 3)
    let step = completed
    if (scenario === 'interaction' || scenario === 'joint') {
      const allText = texts.join('\n')
      const answered = texts.includes('Short')
      const revised = allText.includes('CC use A2')
      const key = request.sessionId + ':' + (answered ? 'answer' : revised ? 'revision' : 'initial')
      step = turns.get(key) ?? 0
      turns.set(key, step + 1)
      const question = allText.includes('CC ask edition') && !answered
      const ref = revised || allText.includes('CC independent alpha') || allText.includes('CC joint alpha') ? 'alpha'
        : allText.includes('CC independent beta') || allText.includes('CC joint beta') ? 'beta'
          : answered ? 'question' : allText.includes('CC stopped') ? 'stopped' : 'correction'
      const path = ref + '.txt'
      const result = ref === 'alpha' ? allText.includes('CC use A2') ? 'A2' : 'A1'
        : ref === 'beta' ? 'B1' : ref === 'question' ? 'approved Short'
          : allText.includes('CC corrected input') ? 'corrected result' : 'original result'
      calls = question ? [['ask_human', { question: 'Choose the edition.', options: 'Short\nLong', freeText: 'false' }]] : [
        ['read_file', { path: 'input.txt' }],
        ['write_file', { path, text: result }],
        ['read_file', { path }],
        ['report_ready', { result: result + ' ready', evidence: 'Read the written ' + path + '.', artifacts: path }],
        ['report_ready', { result: result + ' ready', evidence: 'Read the written ' + path + '.', artifacts: path }],
      ]
      if (scenario === 'joint') {
        if (!step) {
          const previous = commandReady
          commandReady = new Promise(resolve => completedChecks.set(key, resolve))
          await previous
        }
        if (allText.includes('CC joint join')) calls = [
          ['read_file', { path: 'input.txt' }],
          ['report_ready', { result: 'Combination ready', evidence: 'Checked input.', artifacts: 'input.txt' }],
        ]
        calls.splice(calls.findIndex(([name]) => name === 'report_ready'), 0, ['run_command', { name: 'inspect' }])
        if (step === calls.length) {
          completedChecks.get(key)?.()
          completedChecks.delete(key)
        }
      }
    }
    const usage = { inputTokens: 11, outputTokens: 7, totalTokens: 18 }
    if (calls[step]) {
      const [name, args] = calls[step]
      process.send({ kind: 'tool', entry: { pid: process.pid, sessionId: request.sessionId, index, name, args } })
      for (const chunk of toolResponse(name, args, 'node-' + index)) {
        if (chunk.type === 'finish') yield { type: 'usage', usage }
        yield chunk
      }
    } else yield* textResponse('Worker result recorded.', usage)
  })
  const sessions = new NativeSessions(native, { worker: { provider: 'mock', model: 'worker' }, router: { provider: 'mock', model: 'router' } })
  process.on('message', async message => {
    try {
      if (message.kind === 'ack') {
        observers.get(message.id)?.()
        observers.delete(message.id)
      } else if (message === 'release') {
        gateReleased = true
        releaseGate?.()
      } else if (message === 'enable') {
        const { pairingId } = device.listPairings().find(pairing => !pairing.revokedAt)
        const identity = device.workerIdentity(pairingId, actorId)
        const runtime = new NativeWorkerNode(sessions, ledger, identity, { capacity })
        device.enableWorker({ instanceId, environmentId, pairingId, actorId, runtime: observe ? observeRuntime(runtime) : runtime })
        process.send({ kind: 'enabled' })
      } else if (message === 'close') {
        await device.close()
        await sessions.close()
        await native.fiber.dispose()
        await ledger.close()
        process.disconnect()
      }
    } catch (error) {
      process.send({ kind: 'failed', code: error.code ?? error.name })
      process.exitCode = 1
      process.disconnect()
    }
  })
  process.send({ kind: 'ready', environmentId, root, deviceId, permissions, endpoint, pid: process.pid,
    pairingCode: device.pairingCode, expectedDeviceKey: device.deviceKeyFingerprint })
}

if (process.argv[2] === 'serve-worker-device' && process.send) {
  await serve(JSON.parse(process.argv[3]))
}

export async function openWorkerDevice(t, options) {
  const child = fork(new URL(import.meta.url), ['serve-worker-device', JSON.stringify(options)], {
    execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const modelRequests = []
  const toolRequests = []
  const gates = []
  const snapshots = []
  let peer
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)))
  t.after(async () => {
    if (child.connected) child.send('close')
    const timer = setTimeout(() => child.kill('SIGKILL'), integrationBudget(5000))
    try {
      const code = await exited
      if (code !== 0) throw new Error('The Worker device process did not shut down cleanly.')
    } finally { clearTimeout(timer) }
  })
  child.on('message', message => {
    if (message.kind === 'observed') {
      snapshots.push(message.entry)
      try { peer.onSnapshot?.(message.entry) }
      finally { child.send({ kind: 'ack', id: message.id }) }
    }
    if (message.kind === 'model') modelRequests.push(message.entry)
    if (message.kind === 'tool') toolRequests.push(message.entry)
    if (message.kind === 'gated') gates.push({ index: message.index, sessionId: message.sessionId, pid: message.pid })
  })
  const receive = kind => new Promise((resolve, reject) => {
    const fail = error => { release(); reject(error) }
    const onExit = () => fail(new Error('Worker device exited before ' + kind))
    const onMessage = message => {
      if (message.kind === 'failed') return fail(new Error('Worker device failed: ' + message.code))
      if (message.kind === kind) { release(); resolve(message) }
    }
    const timer = setTimeout(() => fail(new Error('Worker device timed out before ' + kind)), integrationBudget(8000))
    const release = () => {
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('exit', onExit)
      child.off('error', fail)
    }
    child.on('message', onMessage)
    child.once('exit', onExit)
    child.once('error', fail)
  })
  const ready = await receive('ready')
  peer = { ...ready, modelRequests, toolRequests, gates, snapshots, release() { if (child.connected) child.send('release') }, async enable() {
    const enabled = receive('enabled')
    child.send('enable')
    await enabled
  } }
  return peer
}
