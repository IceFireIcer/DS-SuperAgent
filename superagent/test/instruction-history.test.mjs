import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine } from '../dist/index.js'
import {
  compareInstructions, instructionBytes, instructionHistory, instructionProblem, renderRoleInstructions,
} from '../dist/instruction-history.js'
import { SqliteStorage } from '../dist/storage.js'

test('each role accepts defaults and reports exactly the missing variables in custom instructions', () => {
  for (const role of ['Main', 'Router', 'Worker']) {
    assert.equal(instructionProblem(role, ''), undefined)
    assert.equal(instructionProblem(role, '  \n'), undefined)
    assert.equal(instructionProblem(role, '{{goal}} under {{constraints}} with {{evidence}}'), undefined)
  }
  assert.equal(instructionProblem('main', 'Use short paragraphs. Example {"item":{"id":1}}'), undefined)
  assert.equal(instructionProblem('router', 'Plan {{goal}}'), undefined)
  assert.equal(instructionProblem('worker', '{{goal}} under {{constraints}}'), undefined)
  assert.match(instructionProblem('Router', '{{evidence}}'), /\{\{goal\}\}/u)
  assert.match(instructionProblem('Worker', 'Answer briefly.'), /\{\{goal\}\} and \{\{constraints\}\}/u)
  assert.equal(instructionProblem('worker', '{{constraints}}'), 'The {{goal}} placeholder is missing.')
  assert.equal(instructionProblem('worker', '{{goal}}'), 'The {{constraints}} placeholder is missing.')
})

test('instruction validation uses UTF-8 bytes and rejects malformed or unknown variables', () => {
  const exact = '😀'.repeat(4096)
  assert.equal(instructionBytes(exact), 16_384)
  assert.equal(instructionProblem('main', exact), undefined)
  assert.match(instructionProblem('main', `${exact}a`), /16,384 UTF-8 bytes/u)
  for (const invalid of ['{{}}', '{{goal}', '{{goal', '{{permissions}}', '{{ goal }}', '{{goal}} {{evidence', '{{{goal}}}']) {
    assert.match(instructionProblem('main', invalid), /placeholders/u)
  }
})

test('preview and runtime render each variable once and keep turn input literal', () => {
  const input = 'Review $& {{evidence}} and {{goal}}.\nKeep <draft>.'
  const template = '{{goal}}\nCheck {{constraints}} using {{evidence}}.\n{{goal}}'
  assert.equal(renderRoleInstructions(template, input),
    `${input}\nCheck current Ticket constraints using the supplied evidence cards.\n${input}`)
  assert.equal(renderRoleInstructions('', input), '')
  assert.equal(renderRoleInstructions('Summarize briefly.', input), 'Summarize briefly.')
})

test('version comparison preserves Unicode and handles additions, removals and identical templates', () => {
  assert.deepEqual(compareInstructions('A😀B', 'A😁B'), { prefix: 'A', removed: '😀', added: '😁', suffix: 'B' })
  assert.deepEqual(compareInstructions('A\nB', 'A\nnew\nB'), { prefix: 'A\n', removed: '', added: 'new\n', suffix: 'B' })
  assert.deepEqual(compareInstructions('Draft', ''), { prefix: '', removed: 'Draft', added: '', suffix: '' })
  assert.deepEqual(compareInstructions('Same', 'Same'), { prefix: 'Same', removed: '', added: '', suffix: '' })
})

test('history selects only the requested role through the editor revision, including older profiles without Main', () => {
  const history = [
    { revision: 2, updatedAt: 20, roles: { worker: { instructions: 'Worker v2' } } },
    { revision: 4, updatedAt: 40, roles: { main: { instructions: 'Newer draft' } } },
    { revision: 3, updatedAt: 30, roles: { main: { instructions: '', skills: ['office'] }, worker: { instructions: 'Worker v3' } } },
  ]
  assert.deepEqual(instructionHistory(history, 'main', 3), [{ revision: 3, updatedAt: 30, instructions: '' }])
  assert.deepEqual(instructionHistory(history, 'worker', 3).map(item => item.instructions), ['Worker v3', 'Worker v2'])
  assert.deepEqual(history.map(item => item.revision), [2, 4, 3])
})

test('restoring saved instructions creates a new revision and invalid or stale edits preserve the last valid configuration', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-instruction-history-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  const source = { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] }
  const engine = new Engine(storage, 'personal', source)
  t.after(async () => {
    await engine.shutdown()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })
  const initial = await engine.getRoleConfig()
  const save = (commandId, base, instructions) => engine.updateRoleConfig({ commandId, expectedRevision: base.revision,
    roles: { ...base.roles, worker: { ...base.roles.worker, instructions } } })
  const original = await save('original', initial, 'Draft {{goal}} under {{constraints}}.')
  const next = structuredClone(original)
  next.roles.worker.model = { provider: 'mock', model: 'updated' }
  next.roles.worker.skills = ['office']
  next.roles.router.instructions = 'Plan {{goal}}.'
  const updated = await save('update', next, 'Check {{goal}} under {{constraints}} with {{evidence}}.')
  const versions = instructionHistory(await engine.getRoleConfigHistory(), 'worker', updated.revision)
  assert.deepEqual(versions.map(entry => entry.revision), [3, 2, 1])
  assert.equal(versions[2].instructions, initial.roles.worker.instructions)
  await assert.rejects(save('invalid', updated, '{{goal}} {{constraints}} {{broken'), { code: 'INVALID_CONFIG' })
  await assert.rejects(save('stale', original, ''), { code: 'CONFIG_REVISION_CONFLICT' })
  assert.deepEqual(await engine.getRoleConfig(), updated)
  const restored = await save('restore', updated, versions[1].instructions)
  assert.deepEqual(restored.roles.worker, { ...updated.roles.worker, instructions: original.roles.worker.instructions })
  assert.deepEqual(restored.roles.router, updated.roles.router)
  assert.deepEqual(await save('restore', updated, versions[1].instructions), restored)
  const reset = await save('default', restored, '')
  assert.deepEqual(reset.roles.worker, { ...updated.roles.worker, instructions: '' })
  const history = await engine.getRoleConfigHistory()
  assert.deepEqual(history.slice(0, 4), [reset, restored, updated, original])
  assert.deepEqual(history[4], { ...initial, updatedAt: original.updatedAt })
  assert.deepEqual(await engine.getRecentRoleConfigUses(), [])
})
