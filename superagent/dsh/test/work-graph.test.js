import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createSource } from '../src/client/sources.js'
import { createBoardPosition, WorkBoard, WORK_BOARD_CSS } from '../src/client/work-board.js'
import { workGraphZh, workGraphZhTW } from '../src/client/work-graph-i18n.js'

const instanceId = 'personal'
function page(count = 7) {
  const items = Array.from({ length: count }, (_, index) => {
    const id = String(index + 1)
    return { id, workBriefId: 'release', conversationId: 'builds', conversationTitle: 'Builds', mainId: 'main-builds',
      goal: `Verify ${id}`, generation: `g-${id}`, ticketId: `ticket-${id}`, directionVersion: 2,
      status: index ? 'running' : 'reported', state: index ? 'running' : 'review',
      ...(index ? {} : { reportId: 'ready', resultReview: { reportId: 'ready', verification: 'passed', total: 2, passed: 2 } }) }
  })
  const branches = items.map(({ id, ...row }, index) => ({ ...row, workItemId: id, briefTitle: 'Release together',
    routerObservationId: 'router', worker: { id: `assignment-${id}`, generation: row.generation, observationId: `observer-${id}` },
    subscriptions: index ? [] : ['Thread 1'], ...(index ? {} : { result: { reportId: 'ready', updateId: 'update' } }),
    dependencies: index === count - 1 && index ? [{ workItemId: '1', ticketId: 'ticket-1', requiredVersion: 1, currentVersion: 2,
      requiredReportId: 'expired', status: 'changed' }] : [] }))
  return { items, graph: { instanceId, dependenciesAvailable: true, branches }, total: count, anchor: 'visible', position: 8 }
}

async function mount(t, snapshot, props = {}) {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true })
  Object.defineProperty(window, 'innerWidth', { value: 1000 })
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
  const position = createBoardPosition()
  position.change({ scope: 'all', query: 'Verify', sort: 'oldest', projectId: 'desktop' })
  const published = []
  const context = { instanceId, conversationId: 'here', call: async () => snapshot, publish: items => published.push(items) }
  await position.refresh(context)
  const roles = []
  const opened = []
  const sources = []
  const sections = []
  const selected = createSource(null)
  const selection = createSource(null)
  const details = { selected, selection, showSection: section => sections.push(section),
    openSource: (target, node) => sources.push({ target, node }) }
  function onOpenWork(node, item, source) {
    opened.push({ node, item, source })
    selected.set(item.workItemId)
    if (!selection.getSnapshot()?.pinned) selection.set({ target: item })
  }
  await act(async () => root.render(h(WorkBoard, { instanceId, scopeKey: 'reader', position, details,
    onOpenRole: card => roles.push(card), onOpenWork, ...props })))
  const button = text => [...document.querySelectorAll('button')].find(node => node.textContent === text)
  const click = target => act(async () => (typeof target === 'string' ? button(target) : target).click())
  const row = id => document.querySelector(`[data-work-item-id="${id}"]`)
  return { window, document, position, context, published, roles, opened, sources, sections, selected, selection, row, button, click }
}

