import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Dashboard, DashboardCard } from '../src/client/dashboard.js'
import { dashboardContext } from '../src/client/dashboard-context.js'
import { RoleContextPage } from '../src/client/role-context.js'
import { mountProduct } from './helpers/mount-product.js'

const access = { conversationId: 'main', allowed: true, openContext() {} }
const actual = { kind: 'actual', tokens: 300, windowTokens: 1000, generation: '0' }
const navigation = remaining => ({ conversationId: 'main', mainId: 'main', mainSessionId: 'main-fixture', generation: 0,
  remaining, routerRemaining: { kind: 'estimated', tokens: 42, windowTokens: 100 }, active: [], history: [] })
const render = element => JSDOM.fragment(renderToStaticMarkup(element)).firstChild
const card = options => render(h(DashboardCard, { id: 'context', title: 'Context', ...dashboardContext({ ...access, ...options }) }))

test('dashboard context matches the Main detail for actual, estimated, zero, unknown and invalid readings', () => {
  for (const [remaining, label] of [
    [actual, '300 tokens left · Actual30%'],
    [{ ...actual, kind: 'estimated', tokens: 1, windowTokens: 100000 }, '1 token left · Estimated<0.1%'],
    [{ ...actual, tokens: 0 }, '0 tokens left · Actual0%'],
    [{ kind: 'estimated', tokens: 75 }, '75 tokens left · Estimated'],
    [{ ...actual, windowTokens: 0 }, 'Context unavailable'],
    [{ ...actual, tokens: 1001 }, 'Context unavailable'],
    [{ kind: 'unavailable' }, 'Context unavailable'],
    [undefined, 'Context unavailable'],
  ]) {
    const roleNavigation = navigation(remaining)
    const button = card({ roleNavigation })
    const detail = render(h(RoleContextPage, { navigation: roleNavigation, conversationId: 'main' }))
    const meter = button.querySelector('.bt-role-meter')
    assert.equal(meter.textContent, label)
    assert.equal(meter.outerHTML, detail.querySelector('[data-context-row=main] .bt-role-meter').outerHTML)
    assert.equal(button.disabled, false)
  }
})

test('dashboard context suppresses late conversations, generations and revoked data, with distinct disabled reasons', () => {
  const roleNavigation = navigation(actual)
  for (const options of [{ conversationId: 'other' }, { mainGeneration: 1 },
    { roleNavigation: navigation({ ...actual, generation: '1' }) }, { roleNavigation: null }]) {
    const button = card({ roleNavigation, ...options })
    assert.equal(button.querySelector('.bt-role-meter').textContent, 'Context unavailable')
    assert.equal(button.disabled, false)
  }
  for (const [options, reason] of [[{ allowed: false }, 'Access denied.'], [{ conversationId: null }, 'Select a conversation first.'],
    [{ offline: true }, 'Offline'], [{ openContext: undefined }, 'Unavailable']]) {
    const summary = dashboardContext({ ...access, roleNavigation, ...options })
    assert.equal(summary.onOpen, undefined)
    assert.equal(summary.disabledReason, reason)
    if (options.allowed === false || options.conversationId === null) assert.equal(summary.children, null)
    if (options.offline) assert.match(card({ roleNavigation, ...options }).textContent, /Out of date/u)
  }
})

test('refreshing work-members updates one focusable card and opens the matching role comparison', async context => {
  let roleNavigation = navigation(actual)
  const { document, act, click, findButton, requests } = await mountProduct(context, { responses: {
    'work-members': () => ({ workers: [], navigation: roleNavigation }),
  } })
  const { createRoot } = await import('react-dom/client')
  const host = document.body.appendChild(document.createElement('section'))
  const root = createRoot(host)
  const position = {}
  const monitor = { read() {} }
  const openContext = () => findButton('Context by role').click()
  const show = () => act(async () => root.render(h(Dashboard, { position, monitor, remote: true, allowed: true,
    conversationId: 'main', cards: { context: dashboardContext({ ...access, roleNavigation, openContext }) } })))
  const button = () => host.querySelector('[data-health-card=context]')
  try {
    await show()
    const first = button()
    assert.ok(first.matches('button:enabled'))
    assert.equal(first.querySelector('button, a, input, [tabindex]'), null)
    assert.match(first.textContent, /300 tokens left · Actual30%/u)
    roleNavigation = navigation({ ...actual, kind: 'estimated', tokens: 250 })
    await click(document.querySelector('[data-role-card=main]'))
    assert.equal(requests.filter(request => request.endpoint === 'work-members').length, 2)
    await show()
    assert.equal(button(), first)
    const meter = first.querySelector('.bt-role-meter')
    assert.equal(meter.textContent, '250 tokens left · Estimated25%')
    host.querySelector('.bt-runtime-health').scrollTop = 132
    await click(first)
    assert.equal(position.returnTo.card, 'context')
    assert.equal(document.querySelector('[data-context-row=main] .bt-role-meter').textContent, meter.textContent)
    assert.ok(!requests.some(request => request.endpoint.startsWith('observe-context')))
    await act(async () => root.render(null))
    await show()
    assert.equal(document.activeElement, button())
    assert.equal(host.querySelector('.bt-runtime-health').scrollTop, 132)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
