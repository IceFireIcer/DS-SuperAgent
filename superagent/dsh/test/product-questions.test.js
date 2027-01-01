import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mountProduct } from './helpers/mount-product.js'

const workspace = { id: 'notes', kind: 'local', eligible: true, root: '/fixture' }
const conversations = ['main', 'second'].map(conversationId => ({ conversationId, title: 'Daily review' }))

function question(name, extra = {}) {
  const workItemId = `item-${name}`
  const ticketId = `ticket-${name}`
  const assignment = { id: `assignment-${name}`, generation: `generation-${name}`, sessionId: `worker-${name}`, state: 'ended' }
  return { brief: { id: 'parallel-brief', workItemId, goal: `Review ${name}` }, status: 'waiting',
    receipt: { status: 'accepted', ticketId }, control: { ticketId, workItemId, assignment, ticketVersion: 3,
      permissions: { actorId: 'alice', canAnswer: true },
      attention: { id: name, assignmentId: assignment.id, sessionId: assignment.sessionId, version: 1, directionVersion: 3,
        status: 'waiting', read: false, question: `Keep ${name}?`, options: ['Keep', 'Remove'], freeText: true, ...extra } } }
}

function answered(work, value) {
  work.control.permissions.canAnswer = false
  Object.assign(work.control.attention, { status: 'answered', answeredBy: 'alice', ...value })
  return { attention: work.control.attention }
}

async function fixture(t, works, responses = {}, options = {}) {
  const app = await mountProduct(t, {
    extensions: window => window.localStorage.setItem('ds-superagent-main-conversation:fixture', 'second'),
    ...options,
    responses: {
      'main-conversations': () => ({ items: conversations }),
      history: ({ conversationId }) => ({ mainSessionId: `session-${conversationId}`, messages: [],
        works: conversationId === 'second' ? works : [], health: { state: 'ready' } }),
      'directory-options': () => ({ default: { environmentId: workspace.id, root: workspace.root }, directories: [workspace] }),
      'execution-options': () => ({ policy: { defaultTarget: 'local-only' }, environments: [workspace] }),
      'work-question-read': () => ({ read: true }),
      'work-board': () => ({ items: works.map(work => ({ id: work.control.workItemId, ticketId: work.control.ticketId,
        goal: work.brief.goal, state: 'waiting-human', createdAt: 1, status: work.status, question: work.control })) }),
      ...responses,
    },
  })
  const card = name => app.document.querySelector(`[data-main-question="${name}"]`)
  const waitFor = async predicate => {
    const deadline = Date.now() + 4000
    while (!predicate() && Date.now() < deadline) await app.act(async () => delay(25))
    assert.ok(predicate())
  }
  return { ...app, card, waitFor, sent: endpoint => app.requests.filter(call => call.endpoint === endpoint).map(call => call.payload) }
}

