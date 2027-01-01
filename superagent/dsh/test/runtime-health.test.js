import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h, useSyncExternalStore } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createSource } from '../src/client/sources.js'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'
import { healthIndicator, RuntimeHealth } from '../src/client/runtime-health.js'
import { DashboardReturn } from '../src/client/dashboard.js'
import { DICTIONARY } from '../src/client/i18n.js'
import { ProductOperationsSettings } from '../src/client/product-operations.js'
import { connectionFailure, createRuntimeMonitor, healthMaxAge } from '../src/client/runtime-monitor.js'

const checkedAt = Date.now()
const binding = { instanceId: 'personal', mainId: 'main-review', conversationId: 'review' }
const connection = { connected: true, address: 'host', instanceId: 'personal', client: { id: 'reader' } }
const range = { id: 'original', state: 'running', attached: true, revision: 3, attempts: 1, verifiedAt: 20 }
const work = { id: 'build', title: 'Verify build', ticketId: 'ticket', generation: 'g2', assignmentRevision: 2,
  ticketVersion: 3, status: 'running', environmentKind: 'remote', environmentId: 'lab', ranges: [range] }

function page(overrides = {}) {
  return { ...binding, checkedAt, hostAt: 90, epoch: 1, position: '9007199254740993', storage: 'sqlite',
    main: { state: 'ready', confirmedAt: 80 }, work: [work], devices: [{ id: 'lab', label: 'Lab', state: 'online', confirmedAt: 90 }],
    models: ['main', 'router', 'worker'].map(role => ({ role, state: 'configured', confirmedAt: 88 })),
    channels: [{ kind: 'github', state: 'polling', confirmedAt: 70 }, { kind: 'im', state: 'unconfigured' }],
    supervision: { state: 'completed', confirmedAt: 80 }, watchdog: { state: 'healthy', confirmedAt: 85 }, ...overrides }
}

function monitorFixture() {
  const view = createSource({ connection, binding, conversationId: 'review', conversationScope: 'reader', route: 'work',
    selectedWork: 'build', works: [{ executionLocation: { kind: 'remote' } }], runtime: null })
  const calls = [], revoked = []
  let epoch = 1
  const monitor = createRuntimeMonitor({ view, epoch: () => epoch, active: () => true,
    revoke(error) {
      if (error.code !== 'CLIENT_REVOKED') return false
      revoked.push(error)
      switchScope({ binding: null })
      return true
    },
    call(endpoint, payload, signal) {
      const request = Promise.withResolvers()
      calls.push({ ...request, endpoint, payload, signal })
      return request.promise
    } })
  function switchScope(fields) {
    epoch++
    view.set(state => ({ ...state, ...monitor.reset(), ...fields }))
  }
  const apply = async snapshot => {
    const reading = monitor.read()
    calls.at(-1).resolve(snapshot)
    await reading
  }
  return { monitor, view, calls, revoked, switchScope, apply, runtime: () => view.getSnapshot().runtime }
}

function render(runtime, props = {}) {
  const html = renderToStaticMarkup(h(RuntimeHealth, { runtime, instanceId: 'personal', monitor: {}, ...props }))
  return JSDOM.fragment(html)
}

test('dashboard keeps the five summary positions and hides technical rows and out-of-scope details', () => {
  const snapshot = page({ checkedAt: checkedAt - healthMaxAge })
  const runtime = { connection: 'offline', snapshot }
  const original = structuredClone(snapshot)
  const document = render(runtime)
  assert.equal(document.querySelector('h1').textContent, 'Dashboard')
  assert.equal(DICTIONARY.zh.Dashboard, '仪表盘')
  assert.equal(DICTIONARY.zh['Back to dashboard'], '返回仪表盘')
  assert.equal(DICTIONARY['zh-TW'].Dashboard, '儀表板')
  assert.equal(DICTIONARY['zh-TW']['Back to dashboard'], '返回儀表板')
  assert.deepEqual(Array.from(document.querySelectorAll('[data-health-card]'), node => node.dataset.healthCard),
    ['recent', 'context', 'progress', 'models', 'channels'])
  assert.equal(document.querySelector('[data-health-toggle], [data-health-details], [data-health-work]'), null)
  assert.doesNotMatch(document.textContent, /Connection and storage|Roles and models|Execution devices|Message channels and delivery|Supervision and watchdog|Verify build/u)
  assert.match(document.querySelector('[data-health-card=models]').textContent, /MainLast known · Configured/u)
  assert.match(document.querySelector('[data-health-card=channels]').textContent, /GitHubLast known · Receiving messages/u)
  assert.match(document.textContent, /Offline snapshot from.*Out of date/u)
  for (const props of [{ conversationId: 'another' }, { mainId: 'another' }, { instanceId: 'another' },
    { connection: { ...connection, capabilities: [] } }]) {
    assert.doesNotMatch(render(runtime, props).textContent, /Offline snapshot from|Out of date|Last known|Receiving messages/u)
  }
  assert.deepEqual(snapshot, original)
})

async function mountPage(context) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/', pretendToBeVisual: true })
  const { document } = dom.window
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true })
  dom.window.matchMedia = () => ({ matches: true })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    dom.window.close()
    Object.assign(globalThis, previous)
  })
  const show = element => act(async () => root.render(element))
  const refresh = () => document.querySelector('.bt-health-header button')
  return { document, show, refresh }
}

