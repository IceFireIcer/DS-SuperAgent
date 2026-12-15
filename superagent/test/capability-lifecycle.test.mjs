import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { nativeContext, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { CapabilityLifecycle, isCapabilityResult } from '../dist/capability-lifecycle.js'
import { planContextWindow } from '../dist/context-window.js'
import { NativeSessions } from '../dist/index.js'
import { installAgentTools } from '../dist/native-tool-registry.js'
import { skillDiscoveryTools } from '../dist/skill-discovery.js'

test('the same Worker request sequence retires readers at verification and reopens them on demand', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ds-worker-lifecycle-'))
  const lifecycle = new CapabilityLifecycle({ phase: 'research', generation: 'assignment-1', budgetTokens: 800 })
  const name = 'Receipt guide'
  const library = { list: async () => [{ id: 'guide', name, description: 'Review receipts', version: 'one' }],
    read: async () => ({ instructions: 'Read the tax table.', resources: { 'table.txt': 'Check the rate.' } }) }
  const requests = []
  const steps = [['list_skills', { query: 'receipt' }], ['read_skill', { name }], ['read_skill_resource', { name, path: 'table.txt' }],
    ['run_command', {}], ['list_skills', { query: 'receipt' }], ['read_skill', { name }]]
  const native = await nativeContext(join(root, 'sessions'), function* (options) {
    const step = steps[requests.length]
    const system = options.system ?? options.messages.filter(message => message.role === 'system')
      .flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text).join('\n')
    requests.push({ tools: options.tools.map(tool => tool.name), active: lifecycle.snapshot(), system,
      result: options.messages.findLast(message => message.role === 'tool')?.content })
    if (step) yield* toolResponse(step[0], step[1], `action-${requests.length}`)
    else yield* textResponse('Checked.')
  })
  const sessions = new NativeSessions(native, { router: { provider: 'mock', model: 'router' }, worker: { provider: 'mock', model: 'worker' } })
  t.after(async () => { await sessions.close(); await native.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const tools = skillDiscoveryTools({ lifecycle, library, revalidate: async () => {} })
  tools.push({ name: 'run_command', description: 'Verify the calculation.', parameters: {}, execute: async () => 'Verified.' })
  await sessions.run({ role: 'worker', sessionId: 'receipt-review', phase: 'research', text: 'Check the receipt.', lifecycle, tools, stepBudget: 8 })
  assert.equal(requests.length, 7)
  assert.match(JSON.stringify(requests[3].result), /Check the rate/u)
  assert.equal(requests[3].active.active[0].name, name)
  assert.equal(requests[4].active.phase, 'verification')
  assert.deepEqual(requests[4].active.active, [])
  assert.deepEqual(requests[4].active.references, [name])
  assert.match(requests[4].system, /Receipt guide/u)
  assert.doesNotMatch(requests[4].system, /Read the tax table|Check the rate/u)
  assert.deepEqual(requests[4].tools.toSorted(), ['list_skills', 'run_command'])
  assert.ok(requests[5].tools.includes('read_skill'))
  assert.equal(requests[5].tools.includes('read_skill_resource'), false)
  assert.ok(requests[6].tools.includes('read_skill_resource'))
  assert.match(JSON.stringify(requests[6].result), /Read the tax table/u)
})

test('Worker tool refresh isolates inherited names and preserves captured steps', async t => {
  const native = await nativeContext(undefined, () => textResponse('Unused.'), { persistence: false })
  t.after(() => native.fiber.dispose())
  const lifecycle = new CapabilityLifecycle({ phase: 'verification' })
  const reader = description => defineTool({
    name: 'read_skill', description, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => description,
  })
  const inherited = reader('Global reader')
  const local = reader('Worker reader')
  native.tools.register(inherited)
  const agentOptions = { provider: 'mock', model: 'worker' }
  let refresh
  const worker = await native.agents.create({ sessionId: 'worker-tools', agentOptions, setup(scoped, agent) {
    refresh = installAgentTools(scoped, agent, [{ definition: local, when: () => {
      lifecycle.assertCurrent()
      return lifecycle.when(local.name)
    } }])
  } })
  const other = await native.agents.create({ sessionId: 'other-worker', agentOptions, setup(scoped, agent) {
    installAgentTools(scoped, agent, [])
  } })
  const before = ToolStep.capture(native.tools, worker.agent)
  assert.deepEqual(before.declarations, [])
  lifecycle.used('list_skills')
  refresh()
  const after = ToolStep.capture(native.tools, worker.agent)
  assert.equal(before.declares(local), false)
  assert.equal(after.declares(local), true)
  assert.deepEqual(native.tools.getAll(other.agent), [])
  assert.equal(native.tools.get(local.name), inherited)

  lifecycle.close()
  assert.throws(refresh, { code: 'STALE_ASSIGNMENT' })
  assert.equal(native.tools.get(local.name, worker.agent), undefined)
  assert.equal(after.declares(local), true)
  await worker.dispose()
  assert.doesNotThrow(refresh)
  await other.dispose()
})

test('a smaller tool budget retains frequent choices and compaction invalidates all handles and child selections', async () => {
  const life = new CapabilityLifecycle({ phase: 'research', budgetTokens: 200 })
  const child = life.child()
  const released = []
  const track = name => life.activate(name, { kind: 'mcp', name, tokens: 70, release: () => released.push(name) })
  track('frequent')
  life.touch('frequent')
  life.touch('frequent')
  track('occasional')
  life.touch('occasional')
  await life.beforeStep(planContextWindow({ role: 'worker', windowTokens: 1000 }))
  assert.deepEqual(released, ['occasional'])
  assert.deepEqual(life.snapshot().active.map(item => item.name), ['frequent'])
  life.enterPhase('verification')
  assert.equal(life.when('mcp_call'), true)
  assert.equal(life.when('read_skill'), false)
  const epoch = life.epoch
  const childEpoch = child.epoch
  await life.beforeStep(planContextWindow({ role: 'worker', windowTokens: 1000, usedTokens: 900 }))
  assert.throws(() => life.assertCurrent(epoch), { code: 'STALE_ASSIGNMENT' })
  assert.throws(() => child.assertCurrent(childEpoch), { code: 'STALE_ASSIGNMENT' })
  assert.deepEqual(released, ['occasional', 'frequent'])
  assert.equal(life.when('mcp_call'), false)
  assert.equal(life.when('report_ready'), true)
  await life.beforeStep(planContextWindow({ role: 'worker', windowTokens: 2000 }))
  assert.equal(life.when('mcp_search'), true)
  assert.equal(life.when('mcp_list_active'), true)
  assert.equal(isCapabilityResult('mcp_describe'), true)
  assert.equal(isCapabilityResult('read_skill_resource'), true)
  assert.equal(isCapabilityResult('read_file'), false)
  life.used('mcp_search')
  assert.equal(life.when('mcp_describe'), true)
  life.close()
  life.close()
  assert.throws(() => child.assertCurrent(), { code: 'STALE_ASSIGNMENT' })
  assert.equal(life.when('mcp_search'), false)
})

test('a new generation starts with discovery and its authorized instructions, without previous handles', async () => {
  const prior = new CapabilityLifecycle({ phase: 'research', generation: 'one' })
  const next = new CapabilityLifecycle({ phase: 'context-handoff', generation: 'two' }, [
    { id: 'current', name: 'Validation', text: 'Check the receipt.', persistent: true },
  ])
  prior.activate('tool', { kind: 'mcp', name: 'service/search', tokens: 30, release() {} })
  prior.close()
  assert.equal(next.when('mcp_search'), true)
  assert.equal(next.when('mcp_call'), false)
  assert.equal(next.when('read_skill_resource'), false)
  assert.deepEqual(next.instructions(), ['Check the receipt.'])
  next.revoke('current')
  next.rebuild()
  assert.deepEqual(next.instructions(), [])
  assert.deepEqual(next.snapshot().active, [])
  assert.throws(() => next.activate('revoked', { kind: 'skill', capabilityId: 'current', name: 'Validation', tokens: 30, release() {} }),
    { code: 'GRANT_DENIED' })
})