for (const reason of ['attachment', 'upload', 'question', 'work', 'source handoff']) {
  test('a new discussion preserves the original Main with only a ' + reason, async t => {
    const original = { conversationId: 'second', mainId: 'second-main', titleSource: 'placeholder' }
    const items = [original]
    const upload = Promise.withResolvers()
    const work = question('review')
    if (reason === 'work') delete work.control.attention
    const works = ['work', 'question'].includes(reason) ? [work] : []
    const sources = reason === 'source handoff' ? [{ id: 'source', state: 'presented', sourceInstanceId: 'github:fixture',
      sourceEventId: 'event', authorId: 'alice', objectId: 'issue', reference: 'fixture', text: 'Review this request', conditions: [] }] : []
    const ui = await fixture(t, works, {
      'main-conversations': () => ({ items }),
      'main-conversation-create': ({ commandId }) => {
        const next = { conversationId: 'new:' + commandId, mainId: 'created', titleSource: 'placeholder' }
        items.unshift(next)
        return next
      },
      history: ({ conversationId }) => ({ mainSessionId: 'session-' + conversationId, messages: [],
        ...(conversationId === 'second' ? { works, sources } : { works: [], sources: [] }) }),
      'attachment-upload': () => upload.promise,
    })
    const attached = reason === 'upload' || reason === 'attachment'
    const finish = () => upload.resolve({ id: 'file', name: 'note.txt', bytes: 4, environmentId: workspace.id })
    if (attached) {
      const file = new ui.window.File(['note'], 'note.txt', { type: 'text/plain' })
      file.arrayBuffer = async () => new TextEncoder().encode('note').buffer
      const picker = ui.document.querySelector('.bt-main-composer input[type=file]')
      await ui.act(async () => {
        Object.defineProperty(picker, 'files', { value: [file] })
        picker.dispatchEvent(new ui.window.Event('change', { bubbles: true }))
      })
      await ui.waitFor(() => ui.sent('attachment-upload').length === 1)
      if (reason === 'attachment') {
        await ui.act(async () => finish())
        await ui.waitFor(() => ui.findButton('Remove note.txt'))
      }
    }
    await ui.click(ui.findButton('New conversation'))
    assert.equal(ui.sent('main-conversation-create').length, 1)
    assert.ok(!ui.card('review') && !ui.findButton('Remove note.txt'))
    if (reason === 'upload') await ui.act(async () => finish())
    await ui.click(ui.document.querySelector('[data-nav-key="second-main"]'))
    if (attached) await ui.waitFor(() => ui.findButton('Remove note.txt'))
    if (reason === 'question') assert.ok(ui.card('review'))
    if (reason === 'source handoff') assert.ok(ui.document.querySelector('[data-source-id="source"]'))
    assert.equal(ui.sent('history').at(-1).conversationId, 'second')
  })
}

test('a connector card grants only the selected work and keeps the original conversation and generation', async t => {
  const request = question('service', { freeText: false, options: ['Allow for this work', 'Dismiss'],
    connectorRequest: { connectorId: 'deepwiki', name: 'DeepWiki', purpose: 'Check the API docs', access: 'read',
      connected: true, workspaceId: 'notes', sourceId: 'chat-42', environmentId: 'local', expiresAt: Date.now() + 60_000 } })
  const { card, click, findButton, sent, waitFor } = await fixture(t, [request], {
    'work-answer': ({ text }) => answered(request, { answerText: text }),
  })
  const panel = card('service')
  for (const value of ['DeepWiki', 'Check the API docs', 'notes', 'chat-42', 'local']) assert.ok(panel.textContent.includes(value))
  await click(findButton('Allow for this work', panel))
  await waitFor(() => panel.dataset.state === 'answered')
  const [answer] = sent('work-answer')
  assert.deepEqual(answer, { commandId: answer.commandId, instanceId: 'fixture', conversationId: 'second',
    workItemId: 'item-service', ticketId: 'ticket-service', attentionId: 'service', attentionVersion: 1,
    expectedGeneration: 'generation-service', expectedDirectionVersion: 3, text: 'Allow for this work' })
  assert.equal(sent('work-answer').length, 1)
  assert.match(panel.textContent, /Connected/u)
})

test('IME confirmation and cancellation keep a work answer separate from the Main draft', async t => {
  const work = question('edition')
  const { act, card, document, fill, key, sent, window } = await fixture(t, [work], {
    'work-answer': ({ text }) => answered(work, { answerText: text }),
  })
  const composer = document.getElementById('main-message')
  const answer = card('edition').querySelector('textarea')
  await fill(composer, '保留另一份草稿')
  await act(async () => { answer.focus() })
  await fill(answer, '继续校对')
  const composition = name => act(async () => { answer.dispatchEvent(new window.CompositionEvent(name, { bubbles: true })) })
  const checkImeKeys = async input => {
    for (const value of ['Enter', 'Escape']) {
      const event = new window.KeyboardEvent('keydown', { key: value, ...input, bubbles: true, cancelable: true })
      await act(async () => { answer.dispatchEvent(event) })
      assert.equal(event.defaultPrevented, false)
      assert.equal(document.activeElement, answer)
    }
  }
  await composition('compositionstart')
  await checkImeKeys()
  await composition('compositionend')
  await checkImeKeys({ keyCode: 229 })
  await checkImeKeys({ isComposing: true })
  assert.equal(sent('work-answer').length, 0)
  await key(answer, 'Enter')
  assert.deepEqual(sent('work-answer').map(({ text }) => text), ['继续校对'])
  assert.equal(sent('send').length, 0)
  assert.equal(document.getElementById('main-message').value, '保留另一份草稿')
})