const day = Date.UTC(2025, 0, 8)
const hour = 3_600_000
const firstMonday = Date.UTC(2024, 0, 8)
const row = (at, totalTokens) => ({ at, owner: 'worker', provider: 'mock', model: 'fixture', kind: 'execution',
  lane: 'foreground', usage: { calls: 1, reportedCalls: 1, totalTokens } })
function usageReport(hourly, coverage = {}) {
  const cost = { actualCalls: 0, estimatedCalls: 0, amounts: [] }
  return { createdAt: day + 30_000, hourly, roles: {}, works: [], byWork: [], cost,
    total: { calls: hourly.length, reportedCalls: hourly.length, totalTokens: hourly.reduce((sum, item) => sum + item.usage.totalTokens, 0), cost },
    coverage: { status: 'available', includedSessions: 1, knownSessions: 1, limits: { roleUses: 10, sessions: 10, eventsPerSession: 10 }, ...coverage } }
}

const monitorStub = { read() {} }

test('the default usage page and dashboard agree on 53 Monday weeks, UTC totals, intensity and incomplete reports', async context => {
  const { document, show } = await mountPage(context)
  const rows = [row(firstMonday - hour, 10000), row(firstMonday, 1), row(day - 49 * hour, 4), row(day - 49 * hour, 5),
    row(day - 48 * hour, 36), row(day - hour, 0), row(day, 64), row(day + 24 * hour, 10000)]
  const compare = async (report, summary) => {
    const calls = []
    const call = async (endpoint, payload) => { calls.push({ endpoint, payload }); return report }
    await show(h('div', null,
      h(ProductOperationsSettings, { binding, section: 'usage', call }),
      h(RuntimeHealth, { ...binding, call, monitor: monitorStub })))
    assert.deepEqual(calls, Array(2).fill({ endpoint: 'usage-breakdown', payload: { instanceId: binding.instanceId } }))
    const full = document.querySelector('.bt-product-usage-heatmap')
    const compact = document.querySelector('.bt-dashboard-usage')
    const grid = root => root.querySelector('[role=img]')
    const intensities = root => [...grid(root).children].map(cell => cell.querySelector('i')?.style.opacity)
    assert.equal(grid(full).getAttribute('aria-label'), summary)
    assert.equal(grid(compact).getAttribute('aria-label'), summary)
    assert.deepEqual(intensities(compact), intensities(full))
    assert.equal(grid(compact).children.length, 53 * 7)
    assert.equal(grid(compact).querySelectorAll('[data-future]').length, 4)
    assert.equal(grid(compact).children[366].hasAttribute('data-today'), true)
    assert.equal(compact.querySelector('.bt-us-heat-months').textContent, full.querySelector('.bt-us-heat-months').textContent)
    assert.match(compact.textContent, /Active days .UTC.*LightHeavy/u)
    assert.ok(full.querySelector('.bt-us-heat input[type=date]'))
    assert.equal(compact.querySelector('input'), null)
    await act(async () => {
      for (const root of [full, compact]) grid(root).children[364].dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }))
    })
    assert.ok(full.querySelector('.bt-us-heat-tip'))
    assert.equal(compact.querySelector('.bt-us-heat-tip'), null)
    return intensities(compact)
  }
  const levels = await compare(usageReport(rows, { status: 'partial', hourlyTruncated: true }), 'Active on 4 days in the last year')
  assert.match(document.querySelector('.bt-dashboard-usage').textContent, /Partial usage.*hourly records/u)
  assert.deepEqual(levels.flatMap((level, index) => level ? [index] : []), [0, 363, 364, 366])
  assert.deepEqual(levels.filter(Boolean).map(Number), [0.3, 0.52, 0.76, 1])
  await compare(usageReport([row(day, 0)]), 'Active on 0 days in the last year')
  await compare(usageReport([], { status: 'none' }), 'Active on 0 days in the last year')
  assert.match(document.querySelector('.bt-dashboard-usage').textContent, /No usage yet/u)
  await compare(usageReport([], { status: 'partial', missingTimeCalls: 2 }), 'Active days unavailable')
})

test('the full heatmap links square selection and keyboard navigation to the UTC date without filling gaps in partial usage', async context => {
  const { document, show } = await mountPage(context)
  const rows = [row(day - 7 * 24 * hour, 12), row(day, 0), row(day + hour, 2)]
  const report = usageReport(rows, { status: 'partial' })
  await show(h(ProductOperationsSettings, { binding, section: 'usage', call: async () => report }))
  const heat = document.querySelector('.bt-us-heat')
  const input = heat.querySelector('input[type=date]')
  const plot = heat.querySelector('.bt-us-heat-scroll')
  const cells = plot.querySelector('[role=img]').children
  const move = key => act(async () => plot.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })))
  await act(async () => cells[366].click())
  assert.equal(input.value, '2025-01-08')
  assert.equal(heat.querySelector('output').textContent, '2 tokens')
  await move('ArrowRight')
  assert.equal(input.value, '2025-01-08')
  await move('ArrowLeft')
  assert.equal(input.value, '2025-01-01')
  assert.equal(heat.querySelector('[data-selected]'), cells[359])
  assert.equal(heat.querySelector('output').textContent, '12 tokens')
  await move('ArrowDown')
  assert.equal(input.value, '2025-01-02')
  assert.equal(heat.querySelector('output').textContent, 'Usage unavailable.')
  await act(async () => cells[367].click())
  assert.equal(input.value, '2025-01-02')
})

