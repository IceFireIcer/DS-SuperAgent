import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { createSource } from '../src/client/sources.js'
import { mountProduct } from './helpers/mount-product.js'
import { chooseMenu } from './helpers/menu-select.js'

const message = { id: 'request', sequence: 7, role: 'user', text: 'Check both builds', status: 'completed' }
const reader = { connected: true, address: 'host', instanceId: 'fixture', client: { id: 'reader', label: 'Reader' }, capabilities: ['read'] }

function card(id, version = 2, revision = 1) {
  const ticketId = `ticket-${id}`
  return { brief: { id: 'brief', workItemId: id, mainMessageId: message.id, goal: `Verify ${id}`, planned: true },
    receipt: { status: 'accepted', ticketId }, status: 'running',
    control: { workItemId: id, ticketId, ticketVersion: version, permissions: {},
      assignment: { id: `assignment-${revision}`, state: 'running', generation: `generation-${revision}`, sessionId: 'worker', revision } },
    progress: { running: true, verification: 'missing', deliveries: [] } }
}

function detail(payload, version = 2, revision = 1) {
  const work = card(payload.workItemId, version, revision)
  return { ...payload, goal: work.brief.goal, briefGoal: 'Release', constraints: 'Windows', acceptanceCriteria: 'Start the app',
    directionVersion: version, direction: { text: `Check version ${version}` }, assignment: work.control.assignment,
    environment: { kind: 'remote', id: 'lab' }, project: { workspaceName: 'Apps', projectName: 'Desktop' },
    status: 'running', nextStep: 'Record results', messageId: message.id, messageSequence: message.sequence }
}

function history(works = [card('A'), card('B')], messages = [message]) {
  return { mainSessionId: 'main-fixture', mainId: 'main', generation: 1, works, messages, health: { state: 'ready' } }
}

const board = () => ({ items: ['A', 'B'].map((id, index) => ({ id, workBriefId: 'brief', ticketId: `ticket-${id}`,
  goal: `Verify ${id}`, directionVersion: 2, status: 'running', state: 'running', createdAt: index })) })

async function setup(context, { responses, ...options } = {}) {
  const app = await mountProduct(context, { ...options, responses: {
    'main-conversations': () => ({ items: [{ conversationId: 'main', title: 'Review' }] }), history: () => history(), 'work-board': board,
    'work-detail': payload => detail(payload), ...responses } })
  const { document, act, window, click, requests } = app
  const open = async id => {
    const button = document.querySelector(`[data-open-work="${id}"]`)
    const disclosure = button.closest('details')
    if (disclosure && !disclosure.open) await click(disclosure.querySelector('summary'))
    await click(button)
    return button
  }
  const frame = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(resolve)) })
  const refresh = () => act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
  const reads = () => requests.filter(item => item.endpoint === 'work-detail')
  const panel = () => document.querySelector('[data-work-detail]')
  return { ...app, open, frame, refresh, reads, panel }
}

test('follow-ups in work details show only this ticket and retain its control target', async context => {
  const schedule = id => ({ ruleId: 'schedule-' + id, status: 'active', timezone: 'UTC', title: 'Check ' + id, nextAt: 70_000,
    target: { kind: 'work', ticketId: 'ticket-' + id, workItemId: id } })
  const { open, click, panel, requests } = await setup(context, { responses: {
    'work-detail': payload => ({ ...detail(payload), intake: 'accepted' }),
    'schedule-list': () => ({ items: [schedule('A'), schedule('B')] }),
    'schedule-source-read': () => ({ enabled: true, revision: 0 }),
    'schedule-read': ({ ruleId }) => ({ ...schedule(ruleId.slice(-1)), occurrences: [] }),
    'scheduled-task-list': () => ({ items: [] }), 'scheduled-task-source-read': () => ({ enabled: true, revision: 0 }),
    'proactive-rules': () => ({ control: { paused: false, revision: 1 }, sources: [], rules: [], revision: 1 }),
    'execution-pause-list': () => ({ work: [], schedules: [], layers: [], inFlight: [] }),
    'usage-budget-list': () => ({ budgets: [], background: [] }), supervision: () => ({ proposals: [] }),
    'work-control-read': payload => ({ ...payload, revision: 'r1', inFlight: [], permissions: {} }),
  } })
  await open('A')
  await click(panel().querySelector('[data-work-section=followUps]'))
  const summary = panel().querySelector('[data-follow-ups]')
  assert.deepEqual([...summary.querySelectorAll('[data-follow-rule]')].map(node => node.dataset.followRule), ['schedule-A'])
  assert.equal(summary.querySelector('[data-follow-control]'), null)
  assert.equal(requests.find(row => row.endpoint === 'supervision').payload.ticketId, 'ticket-A')
  await click([...summary.querySelectorAll('button')].find(node => node.textContent === 'Work controls'))
  assert.equal(panel().querySelector('[data-work-section=control]').getAttribute('aria-expanded'), 'true')
  assert.equal(requests.find(row => row.endpoint === 'work-control-read').payload.ticketId, 'ticket-A')
})

test('delegation opens on demand, follows the last pinned choice, and restores the trigger on Escape', async context => {
  const { document, requests, open, click, findButton, reads, panel, key, frame } = await setup(context)
  assert.equal(reads().length, 0)
  const start = requests.length
  const first = await open('A')
  assert.deepEqual(reads()[0].payload, { instanceId: 'fixture', conversationId: 'main', mainId: 'main', workBriefId: 'brief',
    workItemId: 'A', ticketId: 'ticket-A' })
  assert.equal(panel().dataset.directionVersion, first.closest('[data-work-item-id]').dataset.directionVersion)
  for (const text of ['Release', 'Verify A', 'Check version 2', 'Windows', 'Start the app', 'Worker', 'Remote', 'Apps / Desktop', 'Record results']) {
    assert.ok(panel().textContent.includes(text), text)
  }
  await click(findButton('Pin work details'))
  const second = await open('B')
  assert.equal(reads().length, 1)
  assert.equal(panel().dataset.workDetail, 'A')
  assert.equal(second.getAttribute('aria-current'), 'true')
  assert.match(panel().textContent, /Unpin to follow/u)
  await open('A')
  assert.doesNotMatch(panel().textContent, /Unpin to follow/u)
  await open('B')
  await click(findButton('Unpin work details'))
  assert.equal(panel().dataset.workDetail, 'B')
  assert.equal(reads().length, 2)
  await key(findButton('Close details'), 'Escape')
  await frame()
  assert.equal(panel(), null)
  assert.equal(document.activeElement, second)
  assert.equal(second.getAttribute('aria-expanded'), 'false')
  assert.equal(second.getAttribute('aria-current'), 'true')
  assert.deepEqual(requests.slice(start).map(request => request.endpoint), ['work-detail', 'work-detail'])
})

