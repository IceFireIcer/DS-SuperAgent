import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h, useSyncExternalStore } from 'react'
import { createMainInput, mainInputKey } from '../src/client/main-inputs.js'
import { acceptMainLocation, useMainLocation } from '../src/client/main-location.js'
import { locationRequest, mainLocationOptions, pinLocation } from '../src/client/main-location-options.js'
import { workspaceChanged } from '../src/client/product-work-directory.js'

const desk = { id: 'desk', kind: 'local', root: 'D:\\Work\\Notes', permissions: ['read', 'write'] }
const build = { id: 'build', kind: 'remote', label: 'Builder', deviceId: 'station', root: '/jobs/release',
  pairedAt: 13, permissions: ['read', 'write', 'command'] }
const remote = { ...build, deviceIncarnation: 'first', status: 'available' }
const workspace = { id: 'workspace-team', name: 'Team', projectIds: ['project-web'], defaultProjectId: 'project-web' }
const project = { id: 'project-web', name: 'Web', environmentIds: [build.id], remoteLinks: [remote] }
const registry = { workspaces: [workspace], projects: [project], targets: [remote] }
const options = (environments, policy = { defaultTarget: 'local' }) => ({
  default: { environmentId: desk.id, root: desk.root }, directories: [desk], execution: { environments, policy },
})

test('the saved policy, folderless input and explicit offline device remain distinct', () => {
  const alternate = { ...build, id: 'other', deviceId: 'second' }
  const policy = { defaultTarget: 'remote-only', preferredEnvironmentId: build.id }
  const offline = { ...build, online: false, eligible: false }
  const catalog = options([desk, alternate, offline], policy)
  const { current } = mainLocationOptions(catalog)
  assert.equal(current.blocked, false)
  assert.equal(current.status, 'offline')
  assert.deepEqual(locationRequest(current), { target: 'remote-only', environmentId: build.id, expectedPairedAt: build.pairedAt })
  const missing = mainLocationOptions(options([desk, alternate], policy))
  assert.equal(missing.current.blocked, true)
  assert.equal(missing.current.environmentId, build.id)
  const automatic = options([desk, alternate, build], { defaultTarget: 'remote-only' })
  assert.deepEqual(locationRequest(mainLocationOptions(automatic).current), { target: 'remote-only' })
  assert.deepEqual(locationRequest(mainLocationOptions({ ...catalog, default: null }, null, false, pinLocation(current)).current),
    { target: 'remote-only', environmentId: build.id, expectedPairedAt: build.pairedAt })
  const restored = pinLocation(locationRequest(current))
  const replacement = options([desk, { ...build, pairedAt: build.pairedAt + 1 }])
  assert.equal(mainLocationOptions(replacement, null, false, restored).current.blocked, true)
  assert.equal(mainLocationOptions(options([{ ...build, pairedAt: undefined }], policy)).current.blocked, true)
  const legacy = mainLocationOptions(options([{ id: desk.id, kind: desk.kind }]))
  assert.equal(legacy.current.root, desk.root)
  assert.equal(legacy.unique, true)
  const unavailable = mainLocationOptions({ ...options([desk]), default: { environmentId: desk.id, unavailable: true } })
  assert.equal(unavailable.current.blocked, true)
  assert.equal(unavailable.current.root, undefined)
})

test('policy exclusions do not imply a disconnected device, and permission or identity changes block selection', () => {
  const excluded = { ...build, eligible: false, online: false, version: 'not-probed',
    reasons: ['target local-only excludes remote Environments', 'missing capability: read'] }
  const selected = { target: 'remote-only', environmentId: build.id }
  const catalog = options([desk, excluded])
  const direct = mainLocationOptions(catalog, registry, false, selected).current
  assert.equal(direct.status, 'available')
  assert.equal(direct.notice, '')
  const pinned = pinLocation(direct)
  for (const denied of [{ permissions: ['read'] }, { permissions: ['write'] },
    { reasons: ['actor is not authorized for this Environment'] }]) {
    const { current } = mainLocationOptions(options([{ ...build, ...denied }]), registry, false, pinned)
    assert.equal(current.blocked, true)
    assert.match(current.notice, /Authorization required/u)
  }
  for (const changed of [{ deviceId: 'other' }, { deviceIncarnation: 'replacement' }, { root: '/moved' }, { pairedAt: 14 }]) {
    const updated = { ...registry, targets: [{ ...remote, ...changed }] }
    for (const choice of [pinned, { ...pinned, workspaceId: workspace.id, projectId: project.id }]) {
      const { current } = mainLocationOptions(catalog, updated, false, choice)
      assert.equal(current.blocked, true)
      assert.match(current.notice, /Device changed/u)
    }
  }
  const unlinked = mainLocationOptions(catalog, { ...registry, projects: [{ ...project, remoteLinks: [] }] })
  assert.equal(unlinked.choices.find(item => item.workspaceId).blocked, true)
  const legacy = { workspaces: [workspace], projects: [{ ...project, environmentIds: [desk.id] }] }
  const local = mainLocationOptions(catalog, legacy).choices.find(item => item.workspaceId)
  assert.equal(local.root, desk.root)
  assert.equal(local.blocked, false)
  for (const capabilities of [{ unavailable: true }, { attachments: { supported: false } }]) {
    const { current } = mainLocationOptions(options([{ ...desk, capabilities }]))
    assert.equal(current.attachments, false)
    assert.equal(current.blocked, false)
  }
})

