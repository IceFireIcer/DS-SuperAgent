import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { WorkMigration } from '../src/client/work-migration.js'
import { workMigrationZh, workMigrationZhTW } from '../src/client/work-migration-i18n.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

const origin = { instanceId: 'personal', conversationId: 'other', workItemId: 'item', ticketId: 'ticket' }
const current = { id: 'here', kind: 'local', root: 'E:\\source', permissions: ['read', 'write'] }
const target = { id: 'there', kind: 'remote', root: 'D:\\target', label: 'Studio', deviceId: 'device-one',
  deviceIncarnation: 'first', pairedAt: 1, permissions: ['read', 'command'], online: true,
  eligible: true, canPrepare: true, canVerify: true, canHandoff: true, expectedMigration: 'revision' }
const copy = { current: true, source: current, target, id: 'copy', status: 'verified', verifiedAt: 20, preparedAt: 10,
  baseCommit: 'version', patch: 'digest', files: [{ path: 'file.md', bytes: 12, state: 'added' }], totalBytes: 12, fileCount: 1, blockers: [] }
const migration = { authority: 'assigned', phase: 'none', current, copy, targets: [target], writable: true, operations: [], blockers: [] }
const detail = { ...origin, assignment: { generation: 'one' }, migration }
const address = { ...origin, mainId: 'main', workBriefId: 'brief' }
const work = { ...detail, ...address, directionVersion: 2 }
const control = { ...address, revision: 'control-version', generation: 'one', ticketVersion: 2,
  inFlight: [], permissions: { reconcile: false } }
const options = { environments: [current, target] }

async function mount(t, props = {}) {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true, url: 'https://work.test/' })
  window.innerWidth = 1000
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const calls = []
  let model = props.detail ?? detail
  const render = (updated, extra) => {
    model = updated
    root.render(h(WorkMigration, { call: async (endpoint, payload) => {
      calls.push([endpoint, payload])
      if (endpoint === 'execution-options') return options
      if (endpoint === 'work-control-read') return control
    }, refresh: async () => model, ...props, ...extra, detail: model }))
  }
  const show = (next, extra) => act(async () => render(next, extra))
  await show(model)
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  const click = label => act(async () => button(label).click())
  const select = value => chooseMenu(document.querySelector('[aria-label^="Handoff target:"]'), value)
  return { window, document, show, render, button, click, calls, select }
}

test('only an explicit target starts preparation, verification uses the saved copy and Escape cancels with focus', async t => {
  const ui = await mount(t, { detail: { ...detail, migration: { ...migration, copy: undefined } } })
  assert.equal(ui.document.querySelector('[aria-label^="Handoff target:"]').dataset.value, '')
  assert.equal(ui.button('Prepare handoff'), undefined)
  await ui.select(target.id)
  assert.match(ui.document.body.textContent, /Studio.*target.*Read access · Command access/su)
  assert.match(ui.document.body.textContent, /Device incarnation · first.*Paired at/su)
  assert.deepEqual(ui.calls, [])
  await ui.click('Prepare handoff')
  await ui.show({ ...detail, migration: { ...migration, copy: { ...copy, status: 'prepared', verifiedAt: undefined },
    targets: [{ ...target, canHandoff: false }] } })
  assert.match(ui.document.body.textContent, /Synchronize the prepared changes.*file.md/su)
  assert.equal(ui.button('Hand off work').disabled, true)
  await ui.click('Verify handoff copy')
  await ui.show(detail)
  await ui.click('Hand off work')
  assert.equal(ui.document.activeElement, ui.button('Cancel'))
  const esc = new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => ui.document.activeElement.dispatchEvent(esc))
  assert.ok(esc.defaultPrevented)
  assert.equal(ui.document.activeElement, ui.button('Hand off work'))
  await ui.click('Hand off work')
  await ui.click('Confirm handoff')
  assert.deepEqual(ui.calls.map(([endpoint]) => endpoint), ['work-handoff-prepare', 'work-handoff-verify', 'work-handoff'])
  for (const [endpoint, { commandId, ...payload }] of ui.calls) {
    assert.ok(commandId)
    assert.deepEqual(payload, { ...origin, expectedGeneration: 'one', expectedMigration: 'revision',
      ...(endpoint === 'work-handoff-verify' ? {} : { targetEnvironmentId: 'there' }),
      ...(endpoint === 'work-handoff' ? { reason: 'Hand off from Work details.' } : {}) })
  }
})