test('work tabs keep independent reading positions and triggers for same-title items', async context => {
  const { document, open, click, panel, frame, act, window } = await setup(context, {
    responses: { 'work-detail': payload => ({ ...detail(payload), goal: 'Verify release' }) },
  })
  const tabs = () => [...panel().querySelectorAll('[role=tab]')]
  const body = () => panel().querySelector('.bt-detail-body')
  const first = await open('A')
  await click(body().querySelector('summary'))
  body().scrollTop = 213
  await act(async () => body().dispatchEvent(new window.Event('scroll')))
  await open('B')
  assert.equal(tabs().length, 2)
  assert.notEqual(tabs()[0].textContent, tabs()[1].textContent)
  assert.equal(tabs()[1].getAttribute('aria-selected'), 'true')
  assert.equal(body().scrollTop, 0)
  assert.equal(body().querySelector('details').open, false)
  await click(tabs()[0])
  assert.equal(panel().dataset.workDetail, 'A')
  assert.equal(body().scrollTop, 213)
  assert.equal(body().querySelector('details').open, true)
  assert.equal(document.activeElement, body().querySelector('summary'))
  await open('B')
  assert.equal(tabs().length, 2)
  await click(panel().querySelector('[data-close-tab][data-active]'))
  assert.equal(panel().dataset.workDetail, 'A')
  assert.equal(tabs().length, 1)
  await click(panel().querySelector('[data-close-tab]'))
  await frame()
  assert.equal(panel(), null)
  assert.equal(document.activeElement, first)
})

test('a closed or removed tab cannot return on a delayed read, and another work stays open', async context => {
  const delayed = Promise.withResolvers()
  const { open, click, panel, act, reads, responses } = await setup(context, {
    responses: { 'work-detail': payload => payload.workItemId === 'B' ? delayed.promise : detail(payload) },
  })
  await open('A')
  await click(panel().querySelector('[data-work-section=control]'))
  await open('B')
  const pending = reads().at(-1).payload
  await click(panel().querySelector('[data-close-tab][data-active]'))
  await act(async () => delayed.resolve(detail(pending)))
  assert.equal(panel().dataset.workDetail, 'A')
  assert.equal(panel().querySelector('[data-work-section=control]').getAttribute('aria-expanded'), 'true')
  assert.equal(panel().querySelectorAll('[role=tab]').length, 1)
  responses['work-detail'] = payload => detail(payload)
  await open('B')
  responses['work-detail'] = payload => {
    if (payload.workItemId === 'A') throw Object.assign(new Error('Removed'), { code: 'NOT_FOUND' })
    return detail(payload)
  }
  await click(panel().querySelector('[role=tab]'))
  assert.equal(panel().querySelectorAll('[role=tab]').length, 1)
  assert.equal(panel().dataset.workDetail, 'B')
  responses['work-detail'] = payload => detail(payload)
  await open('A')
  assert.equal(panel().querySelector('[data-work-section=control]').getAttribute('aria-expanded'), 'false')
})

test('settings retain tabs, while a replaced assignment clears its reading state', async context => {
  const { open, click, panel, findButton, document, responses, refresh } = await setup(context)
  await open('A')
  await click(panel().querySelector('.bt-detail-body summary'))
  panel().querySelector('.bt-detail-body').scrollTop = 136
  await open('B')
  await click(findButton('Settings'))
  await click(document.querySelector('.bt-settings-close'))
  assert.equal(panel().dataset.workDetail, 'B')
  assert.equal(panel().querySelectorAll('[role=tab]').length, 2)
  await click(panel().querySelector('[role=tab]'))
  assert.equal(panel().querySelector('.bt-detail-body details').open, true)
  responses.history = () => history([card('A', 3, 2), card('B')])
  responses['work-detail'] = payload => detail(payload, payload.workItemId === 'A' ? 3 : 2, payload.workItemId === 'A' ? 2 : 1)
  await refresh()
  assert.equal(panel().dataset.directionVersion, '3')
  assert.equal(panel().querySelector('.bt-detail-body').scrollTop, 0)
  assert.equal(panel().querySelector('.bt-detail-body details').open, false)
  assert.equal(panel().querySelectorAll('[role=tab]').length, 2)
  assert.equal(document.querySelector('.bt-superagent-settings'), null)
})

test('keyboard tab movement leaves work order alone, honors IME and closes to the last visit', async context => {
  const { open, panel, click, reads, window, act, document } = await setup(context, {
    responses: { history: () => history([card('A'), card('B'), card('C')]) },
  })
  const tabs = () => [...panel().querySelectorAll('[role=tab]')]
  const active = () => panel().querySelector('[role=tab][aria-selected=true]')
  const press = (key, options) => act(async () => {
    active().focus()
    active().dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))
  })
  await open('A')
  await open('B')
  await open('C')
  const count = reads().length
  await press('ArrowLeft', { shiftKey: true })
  assert.deepEqual(tabs().map(item => item.textContent), ['Verify A', 'Verify C', 'Verify B'])
  assert.equal(reads().length, count)
  assert.deepEqual([...document.querySelectorAll('[data-open-work]')].map(item => item.dataset.openWork), ['A', 'B', 'C'])
  await press('Home')
  assert.equal(panel().dataset.workDetail, 'A')
  assert.equal(document.activeElement, active())
  await press('Delete', { isComposing: true })
  await press('ArrowRight', { ctrlKey: true })
  assert.equal(panel().dataset.workDetail, 'A')
  await press('Delete')
  assert.equal(panel().dataset.workDetail, 'C')
  assert.equal(document.activeElement, active())
  await press('ArrowRight')
  assert.equal(panel().dataset.workDetail, 'B')
  await click(panel().querySelector('[data-close-tab]:not([data-active])'))
  assert.equal(panel().dataset.workDetail, 'B')
  assert.equal(document.activeElement, active())
})

