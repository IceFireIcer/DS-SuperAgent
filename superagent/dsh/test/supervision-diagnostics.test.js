import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { WorkControl, WORK_CONTROL_CSS } from '../src/client/work-control.js'
import { supervisionDiagnosticsZh, supervisionDiagnosticsZhTW } from '../src/client/supervision-diagnostics-i18n.js'

const target = { instanceId: 'local', conversationId: 'main', mainId: 'review', workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' }
const detail = { ...target, goal: 'Review the notes', directionVersion: 3, assignment: { generation: 'g1' } }
const work = { ...target, generation: 'g1', assignmentId: 'a', directionVersion: 3 }

function snapshot() {
  const evidence = { generation: 'g1', assignmentId: 'a', directionVersion: 3, reportId: 'r1', text: 'Worker checked the first note' }
  const proposal = { id: 'first', fingerprint: 'fp', version: 'supervisor-r4', status: 'proposed', kind: 'correct', createdAt: 50,
    current: true, canDecide: true, reason: 'Missing second note', recommendation: 'Compare both notes', impact: 'New direction', target: work, evidence }
  const diagnostics = { ...target, controlRevision: 'work-revision', generation: 'g1', ticketVersion: 3, canDecide: true,
    diagnosis: { finding: 'loop', at: 60, reason: 'Repeated output', progress: { at: 30, assignmentId: 'a', reportId: 'r1', evidence: evidence.text } },
    repeatedExecution: { kind: 'repeated-failure', executions: 2, failures: 2, jobs: [{ id: 'two', exitCode: 2, at: 40 }] },
    history: [{ finding: 'no-progress', current: false, at: 10, evidence: { ...evidence, reportId: 'older', generation: 'g0', assignmentId: 'old', directionVersion: 2 } }],
    recoveries: [{ kind: 'remote-work', status: 'checked', current: true, at: 55 }], proposals: [proposal], next: 'decision',
    faults: { history: [{ id: 'watchdog', kind: 'recovered', at: 54, result: 'recovered', action: 'restart', budget: { used: 1, max: 3 } }] },
    inspection: { status: 'budget-exhausted', at: 55, budget: { used: 3, max: 3 } } }
  return { ...target, revision: diagnostics.controlRevision, ticketVersion: 3, generation: 'g1', permissions: { stop: true },
    status: 'clear', inFlight: [], diagnostics }
}

async function mount(context, overrides = {}) {
  const { window } = new JSDOM('<main></main>', { url: 'https://example.invalid/', pretendToBeVisual: true })
  const { document } = window
  window.innerWidth = 1000
  const globals = { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true }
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
  const requests = [], decisions = [], reports = []
  const app = { document, requests, decisions, reports, view: snapshot(),
    button: name => [...document.querySelectorAll('button')].find(button => button.textContent === name),
    click: node => act(async () => { node.focus(); node.click() }),
    notify: type => act(async () => {
      const sender = type === 'visibilitychange' ? document : window
      sender.dispatchEvent(new window.Event(type))
    }) }
  const props = { detail, canCommand: true,
    async call(endpoint, input) {
      requests.push([endpoint, input])
      if (app.error) throw app.error
      return structuredClone(app.view)
    },
    onOpenDecision: (request, button) => decisions.push({ request, button }),
    onOpenEvidence: (request, button) => reports.push({ request, button }), ...overrides }
  await act(async () => root.render(h(WorkControl, props)))
  return app
}

test('work controls show distinct detection, verification, proposals and precise current and historical report addresses', async context => {
  const app = await mount(context)
  const { button, click, document, requests, reports, decisions } = app
  const panel = document.querySelector('[data-supervision-diagnostics]')
  assert.deepEqual(requests, [['work-control-read', target]])
  assert.match(panel.textContent, /Repeated attempts/u)
  assert.match(panel.textContent, /Same command executed 2 times, 2 failed/u)
  assert.match(panel.textContent, /Exit code 2/u)
  assert.match(panel.textContent, /Host fault detection/u)
  assert.ok(panel.textContent.includes('Inspection budget 3 / 3'))
  assert.match(panel.querySelector('[aria-label="Automatic recovery and verification"]').textContent, /Verification completed/u)
  const proposal = button('Review supervision proposal')
  await click(proposal)
  assert.deepEqual(decisions[0].request, { kind: 'supervision', focusId: 'supervision:first', proposalId: 'first', fingerprint: 'fp', work })
  assert.equal(decisions[0].button, proposal)
  const current = button('Open Worker report')
  await click(current)
  assert.deepEqual(reports[0].request, { kind: 'report', ...work, reportId: 'r1' })
  assert.equal(reports[0].button, current)
  await click(panel.querySelector('ol .bt-diagnostics-evidence button'))
  assert.deepEqual(reports[1].request, { ...target, kind: 'report', reportId: 'older', assignmentId: 'old', generation: 'g0', directionVersion: 2 })
  assert.equal(requests.length, 1)
})

test('a decision on another client retires the focused action on reconnect and a later manual stop remains protected', async context => {
  const app = await mount(context)
  const { button, document, notify, view } = app
  button('Review supervision proposal').focus()
  Object.assign(view.diagnostics.proposals[0], { status: 'approved', decidedAt: 85, canDecide: false,
    action: { kind: 'direction', status: 'failed', error: 'Direction changed' } })
  await notify('online')
  assert.equal(button('Review supervision proposal'), undefined)
  assert.match(document.body.textContent, /Proposal approved/u)
  assert.match(document.body.textContent, /Action failed/u)
  assert.equal(document.activeElement, document.querySelector('[data-supervision-diagnostics]'))
  Object.assign(view, { manualStop: true, status: 'confirmed', permissions: {} })
  Object.assign(view.diagnostics, { blocked: 'stopped', next: 'stop-protected', diagnosis: { finding: 'stopped' } })
  await notify('focus')
  await notify('visibilitychange')
  assert.match(document.body.textContent, /Manually stopped/u)
  assert.equal(button('Resume work'), undefined)
  assert.equal(button('Retry work'), undefined)
  assert.equal(app.requests.length, 4)
  assert.ok(app.requests.every(([endpoint]) => endpoint === 'work-control-read'))
})

test('a refresh preserves the active confirmation until work authority or the preview revision changes', async context => {
  const app = await mount(context)
  await app.click(app.button('Stop work'))
  const confirm = app.button('Confirm stop')
  assert.ok(confirm)
  app.view.diagnostics.proposals = []
  await app.notify('focus')
  assert.equal(app.button('Confirm stop'), confirm)
  app.view.permissions.stop = false
  await app.notify('focus')
  assert.equal(app.button('Confirm stop'), undefined)
  assert.equal(app.button('Stop work'), undefined)
  app.error = Object.assign(new Error('Revoked'), { code: 'CLIENT_REVOKED' })
  await app.notify('online')
  assert.equal(app.document.querySelector('[data-supervision-diagnostics]'), null)
  assert.doesNotMatch(app.document.body.textContent, /Worker checked/u)
})

test('inconsistent identity, missing older Host data and restricted access never expose a live decision', async context => {
  const app = await mount(context, { remote: true, canCommand: false })
  assert.equal(app.button('Review supervision proposal'), undefined)
  app.view.diagnostics.restricted = true
  await app.notify('focus')
  assert.equal(app.button('Open Worker report'), undefined)
  assert.doesNotMatch(app.document.body.textContent, /Missing second note|Worker checked|Repeated output|Exit code|Host restart outcomes/u)
  app.view.diagnostics.ticketId = 'other'
  await app.notify('focus')
  assert.match(app.document.body.textContent, /Reload work to check the current diagnosis/u)
  delete app.view.diagnostics
  await app.notify('focus')
  assert.match(app.document.body.textContent, /no saved diagnostics/u)
})

test('both diagnostic dictionaries preserve placeholders and the work controls include themed focus styles', () => {
  const params = text => (text.match(/[{][a-z]+[}]/giu) ?? []).sort()
  assert.deepEqual(Object.keys(supervisionDiagnosticsZh), Object.keys(supervisionDiagnosticsZhTW))
  for (const [label, text] of Object.entries(supervisionDiagnosticsZh)) {
    assert.deepEqual(params(text), params(label))
    assert.deepEqual(params(supervisionDiagnosticsZhTW[label]), params(label))
  }
  assert.match(WORK_CONTROL_CSS, /bt-supervision-diagnostics:focus-visible/u)
  assert.ok(WORK_CONTROL_CSS.includes('var(--bt-focus)'))
})
