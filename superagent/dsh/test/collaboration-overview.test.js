import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { CollaborationOverview, collaborationLanding } from '../src/client/collaboration-overview.js'
import { collaborationOverviewZh, collaborationOverviewZhTw } from '../src/client/collaboration-overview-locales.js'
import { chooseMenu } from './helpers/menu-select.js'

const binding = { instanceId: 'personal', conversationId: 'home', mainId: 'main-home' }
const work = { instanceId: 'personal', conversationId: 'other', mainId: 'main-other', workBriefId: 'brief',
  workItemId: 'work', ticketId: 'ticket', generation: 'g2', directionVersion: 3 }
const question = { id: 'question:a', kind: 'question', title: 'Which build?', attentionId: 'a', attentionVersion: 2, assignmentId: 'assignment' }
const approval = { id: 'approval:b', kind: 'approval', title: 'Publish preview', approvalId: 'b' }
const result = { reportId: 'report', resultVersion: 'v2', createdAt: 10 }
const row = { id: 'work:work', title: 'Review build', work, decisions: [question, approval], result,
  blocked: true, delivery: 'unknown', conversationTitle: 'Release', projectName: 'Desktop', createdAt: 1 }
const counts = { questions: 2, workItems: 1, resultVersions: 1, runningWorkers: 0 }
const summary = { instanceId: binding.instanceId, conversationId: binding.conversationId, scope: 'project', position: 15,
  projectId: 'project', hasProject: true, recentConversationId: 'other', counts, sections: [{ id: 'decisions', total: 1, items: [row] }] }

async function mount(context, call = async () => summary, initial = {}) {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true })
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const opened = []
  const requests = []
  const revoked = []
  const props = { binding, position: 15, scopeKey: 'local',
    async call(endpoint, payload) { requests.push({ endpoint, payload }); return call(payload) },
    onOpen(target, trigger) { opened.push({ target, trigger }) },
    onRevoked(error) { revoked.push(error.code) },
  }
  const render = updates => act(async () => root.render(h(CollaborationOverview, Object.assign(props, updates))))
  await render(initial)
  const click = node => act(async () => { node.focus(); node.click() })
  const select = scope => chooseMenu(document.querySelector('.bt-collab-head [aria-haspopup="menu"]'), scope)
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  return { document, opened, requests, revoked, render, click, select, button }
}

test('explicit targets win, new conversations open Main and resume keeps the existing page', () => {
  for (const kind of ['notification', 'search', 'deep-link']) {
    const target = { kind, workItemId: 'item' }
    assert.deepEqual(collaborationLanding({ reason: 'cold', target, summary }), { route: 'target', target })
  }
  assert.deepEqual(collaborationLanding({ reason: 'new', summary }), { route: 'main' })
  for (const reason of ['wake', 'reconnect']) assert.deepEqual(collaborationLanding({ reason, summary }), { route: 'keep' })
  for (const key of Object.keys(counts)) {
    assert.deepEqual(collaborationLanding({ reason: 'cold', summary: { counts: { [key]: 1 } } }), { route: 'collaboration' })
  }
  assert.deepEqual(collaborationLanding({ reason: 'cold', summary: { counts: {}, recentConversationId: 'last' } }),
    { route: 'main', conversationId: 'last' })
  assert.deepEqual(collaborationLanding({ reason: 'cold' }), { route: 'main' })
})

test('one expanded work item opens each exact object without changing the Main input target', async context => {
  const { requests, document, opened, click, button } = await mount(context)
  assert.deepEqual(requests, [{ endpoint: 'collaboration-summary', payload: { instanceId: 'personal', conversationId: 'home', scope: 'project' } }])
  assert.deepEqual([...document.querySelectorAll('dd')].map(node => node.textContent), ['2', '1', '1', '0'])
  assert.equal(document.querySelectorAll('article').length, 1)
  assert.equal(button(row.title).getAttribute('aria-expanded'), 'true')
  assert.match(document.body.textContent, /Desktop · Release/u)
  assert.match(document.body.textContent, /Delivery needs reconciliation/u)
  const targets = [
    { ...work, kind: 'question', attentionId: 'a', attentionVersion: 2, assignmentId: 'assignment' },
    { ...work, kind: 'approval', approvalId: 'b' },
    { ...work, kind: 'result', reportId: 'report', resultVersion: 'v2' },
    { ...work, kind: 'work' },
    { instanceId: 'personal', conversationId: 'other', mainId: 'main-other', kind: 'conversation' },
  ]
  for (const target of targets) {
    const trigger = document.querySelector(`[data-collab-action="${target.kind}"]`)
    await click(trigger)
    assert.deepEqual(opened.at(-1).target, target)
    assert.equal(opened.at(-1).trigger, trigger)
  }
  assert.equal(button('Back to Main'), undefined)
  assert.equal(requests.length, 1)
  assert.equal(binding.conversationId, 'home')
})