test('an offline copy stays pinned across a change in directory order, recheck and replacement of the pairing', async t => {
  const other = { ...target, id: 'elsewhere', root: 'D:\\default' }
  const ui = await mount(t, { detail: { ...work, migration: { ...migration, targets: [other, { ...target, online: false }] } } })
  assert.equal(ui.document.querySelector('[aria-label^="Handoff target:"]').dataset.value, target.id)
  assert.equal(ui.button('Verify handoff copy').disabled, true)
  await ui.click('Check device and jobs')
  assert.deepEqual(ui.calls, [['execution-options', { instanceId: origin.instanceId }], ['work-control-read', address]])
  await ui.show(work)
  await ui.click('Hand off work')
  assert.ok(ui.button('Confirm handoff'))
  await ui.show({ ...work, migration: { ...migration, targets: [{ ...target, expectedMigration: 'new' }] } })
  assert.equal(ui.button('Confirm handoff'), undefined)
  await ui.show({ ...work, migration: { ...migration, targets: [other] } })
  assert.equal(ui.document.querySelector('[aria-label^="Handoff target:"]').dataset.value, '')
  assert.equal(ui.button('Hand off work'), undefined)
  assert.equal(ui.calls.length, 2)
})

test('lost receipt requires a fresh device and job check, retry reuses identity and duplicate clicks cannot take over twice', async t => {
  const ids = []
  const pending = Promise.withResolvers()
  const ui = await mount(t, { detail: work, call: async (endpoint, payload) => {
    if (endpoint === 'execution-options') return options
    if (endpoint === 'work-control-read') return control
    ids.push(payload.commandId)
    if (ids.length === 1) throw new Error('Connection lost')
    return pending.promise
  } })
  await ui.click('Hand off work')
  await ui.click('Confirm handoff')
  assert.equal(ui.button('Hand off work').disabled, true)
  await ui.click('Check device and jobs')
  await ui.click('Hand off work')
  const confirm = ui.button('Confirm handoff')
  await act(async () => { confirm.click(); confirm.click() })
  assert.equal(ids.length, 2)
  assert.equal(ids[0], ids[1])
  const record = { id: 'handoff', source: current, target, state: 'completed', copyId: copy.id, steps: [], requestedAt: 12 }
  const next = { ...work, assignment: { generation: 'two' }, migration: { ...migration, record, current: target,
    targets: [], phase: 'switched', copy: { ...copy, current: false } } }
  await ui.show(next)
  await act(async () => pending.reject(new Error('late')))
  assert.match(ui.document.body.textContent, /Authority switched. Waiting for the target Worker./u)
  assert.equal(ui.button('Confirm handoff'), undefined)
  await ui.show({ ...next, migration: { ...next.migration, phase: 'started', record: { ...record, promptStartedAt: 23 } } })
  assert.match(ui.document.body.textContent, /Target Worker admitted/u)
  assert.equal(ids.length, 2)
})

test('stops, unknown processes, read-only access and old details withhold handoff actions', async t => {
  const ui = await mount(t)
  await ui.show({ ...detail, migration: { ...migration, operations: [{ kind: 'remote-job', state: 'unknown', id: 'range' }] } })
  assert.match(ui.document.body.textContent, /Confirm that all remote processes have stopped/u)
  assert.equal(ui.button('Hand off work').disabled, true)
  await ui.show({ ...detail, migration: { ...migration, authority: 'stopped', blockers: ['ticket-stopping'] } })
  assert.match(ui.document.body.textContent, /Work stopped/u)
  assert.equal(ui.button('Hand off work'), undefined)
  await ui.show({ ...detail, migration: { ...migration, writable: false } })
  assert.equal(ui.document.querySelector('[aria-label^="Handoff target:"]'), null)
  await ui.show({ ...detail, migration: undefined })
  assert.equal(ui.document.querySelectorAll('button').length, 1)
  await ui.click('Retry')
  assert.deepEqual(ui.calls, [])
})

