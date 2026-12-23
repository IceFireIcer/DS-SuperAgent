import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { AUTOMATION_SETTINGS_CSS, createAutomationSections } from '../src/client/automation-settings.js'
import { automationSettingsZh, automationSettingsZhTW } from '../src/client/automation-settings-i18n.js'
import { DICTIONARY } from '../src/client/i18n.js'
import { SettingsShell } from '../src/client/settings-shell.js'
import { searchSettings, settingsTarget } from '../src/client/settings-navigation.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

const binding = { instanceId: 'local', conversationId: 'main-a', actorId: 'actor-a' }
const pauseState = { at: 100, projects: [], work: [], schedules: [], layers: [], inFlight: [] }
const budgetState = { at: 100, budgets: [], background: [], pending: 0 }
const usage = { createdAt: Date.now(), byWork: [], works: [], total: { calls: 0 }, roles: {}, hourly: [],
  coverage: { status: 'none', limits: { roleUses: 10, sessions: 10, eventsPerSession: 10 } } }
const responses = {
  'schedule-list': { items: [] }, 'schedule-source-read': { enabled: true },
  'scheduled-task-list': { items: [] }, 'scheduled-task-source-read': { enabled: true },
  'execution-pause-list': pauseState, 'source-classification': { items: [] },
  'proactive-rules': { revision: 1, sources: [], control: { paused: false }, rules: [] }, 'proactive-list': { items: [] },
  supervision: { proposals: [] }, 'usage-breakdown': usage, 'usage-budget-list': budgetState,
  'product-status': { main: { state: 'ready' }, processingPaused: false },
}

async function mount(t) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const { document } = window
  window.innerWidth = 1000
  window.matchMedia = () => ({ matches: true })
  const globals = { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const errors = []
  const root = createRoot(document.querySelector('main'), { onCaughtError: error => errors.push(error) })
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    assert.deepEqual(errors, [])
  })
  const render = element => act(async () => root.render(element))
  const navigate = []
  const show = (id, options) => {
    const section = createAutomationSections({ binding, ...options })[id]
    const view = section.readOnly ? section.renderReadOnly : section.render
    return render(view({ navigate: target => navigate.push(target) }))
  }
  const button = (name, parent = document) => [...parent.querySelectorAll('button')]
    .find(node => node.textContent.trim() === name || node.getAttribute('aria-label') === name)
  const click = async (node, parent) => {
    const control = typeof node === 'string' ? button(node, parent) : node
    assert.ok(control, `Missing control ${node}`)
    await act(async () => control.click())
  }
  const input = (node, value) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, value)
    node.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  return { document, window, click, button, input, show, render, navigate }
}

test('all eleven settings open by search and deep link and return to the workbench at 1000 CSS px in read-only mode', async t => {
  const { document, click, input, render, window } = await mount(t)
  const calls = []
  const call = async (endpoint, payload) => {
    calls.push(endpoint)
    assert.equal(payload.instanceId, binding.instanceId)
    return responses[endpoint]
  }
  const sections = createAutomationSections({ binding, call })
  assert.equal(Object.keys(sections).length, 11)
  let closed = 0
  const shell = (key, initialPage) => h(SettingsShell, { key, sections, initialPage, readOnly: true, onClose: () => { closed++ } })
  for (const [index, id] of Object.keys(sections).entries()) {
    const { section } = settingsTarget(id)
    for (const query of [id, section.label, DICTIONARY.zh[section.label], DICTIONARY['zh-TW'][section.label]]) {
      assert.equal(searchSettings(query)[0]?.id, id, query)
    }
    await render(shell(id, id))
    const page = `[data-part="${id}"] [data-settings-page="${id}"]`
    assert.ok(document.querySelector(page), id)
    assert.equal(document.querySelector(`${page} [role=switch]:enabled`), null)
    assert.doesNotMatch(document.querySelector(page).textContent, /New task|Add budget|Inspect now|Create backup|Save classification settings/u)
    await click('Back to workbench')
    await render(shell(`search-${id}`, 'overview'))
    await click('Search', document.querySelector('.bt-settings-rail'))
    await input(document.querySelector('.bt-set-search-input'), id)
    await click(document.querySelector('.bt-set-search-hit'))
    assert.ok(document.querySelector(page), id)
    await click('Back to workbench')
    assert.equal(closed, (index + 1) * 2)
  }
  assert.equal(window.innerWidth, 1000)
  assert.deepEqual(new Set(calls), new Set(Object.keys(responses)))
  assert.match(AUTOMATION_SETTINGS_CSS, /max-width:960px/u)
  assert.match(AUTOMATION_SETTINGS_CSS, /@container automation \(width < 640px\)/u)
  for (const dictionary of [automationSettingsZh, automationSettingsZhTW]) {
    for (const [key, text] of Object.entries(dictionary)) {
      assert.deepEqual(text.match(/\{\w+\}/gu), key.match(/\{\w+\}/gu))
    }
  }
})

