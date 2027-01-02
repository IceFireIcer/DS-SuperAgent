import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chooseMenu } from './helpers/menu-select.js'

const plugin = dirname(dirname(fileURLToPath(import.meta.url)))
const requireHarness = createRequire(join(plugin, 'dev', 'harness', 'package.json'))

test('the existing operations page installs, backs up and restores without sending Main work', async () => {
  const { JSDOM } = requireHarness('jsdom')
  const React = requireHarness('react')
  const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window; globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  globalThis.HTMLElement = dom.window.HTMLElement; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // React DOM checks input event support when the module loads.
  const { createRoot } = requireHarness('react-dom/client')
  const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/product-operations.js')], bundle: true,
    platform: 'browser', format: 'cjs', write: false, external: ['react'] })
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, { window: dom.window, document: dom.window.document, module, exports: module.exports, require: id => id === 'react' ? React : requireHarness(id),
    setTimeout, clearTimeout, setInterval, clearInterval, Intl, Date, console })

  const calls = []
  const backupCalls = []
  const status = { main: { state: 'ready' }, processingPaused: false, supervision: {} }
  let usage = { createdAt: Date.now(), roles: { main: { status: 'none' }, router: { status: 'none' }, worker: { status: 'none' } },
    planning: [], works: [], unattributed: { status: 'none' }, cost: { reason: 'No price catalog.' },
    hourly: [{ at: Date.now(), owner: 'worker', provider: 'mock', model: 'fixture', kind: 'execution', usage: { totalTokens: 54 } }],
    coverage: { status: 'available', includedSessions: 2, knownSessions: 2, omittedRoleUses: 0, omittedSessions: 0,
      omittedEvents: 0, limits: { roleUses: 100, sessions: 100, eventsPerSession: 20000 } } }
  const backup = { id: 'backup-1', createdAt: Date.now(), restorable: true,
    business: { recordCount: 12, sizeBytes: 1024 }, sessions: { sessionCount: 3, totalBytes: 2048 } }
  const app = {
    updates: { subscribe: () => () => {}, state: async () => ({ phase: 'downloaded', version: '0.2.6' }),
      install: async () => { backupCalls.push('install') } },
    backups: { list: async () => [backup], create: async () => { backupCalls.push('create') },
      restore: async id => { backupCalls.push(`restore:${id}`) } },
    diagnostics: async () => ({ appVersion: '0.2.5', backupsAvailable: true, resetAvailable: true, events: [] }),
    resetApp: async (...args) => { backupCalls.push(['reset', ...args]) },
  }
  const call = async endpoint => {
    calls.push(endpoint)
    if (endpoint === 'product-status') return status
    if (!usage) throw new Error('Access denied.')
    return usage
  }
  const root = createRoot(dom.window.document.querySelector('#root'))
  const render = async (section, overrides) => React.act(async () => root.render(React.createElement(module.exports.ProductOperationsSettings, {
    binding: { instanceId: 'local' }, call, app, section, onNavigate() {}, ...overrides,
  })))
  try {
    await render()
    const button = label => [...dom.window.document.querySelectorAll('button')].find(item => item.textContent === label)
    assert.match(dom.window.document.body.textContent, /Installed version0[.]2[.]5.*Plugin version/u)
    assert.match(dom.window.document.body.textContent, /Available version0[.]2[.]6/u)
    await React.act(async () => button('Install and restart').click())
    await React.act(async () => button('Create backup').click())
    await React.act(async () => button('Restore').click())
    assert.match(dom.window.document.body.textContent, /Restore the business and Session snapshot/u)
    assert.match(button('Confirm restore').className, /bt-danger/u)
    await React.act(async () => button('Confirm restore').click())
    assert.deepEqual(backupCalls, ['install', 'create', 'restore:backup-1'])
    assert.deepEqual([...new Set(calls)].sort(), ['product-status', 'usage-breakdown'])
    assert.match(dom.window.document.body.textContent, /recent Main, Router and Worker Sessions/u)

    let historyRequests = 0
    let compatible = false
    let checks = 0
    app.updates.preflight = async version => {
      checks++
      return { id: 'choice-1', version, sourceVersion: '0.2.5', state: compatible ? 'compatible' : 'unknown',
        storage: 'jsonl', sessionVersion: 4, schema: 2, dshVersion: '0.3.0-rc.1', backups: [backup] }
    }
    const preparing = Promise.withResolvers()
    app.updates.cancelRollback = () => preparing.resolve()
    app.updates.prepareRollback = async request => {
      backupCalls.push('prepare:' + request.version)
      await preparing.promise
      return { ...request, state: 'prepared', backup: { id: 'snapshot-a' } }
    }
    app.updates.history = async () => {
      if (++historyRequests === 1) throw new Error('offline')
      return { current: '0.2.5', channel: 'stable', platform: 'darwin', arch: 'arm64', format: 'ZIP', manual: true,
        versions: [{ version: '0.2.4', filename: 'DS-SuperAgent-0.2.4-mac-arm64.zip' }] }
    }
    await render('status')
    assert.equal(historyRequests, 0)
    await React.act(async () => button('Earlier versions').click())
    assert.match(dom.window.document.body.textContent, /Could not load earlier versions/u)
    await React.act(async () => button('Try again').click())
    await chooseMenu(dom.window.document.querySelector('button[aria-label^="Target version"]'), '0.2.4',
      node => React.act(async () => { node.focus(); node.click() }))
    assert.match(dom.window.document.body.textContent, /DS-SuperAgent-0\.2\.4-mac-arm64\.zip/u)
    assert.match(dom.window.document.body.textContent, /Manual installation/u)
    await React.act(async () => button('Check compatibility').click())
    assert.equal(checks, 1)
    assert.match(dom.window.document.body.textContent, /Compatibility unknown/u)
    assert.equal(button('Create pre-rollback backup'), undefined)
    assert.deepEqual(backupCalls, ['install', 'create', 'restore:backup-1'])
    compatible = true
    await React.act(async () => button('Check compatibility again').click())
    await React.act(async () => button('Create pre-rollback backup').click())
    assert.equal(button('Refresh versions').disabled, true)
    assert.equal(dom.window.document.querySelector('button[aria-label^="Target version"]').disabled, true)
    await React.act(async () => button('Refresh versions').click())
    assert.equal(historyRequests, 2)
    await React.act(async () => button('Cancel version change').click())
    assert.equal(button('Refresh versions').disabled, false)
    assert.deepEqual(backupCalls, ['install', 'create', 'restore:backup-1', 'prepare:0.2.4'])
    assert.match(dom.window.document.body.textContent, /snapshot-a/u)
    await React.act(async () => button('Refresh versions').click())
    assert.doesNotMatch(dom.window.document.body.textContent, /snapshot-a|Compatibility unknown/u)
    await render('status', { readOnly: true })
    assert.equal(button('Earlier versions'), undefined)
    assert.doesNotMatch(dom.window.document.body.textContent, /mac-arm64\.zip/u)

    calls.length = 0
    await render('usage')
    assert.deepEqual(calls, ['usage-breakdown'])
    assert.match(dom.window.document.body.textContent, /Token usage by role/u)
    assert.equal(dom.window.document.querySelector('[role=img]').getAttribute('aria-label'), 'Active on 1 day in the last year')
    assert.equal(button('Create backup'), undefined)
    assert.equal(button('Install and restart'), undefined)

    const document = dom.window.document
    const measured = { calls: 1, reportedCalls: 1, totalTokens: 19, cost: { actualCalls: 1, estimatedCalls: 0, unknownCalls: 0,
      amounts: [{ currency: 'USD', amount: 0.05, kind: 'actual', basis: 'Provider invoice' }] } }
    const estimated = { calls: 1, reportedCalls: 1, totalTokens: 7, cost: { actualCalls: 0, estimatedCalls: 1, unknownCalls: 0,
      amounts: [{ currency: 'EUR', amount: 0.000007, kind: 'estimated', basis: 'Mock rates v1' }] } }
    const unknown = { calls: 2, reportedCalls: 1, totalTokens: 2, cost: { actualCalls: 0, estimatedCalls: 0, unknownCalls: 2,
      missingUsageCalls: 1, missingPriceCalls: 1, amounts: [] } }
    const cost = { ...unknown.cost, amounts: [...measured.cost.amounts, ...estimated.cost.amounts], actualCalls: 1, estimatedCalls: 1 }
    const day = Date.UTC(2026, 11, 2)
    usage = { ...usage, createdAt: day, total: { calls: 4, reportedCalls: 3, totalTokens: 28, cost }, cost,
      roles: { worker: measured, subagent: estimated, auxiliary: unknown },
      byWork: [{ id: 'a', title: 'Verify sum', total: measured, roles: { worker: measured }, purposes: { execution: measured } },
        { id: 'b', title: 'Read code', total: estimated, roles: { subagent: estimated }, purposes: { delegation: estimated } }],
      hourly: [
        { at: day - 3_600_000, owner: 'worker', provider: 'mock', model: 'worker', kind: 'execution', workId: 'a', lane: 'foreground', usage: measured },
        { at: day, owner: 'subagent', provider: 'mock', model: 'child', kind: 'delegation', workId: 'b', lane: 'foreground', usage: estimated },
        { at: day, owner: 'auxiliary', provider: 'mock', model: 'helper', kind: 'classification', lane: 'background', usage: unknown },
      ], unattributed: unknown, coverage: { ...usage.coverage, status: 'partial', missingTimeCalls: 1, duplicateReports: 2 } }
    await React.act(async () => button('Refresh status and usage').click())
    const select = (label, value) => chooseMenu(document.querySelector(`button[aria-label^="${label}: "]`), value,
      node => React.act(async () => { node.focus(); node.click() }))
    const change = (label, value) => React.act(async () => {
      const field = document.querySelector(`[aria-label="${label}"]`)
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(field, value)
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    const sectionText = title => [...document.querySelectorAll('.bt-ps-section')].find(item => item.querySelector('h3')?.textContent === title)?.textContent
    const reset = () => React.act(async () => button('Clear filters').click())
    assert.match(sectionText('Cost'), /Actual USD 0\.05 · Provider invoice/u)
    assert.match(sectionText('Cost'), /Estimated EUR 0\.000007 · Mock rates v1/u)
    assert.match(sectionText('Cost'), /Unknown cost for 2 calls/u)
    assert.match(sectionText('Cost'), /Calls with a known price2 of 4/u)
    assert.match(sectionText('Cost'), /Missing usage1Missing prices1/u)
    assert.match(sectionText('Usage coverage'), /Duplicate reports excluded2/u)
    const coverage = [...document.querySelectorAll('details')].find(item => item.textContent.includes('Coverage includes'))
    assert.ok(coverage, 'technical coverage limits stay available on demand')
    assert.equal(coverage.open, false)
    assert.match(coverage.textContent, /events per Session/u)
    assert.doesNotMatch(coverage.textContent, /Omitted|Unknown cost/u)
    assert.match(document.body.textContent, /without timestamps/u)
    const [first] = document.querySelectorAll('.bt-usage-work')
    assert.equal(first.open, false)
    await React.act(async () => first.querySelector('summary').click())
    assert.equal(first.open, true)
    assert.match(first.textContent, /Worker.*Provider invoice/u)
    await select('Work', 'b')
    assert.match(sectionText('Work usage'), /Read code/u)
    assert.doesNotMatch(sectionText('Work usage'), /Verify sum/u)
    assert.match(sectionText('Token usage by role'), /Subagent7/u)
    assert.doesNotMatch(sectionText('Cost'), /USD|Unknown cost/u)
    await select('Role', 'worker')
    assert.match(sectionText('Cost'), /Nothing in this range/u)
    await reset()
    await change('Through (UTC)', '2026-12-01')
    assert.equal(document.querySelector('[aria-label="Through (UTC)"]').value, '2026-12-01')
    assert.ok(button('Clear filters'))
    assert.match(sectionText('Cost'), /Provider invoice/u)
    assert.doesNotMatch(sectionText('Cost'), /EUR|Unknown cost/u)
    await reset()
    await change('From (UTC)', '2026-12-02')
    await select('Purpose', 'classification')
    await select('Activity', 'background')
    await select('Model', 'mock/helper')
    assert.match(sectionText('Cost'), /Unknown cost for 2 calls/u)
    assert.doesNotMatch(sectionText('Cost'), /USD|EUR|0\.00/u)
    assert.match(sectionText('Unattributed usage'), /2 tokens/u)
    assert.deepEqual(calls, ['usage-breakdown', 'usage-breakdown'])
    await reset()
    usage = null
    await React.act(async () => button('Refresh status and usage').click())
    assert.match(document.body.textContent, /Access denied/u)
    assert.doesNotMatch(document.body.textContent, /Verify sum|Provider invoice|Read code/u)

    calls.length = 0
    await render('status')
    assert.deepEqual(calls, ['product-status'])
    assert.doesNotMatch(dom.window.document.body.textContent, /Token usage by role/u)
    assert.ok(button('Create backup'))
    assert.ok(button('Download diagnostic summary'))
    const resetApp = 'Reset app and clear data'
    assert.match(button(resetApp).className, /bt-danger/u)
    assert.equal([...document.querySelectorAll('button')].at(-1), button(resetApp))
    await React.act(async () => button(resetApp).click())
    assert.deepEqual(backupCalls.at(-1), ['reset'])
    await render('status', { app: { ...app, resetApp: async () => { throw new Error('busy') } } })
    await React.act(async () => button(resetApp).click())
    assert.match(sectionText('Reset app'), /try again/iu)
    await render('status', { readOnly: true })
    assert.equal(button(resetApp), undefined)
    await render('status', { app: null })
    assert.equal(button(resetApp), undefined)
    assert.doesNotMatch(document.body.textContent, /0[.]2[.]6|Update ready/u)
  } finally {
    await React.act(async () => root.unmount())
    dom.window.close()
    globalThis.window = previous.window; globalThis.document = previous.document
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator })
    globalThis.HTMLElement = previous.HTMLElement; globalThis.IS_REACT_ACT_ENVIRONMENT = previous.IS_REACT_ACT_ENVIRONMENT
  }
})
