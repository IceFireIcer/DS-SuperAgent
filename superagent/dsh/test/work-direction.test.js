import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { WorkDirection } from '../src/client/work-direction.js'
import { directionSession, tooLarge } from '../src/client/work-direction-state.js'
import { workDirectionZh, workDirectionZhTW } from '../src/client/work-direction-i18n.js'

const detail = { instanceId: 'fixture', mainId: 'owner', conversationId: 'main', workBriefId: 'release',
  workItemId: 'installer', ticketId: 'install', goal: 'Verify Windows installer', intake: 'accepted', directionVersion: 1,
  assignment: { id: 'worker', sessionId: 'session', generation: 'g1', revision: 1 },
  directionHistory: { scope: 'local', canFollowUp: true, current: 'Test installation', entries: [], peers: [] } }
const text = '保留 Windows 10 支持'
const event = { preventDefault() {} }
const receipt = { kind: 'follow-up', id: 'accepted', version: 2, attached: true, text, status: 'processing' }

test('lost confirmation reads the exact command before any retry and restores it on reopen', async () => {
  const writes = []
  let available = false
  async function call(endpoint, request) {
    if (endpoint === 'work-follow-up') {
      writes.push(request)
      throw new Error('connection lost')
    }
    assert.equal(endpoint, 'work-detail')
    assert.equal(request.directionCommandId, writes[0].commandId)
    assert.equal(request.directionHistory, true)
    if (!available) return detail
    return { ...detail, directionVersion: 2, directionHistory: { ...detail.directionHistory,
      current: text, receipt, entries: [receipt], checkedCommandId: request.directionCommandId } }
  }
  const session = directionSession({ detail, call })
  await session.sync(detail)
  session.edit(text)
  await session.submit(event)
  assert.equal(session.state.getSnapshot().uncertain, true)
  await session.submit(event)
  session.dispose()
  available = true
  const reopened = directionSession({ detail, call })
  await reopened.sync(detail)
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0], { instanceId: 'fixture', conversationId: 'main', workItemId: 'installer', ticketId: 'install',
    text, expectedTicketVersion: 1, expectedGeneration: 'g1', commandId: writes[0].commandId })
  assert.equal(reopened.state.getSnapshot().draft, '')
  assert.equal(reopened.state.getSnapshot().saved.id, receipt.id)
})

test('only confirmed missing receipts can retry, changed generations require review, and revocation hides the old page', async () => {
  const writes = []
  let denied = false
  const session = directionSession({ detail, call: async (endpoint, request) => {
    if (denied) throw Object.assign(new Error('restricted'), { code: 'CLIENT_REVOKED' })
    if (endpoint === 'work-follow-up') {
      writes.push(request)
      throw new Error('lost')
    }
    return { ...detail, assignment: writes.length === 1 ? detail.assignment : { ...detail.assignment, revision: 2, generation: 'g2' },
      directionHistory: { ...detail.directionHistory, checkedCommandId: request.directionCommandId } }
  } })
  await session.sync(detail)
  session.edit(text)
  await session.submit(event)
  assert.equal(session.state.getSnapshot().retry, true)
  await session.submit(event)
  assert.deepEqual(writes[0], writes[1])
  assert.equal(session.state.getSnapshot().stale, true)
  assert.equal(session.state.getSnapshot().draft, text)
  await session.submit(event)
  assert.equal(writes.length, 2)
  session.edit(text, true)
  await session.submit(event)
  assert.equal(writes[2].expectedGeneration, 'g2')
  assert.notEqual(writes[2].commandId, writes[0].commandId)
  denied = true
  await session.load()
  assert.equal(session.state.getSnapshot().data, undefined)
  assert.equal(session.state.getSnapshot().draft, '')
  assert.ok(tooLarge('测'.repeat(11000)))
})

test('the panel shows history by version, keeps the parallel result and ignores late reads for another item', async context => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const { document } = dom.window
  const globals = { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const late = Promise.withResolvers()
  const call = () => late.promise
  const render = (data, readOnly = false) => act(async () => root.render(h(WorkDirection, { detail: data, readOnly, call })))
  const history = { ...detail.directionHistory, current: text, entries: [receipt,
    { kind: 'report', id: 'late', version: 1, current: false, result: 'Windows 11 only' }],
  peers: [{ workItemId: 'docs', version: 1, goal: 'Review docs', result: 'Guide verified' }] }
  await render({ ...detail, directionVersion: 2, directionHistory: history })
  assert.match(document.querySelector('[data-direction-version="2"]').textContent, /Being processed/)
  assert.match(document.querySelector('[data-direction-version="1"]').textContent, /Windows 11 only/)
  assert.match(document.querySelector('[data-direction-peer="docs"]').textContent, /Guide verified/)
  assert.ok(document.querySelector('textarea'))
  await act(async () => document.querySelector('button').click())
  await render({ ...detail, workItemId: 'docs', ticketId: 'guide', goal: 'Review docs' }, true)
  await act(async () => late.resolve(detail))
  assert.equal(document.querySelector('textarea'), null)
  assert.doesNotMatch(document.body.textContent, /Windows/)
  assert.equal(document.querySelector('[data-direction-panel]').dataset.directionPanel, 'docs')
  assert.equal(workDirectionZh['Being processed'], '正在处理')
  assert.equal(workDirectionZhTW['Being processed'], '正在處理')
})
