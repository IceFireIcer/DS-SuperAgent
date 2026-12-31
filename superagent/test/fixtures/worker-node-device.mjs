import { fork } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NativeSessions, NativeWorkerNode, RemoteDevice } from '../../dist/index.js'
import { SqliteStorage } from '../../dist/storage.js'
import { nativeContext, textResponse, toolResponse } from '../../dev/native-mock.mjs'
import { completedToolCount, lastUserText } from '../input-support.mjs'
import { integrationBudget } from '../integration-budget.mjs'

// The Host has no shared runtime, Session log, or model adapter with either child.
async function serve({ directory, environmentId, instanceId, actorId, capacity = 1 }) {
  const root = join(directory, environmentId)
  const deviceId = 'device-' + environmentId
  const permissions = ['read', 'write', 'search']
  await mkdir(root)
  await writeFile(join(root, 'input.txt'), 'input for ' + environmentId)
  const device = await RemoteDevice.open({ deviceId, root, statePath: join(directory, environmentId + '-device.json'),
    grants: [{ instanceId, environmentId, allowedActorIds: [actorId], permissions }] })
  const endpoint = await device.start()
  const ledger = await SqliteStorage.open(join(directory, environmentId + '-worker.sqlite'))
  let sequence = 0
  const native = await nativeContext(join(directory, environmentId + '-sessions'), function* (request) {
    const completed = completedToolCount(request)
    const index = ++sequence
    process.send({ kind: 'model', entry: { pid: process.pid, model: request.model, index, text: lastUserText(request),
      tools: request.tools.map(tool => tool.name) } })
    const calls = [
      ['read_file', { path: 'input.txt' }],
      ['write_file', { path: 'output.txt', text: 'worker result' }],
      ['read_file', { path: 'output.txt' }],
      ['report_ready', { result: 'Worker result is ready.', evidence: 'Read output.txt and verified worker result.', artifacts: 'output.txt' }],
    ]
    const usage = { inputTokens: 11, outputTokens: 7, totalTokens: 18 }
    if (calls[completed]) {
      const [name, args] = calls[completed]
      for (const chunk of toolResponse(name, args, 'node-' + index)) {
        if (chunk.type === 'finish') yield { type: 'usage', usage }
        yield chunk
      }
    } else yield* textResponse('Worker result recorded.', usage)
  })
  const sessions = new NativeSessions(native, { worker: { provider: 'mock', model: 'worker' }, router: { provider: 'mock', model: 'router' } })
  process.on('message', async message => {
    try {
      if (message === 'enable') {
        const { pairingId } = device.listPairings().find(pairing => !pairing.revokedAt)
        const identity = device.workerIdentity(pairingId, actorId)
        const runtime = new NativeWorkerNode(sessions, ledger, identity, { capacity })
        device.enableWorker({ instanceId, environmentId, pairingId, actorId, runtime })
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
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)))
  t.after(async () => {
    if (child.connected) child.send('close')
    const timer = setTimeout(() => child.kill('SIGKILL'), integrationBudget(5000))
    try {
      const code = await exited
      if (code !== 0) throw new Error('The Worker device process did not shut down cleanly.')
    } finally { clearTimeout(timer) }
  })
  child.on('message', message => { if (message.kind === 'model') modelRequests.push(message.entry) })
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
  return { ...ready, modelRequests, async enable() {
    const enabled = receive('enabled')
    child.send('enable')
    await enabled
  } }
}
