// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.
import { createHash, randomUUID } from 'node:crypto'
import type { BrowserWork } from '../browser-resources.js'
import { canonicalJson, commandTransaction } from '../commands.js'
import type { NativeTool } from '../native-sessions.js'
import { CoreError } from '../model.js'
import { sanitizeSecrets } from '../sanitize.js'
import type { AsyncTx } from '../storage.js'
import type { ProductConnectorHostOptions } from './index.js'
import type { MailSession } from './mail-session.js'
import { allAddressesAllowed, nativeMailTools, parseAddresses, resolveAttachments, saveAttachments, type MailTool } from './mail-tools.js'
import { inputId, strictFields, textValue, type MailboxAccount } from './protocol.js'
import type { ConnectorServices } from './services.js'

export interface MailAuthority {
  accounts(tx: AsyncTx): Promise<MailboxAccount[]>
  use<T>(account: MailboxAccount, signal: AbortSignal, consume: (session: MailSession) => Promise<T>): Promise<T>
}
interface Fields { to: string; cc: string; bcc: string; subject: string; body: string }
interface Request extends Fields {
  id: string
  work: BrowserWork
  account: string
  revision: number
  from: string
  scope: string
  attachments: string[]
  attachmentDetails: { name: string; size: number; digest: string }[]
  replyTo?: string
  askedAt: number
}
export interface Rule { id: string; account: string; scope: string; revision: number; allowedRecipients: string[]; direct: boolean }
interface State { pending: Request[]; rules: Rule[] }
const kind = 'product-connectors-state'
const key = 'mail-work'
const approvalLifetime = 5 * 60_000
const hash = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const invalid = () => new CoreError('INVALID_INPUT', 'Check the message, addresses and attachments.')
const stale = () => new CoreError('MAILBOX_MESSAGE_STALE', 'This mail request is no longer current.')
const denied = () => new CoreError('GRANT_DENIED', 'The work no longer has mailbox access.')
const uncertain = () => new CoreError('MAILBOX_REPLY_UNKNOWN', 'Check Sent mail before starting another delivery.')
const readOnly = (tool: string) => tool === 'mail_search' || tool === 'mail_read'
const empty = (): State => ({ pending: [], rules: [] })
const read = async (tx: AsyncTx) => await tx.get<State>(kind, key) ?? empty()
async function save(tx: AsyncTx, state: State) {
  if (!await tx.replace(kind, key, state)) await tx.insert(kind, key, state)
}

function fields(value: Record<string, unknown>): Fields {
  const addresses = (raw: unknown, optional = false) => {
    const text = textValue(raw ?? '', 'recipients', 2048, optional)
    const list = parseAddresses(text)
    if ((!optional && !list.length) || list.length !== text.split(/[,;]+/u).filter(s => s.trim()).length
      || list.some(address => !/^[^<>,;\s@]+@[^<>,;\s@]+\.[^<>,;\s@]+$/u.test(address))) throw invalid()
    return list.join(', ')
  }
  return { to: addresses(value.to), cc: addresses(value.cc, true), bcc: addresses(value.bcc, true),
    subject: textValue(value.subject, 'subject', 1024), body: textValue(value.body, 'message body', 32 * 1024, false, true) }
}

const direct = (rule: Rule | undefined, message: Fields) => rule && (rule.direct ||
  allAddressesAllowed(message.to, message.cc, message.bcc, rule.allowedRecipients))
const findRule = (state: State, request: Request) => state.rules.find(r => r.account === request.account && r.scope === request.scope)
function updateRule(state: State, request: Request, mode: unknown) {
  const rule = findRule(state, request) ?? { account: request.account, scope: request.scope, revision: 0,
    id: randomUUID(), allowedRecipients: [], direct: false }
  const recipients = parseAddresses([request.to, request.cc, request.bcc].join(', '))
  rule.revision++
  rule.direct = mode === 'no-draft'
  if (mode === 'allow-recipient') rule.allowedRecipients = [...new Set([...rule.allowedRecipients, ...recipients])]
  if (mode === 'require-approval') rule.allowedRecipients = rule.allowedRecipients.filter(item => !recipients.includes(item))
  state.rules = state.rules.filter(r => r.id !== rule.id)
  if (rule.direct || rule.allowedRecipients.length) state.rules.push(rule)
}

