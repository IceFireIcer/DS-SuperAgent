import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { CoreError, Engine, NativeSessions } from '../dist/index.js'
import { CapabilityLifecycle } from '../dist/capability-lifecycle.js'
import { skillDiscoveryTools } from '../dist/skill-discovery.js'
import { SqliteStorage } from '../dist/storage.js'

const summary = { id: 'skill-invoice', version: 'version-a', name: 'Invoice audit', description: 'Check invoice totals.',
  whenToUse: 'When reconciling purchase orders.' }
const body = { instructions: 'Compare the subtotal. See references/check.md.', resources: {
  'references/check.md': 'Compare each line with its signed receipt.', 'scripts/verify.js': 'throw new Error("Never execute this script.")',
} }

function discover(library, revalidate = async () => {}, lifecycle) {
  const tools = skillDiscoveryTools({ query: 'Check the invoice.', library, revalidate, lifecycle })
  return async (name, args = {}, signal = new AbortController().signal) => {
    const tool = tools.find(item => item.name === name)
    assert.ok(tool, `Missing ${name}`)
    return JSON.parse(await tool.execute(args, signal))
  }
}

test('phase changes and compaction invalidate resource pages, including a read in flight', async () => {
  const lifecycle = new CapabilityLifecycle({ phase: 'research', budgetTokens: 100 })
  let interrupt = false
  const library = { list: async () => [summary], read: async () => {
    if (interrupt) lifecycle.rebuild()
    return { ...body, instructions: 'Read the invoices. '.repeat(500) }
  } }
  const call = discover(library, async () => {}, lifecycle)
  const name = summary.name
  const path = 'references/check.md'
  await call('list_skills')
  const page = await call('read_skill', { name })
  assert.ok(page.truncated)
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 300)
  assert.equal((await call('read_skill_resource', { name, path })).text, body.resources[path])
  lifecycle.enterPhase('verification')
  assert.deepEqual(lifecycle.snapshot().references, [name])
  await assert.rejects(call('read_skill_resource', { name, path }), { code: 'GRANT_DENIED' })
  await call('list_skills')
  await assert.rejects(call('read_skill', { name, offset: String(page.nextOffset) }), { code: 'INVALID_INPUT' })
  interrupt = true
  await assert.rejects(call('read_skill', { name }), { code: 'STALE_ASSIGNMENT' })
  assert.deepEqual(lifecycle.snapshot().active, [])
  await assert.rejects(call('read_skill_resource', { name, path }), { code: 'GRANT_DENIED' })
  const tiny = discover(library, async () => {}, new CapabilityLifecycle({ budgetTokens: 1 }))
  await assert.rejects(tiny('list_skills'), { code: 'CAPABILITY_BUDGET' })
  await assert.rejects(tiny('read_skill', { name }), { code: 'GRANT_DENIED' })
})