test('a cancelled tab drag, a drop and a removed drag source only affect the visible tab strip', async context => {
  const works = [card('A'), card('B'), card('C')]
  for (const work of works) work.brief.id = 'brief-' + work.brief.workItemId
  const { open, panel, reads, window, act, refresh } = await setup(context, { responses: { history: () => history(works) } })
  const tabs = () => [...panel().querySelectorAll('[role=tab]')]
  const drag = (index, name) => act(async () => {
    tabs()[index].dispatchEvent(new window.MouseEvent(name, { clientX: 12, bubbles: true, cancelable: true }))
  })
  await open('A')
  await open('B')
  await open('C')
  const count = reads().length
  await drag(0, 'dragstart')
  await drag(1, 'dragover')
  assert.ok(panel().querySelector('[data-drop=after]'))
  await drag(0, 'dragend')
  assert.equal(panel().querySelector('[data-drop]'), null)
  assert.equal(tabs()[0].textContent, 'Verify A')
  await drag(0, 'dragstart')
  await drag(1, 'dragover')
  await drag(1, 'drop')
  assert.deepEqual(tabs().map(tab => tab.textContent), ['Verify B', 'Verify A', 'Verify C'])
  await drag(1, 'dragstart')
  await drag(2, 'dragover')
  works.shift()
  await refresh()
  assert.equal(panel().querySelector('[data-drop]'), null)
  assert.deepEqual(tabs().map(tab => tab.textContent), ['Verify B', 'Verify C'])
  assert.equal(reads().length, count)
})

function resultDetail(payload, reportId = 'current') {
  const result = { ...detail(payload), intake: 'accepted', reportId }
  if (!payload.resultReview) return result
  const { instanceId, conversationId, mainId, workBriefId, workItemId, ticketId, directionVersion, goal, assignment } = result
  const address = { instanceId, workBriefId, workItemId, ticketId, directionVersion }
  const reportFor = id => ({ reportId: id, directionVersion, assignmentId: assignment.id, resultVersion: 'digest-' + id,
    result: 'Release ' + id, tools: [], at: 10, artifacts: [{ path: 'notes.txt', sha256: id.slice(0, 1).repeat(64), bytes: 6 }] })
  const report = reportFor(reportId)
  const version = { ...address, reportId, resultVersion: report.resultVersion }
  result.resultReview = { ...address, goal, conversationId, mainId, generation: assignment.generation, report, version,
    summary: { ...version, generation: assignment.generation, verification: 'passed', total: 1, passed: 1 },
    confirmationId: 'approve-' + reportId, personal: { status: 'pending' }, deliveries: [], tests: [],
    criteria: [{ id: 'format', text: 'Check output', status: 'passed' }],
    previousReports: (reportId === 'current' ? ['earlier'] : ['current', 'earlier']).map(reportFor) }
  return result
}

test('version and file tabs retain exact reports, same-name files, evidence and pagination', async context => {
  const { open, click, panel, findButton, reads, requests, responses } = await setup(context, { responses: {
    'work-detail': payload => resultDetail(payload),
    'result-preview': payload => {
      const { criterionId, artifact, offset = 0, conversationId, mainId, compare, compareOffset = 0, ...selection } = payload
      const selected = { ...selection, artifact }
      const earlier = { ...selection, reportId: 'earlier', resultVersion: 'digest-earlier', artifact: { ...artifact, sha256: 'e'.repeat(64) } }
      const page = (file, start, text) => ({ selection: file, kind: 'text', sources: [],
        page: { encoding: 'utf8', text, totalBytes: 6, offset: start, nextOffset: start + 3, hasMore: !start } })
      return { origin: { ...selection, conversationId, mainId, ...(criterionId ? { criterionId } : {}) },
        versions: [selected, earlier], selected: page(selected, offset, offset ? 'def' : 'abc'),
        comparison: compare && page(compare, compareOffset, 'old') }
    },
  } })
  const tabs = () => [...panel().querySelectorAll('[role=tab]')]
  await open('A')
  await click(panel().querySelector('[data-work-section=resultReview]'))
  await click(findButton('Open result version', panel()))
  assert.equal(tabs().length, 2)
  assert.match(panel().textContent, /Release current/u)
  await click(findButton('Evidence for Check output', panel()))
  await click(panel().querySelector('.bt-result-evidence .bt-result-report li button'))
  assert.equal(tabs().length, 3)
  assert.equal(panel().querySelector('pre.bt-preview-scroll').textContent, 'abc')
  await click(findButton('Next file page', panel()))
  assert.equal(panel().querySelector('pre.bt-preview-scroll').textContent, 'def')
  await click(tabs()[1])
  assert.ok(panel().querySelector('.bt-result-evidence'))
  await click(panel().querySelector('.bt-result-evidence .bt-result-report li button'))
  assert.equal(tabs().length, 3)
  assert.equal(panel().querySelector('pre.bt-preview-scroll').textContent, 'def')
  assert.equal(requests.filter(row => row.endpoint === 'result-preview').at(-1).payload.offset, 3)
  await chooseMenu(panel().querySelectorAll('.bt-preview-choices button')[1], 0)
  assert.equal(panel().querySelectorAll('.bt-preview-diff pre').length, 2)
  await click(tabs()[1])
  await click(tabs()[2])
  assert.equal(requests.filter(row => row.endpoint === 'result-preview').at(-1).payload.compare.reportId, 'earlier')
  assert.match(panel().querySelector('.bt-preview-diff pre:last-child').textContent, /old/u)
  await click(tabs()[0])
  responses['work-detail'] = payload => resultDetail(payload, 'newest')
  await click(tabs()[1])
  assert.match(panel().textContent, /Release current/u)
  assert.doesNotMatch(panel().textContent, /Confirm this version/u)
  assert.equal(reads().at(-1).payload.resultReview, true)
  await click(findButton('Back to work details', panel()))
  assert.match(panel().textContent, /Release newest/u)
  await click(panel().querySelector('.bt-result-review > .bt-result-report li button'))
  assert.equal(tabs().length, 4)
  const files = tabs().filter(tab => tab.textContent.includes('notes.txt'))
  assert.equal(files.length, 2)
  assert.notEqual(files[0].title, files[1].title)
  assert.ok(files.every(tab => tab.title.includes('digest-')))
})