test('a budget period alone can be kept, discarded or saved on leave', async t => {
  const { document, window, click, render } = await mount(t)
  const rule = { id: 'daily', revision: 3, level: 'global', period: 'day', limits: { calls: 8 }, foregroundReserve: {},
    used: { calls: 1 }, reserved: { calls: 0 }, remaining: { calls: 7 }, backgroundRemaining: { calls: 7 } }
  const writes = []
  const call = async (endpoint, input) => {
    if (endpoint === 'usage-budget-list') return { ...budgetState, budgets: [rule] }
    if (endpoint === 'usage-budget-save') writes.push(input)
    return responses[endpoint]
  }
  const sections = createAutomationSections({ binding, call })
  let closed = 0
  const open = async key => {
    await render(h(SettingsShell, { key, sections, initialPage: 'usage-budgets', onClose: () => { closed++ } }))
    assert.doesNotMatch(document.body.textContent, /New limits apply/u)
    await click('Edit', document.querySelector('[data-part="usage-budgets"]'))
    assert.match(document.querySelector('form').textContent, /New limits apply.*already in progress/u)
    return document.querySelector('form button[aria-label^="Reset period: "]')
  }
  const period = await open('discard')
  await openMenu(period)
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown',
    { key: 'Escape', bubbles: true, cancelable: true })))
  assert.equal(document.activeElement, period)
  assert.equal(closed, 0)
  await chooseMenu(period, 'month')
  await click('Back to workbench')
  await click('Keep editing')
  assert.equal(period.dataset.value, 'month')
  await click('Back to workbench')
  await click('Discard changes')
  assert.equal(closed, 1)
  assert.equal(writes.length, 0)
  const reopened = await open('save')
  assert.equal(reopened.dataset.value, 'day')
  await chooseMenu(reopened, 'lifetime')
  await click('Back to workbench')
  await click('Save and continue')
  assert.equal(closed, 2)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].period, 'lifetime')
  assert.equal(writes[0].expectedRevision, rule.revision)
  assert.deepEqual(writes[0].limits, rule.limits)
})

