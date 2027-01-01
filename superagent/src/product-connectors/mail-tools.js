// Adapted from DS Bot v0.4.14 (Apache-2.0), ds-bot/src/host/connectors/mail/index.js.
import { basename, join, resolve, sep } from 'node:path'
import { constants as fsConstants, realpathSync, statSync } from 'node:fs'
import { open as openFile, unlink } from 'node:fs/promises'
import { protectedPath } from '../path-safety.js'

export function parseAddresses(raw) {
  const out = []
  for (const part of String(raw ?? '').split(/[,;]+/)) {
    const text = part.trim()
    if (text === '') continue
    const angle = text.match(/<([^<>\s@]+@[^<>\s@]+)>/i)
    const addr = (angle ? angle[1] : text).trim().toLowerCase()
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) && !out.includes(addr)) out.push(addr)
  }
  return out
}

export function allAddressesAllowed(to, cc, bcc, allowed) {
  const set = new Set((Array.isArray(allowed) ? allowed : []).map(a => String(a).toLowerCase()))
  if (set.size === 0) return false
  const parts = [to, cc, bcc].flatMap(raw => String(raw ?? '').split(/[,;]+/)).map(s => s.trim()).filter(Boolean)
  if (parts.length === 0) return false
  for (const part of parts) {
    const angle = part.match(/<([^<>\s@]+@[^<>\s@]+)>/i)
    const addr = (angle ? angle[1] : part).trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) || !set.has(addr)) return false
  }
  return true
}

const insideRoot = (root, inside) => {
  const prefix = root.endsWith(sep) ? root : root + sep
  return inside !== root && inside.startsWith(prefix)
}

export const resolveAttachments = async (dir, names, signal) => {
  const out = []
  let total = 0
  for (const name of names ?? []) {
    signal.throwIfAborted()
    if (!name || name !== basename(name) || /[\\/:\p{Cc}]/u.test(name) || protectedPath(name)) throw new Error('Invalid attachment name')
    if (dir === undefined) throw new Error(`Attachment ${name} is outside the working folder`)
    const root = realpathSync(dir)
    const inside = realpathSync(resolve(root, name))
    if (inside !== resolve(root, name) || !insideRoot(root, inside)) throw new Error(`Attachment ${name} is outside the working folder`)
    if (!statSync(inside).isFile()) throw new Error(`Attachment ${name} must be a regular file`)
    // O_NONBLOCK prevents opening a FIFO/named pipe from hanging; O_NOFOLLOW blocks a symlink swap after realpathSync.
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
    const handle = await openFile(inside, flags)
    try {
      const info = await handle.stat()
      total += info.size
      if (total > 8 * 1024 * 1024 || info.nlink !== 1 || !info.isFile()) throw new Error(`Attachment ${name} must be a regular file`)
      out.push({ filename: name, content: await handle.readFile({ signal }) })
    } finally {
      await handle.close().catch(() => {})
    }
  }
  return out
}

export async function saveAttachments(session, messages, dir, signal, authorize) {
  const saved = []
  const root = realpathSync(dir)
  let total = 0
  for (const message of messages) {
    for (const [index, attachment] of message.attachments.entries()) {
      const name = basename(String(attachment.filename ?? '')).replace(/[\p{Cc}\\/:*?"<>|]/gu, '_').replace(/^\.+/, '').trim() || 'attachment'
      if (protectedPath(name) || /^(?:con|prn|aux|nul|(?:com|lpt)\d+)(?:\.|$)/iu.test(name)) throw new Error('Invalid attachment name')
      total += attachment.size
      if (!Number.isSafeInteger(total) || total > 8 * 1024 * 1024 || saved.length >= 20) throw new Error('Attachment limit exceeded')
      await authorize()
      const data = await session.attachment({ uid: message.uid, folder: message.folder, index })
      if (data.length !== attachment.size) throw new Error('Incomplete download')
      await authorize()
      signal.throwIfAborted()
      for (let n = 0; ; n++) {
        if (n > 100 || realpathSync(dir) !== root) throw new Error('Attachment destination unavailable')
        const selected = n ? n + '-' + name : name
        const target = join(root, selected)
        let handle
        try { handle = await openFile(target, 'wx', 0o600) }
        catch (error) { if (error.code === 'EEXIST') continue; throw error }
        try {
          await handle.writeFile(data, { signal })
          await handle.close()
          saved.push(selected)
          break
        } catch (error) {
          await handle.close().catch(() => {})
          await unlink(target).catch(() => {})
          throw error
        }
      }
    }
  }
  return saved
}

export function nativeMailTools(invoke) {
  return [
    {
      name: 'mail_search',
      description: 'Search mail in a connected mailbox. Returns matching messages with uid, from, to, subject, and date.',
      parameters: {
        account: { type: 'string', description: 'Account address; needed only when more than one is added' },
        from: { type: 'string' }, to: { type: 'string' }, subject: { type: 'string' }, text: { type: 'string' },
        since: { type: 'string', description: 'ISO date' }, before: { type: 'string', description: 'ISO date' },
        unread: { type: 'boolean' }, folder: { type: 'string', description: 'Folder name, default INBOX' },
        limit: { type: 'number', description: 'Max results, default 20' },
        cursor: { type: 'string', description: 'Next page cursor from mail_search' },
      },
      execute: (args, signal) => invoke('mail_search', args, signal),
    },
    {
      name: 'mail_read',
      description: 'Read one message or its whole thread: headers, text body, and attachment names. save_attachments writes the files into your working folder.',
      parameters: {
        account: { type: 'string', description: 'Account address; needed only when more than one is added' },
        uid: { type: 'string', required: true, description: 'Message uid from mail_search' },
        folder: { type: 'string' }, thread: { type: 'boolean' },
        save_attachments: { type: 'boolean', description: 'Save every attachment into your working folder' },
      },
      execute: (args, signal) => invoke('mail_read', args, signal),
    },
    {
      name: 'mail_draft',
      description: 'Save a draft in the mailbox Drafts folder. It is not sent.',
      parameters: {
        account: { type: 'string' },
        to: { type: 'string', required: true }, cc: { type: 'string' }, bcc: { type: 'string' },
        subject: { type: 'string', required: true }, body: { type: 'string', required: true },
      },
      execute: (args, signal) => invoke('mail_draft', args, signal),
    },
    {
      name: 'mail_send',
      description: 'Request delivery of one message. Main shows a confirmation card unless a matching sending rule already authorizes delivery.',
      parameters: {
        account: { type: 'string' },
        to: { type: 'string', required: true }, cc: { type: 'string' }, bcc: { type: 'string' },
        subject: { type: 'string', required: true }, body: { type: 'string', required: true },
        attachments: { type: 'array', items: { type: 'string' }, description: 'File names in your working folder' },
        reply_to: { type: 'string', description: 'Message uid this answers' }, folder: { type: 'string' },
      },
      execute: (args, signal) => invoke('mail_send', args, signal),
    },
    {
      name: 'mail_update',
      description: 'Mark a message read or unread, flag or unflag it, or move it to another folder or the Trash. Mail is never deleted permanently.',
      parameters: {
        account: { type: 'string' },
        uid: { type: 'string', required: true }, folder: { type: 'string' },
        seen: { type: 'boolean' }, flagged: { type: 'boolean' },
        move: { type: 'string', description: 'Folder name, or "trash"' },
      },
      execute: (args, signal) => invoke('mail_update', args, signal),
    },
  ]
}