test('delivery receipts reopen in an independent tab and return to the same work', async context => {
  const { open, panel, click, findButton } = await setup(context, { responses: {
    'work-detail': payload => resultDetail(payload),
    'delivery-review': payload => ({ ...payload, revision: 'rev-1', directionVersion: 2, workerReport: { createdAt: 10 },
      mainSummary: false, items: [], conditions: [] }),
  } })
  await open('A')
  await click(panel().querySelector('[data-work-section=delivery]'))
  await click(findButton('Open delivery tab', panel()))
  assert.equal(panel().querySelectorAll('[role=tab]').length, 2)
  assert.match(panel().querySelector('[role=tabpanel]').textContent, /Delivery attempts/u)
  await click(findButton('Back to work details', panel()))
  assert.equal(panel().querySelector('[data-work-section=delivery]').getAttribute('aria-expanded'), 'true')
  await click(findButton('Open delivery tab', panel()))
  assert.equal(panel().querySelectorAll('[role=tab]').length, 2)
})

test('Work inbox links one Main answer to its delivery, version tour and same-name files through reconnect and revocation', async context => {
  const pending = { id: 'review:current', revision: 'decision-1', kind: 'review', title: 'Verify A',
    goal: 'Verify A', reportId: 'current', resultVersion: 'digest-current',
    work: { instanceId: 'fixture', conversationId: 'main', mainId: 'main', workBriefId: 'brief', workItemId: 'A',
      ticketId: 'ticket-A', generation: 'generation-1', directionVersion: 2 } }
  const work = card('A')
  const { control } = work
  control.permissions.canAnswer = true
  control.attention = { id: 'answer-a', version: 3, status: 'waiting', question: 'Which output?', read: true,
    freeText: true, assignmentId: control.assignment.id, sessionId: control.assignment.sessionId, directionVersion: 2 }
  const question = { id: 'question:answer-a', revision: 'decision-answer', kind: 'question', title: 'Which output?',
    goal: pending.goal, question: control, work: pending.work }
  const answered = () => control.attention.status === 'answered'
  const delayed = Promise.withResolvers()
  const { document, click, findButton, fill, open, panel, reads, requests, frame, window, refresh, act, responses } = await setup(context, {
    responses: {
      history: () => ({ ...history([work, card('B', 2, 2)]), journalPosition: answered() ? 2 : 1 }),
      'decision-center': () => ({ instanceId: 'fixture', items: [answered() ? pending : question] }),
      'work-answer': ({ text }) => {
        control.permissions.canAnswer = false
        Object.assign(control.attention, { status: 'answered', answerText: text })
        return { attention: control.attention }
      },
      'work-detail': payload => payload.workItemId === 'B' ? detail(payload, 2, 2) : resultDetail(payload),
      'result-preview': payload => {
        const { artifact, offset = 0, conversationId, mainId, criterionId, ...selection } = payload
        const selected = { ...selection, artifact }
        return { origin: { ...selection, conversationId, mainId, criterionId }, versions: [selected],
          selected: { selection: selected, kind: 'text', sources: [],
            page: { encoding: 'utf8', text: selection.reportId === 'current' ? 'new' : 'old', totalBytes: 6, offset,
              nextOffset: offset + 3, hasMore: !offset } } }
      },
    },
  })
  const inboxBadge = () => document.querySelector('[data-pending-work]')
  const inboxRows = () => [...document.querySelectorAll('[data-work-inbox] button')]
  const tabs = () => [...panel().querySelectorAll('[role=tab]')]
  assert.equal(inboxBadge().textContent, '1')
  await fill(document.querySelector('#main-message'), 'Keep this draft')
  await click(inboxBadge())
  await click(inboxRows()[0])
  await frame()
  const questionCard = document.querySelector('[data-main-question=answer-a]')
  assert.ok(questionCard && document.activeElement === questionCard.querySelector('.bt-question-header'))
  await fill(questionCard.querySelector('textarea'), 'Compare notes.txt')
  await click(findButton('Send answer', questionCard))
  assert.equal(questionCard.dataset.state, 'answered')
  assert.equal(document.querySelector('#main-message').value, 'Keep this draft')
  const answers = () => requests.filter(request => request.endpoint === 'work-answer')
  assert.equal(answers().length, 1)
  const { commandId, ...answer } = answers()[0].payload
  assert.ok(commandId)
  assert.deepEqual(answer, { instanceId: 'fixture', conversationId: 'main', workItemId: 'A', ticketId: 'ticket-A',
    attentionId: 'answer-a', attentionVersion: 3, expectedGeneration: 'generation-1', expectedDirectionVersion: 2,
    text: 'Compare notes.txt' })
  await click(inboxBadge())
  assert.match(inboxRows()[0].textContent, /Verify A.*Review result/u)
  await click(inboxRows()[0])
  await frame()
  assert.equal(panel().dataset.workDetail, 'A')
  assert.deepEqual(reads().at(-1).payload, { instanceId: 'fixture', conversationId: 'main', mainId: 'main',
    workBriefId: 'brief', workItemId: 'A', ticketId: 'ticket-A', resultReview: true })
  assert.equal(panel().querySelector('[data-work-section=resultReview]').getAttribute('aria-expanded'), 'true')
  const tourStart = findButton('How to review a delivery', panel())
  assert.ok(tourStart)
  await click(tourStart)
  const tour = document.querySelector('dialog[open]')
  assert.match(tour.textContent, /report current/u)
  await click(findButton('Skip tour', tour))
  assert.equal(document.activeElement, tourStart)
  await click(findButton('Open result version', panel()))
  assert.equal(tabs().length, 2)
  assert.match(panel().textContent, /Release current/u)
  await click(findButton('Evidence for Check output', panel()))
  const file = () => panel().querySelector('.bt-result-evidence .bt-result-report li button')
  await click(file())
  assert.equal(panel().querySelector('pre.bt-preview-scroll').textContent, 'new')
  await click(findButton('Back to work details', panel()))
  assert.equal(document.activeElement, file())
  const beforeB = reads().length
  await open('B')
  assert.equal(panel().dataset.workDetail, 'B')
  assert.equal(reads().length, beforeB + 1)
  assert.equal(reads().at(-1).payload.ticketId, 'ticket-B')
  await click(tabs()[0])
  const earlier = panel().querySelector('[data-earlier-reports]')
  await click(earlier.querySelector('summary'))
  await click(earlier.querySelector('details summary'))
  await click(earlier.querySelector('.bt-result-report li button'))
  assert.equal(panel().querySelector('pre.bt-preview-scroll').textContent, 'old')
  assert.equal(tabs().length, 5)
  const latest = tabs().find(item => item.title.includes('notes.txt') && item.title.includes('current'))
  const previous = tabs().at(-1)
  const count = reads().length
  await act(async () => {
    previous.focus()
    previous.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', shiftKey: true, bubbles: true, cancelable: true }))
  })
  assert.equal(tabs()[0], previous)
  assert.equal(reads().length, count)
  await click(latest)
  assert.equal(panel().querySelector('pre.bt-preview-scroll').textContent, 'new')
  assert.match(panel().textContent, /Check output/u)
  const previews = requests.filter(request => request.endpoint === 'result-preview').map(row => row.payload)
  assert.deepEqual(previews.map(row => [row.workItemId, row.ticketId, row.reportId, row.resultVersion, row.artifact.path, row.criterionId]), [
    ['A', 'ticket-A', 'current', 'digest-current', 'notes.txt', 'format'],
    ['A', 'ticket-A', 'earlier', 'digest-earlier', 'notes.txt', undefined],
    ['A', 'ticket-A', 'current', 'digest-current', 'notes.txt', 'format'],
  ])
  await act(async () => window.dispatchEvent(new window.Event('offline')))
  assert.equal(panel().querySelector('.bt-preview-scroll'), null)
  assert.match(panel().textContent, /Reconnect/u)
  await act(async () => window.dispatchEvent(new window.Event('online')))
  assert.equal(panel().querySelector('pre.bt-preview-scroll').textContent, 'new')
  await click(findButton('Settings'))
  await click(document.querySelector('.bt-settings-close'))
  assert.equal(panel().querySelector('pre.bt-preview-scroll').textContent, 'new')
  responses['work-detail'] = payload => payload.workItemId === 'B' ? delayed.promise : resultDetail(payload)
  await open('B')
  const lateRequest = reads().at(-1).payload
  assert.equal(lateRequest.workItemId, 'B')
  responses.history = () => { throw Object.assign(new Error('Revoked'), { code: 'CLIENT_REVOKED' }) }
  await refresh()
  assert.equal(panel(), null)
  await act(async () => delayed.resolve({ ...detail(lateRequest, 2, 2), goal: 'Late B result' }))
  await frame()
  assert.equal(panel(), null)
  assert.equal(document.querySelector('[data-work-inbox]'), null)
  assert.doesNotMatch(document.body.textContent, /Late B result/u)
  assert.equal(answers().length, 1)
  assert.equal(requests.some(request => ['work-review', 'work-answer-view', 'operation-approval-decide', 'work-follow-up'].includes(request.endpoint)), false)
})