test('a late bridge response cannot replace a fresh snapshot after a timeout and retry', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: checkedAt })
  const { monitor, calls, apply, runtime } = monitorFixture()
  await apply(page())
  const stalled = monitor.read()
  context.mock.timers.tick(healthMaxAge)
  assert.equal(calls[1].signal.aborted, true)
  assert.equal(runtime().loading, false)
  assert.equal(runtime().issue, 'stale')
  assert.equal(runtime().snapshot.checkedAt, checkedAt)
  await apply(page({ checkedAt: Date.now() }))
  calls[1].resolve(page({ checkedAt: Date.now() + 1, devices: [] }))
  await stalled
  assert.equal(runtime().snapshot.devices[0].id, 'lab')
  assert.equal(runtime().issue, null)
})

test('refresh updates usage once, while background health polling preserves the report and scroll position', async context => {
  const { document, show, refresh } = await mountPage(context)
  context.mock.timers.enable({ apis: ['Date'], now: checkedAt })
  const { monitor, view, calls } = monitorFixture()
  view.set(state => ({ ...state, route: 'health' }))
  const reports = []
  const call = () => {
    const request = Promise.withResolvers()
    reports.push(request)
    return request.promise
  }
  function Page() {
    const { runtime } = useSyncExternalStore(view.subscribe, view.getSnapshot)
    return h(RuntimeHealth, { ...binding, runtime, monitor, call })
  }
  await show(h(Page))
  await act(async () => calls[0].resolve(page()))
  assert.equal(refresh().disabled, true)
  await act(async () => reports[0].resolve(usageReport([], { status: 'none' })))
  const root = document.querySelector('.bt-runtime-health')
  root.scrollTop = 210
  await act(async () => refresh().click())
  assert.equal(refresh().disabled, true)
  await act(async () => refresh().click())
  assert.equal(reports.length, 2)
  await act(async () => reports[1].resolve(usageReport([row(day, 13)])))
  assert.equal(refresh().disabled, true)
  await act(async () => calls[1].resolve(page()))
  assert.equal(refresh().disabled, false)
  context.mock.timers.tick(10000)
  await act(async () => monitor.poll())
  await act(async () => calls[2].resolve(page({ checkedAt: Date.now() })))
  assert.equal(reports.length, 2)
  assert.match(root.textContent, /Active on 1 day/u)
  assert.equal(root.scrollTop, 210)
  assert.ok(calls.every(call => call.endpoint === 'runtime-health'))
})

function mountPinnedWorkbench(context, connection) {
  return mountProduct(context, {
    connection, extensions: window => window.localStorage.setItem('ds-superagent-pinned-pages', JSON.stringify(['health'])),
    responses: {
      'runtime-health': () => page({ instanceId: 'fixture', conversationId: 'main', mainId: 'main', checkedAt: Date.now() }),
      'usage-breakdown': () => usageReport([row(day, 5)]),
      'collaboration-summary': ({ instanceId, conversationId, scope }) => ({ instanceId, conversationId, scope,
        position: 0, counts: { workItems: 0, questions: 0, runningWorkers: 0, resultVersions: 0 }, sections: [] }),
      'im-accounts': () => ({ accounts: [] }),
    },
  })
}

async function healthWorkbench(context, connection) {
  const app = await mountPinnedWorkbench(context, connection)
  const entries = app.document.querySelectorAll('[data-page=health]')
  assert.equal(entries.length, 1)
  assert.ok(!app.requests.some(request => request.endpoint === 'usage-breakdown'))
  await app.click(entries[0])
  assert.equal(app.layout.panelInfo.getSnapshot().activePanelId, 'superagent-health')
  return app
}

function assertReadsOnly(requests) {
  const writes = requests.filter(({ endpoint }) => /^(work-answer|work-question-read|work-control-command|delivery-review-check|reconcile-delivery|work-stop|work-retry|work-resume|settings-save)/u.test(endpoint))
  assert.deepEqual(writes, [])
  assert.ok(requests.every(({ endpoint, payload }) => endpoint !== 'im-accounts' || payload.operation === 'list'))
  assert.ok(!requests.some(({ endpoint }) => endpoint === 'connector-save' || endpoint === 'work-follow-up'))
}

