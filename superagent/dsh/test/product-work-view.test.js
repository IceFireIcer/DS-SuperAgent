import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { mountProduct } from './helpers/mount-product.js'

const plugin = dirname(dirname(fileURLToPath(import.meta.url)))
const requireHarness = createRequire(join(plugin, 'dev/harness/package.json'))
const { JSDOM } = requireHarness('jsdom')

test('Main work cards keep an answerable view separate from a read-only result view', async () => {
  const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', {
    url: 'http://localhost/', pretendToBeVisual: true,
  })
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.HTMLElement.prototype.scrollIntoView = () => {}
  const cleanups = []
  let root
  try {
    const React = requireHarness('react')
    const { createRoot } = requireHarness('react-dom/client')
    const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/product.js')],
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
      external: ['react', 'react-dom', '@deepseek-ai/*'] })
    const module = { exports: {} }
    const requests = []
    const questionView = { title: 'Choose a note layout', view: { type: 'stack', children: [
      { type: 'choice', id: 'layout', label: 'Layout', options: [
        { label: 'Compact', value: 0 }, { label: 'Detailed', value: false }, { label: 'Wide', value: 'wide' },
      ] },
      { type: 'submit', id: 'submit-layout', label: 'Send layout' },
    ] } }
    const readOnlyView = { title: 'Review only', view: { type: 'options', id: 'review', options: [
      { label: 'Read only choice' },
    ] } }
    const resultView = { title: 'Chosen layout', view: { type: 'metric', label: 'Layout', value: 'Detailed' } }
    const history = { messages: [], sources: [], preparations: [], health: { state: 'ready' }, works: [{
      brief: { id: 'brief-view', workItemId: 'item-view', goal: 'Create a reviewed note.', constraints: 'Choose a layout.',
        acceptanceCriteria: 'Return a file and view.', target: 'local-only' },
      receipt: { status: 'accepted', ticketId: 'ticket-view' }, status: 'waiting',
      control: { workItemId: 'item-view', ticketId: 'ticket-view', ticketVersion: 2,
        permissions: { actorId: 'alice', canStop: true, canResume: false, canRetry: false, canAnswer: true },
        assignment: { id: 'assignment-view', generation: 'generation-view', sessionId: 'worker-view', state: 'ended' },
        attention: { id: 'attention-view', version: 1, status: 'waiting', question: 'View: Choose a note layout',
          options: [], freeText: true, assignmentId: 'assignment-view', sessionId: 'worker-view', view: questionView } },
    }, {
      brief: { id: 'brief-read-only', workItemId: 'item-read-only', goal: 'Wait for the local operator.', constraints: 'Remote view.',
        acceptanceCriteria: 'Keep the view read-only.', target: 'local-only' },
      receipt: { status: 'accepted', ticketId: 'ticket-read-only' }, status: 'waiting',
      control: { workItemId: 'item-read-only', ticketId: 'ticket-read-only', ticketVersion: 1,
        permissions: { actorId: 'alice', canStop: false, canResume: false, canRetry: false, canAnswer: false },
        assignment: { id: 'assignment-read-only', generation: 'generation-read-only', sessionId: 'worker-read-only', state: 'ended' },
        attention: { id: 'attention-read-only', version: 1, status: 'waiting', question: 'View: Review only',
          options: [], freeText: true, assignmentId: 'assignment-read-only', sessionId: 'worker-read-only', view: readOnlyView } },
    }, {
      brief: { id: 'brief-result', workItemId: 'item-result', goal: 'Edit the Word document.', constraints: 'Keep structure.',
        acceptanceCriteria: 'Return the checked file.', target: 'local-only' },
      receipt: { status: 'accepted', ticketId: 'ticket-result' }, status: 'success',
      outcome: { status: 'success', summary: 'Edited the document.', evidence: 'Checked the package.', nextStep: 'Review.',
        artifacts: [{ path: 'edited.docx', bytes: 20, sha256: 'a'.repeat(64) }], view: resultView },
    }, {
      brief: { id: 'brief-planned', workItemId: 'planned', planned: true, goal: 'Prepare the next work item.',
        constraints: '', acceptanceCriteria: '', target: 'local-only' },
      receipt: { status: 'routing', workBriefId: 'brief-planned', workItemId: 'planned', nextStep: 'Waiting for Router.' }, status: 'routing',
    }] }
    const fetch = async (_url, options) => {
      const { endpoint, payload } = JSON.parse(options.body)
      requests.push([endpoint, payload])
      const value = endpoint === 'open' ? { instanceId: 'private' }
        : endpoint === 'history' ? structuredClone(history)
          : endpoint === 'work-board' ? { items: history.works.map(work => ({
            id: work.brief.workItemId, ticketId: work.receipt.ticketId, goal: work.brief.goal, createdAt: 1,
            state: work.status === 'success' ? 'delivered' : 'waiting-human', status: work.status,
            question: work.control?.attention ? work.control : undefined,
          })) }
          : endpoint === 'directory-options' ? { default: { environmentId: 'local', root: '/work' }, directories: [] }
            : endpoint === 'execution-options' ? { policy: { defaultTarget: 'local-only', requiredPermissions: [] }, environments: [] }
              : endpoint === 'observe-list' ? { items: [] }
                : endpoint === 'work-answer-view' ? (() => {
                  const work = history.works[0]
                  work.status = 'success'
                  work.progress = { running: false, reason: 'ready-report', verification: 'evidence', deliveries: [],
                    report: { id: 'report-view', assignmentId: work.control.assignment.id, directionVersion: work.control.ticketVersion } }
                  work.control.permissions.canAnswer = false
                  work.control.attention.status = 'answered'
                  work.control.attention.answerView = { action: payload.action, values: payload.values }
                  return { attention: work.control.attention, input: { id: 'input-view' } }
                })()
                  : null
      if (value === null) throw new Error(`Unexpected endpoint: ${endpoint}`)
      return { ok: true, json: async () => ({ ok: true, value }) }
    }
    runInNewContext(outputFiles[0].text, { module, exports: module.exports,
      require: id => id === 'react' ? React : id === '@deepseek-ai/dsh-client-ui-primitives' ? {} : requireHarness(id),
      window: dom.window, document: dom.window.document, navigator: dom.window.navigator, fetch,
      requestAnimationFrame: dom.window.requestAnimationFrame, cancelAnimationFrame: dom.window.cancelAnimationFrame,
      crypto: globalThis.crypto, sessionStorage: dom.window.sessionStorage, setTimeout, clearTimeout,
      setInterval, clearInterval, structuredClone, AbortController, Blob, URL, console, MutationObserver: dom.window.MutationObserver })
    let surface
    module.exports.applyProduct({ get: name => name === 'locale' ? 'en-US' : undefined, effect: (effect, label) => {
      if (['superagent: follow the shared Main', 'superagent: active surface'].includes(label)) cleanups.push(effect())
    }, slots: { inject: (_name, register) => register(), register: ({ name }, component) => {
      if (name === 'main.conversation') surface = component
      return () => {}
    } } })
    root = createRoot(dom.window.document.querySelector('#root'))
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); root.render(React.createElement(surface)) })
    assert.match(dom.window.document.body.textContent, /Choose a note layout/u)
    assert.match(dom.window.document.body.textContent, /Chosen layout/u)
    const waitingFacts = dom.window.document.querySelector('[data-work-item-id="item-view"] .bt-brief-facts')
    assert.match(waitingFacts?.textContent ?? '', /Waiting reasonView: Choose a note layout/u)
    const readOnly = dom.window.document.querySelector('[data-main-question="attention-read-only"]')
    await React.act(async () => readOnly.querySelector('.bt-question-header').click())
    assert.match(readOnly.textContent, /only an authorized user can answer/u)
    assert.match(readOnly?.querySelector('.bt-main-work-view')?.innerHTML ?? '', /dv-q-settled/u)
    assert.equal(readOnly?.querySelectorAll('.bt-main-work-view button').length, 0,
      'a waiting view without answer permission is read-only')
    const findButton = label => dom.window.document.querySelector(`.bt-pages [data-page="${label.toLowerCase()}"]`)
    const mainStatus = dom.window.document.querySelector('[data-ticket-id="ticket-view"] [role=status]').textContent
    await React.act(async () => findButton('Work').click())
    const boardTicket = dom.window.document.querySelector('.bt-work-board-item[data-ticket-id="ticket-view"]')
    assert.equal(boardTicket?.querySelector('[role=status]')?.textContent, mainStatus)
    const answer = [...boardTicket.querySelectorAll('.bt-choice-trigger')].find(button => button.textContent.includes('Compact'))
    assert.ok(answer, 'the Work view exposes the same Ticket question')
    await React.act(async () => answer.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    const detailed = [...dom.window.document.querySelectorAll('.bt-choice-menu [role=menuitemradio]')]
      .find(button => button.textContent.includes('Detailed'))
    assert.ok(detailed, 'the structured choice exposes every original option')
    await React.act(async () => detailed.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    const submit = [...boardTicket.querySelectorAll('button')].find(button => button.textContent.includes('Send layout'))
    assert.ok(submit, 'the structured choice keeps its submit action')
    await React.act(async () => submit.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    const request = requests.find(([endpoint]) => endpoint === 'work-answer-view')?.[1]
    assert.deepEqual(request?.values, { inputs: { layout: false } })
    assert.equal(typeof request?.values?.inputs?.layout, 'boolean')
    assert.equal(request?.attentionId, 'attention-view')
    assert.equal(request?.conversationId, 'main')
    assert.equal(request?.attentionVersion, 1)
    assert.equal(request?.expectedDirectionVersion, 2)
    assert.equal(request?.expectedGeneration, 'generation-view')
    assert.equal(request?.commandId.length > 0, true)
    assert.equal(dom.window.document.querySelector('.bt-work-board-item[data-ticket-id="ticket-view"] [role=status]')?.textContent,
      'Work complete')
    await React.act(async () => findButton('Main').click())
    assert.equal(dom.window.document.querySelector('[data-ticket-id="ticket-view"] [role=status]')?.textContent, 'Report received')
    const plannedFacts = dom.window.document.querySelector('[data-work-item-id="planned"] .bt-brief-facts')
    assert.match(plannedFacts?.textContent ?? '', /PlanPlanned/u)
    const settledFacts = dom.window.document.querySelector('[data-work-item-id="item-view"] .bt-brief-facts')
    assert.match(settledFacts?.textContent ?? '', /AssignmentGeneration ended/u)
    assert.match(settledFacts?.textContent ?? '', /VerificationEvidence recorded/u)
    const settled = [...dom.window.document.querySelectorAll('.bt-main-work-view .dv-view-seg button')]
      .find(button => button.textContent.includes('Detailed'))
    assert.equal(settled?.disabled, true, 'an answered structured choice is read-only in Main as well')
  } finally {
    for (const cleanup of cleanups.reverse()) cleanup?.()
    if (root) await requireHarness('react').act(async () => root.unmount())
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.HTMLElement = previous.HTMLElement
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.IS_REACT_ACT_ENVIRONMENT
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator })
    dom.window.close()
  }
})