function validate(tool: MailTool, args: Record<string, unknown>, account: MailboxAccount) {
  const uid = tool === 'mail_send' ? args.reply_to : args.uid
  if (uid !== undefined || tool === 'mail_read' || tool === 'mail_update') {
    const pattern = account.auth === 'google' ? /^[a-zA-Z0-9_-]{1,128}$/u : /^\d{1,20}:[1-9]\d{0,9}$/u
    if (typeof uid !== 'string' || !pattern.test(uid)) throw invalid()
  }
  if (args.limit !== undefined && (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50)) throw invalid()
  for (const name of ['folder', 'move', 'from', 'to', 'subject', 'text', 'since', 'before', 'cursor']) {
    if (args[name] !== undefined) textValue(args[name], name, 2048)
  }
  for (const name of ['seen', 'flagged', 'save_attachments', 'thread', 'unread']) {
    if (args[name] !== undefined && typeof args[name] !== 'boolean') throw invalid()
  }
  if (tool === 'mail_update' && args.seen === undefined && args.flagged === undefined && args.move === undefined) throw invalid()
}

function namesOf(value: unknown) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 10 || new Set(value).size !== value.length) throw invalid()
  return value.map(name => textValue(name, 'attachment name', 254))
}
const describe = ({ filename, content }: { filename: string; content: Buffer }) => ({
  name: filename, size: content.length, digest: createHash('sha256').update(content).digest('hex'),
})

export class WorkerMail {
  private readonly waiting = new Map<string, (result: string) => void>()
  private readonly shutdown = new AbortController()
  constructor(private readonly host: ProductConnectorHostOptions, private readonly services: ConnectorServices,
    private readonly mail: MailAuthority) {}

  close() { this.shutdown.abort() }

  private transaction<T>(operation: (tx: AsyncTx) => Promise<T>) {
    return commandTransaction(this.host.storage, this.host.instanceId, operation)
  }

  async invalidateIn(tx: AsyncTx, id: string | null, broaden = true) {
    if (broaden) await this.services.invalidateIn(tx, 'mail')
    if (!id) return
    const state = await read(tx)
    state.pending = state.pending.filter(entry => entry.account !== id)
    state.rules = state.rules.filter(rule => rule.account !== id)
    await save(tx, state)
  }

  async rules(account: string) {
    return this.transaction(async tx => (await read(tx)).rules.filter(rule => rule.account === account))
  }

  async revoke(account: string, expected: number, id: string, recipient: unknown) {
    return this.transaction(async tx => {
      const state = await read(tx)
      const rule = state.rules.find(row => row.account === account && row.id === id)
      if (!rule || rule.revision !== expected) throw stale()
      if (recipient === undefined) rule.direct = false
      else rule.allowedRecipients = rule.allowedRecipients.filter(address => address !== recipient)
      rule.revision++
      if (!rule.direct && !rule.allowedRecipients.length) state.rules = state.rules.filter(row => row.id !== id)
      await save(tx, state)
      return { removed: true }
    })
  }

  private directory(work: BrowserWork, permission: 'read' | 'write') {
    const environment = this.host.environments?.find(entry => entry.config.id === work.environmentId)
    if (!environment || environment.kind !== 'local' || environment.config.instanceId !== work.instanceId
      || !environment.config.permissions.includes(permission)) throw denied()
    return environment.config.root
  }

  private async check(tx: AsyncTx, work: BrowserWork, account: string, revision: number, write: boolean) {
    this.shutdown.signal.throwIfAborted()
    await this.services.authorizeIn(tx, work, 'mail', write ? 'write' : 'read')
    const live = (await this.mail.accounts(tx)).find(row => row.id === account && row.revision === revision)
    if (!live) throw stale()
    return live
  }