async function mountLocation(context, directoryOptions, { connected = false, canCommand = true, responses = {} } = {}) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/', pretendToBeVisual: true })
  const { window } = dom
  const { document } = window
  window.innerWidth = 1000
  window.matchMedia = () => ({ matches: true })
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  const requests = []
  const managed = []
  const inputs = []
  const call = async (endpoint, payload) => {
    requests.push({ endpoint, payload })
    if (responses[endpoint]) return responses[endpoint](payload)
    if (endpoint === 'workspace-list') return registry
    if (endpoint === 'execution-options') return directoryOptions.execution
    throw new Error(`Unexpected endpoint ${endpoint}`)
  }
  const state = { binding: { instanceId: 'fixture' }, connection: { connected }, directoryOptions }
  const createInput = conversationId => {
    const key = mainInputKey(null, 'fixture', conversationId, { mainId: conversationId })
    const input = createMainInput({ key, instanceId: 'fixture', conversationId, call, onRevoked: () => false,
      onAccepted: () => acceptMainLocation(input) })
    inputs.push(input)
    return input
  }
  context.after(async () => {
    await act(async () => root.unmount())
    for (const input of inputs) input.dispose()
    window.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  let location
  function Surface({ input }) {
    const compose = useSyncExternalStore(input.subscribe, input.getSnapshot)
    location = useMainLocation({ state, input, compose, canCommand, call,
      loadDirectories: async () => state.directoryOptions, onManage: (page, trigger) => managed.push({ page, trigger }) })
    return location.directoryControl
  }
  const render = input => act(async () => root.render(h(Surface, { input })))
  const input = createInput('first')
  await render(input)
  const trigger = () => document.querySelector('button.bt-location')
  const click = button => act(async () => { button.focus(); button.click() })
  const press = key => act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })))
  const choices = () => [...document.querySelectorAll('[role="menu"]:not([inert]) button[role="menuitemradio"]')]
  const select = async title => {
    await click(trigger())
    await click(choices().find(button => button.title === title))
  }
  return { input, get location() { return location }, requests, managed, state, createInput, render, window, document,
    click, choices, select, trigger, press }
}

test('one location has a static summary, a keyboard menu with full paths and permissions, and a settings return target', async context => {
  const long = 'D:\\' + 'directory\\'.repeat(32) + 'read-only'
  const catalog = options([desk, { ...desk, id: 'readonly', root: long, permissions: ['read'] }])
  const { document, trigger, choices, click, managed, press } = await mountLocation(context, catalog)
  assert.equal(trigger().dataset.executionTarget, 'local-only')
  assert.equal(trigger().dataset.environmentId, desk.id)
  assert.match(document.querySelector('.bt-location-static').textContent, /Local.*Notes/u)
  trigger().focus()
  await press('ArrowDown')
  assert.equal(document.activeElement.title, desk.root)
  const readOnly = choices().find(button => button.title === long)
  assert.equal(readOnly.disabled, true)
  assert.ok(readOnly.textContent.includes(long))
  assert.match(readOnly.textContent, /Read access.*Authorization required/u)
  assert.match(choices()[0].textContent, /Read access, Write access/u)
  assert.equal(readOnly.closest('[role="group"]'), choices()[0].closest('[role="group"]'))
  await press('Escape')
  assert.equal(document.activeElement, trigger())
  await click(trigger())
  await click([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === 'Workspaces and devices'))
  assert.equal(managed[0].page, 'workspaces')
  assert.equal(managed[0].trigger, trigger())
  assert.equal(trigger().getAttribute('aria-expanded'), 'false')
})

