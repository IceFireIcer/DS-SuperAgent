import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { decisionCenterZh, decisionCenterZhTW } from '../src/client/decision-center-i18n.js'

// DSH provides this browser peer through its window loader. Keep the real question form and Deep View controls.
const peer = registerHooks({ resolve(id, context, next) {
  if (id !== '@deepseek-ai/dsh-client-ui-primitives') return next(id, context)
  return { shortCircuit: true, url: 'data:text/javascript,export const FishLogo=()=>null,MarkdownText=({text})=>text,writeClipboard=()=>{}' }
} })
const [{ DecisionCenter }, { createQuestionEdits }] = await Promise.all([
  import('../src/client/decision-center.js'), import('../src/client/main-question.js'),
]).finally(() => peer.deregister())

const instanceId = 'example'
const binding = { instanceId, mainId: 'main', conversationId: 'main' }
function origin(id) {
  return { goal: `Check ${id}`, conversationTitle: 'Same name', createdAt: 10, revision: `rev-${id}`,
    work: { instanceId, mainId: `main-${id}`, conversationId: `origin-${id}`, workBriefId: `brief-${id}`,
      workItemId: id, ticketId: `ticket-${id}`, directionVersion: 3, generation: `gen-${id}` } }
}

function question(id, view) {
  return { ...origin(id), kind: 'question', id: `question:${id}`, title: `Choose ${id}`,
    question: { workItemId: id, ticketId: `ticket-${id}`, ticketVersion: 3, permissions: { actorId: 'owner', canAnswer: true },
      assignment: { id: `a-${id}`, generation: `gen-${id}`, sessionId: `s-${id}` },
      attention: { id, version: 2, status: 'waiting', assignmentId: `a-${id}`, sessionId: `s-${id}`, directionVersion: 3,
        question: `Choose ${id}`, options: ['Keep', 'Remove'], reason: 'Two drafts', impact: 'One file', evidence: 'Draft one',
        freeText: true, read: false, view } } }
}

const approval = { ...origin('write'), kind: 'approval', id: 'approval:publish', approvalId: 'publish',
  policyRevision: 'policy-v2', fingerprint: 'exact', parameterDigest: 'public-digest', operation: {
    capability: 'github', operationId: 'operation', action: 'publish-pr', resource: 'example/project', risk: 'high', deviceId: 'lab' } }
const proposal = { ...origin('revise'), kind: 'supervision', id: 'supervision:direction', proposalId: 'direction',
  version: 'supervisor-r2', assignmentId: 'a-revise',
  action: 'correct', recommendation: 'Review the draft', reason: 'Missing step', impact: 'New direction', fingerprint: 'proof' }
const result = { ...origin('output'), kind: 'review', id: 'review:r1:v1', reportId: 'r1', resultVersion: 'v1' }

function response(items, { kind = 'all' } = {}, extra = {}) {
  const counts = { total: items.length, approval: 0, question: 0, supervision: 0, review: 0 }
  for (const item of items) counts[item.kind]++
  return { instanceId, items: items.filter(item => kind === 'all' || item.kind === kind), kind, counts, position: 1, offset: 0, ...extra }
}