test('dashboard reads each source once per refresh and keeps stale Main context until work-members recovers', async context => {
  const { click, document, requests, responses } = await mountPinnedWorkbench(context)
  const beforeEntry = requests.length
  const assertReads = expected => {
    const reads = requests.slice(beforeEntry)
    for (const endpoint of ['usage-breakdown', 'work-board', 'collaboration-summary', 'runtime-health', 'work-members']) {
      assert.equal(reads.filter(request => request.endpoint === endpoint).length, expected, endpoint)
    }
  }
  const members = tokens => ({ workers: [], navigation: { conversationId: 'main', mainId: 'main', mainSessionId: 'main-fixture',
    generation: 0, remaining: { kind: 'actual', tokens, windowTokens: 1000, generation: '0' }, active: [], history: [] } })
  const card = id => document.querySelector('[data-health-card=' + id + ']').textContent
  const refresh = () => document.querySelector('.bt-health-header button')
  responses['work-members'] = () => members(300)
  await click(document.querySelector('[data-page=health]'))
  assertReads(1)
  assert.match(card('context'), /300 tokens left · Actual30%/u)
  assert.doesNotMatch(card('context'), /Out of date/u)

  const pending = Promise.withResolvers()
  responses['work-members'] = () => pending.promise
  responses['usage-breakdown'] = () => usageReport([row(day, 5), row(day - hour, 2)])
  responses['work-board'] = () => ({ items: [{ id: 'draft', conversationId: 'main', mainId: 'main', goal: 'Review draft', status: 'running' }] })
  responses['collaboration-summary'] = ({ instanceId, conversationId, scope }) => ({ instanceId, conversationId, scope,
    sections: [{ id: 'active', total: 3, items: [] }] })
  const snapshot = responses['runtime-health']
  responses['runtime-health'] = () => ({ ...snapshot(), models: [{ role: 'main', state: 'unavailable' }],
    channels: [{ kind: 'github', state: 'failed' }] })
  await click(refresh())
  assert.equal(refresh().getAttribute('aria-busy'), 'true')
  assert.equal(refresh().disabled, true)
  await click(refresh())
  assertReads(2)
  await act(async () => pending.reject(new Error('Temporary member read failure')))
  assert.equal(refresh().disabled, false)
  assert.match(card('context'), /300 tokens left · Actual30%/u)
  assert.match(card('context'), /Out of date/u)
  assert.match(document.querySelector('.bt-dashboard-usage').textContent, /Active on 2 days/u)
  assert.match(card('recent'), /Review draft/u)
  assert.match(card('progress'), /In progress3/u)
  assert.match(card('models'), /MainUnavailable/u)
  assert.match(card('channels'), /GitHubReception failed/u)

  responses['work-members'] = () => members(250)
  await click(refresh())
  assertReads(3)
  assert.equal(refresh().disabled, false)
  assert.match(card('context'), /250 tokens left · Actual25%/u)
  assert.doesNotMatch(card('context'), /Out of date/u)
  assertReadsOnly(requests)
})

async function visitCard(app, id, checkDestination) {
  const { document, click, findButton, layout } = app
  const card = () => document.querySelector('[data-health-card=' + id + ']')
  const trigger = card()
  assert.ok(trigger?.matches('button:enabled'), id)
  assert.equal(trigger.querySelector('button, a, input, [tabindex]'), null)
  const dashboard = document.querySelector('.bt-runtime-health')
  dashboard.scrollTop = 178
  await click(trigger)
  if (id === 'models' || id === 'channels') {
    assert.ok(dashboard === document.querySelector('.bt-runtime-health'))
    assert.ok(dashboard.closest('[inert]'))
    assert.equal(layout.panelInfo.getSnapshot().activePanelId, 'superagent-health')
  } else assert.equal(document.querySelector('.bt-runtime-health'), null)
  await checkDestination()
  await click(findButton('Back to dashboard'))
  // Settings also schedules focus restoration on the next frame.
  await app.act(async () => new Promise(resolve => app.window.requestAnimationFrame(resolve)))
  assert.equal(layout.panelInfo.getSnapshot().activePanelId, 'superagent-health')
  assert.ok(!card().closest('[inert]'))
  assert.ok(document.activeElement === card(), id + ' regains focus')
  assert.equal(document.querySelector('.bt-runtime-health').scrollTop, 178)
}

test('dashboard work cards open the current conversation in Work and Collaboration and restore their own focus', async context => {
  const app = await healthWorkbench(context)
  const { click, document, requests, responses } = app
  const target = { instanceId: 'fixture', conversationId: 'main', mainId: 'main', workBriefId: 'brief', workItemId: 'review' }
  const title = 'Review the release notes'
  responses['work-board'] = () => ({ start: 0, total: 1, hasProject: true,
    items: [{ ...target, id: target.workItemId, goal: title, status: 'running', state: 'running', createdAt: 42 }] })
  responses['collaboration-summary'] = ({ scope }) => ({ instanceId: 'fixture', conversationId: 'main', scope,
    position: 1, hasProject: true, counts: { workItems: 1, questions: 0, runningWorkers: 3, resultVersions: 0 },
    sections: [{ id: 'active', total: 1, items: [{ id: 'review', title, work: target, decisions: [], createdAt: 42 }] }] })
  responses['return-summary'] = ({ instanceId, conversationId, scope, filter }) => ({ instanceId, conversationId, scope, filter,
    snapshot: 'visit', startRevision: 0, position: 1, syncedAt: 42, items: [], gap: false, hasNewer: false })
  await click(document.querySelector('.bt-health-header button:enabled'))
  assert.match(document.querySelector('[data-health-card=recent]').textContent, /Review the release notes.*Running work/u)
  assert.match(document.querySelector('[data-health-card=progress]').textContent, /In progress1/u)
  await visitCard(app, 'recent', async () => {
    await chooseMenu(document.querySelector('.bt-board-scope'), 'project')
    await chooseMenu(document.querySelector('.bt-work-sort'), 'oldest')
    assert.equal(requests.findLast(request => request.endpoint === 'work-board').payload.scope, 'project')
  })
  await visitCard(app, 'recent', () => {
    assert.equal(document.querySelector('.bt-board-scope').dataset.value, 'conversation')
    assert.equal(document.querySelector('.bt-work-sort').dataset.value, 'recent')
    assert.equal(document.querySelector('.bt-board-list h3').textContent, title)
    const { payload } = requests.findLast(request => request.endpoint === 'work-board')
    assert.equal(payload.conversationId, 'main')
    assert.equal(payload.projectId, undefined)
  })
  await visitCard(app, 'progress', () => {
    assert.equal(document.querySelector('.bt-collab-head [aria-haspopup=menu]').dataset.value, 'conversation')
    assert.equal(document.querySelector('[data-collab-section=active] h3').textContent, title)
    const { payload } = requests.findLast(request => request.endpoint === 'collaboration-summary')
    assert.equal(payload.scope, 'conversation')
    assert.equal(payload.conversationId, 'main')
  })
  assertReadsOnly(requests)
})