test('folderless chat accepts ordinary text and a file operation asks for a directory without losing the draft', async context => {
  const fixture = await mountLocation(context, { ...options([]), default: null, directories: [] })
  const { input, trigger, requests } = fixture
  assert.equal(trigger().dataset.executionTarget, 'auto')
  assert.equal(trigger().dataset.environmentId, undefined)
  assert.match(trigger().textContent, /No folder/u)
  assert.deepEqual(fixture.location.request(), { target: 'auto' })
  await act(async () => {
    input.update({ draft: { text: 'Keep my notes' } })
    await input.addFiles([new File(['note'], 'note.txt')], fixture.location.uploadEnvironmentId)
  })
  assert.match(input.getSnapshot().error, /Choose a work directory/u)
  assert.equal(input.getSnapshot().draft.text, 'Keep my notes')
  assert.deepEqual(requests, [])
})

test('the connected read-only menu queries execution options alone and has no management or local picker actions', async context => {
  const fixture = await mountLocation(context, options([desk, build]), { connected: true, canCommand: false })
  const { document, click, trigger, press, input } = fixture
  trigger().focus()
  await press('ArrowDown')
  assert.equal(fixture.location.uploadEnvironmentId, undefined)
  assert.throws(() => fixture.location.request(), /unavailable/u)
  assert.ok(fixture.choices().length >= 2)
  assert.ok(fixture.choices().every(button => button.getAttribute('aria-disabled') === 'true'))
  assert.equal(document.querySelector('[role="menuitem"]'), null)
  assert.equal(document.activeElement.title, desk.root)
  await press('ArrowDown')
  assert.equal(document.activeElement.title, build.root)
  assert.match(document.activeElement.textContent, /Command access/u)
  await click(document.activeElement)
  assert.equal(input.getSnapshot().nextLocation, undefined)
  await press('Escape')
  assert.ok(document.activeElement === trigger())
  assert.deepEqual(fixture.requests.map(item => item.endpoint), ['execution-options'])
})

test('a failed workspace refresh blocks the pinned request until the same device can be verified again', async context => {
  let unavailable = false
  const fixture = await mountLocation(context, options([desk, build]), { responses: {
    'workspace-list': () => {
      if (unavailable) throw new Error('Try later')
      return registry
    },
  } })
  const { input, click, trigger, choices, press } = fixture
  await click(trigger())
  await click(choices().find(item => item.textContent.includes('Team / Web')))
  const pinned = input.getSnapshot().nextLocation
  assert.equal(pinned.deviceIncarnation, remote.deviceIncarnation)
  unavailable = true
  await click(trigger())
  assert.equal(fixture.location.ready, false)
  assert.throws(() => fixture.location.request(), /Could not load workspace targets/u)
  assert.equal(fixture.location.uploadEnvironmentId, undefined)
  await press('Escape')
  unavailable = false
  await click(trigger())
  assert.equal(fixture.location.ready, true)
  assert.equal(input.getSnapshot().nextLocation, pinned)
  assert.deepEqual(fixture.location.request(), { target: 'remote-only', environmentId: build.id,
    projectId: project.id, workspaceId: workspace.id })
  assert.equal(fixture.requests.some(request => request.endpoint === 'send'), false)
})

test('connected refresh failure cannot restore a previously authorized command target', async context => {
  let environments = [desk, build]
  const fixture = await mountLocation(context, options(environments), { connected: true, responses: {
    'execution-options': () => {
      if (!environments) throw new Error('Check authorization')
      return { policy: { defaultTarget: 'local' }, environments }
    },
  } })
  const { click, select, trigger, press, choices } = fixture
  await select(build.root)
  assert.equal(trigger().dataset.executionTarget, 'remote-only')
  assert.equal(trigger().dataset.environmentId, build.id)
  assert.equal(fixture.location.request().environmentId, build.id)
  environments = [desk]
  await click(trigger())
  assert.equal(fixture.location.ready, false)
  assert.throws(() => fixture.location.request(), /Unavailable work directory/u)
  await press('Escape')
  environments = null
  await click(trigger())
  assert.equal(choices().length, 0)
  assert.throws(() => fixture.location.request(), /Check authorization/u)
  assert.ok(fixture.requests.every(item => item.endpoint === 'execution-options'))
})

