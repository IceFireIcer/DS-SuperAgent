import { randomInt, randomUUID } from 'node:crypto'
import { toDataURL } from 'qrcode'
import { CoreError, identifier } from '../model.js'
import type { ProductCredentialVault } from '../product-credential-vault.js'
import type { AsyncTx, Storage } from '../storage.js'
import { createAdapters } from './adapters.js'
import { deliver } from './delivery.js'
import { platformConnection } from './platform.js'
import { digest, hasControls, ImFailure, object, pause, required } from './transport.js'
import { imPlatforms, type ImAdapter, type ImAddress, type ImBinding, type ImConnection, type ImInbound, type ImPair,
  type ImPlatform, type ImSendOptions, type ImTransport, type NativeImMessage } from './types.js'
import { startWechatLogin, type WechatLogin } from './wechat.js'

export type { ImAddress, ImAttachment, ImBinding, ImInbound, ImPair, ImPlatform, ImSendOptions, ImTransport } from './types.js'

export interface ImAccountsOptions extends ImTransport {
  instanceId: string
  storage: Storage
  vault: Pick<ProductCredentialVault, 'create' | 'withSecret' | 'ensureRevoked'>
  onMessage(message: ImInbound): Promise<void>
  validateBinding?(binding: ImBinding): Promise<void>
}

type Candidate = Pick<ImPair, 'senderId' | 'conversationId' | 'chatType' | 'tenantKey'>
type Pair = ImPair & { replyContext?: string; contextTime?: number; replyUntil?: number }
interface Account {
  accountId: string
  platform: ImPlatform
  reference: string
  label?: string
  nativeId?: string
  cursor?: string
  pairs: Pair[]
  paused?: boolean
  removing?: true
  transport?: 'stream'
}

type SavedAccount = Partial<Account> & Pick<Account, 'accountId' | 'reference'> & { pair?: Pair; replyContext?: string }
type Pairing = { proposalId: string; code: string; expiresAt: number; chatType: 'direct' | 'group'; candidate?: Candidate }
type Runtime = {
  controller: AbortController
  state: 'connecting' | 'retrying' | 'connected' | 'login-expired' | 'attention'
  loginExpiresAt?: number
  connection?: ImConnection
  activeSignal?: AbortSignal
  task: Promise<void>
  inbound: Set<Promise<void>>
  error?: string
}

const accountKind = 'product-im-account'
const loginLifetime = 120_000
const pairingLifetime = 300_000
const input = () => new CoreError('INVALID_INPUT', 'Choose a messaging platform and a valid account operation.')
const unavailable = () => new CoreError('IM_UNAVAILABLE', 'The messaging account is unavailable.')
const missing = () => new CoreError('NOT_FOUND', 'The messaging account does not exist.')
const expired = () => new CoreError('IM_PAIRING_EXPIRED', 'Start a new messaging pairing.')
const buttonKey = (accountId: string, senderId: string, pairId: string, data: string) =>
  JSON.stringify(['im-card', digest(JSON.stringify([accountId, senderId, pairId, data]))])
interface ButtonRecord { messageId: string; threadId?: string }
const paired = (pair: Candidate, address: Candidate) => pair.conversationId === address.conversationId
  && (pair.chatType ?? 'direct') === (address.chatType ?? 'direct') && pair.tenantKey === address.tenantKey
  && (pair.chatType === 'group' || pair.senderId === address.senderId)

function platformFrom(value: unknown): ImPlatform {
  if (value === 'weixin') return 'wechat'
  const platform = imPlatforms.find(candidate => value === candidate)
  if (!platform) throw input()
  return platform
}

function readAccount(key: string, record: SavedAccount): Account {
  const { pair, replyContext, ...stored } = record
  const platform = platformFrom(key.split(':')[0])
  const pairs = stored.pairs ?? (pair ? [{ ...pair, ...(replyContext ? { replyContext } : {}) }] : [])
  return { ...stored, platform, pairs }
}