test('the native Worker sees identical initial requests with one or hundreds of unrelated skills', { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-skill-window-'))
  const initialRequests = []
  const requests = []
  let sessions
  const native = await nativeContext(join(directory, 'sessions'), function* (options) {
    const results = options.messages.filter(message => message.role === 'tool')
      .map(message => message.content.filter(block => block.type === 'text').map(block => block.text).join(''))
    requests.push({ system: options.system, tools: options.tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
      contents: options.messages.map(message => message.content), results })
    if (results.length === 0) yield* toolResponse('list_skills', { query: 'reconciling' }, 'find')
    else if (results.length === 1) yield* toolResponse('read_skill', { name: summary.name }, 'select')
    else if (results.length === 2) yield* toolResponse('read_skill_resource', { name: summary.name, path: 'references/check.md' }, 'reference')
    else yield* textResponse('The totals match.')
  })
  t.after(async () => {
    await sessions?.close()
    await native.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  for (const count of [1, 300]) {
    const sessionId = `skill-worker-${count}`
    requests.length = 0
    const catalog = Array.from({ length: count }, (_, index) => ({ id: `other-${index}`, name: `Unrelated-${index}`,
      description: 'Catalog-only description', version: 'v1' }))
    catalog.push(summary)
    const library = { list: async () => catalog, read: async (id, version) => {
      assert.equal(id, summary.id)
      assert.equal(version, summary.version)
      return body
    } }
    const tools = skillDiscoveryTools({ library, revalidate: async () => {} })
    await sessions.run({ sessionId, role: 'worker', text: 'Review the purchase order.', tools, stepBudget: 5 })
    assert.equal(requests.length, 4)
    initialRequests.push(requests[0])
    assert.doesNotMatch(JSON.stringify(requests), /Unrelated-|Catalog-only|version-a|Never execute/u)
    assert.doesNotMatch(JSON.stringify(requests[0]), /Invoice audit|Check invoice totals|Compare the subtotal/u)
    assert.deepEqual(JSON.parse(requests[1].results[0]), { skills: [{ name: summary.name, description: summary.description,
      whenToUse: summary.whenToUse }] })
    assert.equal(JSON.parse(requests[2].results[1]).text, body.instructions)
    assert.doesNotMatch(JSON.stringify(requests[2]), /signed receipt/u)
    assert.equal(JSON.parse(requests[3].results[2]).text, body.resources['references/check.md'])
  }
  assert.deepEqual(initialRequests[0], initialRequests[1])
})

test('search restricts results, requires selection and keeps authority local to each turn', async () => {
  const catalog = Array.from({ length: 50 }, (_, index) => ({ id: `audit-${index}`, version: '1', name: `Audit ${index}` }))
  catalog.push(summary)
  let reads = 0
  const library = { list: async () => catalog, read: async () => { reads++; return body } }
  const call = discover(library)
  const name = summary.name
  assert.deepEqual(await call('list_skills', { query: 'unmatched' }), { skills: [] })
  await assert.rejects(call('read_skill', { name }), { code: 'GRANT_DENIED' })
  assert.equal((await call('list_skills', { query: 'audit' })).skills.length, 8)
  assert.equal((await call('list_skills')).skills[0].name, name)
  const path = 'scripts/verify.js'
  await assert.rejects(call('read_skill_resource', { name, path }), { code: 'GRANT_DENIED' })
  assert.equal(reads, 0)
  assert.equal((await call('read_skill', { name })).text, body.instructions)
  assert.equal((await call('read_skill_resource', { name, path })).text, body.resources[path])
  await assert.rejects(call('read_skill_resource', { name, path: '../other/scripts/verify.js' }), { code: 'PATH_DENIED' })
  await assert.rejects(call('read_skill_resource', { name, path: 'toString' }), { code: 'NOT_FOUND' })
  await assert.rejects(discover(library)('read_skill', { name }), { code: 'GRANT_DENIED' })
  await assert.rejects(call('read_skill', { name }, AbortSignal.abort()), { name: 'AbortError' })
})

test('library reads check grants, version and assignment both before and after loading', async () => {
  let catalog = [summary]
  let state = 'active'
  let reads = 0
  const call = discover({ list: async () => catalog, read: async () => {
    reads++
    if (state === 'revoke') catalog = []
    return body
  } }, async () => { if (state === 'ended') throw new CoreError('STALE_ASSIGNMENT', 'This assignment ended.') })
  const name = summary.name
  await call('list_skills')
  catalog = [{ ...summary, version: 'version-b' }]
  await assert.rejects(call('read_skill', { name }), { code: 'REFERENCE_STALE' })
  state = 'ended'
  await assert.rejects(call('read_skill', { name }), { code: 'STALE_ASSIGNMENT' })
  assert.equal(reads, 0)
  state = 'active'
  await call('list_skills')
  await call('read_skill', { name })
  state = 'revoke'
  await assert.rejects(call('read_skill_resource', { name, path: 'references/check.md' }), { code: 'GRANT_DENIED' })
  await assert.rejects(call('read_skill', { name }), { code: 'GRANT_DENIED' })
  assert.equal(reads, 2)
})

test('a narrower search keeps same-name skills distinct and resource pages pinned to their original bytes', async () => {
  const second = { ...summary, id: 'other', description: 'Compare quarterly statements.' }
  let resource = 'First version of the guide.'
  const call = discover({ list: async () => [summary, second], read: async id => ({ instructions: id,
    resources: { 'guide.txt': resource } }) })
  const { skills } = await call('list_skills', { query: summary.name })
  const [first, other] = skills.map(item => item.name)
  assert.notEqual(first, other)
  assert.equal((await call('list_skills', { query: 'quarterly' })).skills[0].name, other)
  assert.equal((await call('read_skill', { name: first })).text, summary.id)
  assert.equal((await call('read_skill', { name: other })).text, second.id)
  const input = { name: other, path: 'guide.txt', maxBytes: '5' }
  assert.equal((await call('read_skill_resource', input)).text, 'First')
  resource = 'Second version of the guide.'
  await assert.rejects(call('read_skill_resource', { ...input, offset: '5' }), { code: 'REFERENCE_STALE' })
  await assert.rejects(call('read_skill_resource', { ...input, path: 'credentials.json' }), { code: 'PATH_DENIED' })
})

test('the Engine supplies only effective Worker skills and invalidates an old result after reapproval', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ds-skill-grants-'))
  const storage = await SqliteStorage.open(join(root, 'state.sqlite'))
  const engine = new Engine(storage, 'private', { sourceInstanceId: 'desktop', actorId: 'owner', allowedActorIds: ['owner'] })
  t.after(async () => { await engine.shutdown(); await storage.close(); await rm(root, { recursive: true, force: true }) })
  const library = engine.configureCapabilityLibrary()
  const scope = { role: 'worker', workItemId: 'order', environmentId: 'desk', environmentKind: 'local', budgetTokens: 100 }
  await storage.transaction('private', async tx => {
    for (const mode of ['auto', 'always', 'manual', 'task', 'disabled']) {
      const policy = { level: 'global', mode, ...(mode === 'task' ? { workItemId: 'other' } : {}) }
      await tx.insert('capability-definition', mode, { id: mode, name: `Audit ${mode}`, approved: true, revision: 1,
        definition: { kind: 'skill', instructions: `Instructions ${mode}` }, bindings: [{ role: 'worker' }], policies: [policy] })
    }
  })
  const turn = await library.runtime(scope)
  assert.deepEqual(turn.instructions, ['Instructions always'])
  const call = discover(turn.skills, turn.revalidate)
  const names = async fn => (await fn('list_skills', { query: 'Audit' })).skills.map(item => item.name).sort()
  assert.deepEqual(await names(call), ['Audit always', 'Audit auto'])
  const selected = await library.runtime({ ...scope, userSelectedIds: ['manual'], workItemId: 'other' })
  assert.deepEqual(await names(discover(selected.skills, selected.revalidate)), ['Audit always', 'Audit auto', 'Audit manual', 'Audit task'])
  assert.deepEqual((await library.runtime({ ...scope, budgetTokens: 1 })).instructions, [])
  const name = 'Audit auto'
  assert.equal((await call('read_skill', { name })).text, 'Instructions auto')
  const approve = (expectedRevision, approved) => library.dispatch('capability-approve', { instanceId: 'private',
    commandId: `approval-${expectedRevision}`, id: 'auto', expectedRevision, approved })
  await approve(1, false)
  await assert.rejects(call('read_skill', { name }), { code: 'GRANT_DENIED' })
  await approve(2, true)
  await assert.rejects(call('read_skill', { name }), error => ['REFERENCE_STALE', 'GRANT_DENIED'].includes(error.code))
})
