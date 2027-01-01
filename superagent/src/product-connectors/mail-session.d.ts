import type { ImapFlow } from 'imapflow'
import type { ReceivedMail } from './mail-transport.js'

export interface MailFields {
  to: string
  cc?: string
  bcc?: string
  subject: string
  text: string
  inReplyTo?: string
  messageId?: string
  attachments?: { filename: string; content: Buffer }[]
}

interface MessageSummary {
  uid: string
  folder: string
  from: string
  to: string
  date: string
  subject: string
  seen: boolean
  flagged: boolean
}

export interface MailSession {
  readonly kind: 'imap' | 'gmail'
  readonly usable: boolean
  close(): Promise<void>
  verify?(): Promise<void>
  inbox?(): Promise<ReceivedMail[]>
  search(request: Record<string, unknown>): Promise<{ rows: MessageSummary[]; cursor?: string }>
  read(request: { uid: string; folder?: string; thread?: boolean }): Promise<{ messages: {
    uid: string; folder: string; messageId: string; text: string; subject: string; from: string; to: string; replyTo?: string
    attachments: { filename: string; size: number }[]
  }[] }>
  attachment(request: { uid: string; folder: string; index: number }): Promise<Buffer>
  update(request: Record<string, unknown>): Promise<void>
  draft(fields: MailFields): Promise<unknown>
  send(fields: MailFields, options?: { assertBeforeDispatch: () => void }): Promise<{ messageId: string }>
}

type Endpoint = { host: string; port: number; servername: string; secure: boolean; starttls?: boolean }
export function connectImap(account: { address: string; username: string; imap: Endpoint; smtp: Endpoint },
  deps: { password: string; signal: AbortSignal; onGone: () => void; inbox: (client: ImapFlow) => Promise<ReceivedMail[]> }): Promise<MailSession>
export function connectGmail(account: { address: string }, deps: { token: () => string; signal: AbortSignal;
  refresh: () => Promise<boolean>; fetch: typeof fetch }): MailSession
