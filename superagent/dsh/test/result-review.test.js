import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { ResultReview, ResultReviewSummary } from '../src/client/result-review.js'
import { resultReviewZh, resultReviewZhTW } from '../src/client/result-review-i18n.js'

function detailFor(reportId = 'r2') {
  const address = { instanceId: 'product', workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket', directionVersion: 2 }
  const detail = { ...address, conversationId: 'main', mainId: 'owner', intake: 'accepted', reportId,
    assignment: { id: 'run', generation: 'g2', sessionId: 'session' } }
  const version = { ...address, reportId, resultVersion: `fingerprint-${reportId}` }
  const report = { ...version, assignmentId: 'run', result: `Archive ${reportId}`, evidence: 'Worker statement', at: 30,
    artifacts: [{ path: 'archive.zip', bytes: 42, sha256: 'a'.repeat(64) }], tools: [{ tool: 'run_command', outcome: 'success' }] }
  const summary = { directionVersion: 2, generation: 'g2', reportId, resultVersion: version.resultVersion, restricted: false,
    verification: 'expired', total: 2, passed: 0 }
  const test = { ...version, assignmentId: 'run', generation: 'g2', method: 'check manifest', directionVersion: 2, at: 32,
    decision: 'Inspect archive', reason: 'Check export', jobId: 'verify', checkpointId: 'checkpoint', targetVersion: 'target',
    state: 'running', status: 'unverified', current: true }
  const earlier = { ...version, assignmentId: 'former', generation: 'g1', reportId: 'r1', resultVersion: 'fingerprint-r1',
    directionVersion: 1, checkpointId: 'old-check', targetVersion: 'old-target', at: 12, status: 'passed', current: false,
    measurement: { kind: 'bytes', path: 'previous.zip', expected: 42, observed: 42, sha256: 'a'.repeat(64) } }
  return { ...detail, resultReview: { ...address, mainId: 'owner', conversationId: 'main', goal: 'Export', generation: 'g2',
    version, report, summary, history: 'available', tests: [], personal: { status: 'pending' },
    deliveries: [{ sequence: 1, state: 'sent' }, { sequence: 2, state: 'unknown' }],
    previousReports: [{ ...report, reportId: 'r1', directionVersion: 1, assignmentId: 'former', resultVersion: 'fingerprint-r1',
      result: 'Previous archive', artifacts: [{ ...report.artifacts[0], path: 'previous.zip' }] }],
    dependencies: [{ ticketId: 'prior', goal: 'Source data', requiredVersion: 1, currentVersion: 2, state: 'changed' }],
    criteria: [{ id: 'manifest', text: 'Matches the manifest', status: 'unverified', latest: test, history: [test] },
      { id: 'size', text: 'bytes(previous.zip) = 42', status: 'expired', history: [earlier] }] } }
}

function mount(context, actions = {}) {
  const { window } = new JSDOM('<main class="bt-detail-body"></main>', { url: 'http://localhost/' })
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const scroll = document.querySelector('main')
  const root = createRoot(scroll)
  const previews = []
  const escapes = []
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const render = detail => act(async () => root.render(h('aside', { onKeyDown: event => escapes.push(event.key) },
    h('header', null, h(ResultReviewSummary, { summary: detail?.resultReview?.summary })),
    h(ResultReview, { ...actions, detail, onPreview: (request, button) => previews.push({ request, button }) }))))
  const click = node => act(async () => node.click())
  return { render, click, window, document, scroll, previews, escapes }
}

test('card and details agree, evidence preserves the selected condition, scroll and focus on Back or Escape', async context => {
  const { render, click, window, document, scroll, previews, escapes } = mount(context)
  const detail = detailFor()
  await render(detail)
  const card = document.querySelector('header .bt-result-summary')
  assert.equal(card.textContent, document.querySelector('section .bt-result-summary').textContent)
  assert.match(card.textContent, /Expired.*0 of 2 passed/u)
  assert.match(scroll.textContent, /Report received.*Delivered.*Receipt unknown.*Awaiting your review/u)
  assert.match(scroll.textContent, /Source data.*Version changed.*Waiting for the test result/u)
  const [first, second] = document.querySelectorAll('[data-result-criterion] button[aria-expanded]')
  scroll.scrollTop = 83
  await click(first)
  const evidence = document.getElementById(first.getAttribute('aria-controls'))
  assert.equal(document.activeElement.textContent, 'Back to condition')
  assert.match(evidence.textContent, /check manifest.*Inspect archive.*Check export.*Assignment IDrun/u)
  await click(evidence.querySelector('summary'))
  const file = evidence.querySelector('.bt-result-report li button')
  assert.equal(file.textContent, 'archive.zip')
  await click(file)
  assert.equal(previews[0].button, file)
  assert.deepEqual(previews[0].request, { ...detail.resultReview.version, criterionId: 'manifest',
    artifact: detail.resultReview.report.artifacts[0] })
  scroll.scrollTop = 190
  await click(evidence.querySelector('button'))
  assert.equal(document.activeElement, first)
  assert.equal(scroll.scrollTop, 83)
  await click(second)
  assert.match(document.querySelector('.bt-result-evidence').textContent, /expired for this result.*Passed.*Direction v1.*former.*Report for this check.*Previous archive/u)
  const escape = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => { document.activeElement.dispatchEvent(escape) })
  assert.deepEqual(escapes, [])
  assert.ok(escape.defaultPrevented)
  assert.equal(document.activeElement, second)
  assert.equal(second.getAttribute('aria-expanded'), 'false')
})