async function accountRows(tx: AsyncTx) {
  const saved: { id: string; value: SavedAccount }[] = []
  let after: string | undefined
  do {
    const page = await tx.scan<SavedAccount>(accountKind, { limit: 100, ...(after ? { after } : {}) })
    saved.push(...page.items)
    after = page.cursor
  } while (after)
  return saved
}

const edition = { name: 'region', label: 'Edition', secret: false }
const fieldsFor = (adapter: ImAdapter) => adapter.platform === 'feishu'
  ? [edition, ...adapter.fields.filter(field => field.name !== 'chatId')] : adapter.fields

function credentialsFrom(adapter: ImAdapter, value: unknown): Record<string, string> {
  const record = { ...object(value) }
  const platform = adapter.platform
  if (platform === 'feishu' && record.domain !== undefined && record.region === undefined) {
    record.region = record.domain
    delete record.domain
  }
  if (platform === 'feishu' && !record.chatId && !['feishu', 'lark'].includes(String(record.region))) throw input()
  if ((platform === 'telegram' || platform === 'discord') && record.token !== undefined && record.botToken === undefined) {
    record.botToken = record.token
    delete record.token
  }
  if (platform === 'qq' && record.appSecret !== undefined && record.clientSecret === undefined) {
    record.clientSecret = record.appSecret
    delete record.appSecret
  }
  const fields = platform === 'feishu' && record.chatId ? adapter.fields : fieldsFor(adapter)
  const names = fields.map(field => field.name)
  if (platform === 'wechat' && record.owner) names.push('owner')
  if (Object.keys(record).length !== names.length) throw input()
  return Object.fromEntries(names.map(name => {
    const fieldValue = record[name]
    if (typeof fieldValue !== 'string' || !fieldValue.trim() || fieldValue.length > 2048 || hasControls(fieldValue)) throw input()
    return [name, fieldValue.trim()]
  }))
}

const operationFields = new Map<string, string[]>([
  ['connect', ['credentials', 'label']], ['pause', []], ['disconnect', []], ['reconnect', []],
  ['pair-start', ['chatType']], ['pair-cancel', []], ['pair-revoke', ['pairId']],
  ['pair-approve', ['proposalId', 'workspaceId', 'mainId']], ['pair-bind', ['pairId', 'workspaceId', 'mainId']],
  ['qr-start', ['label']], ['qr-verify', ['code']], ['qr-cancel', []],
])