async function mount(context, dispatch, initial = {}) {
  const { window } = new JSDOM('<main></main>', { url: 'https://example.invalid/', pretendToBeVisual: true })
  window.innerWidth = 1000
  const { document } = window
  const globals = { document, window, sessionStorage: window.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true }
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
  const requests = [], opened = [], revoked = [], settled = []
  const props = { state: { binding }, scopeKey: 'local', position: 1, edits: createQuestionEdits(), redact: text => text,
    async call(endpoint, payload, signal) { requests.push({ endpoint, payload, signal }); return dispatch(endpoint, payload) },
    onOpen(target, trigger) { opened.push({ target, trigger }) }, onRevoked(error) { revoked.push(error.code) },
    onSettled() { settled.push(true) } }
  const render = updates => act(async () => root.render(h(DecisionCenter, Object.assign(props, updates))))
  await render(initial)
  const card = id => document.querySelector(`[data-main-question="${id}"]`)
  const button = (label, parent = document) => [...parent.querySelectorAll('button')].find(node => node.textContent === label)
  const filter = kind => document.querySelector(`[data-decision-filter="${kind}"]`)
  const click = node => act(async () => { assert.ok(node); node.focus(); node.click() })
  const key = (node, key) => act(async () => {
    node.focus()
    node.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  const sent = endpoint => requests.filter(call => call.endpoint === endpoint).map(call => call.payload)
  return { document, requests, opened, revoked, settled, sent, card, button, filter, click, key, render }
}

test('keyboard navigation preserves parallel drafts, questions use their own version, origin, read marker and structured fields', async context => {
  const rows = [question('alpha'), question('beta', { title: 'Select sections', view: { type: 'options', id: 'sections',
    multi: true, options: [{ label: 'Intro' }, { label: 'Summary' }] } })]
  const answers = new Map()
  const app = await mount(context, async (endpoint, request) => {
    if (endpoint === 'decision-center') return response(rows, request, { resolved: answers.get(request.focusId) })
    if (endpoint === 'work-question-read') return { read: true }
    if (endpoint === 'evidence') return { text: 'Original request', pagination: {} }
    const index = rows.findIndex(item => item.id === `question:${request.attentionId}`)
    const [item] = rows.splice(index, 1)
    const answer = { status: 'answered', title: item.title, answerText: request.text }
    answers.set(item.id, answer)
    return { attention: answer }
  })
  const { document, sent, click, key, card, button, filter } = app
  const header = id => card(id).querySelector('.bt-question-header')
  await click(header('alpha'))
  assert.match(card('alpha').textContent, /Two drafts.*One file.*Draft one.*Answer goes to Worker · Check alpha/u)
  const evidence = card('alpha').querySelector('.bt-question-context details')
  await act(async () => {
    const toggled = new Promise(resolve => evidence.addEventListener('toggle', resolve, { once: true }))
    evidence.querySelector('summary').click()
    await toggled
  })
  assert.equal(sent('evidence')[0].conversationId, 'origin-alpha')
  await click(button('Keep', card('alpha')))
  await key(header('alpha'), 'ArrowDown')
  assert.equal(document.activeElement, header('beta'))
  await click(header('beta'))
  await click(button('Intro', card('beta')))
  await click(button('Summary', card('beta')))
  assert.deepEqual(sent('work-question-read').map(row => row.attentionId), ['alpha', 'beta'])
  assert.match(filter('question').textContent, /2$/u)
  await click(button('Send answer', card('alpha')))
  assert.equal(card('alpha'), null)
  assert.equal(document.activeElement, header('beta'))
  assert.equal(button('Intro', card('beta')).getAttribute('aria-pressed'), 'true')
  assert.match(filter('question').textContent, /1$/u)
  const [{ commandId, ...answer }] = sent('work-answer')
  assert.ok(commandId)
  assert.deepEqual(answer, { instanceId, conversationId: 'origin-alpha', workItemId: 'alpha', ticketId: 'ticket-alpha',
    attentionId: 'alpha', attentionVersion: 2, expectedDirectionVersion: 3, expectedGeneration: 'gen-alpha', text: 'Keep' })
  await click(button('Send answer', card('beta')))
  assert.equal(sent('work-answer-view')[0].action, 'sections')
  assert.deepEqual(sent('work-answer-view')[0].values, { selected: ['Intro', 'Summary'] })
  assert.equal(sent('work-answer-view')[0].conversationId, 'origin-beta')
  assert.equal(app.settled.length, 2)
  assert.match(document.body.textContent, /No pending decisions/u)
})

test('a stale answer reopens as resolved, a revised question stays independent, read-only grants remove answer controls', async context => {
  const next = question('new')
  next.question.permissions.canAnswer = false
  const app = await mount(context, (_, request) => response([next], request, { resolved: { status: 'answered',
    title: 'Old version', answerText: 'The other client answered' } }), { focusId: 'question:old', initialKind: 'question' })
  assert.equal(app.document.activeElement.className, 'bt-decision-resolved')
  assert.match(app.document.body.textContent, /The other client answered/u)
  await app.click(app.card('new').querySelector('.bt-question-header'))
  assert.match(app.card('new').textContent, /only an authorized user can answer/u)
  assert.equal(app.button('Send answer'), undefined)
  assert.equal(app.sent('work-answer').length, 0)
})

test('a lost approval response reuses its command after rechecking the scope, a changed proposal cannot be sent', async context => {
  let attempts = 0
  let stale = false
  const app = await mount(context, (endpoint, payload) => {
    if (endpoint === 'decision-center') {
      const rows = [result]
      if (attempts < 2) rows.push(approval)
      if (!stale) rows.push(proposal)
      return response(rows, payload)
    }
    if (endpoint === 'operation-approval-decide' && ++attempts === 1) throw Object.assign(new Error(), { code: 'NETWORK' })
    return { approval: { status: 'approved' } }
  })
  const { click, filter, button, sent, document } = app
  await click(filter('approval'))
  assert.match(document.body.textContent, /example\/project.*lab.*public-digest/u)
  assert.match(document.body.textContent, /High risk/u)
  await click(button('Approve once'))
  assert.equal(button('Decline').disabled, true)
  assert.match(document.body.textContent, /Decision unconfirmed/u)
  await click(button('Approve once'))
  const commands = sent('operation-approval-decide')
  assert.equal(commands.length, 2)
  assert.deepEqual(commands[0], commands[1])
  const { commandId, ...payload } = commands[0]
  assert.ok(commandId)
  assert.deepEqual(payload, { instanceId, approvalId: 'publish', policyRevision: 'policy-v2', fingerprint: 'exact',
    approved: true, reusable: false })
  await click(filter('supervision'))
  assert.match(document.body.textContent, /Proposal version supervisor-r2.*Direction v3.*a-revise.*gen-revise/u)
  stale = true
  await click(button('Reject proposal'))
  assert.equal(sent('supervision-decide').length, 0)
  assert.equal(button('Approve proposal'), undefined)
  await click(filter('review'))
  const trigger = button('Review result')
  await click(trigger)
  assert.deepEqual(app.opened[0], { trigger, target: { ...result.work, kind: 'result', reportId: 'r1', resultVersion: 'v1' } })
})

test('only the first supervision choice is submitted and version changes refresh the result from another client', async context => {
  const release = Promise.withResolvers()
  let rows = [proposal, question('alpha')]
  const app = await mount(context, async (endpoint, payload) => {
    if (endpoint === 'supervision-decide') { await release.promise; rows = rows.slice(1); return { status: 'approved' } }
    return response(rows, payload, { position: 2 })
  })
  await app.click(app.button('Reject proposal'))
  assert.equal(app.button('Approve proposal').disabled, true)
  assert.equal(app.button('Reject proposal').disabled, true)
  const [{ commandId, ...command }] = app.sent('supervision-decide')
  assert.ok(commandId)
  assert.deepEqual(command, { instanceId, proposalId: 'direction', decision: 'reject', fingerprint: 'proof' })
  await act(async () => release.resolve())
  assert.equal(app.button('Reject proposal'), undefined)
  rows = []
  await app.render({ position: 3 })
  assert.equal(app.card('alpha'), null)
})

test('an uncertain choice survives a failed refresh, filtering and reconnect with the original native command', async context => {
  let offline = false
  let attempts = 0
  const app = await mount(context, (endpoint, payload) => {
    if (endpoint === 'decision-center') {
      if (offline) throw Object.assign(new Error(), { code: 'NETWORK' })
      return response([approval, result], payload)
    }
    if (++attempts === 1) {
      offline = true
      throw Object.assign(new Error(), { code: 'NETWORK' })
    }
    return { approval: { status: 'approved' } }
  })
  await app.click(app.button('Approve once'))
  assert.match(app.document.body.textContent, /Could not refresh pending decisions/u)
  offline = false
  await app.click(app.button('Refresh'))
  assert.match(app.document.body.textContent, /Decision unconfirmed/u)
  assert.equal(app.button('Decline').disabled, true)
  await app.click(app.filter('review'))
  await app.click(app.filter('approval'))
  assert.equal(app.button('Decline').disabled, true)
  await app.render({ scopeKey: 'reconnected' })
  assert.equal(app.button('Decline').disabled, true)
  assert.equal(app.sent('operation-approval-decide').length, 1)
  await app.click(app.button('Approve once'))
  const commands = app.sent('operation-approval-decide')
  assert.equal(commands.length, 2)
  assert.deepEqual(commands[0], commands[1])
  assert.equal(app.button('Approve once').disabled, true)
  assert.equal(app.button('Decline').disabled, true)
})

test('an in-flight native decision stays locked when its row remounts and later closes the visible row', async context => {
  const release = Promise.withResolvers()
  const app = await mount(context, (endpoint, payload) => {
    if (endpoint === 'decision-center') return response([proposal, result], payload)
    return release.promise
  })
  await app.click(app.button('Reject proposal'))
  await app.click(app.filter('review'))
  await app.click(app.filter('supervision'))
  assert.equal(app.button('Approve proposal').disabled, true)
  assert.equal(app.button('Reject proposal').disabled, true)
  await act(async () => release.resolve({ status: 'rejected' }))
  assert.match(app.document.body.textContent, /This decision has changed/u)
  assert.equal(app.button('Reject proposal').disabled, true)
  assert.equal(app.sent('supervision-decide').length, 1)
})

test('a late verification is aborted on scope change and can only retry its original choice', async context => {
  const release = Promise.withResolvers()
  let delay = false
  const app = await mount(context, (endpoint, payload) => {
    if (endpoint === 'decision-center' && delay && payload.focusId) return release.promise
    return response([approval], payload)
  })
  delay = true
  await app.click(app.button('Approve once'))
  const checking = app.requests.at(-1)
  delay = false
  await app.render({ scopeKey: 'reconnected' })
  assert.equal(checking.signal.aborted, true)
  await act(async () => release.resolve(response([approval], { kind: 'approval' })))
  assert.equal(app.sent('operation-approval-decide').length, 0)
  assert.equal(app.settled.length, 0)
  assert.equal(app.button('Decline').disabled, true)
  assert.equal(app.button('Approve once').disabled, false)
})

test('revocation cancels decision verification and late completion cannot restore the saved choice', async context => {
  const release = Promise.withResolvers()
  let mode = 'ready'
  const app = await mount(context, (_endpoint, payload) => {
    if (mode === 'revoked') throw Object.assign(new Error(), { code: 'CLIENT_REVOKED' })
    if (mode === 'checking' && payload.focusId) return release.promise
    return response([approval], payload)
  })
  mode = 'checking'
  await app.click(app.button('Approve once'))
  const checking = app.requests.at(-1)
  assert.ok(Object.keys(window.sessionStorage).some(key => key.startsWith('ds-superagent:decision:')))
  mode = 'revoked'
  await app.render({ position: 2 })
  assert.equal(checking.signal.aborted, true)
  assert.deepEqual(app.revoked, ['CLIENT_REVOKED'])
  await act(async () => release.resolve(response([approval], { kind: 'approval' })))
  assert.equal(app.sent('operation-approval-decide').length, 0)
  assert.equal(Object.keys(window.sessionStorage).some(key => key.startsWith('ds-superagent:decision:')), false)
  assert.equal(app.button('Approve once'), undefined)
})

test('a notification stays pinned to its revision across reconnect, archival and revocation', async context => {
  const item = question('alpha')
  const notification = { instanceId, audience: 'owner', kind: item.kind, focusId: item.id, revision: item.revision, key: 'first' }
  let status = 'current'
  const app = await mount(context, (endpoint, payload) => {
    assert.equal(endpoint, 'decision-center')
    assert.deepEqual(payload, { instanceId, kind: item.kind, focusId: item.id, notice: notification })
    if (status === 'revoked') throw Object.assign(new Error(), { code: 'CLIENT_REVOKED' })
    if (status === 'old') return response([item], payload)
    if (status === 'changed') return response([{ ...item, revision: 'new' }], payload, { noticeStatus: 'current' })
    if (status === 'current') return response([item], payload, { noticeStatus: status })
    return response([], payload, { noticeStatus: status, resolved: { status: 'answered', answerText: 'Kept both files' } })
  }, { notification, initialKind: item.kind, focusId: item.id })
  assert.ok(app.card('alpha'))
  assert.equal(app.filter('question'), null)
  const reconnect = async next => {
    status = next
    await act(async () => window.dispatchEvent(new window.Event('online')))
  }
  await reconnect('changed')
  assert.equal(app.card('alpha'), null)
  assert.match(app.document.body.textContent, /Could not refresh/u)
  await reconnect('old')
  assert.equal(app.card('alpha'), null)
  assert.match(app.document.body.textContent, /does not support/u)
  await reconnect('resolved')
  assert.match(app.document.body.textContent, /Kept both files/u)
  await reconnect('archived')
  assert.match(app.document.body.textContent, /Archived conversation/u)
  assert.equal(app.card('alpha'), null)
  await reconnect('revoked')
  assert.deepEqual(app.revoked, ['CLIENT_REVOKED'])
  assert.doesNotMatch(app.document.body.textContent, /Kept both files|Choose alpha/u)
})

test('a paused proposal can be reconsidered once the same version is actionable again', async context => {
  let paused = true
  const app = await mount(context, (endpoint, payload) => {
    if (endpoint === 'decision-center') return response([proposal], payload)
    if (paused) throw Object.assign(new Error(), { code: 'PROPOSAL_STALE' })
    return { status: 'rejected' }
  })
  await app.click(app.button('Approve proposal'))
  paused = false
  await app.click(app.button('Reject proposal'))
  const decisions = app.sent('supervision-decide')
  assert.deepEqual(decisions.map(command => command.decision), ['approve', 'reject'])
  assert.notEqual(decisions[0].commandId, decisions[1].commandId)
})

test('late reads cannot cross scopes, revoked clients lose the old rows, and older Hosts report capability gaps', async context => {
  const delayed = Promise.withResolvers()
  let mode = 'slow'
  const app = await mount(context, () => {
    if (mode === 'slow') return delayed.promise
    if (mode === 'live') return response([question('beta')])
    throw Object.assign(new Error(), { code: mode })
  })
  mode = 'live'
  await app.render({ scopeKey: 'other' })
  assert.equal(app.requests[0].signal.aborted, true)
  await act(async () => delayed.resolve(response([question('alpha')])))
  assert.ok(app.card('beta'))
  assert.equal(app.card('alpha'), null)
  mode = 'CLIENT_REVOKED'
  await app.render({ position: 2 })
  assert.equal(app.card('beta'), null)
  assert.deepEqual(app.revoked, ['CLIENT_REVOKED'])
  mode = 'UNAVAILABLE'
  await app.render({ scopeKey: 'old' })
  assert.match(app.document.body.textContent, /This Host does not support the decision center/u)
  assert.deepEqual(Object.keys(decisionCenterZh), Object.keys(decisionCenterZhTW))
})