test('a newer report arriving before confirmation invalidates the old choice and does not submit a command', async context => {
  const { open, click, panel, findButton, requests, responses } = await setup(context, { responses: {
    'work-detail': payload => resultDetail(payload),
  } })
  await open('A')
  await click(panel().querySelector('[data-work-section=resultReview]'))
  await click(findButton('Open result version', panel()))
  await click(panel().querySelector('.bt-confirm-version summary'))
  responses['work-detail'] = payload => resultDetail(payload, 'newest')
  await click(findButton('Confirm this version', panel()))
  assert.equal(requests.some(item => item.endpoint === 'work-review'), false)
  assert.equal(findButton('Confirm this version', panel()), undefined)
  assert.match(panel().textContent, /Release current/u)
  await click(findButton('Back to work details', panel()))
  assert.match(panel().textContent, /Release newest/u)
  let confirmed = false
  responses['work-review'] = () => { confirmed = true }
  responses['work-detail'] = payload => {
    const latest = resultDetail(payload, 'newest')
    if (confirmed && payload.resultReview) latest.resultReview.personal = { status: 'confirmed' }
    return latest
  }
  await click(panel().querySelector('.bt-confirm-version summary'))
  await click(findButton('Confirm this version', panel()))
  assert.deepEqual(requests.filter(item => item.endpoint === 'work-review').map(item => item.payload.reportId), ['newest'])
  assert.match(panel().textContent, /Confirmed/u)
})

