import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMainInput, mainInputKey } from '../src/client/main-inputs.js'

const target = { text: 'Review', target: 'local-only', environmentId: 'desk' }

function fixture(context, call, instanceId = 'personal', conversationId = 'main') {
  const key = mainInputKey(null, instanceId, conversationId, { mainId: 'logical' })
  const input = createMainInput({ key, instanceId, conversationId, call, onAccepted() {}, onRevoked: () => false })
  context.after(() => input.dispose())
  input.update({ draft: { text: target.text } })
  return input
}

test('different files with the same name progress independently, retry once and submit in selection order', async context => {
  const first = Promise.withResolvers()
  const ready = Promise.withResolvers()
  const uploads = []
  const sends = []
  const input = fixture(context, async (endpoint, request) => {
    if (endpoint === 'send') {
      sends.push(request)
      if (sends.length === 1) throw Object.assign(new Error('Correct the message'), { code: 'INVALID_INPUT' })
      return { ...request, messageId: 'accepted', status: 'queued' }
    }
    assert.equal(endpoint, 'attachment-upload')
    uploads.push(request)
    const content = atob(request.data)
    if (content === 'first') await first.promise
    if (content === 'second' && uploads.filter(item => item.data === request.data).length === 1) {
      throw new Error('Lost upload response')
    }
    return { id: content, name: request.name, bytes: content.length, environmentId: request.environmentId }
  })
  const rows = () => input.getSnapshot().attachments
  const phases = () => rows().map(item => item.phase)
  const unsubscribe = input.subscribe(() => {
    if (phases().join() === 'uploading,failed,ready') ready.resolve()
  })
  const adding = input.addFiles(['first', 'second', 'third'].map(text => new File([text], 'same.txt')), 'desk')
  assert.deepEqual(phases(), ['reading', 'reading', 'reading'])
  await ready.promise
  unsubscribe()
  assert.equal(input.getSnapshot().uploading, true)
  assert.match(rows()[1].error, /Lost upload response/u)
  await assert.rejects(input.send(target), /Wait for the current action/u)
  const failed = rows()[1]
  await input.retryAttachment(failed, 'other')
  assert.equal(rows()[1], failed)
  await Promise.all([input.retryAttachment(failed, 'desk'), input.retryAttachment(failed, 'desk')])
  assert.deepEqual(phases(), ['uploading', 'ready', 'ready'])
  assert.equal(input.getSnapshot().uploading, true)
  first.resolve()
  await adding
  assert.equal(uploads.length, 4)
  assert.equal(new Set(uploads.map(item => item.commandId)).size, 3)
  assert.deepEqual(uploads.at(-1), uploads.find(item => atob(item.data) === 'second'))
  assert.ok(rows().every(item => !Object.hasOwn(item, 'file')))
  await assert.rejects(input.send({ ...target, environmentId: 'other' }), /same\.txt/u)
  await assert.rejects(input.send({ ...target, attachments: ['third'] }), /attached files have changed/u)
  assert.equal(sends.length, 0)
  await assert.rejects(input.send(target), /Correct the message/u)
  assert.equal(input.pendingRequest(), null)
  assert.equal(input.getSnapshot().draft.text, target.text)
  assert.deepEqual(phases(), ['ready', 'ready', 'ready'])
  input.update({ draft: { text: 'Revised' } })
  await input.send({ ...target, text: 'Revised' })
  assert.deepEqual(sends[1].attachments, ['first', 'second', 'third'])
  assert.notEqual(sends[0].commandId, sends[1].commandId)
  assert.equal(uploads.length, 4)
  assert.equal(rows().length, 0)
})

