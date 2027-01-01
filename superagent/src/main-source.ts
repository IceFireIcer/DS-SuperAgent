import { createHash } from 'node:crypto'
import { canonicalJson } from './commands.js'
import { CoreError, identifier } from './model.js'
import type { AsyncTx, Storage } from './storage.js'
import type { WorkspaceSnapshot } from './product-workspaces.js'
import { isCurrentSourceEvent, sourceIntakeForEvent, type SourceEvent } from './source-events.js'
import type { SourceIntake } from './source-intake.js'
import { authorizedScheduleEvent } from './product-schedules.js'
import { sourceAttachmentView, type ProductAttachmentView, type SourceAttachment } from './product-attachments.js'

export type MainSourceHandoffState = 'pending' | 'presented' | 'delegated' | 'discarded'

export interface MainSourceHandoff {
  imDestination?: ImDestination
  goal?: import('./goal-scope.js').GoalStep
  id: string
  version: 1
  instanceId: string
  mainId: string
  sourceEventId: string
  sourceInstanceId: string
  threadId: string
  objectId: string
  authorId: string
  authorKind: SourceEvent['authorKind']
  addressing: SourceEvent['addressing']
  nativeVersion: SourceEvent['version']
  text: string
  sourceActorId?: string
  environmentId?: string
  attachments?: SourceAttachment[]
  attachmentViews?: ProductAttachmentView[]
  reference: string
  state: MainSourceHandoffState
  mainMessageId?: string
  workBriefId?: string
  lastError?: string
  createdAt: number
  updatedAt: number
}

export interface ImDestination {
  mainId: string
  conversationId: string
  workspace?: WorkspaceSnapshot
  useMainSession?: boolean
}

export interface MainSourceDeliveryView {
  id: string
  ticketId: string
  sequence: number
  createdAt: number
  purpose: 'acknowledgement' | 'answer' | 'attention' | 'result' | 'policy'
  state: 'pending' | 'sent' | 'dropped' | 'unknown'
  reconcileRequired: boolean
  attempts?: number
  reason?: string
  platformReceipt?: { messageId: string; url: string }
  destination: { sourceInstanceId: string; actorId: string; eventId: string; threadId?: string }
}

export interface MainSourceView extends MainSourceHandoff {
  intake?: SourceIntake
  workItemIds: string[]
  ticketIds: string[]
  deliveries: MainSourceDeliveryView[]
  deliveryCursor?: string
  deliveryHasMore: boolean
  conditions: { ticketId: string; number: number; state: string; result?: string; reason?: string }[]
}

export interface MainSourceDeliveryPage {
  items: MainSourceDeliveryView[]
  cursor?: string
  hasMore: boolean
}

export const mainSourceHandoffID = (eventId: string) => `main-source-${createHash('sha256').update(eventId).digest('hex')}`
const commandKey = (eventId: string) => `main-source:${createHash('sha256').update(eventId).digest('hex')}`