test('preview failures clear file bytes, then revoked access drops result tabs and their pending requests', async context => {
  const { open, click, panel, findButton, responses } = await setup(context, { responses: {
    'work-detail': payload => resultDetail(payload),
    'result-preview': () => { throw Object.assign(new Error('Gone'), { code: 'NOT_FOUND' }) },
  } })
  await open('A')
  await click(panel().querySelector('[data-work-section=resultReview]'))
  await click(findButton('Open result version', panel()))
  await click(panel().querySelector('.bt-result-report li button'))
  assert.match(panel().textContent, /version is unavailable/u)
  assert.equal(panel().querySelector('.bt-preview-scroll'), null)
  responses['result-preview'] = () => { throw Object.assign(new Error('Access revoked'), { code: 'GRANT_DENIED' }) }
  await click(findButton('Reload preview', panel()))
  assert.equal(panel().querySelectorAll('[role=tab]').length, 1)
  assert.equal(panel().querySelector('.bt-result-preview'), null)
  assert.equal(panel().dataset.workDetail, 'A')
})

test('the Work page restores criteria, selected row and scroll across a paged original and return', async context => {
  const recent = { ...history([], [{ ...message, id: 'recent', sequence: 108 }]), cursor: 108 }
  const { document, window, act, findButton, click, open, reads, panel, frame, requests } = await setup(context, {
    connection: reader, responses: { history: payload => payload.before ? history() : recent },
  })
  await click(findButton('Work'))
  const change = (selector, value) => chooseMenu(document.querySelector(selector), value)
  await change('.bt-work-filter', 'running')
  await change('.bt-work-sort', 'oldest')
  const list = document.querySelector('.bt-work-results')
  list.scrollTop = 235
  await act(async () => list.dispatchEvent(new window.Event('scroll')))
  await open('B')
  assert.equal(panel().dataset.directionVersion, document.querySelector('[data-work-item-id="B"]').dataset.directionVersion)
  await change('.bt-work-filter', 'stopped')
  await change('.bt-work-sort', 'recent')
  await click(findButton('Open original message'))
  await frame()
  assert.equal(document.activeElement.dataset.mainMessageId, 'request')
  assert.ok(requests.some(({ endpoint, payload }) => endpoint === 'history' && payload.before === 108))
  await click(findButton('Back to work list'))
  await frame()
  assert.equal(reads().length, 3)
  assert.equal(document.querySelector('.bt-work-filter').dataset.value, 'running')
  assert.equal(document.querySelector('.bt-work-sort').dataset.value, 'oldest')
  assert.equal(document.querySelector('.bt-work-results').scrollTop, 235)
  assert.equal(document.activeElement.dataset.openWork, 'B')
  assert.equal(document.activeElement.getAttribute('aria-current'), 'true')
  assert.equal(panel(), null)
})

test('no navigation to an unverified original or an unrelated DOM row with the same id', async context => {
  const { document, open, click, frame, findButton, responses } = await setup(context, {
    responses: { history: () => history([card('A')], [{ ...message, role: 'main', text: 'Another turn' }]) },
  })
  await open('A')
  await click(findButton('Open original message'))
  await frame()
  assert.equal(document.querySelector('.bt-work-return blockquote').textContent, 'Original message link unavailable.')
  assert.equal(document.activeElement, findButton('Back to delegation'))
  await click(findButton('Back to delegation'))
  await frame()
  assert.equal(document.activeElement.dataset.openWork, 'A')
  await open('A')
  responses['work-detail'] = payload => ({ ...detail(payload), messageId: undefined })
  await click(findButton('Open original message'))
  assert.equal(findButton('Open original message'), undefined)
  assert.equal(document.querySelector('.bt-work-return'), null)
})

test('superseded reads, old assignments, version drift and revoked results cannot replace current facts', async context => {
  let works = [card('A'), card('B')]
  const delayed = Promise.withResolvers()
  const { document, open, act, click, findButton, panel, refresh, responses } = await setup(context, { connection: reader,
    responses: { history: () => history(works), 'work-detail': payload => payload.workItemId === 'A' ? delayed.promise : detail(payload) } })
  await open('A')
  await open('B')
  await act(async () => delayed.resolve(detail({ workItemId: 'A' })))
  assert.equal(panel().dataset.workDetail, 'B')
  works = [card('B', 3, 2)]
  await refresh()
  assert.match(panel().textContent, /Work changed/u)
  assert.doesNotMatch(panel().textContent, /Check version 2/u)
  responses['work-detail'] = payload => detail(payload, 3, 1)
  await click(findButton('Retry', panel()))
  assert.match(panel().textContent, /Work changed/u)
  responses['work-detail'] = payload => ({ ...detail(payload, 3, 2), assignment: { ...card('B', 3, 2).control.assignment, generation: 'old' } })
  await click(findButton('Retry', panel()))
  assert.match(panel().textContent, /Work changed/u)
  responses['work-detail'] = payload => detail(payload, 4, 2)
  await click(findButton('Retry', panel()))
  assert.match(panel().textContent, /Work changed/u)
  responses['work-detail'] = payload => detail(payload, 3, 2)
  await click(findButton('Retry', panel()))
  assert.match(panel().textContent, /Work changed/u)
  responses['work-detail'] = payload => detail(payload, 4, 2)
  works = [card('B', 4, 2)]
  await refresh()
  assert.equal(panel().dataset.directionVersion, '4')
  const late = Promise.withResolvers()
  responses['work-detail'] = () => late.promise
  await click(findButton('Open original message'))
  responses.history = () => { throw Object.assign(new Error('Revoked'), { code: 'CLIENT_REVOKED' }) }
  await refresh()
  await act(async () => late.resolve(detail({ workItemId: 'B' }, 4, 2)))
  assert.equal(panel(), null)
  assert.equal(document.querySelector('.bt-work-return'), null)
  assert.doesNotMatch(document.body.textContent, /Check version 4|Verify B/u)
})

test('a removed work item clears its pinned details and pending read', async context => {
  let works = [card('A')]
  const pending = Promise.withResolvers()
  const { open, click, panel, findButton, refresh, act, reads } = await setup(context, {
    responses: { history: () => history(works), 'work-detail': () => pending.promise } })
  await open('A')
  await click(findButton('Pin work details'))
  works = []
  await refresh()
  await act(async () => pending.resolve(detail(reads()[0].payload)))
  assert.equal(panel(), null)
})