export class ImAccounts {
  private readonly adapters: Record<ImPlatform, ImAdapter>
  private readonly accounts = new Map<string, Account>()
  private readonly keys = new Map<string, string>()
  private readonly runtimes = new Map<string, Runtime>()
  private readonly pairGrants = new Map<string, AbortController>()
  private readonly pairing = new Map<string, Pairing>()
  private readonly stopping = new AbortController()
  private readonly now: () => number
  private qr: WechatLogin | undefined
  private readonly qrTasks = new Set<Promise<void>>()
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: ImAccountsOptions) {
    this.now = options.now ?? Date.now
    this.adapters = createAdapters(options)
  }

  async restore(): Promise<void> {
    await this.serialize(async () => {
      const saved = await this.options.storage.transaction(this.options.instanceId, accountRows)
      for (const { id, value } of saved) {
        const account = readAccount(id, value)
        if (this.accounts.has(account.accountId) || this.stopping.signal.aborted) continue
        this.keys.set(account.accountId, id)
        this.accounts.set(account.accountId, account)
        if (!account.removing && !account.paused) this.start(account)
      }
    })
  }

  private byPlatform(platform: ImPlatform) {
    return [...this.accounts.values()].filter(account => account.platform === platform)
  }

  private views() {
    return imPlatforms.flatMap(platform => {
      const views = this.byPlatform(platform).map(account => this.view(platform, account))
      if (!views.length || platform === 'wechat' && this.qr) views.push(this.view(platform))
      return views
    })
  }

  async dispatch(payload: Record<string, unknown>): Promise<unknown> {
    if (this.stopping.signal.aborted) throw unavailable()
    const { operation, instanceId, platform: platformValue, accountId, ...rest } = payload
    if (instanceId !== this.options.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The messaging account belongs to a different Instance.')
    if (operation === 'list') {
      if (platformValue !== undefined || accountId !== undefined || Object.keys(rest).length) throw input()
      return { accounts: this.views() }
    }
    const platform = platformFrom(platformValue)
    const fields = typeof operation === 'string' && operationFields.get(operation)
    if (!fields || Object.keys(rest).some(field => !fields.includes(field))) throw input()
    if (accountId !== undefined) identifier(accountId, 'accountId')
    if (rest.label !== undefined && (typeof rest.label !== 'string' || hasControls(rest.label) || rest.label.length > 80)) throw input()
    const label = typeof rest.label === 'string' ? rest.label.trim() : ''
    return this.serialize(async () => {
      if (this.stopping.signal.aborted) throw unavailable()
      if (operation === 'connect') {
        if (platform === 'wechat' || accountId !== undefined) throw input()
        const account = await this.add(platform, credentialsFrom(this.adapters[platform], rest.credentials), label)
        return this.view(platform, account)
      }
      if (operation === 'qr-start' || operation === 'qr-verify' || operation === 'qr-cancel') {
        if (platform !== 'wechat' || accountId !== undefined) throw input()
        return this.login(operation, label, rest.code)
      }
      const candidates = this.byPlatform(platform)
      if (!accountId && candidates.length > 1) throw input()
      const account = accountId ? this.accounts.get(accountId) : candidates[0]
      if (!account || account.platform !== platform || account.removing && operation !== 'disconnect') throw missing()
      const id = account.accountId
      switch (operation) {
        case 'pause':
        case 'reconnect': {
          const paused = operation === 'pause'
          if (paused || account.paused) await this.update(id, current => ({ ...current, paused }))
          await this.stop(id)
          if (!paused) this.start(this.accounts.get(id)!)
          break
        }
        case 'disconnect': {
          await this.update(id, current => ({ ...current, removing: true }))
          await this.stop(id)
          const latest = this.accounts.get(id)!
          await this.options.vault.ensureRevoked(this.options.instanceId, latest.reference)
          for (const pair of latest.pairs) await this.revokeContext(pair)
          const key = this.keys.get(id)!
          await this.options.storage.transaction(this.options.instanceId, async tx => {
            const current = await tx.get<Account>(accountKind, key)
            if (current?.accountId !== id || !current.removing) throw missing()
            await tx.remove(accountKind, key)
          })
          this.keys.delete(id)
          this.accounts.delete(id)
          break
        }
        case 'pair-start': {
          if (this.runtimes.get(id)?.state !== 'connected') throw unavailable()
          const chatType = rest.chatType ?? 'direct'
          if (chatType !== 'direct' && chatType !== 'group' || platform === 'wechat' && chatType === 'group') throw input()
          if (!account.transport && chatType === 'group') {
            const upgraded = await this.update(id, current => ({ ...current, transport: 'stream' }))
            await this.stop(id)
            this.start(upgraded)
          }
          const code = String(randomInt(0, 100_000_000)).padStart(8, '0')
          const challenge = { proposalId: randomUUID(), code, expiresAt: this.now() + pairingLifetime, chatType } as const
          this.pairing.set(id, challenge)
          return { code, expiresAt: challenge.expiresAt }
        }
        case 'pair-approve': {
          const challenge = this.activePairing(id)
          if (!challenge?.candidate || challenge.proposalId !== rest.proposalId || account.paused) throw expired()
          const pair = { ...challenge.candidate, pairId: challenge.proposalId, ...await this.binding(rest) }
          await this.update(id, current => {
            if (this.now() >= challenge.expiresAt || current.paused || current.removing) throw expired()
            if (current.pairs.some(existing => paired(existing, pair))) throw new CoreError('IM_ALREADY_PAIRED', 'This conversation is already paired.')
            return { ...current, pairs: [...current.pairs, pair] }
          })
          this.pairGrants.set(pair.pairId, new AbortController())
          this.pairing.delete(id)
          break
        }
        case 'pair-cancel':
          this.pairing.delete(id)
          break
        case 'pair-bind':
        case 'pair-revoke': {
          const selected = rest.pairId ?? (operation === 'pair-revoke' && account.pairs.length === 1 ? account.pairs[0]?.pairId : undefined)
          if (!selected) throw input()
          const binding = operation === 'pair-bind' ? await this.binding(rest) : undefined
          const next = randomUUID()
          let removed: Pair | undefined
          await this.update(id, current => {
            removed = current.pairs.find(pair => pair.pairId === selected)
            if (!removed) throw expired()
            const pairs = current.pairs.filter(pair => pair.pairId !== selected)
            if (binding) {
              const { workspaceId: _workspace, mainId: _main, ...identity } = removed
              pairs.push({ ...identity, ...binding, pairId: next })
            }
            return { ...current, pairs }
          })
          this.clearPairGrant(removed!.pairId)
          this.pairing.delete(id)
          if (binding && !account.paused) this.pairGrants.set(next, new AbortController())
          if (!binding) await this.revokeContext(removed!)
          break
        }
        default: throw input()
      }
      return this.view(platform, this.accounts.get(id))
    })
  }

  private async binding(payload: Record<string, unknown>) {
    const value: ImBinding = {}
    for (const key of ['workspaceId', 'mainId'] as const) {
      const field = payload[key]
      if (field === undefined) continue
      identifier(field, key)
      value[key] = field
    }
    if (value.workspaceId || value.mainId) {
      if (!this.options.validateBinding) throw unavailable()
      await this.options.validateBinding(value)
    }
    return value
  }

  private async login(operation: 'qr-start' | 'qr-verify' | 'qr-cancel', label: string, code: unknown) {
    if (operation === 'qr-verify') {
      const qr = this.qr
      if (!qr || qr.state !== 'verify' || this.now() >= qr.expiresAt || typeof code !== 'string' || !/^\d{4,8}$/u.test(code)) throw input()
      qr.submitCode(code)
      return this.view('wechat')
    }
    this.qr?.controller.abort()
    this.qr = undefined
    if (operation === 'qr-cancel') return this.view('wechat')
    const qr = await startWechatLogin(this.options, this.stopping.signal)
    const qrImage = await toDataURL(qr.text, { width: 256, margin: 4, errorCorrectionLevel: 'M' }).catch(() => {
      qr.controller.abort()
      throw unavailable()
    })
    qr.text = ''
    this.qr = qr
    const task = this.runQr(qr, label)
    this.qrTasks.add(task)
    void task.finally(() => this.qrTasks.delete(task))
    return { qrImage, expiresAt: qr.expiresAt }
  }

  isPaired(address: Omit<ImAddress, 'messageId'>): boolean {
    const account = this.accounts.get(address.accountId)
    return !this.stopping.signal.aborted && this.pairGrants.has(address.pairId)
      && account?.platform === address.platform && !account.removing && !account.paused
      && account.pairs.some(pair => pair.pairId === address.pairId && paired(pair, address)
        && pair.workspaceId === address.workspaceId && pair.mainId === address.mainId)
  }

  ownsFeishuChat(appId: string, tenantKey: string, chatId: string, senderId: string, group: boolean) {
    return this.byPlatform('feishu').some(account => account.nativeId === appId && !account.paused && !account.removing
      && account.pairs.some(pair => this.pairGrants.has(pair.pairId) && pair.conversationId === chatId
        && (group ? pair.chatType === 'group' && pair.tenantKey === tenantKey
          : pair.chatType !== 'group' && pair.senderId === senderId && (pair.tenantKey === tenantKey || !account.transport && !pair.tenantKey))))
  }

  statusSummary() {
    return { accounts: this.views().map(({ platform, state, configured, paired }) => ({ platform, state, configured, paired })) }
  }

  async send(address: ImAddress, text: string, key: string, signal: AbortSignal, options: ImSendOptions = {}): Promise<string> {
    const runtime = this.runtimes.get(address.accountId)
    const account = this.accounts.get(address.accountId)
    const pair = account?.pairs.find(pair => pair.pairId === address.pairId)
    const grant = this.pairGrants.get(address.pairId)
    if (!pair || !grant || !this.isPaired(address)) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The messaging conversation is no longer paired.')
    }
    if (!runtime?.connection || runtime.state !== 'connected' || !runtime.activeSignal) throw unavailable()
    if (!text.trim() && !options.attachments?.length || !key || !required(address.messageId)) throw input()
    const connection = runtime.connection
    const active = AbortSignal.any([signal, runtime.activeSignal, grant.signal])
    const until = address.platform === 'wechat' ? pair.replyUntil : address.replyUntil
    if (until !== undefined && this.now() >= until) throw new ImFailure('IM_SEND_REJECTED')
    if (address.platform === 'wechat' && !pair.replyContext) throw unavailable()
    const receipt = await deliver(this.options.storage, this.options.instanceId, address, key, text, options, async progress => {
      if (active.aborted || !this.isPaired(address)) throw new ImFailure('IM_UNAVAILABLE')
      if (!pair.replyContext) return connection.send(address, text, key, active, progress)
      const result = await this.options.vault.withSecret(this.options.instanceId, pair.replyContext, async contextToken => {
        try { return await connection.send({ ...address, contextToken }, text, key, active, progress) }
        catch (error) { return error instanceof CoreError ? error : unavailable() }
      })
      if (result instanceof CoreError) throw result
      return result
    })
    if (options.buttons?.length) {
      await this.options.storage.transaction(this.options.instanceId, async tx => {
        for (const button of options.buttons!) {
          const id = buttonKey(address.accountId, address.senderId, address.pairId, button.data)
          const record: ButtonRecord = { messageId: receipt, ...(address.threadId ? { threadId: address.threadId } : {}) }
          if (!await tx.replace('channel-cursor', id, record)) await tx.insert('channel-cursor', id, record)
        }
      })
    }
    return receipt
  }

  async close(): Promise<void> {
    this.stopping.abort()
    this.qr?.controller.abort()
    this.qr = undefined
    this.pairing.clear()
    for (const pairId of this.pairGrants.keys()) this.clearPairGrant(pairId)
    await this.tail
    await Promise.all([...Array.from(this.runtimes.keys(), id => this.stop(id)), ...this.qrTasks])
  }

  private serialize<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.tail.then(operation)
    this.tail = result.catch(() => {})
    return result
  }

  private clearPairGrant(pairId: string) {
    this.pairGrants.get(pairId)?.abort()
    this.pairGrants.delete(pairId)
  }

  private async revokeContext(pair: Pair) {
    if (pair.replyContext) await this.options.vault.ensureRevoked(this.options.instanceId, pair.replyContext)
  }

  private async add(platform: ImPlatform, credentials: Record<string, string>, label: string) {
    const accountId = randomUUID()
    const reference = await this.options.vault.create(this.options.instanceId, JSON.stringify(credentials))
    const account: Account = { platform, accountId, reference, label, pairs: [],
      ...(credentials.chatId ? {} : { transport: 'stream' }) }
    let key: string = platform
    try {
      await this.options.storage.transaction(this.options.instanceId, async tx => {
        if (await tx.get(accountKind, platform)) key = `${platform}:${accountId}`
        await tx.insert(accountKind, key, account)
      })
    } catch (error) {
      const current = await this.options.storage.transaction(this.options.instanceId, tx => tx.get<Account>(accountKind, key)).catch(() => undefined)
      if (current?.reference !== reference) {
        if (!(error instanceof CoreError && error.code === 'COMMIT_UNKNOWN')) {
          await this.options.vault.ensureRevoked(this.options.instanceId, reference).catch(() => {})
        }
        throw error
      }
    }
    this.keys.set(accountId, key)
    this.accounts.set(accountId, account)
    if (!this.stopping.signal.aborted) this.start(account)
    return account
  }

  private async update(accountId: string, change: (current: Account, tx: AsyncTx) => Account | Promise<Account>) {
    const key = this.keys.get(accountId)
    if (!key) throw missing()
    const account = await this.options.storage.transaction(this.options.instanceId, async tx => {
      const current = await tx.get<SavedAccount>(accountKind, key)
      if (!current || current.accountId !== accountId) throw missing()
      const next = await change(readAccount(key, current), tx)
      await tx.replace(accountKind, key, next)
      return next
    })
    this.accounts.set(accountId, account)
    return account
  }

  private async runQr(qr: WechatLogin, label: string) {
    try {
      const credentials = await qr.finish()
      if (!credentials) return
      await this.serialize(async () => {
        if (this.qr !== qr || qr.controller.signal.aborted || this.stopping.signal.aborted || this.now() >= qr.expiresAt) return
        await this.add('wechat', credentials, label)
        this.qr = undefined
      })
    } catch {
      if (!qr.controller.signal.aborted) qr.state = 'failed'
    }
  }

  private activePairing(id: string): Pairing | undefined {
    const challenge = this.pairing.get(id)
    if (challenge && this.now() < challenge.expiresAt) return challenge
    this.pairing.delete(id)
    return undefined
  }

  private view(platform: ImPlatform, account?: Account) {
    const runtime = account && this.runtimes.get(account.accountId)
    const challenge = account && this.activePairing(account.accountId)
    const qr = platform === 'wechat' && !account ? this.qr : undefined
    const pairs = (account?.pairs ?? []).map(({ replyContext: _ref, contextTime: _time, ...pair }) => ({ ...pair, chatType: pair.chatType ?? 'direct' }))
    return {
      platform, fields: platform === 'wechat' ? [] : fieldsFor(this.adapters[platform]),
      state: account?.removing ? 'remove-pending' : account?.paused ? 'paused'
        : runtime?.loginExpiresAt !== undefined && this.now() >= runtime.loginExpiresAt ? 'login-expired' : runtime?.state ?? 'disconnected',
      configured: Boolean(account), paired: pairs.length > 0, pairs, paused: Boolean(account?.paused),
      ...(account ? { accountId: account.accountId, label: account.label ?? '' } : {}),
      ...(runtime?.error ? { error: runtime.error } : {}),
      ...(runtime?.loginExpiresAt ? { loginExpiresAt: runtime.loginExpiresAt } : {}),
      ...(challenge ? { pairing: { expiresAt: challenge.expiresAt, chatType: challenge.chatType,
        ...(challenge.candidate ? { proposalId: challenge.proposalId, ...challenge.candidate } : {}) } } : {}),
      ...(qr ? { qrState: this.now() >= qr.expiresAt ? 'expired' : qr.state, qrExpiresAt: qr.expiresAt } : {}),
    }
  }

  private start(account: Account) {
    const runtime: Runtime = { controller: new AbortController(), state: 'connecting',
      loginExpiresAt: this.now() + loginLifetime, task: Promise.resolve(), inbound: new Set() }
    for (const pair of account.pairs) this.pairGrants.set(pair.pairId, new AbortController())
    this.runtimes.set(account.accountId, runtime)
    runtime.task = this.run(account, runtime)
  }

  private async stop(accountId: string) {
    this.pairing.delete(accountId)
    for (const pair of this.accounts.get(accountId)?.pairs ?? []) this.clearPairGrant(pair.pairId)
    const runtime = this.runtimes.get(accountId)
    if (!runtime) return
    this.runtimes.delete(accountId)
    runtime.controller.abort()
    await runtime.task
    await Promise.allSettled(runtime.inbound)
  }

  private async run(account: Account, runtime: Runtime) {
    const { platform, accountId } = account
    const signal = AbortSignal.any([runtime.controller.signal, this.stopping.signal])
    let attempt = 0
    while (!signal.aborted) {
      let expires = runtime.loginExpiresAt === undefined ? undefined : AbortSignal.timeout(Math.max(1, runtime.loginExpiresAt - this.now()))
      const connectionLifetime = new AbortController()
      const connectionSignal = AbortSignal.any([signal, connectionLifetime.signal])
      runtime.activeSignal = connectionSignal
      const expire = () => connectionLifetime.abort()
      expires?.addEventListener('abort', expire, { once: true })
      try {
        const result = await this.options.vault.withSecret(this.options.instanceId, account.reference, async raw => {
          try {
            const credentials = credentialsFrom(this.adapters[platform], JSON.parse(raw))
            if (account.transport === 'stream') return platformConnection(platform, credentials, this.options)
            return await this.adapters[platform].connect(credentials, connectionSignal)
          } catch (error) { return error instanceof CoreError ? error : unavailable() }
        })
        if (result instanceof CoreError) throw result
        runtime.connection = result
        const pin = async (nativeId: string) => {
          if (account.nativeId && account.nativeId !== nativeId) throw new ImFailure('IM_AUTH_FAILED')
          if (account.nativeId) return
          account = await this.update(accountId, async (current, tx) => {
            if (current.nativeId && current.nativeId !== nativeId) throw new ImFailure('IM_AUTH_FAILED')
            const accounts = await accountRows(tx)
            if (accounts.some(({ id, value }) => platformFrom(id.split(':')[0]) === platform
              && value.accountId !== accountId && value.nativeId === nativeId)) {
              throw new ImFailure('IM_ACCOUNT_EXISTS')
            }
            return { ...current, nativeId }
          })
        }
        if (result.account) await pin(required(result.account))
        await result.receive({
          ready: async nativeId => {
            if (connectionSignal.aborted) return
            if (nativeId) await pin(required(nativeId))
            if (connectionSignal.aborted) return
            if (!account.nativeId) throw new ImFailure('IM_AUTH_FAILED')
            if (runtime.loginExpiresAt !== undefined && this.now() >= runtime.loginExpiresAt) { connectionLifetime.abort(); return }
            expires?.removeEventListener('abort', expire)
            expires = undefined
            delete runtime.loginExpiresAt
            runtime.state = 'connected'
            delete runtime.error
            attempt = 0
          },
          status: (state, error) => {
            if (connectionSignal.aborted) return
            runtime.state = state
            if (error) runtime.error = error
            if (state === 'attention') {
              expires?.removeEventListener('abort', expire)
              delete runtime.loginExpiresAt
            }
          },
          message: message => {
            if (runtime.state !== 'connected') throw unavailable()
            const pending = this.receive(accountId, message, connectionSignal)
            runtime.inbound.add(pending)
            return pending.finally(() => runtime.inbound.delete(pending))
          },
          cursor: async () => this.accounts.get(accountId)?.cursor,
          checkpoint: async cursor => {
            if (!connectionSignal.aborted && Buffer.byteLength(cursor) <= 65_536) {
              await this.update(accountId, current => ({ ...current, cursor }))
            }
          },
        }, connectionSignal)
        if (!signal.aborted) throw unavailable()
      } catch (error) {
        connectionLifetime.abort()
        if (signal.aborted) return
        if (runtime.loginExpiresAt !== undefined && (this.now() >= runtime.loginExpiresAt || expires?.aborted)) {
          runtime.state = 'login-expired'
          delete runtime.loginExpiresAt
          return
        }
        const code = error instanceof CoreError && ['IM_AUTH_FAILED', 'RESOURCE_UNAVAILABLE', 'CREDENTIAL_USE_FAILED', 'IM_ACCOUNT_EXISTS'].includes(error.code)
          ? error.code === 'IM_ACCOUNT_EXISTS' ? error.code : 'IM_AUTH_FAILED' : 'IM_UNAVAILABLE'
        runtime.error = code
        if (code !== 'IM_UNAVAILABLE') {
          runtime.state = 'attention'
          delete runtime.loginExpiresAt
          return
        }
        runtime.state = 'retrying'
        const backoff = Math.min(1000 * 2 ** Math.min(attempt++, 5), 30_000)
        const remaining = runtime.loginExpiresAt === undefined ? 300_000 : Math.max(1, runtime.loginExpiresAt - this.now())
        const retryAfter = error instanceof ImFailure ? error.retryAfterMs ?? 0 : 0
        await pause(Math.min(Math.max(backoff, retryAfter), remaining), signal).catch(() => {})
      } finally {
        expires?.removeEventListener('abort', expire)
        connectionLifetime.abort()
        runtime.connection?.stop?.()
        delete runtime.connection
        delete runtime.activeSignal
      }
    }
  }

  private async receive(accountId: string, message: NativeImMessage, signal: AbortSignal) {
    const account = this.accounts.get(accountId)
    if (signal.aborted || this.stopping.signal.aborted || !account || account.removing || account.paused) return
    const { platform } = account
    const match = /^(?:@\S+\s+)?pair\s+(\d{8})$/iu.exec(message.text.trim())
    if (match) {
      const challenge = this.activePairing(accountId)
      if (!message.actionId && message.addressing !== 'ambient' && challenge && !challenge.candidate
        && (message.chatType ?? 'direct') === challenge.chatType && match[1] === challenge.code) {
        challenge.code = ''
        challenge.candidate = { senderId: message.senderId, conversationId: message.conversationId, chatType: challenge.chatType,
          ...(message.tenantKey ? { tenantKey: message.tenantKey } : {}) }
      }
      return
    }
    const { contextToken, contextTime, ...incoming } = message
    if (message.actionId && platform === 'feishu') {
      const original = account.pairs.find(pair => pair.conversationId === message.conversationId && pair.tenantKey === message.tenantKey)
      if (original?.chatType) incoming.chatType = original.chatType
    }
    const pair = account.pairs.find(candidate => paired(candidate, incoming))
    if (!pair) return
    if (message.actionId) {
      // Some callbacks omit the original thread, so recover it only from a button issued to this sender and binding.
      const key = buttonKey(accountId, incoming.senderId, pair.pairId, incoming.text)
      const card = await this.options.storage.transaction(this.options.instanceId, tx => tx.get<ButtonRecord>('channel-cursor', key))
      if (!card || platform !== 'wecom' && card.messageId !== message.messageId
        || incoming.threadId && incoming.threadId !== card.threadId) return
      if (card.threadId) incoming.threadId = card.threadId
    }
    const address = { platform, accountId, pairId: pair.pairId, ...incoming,
      ...(pair.workspaceId ? { workspaceId: pair.workspaceId } : {}), ...(pair.mainId ? { mainId: pair.mainId } : {}) }
    if (!this.isPaired(address)) return
    if (contextToken && contextToken.length <= 4096 && !hasControls(contextToken)) {
      await this.rememberReplyContext(pair, address, contextToken, contextTime)
    }
    if (!signal.aborted && this.isPaired(address)) await this.options.onMessage(address)
  }

  private async rememberReplyContext(pair: Pair, address: ImAddress, token: string, contextTime?: number) {
    if (contextTime && pair.contextTime && contextTime <= pair.contextTime) return
    const { accountId } = address
    const { instanceId, vault } = this.options
    const same = pair.replyContext && await vault.withSecret(instanceId, pair.replyContext, async current => current === token).catch(() => false)
    const reference = same ? pair.replyContext! : await vault.create(instanceId, token)
    try {
      await this.update(accountId, current => {
        if (!this.isPaired(address)) throw unavailable()
        const active = current.pairs.find(item => item.pairId === pair.pairId)
        if (!active || active.replyContext !== pair.replyContext) throw unavailable()
        active.replyContext = reference
        if (contextTime) active.contextTime = contextTime
        const sentAt = contextTime && contextTime < 1e12 ? contextTime * 1000 : contextTime
        active.replyUntil = Math.min(sentAt ?? this.now(), this.now()) + 24 * 60 * 60_000
        return current
      })
    } catch (error) {
      if (!same && !(error instanceof CoreError && error.code === 'COMMIT_UNKNOWN')) {
        await vault.ensureRevoked(instanceId, reference).catch(() => {})
      }
      throw error
    }
    if (!same) await this.revokeContext(pair)
  }
}