test('the real board switches between four views on the same page, opens evidence and preserves selection, filters and focus', async t => {
  const snapshot = page(2)
  const requests = []
  const { document, position, window, row, click, roles, sections, opened, published, selected, selection } = await mount(t, snapshot, {
    async call(endpoint, request) {
      requests.push({ endpoint, request })
      return { work: snapshot.items.map(({ id, status }) => ({ id, status })), observedAt: 500, start: 0, total: 1,
        items: [{ id: 'event', workItemId: '1', type: 'point', at: 220, role: 'worker', kind: 'report' }] }
    },
  })
  const criteria = position.criteria.getSnapshot()
  assert.equal(window.innerWidth, 1000)
  assert.match(row('1').textContent, /2 of 2 passed/u)
  await click('Board')
  assert.equal(row('1').querySelector('.bt-result-summary').dataset.resultReport, 'ready')
  await click('Graph')
  assert.equal(document.querySelectorAll('.bt-graph-branch').length, 2)
  for (const relation of ['delegation', 'dependency', 'subscription', 'result']) {
    assert.ok(document.querySelector(`[data-relation=${relation}]`))
  }
  assert.match(row('2').textContent, /Requires v1 · current v2.*Version changed.*expired/u)
  await click('Main')
  await click('Router')
  await click(row('2').querySelector('[data-role=worker]'))
  assert.deepEqual(roles.map(card => card.role), ['main', 'router', 'worker'])
  assert.equal(roles[0].conversationId, 'builds')
  assert.equal(roles[1].observationId, 'router')
  assert.equal(roles[2].generation, 'g-2')
  assert.equal(roles[2].ticketId, 'ticket-2')
  assert.equal(roles[2].workItemId, '2')
  assert.equal(roles[2].observationId, 'observer-2')
  selection.set({ pinned: true, target: snapshot.items[1] })
  await click('View result evidence')
  assert.deepEqual(sections, [])
  selection.set(null)
  await click('View result evidence')
  assert.deepEqual(sections, ['resultReview'])
  assert.equal(opened.at(-1).item.workItemId, '1')
  assert.equal(opened.at(-1).source, position)
  await click('Parallel timeline')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].endpoint, 'work-timeline')
  assert.deepEqual(requests[0].request.items, snapshot.items.map(({ id, mainId, conversationId, workBriefId, ticketId }) =>
    ({ workItemId: id, mainId, conversationId, workBriefId, ticketId })))
  assert.equal(row('1').getAttribute('aria-current'), 'true')
  await click(row('1'))
  assert.deepEqual(sections, ['resultReview', 'resultReview'])
  await click('Graph')
  assert.equal(row('1').dataset.selected, 'true')
  await click(row('2').querySelector('.bt-graph-original'))
  assert.equal(position.mode.getSnapshot(), 'list')
  assert.equal(document.activeElement, row('2'))
  assert.equal(selected.getSnapshot(), '2')
  assert.equal(position.criteria.getSnapshot(), criteria)
  assert.equal(published.length, 1)
})

test('graph links preserve the authorized Ticket and version, exit full screen and disappear with the source grant', async t => {
  const snapshot = page(2)
  const sourceEvents = [4, 3, 2, 1].map(version => ({ eventId: 'comment-' + version, sourceInstanceId: 'github:acme/demo',
    version: { value: String(version) }, type: version === 4 ? 'deleted' : 'edited', current: false }))
  Object.assign(snapshot.graph.branches[0], { sourceEvents, sourceEventCount: 4, sourceIncomplete: true })
  const { document, position, click, row, sources, selected } = await mount(t, snapshot)
  await click('Graph')
  const list = () => row('1').querySelector('[data-graph-source]')
  assert.equal(list().textContent, 'Source events · 4')
  assert.equal(row('2').querySelector('[data-graph-source]'), null)
  assert.match(row('1').textContent, /Counts may be incomplete/u)
  const versions = row('1').querySelectorAll('[data-graph-source-event]')
  assert.equal(versions.length, 3)
  assert.equal(versions[0].textContent, 'github:acme/demo · Version 4 · Withdrawn')
  assert.match(versions[1].textContent, /Version 3 · Historical version/u)
  await click(versions[1])
  assert.deepEqual(sources[0].target, { ticketId: 'ticket-1', eventId: 'comment-3' })
  assert.equal(sources[0].node, versions[1])
  assert.equal(selected.getSnapshot(), '1')
  await click('Full screen')
  const anchor = list()
  await click(anchor)
  assert.equal(document.querySelector('dialog'), null)
  assert.deepEqual(sources[1].target, { ticketId: 'ticket-1' })
  assert.equal(sources[1].node, anchor)
  await act(async () => position.page.set(page(2)))
  assert.equal(list(), null)
  assert.doesNotMatch(document.body.textContent, /github:acme|Version 3|Counts may be incomplete/u)
})

test('seven assignments collapse into keyboard-operable groups, cross-branch links restore focus and ordered reading is equivalent', async t => {
  const { window, document, row, click, selected, button } = await mount(t, page())
  await click('Graph')
  const groups = () => [...document.querySelectorAll('.bt-graph-group h2 button')]
  assert.equal(groups().length, 2)
  assert.equal(document.querySelectorAll('.bt-graph-branch').length, 0)
  await click(groups()[1])
  assert.equal(row('1'), null)
  await click(row('7').querySelector('[data-dependency] button'))
  assert.equal(document.activeElement, row('1').querySelector('.bt-graph-work'))
  assert.equal(selected.getSnapshot(), '1')
  await click(groups()[0])
  assert.equal(row('1'), null)
  await act(async () => selected.set('2'))
  assert.equal(row('2').dataset.selected, 'true')
  await click('Ordered list')
  assert.deepEqual([...document.querySelectorAll('.bt-graph-work')].map(node => node.dataset.openWork), ['1', '2', '3', '4', '5', '6', '7'])
  assert.equal(document.querySelectorAll('[data-role=worker]').length, 7)
  assert.ok(row('7').querySelector('[data-dependency=changed]'))
  await click('Full screen')
  const dialog = document.querySelector('dialog[open]')
  assert.ok(dialog)
  assert.equal(document.activeElement, button('Exit full screen'))
  await act(async () => { dialog.dispatchEvent(new window.Event('cancel', { cancelable: true })) })
  assert.equal(document.querySelector('dialog'), null)
  assert.equal(document.activeElement, button('Full screen'))
  assert.deepEqual(Object.keys(workGraphZh), Object.keys(workGraphZhTW))
  assert.equal(workGraphZh.Graph, '关系图')
  assert.equal(workGraphZhTW.Graph, '關係圖')
  assert.match(WORK_BOARD_CSS, /\.bt-graph-edge\[data-relation=dependency\]/u)
  assert.match(WORK_BOARD_CSS, /\.bt-timeline-scroll/u)
})