test('model and channel cards open the matching settings page and return to the dashboard after refresh', async context => {
  const app = await healthWorkbench(context)
  const { click, document, requests, responses } = app
  const settings = (group, pageId) => {
    const dialog = document.querySelector('.bt-superagent-settings')
    assert.equal(dialog.querySelector('[aria-current=page] .bt-settings-label').textContent, group)
    assert.ok(dialog.querySelector('[data-part=' + pageId + ']'), pageId)
  }
  assert.match(document.querySelector('[data-health-card=models]').textContent, /MainConfigured.*RouterConfigured.*WorkerConfigured/u)
  await visitCard(app, 'models', () => settings('Roles', 'roles'))
  const snapshot = responses['runtime-health']
  for (const [github, im, label, destination] of [
    ['polling', 'polling', /GitHubReceiving messages.*IMReceiving messages/u, 'connectors'],
    ['unconfigured', 'polling', /GitHubNot configured.*IMReceiving messages/u, 'im'],
    ['unconfigured', 'unconfigured', /No message channels configured/u, 'connectors'],
  ]) {
    responses['runtime-health'] = () => ({ ...snapshot(), channels: [
      { kind: 'feishu', state: 'unconfigured' }, { kind: 'github', state: github }, { kind: 'im', state: im },
    ] })
    await click(document.querySelector('.bt-health-header button:enabled'))
    assert.match(document.querySelector('[data-health-card=channels]').textContent, label)
    await visitCard(app, 'channels', () => settings('Connect', destination))
  }
  assert.ok(requests.some(request => request.endpoint === 'im-accounts' && request.payload.operation === 'list'))
  assertReadsOnly(requests)
})

test('the saved health pin opens Dashboard, refreshes the current instance and returns from settings', async context => {
  const { act, click, document, key, requests, findButton, responses } = await healthWorkbench(context)
  const dashboard = document.querySelector('.bt-runtime-health')
  const usage = () => requests.filter(request => request.endpoint === 'usage-breakdown').map(request => request.payload)
  assert.equal(dashboard.querySelector('h1').textContent, 'Dashboard')
  assert.match(dashboard.textContent, /Active on 1 day/u)
  assert.deepEqual(usage(), [{ instanceId: 'fixture' }])
  dashboard.scrollTop = 310
  responses['usage-breakdown'] = () => usageReport([row(day, 5), row(day - hour, 2)])
  await click(dashboard.querySelector('.bt-health-header button:enabled'))
  assert.equal(dashboard.scrollTop, 310)
  assert.deepEqual(usage(), [{ instanceId: 'fixture' }, { instanceId: 'fixture' }])
  assert.match(dashboard.textContent, /Active on 2 days/u)
  await click(findButton('Settings'))
  await click(findButton('Back to dashboard'))
  assert.ok(document.querySelector('.bt-runtime-health'))
  assertReadsOnly(requests)
  await act(async () => document.querySelector('.bt-island [data-page=health]').focus())
  const entry = document.querySelector('.bt-island [data-page=health]')
  assert.match(entry.getAttribute('aria-label'), /Dashboard/u)
  assert.equal(entry.getAttribute('aria-current'), 'page')
  await key(entry, 'ContextMenu')
  const pin = document.querySelector('.bt-pages-menu:not([inert]) [role=menuitemcheckbox]')
  assert.equal(pin.getAttribute('aria-checked'), 'true')
  assert.match(pin.getAttribute('aria-label') || pin.textContent, /Dashboard/u)
})

test('a remote read-only dashboard never requests local or unsupported usage', async context => {
  const reader = { ...connection, instanceId: 'fixture', capabilities: ['read'] }
  const { click, document, requests } = await healthWorkbench(context, reader)
  const dashboard = document.querySelector('.bt-runtime-health')
  await click(dashboard.querySelector('.bt-health-header button:enabled'))
  assert.match(dashboard.textContent, /Read-only connection/u)
  assert.match(dashboard.textContent, /Usage unavailable/u)
  assert.doesNotMatch(dashboard.textContent, /Active on 0 days/u)
  for (const id of ['recent', 'context', 'progress']) assert.ok(dashboard.querySelector('[data-health-card=' + id + ']:enabled'))
  for (const id of ['models', 'channels']) {
    const card = dashboard.querySelector('[data-health-card=' + id + ']')
    assert.equal(card.disabled, true)
    assert.match(card.textContent, /Read-only connection/u)
  }
  assert.match(dashboard.querySelector('[data-health-card=models]').textContent, /MainConfigured/u)
  assert.match(dashboard.querySelector('[data-health-card=channels]').textContent, /GitHubReceiving messages/u)
  assert.ok(requests.some(request => request.endpoint === 'runtime-health'))
  assert.equal(requests.some(request => request.endpoint === 'usage-breakdown'), false)
  assertReadsOnly(requests)
})

