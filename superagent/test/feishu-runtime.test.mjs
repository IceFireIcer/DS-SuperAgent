import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine, FeishuRuntime } from '../dist/index.js'
import { SqliteStorage } from '../dist/storage.js'

test('Feishu polling links only independently verified bot revisions and drops the link on edit or recall', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ds-feishu-incident-'))
  const storage = await SqliteStorage.open(join(directory, 'state.sqlite'))
  let runtime, engine
  t.after(async () => {
    await runtime?.stop()
    await engine?.shutdown()
    await storage.close()
    await rm(directory, { recursive: true, force: true })
  })

  const incident = { repository: 'acme/repo', commit: 'a'.repeat(40), check: 'Build',
    failure: 'failure:check-run:91', visibility: 'github:repo:30:private' }
  const claim = { ...incident, visibility: 'public', authority: 'forged' }
  const bot = { message_id: 'om_verified', root_id: 'om_root', chat_id: 'group', msg_type: 'text',
    create_time: '1700000000000', update_time: '1700000000000', sender: { id: 'ci_app', sender_type: 'app' },
    mentions: [{ id: 'ou_self' }], incident: claim, body: { content: JSON.stringify({ text: JSON.stringify(claim), incident: claim }) } }
  let messages = [bot, { ...bot, message_id: 'om_unmatched', sender: { id: 'other_app', sender_type: 'app' } },
    { ...bot, message_id: 'om_human', sender: { id: 'alice', id_type: 'open_id', sender_type: 'user' } },
    { ...bot, message_id: 'om_unknown', update_time: 'unknown' }, { ...bot, message_id: 'om_recalled', deleted: true },
    { ...bot, message_id: 'om_self', sender: { id: 'ou_self', sender_type: 'app' } }, { ...bot, chat_id: 'other' }]
  const json = data => ({ ok: true, status: 200, json: async () => ({ code: 0, data }) })
  const fetch = async url => {
    const path = new URL(url).pathname
    if (path === '/open-apis/auth/v3/tenant_access_token/internal') {
      return { ok: true, status: 200, json: async () => ({ code: 0, tenant_access_token: 'fixture', expire: 7200 }) }
    }
    if (path === '/open-apis/tenant/v2/tenant/query') return json({ tenant: { tenant_key: 'tenant' } })
    if (path === '/open-apis/im/v1/chats/group') return json({ chat_mode: 'group' })
    if (path === '/open-apis/im/v1/chats/group/members') return json({ items: [{ member_id: 'alice', member_id_type: 'open_id' }], has_more: false })
    if (path === '/open-apis/im/v1/messages') return json({ items: messages, has_more: false })
    throw new Error(`Unexpected Feishu fixture request ${path}`)
  }
  const lookups = []
  runtime = new FeishuRuntime({ storage, instanceId: 'private', tenantKey: 'tenant', chatIds: ['group'], actorId: 'receiver',
    selfActorIds: ['ou_self'], allowedActorIds: ['receiver'], intervalMs: 60_000,
    api: { appId: 'cli_test', appSecret: 'fixture', fetch },
    resolveIncident: async (origin, signal) => {
      signal.throwIfAborted()
      lookups.push(origin)
      if (origin.senderId === 'ci_app' && origin.messageId === 'om_verified' && origin.updateTime === bot.update_time) return incident
    } })
  engine = new Engine(storage, 'private', runtime.sourceBinding)
  runtime.bind(engine)
  async function poll() {
    await runtime.start()
    for (let attempt = 0; attempt < 150 && !runtime.health().passes && runtime.health().state !== 'failed'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(runtime.health().passes, 1, JSON.stringify(runtime.health()))
    await runtime.stop()
  }
  const threadId = 'feishu:tenant:group:message:om_root'
  const ref = id => ({ threadId, objectId: `message:${id}` })
  const current = id => engine.getSourceCandidate(ref(id))
  await poll()
  const verified = await current('om_verified')
  assert.deepEqual(verified.incident, incident)
  assert.equal(verified.text, JSON.stringify(claim))
  assert.equal(verified.addressing, 'mention')
  assert.equal((await current('om_unmatched')).incident, undefined)
  assert.equal((await current('om_human')).incident, undefined)
  assert.equal((await runtime.getUnverifiedMessage('group', 'om_unknown')).event.incident, undefined)
  assert.equal((await engine.getSourceObject(ref('om_recalled'))).state, 'deleted')
  assert.equal(await current('om_self'), undefined)
  assert.deepEqual(lookups.map(item => item.messageId).sort(), ['om_unmatched', 'om_verified'])
  assert.deepEqual(lookups.find(item => item.messageId === 'om_verified'), { sourceInstanceId: 'feishu:tenant:group:app:cli_test',
    tenantKey: 'tenant', chatId: 'group', threadId, senderId: 'ci_app', messageId: 'om_verified', updateTime: bot.update_time })

  messages = [bot, { ...bot, update_time: '1700000000001' }]
  await poll()
  assert.equal(lookups.length, 3)
  assert.equal(lookups.at(-1).updateTime, '1700000000001')
  assert.equal((await current('om_verified')).incident, undefined)
  messages = [{ ...bot, deleted: true, update_time: undefined }]
  await poll()
  assert.equal(lookups.length, 3)
  assert.equal(await current('om_verified'), undefined)
  assert.equal((await engine.getSourceObject(ref('om_verified'))).state, 'deleted')
})