test('file checks trace the measurement, intake decision, run and version without claiming that a job verified them', async context => {
  const { render, click, document, scroll } = mount(context)
  const detail = detailFor()
  const { criteria, summary } = detail.resultReview
  const latest = { ...detail.resultReview.version, assignmentId: 'run', generation: 'g2', current: true, status: 'failed',
    measurement: { kind: 'bytes', path: 'archive.zip', expected: 43, observed: 42, sha256: 'a'.repeat(64) },
    decisionId: 'admission', mandateId: 'scope', checkpointId: 'file-check', targetVersion: 'target', at: 35 }
  criteria[0] = { id: 'new-size', text: 'bytes(archive.zip) = 43', status: 'failed', latest, history: [latest] }
  summary.verification = 'failed'
  await render(detail)
  const row = document.querySelector('[data-result-criterion=new-size]')
  assert.match(row.textContent, /Failed.*archive.zip.*File size comparison.*Verified byProduct Host.*passing check/u)
  const button = row.querySelector('button')
  await click(button)
  const evidence = row.querySelector('[data-result-checkpoint=file-check]')
  assert.match(evidence.textContent, /Expected value43 bytes.*Observed value42 bytes.*File fingerprint.*Direction v2.*Report IDr2/u)
  assert.match(evidence.textContent, /Intake decision IDadmission.*Mandate IDscope.*Product Host.*Assignment IDrun.*Execution generationg2/u)
  assert.doesNotMatch(evidence.textContent, /Validation job|Exit code|Worker statement/u)
  assert.equal(document.querySelector('header .bt-result-summary').textContent, document.querySelector('section .bt-result-summary').textContent)
  await click(row.querySelector('.bt-result-evidence button'))
  assert.equal(document.activeElement, button)
  const job = detailFor()
  Object.assign(job.resultReview.criteria[0].latest, { state: 'exited', exitCode: 0 })
  await render(job)
  assert.match(scroll.textContent, /The job ended without a verified condition result/u)
  assert.doesNotMatch(document.querySelector('[data-result-criterion=manifest]').textContent, /Product Host|admission|Observed value/u)
})

test('new versions, conflicting snapshots and restricted access clear previously visible evidence', async context => {
  const { render, click, document, scroll } = mount(context)
  await render(detailFor())
  await click(document.querySelector('[aria-expanded]'))
  await render(detailFor('r3'))
  assert.equal(document.querySelector('.bt-result-evidence'), null)
  assert.doesNotMatch(scroll.textContent, /Archive r2/u)
  const late = detailFor('r3')
  late.resultReview.version.resultVersion = 'replaced'
  await render(late)
  assert.match(document.querySelector('[role=status]').textContent, /Work changed/u)
  assert.doesNotMatch(scroll.textContent, /Archive r3/u)
  const remote = detailFor('r3')
  remote.resultReview.summary.restricted = true
  remote.resultReview.history = 'restricted'
  await render(remote)
  assert.match(scroll.textContent, /Verification restricted.*host only/u)
  assert.match(scroll.textContent, /bytes\(previous\.zip\) = 42/u)
  assert.doesNotMatch(scroll.textContent, /check manifest|Source data|Previous archive|archive\.zip|Worker statement|0 of 2|Product Host|fingerprint-r|a{64}/u)
  assert.equal(document.querySelector('button'), null)
  await render(undefined)
  assert.equal(scroll.textContent, '')
})