test('a card has one target and restores scroll and focus on return, with conversation and access checks', async context => {
  const { document, show } = await mountPage(context)
  const position = {}
  const card = id => document.querySelector('[data-health-card=' + id + ']')
  let opened
  const cards = Object.fromEntries(['recent', 'context', 'progress', 'models', 'channels'].map(id => [id, {
    children: h('span', null, 'summary ' + id), onOpen: trigger => { opened = trigger },
  }]))
  const dashboard = props => h(RuntimeHealth, { ...binding, monitor: monitorStub, position, cards, ...props })
  await show(dashboard({ conversationId: null }))
  for (const id of ['recent', 'context', 'progress']) {
    assert.equal(card(id).disabled, true)
    assert.match(card(id).textContent, /Select a conversation first/u)
    assert.doesNotMatch(card(id).textContent, /summary/u)
  }
  assert.equal(card('models').disabled, false)
  assert.equal(card('channels').disabled, false)
  await show(dashboard())
  for (const id of Object.keys(cards)) {
    document.querySelector('.bt-runtime-health').scrollTop = 210
    assert.equal(card(id).querySelector('button, a'), null)
    await act(async () => card(id).click())
    assert.equal(opened, card(id))
    if (id === 'models' || id === 'channels') {
      assert.equal(position.returnTo, null)
      continue
    }
    await show(h(DashboardReturn, { onReturn: () => { opened = null } }))
    const back = document.querySelector('.bt-health-return button')
    assert.equal(back.textContent, 'Back to dashboard')
    await act(async () => back.click())
    assert.equal(opened, null)
    await show(dashboard())
    assert.equal(document.activeElement, card(id))
    assert.equal(document.querySelector('.bt-runtime-health').scrollTop, 210)
    assert.equal(position.returnTo, null)
  }
  await show(dashboard({ connection: { ...connection, capabilities: [] } }))
  assert.equal(document.querySelector('[data-health-card]:enabled'), null)
  assert.doesNotMatch(document.body.textContent, /summary/u)
  assert.match(document.body.textContent, /Access denied/u)
})

test('usage errors distinguish missing data, partial reads, failed refresh, revoked access and retry', async context => {
  const { document, show, refresh } = await mountPage(context)
  const revoked = []
  let result = usageReport([row(day, 20)])
  const call = async () => {
    if (result instanceof Error) throw result
    return result
  }
  const usage = () => document.querySelector('.bt-dashboard-usage').textContent
  const retry = async value => {
    result = value
    await act(async () => refresh().click())
  }
  await show(h(RuntimeHealth, { ...binding, monitor: monitorStub, call, onRevoked: error => revoked.push(error.code) }))
  await retry(new Error('network failure'))
  assert.match(usage(), /Active on 1 day.*Could not load usage.*Out of date/u)
  await retry(Object.assign(new Error(), { code: 'ACCESS_DENIED' }))
  assert.match(usage(), /Access denied/u)
  assert.doesNotMatch(usage(), /Active on/u)
  assert.deepEqual(revoked, [])
  await retry(new Error('network failure'))
  assert.match(usage(), /Could not load usage/u)
  for (const missing of [null, { coverage: { status: 'available' } }, usageReport([], { status: 'unavailable' }),
    { ...usageReport([]), createdAt: null }, { ...usageReport([]), hourly: undefined }, usageReport([row(day, NaN)])]) {
    await retry(missing)
    assert.match(usage(), /Usage unavailable/u)
    assert.doesNotMatch(usage(), /Active on/u)
  }
  await retry(usageReport([], { status: 'partial', workRecordsTruncated: true }))
  assert.match(usage(), /Active days unavailable.*Partial usage.*Some work records/u)
  await retry(usageReport([row(day, 8)]))
  assert.match(usage(), /Active on 1 day/u)
  assert.doesNotMatch(usage(), /Out of date/u)
  await retry(Object.assign(new Error(), { code: 'CLIENT_REVOKED' }))
  assert.deepEqual(revoked, ['CLIENT_REVOKED'])
  assert.match(usage(), /Access denied/u)
  assert.doesNotMatch(usage(), /Active on/u)
})

test('instance, conversation and connection changes discard late reports and denials', async context => {
  const { document, show } = await mountPage(context)
  const calls = [], revoked = []
  const call = (endpoint, payload, signal) => {
    const request = Promise.withResolvers()
    calls.push({ ...request, endpoint, payload, signal })
    return request.promise
  }
  const renderPage = props => show(h(RuntimeHealth, { ...binding, monitor: monitorStub, call, onRevoked: error => revoked.push(error), ...props }))
  await renderPage()
  await renderPage({ conversationId: 'second' })
  await renderPage({ instanceId: 'second' })
  assert.equal(calls.length, 3)
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(calls[1].signal.aborted, true)
  assert.deepEqual(calls[2].payload, { instanceId: 'second' })
  await act(async () => {
    calls[2].resolve(usageReport([row(day, 10)]))
    calls[0].resolve(usageReport([], { status: 'none' }))
    calls[1].reject(Object.assign(new Error(), { code: 'CLIENT_REVOKED' }))
  })
  assert.deepEqual(revoked, [])
  assert.match(document.body.textContent, /Active on 1 day/u)
  await renderPage()
  assert.doesNotMatch(document.body.textContent, /Active on/u)
  await act(async () => calls[3].resolve({ ...usageReport([row(day, 100)]), instanceId: 'second' }))
  assert.match(document.body.textContent, /Access denied/u)
  await renderPage({ connection: { ...connection, capabilities: ['read', 'command'] } })
  assert.equal(calls.length, 4)
  assert.match(document.body.textContent, /Usage unavailable/u)
  assert.doesNotMatch(document.body.textContent, /Active on/u)
})

