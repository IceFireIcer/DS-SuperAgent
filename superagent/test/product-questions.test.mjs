import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { RemoteProductClient } from '../../app/src/remote-product-client.mjs'
import { nativeContext, routerResponse, textResponse, toolResponse } from '../dev/native-mock.mjs'
import { createProductHost } from '../dist/index.js'
import { completedToolCount, lastUserText } from './input-support.mjs'
import { integrationBudget } from './integration-budget.mjs'

const instanceId = 'personal'
const title = 'Daily review'
const context = { reason: 'Two editions exist.', impact: 'Only the note will change.', evidence: 'Draft revision 3.' }

function* respond(options) {
  const text = lastUserText(options)
  const calls = completedToolCount(options)
  if (options.model === 'main') {
    if (!calls && text === 'Ask both teams.') {
      yield* toolResponse('delegate_work', {
        items: ['alpha', 'beta'].map(name => ({ goal: `Review ${name}.`, constraints: 'Ask before proceeding.',
          acceptanceCriteria: 'Record the decision.' })),
        constraints: 'Keep both reviews independent.', acceptanceCriteria: 'Collect two decisions.',
      })
    } else yield* textResponse('Main received the message.')
  } else if (options.model === 'router') yield* routerResponse(options)
  else if (!calls && text.includes('Goal:\nReview alpha.')) {
    yield* toolResponse('ask_human', { question: 'Choose the edition.', options: 'Short\nLong', freeText: 'false', ...context })
  } else if (!calls && text.includes('Goal:\nReview beta.')) {
    yield* toolResponse('show_view', { title: 'Choose sections', ...context, view: JSON.stringify({
      type: 'options', id: 'sections', multi: true, options: [{ label: 'Intro' }, { label: 'Summary' }],
    }) })
  } else yield* textResponse('Review recorded.')
}

async function desktop(host, label, capabilities = ['read', 'command']) {
  const enrollment = await host.clients.enroll({ commandId: `enroll-${label}`, label, grants: [{ instanceId, capabilities }] })
  const app = new RemoteProductClient()
  await app.connect({ address: host.clientGateway.url, instanceId, credential: enrollment.token })
  return app
}

function target(address, control) {
  return { ...address, workItemId: control.workItemId, ticketId: control.ticketId,
    attentionId: control.attention.id, attentionVersion: control.attention.version }
}