test('returning to the same conversation isolates the prior visit even if the work id matches', async context => {
  const pending = Promise.withResolvers()
  const conversations = ['main', 'second'].map(conversationId => ({ conversationId, title: 'Review' }))
  const { document, act, open, panel, click, reads, responses } = await setup(context, { responses: {
    'main-conversations': () => ({ items: conversations }),
    history: ({ conversationId }) => ({ ...history(), conversationId, mainId: conversationId }),
    'work-detail': () => pending.promise,
  } })
  await open('A')
  await click(document.querySelectorAll('.bt-conversation-row')[1])
  assert.equal(panel(), null)
  await click(document.querySelectorAll('.bt-conversation-row')[0])
  responses['work-detail'] = payload => detail(payload)
  await open('A')
  await act(async () => pending.resolve({ ...detail(reads()[0].payload), goal: 'Superseded title' }))
  assert.equal(panel().querySelector('h2').textContent, 'Verify A')
})

test('a new Main session or generation invalidates a pending original and a pinned selection', async context => {
  const { document, act, open, panel, click, findButton, refresh, responses, frame } = await setup(context, { connection: reader })
  await open('A')
  await click(findButton('Pin work details'))
  const pending = Promise.withResolvers()
  responses['work-detail'] = async payload => { await pending.promise; return detail(payload) }
  await click(findButton('Open original message'))
  responses.history = () => ({ ...history(), mainSessionId: 'replaced' })
  await refresh()
  assert.equal(panel(), null)
  responses['work-detail'] = payload => detail(payload)
  await open('B')
  await click(findButton('Pin work details'))
  await act(async () => pending.resolve())
  await frame()
  assert.equal(document.querySelector('.bt-work-return'), null)
  assert.equal(panel().dataset.workDetail, 'B')
  responses.history = () => ({ ...history(), mainSessionId: 'replaced', generation: 2 })
  await refresh()
  assert.equal(panel(), null)
  assert.equal(document.querySelector('[data-open-work][aria-current]'), null)
})

test('a deferred original cannot take over the page after a pinned route change or unpin', async context => {
  const { document, act, open, panel, click, findButton, responses, frame } = await setup(context, { connection: reader })
  await open('A')
  await click(findButton('Pin work details'))
  const pending = Promise.withResolvers()
  responses['work-detail'] = async payload => { await pending.promise; return detail(payload) }
  await click(findButton('Open original message'))
  await click(findButton('Work'))
  await act(async () => pending.resolve())
  await frame()
  assert.ok(document.querySelector('.bt-work-board'))
  assert.equal(panel().dataset.workDetail, 'A')
  await open('B')
  const late = Promise.withResolvers()
  responses['work-detail'] = async payload => { await late.promise; return detail(payload) }
  await click(findButton('Open original message'))
  responses['work-detail'] = payload => detail(payload)
  await click(findButton('Unpin work details'))
  await act(async () => late.resolve())
  await frame()
  assert.equal(document.querySelector('.bt-work-return'), null)
  assert.equal(panel().dataset.workDetail, 'B')
})

test('a failed return keeps its anchor until permission is rechecked and handles a missing target', async context => {
  const { document, frame, click, findButton, responses, open } = await setup(context, { connection: reader })
  await click(findButton('Work'))
  await open('A')
  await click(findButton('Open original message'))
  await frame()
  responses['work-detail'] = () => { throw Object.assign(new Error('Offline'), { code: 'NETWORK' }) }
  await click(findButton('Back to work list'))
  responses['work-detail'] = () => { throw Object.assign(new Error('Removed'), { code: 'NOT_FOUND' }) }
  await click(findButton('Back to work list'))
  await frame()
  assert.equal(document.activeElement, document.querySelector('.bt-work-filter'))
  assert.equal(document.querySelector('[data-open-work][aria-current]'), null)
})

test('the column clamps against the measured center and keyboard resize persists only an explicit choice', async context => {
  const { document, window, open, key, act, frame } = await setup(context)
  const container = document.querySelector('.bt-detail-frame')
  let available = 1152
  Object.defineProperty(container, 'clientWidth', { get: () => available })
  window.innerWidth = 1440
  await open('A')
  const handle = document.querySelector('.bt-detail-resize')
  assert.equal(handle.getAttribute('aria-valuenow'), '336')
  await key(handle, 'End')
  assert.equal(handle.getAttribute('aria-valuenow'), '480')
  for (const [width, left, expected] of [[1280, 288, 392], [1280, 420, 480], [1279, 288, 480], [1024, 288, 480], [1000, 288, 480]]) {
    window.innerWidth = width
    available = width - left
    await act(async () => window.dispatchEvent(new window.Event('resize')))
    assert.equal(Number(handle.getAttribute('aria-valuemax')), expected)
    assert.equal(Number(handle.getAttribute('aria-valuenow')), expected)
  }
  await key(handle, 'Home')
  await key(handle, 'ArrowLeft')
  await key(handle, 'Escape')
  await frame()
  assert.equal(document.querySelector('.bt-detail-column'), null)
  await open('B')
  assert.equal(document.querySelector('.bt-detail-resize').getAttribute('aria-valuenow'), '316')
})

const nativeTurn = { turn: { start: { seq: 2 } }, seq: 8, events: { entries: [
  { event: { type: 'user/message', seq: 3, data: { id: message.id } } },
] } }