  async tools(scope: () => Promise<BrowserWork>): Promise<NativeTool[]> {
    const work = await scope()
    const accounts = await this.transaction(async tx => {
      await this.services.authorizeIn(tx, work, 'mail', 'read')
      return this.mail.accounts(tx)
    }).catch(() => [])
    if (!accounts.length) return []
    const writable = await this.services.authorize(work, 'mail', 'write').then(() => true, () => false)
    return nativeMailTools(async (name, input, signal) => {
      signal.throwIfAborted()
      const current = await scope()
      if (canonicalJson(work) !== canonicalJson(current)) throw stale()
      await this.services.authorize(current, 'mail', readOnly(name) ? 'read' : 'write')
      const ref = String(input.account ?? '').toLowerCase()
      const account = ref ? accounts.find(item => item.id === ref || item.email.toLowerCase() === ref) : accounts.length === 1 ? accounts[0] : undefined
      if (!account) return 'Name the account: ' + accounts.map(item => item.email).join(', ')
      validate(name, input, account)
      if (name === 'mail_send') return this.request(work, account, input, signal)
      return this.mail.use(account, signal, async session => {
        const authorize = async () => {
          signal.throwIfAborted()
          await this.services.authorize(await scope(), 'mail', readOnly(name) ? 'read' : 'write')
        }
        await authorize()
        if (name === 'mail_draft') {
          const { body: text, ...draft } = fields(input)
          await session.draft({ ...draft, text })
          return 'Draft saved. It was not sent.'
        }
        if (name === 'mail_update') {
          await session.update(input)
          return 'Done.'
        }
        if (name === 'mail_search') {
          const result = await session.search(input)
          await authorize()
          return sanitizeSecrets(JSON.stringify(result))
        }
        const { messages } = await session.read({ uid: String(input.uid), thread: input.thread === true,
          ...(input.folder ? { folder: String(input.folder) } : {}) })
        await authorize()
        const saved = input.save_attachments ? await saveAttachments(session, messages, this.directory(work, 'write'), signal, authorize) : []
        const body = messages.map(message => [
          'From: ' + message.from + '\nTo: ' + message.to + '\nSubject: ' + message.subject,
          message.attachments?.length ? 'Attachments: ' + message.attachments.map(a => a.filename + ' (' + a.size + ' bytes)').join(', ') : '',
          message.text,
        ].filter(Boolean).join('\n')).join('\n\n---\n\n')
        return sanitizeSecrets((saved.length ? 'Saved attachments: ' + saved.join(', ') + '\n' : '') + body.slice(0, 64 * 1024))
      })
    }).filter(tool => writable || readOnly(tool.name))
  }

  private async request(work: BrowserWork, account: MailboxAccount, args: Record<string, unknown>, signal: AbortSignal) {
    const fieldsToSend = fields(args)
    const names = namesOf(args.attachments)
    const files = await resolveAttachments(names.length ? this.directory(work, 'read') : undefined, names, signal).catch(() => { throw invalid() })
    let replyTo: string | undefined
    if (args.reply_to) {
      replyTo = await this.mail.use(account, signal, async session => {
        await this.services.authorize(work, 'mail', 'read')
        return (await session.read({ uid: String(args.reply_to), ...(args.folder ? { folder: String(args.folder) } : {}) })).messages[0]?.messageId
      })
      if (!replyTo || !/^<[^<>\s]+@[^<>\s]+>$/u.test(replyTo)) throw stale()
    }
    const id = 'mail-' + hash([work, account.id, account.revision, fieldsToSend, files.map(describe), replyTo ?? null])
    const result = await this.transaction(async tx => {
      await this.check(tx, work, account.id, account.revision, true)
      const prior = await tx.get<{ status: string }>('product-mailbox-reply', id)
      if (prior) return prior.status
      const state = await read(tx)
      state.pending = state.pending.filter(item => item.askedAt + approvalLifetime > Date.now())
      if (state.pending.some(item => item.id === id)) return 'pending'
      if (state.pending.length >= 20) throw new CoreError('MAILBOX_LIMIT', 'Finish another mail request first.')
      const scope = await this.services.scopeIn(tx, work)
      const entry: Request = { id, ...fieldsToSend, from: account.email, account: account.id, revision: account.revision, work,
        scope: canonicalJson(scope), askedAt: Date.now(), attachments: names, attachmentDetails: files.map(describe), ...(replyTo ? { replyTo } : {}) }
      state.pending.push(entry)
      await save(tx, state)
      return !names.length && direct(findRule(state, entry), entry) ? 'direct' : 'pending'
    })
    if (result === 'direct') return (await this.answer(id, 'auto', undefined, undefined, signal)).status
    if (result !== 'pending') return result
    if (this.waiting.has(id)) return 'A copy of this message is waiting for confirmation in Main.'
    const active = AbortSignal.any([signal, this.shutdown.signal, AbortSignal.timeout(approvalLifetime)])
    return new Promise<string>(resolve => {
      const finish = (status: string) => {
        this.waiting.delete(id)
        active.removeEventListener('abort', stop)
        resolve(status)
      }
      const stop = () => {
        finish('Delivery has not been confirmed. Check Sent mail before retrying.')
        if (!this.shutdown.signal.aborted) void this.answer(id, 'discard', undefined, undefined).catch(() => {})
      }
      this.waiting.set(id, finish)
      active.addEventListener('abort', stop, { once: true })
      if (active.aborted) stop()
    })
  }