test('one Main card keeps planning, dispatch, review and delivery independent for A and B', async context => {
  const message = { id: 'request', role: 'user', sequence: 1, text: 'Check A and B.', status: 'completed' }
  const origin = { instanceId: 'fixture', mainId: 'main', conversationId: 'main' }
  const work = (id, position) => ({ brief: { id: 'brief', workItemId: id, mainMessageId: message.id, position,
    goal: 'Check ' + id, planned: true, constraints: 'Read only', acceptanceCriteria: 'Verify ' + id },
  receipt: { status: 'routing', workBriefId: 'brief', workItemId: id }, status: 'routing' })
  const a = work('A', 0)
  const b = work('B', 1)
  a.planConflict = { id: 'conflict-id', plannedFingerprint: 'original', attemptedFingerprint: 'replacement' }
  b.receipt.ticketId = 'ticket-B'
  const legacy = { brief: { id: 'old', workItemId: 'old', planned: false, goal: 'Old note.' },
    receipt: { status: 'accepted', ticketId: 'legacy-ticket' }, status: 'pending' }
  const history = { ...origin, mainSessionId: 'main-fixture', generation: 1, health: { state: 'ready' },
    messages: [message], works: [b, a, legacy] }
  const delayed = Promise.withResolvers()
  function detail(payload) {
    const row = payload.workItemId === 'A' ? a : b
    const { assignment, ticketVersion: directionVersion } = row.control
    const result = { ...payload, goal: row.brief.goal, briefGoal: message.text, directionVersion, assignment,
      status: row.status, nextStep: 'Review.', messageId: message.id, messageSequence: message.sequence }
    if (!payload.resultReview) return result
    const reportId = row.progress.report.id
    const summary = { directionVersion, generation: assignment.generation, reportId,
      verification: row === b ? 'passed' : 'failed', restricted: false }
    return { ...result, resultReview: { summary } }
  }
  const { document, window, act, click, key, requests, responses, findButton } = await mountProduct(context, { responses: {
    history: () => history,
    'work-detail': payload => payload.resultReview && payload.workItemId === 'B' && b.control.ticketVersion === 1
      ? delayed.promise : detail(payload),
  } })
  const refresh = () => act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
  const frame = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(resolve)) })
  const row = id => document.querySelector('.bt-brief-item[data-work-item-id="' + id + '"]')
  const facts = id => row(id).querySelector('.bt-brief-facts').textContent
  const phase = id => row(id).querySelector('[data-phase]').dataset.phase
  const card = row('A').closest('[data-work-brief-id]')
  assert.equal(card.closest('[data-main-message-id]').dataset.mainMessageId, 'request')
  assert.deepEqual([...card.querySelectorAll('.bt-brief-item')].map(item => item.dataset.workItemId), ['A', 'B'])
  assert.equal(phase('A'), 'planned')
  assert.equal(phase('B'), 'routing')
  assert.match(facts('A'), /PlanPlanned/u)
  assert.match(facts('A'), /No assignment recorded/u)
  assert.match(card.textContent, /Conflicting request. The original plan was kept/u)
  assert.deepEqual(JSON.parse(card.querySelector('footer pre').textContent).conflict, a.planConflict)
  assert.equal(phase('old'), 'unconfirmed')
  assert.match(row('old').textContent, /lacks execution and delivery details/u)
  assert.equal(row('old').textContent.includes('View in Worker'), false)
  for (const item of [a, b]) {
    const { workItemId } = item.brief
    const ticketId = 'ticket-' + workItemId
    item.receipt = { ...item.receipt, status: 'accepted', ticketId }
    item.status = 'pending'
    item.control = { workItemId, ticketId, ticketVersion: 1, permissions: {} }
    item.progress = { running: false, verification: 'missing', deliveries: [] }
  }
  a.status = 'blocked'
  a.progress.reason = 'environment-waiting'
  a.executionSelection = { status: 'waiting', ticketId: 'ticket-A', reason: 'Device A offline' }
  b.control.assignment = { id: 'assign-B', generation: 'generation-B', sessionId: 'worker-B', state: 'pending', environment: { id: 'device-B' } }
  await refresh()
  assert.equal(phase('A'), 'environment-waiting')
  assert.match(facts('A'), /Waiting reasonDevice A offline/u)
  assert.equal(phase('B'), 'assigned')
  assert.match(facts('B'), /AssignmentAssigned · device-B/u)
  assert.equal(facts('B').includes('offline'), false)
  a.status = 'waiting'
  a.control.assignment = { id: 'assign-A', generation: 'generation-A', sessionId: 'worker-A', state: 'ended' }
  a.control.attention = { id: 'question-A', version: 1, status: 'waiting', assignmentId: 'assign-A', sessionId: 'worker-A',
    reason: 'Approval required', question: 'Approve A?', options: ['Yes'], freeText: true }
  a.progress.reason = 'waiting-human'
  delete a.executionSelection
  function report(item, reportId, deliveries) {
    item.control.assignment.state = 'ended'
    item.status = 'success'
    item.reviewTarget = origin
    item.progress = { running: false, reason: 'ready-report', verification: 'evidence',
      report: { id: reportId, assignmentId: item.control.assignment.id, directionVersion: item.control.ticketVersion },
      deliveries: deliveries.map((state, sequence) => ({ id: reportId + sequence, sequence, state })) }
  }
  report(b, 'old-report', ['pending', 'unknown', 'dropped'])
  await refresh()
  assert.equal(phase('A'), 'waiting')
  assert.match(facts('A'), /Waiting reasonApproval required/u)
  assert.match(facts('A'), /No delivery receipt/u)
  assert.match(facts('B'), /Delivery pending · Delivery needs reconciliation · Delivery dropped/u)
  const reviews = () => requests.filter(request => request.endpoint === 'work-detail' && request.payload.resultReview)
  assert.equal(reviews().length, 0)
  await click(row('B').querySelector('summary'))
  await frame()
  assert.deepEqual(reviews()[0].payload, { ...origin, workBriefId: 'brief', workItemId: 'B', ticketId: 'ticket-B', resultReview: true })
  const stale = detail(reviews()[0].payload)
  stale.resultReview.summary.verification = 'failed'
  b.control.ticketVersion++
  await refresh()
  assert.match(facts('B'), /Evidence out of date/u)
  assert.equal(facts('B').includes('Delivery pending'), false)
  report(b, 'report-B', ['sent'])
  await refresh()
  await act(async () => delayed.resolve(stale))
  assert.equal(row('B').querySelector('[data-result-report]').dataset.resultReport, 'report-B')
  assert.match(facts('B'), /VerificationPassed/u)
  assert.match(facts('B'), /Delivery sent/u)
  assert.equal(phase('A'), 'waiting')
  a.control.attention.status = 'answered'
  report(a, 'report-A', ['sent'])
  await refresh()
  await click(row('A').querySelector('summary'))
  await frame()
  assert.match(facts('A'), /VerificationFailed/u)
  assert.match(facts('A'), /Delivery sent/u)
  assert.match(facts('B'), /VerificationPassed/u)
  const trigger = row('A').querySelector('[data-open-work]')
  await click(trigger)
  assert.equal(document.querySelector('[data-work-detail]').dataset.workDetail, 'A')
  await key(findButton('Close details'), 'Escape')
  await frame()
  assert.equal(document.activeElement, trigger)
  assert.equal(row('A').open, true)
  assert.equal(row('B').open, true)

  responses['work-detail'] = payload => {
    const result = detail(payload)
    result.resultReview.summary.restricted = true
    return result
  }
  report(a, 'restricted-A', ['sent'])
  await refresh()
  assert.match(facts('A'), /Verification restricted/u)
  assert.equal(row('A').querySelector('[data-result-status]'), null)
  responses['work-detail'] = payload => ({ ...detail(payload), workItemId: 'B' })
  report(a, 'unmatched-A', ['sent'])
  await refresh()
  assert.match(facts('A'), /Verification needed/u)
  assert.equal(row('A').querySelector('[data-result-status]'), null)
  assert.match(facts('B'), /VerificationPassed/u)
})