test('same device directories and same-name devices are distinct, changing a grant or pairing drops the old selection', async t => {
  const sibling = { ...target, id: 'other', root: 'D:\\review', permissions: ['read'], eligible: false,
    missingPermissions: ['command'], canPrepare: false }
  const other = { ...target, id: 'different', deviceId: 'device-two' }
  const view = { ...detail, migration: { ...migration, targets: [sibling, other, target] } }
  const ui = await mount(t, { detail: view })
  const targetMenu = await openMenu(ui.document.querySelector('[aria-label^="Handoff target:"]'))
  const labels = [...targetMenu.querySelectorAll('[role="menuitemradio"]')].map(node => node.textContent)
  await act(async () => ui.document.activeElement.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.match(labels[1], /Studio · device-one · other · D:\\review/u)
  assert.match(labels[2], /Studio · device-two · different · D:\\target/u)
  await ui.select(sibling.id)
  assert.match(ui.document.body.textContent, /Required directory permissions · Command access/u)
  assert.equal(ui.button('Prepare handoff').disabled, true)
  assert.equal(ui.button('Hand off work'), undefined)
  for (const change of [{ deviceId: 'new' }, { deviceIncarnation: 'later' }, { pairedAt: 11 },
    { root: 'D:\\replacement' }, { permissions: ['read'] }]) {
    await ui.show(view)
    await ui.select(target.id)
    await ui.click('Hand off work')
    const replacement = { ...target, ...change }
    await ui.show({ ...detail, migration: { ...migration, targets: [replacement], copy: { ...copy, target: replacement } } })
    assert.equal(ui.document.querySelector('[aria-label^="Handoff target:"]').dataset.value, '')
    assert.equal(ui.button('Confirm handoff'), undefined)
    assert.match(ui.document.body.textContent, /Choose the handoff target again/u)
  }
  assert.deepEqual(ui.calls, [])
})

test('reopening a lost preparation retains its identity, checks the receipt and never resubmits on reconnect', async t => {
  const start = { ...work, migration: { ...migration, copy: undefined } }
  let view = start
  const sent = []
  const requests = []
  const ui = await mount(t, { detail: start, scope: 'host-a', call: async (endpoint, payload) => {
    if (endpoint === 'execution-options') return options
    if (endpoint === 'work-control-read') return control
    assert.equal(endpoint, 'work-handoff-prepare')
    sent.push(payload)
    throw new Error('Disconnected')
  }, refresh: async request => { requests.push(request); return view } })
  await ui.select(target.id)
  await ui.click('Prepare handoff')
  const id = sent[0].commandId
  assert.deepEqual(requests[0], { migrationCommandId: id })
  assert.doesNotMatch(JSON.stringify(ui.window.sessionStorage), /target\\|device-one|Studio/u)
  await ui.show(start, { scope: 'host-b' })
  assert.equal(ui.document.querySelector('[aria-label^="Handoff target:"]').dataset.value, '')
  await ui.show(start)
  assert.equal(ui.document.querySelector('[aria-label^="Handoff target:"]').dataset.value, target.id)
  assert.equal(ui.button('Prepare handoff').disabled, true)
  assert.equal(sent.length, 1)
  await ui.click('Check device and jobs')
  await ui.click('Prepare handoff')
  assert.deepEqual(sent[1], sent[0])
  view = { ...work, migration: { ...migration, appliedCommandId: id } }
  await ui.click('Check device and jobs')
  assert.deepEqual(requests.at(-1), { migrationCommandId: id })
  assert.match(ui.document.body.textContent, /Command receipt found/u)
  assert.equal(ui.window.sessionStorage.length, 0)
  assert.equal(sent.length, 2)
})

test('a missing device, wrong incarnation, stale work version or mismatched detail cannot unlock a retry', async t => {
  let devices = {}
  let jobs = control
  let latest = work
  const ui = await mount(t, { detail: work, call: async endpoint => {
    if (endpoint === 'execution-options') return devices
    if (endpoint === 'work-control-read') return jobs
    throw new Error('Lost command result')
  }, refresh: async () => latest })
  await ui.click('Verify handoff copy')
  for (const rows of [undefined, [current], [current, target, target], [current, { ...target, online: false }],
    [current, { ...target, deviceIncarnation: 'next' }], [current, { ...target, pairedAt: 2 }],
    [current, { ...target, root: 'D:\\another' }], [current, { ...target, permissions: ['read'] }],
    [{ ...current, root: 'D:\\different' }, target]]) {
    devices = { environments: rows }
    await ui.click('Check device and jobs')
    assert.equal(ui.button('Verify handoff copy').disabled, true)
  }
  devices = options
  for (const change of [{ generation: 'another' }, { ticketVersion: 3 }, { workBriefId: 'other' },
    { inFlight: [{ kind: 'turn', state: 'running' }] }, { unknown: true }]) {
    jobs = { ...control, ...change }
    await ui.click('Check device and jobs')
    assert.equal(ui.button('Verify handoff copy').disabled, true)
  }
  jobs = control
  latest = { ...work, mainId: 'other' }
  await ui.click('Check device and jobs')
  assert.equal(ui.button('Verify handoff copy').disabled, true)
  latest = work
  await ui.click('Check device and jobs')
  assert.equal(ui.button('Verify handoff copy').disabled, false)
})

test('selecting another device cannot confirm the original disconnected operation', async t => {
  const other = { ...target, id: 'other', deviceId: 'device-two', expectedMigration: 'other-revision' }
  const view = { ...work, migration: { ...migration, targets: [target, other] } }
  let devices = [current, other]
  const ui = await mount(t, { detail: view, call: async endpoint => {
    if (endpoint === 'execution-options') return { environments: devices }
    if (endpoint === 'work-control-read') return control
    throw new Error('Connection lost')
  } })
  await ui.click('Verify handoff copy')
  await ui.select(other.id)
  await ui.click('Check device and jobs')
  assert.equal(ui.button('Prepare handoff').disabled, true)
  assert.equal(ui.window.sessionStorage.length, 1)
  devices = [current, target, other]
  await ui.click('Check device and jobs')
  assert.equal(ui.button('Prepare handoff').disabled, false)
})

test('explicit recovery reconciles the original jobs through versioned work controls and honors revoked command access', async t => {
  const job = { kind: 'remote-job', id: 'job', state: 'unknown' }
  const busy = { ...work, migration: { ...migration, operations: [job] } }
  const requests = []
  const ui = await mount(t, { detail: busy, call: async (endpoint, payload) => {
    requests.push([endpoint, payload])
    if (endpoint === 'execution-options') return options
    if (endpoint === 'work-control-read') return { ...control, inFlight: [job], permissions: { reconcile: true } }
    if (endpoint === 'work-control-command') return { ...control, appliedCommandId: payload.commandId }
    assert.fail(endpoint)
  } })
  assert.equal(requests.length, 0)
  await ui.click('Check device and jobs')
  assert.deepEqual(requests.map(([endpoint]) => endpoint), ['execution-options', 'work-control-read', 'work-control-command'])
  assert.deepEqual(requests[1][1], address)
  assert.ok(requests[2][1].commandId)
  assert.deepEqual(requests[2][1], { ...address, action: 'reconcile', commandId: requests[2][1].commandId,
    expectedGeneration: 'one', expectedTicketVersion: 2, expectedRevision: 'control-version' })
  assert.equal(ui.button('Hand off work').disabled, true)
  await ui.show(busy, { canCommand: false })
  await ui.click('Check device and jobs')
  assert.deepEqual(requests.slice(3).map(([endpoint]) => endpoint), ['execution-options', 'work-control-read'])
  assert.equal(ui.document.querySelector('[aria-label^="Handoff target:"]'), null)
})

test('a late probe after a Host switch cannot read jobs, refresh work or carry over a confirmation', async t => {
  const probe = Promise.withResolvers()
  const requests = []
  const ui = await mount(t, { detail: work, scope: 'a', call: async endpoint => {
    requests.push(endpoint)
    return probe.promise
  }, refresh: async () => { requests.push('refresh'); return work } })
  await ui.click('Hand off work')
  await ui.click('Check device and jobs')
  await ui.show(work, { scope: 'b' })
  await act(async () => probe.resolve(options))
  assert.deepEqual(requests, ['execution-options'])
  assert.equal(ui.button('Confirm handoff'), undefined)
  assert.equal(ui.button('Hand off work').disabled, false)
})

test('a revoked command drops the current view without a second request', async t => {
  let revoked
  let reads = 0
  const ui = await mount(t, { call: async () => { throw Object.assign(new Error('revoked'), { code: 'CLIENT_REVOKED' }) },
    revoke: error => { revoked = error.code; return true }, refresh: async () => { reads++; return detail } })
  await ui.click('Verify handoff copy')
  assert.equal(revoked, 'CLIENT_REVOKED')
  assert.equal(reads, 0)
  assert.equal(ui.button('Hand off work').disabled, true)
})

test('migration translations preserve corresponding keys for both Chinese locales', () => {
  assert.deepEqual(Object.keys(workMigrationZh), Object.keys(workMigrationZhTW))
  assert.equal(workMigrationZhTW['Check device and jobs'], '核對裝置與作業')
  assert.equal(workMigrationZh['Sync checklist'], '同步清单')
})