test('parallel questions preserve the Main text, file and focus while the first answer is in flight', async t => {
  const alpha = question('alpha', { reason: 'Two editions exist.', impact: 'Only the note will change.', evidence: 'Draft revision 3.' })
  const beta = question('beta', { view: { title: 'Choose sections', view: { type: 'options', id: 'sections', multi: true,
    options: [{ label: 'Intro' }, { label: 'Summary' }] } } })
  const release = Promise.withResolvers()
  const { act, card, click, document, fill, findButton, key, sent, window, waitFor } = await fixture(t, [alpha, beta], {
    'work-answer': async ({ text }) => { await release.promise; return answered(alpha, { answerText: text }) },
    'work-answer-view': ({ action, values }) => answered(beta, { answerView: { action, values } }),
    'attachment-upload': ({ name, environmentId }) => ({ id: 'attachment', name, environmentId, bytes: 4 }),
    evidence: () => ({ text: 'Original request', pagination: { truncated: false } }),
    send: () => ({ messageId: 'ordinary', status: 'completed' }),
  })
  assert.equal(document.querySelectorAll('[data-main-question]').length, 2)
  for (const text of ['Worker · Review alpha', 'Two editions exist.', 'Only the note will change.', 'Draft revision 3.',
    'Answer goes to Worker · Review alpha']) assert.ok(card('alpha').textContent.includes(text))
  await click(card('alpha').querySelector('.bt-question-context summary'))
  await waitFor(() => card('alpha').textContent.includes('Original request'))
  assert.equal(sent('evidence')[0].conversationId, 'second')
  const composer = document.getElementById('main-message')
  await fill(composer, 'New request for Main')
  const picker = document.querySelector('.bt-main-composer input[type=file]')
  const file = new window.File(['note'], 'note.txt', { type: 'text/plain' })
  file.arrayBuffer = async () => new TextEncoder().encode('note').buffer
  await act(async () => {
    Object.defineProperty(picker, 'files', { value: [file] })
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await waitFor(() => findButton('Remove note.txt'))
  await click(findButton('Mark as read', card('alpha')))
  assert.equal(card('alpha').dataset.state, 'waiting')
  assert.match(card('alpha').textContent, /Question read/u)
  await click(findButton('Keep', card('alpha')))
  await fill(card('alpha').querySelector('textarea'), 'Use the shorter version.')
  await click(card('beta').querySelector('.bt-question-header'))
  await click(findButton('Intro', card('beta')))
  await click(findButton('Summary', card('beta')))
  await key(findButton('Summary', card('beta')), 'Escape')
  assert.equal(document.activeElement, card('beta').querySelector('.bt-question-header'))
  await click(document.activeElement)
  assert.deepEqual(sent('work-question-read').map(call => call.attentionId), ['alpha', 'beta'])
  await click(findButton('Send answer', card('alpha')))
  assert.equal(findButton('Sending answer…', card('alpha')).disabled, true)
  assert.equal(findButton('Send answer', card('beta')).disabled, false)
  await act(async () => { composer.focus(); release.resolve() })
  assert.equal(document.getElementById('main-message'), composer)
  assert.equal(document.activeElement, composer)
  assert.equal(composer.value, 'New request for Main')
  assert.ok(findButton('Remove note.txt'))
  assert.equal(card('alpha').dataset.state, 'answered')
  assert.ok(card('alpha').textContent.includes('Use the shorter version.'))
  assert.equal(card('beta').dataset.state, 'waiting')
  assert.equal(findButton('Intro', card('beta')).getAttribute('aria-pressed'), 'true')
  assert.equal(sent('work-answer').length, 1)
  const { commandId, ...answer } = sent('work-answer')[0]
  assert.ok(commandId)
  assert.deepEqual(answer, { instanceId: 'fixture', conversationId: 'second', workItemId: 'item-alpha', ticketId: 'ticket-alpha',
    expectedGeneration: 'generation-alpha', expectedDirectionVersion: 3, attentionId: 'alpha', attentionVersion: 1,
    text: 'Keep\nUse the shorter version.' })
  await key(composer, 'Enter')
  assert.equal(sent('send').length, 1)
  const [message] = sent('send')
  assert.equal(message.conversationId, 'second')
  assert.equal(message.text, 'New request for Main')
  assert.deepEqual(message.attachments, ['attachment'])
  assert.equal(message.ticketId, undefined)
  await click(findButton('Send answer', card('beta')))
  const [view] = sent('work-answer-view')
  assert.equal(view.action, 'sections')
  assert.equal(view.workItemId, 'item-beta')
  assert.equal(view.attentionId, 'beta')
  assert.deepEqual(view.values.selected, ['Intro', 'Summary'])
  assert.equal(card('beta').dataset.state, 'answered')
  assert.equal(document.activeElement, card('beta').querySelector('.bt-question-header'))
})

test('structured drafts stay with the same question across Main, Work and conversations with identical titles', async t => {
  const alpha = question('alpha', { freeText: false })
  const beta = question('beta', { view: { title: 'Set delivery', view: { type: 'stack', children: [
    { type: 'toggle', id: 'include', label: 'Include appendix', value: false },
    { type: 'number', id: 'copies', label: 'Copies', value: 1, min: 1, max: 10 },
    { type: 'form', id: 'delivery', fields: [{ id: 'name', label: 'Recipient' }], submitLabel: 'Save delivery' },
  ] } } })
  const { card, click, document, fill, findButton, sent } = await fixture(t, [alpha, beta], {
    'work-answer-view': ({ action, values }) => answered(beta, { answerView: { action, values } }),
  })
  assert.equal(card('alpha').querySelector('textarea'), null)
  await click(findButton('Remove', card('alpha')))
  await click(card('beta').querySelector('.bt-question-header'))
  await click(card('beta').querySelector('input[type=checkbox]'))
  await fill(card('beta').querySelector('input[type=number]'), '4')
  await fill(card('beta').querySelector('input[type=text]'), 'Reviewer')
  const sameTitle = () => [...document.querySelectorAll('.bt-conversation-row')].filter(button => button.textContent === 'Daily review')
  assert.equal(sameTitle().length, 2)
  await click(sameTitle()[0])
  assert.equal(card('alpha'), null)
  assert.equal(card('beta'), null)
  assert.doesNotMatch(document.body.textContent, /Reviewer/u)
  await click(sameTitle()[1])
  assert.equal(findButton('Remove', card('alpha')).getAttribute('aria-pressed'), 'true')
  await click(findButton('Work'))
  assert.equal(card('beta').querySelector('input[type=text]').value, 'Reviewer')
  assert.equal(card('beta').querySelector('input[type=number]').value, '4')
  assert.equal(card('beta').querySelector('input[type=checkbox]').checked, true)
  await click(findButton('Save delivery', card('beta')))
  assert.deepEqual(sent('work-answer-view')[0].values, { fields: { name: 'Reviewer' }, inputs: { include: true, copies: 4 } })
  assert.equal(sent('work-answer-view')[0].conversationId, 'second')
  assert.equal(sent('work-answer').length, 0)
})

test('a stale response fetches the peer answer and retains the unsent draft for review', async t => {
  const work = question('alpha')
  const { card, click, fill, findButton, sent } = await fixture(t, [work], { 'work-answer': () => {
    answered(work, { answerText: 'A different answer' })
    throw Object.assign(new Error('Already answered'), { code: 'ATTENTION_STALE' })
  } })
  await fill(card('alpha').querySelector('textarea'), 'My local draft')
  await click(findButton('Send answer', card('alpha')))
  assert.equal(card('alpha').dataset.state, 'answered')
  assert.match(card('alpha').textContent, /A different answer/u)
  assert.match(card('alpha').querySelector('.bt-question-review').textContent, /My local draft/u)
  assert.equal(card('alpha').querySelector('textarea'), null)
  assert.equal(sent('work-answer').length, 1)
})

test('a revised question starts blank and a direction change locks its local draft', async t => {
  const work = question('alpha')
  const { card, click, fill, findButton, sent } = await fixture(t, [work], { 'work-answer': ({ attentionVersion }) => {
    if (attentionVersion === 1) Object.assign(work.control.attention, { id: 'revised', version: 2, question: 'Choose again.' })
    else work.control.ticketVersion++
    throw Object.assign(new Error('Changed'), { code: 'ATTENTION_STALE' })
  } })
  await fill(card('alpha').querySelector('textarea'), 'First draft')
  await click(findButton('Send answer', card('alpha')))
  assert.equal(card('alpha'), null)
  assert.match(card('revised').querySelector('.bt-question-review').textContent, /First draft/u)
  assert.equal(card('revised').querySelector('textarea').value, '')
  assert.equal(findButton('Send answer', card('revised')).disabled, true)
  await fill(card('revised').querySelector('textarea'), 'Second draft')
  await click(findButton('Send answer', card('revised')))
  assert.equal(card('revised').dataset.state, 'direction')
  assert.equal(card('revised').querySelector('textarea'), null)
  assert.match(card('revised').textContent, /work requirements have changed/u)
  assert.match(card('revised').textContent, /Second draft/u)
  assert.deepEqual(sent('work-answer').map(({ attentionId, attentionVersion, text }) => [attentionId, attentionVersion, text]),
    [['alpha', 1, 'First draft'], ['revised', 2, 'Second draft']])
})

test('retry of the same draft reuses its command, editing it issues a new one', async t => {
  const { card, click, fill, findButton, sent } = await fixture(t, [question('alpha')], { 'work-answer': () => {
    throw Object.assign(new Error('Offline'), { code: 'NETWORK' })
  } })
  const submit = () => click(findButton('Send answer', card('alpha')))
  await fill(card('alpha').querySelector('textarea'), 'First')
  await submit()
  assert.match(card('alpha').querySelector('[role=alert]').textContent, /Offline/u)
  await submit()
  await fill(card('alpha').querySelector('textarea'), 'Changed')
  await submit()
  const [one, two, three] = sent('work-answer')
  assert.deepEqual(one, two)
  assert.notEqual(one.commandId, three.commandId)
})

test('a read-only connection can read an individual question without receiving answer controls', async t => {
  const { card, click, findButton, sent, waitFor } = await fixture(t, [question('alpha')], {
    evidence: () => ({ text: 'Original request', pagination: { truncated: false } }),
  }, {
    connection: { connected: true, address: 'https://fixture.invalid', client: { id: 'viewer' }, capabilities: ['read'] },
  })
  assert.equal(card('alpha').dataset.state, 'permission')
  assert.match(card('alpha').textContent, /Read-only/u)
  assert.equal(card('alpha').querySelector('textarea, .bt-question-send'), null)
  await click(card('alpha').querySelector('.bt-question-context summary'))
  await waitFor(() => card('alpha').textContent.includes('Original request'))
  assert.equal(sent('evidence')[0].conversationId, 'second')
  assert.equal(sent('evidence')[0].workItemId, 'item-alpha')
  await click(findButton('Mark as read', card('alpha')))
  assert.match(card('alpha').textContent, /Question read/u)
  assert.equal(sent('work-question-read').length, 1)
  assert.equal(sent('work-answer').length, 0)
})

test('revocation removes the current connection’s question drafts and ignores late receipts', async t => {
  const reply = Promise.withResolvers()
  const { act, card, click, fill, findButton, window, waitFor } = await fixture(t, [question('alpha'), question('beta')], {
    'work-answer': () => reply.promise,
    evidence: () => { throw Object.assign(new Error('Access withdrawn'), { code: 'CLIENT_REVOKED' }) },
  })
  const other = 'ds-superagent:question:["other",null,null]:[]'
  const keys = () => Object.keys(window.sessionStorage).filter(key => key.startsWith('ds-superagent:question:'))
  window.sessionStorage.setItem(other, '{}')
  await fill(card('alpha').querySelector('textarea'), 'Private draft')
  await click(findButton('Send answer', card('alpha')))
  await click(card('beta').querySelector('.bt-question-header'))
  await fill(card('beta').querySelector('textarea'), 'Second draft')
  assert.equal(keys().length, 3)
  await click(card('beta').querySelector('.bt-question-context summary'))
  await waitFor(() => !card('alpha'))
  await act(async () => reply.resolve({ attention: { status: 'answered' } }))
  assert.deepEqual(keys(), [other])
  assert.equal(card('beta'), null)
})
