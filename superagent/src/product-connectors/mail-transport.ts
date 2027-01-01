import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import type { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { connectGmail, connectImap, type MailSession } from './mail-session.js'
import { googleSignIn } from './mail-google.js'
import { CoreError } from '../model.js'
import type { MailboxAccount } from './protocol.js'

export interface ReceivedMail {
  from: string
  replyTo: string
  subject: string
  receivedAt: string | null
  preview: string
  messageId: string
}

export interface MailReply {
  to: string
  subject: string
  text: string
  inReplyTo: string
  messageId: string
}

export interface MailboxTransport {
  use?<T>(account: MailboxAccount, password: string, signal: AbortSignal, consume: (session: MailSession) => Promise<T>): Promise<T>
  disconnect?(id: string): Promise<void>
  close?(): Promise<void>
  read(account: MailboxAccount, password: string, signal: AbortSignal): Promise<ReceivedMail[]>
  verify(account: MailboxAccount, password: string, signal: AbortSignal): Promise<void>
  reply(account: MailboxAccount, password: string, message: MailReply, signal: AbortSignal): Promise<void>
}

const blocked = new BlockList()
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) {
  blocked.addSubnet(address, prefix, 'ipv4')
}
blocked.addSubnet('2001:db8::', 32, 'ipv6')
blocked.addSubnet('2002::', 16, 'ipv6')
const globalIpv6 = new BlockList()
globalIpv6.addSubnet('2000::', 3, 'ipv6')

async function mailAddress(host: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const results = await lookup(host, { all: true })
  signal.throwIfAborted()
  if (!results.length || results.some(({ address }) => {
    const type = isIP(address)
    if (type === 4) return blocked.check(address, 'ipv4')
    return type !== 6 || !globalIpv6.check(address, 'ipv6') || blocked.check(address, 'ipv6')
  })) throw new CoreError('MAILBOX_HOST_DENIED', 'Use a public mail server hostname.')
  return (results.find(entry => entry.family === 4) ?? results[0]!).address
}

const previewBytes = 16 * 1024
const messageLimit = 20
async function inbox(client: ImapFlow) {
  const lock = await client.getMailboxLock('INBOX', { readOnly: true })
  try {
    const count = client.mailbox && client.mailbox.exists
    if (!count) return []
    const range = `${Math.max(1, count - messageLimit + 1)}:${count}`
    const messages = await client.fetchAll(range, { envelope: true, internalDate: true,
      source: { start: 0, maxLength: previewBytes } })
    return Promise.all(messages.slice(-messageLimit).reverse().map(async message => {
      const envelope = message.envelope
      const parsed = message.source && message.source.length <= previewBytes
        ? await simpleParser(message.source, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true }).catch(() => null)
        : null
      const from = envelope?.from?.length === 1 ? envelope.from[0]?.address ?? '' : ''
      const replyTo = envelope?.replyTo?.length === 1 ? envelope.replyTo[0]?.address ?? '' : envelope?.replyTo?.length ? '' : from
      const date = message.internalDate ? new Date(message.internalDate) : null
      return { from, replyTo, messageId: envelope?.messageId ?? '',
        subject: envelope?.subject ?? '',
        receivedAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null,
        preview: parsed?.text ?? '' }
    }))
  } finally {
    lock.release()
  }
}

export function mailError(error: unknown) {
  if (error instanceof CoreError && error.code === 'MAILBOX_HOST_DENIED') return error
  if (error instanceof Error && error.message === 'MAILBOX_IMAP_FAILED') {
    return new CoreError('MAILBOX_IMAP_FAILED', 'IMAP failed. Check the incoming server and app password.')
  }
  if (error instanceof Error && error.message === 'MAILBOX_SMTP_FAILED') {
    return new CoreError('MAILBOX_SMTP_FAILED', 'SMTP failed. Check the outgoing server and app password.')
  }
  return new CoreError('MAILBOX_CONNECTION_FAILED', 'Check the mail server settings and credentials.')
}

