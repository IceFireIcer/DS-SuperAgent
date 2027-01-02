import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { UsageBudgetSettings } from '../src/client/usage-budgets.js'
import { chooseMenu, openMenu } from './helpers/menu-select.js'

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
  const render = instanceId => act(async () => root.render(createElement(UsageBudgetSettings, { binding: { instanceId }, call })))
  await render('local')
  const button = label => [...document.querySelectorAll('button')].find(element => element.textContent === label)
  const click = label => act(async () => button(label).click())
  const field = label => document.querySelector(`[aria-label="${label}"]`)
  const trigger = label => document.querySelector(`button[aria-label^="${label}: "]`)
  const select = (label, value) => chooseMenu(trigger(label), value)
  const change = (label, value) => act(async () => {
    const element = field(label)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  return { document, button, click, field, change, select, trigger, render }
}

const rule = { id: 'shared', revision: 2, level: 'project', targetId: 'repo-a', period: 'month', currency: 'USD',
  limits: { amount: 5, tokens: 500, calls: 10, durationMs: 8000, concurrency: 3 }, foregroundReserve: { tokens: 100, concurrency: 1 },
  used: { amount: 1, tokens: 140, calls: 3, durationMs: 2200, concurrency: 0 },
  reserved: { amount: 0.5, tokens: 60, calls: 1, durationMs: 500, concurrency: 1 },
  remaining: { amount: 3.5, tokens: 300, calls: 6, durationMs: 5300, concurrency: 2 },
  backgroundRemaining: { amount: 3.5, tokens: 200, calls: 6, durationMs: 5300, concurrency: 1 } }

test('budget settings validate shared reserves, submit real units and retry the same failed command', async t => {
  const writes = []
  let budgets = []
  const { document, click, button, field, change, select } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'usage-budget-list') return { budgets }
    writes.push({ endpoint, input })
    if (writes.length === 1) throw new Error('Retry this change.')
    budgets = [rule]
  })
  assert.match(document.body.textContent, /midnight UTC/u)
  assert.match(document.body.textContent, /No usage budgets configured/u)
  await click('Add budget')
  assert.equal(button('Save budget').disabled, true)
  assert.equal(field('Scope ID'), null)
  await select('Budget scope', 'project')
  await change('Scope ID', 'repo-a')
  await select('Reset period', 'month')
  await change('Amount', '5')
  assert.equal(button('Save budget').disabled, true)
  await change('Currency', 'usd')
  await change('Tokens', '500')
  await change('Foreground reserve · Tokens', '501')
  assert.equal(button('Save budget').disabled, true)
  assert.match(document.querySelector('[role=alert]').textContent, /exceeds its limit/u)
  await change('Foreground reserve · Tokens', '100')
  await change('Run time (seconds)', '8')
  await change('Calls', '10')
  await change('Concurrent calls', '3')
  await change('Foreground reserve · Concurrent calls', '1')
  await click('Save budget')
  assert.match(document.querySelector('[role=alert]').textContent, /Retry this change/u)
  assert.equal(field('Scope ID').value, 'repo-a')
  await click('Save budget')
  assert.ok(writes[0].input.commandId)
  assert.deepEqual(writes[1], writes[0])
  assert.deepEqual(writes[1], { endpoint: 'usage-budget-save', input: { instanceId: 'local', commandId: writes[0].input.commandId,
    expectedRevision: 0, level: 'project', targetId: 'repo-a', period: 'month', currency: 'USD', limits: rule.limits,
    foregroundReserve: rule.foregroundReserve } })
  assert.match(document.body.textContent, /Project · repo-a · Monthly/u)
  assert.match(document.body.textContent, /Limit 500 · Used 140 · Reserved 60 · Protected for foreground 100 · Available to background 200/u)
  assert.match(document.body.textContent, /300 left/u)
  assert.match(document.body.textContent, /Limit 8 · Used 2.2 · Reserved 0.5/u)
})

test('scope changes drop stale values and destructive changes need explicit confirmation', async t => {
  const writes = []
  let budgets = [rule]
  const { document, change, click, button, field, select, trigger } = await mount(t, async (endpoint, input) => {
    if (endpoint === 'usage-budget-list') return { budgets }
    writes.push({ endpoint, input })
    if (endpoint === 'usage-budget-delete') budgets = []
  })
  await click('Edit')
  assert.equal(field('Run time (seconds)').value, '8')
  await select('Budget scope', 'work')
  assert.match(document.body.textContent, /Child calls share this budget/u)
  assert.equal(button('Save budget').disabled, true)
  await select('Budget scope', 'purpose')
  assert.equal(trigger('Purpose').dataset.value, 'classification')
  const menu = await openMenu(trigger('Purpose'))
  assert.equal(menu.querySelector('[data-value="embedding"]'), null)
  await select('Purpose', 'summary')
  await change('Amount', '')
  await change('Tokens', '')
  await change('Run time (seconds)', '1.125')
  await change('Calls', '0')
  await click('Save budget')
  assert.deepEqual(writes[0].input, { id: 'shared', instanceId: 'local', commandId: writes[0].input.commandId, expectedRevision: 2,
    level: 'purpose', targetId: 'summary', period: 'month', limits: { calls: 0, durationMs: 1125, concurrency: 3 }, foregroundReserve: { concurrency: 1 } })
  await click('Edit')
  await select('Budget scope', 'background')
  assert.equal(field('Scope ID'), null)
  assert.equal(field('Foreground reserve · Tokens'), null)
  await click('Save budget')
  assert.deepEqual(writes[1].input.foregroundReserve, {})
  assert.equal(Object.hasOwn(writes[1].input, 'targetId'), false)
  await click('Remove')
  assert.equal(writes.length, 2)
  await click('Confirm removal')
  assert.equal(writes[2].endpoint, 'usage-budget-delete')
  assert.deepEqual(writes[2].input, { instanceId: 'local', commandId: writes[2].input.commandId, id: 'shared', expectedRevision: 2 })
  assert.equal(button('Edit'), undefined)
})

