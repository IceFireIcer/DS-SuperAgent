import { randomUUID } from 'node:crypto'
import { reviewSources } from '../preparation-review-sources.mjs'

const [{ ProductCredentialVault }] = await reviewSources('product-credential-vault')

// Pin the pre-#574 records. Going through the current save commands would silently upgrade this fixture.
export async function seedConnectionUpgrade(storage, instanceId, baseURL) {
  const entries = new Map()
  const records = {
    async readRecord(id) { return entries.get(id) },
    async modifyRecord(id, mutate) { entries.set(id, await mutate(entries.get(id))) },
    async deleteRecord(id) { entries.delete(id) },
    async listRecords() { return [] },
    async describe(id) { return { configured: entries.has(id), writable: true } },
    async resolve(id) { return entries.has(id) ? { value: entries.get(id).key, source: 'fixture' } : undefined },
  }
  const vault = new ProductCredentialVault(records)
  const store = value => vault.create(instanceId, value ?? randomUUID())
  const telegram = { accountId: 'existing-telegram', nativeId: '123456', cursor: '7',
    reference: await store(JSON.stringify({ botToken: '123456:' + randomUUID() })),
    pair: { pairId: 'original-pair', senderId: '42', conversationId: '42' } }
  const github = { owner: 'fixture', repo: 'project' }
  const feishu = { appId: 'cli_fixture', tenantKey: 'tenant' }
  const grant = { authorizedAt: 10, expiresAt: null, method: 'oauth' }
  const mailbox = { id: 'original-mailbox', revision: 4, email: 'user@fixture.invalid', label: 'Inbox',
    username: 'user', incoming: { host: 'imap.fixture.invalid', port: 993 },
    outgoing: { host: 'smtp.fixture.invalid', port: 465, security: 'tls' } }
  const rule = { id: 'original-rule', revision: 2, accountId: mailbox.id, label: 'Invoices', enabled: true,
    sender: 'sender@fixture.invalid', subjectContains: 'Invoice' }
  const state = { accounts: [{ ...mailbox, reference: await store() }], rules: [rule], connectors: {
    github: { revision: 2, clientId: 'github_fixture', clientSecretReference: await store(),
      grant: { ...grant, reference: await store(), binding: { provider: 'github', ...github, access: 'public' } } },
    feishu: { revision: 3, clientId: feishu.appId, clientSecretReference: await store(),
      grant: { ...grant, reference: await store(), binding: { provider: 'feishu', ...feishu } } },
  } }
  const route = { provider: 'existing-gateway', model: 'existing-model' }
  const apiKeyEnv = 'EXISTING_GATEWAY_API_KEY'
  entries.set(apiKeyEnv, { kind: 'api-key', key: randomUUID() })
  const profile = { providers: { [route.provider]: { api: 'anthropic-messages', apiKeyEnv, baseURL, models: [{ id: route.model }] } } }
  const role = name => ({ name, model: route, instructions: '', skills: [] })
  const roles = { main: role('Main'), router: role('Router'), worker: { ...role('Worker'), modelSource: 'main' } }
  await storage.transaction(instanceId, async tx => {
    await tx.insert('product-im-account', 'telegram', telegram)
    await tx.insert('product-connectors-state', 'main', state)
    await tx.insert('product-mailbox-reply', 'previous-send', { fingerprint: 'existing-reply', status: 'sent',
      accountId: mailbox.id, revision: mailbox.revision, createdAt: 15, settledAt: 18 })
    await tx.insert('role-config', 'role-config', { revision: 3, roles, updatedAt: 11 })
  })
  return { records, github, feishu, mailbox, rule, route, profile, telegram }
}