/** A one-time, instance-qualified handoff from a trusted source adapter into the logical Main. */
export class MainSourceHandoffs {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly now: () => number = Date.now) {}

  async create(transaction: AsyncTx, request: { event: SourceEvent; mainId: string; commandId: string; authorizedBy?: string; imDestination?: ImDestination }): Promise<MainSourceHandoff> {
    identifier(request.mainId, 'mainId')
    identifier(request.commandId, 'commandId')
    const { event } = request
    if (event.instanceId !== this.instanceId || !await isCurrentSourceEvent(transaction, event)) {
      throw new CoreError('SOURCE_NOT_CURRENT', 'Only a current source event can be handed to Main.')
    }
    const scheduled = event.source.kind === 'schedule' && request.authorizedBy
      ? await authorizedScheduleEvent(transaction, event, request.authorizedBy, 'main') : undefined
    if ((event.source.kind === 'schedule' ? !scheduled : event.authorKind !== 'human')
      || event.addressing === 'ambient' || event.text === undefined || !event.text.trim() && !event.attachments?.length) {
      throw new CoreError('ACTOR_NOT_ALLOWED', 'Main source work requires an addressed human request or an authorized schedule rule.')
    }
    const id = mainSourceHandoffID(event.id)
    const prior = await transaction.get<MainSourceHandoff>('main-source-handoff', id)
    if (prior) {
      if (prior.mainId !== request.mainId || prior.sourceEventId !== event.id) {
        throw new CoreError('IDENTITY_CONFLICT', 'The source event already belongs to another Main handoff.')
      }
      return prior
    }
    const reference = `superagent://${encodeURIComponent(this.instanceId)}/source-events/${encodeURIComponent(event.id)}`
    const handoff: MainSourceHandoff = { id, version: 1, instanceId: this.instanceId, mainId: request.mainId,
      ...(request.imDestination && { imDestination: request.imDestination }),
      sourceEventId: event.id, sourceInstanceId: event.source.sourceInstanceId, threadId: event.threadId, objectId: event.objectId,
      authorId: event.authorId, authorKind: event.authorKind, addressing: event.addressing, nativeVersion: event.version,
      text: event.text, ...(event.attachments ? { sourceActorId: event.source.actorId,
        environmentId: event.environmentId, attachments: structuredClone(event.attachments) } : {}),
      reference, state: 'pending', createdAt: this.now(), updatedAt: this.now() }
    await transaction.insert('main-source-handoff', id, handoff)
    await transaction.insert('main-source-command', commandKey(event.id), {
      fingerprint: createHash('sha256').update(canonicalJson(['main-source-handoff-v1', event.id, request.mainId])).digest('hex'),
      handoffId: id,
    })
    return handoff
  }

  async get(transaction: AsyncTx, id: string) {
    identifier(id, 'mainSourceHandoffId')
    return transaction.get<MainSourceHandoff>('main-source-handoff', id)
  }

  has(transaction: AsyncTx, eventId: string) {
    return transaction.get<MainSourceHandoff>('main-source-handoff', mainSourceHandoffID(eventId))
  }

  async update(transaction: AsyncTx, handoff: MainSourceHandoff, fields: Partial<Pick<MainSourceHandoff,
    'state' | 'mainMessageId' | 'workBriefId' | 'lastError'>>) {
    const next: MainSourceHandoff = { ...handoff, ...fields, updatedAt: this.now() }
    await transaction.replace('main-source-handoff', handoff.id, next)
    return next
  }

  async list(mainId: string, options: { limit?: number; after?: string } = {}) {
    identifier(mainId, 'mainId')
    const limit = options.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || options.after !== undefined && (typeof options.after !== 'string' || options.after.length > 512)) {
      throw new CoreError('INVALID_INPUT', 'Main source history accepts a bounded page.')
    }
    return this.storage.transaction(this.instanceId, async transaction => {
      const items: MainSourceHandoff[] = []
      let scanAfter = options.after
      let lastIncluded = options.after
      for (let pages = 0; pages < 10; pages++) {
        const page = await transaction.scan<MainSourceHandoff>('main-source-handoff', { limit: 100, ...(scanAfter === undefined ? {} : { after: scanAfter }) })
        for (const entry of page.items) if (entry.value.mainId === mainId) {
          if (items.length === limit) return { items, cursor: lastIncluded }
          const { attachments, sourceActorId: _sourceActorId, imDestination: _imDestination, ...visible } = entry.value
          const attachmentViews = await Promise.all((attachments ?? []).map(async attachment =>
            sourceAttachmentView(attachment, (await transaction.get<{ state: ProductAttachmentView['state'] }>(
              'product-attachment', `ref:${attachment.id}`))?.state ?? 'revoked')))
          const intake = await sourceIntakeForEvent(transaction, visible.sourceEventId)
          items.push({ ...visible, ...(intake ? { intake } : {}), ...(attachmentViews.length ? { attachmentViews } : {}) })
          lastIncluded = entry.id
        }
        scanAfter = page.cursor
        if (scanAfter === undefined) return { items }
      }
      throw new CoreError('MAIN_SOURCE_BUDGET', 'Main source history exceeds its 1000-record budget.')
    })
  }
}