test('a matching cold-start page is used once, even across rerenders, refresh and an authorization change', async context => {
  const fresh = { ...summary, sections: [] }
  const { document, requests, render, click, button } = await mount(context, async () => fresh, { initialSummary: summary })
  assert.ok(document.querySelector('[data-workbench-ready="collaboration"] [data-collab-action]'))
  assert.equal(requests.length, 0)
  assert.equal(button(row.title).getAttribute('aria-expanded'), 'true')
  await render({ initialSummary: fresh })
  assert.ok(button(row.title))
  assert.equal(requests.length, 0)
  await click(button('Refresh'))
  assert.equal(requests.length, 1)
  assert.match(document.body.textContent, /No pending work/u)
  await render({ initialSummary: summary, scopeKey: 'another-reader' })
  assert.equal(requests.length, 2)
  assert.equal(button(row.title), undefined)
})

for (const [field, value] of [['scope', 'all'], ['instanceId', 'elsewhere'], ['conversationId', 'foreign']]) {
  test(`a mismatched cold-start ${field} is discarded before rendering`, async context => {
    const { requests, button } = await mount(context, async () => ({ ...summary, sections: [] }),
      { initialSummary: { ...summary, [field]: value } })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].payload.scope, 'project')
    assert.equal(button(row.title), undefined)
  })
}

test('explicit all-project startup reuses a matching summary and switching scope always reads again', async context => {
  const { requests, select, document } = await mount(context, async ({ scope }) => ({ ...summary, scope }),
    { initialSummary: { ...summary, scope: 'all' }, initialScope: 'all' })
  assert.equal(document.querySelector('.bt-collab-head [aria-haspopup="menu"]').dataset.value, 'all')
  assert.equal(requests.length, 0)
  await select('conversation')
  await select('all')
  assert.deepEqual(requests.map(request => request.payload.scope), ['conversation', 'all'])
})

test('new journal positions preserve focus and the selected work until an explicit refresh', async context => {
  const next = { ...row, id: 'work:second', title: 'Check second', work: { ...work, workItemId: 'second' }, decisions: [] }
  let position = 15
  const { document, requests, render, click, button } = await mount(context, async () => ({ ...summary, position,
    sections: [...summary.sections, { id: 'review', total: 1, items: [next] }] }))
  assert.equal(button(next.title).getAttribute('aria-expanded'), 'false')
  await click(button(next.title))
  const focus = document.activeElement
  await render({ position: 16 })
  assert.equal(document.activeElement, focus)
  assert.equal(requests.length, 1)
  assert.equal(document.querySelector('[role=status]').textContent, 'New changes available')
  position = 16
  await click(button('Refresh'))
  assert.equal(requests.length, 2)
  assert.equal(button(next.title).getAttribute('aria-expanded'), 'true')
  assert.equal(document.querySelector('[role=status]').textContent, '')
})

test('a page can continue the same work item and then load a new row without duplicating either', async context => {
  const page = (items, cursor) => ({ ...summary, sections: [{ id: 'decisions', total: 2, items, cursor }] })
  const { document, requests, click, button } = await mount(context, async ({ after }) => {
    if (!after) return page([{ ...row, decisions: [question] }], 'first')
    if (after === 'first') return page([{ ...row, decisions: [approval] }], 'second')
    return page([{ ...row, id: 'work:next', work: { ...work, workItemId: 'next' }, title: 'Next decision' }])
  })
  await click(button('Load more'))
  assert.equal(document.querySelectorAll('article').length, 1)
  assert.equal(document.querySelectorAll('[data-collab-action=approval]').length, 1)
  await click(button('Load more'))
  assert.equal(document.querySelectorAll('article').length, 2)
  assert.equal(document.activeElement, button('Next decision'))
  assert.equal(button('Load more'), undefined)
  assert.deepEqual(requests.at(-1).payload, { instanceId: 'personal', conversationId: 'home', scope: 'project', section: 'decisions', after: 'second' })
})