// A separate session per account and Host keeps QQ logins alive without sharing them across profiles.
export function createMailboxTransport(google: ReturnType<typeof googleSignIn>, fetcher: typeof fetch,
  rotate: (account: MailboxAccount, old: string, next: string) => Promise<void>): MailboxTransport {
  const sessions = new Map<string, { revision: number; session: MailSession; controller: AbortController }>()
  const disconnect = async (id: string) => {
    const old = sessions.get(id)
    if (!old) return
    sessions.delete(id)
    old.controller.abort()
    await old.session.close().catch(() => {})
  }

  async function open(account: MailboxAccount, password: string, signal: AbortSignal, controller: AbortController) {
    if (account.auth === 'google') {
      let grant = JSON.parse(password) as { access: string; refresh: string }
      const refresh = async () => {
        const renewed = await google.refresh(grant, account.email)
        controller.signal.throwIfAborted()
        await rotate(account, JSON.stringify(grant), JSON.stringify(renewed))
        grant = renewed
        return true
      }
      return connectGmail({ address: account.email }, { token: () => grant.access, fetch: fetcher, signal: controller.signal, refresh })
    }
    const [incoming, outgoing] = await Promise.all([mailAddress(account.incoming.host, signal), mailAddress(account.outgoing.host, signal)])
    signal.throwIfAborted()
    return connectImap({ address: account.email, username: account.username,
      imap: { host: incoming, port: account.incoming.port, servername: account.incoming.host, secure: true },
      smtp: { host: outgoing, port: account.outgoing.port, servername: account.outgoing.host,
        secure: account.outgoing.security === 'tls', starttls: account.outgoing.security === 'starttls' } },
    { password, signal: controller.signal, inbox, onGone: () => {
      if (sessions.get(account.id)?.controller === controller) sessions.delete(account.id)
    } })
  }

  async function use<T>(account: MailboxAccount, password: string, signal: AbortSignal, consume: (session: MailSession) => Promise<T>) {
    signal.throwIfAborted()
    let entry = sessions.get(account.id)
    if (entry && (entry.revision !== account.revision || !entry.session.usable)) {
      await disconnect(account.id)
      entry = undefined
    }
    const controller = entry?.controller ?? new AbortController()
    const abort = () => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      if (!entry) {
        const session = await open(account, password, signal, controller)
        entry = { controller, session, revision: account.revision }
        sessions.set(account.id, entry)
      }
      signal.throwIfAborted()
      if (!entry.session.usable) throw new Error('The mail connection was closed.')
      return await consume(entry.session)
    } catch (error) {
      controller.abort()
      if (sessions.get(account.id)?.controller === controller) await disconnect(account.id)
      throw error
    } finally { signal.removeEventListener('abort', abort) }
  }

  return {
    use, disconnect,
    async close() { await Promise.all(Array.from(sessions.keys(), disconnect)) },
    async verify(account, password, signal) {
      await use(account, password, signal, async session => { await session.verify?.() })
    },
    async read(account, password, signal) {
      return use(account, password, signal, async session => {
        if (session.inbox) return session.inbox()
        const page = await session.search({ folder: 'INBOX', limit: messageLimit })
        const result: ReceivedMail[] = []
        for (const item of page.rows) {
          const [message] = (await session.read({ uid: item.uid })).messages
          if (!message) continue
          const from = message.from.match(/<([^<>]+)>$/u)?.[1] ?? message.from
          const replyTo = message.replyTo?.match(/<([^<>]+)>$/u)?.[1] || message.replyTo || from
          result.push({ from, replyTo, messageId: message.messageId, subject: message.subject, receivedAt: item.date,
            preview: message.text.slice(0, 500) })
        }
        return result
      })
    },
    async reply(account, password, message, signal) {
      await use(account, password, signal, async session => { await session.send(message) })
    },
  }
}