test('parallel work questions stay in their named Main and accept one authorized answer across desktops',
  { timeout: integrationBudget(45_000, 180_000) }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'product-questions-'))
    const workspaceRoot = join(root, 'workspace')
    const core = join(root, 'core')
    await Promise.all([mkdir(workspaceRoot), mkdir(core)])
    const native = await nativeContext(join(root, 'sessions'), respond)
    let host
    t.after(async () => {
      await host?.close()
      await native.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    })
    host = await createProductHost(native, { instanceId, actorId: 'alice', workspaceRoot, databasePath: join(core, 'state.sqlite'),
      main: { provider: 'mock', model: 'main' }, router: { provider: 'mock', model: 'router' },
      worker: { provider: 'mock', model: 'worker' }, clientGateway: { port: 0 } })
    const first = await desktop(host, 'first')
    const second = await desktop(host, 'second')
    const viewer = await desktop(host, 'viewer', ['read'])
    const enrolled = await host.clients.list()
    const identityOf = app => enrolled.find(client => client.id === app.status().client.id)
    const create = async () => {
      const { conversationId } = await host.dispatch('main-conversation-create', { instanceId })
      await host.dispatch('send', { instanceId, conversationId, commandId: `title-${conversationId}`, text: title })
      return { instanceId, conversationId }
    }
    const other = await create()
    const address = await create()
    await host.dispatch('send', { ...address, commandId: 'delegate', text: 'Ask both teams.' })
    const history = (app = first) => app.call('history', address)
    const deadline = Date.now() + integrationBudget(20_000)
    let { works } = await history()
    while (works.length !== 2 || !works.every(work => work.control?.permissions.canAnswer)) {
      if (Date.now() > deadline) assert.fail(`Waiting for two editable questions, saw ${works.map(work => work.status)}`)
      await delay(50)
      works = (await history()).works
    }
    const conversations = await second.call('main-conversations', { instanceId })
    assert.equal(conversations.items.filter(item => item.title === title).length, 2)
    const alpha = works.find(work => work.brief.goal.includes('alpha')).control
    const beta = works.find(work => work.brief.goal.includes('beta')).control
    const alphaTarget = target(address, alpha)
    const betaTarget = target(address, beta)
    assert.equal(alpha.attention.freeText, false)
    for (const [field, value] of Object.entries(context)) {
      assert.equal(alpha.attention[field], value)
      assert.equal(beta.attention[field], value)
    }
    assert.equal((await second.call('history', other)).works.length, 0)
    assert.equal((await second.call('work-board', other)).items.length, 0)
    await assert.rejects(first.call('work-question-read', { ...alphaTarget, ...other }), { code: 'NOT_FOUND' })
    const evidence = { ...address, workItemId: alpha.workItemId, ref: { kind: 'trigger' } }
    assert.ok((await first.call('evidence', evidence)).text)
    await assert.rejects(first.call('evidence', { ...evidence, ...other }), { code: 'NOT_FOUND' })
    const read = () => first.call('work-question-read', alphaTarget)
    await Promise.all([read(), read()])
    const byId = (page, id) => page.works.find(work => work.control.ticketId === id).control
    const readAlpha = byId(await history(), alpha.ticketId)
    assert.equal(readAlpha.attention.read, true)
    assert.equal(readAlpha.permissions.canAnswer, true)
    assert.equal(byId(await history(second), alpha.ticketId).attention.read, false)
    assert.equal(byId(await history(), beta.ticketId).attention.read, false)
    const viewOnly = byId(await history(viewer), alpha.ticketId)
    assert.equal(viewOnly.permissions.canAnswer, false)
    assert.equal(viewOnly.attention.unavailable, 'permission')
    await viewer.call('work-question-read', alphaTarget)
    const board = await viewer.call('work-board', address)
    const readOnly = board.items.find(item => item.ticketId === alpha.ticketId).question
    assert.equal(readOnly.attention.read, true)
    assert.equal(readOnly.permissions.canAnswer, false)
    const command = { ...alphaTarget, expectedGeneration: alpha.assignment.generation, expectedDirectionVersion: alpha.ticketVersion,
      commandId: 'choose-edition', text: 'Short' }
    await assert.rejects(first.call('work-answer', { ...command, ...other }), { code: 'NOT_FOUND' })
    await assert.rejects(first.call('work-answer', { ...command, workItemId: beta.workItemId }), { code: 'NOT_FOUND' })
    await assert.rejects(first.call('work-answer', { ...command, attentionVersion: undefined }), { code: 'INVALID_INPUT' })
    await assert.rejects(first.call('work-answer', { ...command, expectedGeneration: undefined }), { code: 'INVALID_INPUT' })
    await assert.rejects(first.call('work-answer', { ...command, expectedDirectionVersion: alpha.ticketVersion + 1 }), { code: 'ATTENTION_STALE' })
    await assert.rejects(first.call('work-answer', { ...command, text: 'Short\nFurther details' }), { code: 'INVALID_INPUT' })
    await assert.rejects(host.dispatch('work-answer', command, identityOf(viewer)), { code: 'INSTANCE_NOT_AUTHORIZED' })

    const contenders = [first, second]
    const choices = [command, { ...command, text: 'Long' }]
    const outcomes = await Promise.allSettled(contenders.map((app, index) => app.call('work-answer', choices[index])))
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'ATTENTION_STALE')
    const winner = outcomes.findIndex(result => result.status === 'fulfilled')
    const accepted = outcomes[winner].value
    const retry = await contenders[winner].call('work-answer', choices[winner])
    assert.equal(retry.input.id, accepted.input.id)
    assert.equal(accepted.input.ticketId, alpha.ticketId)
    assert.equal(accepted.input.text, choices[winner].text)
    for (const app of contenders) {
      const page = await history(app)
      assert.equal(byId(page, alpha.ticketId).attention.answerText, choices[winner].text)
      assert.equal(byId(page, alpha.ticketId).permissions.canAnswer, false)
      assert.equal(byId(page, beta.ticketId).permissions.canAnswer, true)
    }
    const ordinary = 'An independent message for Main.'
    await second.call('send', { ...address, commandId: 'ordinary', text: ordinary })
    const afterSend = await history()
    assert.equal(afterSend.messages.findLast(message => message.role === 'user').text, ordinary)
    assert.equal(byId(afterSend, beta.ticketId).attention.status, 'waiting')
    assert.equal((await first.call('history', other)).messages.some(message => message.text === ordinary), false)
    const viewCommand = { ...betaTarget, expectedGeneration: beta.assignment.generation, expectedDirectionVersion: beta.ticketVersion,
      commandId: 'sections', action: 'sections', values: { selected: ['Intro', 'Summary'] } }
    await assert.rejects(first.call('work-answer-view', { ...viewCommand, values: { selected: ['Unknown'] } }), { code: 'INVALID_INPUT' })
    const response = await second.call('work-answer-view', viewCommand)
    assert.equal(response.input.ticketId, beta.ticketId)
    const final = byId(await history(), beta.ticketId)
    assert.deepEqual(final.attention.answerView.values.selected, viewCommand.values.selected)
    assert.equal(final.attention.read, false)
    assert.equal(final.permissions.canAnswer, false)
    const identity = identityOf(second)
    await host.clients.revoke({ commandId: 'withdraw', clientId: identity.id, reason: 'Fixture complete.' })
    await assert.rejects(host.dispatch('work-answer-view', viewCommand, identity), { code: 'CLIENT_REVOKED' })
    await assert.rejects(host.dispatch('work-question-read', betaTarget, identity), { code: 'CLIENT_REVOKED' })
  })