test('a scheduled delivery links the exact ticket, manual stop, pause conflict and budget checkpoint', async t => {
  const { show, click, document, navigate, button } = await mount(t)
  const visited = []
  const writes = []
  const rule = { ruleId: 'task:daily', title: 'Daily task', text: 'Check results', createdAt: 100,
    status: 'active', timezone: 'UTC', when: { kind: 'daily', time: '09:00' }, nextAt: 86_400_000, target: { kind: 'main' } }
  const checkpoint = { stage: 'execution', id: 'a', reason: 'limit', ticketId: 'ticket-a', budgetId: 'limit-a',
    metric: 'calls', nextStep: 'Check limits', evidence: [] }
  const level = { scope: 'background', revision: 2, updatedAt: 200, paused: true }
  const work = { targetId: 'work-a', workBriefId: 'brief-a', ticketId: 'ticket-a', title: 'Daily task',
    manualStop: { cancellationConfirmed: true }, pausedBy: [] }
  const call = async (endpoint, payload) => {
    if (endpoint === 'scheduled-task-list') return { items: [rule] }
    if (endpoint === 'scheduled-task-read') return { occurrences: [{ dueAt: 500, workBriefId: 'brief-a', ticketIds: ['ticket-a'],
      status: 'accepted', executionStatus: 'future-state' }] }
    if (endpoint === 'execution-pause-list') return { ...pauseState, layers: [{ ...level }], work: [work],
      schedules: [{ ruleId: rule.ruleId, title: rule.title, pausedBy: level.paused ? [level] : [] }] }
    if (endpoint === 'execution-pause-set') {
      writes.push(payload)
      if (writes.length === 1) {
        level.revision++
        throw Object.assign(new Error('conflict'), { code: 'CONFIG_REVISION_CONFLICT' })
      }
      level.paused = payload.paused
      return { ...level }
    }
    if (endpoint === 'usage-budget-list') return { ...budgetState, background: [checkpoint, { ...checkpoint, id: 'b', ticketId: 'unrelated' }] }
    return responses[endpoint]
  }
  const options = { call, onViewWork: target => visited.push(target) }
  await show('scheduled-tasks', options)
  assert.match(document.body.textContent, /Paused/u)
  assert.match(document.body.textContent, /Manual stop.*Budget exhausted.*limit-a/u)
  assert.match(document.body.textContent, /Work result unknown/u)
  assert.doesNotMatch(document.body.textContent, /unrelated|Running work/u)
  await click('View work')
  assert.deepEqual(visited[0], { workBriefId: 'brief-a', ticketIds: ['ticket-a'] })
  await click('Usage budgets')
  await click('Execution pauses')
  assert.deepEqual(navigate, ['usage-budgets', 'execution-pauses'])
  await show('execution-pauses', options)
  await click('Resume')
  assert.match(document.body.textContent, /Reload and review/u)
  assert.equal(button('Resume').disabled, true)
  await click('Reload')
  await click('Resume')
  assert.deepEqual(writes.map(row => [row.scope, row.expectedRevision, row.paused]), [['background', 2, false], ['background', 3, false]])
  assert.notEqual(writes[0].commandId, writes[1].commandId)
  assert.match(document.body.textContent, /Manual stop/u)
  await click('View work')
  assert.deepEqual(visited[1], visited[0])
  await show('usage-budgets', { ...options, readOnly: true })
  await click('View work for Ticket ticket-a')
  assert.deepEqual(visited[2], { ticketIds: ['ticket-a'] })
  assert.equal(button('Add budget'), undefined)
})

test('classification reload replaces only the conflicting source and retries with a fresh revision', async t => {
  const { show, click, document, button } = await mount(t)
  const writes = []
  const sources = ['one', 'two'].map(sourceInstanceId => ({ sourceInstanceId, kind: 'feishu', mode: 'off',
    revision: 1, ruleIds: [], classificationPrompt: 'Review', maxBatchSize: 4, classificationMaxTokens: 128 }))
  const call = async (endpoint, payload) => {
    if (endpoint === 'source-classification') return { items: structuredClone(sources) }
    writes.push(payload)
    if (writes.length === 1) {
      sources[0].revision++
      throw Object.assign(new Error('conflict'), { code: 'POLICY_REVISION_CONFLICT' })
    }
    return { ...sources[0], ...payload, revision: 3 }
  }
  await show('source-classification', { call })
  assert.doesNotMatch(document.body.textContent, /Configuration version|Saved rules apply/u)
  const [first, second] = document.querySelectorAll('section')
  await click('Observe', first)
  await click('Auto', second)
  await click('Save classification settings', first)
  assert.equal(button('Save classification settings', first).disabled, true)
  await click('Reload', first)
  assert.equal(button('Auto', second).getAttribute('aria-pressed'), 'true')
  await click('Observe', first)
  await click('Save classification settings', first)
  assert.deepEqual(writes.map(row => [row.sourceInstanceId, row.expectedRevision]), [['one', 1], ['one', 2]])
})