test('offline retains the selected work and snapshot, aborts late reads and catches up once before going online', async () => {
  const { monitor, view, calls, apply, runtime } = monitorFixture()
  await apply(page())
  const first = runtime().snapshot
  const stale = monitor.read()
  monitor.lost('offline')
  assert.equal(calls[1].signal.aborted, true)
  assert.equal(runtime().snapshot, first)
  assert.equal(runtime().loading, false)
  assert.equal(healthIndicator(runtime()), 'Offline')
  assert.deepEqual(runtime().snapshot.work, [work])
  assert.match(render(runtime()).textContent, /Offline snapshot from/u)
  const recovering = monitor.connected()
  monitor.connected()
  monitor.poll()
  assert.equal(calls.length, 3)
  assert.equal(runtime().connection, 'catchup')
  assert.match(render(runtime()).textContent, /Catching up on original jobs and receipts/u)
  calls[2].resolve(page({ work: [{ ...work, ranges: [{ ...range, state: 'exited', attached: false, revision: 4 }] }] }))
  await recovering
  calls[1].resolve(page({ checkedAt: checkedAt + 500 }))
  await stale
  assert.equal(runtime().connection, 'online')
  assert.deepEqual(runtime().snapshot.work[0].ranges[0], { ...range, state: 'exited', attached: false, revision: 4 })
  assert.equal(view.getSnapshot().route, 'work')
  assert.equal(view.getSnapshot().selectedWork, 'build')
  assert.ok(calls.every(call => call.endpoint === 'runtime-health'))
  assert.deepEqual(calls[0].payload, { instanceId: 'personal', conversationId: 'review' })
})

test('a late read or denial after switching client, instance or Main cannot overwrite the new scope', async () => {
  const { monitor, view, calls, switchScope, revoked, apply, runtime } = monitorFixture()
  const old = monitor.read()
  switchScope({ binding: { ...binding, instanceId: 'second' } })
  assert.equal(runtime(), null)
  const second = monitor.read()
  switchScope({ binding })
  await apply(page())
  calls[0].reject(Object.assign(new Error('expired'), { code: 'CLIENT_REVOKED' }))
  calls[1].resolve(page({ instanceId: 'second', checkedAt: checkedAt + 600 }))
  await Promise.all([old, second])
  assert.equal(revoked.length, 0)
  assert.equal(runtime().snapshot.instanceId, 'personal')
  view.set(state => ({ ...state, connection: { ...connection, client: { id: 'another' } } }))
  const next = monitor.read()
  assert.equal(runtime().snapshot, undefined)
  calls.at(-1).resolve(page({ mainId: 'wrong' }))
  await next
  assert.equal(runtime().snapshot, null)
  await apply(page())
  const denial = monitor.read()
  calls.at(-1).reject(Object.assign(new Error('revoked'), { code: 'CLIENT_REVOKED' }))
  await denial
  assert.equal(revoked.length, 1)
  assert.equal(runtime(), null)
})

test('paged reads restart on journal drift and retain the previous complete snapshot if a later page fails', async () => {
  const { monitor, calls, apply, runtime } = monitorFixture()
  const next = () => new Promise(resolve => setImmediate(resolve))
  await apply(page({ cursor: 'next' }))
  const loading = monitor.read(true)
  calls[1].resolve(page({ cursor: 'next' }))
  await next()
  assert.equal(calls[2].payload.after, 'next')
  const position = '9007199254740994'
  calls[2].resolve(page({ position, work: [{ ...work, id: 'discarded' }] }))
  await next()
  assert.equal(calls[3].payload.after, undefined)
  calls[3].resolve(page({ position, cursor: 'new', work: [] }))
  await next()
  calls[4].resolve(page({ position, work: [work, { ...work, id: 'retained' }] }))
  await loading
  const complete = runtime().snapshot
  assert.deepEqual(complete.work.map(item => item.id), ['build', 'retained'])
  const failed = monitor.read()
  calls[5].resolve(page({ position, cursor: 'next', work: [] }))
  await next()
  calls[6].reject(Object.assign(new Error('Host offline'), { code: 'NETWORK' }))
  await failed
  assert.equal(runtime().snapshot, complete)
  assert.equal(runtime().connection, 'unreachable')
  assert.equal(healthIndicator(runtime()), 'Host unreachable')
  assert.match(render(runtime()).textContent, /Host unreachable/u)
})