test('a failed upload and rejected send keep the selection, and a lost receipt consumes it only once on reconnect', async context => {
  let uploads = 0
  let writes = 0
  const admitted = new Map()
  const fixture = await mountLocation(context, options([desk, build]), { responses: {
    'attachment-upload': request => {
      if (++uploads === 1) throw new Error('Try upload again')
      return { id: 'note', environmentId: request.environmentId, name: request.name, bytes: 1 }
    },
    send: request => {
      if (++writes === 1) throw Object.assign(new Error('Invalid input'), { code: 'INVALID_INPUT' })
      admitted.set(request.commandId, { messageId: 'once', status: 'queued' })
      throw Object.assign(new Error('Lost receipt'), { code: 'NETWORK' })
    },
    history: request => ({ ...request, receipt: admitted.get(request.commandId) }),
  } })
  const { input, requests, select } = fixture
  await select(build.root)
  const choice = input.getSnapshot().nextLocation
  const text = 'Review this file.'
  await act(async () => {
    input.update({ draft: { text } })
    await input.addFiles([new File(['1'], 'note.txt')], fixture.location.uploadEnvironmentId)
  })
  const failed = input.getSnapshot().attachments[0]
  assert.equal(failed.phase, 'failed')
  assert.equal(input.getSnapshot().nextLocation, choice)
  await act(async () => input.retryAttachment(failed, fixture.location.uploadEnvironmentId))
  const send = () => input.send({ text, ...fixture.location.request() })
  await act(async () => assert.rejects(send(), /Invalid input/u))
  assert.equal(input.getSnapshot().nextLocation, choice)
  assert.equal(input.getSnapshot().draft.text, text)
  await act(async () => assert.rejects(send(), /Lost receipt/u))
  assert.equal(input.getSnapshot().nextLocation, choice)
  const pending = input.pendingRequest().request
  assert.equal(pending.environmentId, build.id)
  assert.equal(pending.expectedPairedAt, build.pairedAt)
  assert.deepEqual(pending.attachments, ['note'])
  assert.equal(Object.hasOwn(pending, 'root'), false)
  assert.equal(Object.hasOwn(pending, 'deviceId'), false)
  const next = { text: 'Next draft' }
  await act(async () => {
    input.update({ draft: next })
    await input.reconcile([])
    await input.reconcile([])
  })
  assert.equal(input.getSnapshot().nextLocation, null)
  assert.equal(input.getSnapshot().draft, next)
  assert.equal(fixture.location.environmentId, desk.id)
  assert.equal(admitted.size, 1)
  assert.equal(writes, 2)
  assert.deepEqual(requests.filter(item => item.endpoint === 'history').map(item => item.payload.commandId), [pending.commandId])
  assert.ok(requests.filter(item => ['send', 'attachment-upload'].includes(item.endpoint)).every(item => item.payload.environmentId === build.id))
  await select(build.root)
  await act(async () => acceptMainLocation(input))
  assert.equal(fixture.location.environmentId, build.id)
})

test('a receipt in another conversation cannot clear a later choice, even on the same device', async context => {
  const receipt = Promise.withResolvers()
  const fixture = await mountLocation(context, options([desk, build]), { responses: { send: () => receipt.promise } })
  const { input, select, createInput, render } = fixture
  await select(build.root)
  let sending
  await act(async () => { sending = input.send({ text: 'Check remote', ...fixture.location.request() }) })
  const other = createInput('other')
  await render(other)
  assert.equal(fixture.location.environmentId, desk.id)
  await select(build.root)
  const next = { ...input.getSnapshot().nextLocation }
  await act(async () => {
    input.update({ nextLocation: next })
    receipt.resolve({ messageId: 'accepted', status: 'running' })
    await sending
  })
  assert.equal(input.getSnapshot().nextLocation, next)
  assert.equal(other.getSnapshot().nextLocation.environmentId, build.id)
  assert.equal(fixture.requests.filter(item => item.endpoint === 'send').length, 1)
})

test('a late workspace read cannot replace a newer pairing check or an active input', async context => {
  const delayed = Promise.withResolvers()
  let count = 0
  const fixture = await mountLocation(context, options([desk, build]), { responses: {
    'workspace-list': () => ++count === 1 ? delayed.promise : { ...registry, targets: [{ ...remote, pairedAt: 20 }] },
  } })
  const { window, click, trigger, choices, createInput, render } = fixture
  await click(trigger())
  await act(async () => window.dispatchEvent(new window.CustomEvent(workspaceChanged, { detail: 'fixture' })))
  await act(async () => delayed.resolve(registry))
  const changed = choices().find(button => button.textContent.includes('Team / Web'))
  assert.equal(changed.disabled, true)
  assert.match(changed.textContent, /Device changed/u)
  await render(createInput('other'))
  assert.equal(choices().length, 0)
  assert.equal(fixture.location.environmentId, desk.id)
})