test('an unavailable attachment stays on its own row and removal handles a lost revoke response', async context => {
  const calls = []
  const input = fixture(context, async (endpoint, request) => {
    calls.push([endpoint, request])
    if (endpoint === 'attachment-upload') return { id: request.name, name: request.name, bytes: 1,
      environmentId: request.name === 'wrong.txt' ? 'wrong' : request.environmentId }
    if (calls.length === 3) throw new Error('Revoke failed')
    if (calls.length === 4) return { state: 'revoked', id: 'other' }
    return { state: 'revoked', id: request.id }
  })
  const rows = () => input.getSnapshot().attachments
  await input.addFiles([new File(['1'], 'wrong.txt'), new File([], 'empty.txt'), new File(['3'], 'keep.txt')], 'desk')
  assert.match(rows()[0].error, /wrong\.txt/u)
  assert.match(rows()[1].error, /nonempty/u)
  await assert.rejects(input.send(target), /wrong\.txt/u)
  await input.removeAttachment(rows()[0])
  await input.removeAttachment(rows()[0])
  assert.equal(calls.length, 2)
  await input.removeAttachment(rows()[0])
  assert.match(rows()[0].error, /Revoke failed/u)
  await assert.rejects(input.send(target), /Revoke failed/u)
  await input.retryAttachment(rows()[0], 'desk')
  assert.match(rows()[0].error, /Awaiting confirmation/u)
  await input.retryAttachment(rows()[0], 'desk')
  assert.deepEqual(calls.slice(2), Array(3).fill(['attachment-revoke', { instanceId: 'personal', id: 'keep.txt' }]))
  assert.equal(rows().length, 0)
})

test('identical files selected together keep independent retry commands', async context => {
  const commands = []
  const input = fixture(context, async (endpoint, request) => {
    assert.equal(endpoint, 'attachment-upload')
    commands.push(request.commandId)
    if (commands.length <= 2) throw new Error('No upload receipt')
    return { id: request.commandId, name: request.name, bytes: 1, environmentId: request.environmentId, state: 'active' }
  })
  const file = new File(['1'], 'duplicate.txt')
  await input.addFiles([file, file], 'desk')
  const [first, second] = input.getSnapshot().attachments
  assert.notEqual(commands[0], commands[1])
  await input.retryAttachment(second, 'desk')
  assert.equal(input.getSnapshot().attachments[0], first)
  await input.retryAttachment(first, 'desk')
  const ids = input.getSnapshot().attachments.map(item => item.id)
  assert.deepEqual(ids, [commands[3], commands[2]])
  assert.deepEqual(new Set(ids), new Set(commands.slice(0, 2)))
})

test('a delayed file read cannot upload after the original input is released or leak into another instance', async context => {
  const reading = Promise.withResolvers()
  const calls = []
  const original = fixture(context, async (...args) => { calls.push(args) })
  const current = fixture(context, async (...args) => { calls.push(args) }, 'other')
  const adding = original.addFiles([{ name: 'note.txt', size: 1, arrayBuffer: () => reading.promise }], 'desk')
  assert.notEqual(original.key, current.key)
  original.dispose()
  reading.resolve(new Uint8Array([1]).buffer)
  await adding
  assert.deepEqual(calls, [])
  assert.deepEqual(current.getSnapshot().attachments, [])
})

test('nested receipt identity must match before clearing the submitted draft, files or one-time location', async context => {
  const attempts = []
  let conflict
  const input = fixture(context, async (endpoint, request) => {
    if (endpoint === 'send') {
      attempts.push(request)
      throw Object.assign(new Error('Lost reply'), { code: 'COMMIT_UNKNOWN' })
    }
    assert.equal(endpoint, 'history')
    return { ...request, receipt: { ...request, messageId: 'accepted', status: 'queued', ...conflict } }
  })
  const original = { id: 'original', name: 'original.txt', environmentId: 'desk' }
  input.update({ attachments: [original], directoryOverride: { id: 'desk' } })
  await assert.rejects(input.send(target), /Lost reply/u)
  for (conflict of [{ commandId: 'other' }, { instanceId: 'other' }, { conversationId: 'other' }]) {
    await input.reconcile([])
    assert.equal(input.pendingRequest().request.commandId, attempts[0].commandId)
    assert.equal(input.getSnapshot().draft.text, target.text)
    assert.equal(input.getSnapshot().attachments[0], original)
    assert.equal(input.getSnapshot().directoryOverride.id, 'desk')
  }
  conflict = {}
  input.update({ draft: { text: target.text }, directoryOverride: { id: 'next' } })
  input.selection.remember([2, 4, 'backward'])
  await input.reconcile([])
  assert.equal(input.pendingRequest(), null)
  assert.equal(input.getSnapshot().lastAccepted.commandId, attempts[0].commandId)
  assert.deepEqual(input.getSnapshot().attachments, [])
  assert.equal(input.getSnapshot().draft.text, target.text)
  assert.deepEqual(input.selection.current, [2, 4, 'backward'])
  assert.equal(input.getSnapshot().directoryOverride.id, 'next')
  assert.equal(attempts.length, 1)
})