test('late receipts, missing ranges and old generations cannot undo a human stop or a confirmed delivery', async () => {
  const { monitor, apply, runtime } = monitorFixture()
  const stop = { at: 25, pending: true, state: 'stopped', confirmed: false }
  const stopped = { ...work, stop, ranges: [{ ...range, decision: 'stop', decidedAt: 24, state: 'unknown' }] }
  await apply(page({ work: [stopped] }))
  const first = runtime().snapshot
  assert.deepEqual(first.work[0].stop, stop)
  for (const stale of [work, { ...work, ranges: [] }, { ...stopped, generation: 'g1', assignmentRevision: 1 },
    { ...stopped, stop: undefined, resumedAt: 20 }, { ...stopped, ranges: [{ ...range, revision: 1 }] }]) {
    await apply(page({ checkedAt: checkedAt + 4, work: [stale] }))
    assert.equal(runtime().snapshot, first)
    assert.equal(runtime().issue, 'stale')
  }
  monitor.connected()
  assert.equal(runtime().connection, 'unobservable')
  const exited = { ...range, state: 'exited', revision: 4, attached: false }
  const confirmed = { ...stopped, stop: { ...stop, at: 35, pending: false, confirmed: true }, ranges: [{ ...exited, decision: 'stop' }] }
  await apply(page({ work: [confirmed] }))
  assert.deepEqual(runtime().snapshot.work[0], confirmed)
  const resumed = { ...work, ranges: [exited], resumedAt: 40, status: 'success', delivery: { reportId: 'result', sequence: 3, state: 'sent' } }
  await apply(page({ work: [resumed] }))
  const latest = runtime().snapshot
  assert.equal(latest.work[0].resumedAt, 40)
  for (const change of [{ position: '9007199254740992' }, { epoch: 0 }, { work: [{ ...resumed, ranges: [range] }] },
    { work: [] }, { work: [{ ...resumed, delivery: undefined }] }, { work: [{ ...resumed, delivery: { ...resumed.delivery, state: 'pending' } }] }]) {
    await apply(page(change))
    assert.equal(runtime().snapshot, latest)
  }
})

test('an operation stop survives an incomplete snapshot and an assignment change until a later resume', async () => {
  const { apply, runtime } = monitorFixture()
  const stopped = { ...work, ranges: [{ ...range, decision: 'stop', decidedAt: 30 }] }
  const successor = { ...work, generation: 'g3', assignmentRevision: 3, ranges: [] }
  await apply(page({ work: [stopped] }))
  const first = runtime().snapshot
  await apply(page({ work: [] }))
  assert.equal(runtime().snapshot, first)
  await apply(page({ work: [successor] }))
  assert.equal(runtime().snapshot, first)
  await apply(page({ work: [{ ...successor, resumedAt: 31 }] }))
  assert.equal(runtime().snapshot.work[0].generation, 'g3')
})

test('only affected work raises a device or model alert and dashboard summaries omit technical details', () => {
  const devices = [{ id: 'lab', state: 'offline', label: 'Lab', confirmedAt: 70 }]
  const local = { ...work, id: 'local', title: 'Local checks', environmentKind: 'local', ranges: [] }
  const changed = { ...work, id: 'replaced', title: 'Old pairing', deviceChanged: true }
  const finished = { ...work, id: 'finished', title: 'Finished', status: 'success', ranges: [{ ...range, state: 'exited' }] }
  const awaitingRouter = { ...work, id: 'accepted', status: 'accepted', generation: undefined, ranges: [] }
  const unrelated = [local, changed, finished, awaitingRouter]
  const runtime = { connection: 'online', snapshot: page({ devices, work: unrelated }) }
  assert.equal(healthIndicator(runtime), null)
  const item = { ...work, channel: 'github', inspection: { finding: 'loop', at: 80 }, delivery: { state: 'unknown', sequence: 4 },
    ranges: [{ ...range, state: 'unknown', attached: false }] }
  runtime.snapshot.work = [item, ...unrelated]
  assert.equal(healthIndicator(runtime), 'Device offline')
  assert.doesNotMatch(render(runtime).textContent, /Lab|Verify build|Repeated attempts|Job ID original|Old pairing/u)
  runtime.snapshot.devices[0].state = 'online'
  runtime.snapshot.models[2].state = 'unavailable'
  runtime.snapshot.work = [item, { ...local, status: 'waiting' }]
  assert.equal(healthIndicator(runtime), 'Worker model · Unavailable')
  runtime.snapshot.work = [{ ...local, status: 'waiting' }]
  assert.equal(healthIndicator(runtime), null)
  runtime.snapshot.models[0].state = 'unavailable'
  assert.equal(healthIndicator(runtime, { state: 'degraded' }), 'Main model · Unavailable')
  runtime.snapshot.checkedAt = Date.now() - healthMaxAge
  assert.equal(healthIndicator(runtime), null)
  assert.match(render(runtime).textContent, /Out of date/u)
})

test('bridge, Host, takeover, storage and device errors have separate effects on the monitor', async () => {
  assert.equal(connectionFailure({ message: 'No handler registered for ds-superagent:client-status' }), 'bridge')
  assert.equal(connectionFailure({ code: 'NETWORK' }), 'unreachable')
  assert.equal(connectionFailure({ code: 'HOST_TAKEOVER_PENDING' }), 'catchup')
  assert.equal(connectionFailure({ code: 'DEVICE_UNAVAILABLE' }), null)
  assert.equal(connectionFailure({ code: 'MODEL_UNAVAILABLE' }), null)
  const { monitor, calls, apply, runtime } = monitorFixture()
  await apply(page())
  const saved = runtime().snapshot
  const reading = monitor.read()
  calls.at(-1).reject(Object.assign(new Error('storage'), { code: 'STORAGE_UNAVAILABLE' }))
  await reading
  assert.equal(runtime().snapshot, saved)
  assert.match(render(runtime()).textContent, /Persistence · Unavailable/u)
  assert.equal(healthIndicator(runtime()), 'Persistence · Unavailable')
  const retry = monitor.connected()
  calls.at(-1).reject(Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_CAPABILITY' }))
  await retry
  assert.equal(runtime().snapshot, null)
  assert.match(render(runtime()).textContent, /This Host does not provide runtime health/u)
})