  async pending(ids: unknown) {
    if (!Array.isArray(ids) || ids.length > 100 || !ids.length) throw invalid()
    const workIds = new Set(ids.map(id => inputId(id, 'workItemId')))
    return this.transaction(async tx => {
      const state = await read(tx)
      const items = []
      for (const row of state.pending) {
        if (row.askedAt + approvalLifetime <= Date.now() || !workIds.has(row.work.workItemId)) continue
        try { await this.check(tx, row.work, row.account, row.revision, true) }
        catch { continue }
        const { id, from, to, cc, bcc, subject, body, attachmentDetails } = row
        items.push({ id, from, to, cc, bcc, subject, body, workItemId: row.work.workItemId,
          attachmentDetails: attachmentDetails.map(({ name, size }) => ({ name, size })) })
      }
      return { items }
    })
  }

  async answer(id: string, choice: 'auto' | 'confirm' | 'discard', value: unknown, mode: unknown, signal = this.shutdown.signal) {
    const original = await this.transaction(async tx => {
      const state = await read(tx)
      const request = state.pending.find(item => item.id === id)
      if (!request) throw stale()
      if (choice === 'discard') {
        state.pending = state.pending.filter(item => item.id !== id)
        await save(tx, state)
        return null
      }
      if (request.askedAt + approvalLifetime <= Date.now()) throw stale()
      const account = await this.check(tx, request.work, request.account, request.revision, true)
      if (choice === 'auto' && !direct(findRule(state, request), request)) throw denied()
      return { request, account, ruleVersion: hash(findRule(state, request) ?? null) }
    })
    if (!original) {
      this.waiting.get(id)?.('The user discarded this email. Nothing was sent.')
      return { status: 'discarded' }
    }
    const { request, account } = original
    const edited = choice === 'auto' ? request : strictFields(value, ['from', 'subject', 'to', 'cc', 'bcc', 'body', 'attachments'])
    if (edited.from !== request.from || choice !== 'auto' && !['no-draft', 'allow-recipient', 'require-approval'].includes(String(mode))) throw invalid()
    const snapshot = { ...request, ...fields(edited as Record<string, unknown>), attachments: namesOf(edited.attachments) }
    if (snapshot.attachments.some(name => !request.attachments.includes(name))) throw stale()
    const attachments = await resolveAttachments(snapshot.attachments.length ? this.directory(request.work, 'read') : undefined,
      snapshot.attachments, signal).catch(() => { throw invalid() })
    for (const attachment of attachments) {
      const expected = request.attachmentDetails.find(item => item.name === attachment.filename)
      if (!expected || expected.digest !== describe(attachment).digest) throw stale()
    }
    const fingerprint = hash([snapshot.to, snapshot.cc, snapshot.bcc, snapshot.subject, snapshot.body, attachments.map(describe)])
    let committed = false
    try {
      await this.mail.use(account, signal, async session => {
        const receipt = { accountId: account.id, revision: account.revision, fingerprint, createdAt: Date.now(), status: 'unknown' }
        await this.transaction(async tx => {
          await this.check(tx, request.work, request.account, request.revision, true)
          const state = await read(tx)
          if (!state.pending.some(row => row.id === id && row.askedAt === request.askedAt && row.askedAt + approvalLifetime > Date.now())
            || await tx.get('product-mailbox-reply', id)) throw stale()
          if (choice === 'auto' && !direct(findRule(state, snapshot), snapshot)) throw denied()
          signal.throwIfAborted()
          state.pending = state.pending.filter(row => row.id !== id)
          await save(tx, state)
          await tx.insert('product-mailbox-reply', id, receipt)
        })
        committed = true
        const check = () => { signal.throwIfAborted(); this.shutdown.signal.throwIfAborted() }
        check()
        await session.send({ to: snapshot.to, cc: snapshot.cc, bcc: snapshot.bcc, subject: snapshot.subject,
          text: snapshot.body, attachments, ...(snapshot.replyTo ? { inReplyTo: snapshot.replyTo } : {}),
          messageId: '<' + id + '@' + account.email.split('@')[1] + '>' }, { assertBeforeDispatch: check })
        await this.transaction(async tx => {
          if (!await tx.replace('product-mailbox-reply', id, { ...receipt, status: 'sent', settledAt: Date.now() })) throw uncertain()
          if (choice === 'auto') return
          const state = await read(tx)
          if (hash(findRule(state, request) ?? null) !== original.ruleVersion) return
          try { await this.check(tx, request.work, request.account, request.revision, true) }
          catch { return }
          updateRule(state, snapshot, mode)
          await save(tx, state)
        })
      })
      this.waiting.get(id)?.('Sent from ' + account.email + '.')
      return { status: 'sent' }
    } catch (error) {
      if (!committed) throw error
      this.waiting.get(id)?.('Delivery is unknown. Check Sent mail before trying again.')
      throw uncertain()
    }
  }
}
