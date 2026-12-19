import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { reviewSources } from './preparation-review-sources.mjs'

const [{ dispatchResultPreview }, { resultReviewVersion, resultCriteria }, { pageOf }] =
  await reviewSources('result-preview', 'result-review', 'environment-assets')

const instanceId = 'product'
const main = { instanceId, conversationId: 'main', mainId: 'owner' }
const link = { workBriefId: 'brief', workItemId: 'item', ticketId: 'ticket' }
const criterion = 'Check the generated report'
const criterionId = resultCriteria(link.workItemId, criterion).items[0].id
const historyId = (kind, id) => JSON.stringify([kind, link.ticketId]) + ':' + id
const source = { kind: 'desktop', sourceInstanceId: 'desktop', actorId: 'user' }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function fixture({ path = 'result.txt', text = 'Second edition' } = {}) {
  const files = new Map()
  function report(id, directionVersion, content) {
    const body = Buffer.from(content)
    const sha256 = digest(body)
    files.set(sha256, body)
    const file = { path, bytes: body.length, sha256 }
    const reference = { ...file, kind: 'artifact', id: 'file:sha256:' + sha256,
      environmentId: 'lab', environmentKind: 'local', environmentFingerprint: 'local:fixture' }
    return { id, ticketId: 'ticket', kind: 'ready', directionVersion, assignmentId: 'run-' + id, sessionId: 'session-' + id,
      createdAt: directionVersion, result: 'Research https://example.org/' + id, evidence: 'Reviewed https://example.org/check',
      artifacts: [{ ...file, reference }], toolFacts: [] }
  }
  const current = report('latest', 2, text)
  const previous = report('earlier', 1, 'First edition')
  const assignment = row => ({ id: row.assignmentId, generation: 'g' + row.directionVersion, sessionId: row.sessionId,
    ticketId: 'ticket', state: 'ended', environment: { id: 'lab', kind: 'local', fingerprint: 'fixture' } })
  const tables = {
    'main-state': { main },
    'work-brief': { brief: { instanceId, id: 'brief', mainId: main.mainId, mainSessionId: 'original', sourceEventId: 'event',
      authorization: { ...source, kind: 'authorized-main-actor' } } },
    'work-split': { brief: { workBriefId: 'brief', itemIds: ['item'], sourceEventId: 'event' } },
    'work-item': { item: { id: 'item', workBriefId: 'brief', sourceEventId: 'event', goal: 'Export', acceptanceCriteria: criterion } },
    'work-receipt': { item: { ...link, status: 'accepted' } },
    'work-ticket': { ticket: link }, 'work-item-ticket': { item: link },
    ticket: { ticket: { instanceId, id: 'ticket', triggerId: 'trigger', mandateId: 'mandate', state: 'open', directionVersion: 2 } },
    trigger: { trigger: { instanceId, id: 'trigger', source, eventId: 'event', text: 'Export' } },
    mandate: { mandate: { instanceId, id: 'mandate', decisionId: 'decision' } },
    decision: { decision: { instanceId, id: 'decision', triggerId: 'trigger', outcome: 'accept' } },
    intent: { ticket: { instanceId, ticketId: 'ticket', state: 'ready', reason: 'ready-report' } },
    assignment: { ticket: assignment(current) }, report: { ticket: current },
    'report-history': { [historyId('report-history', previous.id)]: previous },
    'assignment-history': { [historyId('assignment-history', previous.assignmentId)]: assignment(previous) },
    job: {}, delivery: {},
  }
  const tx = { instanceId,
    async get(kind, id) { return structuredClone(tables[kind]?.[id]) },
    async scan(kind, { limit, after = '' }) {
      const ids = Object.keys(tables[kind] ?? {}).filter(id => id > after).sort()
      return { items: ids.slice(0, limit).map(id => ({ id, value: structuredClone(tables[kind][id]) })) }
    },
  }
  const reads = []
  const options = { instanceId, storage: { transaction: (id, operation) => { assert.equal(id, instanceId); return operation(tx) } },
    access: { remote: false, canReadTicket: row => !row.hidden, deliveries: { list: async () => [] } },
    readAsset: async (reference, { offset, maxBytes }) => {
      assert.equal(maxBytes, 32768)
      reads.push({ reference, offset })
      return pageOf(reference, files.get(reference.sha256).subarray(offset), offset, maxBytes)
    },
  }
  function select(row) {
    const { path, bytes, sha256 } = row.artifacts[0]
    return { instanceId, ...link, reportId: row.id, directionVersion: row.directionVersion, resultVersion: resultReviewVersion(row),
      artifact: { path, bytes, sha256 } }
  }
  const input = { ...main, ...select(current), criterionId }
  const compare = select(previous)
  const call = (patch = {}, extra = {}, signal) => dispatchResultPreview('result-preview', { ...input, ...patch }, { ...options, ...extra }, signal)
  return { tables, input, compare, current, previous, options, reads, call }
}

test('two reports sharing a path use their own authorized assignment, reference and bytes without any writes', async () => {
  const f = fixture()
  const before = structuredClone(f.tables)
  const result = await f.call({ compare: f.compare })
  assert.equal(result.origin.criterionId, criterionId)
  assert.equal(result.selected.page.text, 'Second edition')
  assert.equal(result.comparison.page.text, 'First edition')
  assert.deepEqual(result.versions.map(row => row.reportId), ['latest', 'earlier'])
  assert.deepEqual(f.reads.map(row => row.reference.sha256), [f.input.artifact.sha256, f.compare.artifact.sha256])
  assert.doesNotMatch(JSON.stringify(result), /local:fixture|environmentId|session-latest/u)
  assert.deepEqual(f.tables, before)
})