test('a fully reserved budget comes first and cancelling the editor returns to its row', async t => {
  const { document, button, click } = await mount(t, async () => ({ budgets: [rule,
    { ...rule, id: 'limited', targetId: 'repo-b', remaining: { ...rule.remaining, calls: 0 } }] }))
  const first = button('Edit')
  assert.match(first.closest('section').textContent, /repo-b.*Budget exhausted/u)
  await click('Edit')
  await click('Cancel')
  assert.equal(document.activeElement, first)
})

test('historical embedding budgets show usage and allow removal without offering configuration', async t => {
  const { document, button, click, select, trigger } = await mount(t, async endpoint => {
    assert.equal(endpoint, 'usage-budget-list')
    return { budgets: [{ ...rule, level: 'purpose', targetId: 'embedding' }] }
  })
  assert.match(document.body.textContent, /Purpose · Embedding · Monthly/u)
  assert.match(document.body.textContent, /Limit 500 · Used 140 · Reserved 60/u)
  assert.equal(button('Edit'), undefined)
  assert.ok(button('Remove'))
  await click('Add budget')
  await select('Budget scope', 'purpose')
  assert.doesNotMatch((await openMenu(trigger('Purpose'))).textContent, /Embedding/u)
  assert.equal(trigger('Purpose').dataset.value, 'classification')
})

test('unknown prices, missing reports and interrupted calls are visible only in the active Instance', async t => {
  const { document, render, click } = await mount(t, async (endpoint, { instanceId }) => {
    assert.equal(endpoint, 'usage-budget-list')
    if (instanceId !== 'local') throw new Error('Access denied.')
    return { budgets: [{ ...rule, priceUnknown: true, lastPriceFailureAt: 1, missingUsageCalls: 2, unreconciledCalls: 3 }] }
  })
  assert.match(document.body.textContent, /Unknown cost/u)
  assert.match(document.body.textContent, /Used Unknown/u)
  assert.match(document.body.textContent, /Call blocked by unknown price/u)
  assert.match(document.body.textContent, /Estimated usage for 2 calls/u)
  assert.match(document.body.textContent, /Waiting for receipts for 3 calls/u)
  await click('Edit')
  await render('other')
  assert.match(document.querySelector('[role=alert]').textContent, /Access denied/u)
  assert.doesNotMatch(document.body.textContent, /repo-a|Unknown cost|USD/u)
  assert.equal(document.querySelector('form'), null)
})

test('background checkpoints show the limiting budget, progress and recovery conditions until reloaded', async t => {
  const entry = { id: 'batch', stage: 'classification', budgetId: rule.id, metric: 'tokens',
    state: 'waiting', reason: 'limit', resetAt: 1_800_000_000_000, evidence: ['Three candidates remain.'],
    nextStep: 'Review the remaining candidates.' }
  const background = [entry,
    { ...entry, id: 'near', state: 'downshift', reason: 'near' },
    { ...entry, id: 'prepare', stage: 'preparation', reason: 'cooldown' },
    { ...entry, id: 'work', stage: 'execution', ticketId: 'ticket-a', reason: 'stopped', resetAt: undefined },
    { ...entry, id: 'review', reason: 'review', resetAt: undefined },
    { ...entry, id: 'price', reason: 'price', resetAt: undefined },
    { ...entry, id: 'slot', reason: 'capacity', resetAt: undefined }]
  const { document, click } = await mount(t, async endpoint => {
    assert.equal(endpoint, 'usage-budget-list')
    return { budgets: [rule], background: [...background] }
  })
  const text = document.body.textContent
  assert.match(text, /Background checkpoints/u)
  assert.match(text, /Manual stops require a separate resume/u)
  assert.match(text, /Classification · batch/u)
  assert.match(text, /Project · repo-a · Monthly · Tokens · Budget resets/u)
  assert.match(text, /Evidence · Three candidates remain. · Next step · Review the remaining candidates./u)
  assert.match(text, /Budget exhausted/u)
  assert.match(text, /Near the limit · one call at a time/u)
  assert.match(text, /Preparation · prepare/u)
  assert.match(text, /Cooldown until/u)
  assert.match(text, /Execution · ticket-a/u)
  for (const label of ['Manual stop', 'Waiting for revalidation', 'Waiting for a valid price', 'Waiting for capacity']) {
    assert.ok(text.includes(label))
  }
  background.length = 0
  await click('Reload')
  assert.doesNotMatch(document.body.textContent, /Background checkpoints|Three candidates remain|ticket-a/u)
  assert.match(document.body.textContent, /Project · repo-a · Monthly/u)
})