test('review retries keep their identity until a fresh read confirms the version and revisions show the difference', async context => {
  const calls = []
  const detail = detailFor()
  detail.resultReview.confirmationId = 'same-account-and-version'
  const actions = { canConfirm: true, call: async (name, payload) => {
    calls.push({ name, payload })
    throw new Error('Reply lost')
  }, onRefresh: async () => detail }
  const { render, click, scroll } = mount(context, actions)
  await render(detail)
  const prompt = scroll.querySelector('.bt-confirm-version')
  await click(prompt.querySelector('summary'))
  assert.match(prompt.textContent, /Export.*Direction v2.*r2.*fingerprint-r2.*manifest/u)
  await click(prompt.querySelector('.bt-send'))
  assert.match(prompt.textContent, /could not be verified/u)
  detail.resultReview.personal = { status: 'confirmed', confirmedAt: 1200 }
  await click(prompt.querySelector('.bt-send'))
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls[0].name, 'work-review')
  assert.equal(calls[0].payload.commandId, detail.resultReview.confirmationId)
  await render(detail)
  assert.equal(scroll.querySelector('.bt-confirm-version'), null)
  actions.previous = detail.resultReview.version
  await render(detailFor('r3'))
  assert.match(scroll.querySelector('[role=alert]').textContent, /fingerprint-r2.*fingerprint-r3/u)
})

test('delivery tour respects the selected evidence, versions and confirmation boundaries', async context => {
  const calls = []
  const { render, click, document, scroll, previews } = mount(context, { canConfirm: true, call: (...args) => calls.push(args) })
  const detail = detailFor()
  detail.resultReview.confirmationId = 'current'
  await render(detail)
  const evidence = document.querySelector('[data-result-criterion=manifest] button[aria-expanded]')
  await click(evidence)
  const button = label => [...document.querySelectorAll('button')].find(node => node.textContent === label)
  const start = button('How to review a delivery')
  assert.ok(start)
  scroll.scrollTop = 98
  await click(start)
  const tour = document.querySelector('dialog[open]')
  assert.match(tour.textContent, /r2/u)
  await click(button('Next'))
  assert.match(tour.textContent, /Report and files/u)
  await click(button('Next'))
  assert.match(tour.textContent, /Acceptance criteria/u)
  await click(button('Next'))
  assert.match(tour.textContent, /Earlier reports/u)
  await click(button('Next'))
  assert.match(tour.textContent, /Review this version/u)
  await click(button('Done'))
  assert.equal(document.activeElement, start)
  assert.equal(scroll.scrollTop, 98)
  assert.equal(evidence.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(calls, [])
  assert.deepEqual(previews, [])
  await click(start)
  await render(detailFor('r3'))
  assert.equal(document.querySelector('dialog[open]'), null)
  const restricted = detailFor('r3')
  restricted.resultReview.summary.restricted = true
  await render(restricted)
  assert.equal(button('How to review a delivery'), undefined)
})

test('both translations preserve the parameters for counts, versions and evidence controls', () => {
  const placeholders = text => (text.match(/\{\w+\}/gu) ?? []).sort()
  for (const dictionary of [resultReviewZh, resultReviewZhTW]) {
    for (const key of ['{passed} of {total} passed', 'Direction v{version}', 'Evidence for {condition}',
      'Back to condition', 'Personal confirmation', 'Required direction', 'Verification restricted', 'Intake decision ID',
      'Report for this check', 'Product Host', 'File size comparison', 'Package findings · {count}', 'Office package check',
      'SHA-256 comparison', 'Expected value', 'Observed value']) assert.ok(dictionary[key])
    for (const [key, text] of Object.entries(dictionary)) assert.deepEqual(placeholders(text), placeholders(key))
  }
})