test('an authorized prerequisite outside the filter reopens its own page and restores the original branch by keyboard', async t => {
  const snapshot = page(2)
  snapshot.items.reverse()
  snapshot.graph.branches.reverse()
  const target = snapshot.graph.branches[0]
  target.dependencies = []
  target.plan = { revision: 2, impact: { scope: 'direct', action: 'recheck' },
    links: [{ workItemId: '1', goal: 'Verify 1', artifact: 'contract.txt', condition: 'verified',
      requiredVersion: 2, currentVersion: 2, status: 'satisfied', reported: true, available: true, passed: true }],
    references: [{ mode: 'reference', kind: 'work' }, { mode: 'interface', kind: 'work' }] }
  const filtered = { ...snapshot, items: snapshot.items.slice(0, 1), total: 1,
    graph: { ...snapshot.graph, branches: [target] } }
  const { document, window, click, row, context, position } = await mount(t, filtered)
  const seen = []
  context.call = async (_endpoint, payload) => {
    seen.push(payload)
    return payload.focusItem ? snapshot : filtered
  }
  assert.match(row('2').textContent, /Plan v2.*Recheck required.*contract.txt.*Must pass verification.*Verification passed.*Reference only.*Interface subscription/u)
  await click('Graph')
  await click(row('2').querySelector('[data-prerequisite]'))
  assert.equal(seen[0].focusItem, '1')
  assert.equal(seen[0].scope, 'all')
  assert.equal(document.activeElement, row('1').querySelector('.bt-graph-work'))
  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  assert.equal(document.activeElement, row('2').querySelector('.bt-graph-work'))
  await click('Back to filtered work')
  assert.equal(document.activeElement, row('2').querySelector('.bt-graph-work'))
  assert.equal(seen[1].query, 'Verify')
  assert.equal(seen[1].projectId, 'desktop')
  assert.equal(seen[1].after, 'visible')
  assert.equal(position.previousPage, undefined)
})

test('stale graph metadata cannot repopulate another generation, scope or subset, and revoking a timeline clears the board', async t => {
  const snapshot = page(2)
  const errors = []
  const { document, position, click, context, published } = await mount(t, snapshot, {
    call: async () => { throw Object.assign(new Error('Access denied'), { code: 'CLIENT_REVOKED' }) },
    onRevoked: error => errors.push(error.code) > 0,
  })
  await click('Graph')
  assert.match(document.body.textContent, /Release together/u)
  const late = page(2)
  late.position = 7
  late.graph.branches[0].briefTitle = 'Outdated'
  await act(async () => position.refresh({ ...context, call: async () => late }))
  assert.doesNotMatch(document.body.textContent, /Outdated/u)
  for (const update of [
    { items: [{ ...snapshot.items[0], generation: 'retry' }, snapshot.items[1]] },
    { graph: { ...snapshot.graph, instanceId: 'different' } },
    { items: [snapshot.items[1]], total: 1 },
  ]) {
    await act(async () => position.page.set({ ...snapshot, ...update }))
    assert.doesNotMatch(document.body.textContent, /Release together|Thread 1|expired|result evidence/u)
    assert.match(document.body.textContent, /Relationship details are unavailable/u)
  }
  assert.doesNotMatch(document.body.textContent, /Verify 1/u)
  await click('Parallel timeline')
  assert.deepEqual(errors, ['CLIENT_REVOKED'])
  assert.equal(published.at(-1), null)
  assert.equal(position.page.getSnapshot().items, null)
  assert.equal(position.page.getSnapshot().graph, undefined)
  assert.equal(position.criteria.getSnapshot().query, '')
  assert.equal(document.querySelector('.bt-board-footer'), null)
  assert.doesNotMatch(document.body.textContent, /Verify|Release together|Builds|Thread 1/u)
})
