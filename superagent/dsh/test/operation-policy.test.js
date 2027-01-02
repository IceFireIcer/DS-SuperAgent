import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { OperationPolicySettings } from '../src/client/operation-policy.js'
import { chooseMenu } from './helpers/menu-select.js'

async function mount(t, call) {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  const { window } = dom
  const { document } = window
  const globals = { window, document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true }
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
  const render = instanceId => act(async () => root.render(createElement(OperationPolicySettings, { binding: { instanceId }, call })))
  await render('local')
  const button = label => [...document.querySelectorAll('button')].find(element => element.textContent === label)
  const click = label => act(async () => button(label).click())
  const field = label => document.querySelector(`[aria-label="${label}"]`)
  const select = (label, value) => chooseMenu(document.querySelector(`button[aria-label^="${label}: "]`), value)
  const change = (label, value) => act(async () => {
    const element = field(label)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  return { document, button, click, change, select, field, render }
}

const request = { capability: 'github', resource: 'owner/repo', action: 'comment', projectId: 'project-a', workItemId: 'work-a' }
const project = { id: 'project-rule', level: 'project', targetId: 'project-a', revision: 1, risk: 'low', enabled: true,
  capability: 'github', resource: 'owner/repo', action: 'comment', decision: 'allow', reusable: true }

test('settings explain actual tool mappings and save a reusable project rule with revision checks', async t => {
  const changes = []
  let policies = []
  const { document, change, select, click, button, field } = await mount(t, async (endpoint, payload) => {
    if (endpoint === 'operation-policy-list') return { policies, approvals: [] }
    changes.push({ endpoint, payload })
    if (endpoint === 'operation-policy-save') policies = [project]
    if (endpoint === 'operation-policy-delete') policies = []
  })
  assert.doesNotMatch(document.body.textContent, /For Worker tools|For GitHub comments|After approval, retry/u)
  await click('Add policy')
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Capability')
  let reachedOuter = 0
  document.body.addEventListener('keydown', () => { reachedOuter++ })
  await act(async () => field('Capability').dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  assert.equal(reachedOuter, 0)
  assert.equal(document.querySelector('form'), null)
  assert.equal(document.activeElement, button('Add policy'))
  await click('Add policy')
  assert.match(document.body.textContent, /Global, Workspace, Project, Work and Operation/u)
  assert.match(document.body.textContent, /environment ID.*read, write, test, command, shell, push or commit/u)
  assert.match(document.body.textContent, /github.*owner\/repo.*comment/u)
  assert.equal(field('Scope ID'), null)
  assert.equal(button('Save policy').disabled, true)
  await select('Policy level', 'project')
  await change('Scope ID', 'project-a')
  await change('Capability', 'github')
  await change('Resource', 'owner/repo')
  await change('Action', 'comment')
  await select('Decision', 'allow')
  await act(async () => field('Allow project reuse').click())
  await click('Save policy')
  assert.equal(changes[0].endpoint, 'operation-policy-save')
  assert.ok(changes[0].payload.commandId)
  assert.deepEqual(changes[0].payload, { instanceId: 'local', commandId: changes[0].payload.commandId, expectedRevision: 0,
    level: 'project', targetId: 'project-a', capability: 'github', resource: 'owner/repo', action: 'comment', decision: 'allow',
    risk: 'low', reusable: true, enabled: true, description: '' })
  assert.match(document.body.textContent, /Project · project-a/u)
  await click('Edit')
  assert.equal(field('Allow project reuse').checked, true)
  await select('Risk', 'high')
  assert.equal(field('Allow project reuse'), null)
  await select('Policy level', 'global')
  await click('Save policy')
  assert.equal(changes[1].payload.expectedRevision, 1)
  assert.equal(changes[1].payload.reusable, false)
  assert.equal(Object.hasOwn(changes[1].payload, 'targetId'), false)
  await click('Remove')
  assert.equal(changes.length, 2)
  assert.match(button('Confirm removal').className, /bt-danger/u)
  await click('Confirm removal')
  assert.equal(changes[2].endpoint, 'operation-policy-delete')
  assert.equal(changes[2].payload.id, project.id)
  assert.equal(changes[2].payload.expectedRevision, 1)
  assert.equal(button('Remove'), undefined)
})

test('pending operations are decided and revoked by exact ID, with policy denials and stale requests explained', async t => {
  const mutations = []
  const pending = { id: 'first', operationId: 'post', request, parameterDigest: 'digest-1', status: 'pending',
    decision: 'confirm', rules: [project], canReuse: true }
  let approvals = [pending, { ...pending, id: 'old', stale: true, operationId: 'previous' },
    { ...pending, id: 'blocked', operationId: 'blocked-post', status: 'blocked', decision: 'deny',
      rules: [{ ...project, level: 'global', targetId: undefined, id: 'global-limit', decision: 'deny' }, project] }]
  const { document, button, click, render } = await mount(t, async (endpoint, payload) => {
    if (payload.instanceId !== 'local') throw new Error('Access denied.')
    if (endpoint === 'operation-policy-list') return { policies: [project], approvals }
    mutations.push({ endpoint, payload })
    const status = endpoint === 'operation-approval-revoke' ? 'revoked' : payload.approved ? 'approved' : 'denied'
    approvals = approvals.map(item => item.id === payload.approvalId ? { ...item, status, reusable: payload.reusable } : item)
  })
  assert.match(document.body.textContent, /digest-1/u)
  assert.match(document.body.textContent, /Out of date/u)
  assert.match(document.body.textContent, /Global · global-limit.*Deny.*Project · project-a/u)
  assert.equal([...document.querySelectorAll('button')].filter(button => button.textContent === 'Approve once').length, 1)
  await click('Approve for this project')
  assert.equal(mutations[0].endpoint, 'operation-approval-decide')
  assert.deepEqual(mutations[0].payload, { instanceId: 'local', commandId: mutations[0].payload.commandId,
    approvalId: 'first', approved: true, reusable: true })
  assert.equal(button('Approve once'), undefined)
  await click('Revoke approval')
  assert.equal(mutations.length, 1)
  assert.match(button('Confirm revoke').className, /bt-danger/u)
  await click('Confirm revoke')
  assert.equal(mutations[1].endpoint, 'operation-approval-revoke')
  assert.deepEqual(mutations[1].payload, { instanceId: 'local', commandId: mutations[1].payload.commandId, approvalId: 'first' })
  assert.match(document.body.textContent, /Revoked/u)
  approvals = [{ ...pending, id: 'once', canReuse: false, reason: 'high-risk-confirmation' }]
  await click('Reload')
  assert.equal(button('Approve for this project'), undefined)
  await click('Approve once')
  assert.equal(mutations[2].payload.approvalId, 'once')
  assert.equal(mutations[2].payload.reusable, false)
  approvals = [{ ...pending, id: 'decline' }]
  await click('Reload')
  await click('Decline')
  assert.equal(mutations[3].payload.approvalId, 'decline')
  assert.equal(mutations[3].payload.approved, false)
  assert.match(document.body.textContent, /Declined/u)
  await render('other')
  assert.match(document.querySelector('[role=alert]').textContent, /Access denied/u)
  assert.doesNotMatch(document.body.textContent, /project-a|owner\/repo|digest-1/u)
})

test('receipt decisions carry the displayed revision, retry the same command and require confirmation to stop', async t => {
  const mutations = []
  let receipt = { operationId: 'comment-42', ticketId: 'ticket-a', request: { ...request, params: { body: 'Private draft' } },
    revision: 3, attempts: 1, state: 'unknown', targetId: 'owner/repo#42', ruleIds: ['outbound-rule'], approvalId: 'approval-a',
    parameterDigest: 'digest-a', generation: 'generation-a' }
  const { document, button, click } = await mount(t, async (endpoint, payload) => {
    if (endpoint === 'operation-policy-list') return { policies: [], approvals: [], receipts: [receipt] }
    mutations.push({ endpoint, payload })
    if (mutations.length === 1) throw new Error('Response unavailable.')
    receipt = { ...receipt, revision: receipt.revision + 1, decision: payload.decision }
  })
  assert.match(document.body.textContent, /Operation receipts.*owner\/repo#42.*Needs verification/u)
  assert.match(document.body.textContent, /approval-a.*outbound-rule.*digest-a/u)
  assert.doesNotMatch(document.body.textContent, /Private draft/u)
  await click('Keep paused')
  assert.match(document.querySelector('[role=alert]').textContent, /Response unavailable/u)
  await click('Keep paused')
  assert.deepEqual(mutations[0], mutations[1])
  assert.ok(mutations[0].payload.commandId)
  assert.deepEqual(mutations[0], { endpoint: 'operation-receipt-decide', payload: { instanceId: 'local',
    commandId: mutations[0].payload.commandId, operationId: 'comment-42', expectedRevision: 3, decision: 'hold' } })
  assert.match(document.body.textContent, /On hold/u)
  assert.equal(button('Keep paused'), undefined)
  await click('Check again')
  assert.equal(mutations[2].payload.decision, 'recheck')
  assert.equal(mutations[2].payload.expectedRevision, 4)
  assert.notEqual(mutations[2].payload.commandId, mutations[1].payload.commandId)
  assert.match(document.body.textContent, /Recheck requested/u)
  await click('Stop work')
  assert.equal(mutations.length, 3)
  await click('Confirm stop')
  assert.equal(mutations[3].payload.decision, 'stop')
  assert.equal(mutations[3].payload.expectedRevision, 5)
  assert.match(document.body.textContent, /Needs verification.*Stop requested/u)
  assert.equal(button('Check again'), undefined)
  assert.equal(button('Stop work'), undefined)
  receipt = { ...receipt, state: 'applied', externalReceipt: { kind: 'github', messageId: '9721', body: 'Private reply' } }
  await click('Reload')
  assert.match(document.body.textContent, /Executed.*Stop requested.*Comment ID9721/u)
  assert.doesNotMatch(document.body.textContent, /Private reply|Private draft/u)
  assert.equal(button('Check again'), undefined)
})

test('known operation states and remote receipts have no recovery actions', async t => {
  const receipts = ['not-applied', 'running', 'applied'].map((state, index) => ({
    state, request, operationId: `operation-${index}`, revision: 2, attempts: index ? 1 : 0,
    ...(state === 'applied' ? { jobId: 'range-a', externalReceipt: { kind: 'remote', outcome: 'exited', jobId: 'range-a' } } : {}),
  }))
  const { document, button } = await mount(t, async () => ({ policies: [], approvals: [], receipts }))
  assert.match(document.body.textContent, /Not executed.*Attempts0.*Running.*Executed.*range-a/u)
  for (const label of ['Check again', 'Keep paused', 'Stop work']) assert.equal(button(label), undefined)
})