test('scope and credential changes discard delayed reads and revocation clears all visible data', async context => {
  const pending = Promise.withResolvers()
  let denied = false
  const { document, select, render, revoked, button } = await mount(context, async ({ scope }) => {
    if (denied) throw Object.assign(new Error('Private diagnostic'), { code: 'CLIENT_REVOKED' })
    if (scope === 'all') return pending.promise
    return { ...summary, scope, sections: scope === 'project' ? summary.sections : [] }
  })
  await select('all')
  assert.equal(button(row.title), undefined)
  assert.equal(document.querySelector('[data-workbench-ready]'), null)
  await select('conversation')
  await act(async () => pending.resolve({ ...summary, scope: 'all' }))
  assert.equal(document.querySelector('.bt-collab-head [aria-haspopup="menu"]').dataset.value, 'conversation')
  assert.match(document.body.textContent, /No pending work/u)
  await select('project')
  assert.ok(button(row.title))
  denied = true
  await render({ scopeKey: 'revoked' })
  assert.deepEqual(revoked, ['CLIENT_REVOKED'])
  assert.equal(document.querySelector('[data-workbench-ready]'), null)
  assert.doesNotMatch(document.body.textContent, /Review build|Private diagnostic|Desktop/u)
  assert.equal(button('Retry'), undefined)
})

test('a failed read is retryable and an authorized background preparation opens by run ID', async context => {
  let failed = true
  const { select, click, button, opened } = await mount(context, async ({ scope }) => {
    if (failed) throw new Error('Unavailable')
    return { ...summary, scope, sections: scope === 'all' ? [{ id: 'preparations', total: 1,
      items: [{ id: 'preparation:run', runId: 'run', title: 'Review daily draft', decisions: [] }] }] : [] }
  })
  failed = false
  await click(button('Retry'))
  await select('all')
  await click(button('Review preparation'))
  assert.deepEqual(opened[0].target, { instanceId: 'personal', kind: 'preparation', runId: 'run' })
})

test('current conversation Workers page by execution and refresh after going offline without changing Main', async context => {
  const current = { ...work, ...binding, assignmentId: 'a2', generation: 'g2' }
  const reviewed = { id: 'work', title: 'Release', work: current, group: 'review', result }
  const child = { id: 'child', title: 'Release', work: { ...current, workItemId: 'child', ticketId: 'child-ticket' },
    group: 'internal', reason: 'worker-background' }
  let offline = false
  const { document, select, click, opened, requests, button } = await mount(context, async ({ scope, after }) => {
    if (offline) throw new Error('Offline')
    return { ...summary, scope, sections: [], workers: { counts: { review: 1, internal: 1 },
      ...(after ? { items: [child] } : { items: [reviewed], cursor: 'more' }) } }
  })
  assert.equal(document.querySelector('[data-worker-summary]'), null)
  await select('conversation')
  const list = document.querySelector('[data-worker-summary]')
  assert.match(list.textContent, /Ready for acceptance · 1/u)
  await click(list.querySelector('[data-open-work=work]'))
  assert.deepEqual(opened[0].target, { ...current, kind: 'result', reportId: result.reportId, resultVersion: result.resultVersion })
  await click(button('More workers'))
  assert.equal(requests.at(-1).payload.section, 'workers')
  assert.equal(requests.at(-1).payload.after, 'more')
  assert.equal(document.activeElement.dataset.openWork, 'child')
  assert.match(list.textContent, /Waiting for background work/u)
  offline = true
  await click(button('Refresh'))
  assert.equal(list.querySelector('[data-open-work]').disabled, true)
  offline = false
  await act(async () => document.defaultView.dispatchEvent(new window.Event('online')))
  assert.equal(list.querySelector('[data-open-work]').disabled, false)
  assert.equal(list.querySelectorAll('[data-open-work]').length, 1)
  await select('all')
  assert.equal(document.querySelector('[data-worker-summary]'), null)
})

test('both locales preserve every overview label and role substitution', () => {
  assert.deepEqual(Object.keys(collaborationOverviewZhTw).sort(), Object.keys(collaborationOverviewZh).sort())
  for (const dict of [collaborationOverviewZh, collaborationOverviewZhTw]) {
    for (const [key, value] of Object.entries(dict)) {
      assert.ok(value.trim())
      assert.deepEqual(value.match(/\{\w+\}/gu), key.match(/\{\w+\}/gu))
    }
  }
})
