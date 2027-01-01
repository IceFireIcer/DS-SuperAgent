import { createHash } from 'node:crypto'
import type { Storage } from '../storage.js'
import { digest, id, ImFailure } from './transport.js'
import type { ImAddress, ImSendOptions, ImSendProgress } from './types.js'

interface Checkpoint {
  fingerprint: string
  state: 'pending' | 'sending' | 'sent' | 'unknown'
  offset: number
  attachmentsSent: number
  receipt?: string
}

export async function deliver(storage: Storage, instanceId: string, address: ImAddress, key: string, text: string,
  options: ImSendOptions, send: (progress: ImSendProgress) => Promise<string>) {
  const name = JSON.stringify(['im-delivery', digest(key)])
  const fingerprint = digest(JSON.stringify([address.platform, address.accountId, address.pairId, address.conversationId,
    address.senderId, address.messageId, address.threadId, text, options.buttons,
    options.attachments?.map(file => [file.name, file.contentType, createHash('sha256').update(file.bytes).digest('hex')])]))
  const progress = await storage.transaction(instanceId, async tx => {
    const existing = await tx.get<Checkpoint>('channel-cursor', name)
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new ImFailure('IM_SEND_REJECTED')
      if (existing.state === 'sent') return existing
      if (existing.state !== 'pending') throw new ImFailure('IM_SEND_UNKNOWN')
      existing.state = 'sending'
      await tx.replace('channel-cursor', name, existing)
      return existing
    }
    const first: Checkpoint = { fingerprint, state: 'sending', offset: 0, attachmentsSent: 0 }
    await tx.insert('channel-cursor', name, first)
    return first
  })
  if (progress.state === 'sent') return progress.receipt!
  const save = async (state: Checkpoint['state'], receipt?: string | number) => {
    progress.state = state
    if (id(receipt)) progress.receipt = id(receipt)
    await storage.transaction(instanceId, tx => tx.replace('channel-cursor', name, progress))
  }
  try {
    const receipt = await send({ ...options, offset: progress.offset, attachmentsSent: progress.attachmentsSent,
      confirmed: async (index, receipt) => {
        progress.offset = index + 1
        await save('sending', receipt)
      },
      mediaConfirmed: async (index, receipt) => {
        progress.attachmentsSent = index + 1
        await save('sending', receipt)
      },
    })
    await save('sent', receipt)
    return receipt
  } catch (error) {
    const unknown = !(error instanceof ImFailure) || error.code === 'IM_SEND_UNKNOWN'
    await save(unknown ? 'unknown' : 'pending')
    throw error
  }
}