test('the native dock returns space on float, respects user-opened panes and handles close before mounting', async context => {
  const mounted = createSource('main-fixture')
  const moves = []
  let expanded = false
  let current
  let closed = 0
  const sidebarRight = {
    mounted, isExpanded: () => expanded, active: () => current,
    openContent(kind, params, { destination }) {
      if (destination === 'sidebar') expanded = true
      current = { kind, id: 'detail', params }
    },
    close(id) { assert.equal(id, current.id); current = undefined; closed++ },
    toggleExpanded() { expanded = !expanded },
    float(id, rect) { moves.push({ id, rect: { ...rect }, expanded }) },
  }
  const { window, document, open, frame, act, click, findButton, reads } = await setup(context, {
    native: true, nativeTurn, remotes: { sidebarRight, sidebarRightTabs: { register: () => () => {} } },
    extensions: window => { window.innerWidth = 1440; window.innerHeight = 900 },
  })
  const center = document.createElement('div')
  center.dataset.conversationScroll = ''
  Object.defineProperty(center, 'clientWidth', { get: () => window.innerWidth - 282 - (expanded ? 648 : 0) })
  document.body.appendChild(center)
  const resize = async width => {
    window.innerWidth = width
    window.dispatchEvent(new window.Event('resize'))
    await frame()
  }
  await open('A')
  assert.equal(expanded, true)
  await resize(1440)
  assert.deepEqual(moves[0], { id: 'detail', rect: { x: 1104, y: 20, width: 336, height: 860 }, expanded: false })
  await resize(1440)
  assert.equal(moves.length, 1)
  assert.equal(expanded, false)
  assert.equal(reads().length, 1)
  await act(async () => mounted.set('another-session'))
  assert.equal(closed, 0)
  await act(async () => mounted.set('main-fixture'))
  expanded = true
  await resize(1000)
  await open('B')
  assert.equal(moves.at(-1).rect.x, 664)
  assert.equal(moves.at(-1).expanded, true)
  await click(findButton('Work'))
  assert.equal(closed, 1)
  assert.equal(expanded, true)
})

test('the public DSH slots reuse a keyed tab, reject stale owners and navigate to the native user action', async context => {
  const mounted = createSource('main-fixture')
  const opens = []
  const types = new Map()
  const sidebarRight = { mounted, openContent: (kind, params, options) => opens.push({ kind, params, options }) }
  const sidebarRightTabs = { register(type) { types.set(type.id, type); return () => types.delete(type.id) } }
  const { document, window, open, click, act, slots, findButton, frame, panel, reads } = await setup(context, {
    native: true, remotes: { sidebarRight, sidebarRightTabs }, extensions: window => { window.innerWidth = 1440 },
    nativeTurn,
  })
  const body = slots.entries('sidebar.right.pane.tab')[0]
  const action = slots.entries('conversation.chat.user-actions')[0]
  const type = types.get(body.options.key)
  assert.equal(type.title(), 'Work details')
  const host = document.createElement('div')
  host.dataset.conversationScroll = ''
  host.getBoundingClientRect = () => ({ top: 48, bottom: 800 })
  let positioned = 0
  window.HTMLElement.prototype.scrollIntoView = function () {
    if (this.dataset.workOriginal) { host.scrollTop = 0; positioned++ }
  }
  document.body.appendChild(host)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(host)
  const other = document.createElement('button')
  other.dataset.workOriginal = 'unrelated'
  document.body.prepend(other)
  let commands
  const bind = async (index, lifetime, visible = true) => {
    const tab = { visible, signal: lifetime.signal, navigation: { params: opens[index].params },
      actions: { close: () => lifetime.abort(), bindCommands(value) { commands = value; return () => { commands = null } } } }
    await act(async () => root.render(h('section', null, h(body.component, { useTabInfo: () => ({ tab }) }),
      h(action.component, { messageId: message.id }))))
  }
  const first = new AbortController()
  const second = new AbortController()
  await open('A')
  assert.equal(opens[0].kind, type.kind)
  assert.equal(opens[0].options.destination, 'sidebar')
  await bind(0, first)
  assert.equal(panel().dataset.workDetail, 'A')
  await open('B')
  assert.equal(opens[1].options.key, opens[0].options.key)
  assert.equal(panel(), null)
  await act(async () => first.abort())
  await bind(1, second)
  assert.equal(panel().dataset.workDetail, 'B')
  assert.equal(panel().querySelectorAll('[role=tab]').length, 2)
  panel().querySelector('.bt-detail-body').scrollTop = 155
  await bind(1, second, false)
  window.innerWidth = 1024
  window.dispatchEvent(new window.Event('resize'))
  await frame()
  assert.equal(opens.length, 2)
  await bind(1, second)
  for (const [width, destination] of [[1279, 'float'], [1280, 'sidebar']]) {
    window.innerWidth = width
    window.dispatchEvent(new window.Event('resize'))
    await frame()
    assert.equal(opens.at(-1).options.destination, destination)
    await bind(opens.length - 1, second)
    assert.equal(panel().querySelectorAll('[role=tab]').length, 2)
    assert.equal(panel().querySelector('.bt-detail-body').scrollTop, 155)
  }
  assert.equal(reads().length, 2)
  await click(findButton('Open original message'))
  await frame()
  assert.equal(second.signal.aborted, true)
  assert.equal(document.activeElement.dataset.workOriginal, 'request')
  document.activeElement.getBoundingClientRect = () => ({ top: 109 - host.scrollTop, bottom: 143 - host.scrollTop })
  host.scrollTop = 152
  await frame()
  await frame()
  assert.equal(positioned, 2)
  assert.equal(host.scrollTop, 0)
  await click(document.activeElement)
  await frame()
  assert.equal(document.activeElement.dataset.openWork, 'B')
  const last = new AbortController()
  await open('A')
  await bind(opens.length - 1, last)
  const count = reads().length
  await act(async () => commands.refresh())
  assert.equal(reads().length, count + 1)
  await click(findButton('Open original message'))
  await frame()
  host.scrollTop = 152
  document.activeElement.getBoundingClientRect = () => ({ top: -43, bottom: -9 })
  document.dispatchEvent(new window.WheelEvent('wheel'))
  await frame()
  await frame()
  assert.equal(positioned, 3)
  assert.equal(host.scrollTop, 152)
  await click(document.activeElement)
  await frame()
  const closing = new AbortController()
  await open('A')
  await bind(opens.length - 1, closing)
  await act(async () => closing.abort())
  await frame()
  assert.equal(commands, null)
  assert.equal(panel(), null)
  assert.equal(document.activeElement.dataset.openWork, 'A')
  await act(async () => root.unmount())
})
