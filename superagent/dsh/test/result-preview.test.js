import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { ResultReviewWithPreview, RESULT_PREVIEW_CSS } from '../src/client/result-preview.js'
import { completePreview, MAX_VIEW_BYTES, previewSelection, previewTable } from '../src/client/result-preview-content.js'
import { resultPreviewZh, resultPreviewZhTW } from '../src/client/result-preview-i18n.js'

const work = { instanceId: 'product', workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' }
const origin = { ...work, mainId: 'owner', conversationId: 'main', criterionId: 'condition' }
const source = 'https://example.org/record'
const digest = text => createHash('sha256').update(text).digest('hex')
const version = (reportId, directionVersion) => ({ ...work, directionVersion, reportId, resultVersion: digest(reportId) })
const current = version('current', 2)
const previous = version('previous', 1)
function file(text, path = 'output.txt', report = current) {
  return { ...report, artifact: { path, bytes: Buffer.byteLength(text), sha256: digest(text) } }
}
function page(selection, text, kind = 'text', offset = 0) {
  const nextOffset = offset + Buffer.byteLength(text)
  const totalBytes = selection.artifact.bytes
  return { selection, kind, sources: [], page: { encoding: 'utf8', text, offset, nextOffset, totalBytes, hasMore: nextOffset < totalBytes } }
}
const response = (selected, versions = [selected.selection], comparison) => ({ origin, selected, versions, comparison })
const fault = code => Object.assign(new Error('private transport details'), { code })

function detailFor(selection) {
  const address = { ...work, directionVersion: 2, mainId: origin.mainId, conversationId: origin.conversationId }
  const summary = { ...current, generation: 'g2', restricted: false, verification: 'unverified', total: 1, passed: 0 }
  return { ...address, intake: 'accepted', reportId: current.reportId, assignment: { id: 'assignment', generation: 'g2' },
    resultReview: { ...address, goal: 'Inspect the output', generation: 'g2', summary, version: current,
      report: { ...current, assignmentId: 'assignment', at: 20, evidence: source, result: 'Ready', tools: [],
        artifacts: selection.artifact ? [selection.artifact] : [] },
      personal: { status: 'pending' }, history: 'none', tests: [], deliveries: [], previousReports: [],
      criteria: [{ id: origin.criterionId, text: 'Verify export', status: 'unverified', history: [] }] } }
}

async function mount(context, selection, respond, { defaultReview = false, ...options } = {}) {
  const { window } = new JSDOM('<main class="bt-detail-body"></main>', { url: 'http://localhost/', pretendToBeVisual: true })
  window.innerWidth = 1000
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const old = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  Object.assign(globalThis, globals)
  const scroll = document.querySelector('main')
  const root = createRoot(scroll)
  const calls = [], revoked = [], opened = [], escapes = []
  const detail = detailFor(selection)
  const call = (endpoint, payload, signal) => {
    calls.push({ endpoint, payload, signal })
    return respond(payload, signal)
  }
  context.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    assert.ok(calls.every(item => item.endpoint === 'result-preview'))
  })
  const child = onPreview => h('button', { onClick: event => onPreview({ ...selection, criterionId: origin.criterionId },
    event.currentTarget) }, 'Preview file')
  const render = patch => act(async () => root.render(h('aside', { onKeyDown: event => escapes.push(event.key) },
    h(ResultReviewWithPreview, { call, scopeKey: 'account', detail, openBrowser: url => opened.push(url),
      onRevoked: error => revoked.push(error.code), ...options, ...patch }, defaultReview ? undefined : child))))
  const button = name => [...document.querySelectorAll('button')].find(node => node.textContent === name)
  const click = target => act(async () => {
    const node = typeof target === 'string' ? button(target) : target
    assert.ok(node, 'Missing ' + target)
    node.click()
  })
  const select = (index, value) => act(async () => {
    const node = document.querySelectorAll('dialog select')[index]
    node.value = String(value)
    node.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  const dispatch = name => act(async () => { window.dispatchEvent(new window.Event(name)) })
  const dialog = () => document.querySelector('dialog.bt-result-preview[open]')
  await render()
  if (!defaultReview) await click('Preview file')
  return { window, document, scroll, detail, render, calls, opened, revoked, escapes, dialog, button, click, select, dispatch }
}

test('a real acceptance condition opens the precise file and Escape restores the expanded condition, focus and scroll', async context => {
  const selected = file('Original document')
  const ui = await mount(context, selected, () => response(page(selected, 'Original document', 'prose')), { defaultReview: true })
  assert.equal(ui.window.innerWidth, 1000)
  const condition = ui.document.querySelector('[data-result-criterion=condition]')
  await ui.click(condition.querySelector('button[aria-expanded=false]'))
  const trigger = condition.querySelector('.bt-result-evidence .bt-result-report li button')
  ui.scroll.scrollTop = 123
  ui.scroll.scrollLeft = 9
  await ui.click(trigger)
  assert.deepEqual(ui.calls[0].payload, { ...origin, ...selected, offset: 0 })
  assert.equal(ui.dialog().querySelector('article').textContent, 'Original document')
  assert.equal(ui.document.activeElement, ui.button('Close preview'))
  await ui.click('Full details')
  assert.equal(ui.dialog().dataset.full, 'true')
  ui.scroll.scrollTop = 0
  ui.scroll.scrollLeft = 0
  await act(async () => { ui.document.activeElement.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  assert.equal(ui.dialog(), null)
  assert.equal(ui.document.activeElement, trigger)
  assert.equal(ui.scroll.scrollTop, 123)
  assert.equal(ui.scroll.scrollLeft, 9)
  assert.ok(condition.querySelector('button[aria-expanded=true]'))
  assert.deepEqual(ui.escapes, [])
  assert.equal(ui.calls.length, 1)
})

test('the children callback renders a local comparison and selecting a different version clears the old pair', async context => {
  const long = 'Beginning\n' + 'old section '.repeat(750) + '\nEnd'
  const latest = page(file('Beginning\nnew\nEnd'), 'Beginning\nnew\nEnd')
  const earlier = page(file(long, 'output.txt', previous), long)
  const versions = [latest.selection, earlier.selection]
  const ui = await mount(context, latest.selection, input => response(input.reportId === 'current' ? latest : earlier,
    versions, input.compare && earlier))
  await ui.select(1, 0)
  assert.deepEqual(ui.calls.at(-1).payload.compare, earlier.selection)
  const columns = ui.dialog().querySelectorAll('.bt-preview-diff pre.bt-preview-scroll')
  assert.equal(columns.length, 2)
  assert.match(columns[0].textContent, /−\s+2\s+new/u)
  assert.match(columns[1].textContent, /\+\s+2\s+old section/u)
  assert.match(columns[1].getAttribute('aria-label'), /previous/u)
  assert.match(RESULT_PREVIEW_CSS, /\.bt-preview-scroll\{[^}]*overflow:auto/u)
  await ui.select(0, 1)
  assert.equal(ui.dialog().querySelector('.bt-preview-diff'), null)
  assert.equal(ui.dialog().querySelector('pre').textContent, long)
  assert.equal(ui.calls.at(-1).payload.compare, undefined)
  await ui.click('Close preview')
  assert.equal(ui.document.activeElement, ui.button('Preview file'))
})

test('static web text excludes active content and its source stays escaped', async context => {
  const html = '<h1>Guide</h1><script>private()</script><iframe src="/embed"></iframe><p>Read &amp; compare</p>'
  const selected = file(html, 'index.html')
  const ui = await mount(context, selected, () => response(page(selected, html, 'web')))
  assert.equal(ui.dialog().querySelector('.bt-preview-prose').textContent, 'Guide\nRead & compare')
  await ui.click('Show HTML source')
  assert.equal(ui.dialog().querySelector('pre').textContent, html)
  assert.equal(ui.dialog().querySelector('iframe,script,h1'), null)
})

test('quoted CSV, raw continuation pages and tabular JSON keep their original data and byte cursors', async context => {
  const first = 'column,value\n"part, one",数据\n'
  const last = 'two,ok'
  const selected = file(first + last, 'table.csv')
  const ui = await mount(context, selected, input => response(page(selected, input.offset ? last : first, 'data', input.offset)))
  assert.deepEqual([...ui.dialog().querySelectorAll('.bt-preview-scroll td')].map(node => node.textContent),
    ['column', 'value', 'part, one', '数据'])
  assert.match(ui.dialog().textContent, /Partial table/u)
  await ui.click('Show raw data')
  assert.equal(ui.dialog().querySelector('pre').textContent, first)
  await ui.click('Next file page')
  assert.equal(ui.calls.at(-1).payload.offset, Buffer.byteLength(first))
  assert.equal(ui.dialog().querySelector('pre').textContent, last)
  await ui.click('Previous file page')
  assert.ok(ui.dialog().querySelector('table'))
  assert.deepEqual(previewTable('data.json', '[{"id":1},{"v":true}]').rows, [['id', 'v'], ['1', ''], ['', 'true']])
  assert.equal(previewTable('broken.csv', 'a,"unterminated'), null)
})

test('opening a report source rechecks the exact version, and revocation removes the preview and all retry targets', async context => {
  let allowed = true
  const ui = await mount(context, current, () => {
    if (!allowed) throw fault('SOURCE_NOT_AUTHORIZED')
    return response({ selection: current, sources: [source], kind: 'sources' })
  })
  await ui.click(source)
  assert.deepEqual(ui.opened, [source])
  assert.deepEqual(ui.calls[1].payload, { ...origin, ...current })
  allowed = false
  await ui.click(source)
  assert.deepEqual(ui.revoked, ['SOURCE_NOT_AUTHORIZED'])
  assert.equal(ui.dialog().querySelector('.bt-preview-sources'), null)
  assert.match(ui.dialog().textContent, /Access to this result was revoked/u)
  assert.equal(ui.button('Reload preview'), undefined)
  await ui.dispatch('focus')
  assert.equal(ui.calls.length, 3)
  assert.deepEqual(ui.opened, [source])
})

test('removed sources and unsupported Host capabilities expose an explanation and never navigate', async context => {
  const selected = file('body')
  let unavailable = false
  const ui = await mount(context, selected, input => {
    if (unavailable) throw fault('UNAVAILABLE')
    return input.artifact ? response({ ...page(selected, 'body'), sources: [source] })
      : response({ selection: current, sources: [], kind: 'sources' })
  })
  await ui.click(source)
  assert.match(ui.dialog().textContent, /source is no longer available/u)
  assert.equal(ui.dialog().querySelector('pre'), null)
  assert.deepEqual(ui.opened, [])
  unavailable = true
  await ui.click('Reload preview')
  assert.match(ui.dialog().textContent, /Host cannot preview/u)
  assert.doesNotMatch(ui.dialog().textContent, /private transport details/u)
})

test('disconnect, access changes and scope switches discard pending reads even if the Host responds late', async context => {
  const selected = file('visible')
  const late = Promise.withResolvers()
  let wait = false
  const ui = await mount(context, selected, () => wait ? late.promise : response(page(selected, 'visible')))
  assert.ok(ui.dialog().querySelector('pre'))
  await ui.dispatch('offline')
  assert.equal(ui.dialog().querySelector('pre'), null)
  wait = true
  await ui.dispatch('online')
  const signal = ui.calls.at(-1).signal
  await ui.render({ scopeKey: 'another-account' })
  assert.equal(signal.aborted, true)
  await act(async () => { late.resolve(response(page(selected, 'visible'))) })
  assert.equal(ui.dialog(), null)
  const review = ui.detail.resultReview
  await ui.render({ detail: { ...ui.detail, resultReview: { ...review, summary: { ...review.summary, restricted: true } } } })
  await ui.click('Preview file')
  assert.equal(ui.dialog(), null)
  assert.equal(ui.calls.length, 2)
})

test('damaged images, mismatched origins and unsafe source targets never leak previous content', async context => {
  const selected = file('broken', 'image.png')
  let result = response({ selection: selected, kind: 'image', reason: 'damaged-preview', sources: [] })
  const ui = await mount(context, selected, () => result)
  assert.match(ui.dialog().textContent, /image could not be decoded/u)
  assert.equal(ui.button('Download verified original'), undefined)
  result = { ...response(page(selected, 'broken')), origin: { ...origin, criterionId: 'other' } }
  await ui.dispatch('focus')
  assert.equal(ui.dialog().querySelector('pre,img'), null)
  result = response({ ...page(selected, 'broken'), sources: ['javascript:void(0)'] })
  await ui.click('Reload preview')
  assert.equal(ui.dialog().querySelector('.bt-preview-sources,pre,img'), null)
  assert.match(ui.dialog().textContent, /version is unavailable/u)
})

test('verified original downloads assemble pages once in order and refuse altered bytes or oversized originals', async context => {
  const selected = file('part-one/part-two', 'directory/notes.pdf')
  const saved = Promise.withResolvers()
  const read = input => response(page(selected, input.offset ? 'part-two' : 'part-one/', 'document', input.offset))
  const ui = await mount(context, selected, read, { saveFile: (name, bytes) => saved.resolve([name, Buffer.from(bytes).toString()]) })
  assert.match(ui.dialog().textContent, /Inline viewing is unavailable/u)
  await act(async () => {
    ui.button('Download verified original').click()
    assert.deepEqual(await saved.promise, ['notes.pdf', 'part-one/part-two'])
  })
  assert.deepEqual(ui.calls.map(row => row.payload.offset), [0, 0, 9])
  const { signal } = new AbortController()
  const altered = () => response(page(selected, 'part-one/part-Two'))
  await assert.rejects(completePreview(altered, origin, previewSelection(selected), signal), { code: 'DAMAGED_PREVIEW' })
  const huge = { ...selected, artifact: { ...selected.artifact, bytes: MAX_VIEW_BYTES + 1 } }
  await assert.rejects(completePreview(altered, origin, huge, signal), { code: 'PREVIEW_TOO_LARGE' })
})

test('result preview locale tables translate both variants and preserve every placeholder', () => {
  assert.deepEqual(Object.keys(resultPreviewZh), Object.keys(resultPreviewZhTW))
  const fields = text => (text.match(/\{\w+\}/gu) ?? []).sort()
  for (const [key, value] of Object.entries(resultPreviewZh)) {
    for (const translation of [value, resultPreviewZhTW[key]]) {
      assert.ok(translation && translation !== key)
      assert.deepEqual(fields(translation), fields(key))
    }
  }
})