test('structured choice values keep their original type through the product menu', async () => {
  const dom = new JSDOM('<!doctype html><html><body><main id="root"></main></body></html>', {
    url: 'http://localhost/', pretendToBeVisual: true,
  })
  const previous = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  try {
    const React = requireHarness('react')
    const { act, createElement, useState } = React
    const { createRoot } = requireHarness('react-dom/client')
    const { outputFiles } = await build({ entryPoints: [join(plugin, 'src/client/product-work-view.js')],
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
      external: ['react', 'react-dom', '@deepseek-ai/*'] })
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, { module, exports: module.exports,
      require: id => id === 'react' ? React : id === '@deepseek-ai/dsh-client-ui-primitives' ? {} : requireHarness(id),
      window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
      requestAnimationFrame: dom.window.requestAnimationFrame, cancelAnimationFrame: dom.window.cancelAnimationFrame,
      setTimeout, clearTimeout, structuredClone, console })
    const view = { type: 'stack', children: [
      { type: 'choice', id: 'layout', label: 'Layout', options: [
        { label: 'Compact', value: 0 }, { label: 'Detailed', value: false }, { label: 'Wide', value: 'wide' },
      ] },
      { type: 'submit', id: 'submit-layout', label: 'Send layout' },
    ] }
    const submitted = []
    let latestDraft
    const root = createRoot(dom.window.document.querySelector('#root'))
    function Harness() {
      const [draft, setDraft] = useState({ inputs: { layout: 0 } })
      latestDraft = draft
      return createElement(module.exports.WorkAnswerFields, { view, draft, busy: false,
        change: patch => setDraft(value => ({ ...value, ...patch })), submit: answer => submitted.push(answer) })
    }
    await act(async () => root.render(createElement(Harness)))
    const trigger = dom.window.document.querySelector('.bt-choice-trigger')
    assert.equal(trigger.textContent, 'Compact')
    await act(async () => trigger.click())
    const detailed = [...dom.window.document.querySelectorAll('.bt-choice-menu [role=menuitemradio]')]
      .find(button => button.textContent.includes('Detailed'))
    assert.ok(detailed)
    await act(async () => detailed.click())
    assert.equal(latestDraft.inputs.layout, false)
    assert.equal(typeof latestDraft.inputs.layout, 'boolean')
    const submit = [...dom.window.document.querySelectorAll('button')].find(button => button.textContent.includes('Send layout'))
    assert.ok(submit)
    await act(async () => submit.click())
    assert.equal(submitted.length, 1)
    assert.equal(submitted[0].action, 'submit-layout')
    assert.equal(submitted[0].values.inputs.layout, false)
    assert.equal(typeof submitted[0].values.inputs.layout, 'boolean')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    await act(async () => root.unmount())
  } finally {
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.HTMLElement = previous.HTMLElement
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.IS_REACT_ACT_ENVIRONMENT
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator })
    dom.window.close()
  }
})