test('an unprobed local assignment still requires a retained fingerprint and a matching bound environment', async () => {
  const f = fixture()
  delete f.tables.assignment.ticket.environment.fingerprint
  assert.equal((await f.call()).selected.page.text, 'Second edition')
  assert.equal(f.reads[0].reference.environmentFingerprint, 'local:fixture')
  const stale = await f.call({}, { readAsset: async () => { throw Object.assign(new Error(), { code: 'REFERENCE_STALE' }) } })
  assert.equal(stale.selected.reason, 'version-unavailable')
  f.current.artifacts[0].reference.environmentFingerprint = 'local:unknown'
  assert.equal((await f.call()).selected.reason, 'reference-unavailable')
  assert.equal(f.reads.length, 1)
})

test('source-only requests use the exact report and exclude credentials, redactions, unsafe URLs and stale versions', async () => {
  const f = fixture()
  f.previous.evidence = 'See https://example.org/check https://example.org/check javascript:void(0) https://example.org/private?token=fixture'
  const result = await f.call({ ...f.compare, artifact: undefined })
  assert.equal(result.selected.kind, 'sources')
  assert.deepEqual(result.selected.sources, ['https://example.org/check', 'https://example.org/earlier'])
  assert.ok(result.versions.every(row => !row.artifact))
  const missing = await f.call({ reportId: 'unavailable', artifact: undefined })
  assert.equal(missing.selected.reason, 'version-unavailable')
  assert.deepEqual(missing.selected.sources, [])
  assert.equal(f.reads.length, 0)
})

test('unavailable versions, mismatched environments and absent readers never fall through to a same-named file', async () => {
  const f = fixture()
  assert.equal((await f.call({ artifact: f.compare.artifact })).selected.reason, 'version-unavailable')
  assert.equal((await f.call({}, { readAsset: undefined })).selected.reason, 'reader-unavailable')
  f.current.artifacts[0].reference.environmentFingerprint = 'local:other'
  assert.equal((await f.call()).selected.reason, 'reference-unavailable')
  delete f.current.artifacts[0].reference
  assert.equal((await f.call()).selected.reason, 'reference-unavailable')
  assert.equal(f.reads.length, 0)
})

test('review access and selected criteria are checked on both sides of an asset read', async () => {
  const f = fixture()
  await assert.rejects(f.call({}, { client: { id: 'remote' } }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(f.call({}, { access: { ...f.options.access, remote: true } }), { code: 'SOURCE_NOT_AUTHORIZED' })
  await assert.rejects(f.call({ criterionId: 'foreign' }), { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(f.call({ mainId: 'foreign' }), { code: 'NOT_FOUND' })
  assert.equal(f.reads.length, 0)
  await assert.rejects(f.call({}, { readAsset: async (...args) => {
    const page = await f.options.readAsset(...args)
    f.current.result = 'Superseded'
    return page
  } }), { code: 'WORK_VERSION_CHANGED' })
  const g = fixture()
  await assert.rejects(g.call({}, { readAsset: async (...args) => {
    const page = await g.options.readAsset(...args)
    g.tables.trigger.trigger.hidden = true
    return page
  } }), { code: 'NOT_FOUND' })
})

test('a reported image uses the verified file bytes and the detected format for a read-only preview', async () => {
  const bytes = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  const f = fixture({ path: 'pixel.gif', text: bytes })
  const { selected } = await f.call()
  assert.equal(selected.kind, 'image')
  assert.equal(selected.mediaType, 'image/gif')
  assert.equal(selected.page.encoding, 'base64')
  assert.deepEqual(Buffer.from(selected.page.text, 'base64'), bytes)
  assert.equal(selected.page.hasMore, false)
})

test('preview validates the complete byte stream, image signature, page offsets and changed permissions', async () => {
  const f = fixture({ path: 'report.png', text: 'not an image' })
  assert.equal((await f.call()).selected.reason, 'damaged-preview')
  await assert.rejects(f.call({}, { readAsset: async (...args) => ({ ...await f.options.readAsset(...args), text: 'not an imagE' }) }),
    { code: 'WORK_VERSION_CHANGED' })
  await assert.rejects(f.call({}, { readAsset: async () => { throw Object.assign(new Error(), { code: 'GRANT_DENIED' }) } }),
    { code: 'SOURCE_NOT_AUTHORIZED' })
  const g = fixture({ text: 'a'.repeat(32767) + '界' + 'b' })
  const page = (await g.call()).selected.page
  assert.equal(page.nextOffset, 32767)
  assert.equal(page.hasMore, true)
  assert.equal((await g.call({ offset: page.nextOffset })).selected.page.text, '界b')
  await assert.rejects(g.call({ offset: 90000 }), { code: 'INVALID_INPUT' })
})

test('only reported version fields are accepted and an aborted comparison stops before the second read', async () => {
  const f = fixture()
  for (const patch of [{ path: 'other' }, { compareOffset: 1 }, { offset: -1 }, { compare: { ...f.compare, workItemId: 'other' } },
    { artifact: undefined, offset: 0 }, { artifact: undefined, compare: f.compare }, { artifact: { ...f.input.artifact, reference: {} } }]) {
    await assert.rejects(f.call(patch), { code: 'INVALID_INPUT' })
  }
  const controller = new AbortController()
  await assert.rejects(f.call({ compare: f.compare }, { readAsset: async (...args) => {
    controller.abort()
    return f.options.readAsset(...args)
  } }, controller.signal), { name: 'AbortError' })
  assert.equal(f.reads.length, 1)
})