test('usage opens an attributed brief, links budget limits and keeps unrelated identifiers opaque', async t => {
  const { show, click, document, navigate } = await mount(t)
  const visited = []
  const cost = { actualCalls: 1, estimatedCalls: 0, missingUsageCalls: 1, unknownCalls: 1,
    amounts: [{ amount: 0.25, kind: 'actual', currency: 'USD', basis: 'fixture' }] }
  const total = { calls: 2, reportedCalls: 1, totalTokens: 8, cost }
  const entries = ['brief:brief-a', 'proactive:opaque'].map(id => ({ id, title: 'Daily task', total }))
  entries.push({ id: 'proactive:confirmed', title: 'Daily task', ticketId: 'ticket-run', total })
  const works = [{ id: 'item:i', workId: 'brief:brief-a', title: 'Daily task', ticketId: 'ticket-child', total }]
  const call = async endpoint => endpoint === 'usage-breakdown' ? { ...usage, total, cost, byWork: entries, works } : responses[endpoint]
  await show('usage-overview', { call, onViewWork: target => visited.push(target) })
  assert.match(document.body.textContent, /Actual USD 0.25.*Missing usage/u)
  assert.equal(document.querySelectorAll('.bt-usage-work [aria-label^="View work"]').length, 3)
  await click('View work brief brief-a')
  await click('View work for Ticket ticket-child')
  await click('View work for Ticket ticket-run')
  await click('Proactive preparation')
  await click('Usage budgets')
  assert.deepEqual(visited, [{ workBriefId: 'brief-a', ticketIds: [] }, { ticketIds: ['ticket-child'] }, { ticketIds: ['ticket-run'] }])
  assert.deepEqual(navigate, ['preparations', 'usage-budgets'])
})

test('identity changes abort stale settings and revocation clears results and controls', async t => {
  const { show, document, click } = await mount(t)
  const delayed = Promise.withResolvers()
  let previous
  let revoked = 0
  const call = async (endpoint, payload, signal) => {
    if (!previous) { previous = signal; return delayed.promise }
    if (endpoint === 'supervision-inspect') throw Object.assign(new Error('private error'), { code: 'CLIENT_REVOKED' })
    return responses[endpoint]
  }
  await show('supervision', { call })
  await show('supervision', { call, binding: { ...binding, actorId: 'actor-b' }, onRevoked: () => { revoked++ } })
  assert.equal(previous.aborted, true)
  await act(async () => delayed.resolve({ watchdogConfigured: true, watchdog: { last: { kind: 'old actor', at: 1 } } }))
  assert.doesNotMatch(document.body.textContent, /old actor/u)
  await click('Inspect now')
  assert.equal(revoked, 1)
  assert.match(document.body.textContent, /Access changed/u)
  assert.doesNotMatch(document.body.textContent, /Inspect now|private error/u)
})

test('status download matches the feedback preview and remote settings skip privileged reads', async t => {
  const { show, click, button, document } = await mount(t)
  const calls = []
  let health = 0
  const call = async endpoint => {
    calls.push(endpoint)
    return { main: { state: 'degraded', errorMessage: 'sensitive detail' }, model: 'sensitive model', processingPaused: true }
  }
  const app = { diagnostics: async () => ({ platform: 'win32', arch: 'x64', appVersion: '1.2.3', home: 'sensitive path',
    events: [{ area: 'host', code: 'HOST_FAILED', at: 1, message: 'sensitive log' }, { area: 'host', code: 'PRIVATE_VALUE', at: 2 }] }) }
  const original = document.createElement.bind(document)
  let download
  document.createElement = (tag, ...args) => {
    const node = original(tag, ...args)
    if (tag === 'a') node.click = () => { download = node.href }
    return node
  }
  await show('status', { call, app, openHealth: () => { health++ } })
  await click('Runtime health')
  assert.equal(health, 1)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await click('Download diagnostic summary')
  const exported = await resolveObjectURL(download).text()
  t.mock.timers.tick(10_000)
  t.mock.timers.reset()
  assert.match(exported, /HOST_FAILED/u)
  assert.doesNotMatch(exported, /sensitive|PRIVATE_VALUE/u)
  await show('feedback', { call, app })
  assert.equal(document.querySelector('textarea[readonly]').value, exported)
  assert.equal(new URL(document.querySelector('a').href).search, '')
  await show('status', { call, app: null })
  assert.equal(button('Runtime health'), undefined)
  assert.equal(button('Install and restart'), undefined)
  assert.deepEqual(Object.keys(createAutomationSections({ binding, call, remote: true })), ['feedback', 'about'])
  await show('feedback', { call, app, remote: true })
  assert.deepEqual(calls, ['product-status', 'product-status', 'product-status'])
  assert.doesNotMatch(document.querySelector('textarea[readonly]').value, /HOST_FAILED|mainState|appVersion/u)
})
