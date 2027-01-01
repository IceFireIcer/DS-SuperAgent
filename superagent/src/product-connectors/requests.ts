// Adapted from DS Bot v0.4.14 host/connectors/index.js. The Main Attention owns the request and its wake-up.
import { createHash } from 'node:crypto'
import { pendingConnectorPrefix, type Attention } from '../attention.js'
import type { BrowserWork } from '../browser-resources.js'
import { redactObservationText } from '../context-observations.js'
import type { MainSessionLink } from '../main-conversation.js'
import type { MainAnswerTarget } from '../main-questions.js'
import { CoreError } from '../model.js'
import type { NativeTool } from '../native-sessions.js'
import type { AsyncTx, Storage } from '../storage.js'
import type { MainWorkBrief, MainWorkItem } from '../work-delegation.js'
import type { ConnectorServices } from './services.js'

const signInTimeoutMs = 10 * 60_000
const allow = 'Allow for this work'
const connected = 'Connection ready'
const dismiss = 'Dismiss'
const decline = 'Decline for this work'
const expired = 'Connection request expired'

type Services = Pick<ConnectorServices, 'scopeIn' | 'statusIn' | 'authorizeIn' | 'grantWorkIn'>
export interface ConnectorRequest {
  connectorId: string
  name: string
  purpose: string
  access: 'read' | 'write'
  connected: boolean
  revision: number
  workspaceId: string
  sourceId?: string
  environmentId: string
  workItemId: string
  generation: string
  expiresAt: number
}

interface RequestHooks {
  workScope(): Promise<BrowserWork>
  storage: Storage
  services: Services
  check(tx: AsyncTx): Promise<void>
  ask(tx: AsyncTx, request: ConnectorRequest, options: string[]): Promise<Attention>
  pause(attention: Attention): void
}

const toolHint = (id: string) => id === 'mail' ? 'mail_*' : id === 'x' ? 'x_*' : 'mcp_search, mcp_describe, mcp_call'

export function connectorRequestTools({ workScope, storage, services, check, ask, pause }: RequestHooks): NativeTool[] {
  return [{
    name: 'list_connectors',
    description: 'List the connectors this work can use, what each offers, its connection status and your access. Ask for a missing connection with request_connector.',
    parameters: {},
    async execute(_args, signal) {
      const work = await workScope()
      const rows = await storage.transaction(work.instanceId, async tx => {
        await check(tx)
        return services.statusIn(tx, work)
      })
      signal.throwIfAborted()
      if (!rows.length) return 'No connectors are set up.'
      return rows.map(entry => {
        const label = entry.connected ? 'connected' : 'not connected'
        const suffix = entry.connected ? '; ' + (entry.access ?? 'needs a grant for this work') : ''
        return `- ${entry.name} (${entry.id}) — ${entry.about} — ${label}${suffix}`
      }).join('\n')
    },
  }, {
    name: 'request_connector',
    description: 'Ask the user to connect an outside service through a card on this Main work item. Your turn ends and a note arrives when the user connects or dismisses it. If the connector is already available, this just tells you its tools.',
    parameters: {
      id: { type: 'string', required: true, description: 'Connector id from list_connectors' },
      purpose: { type: 'string', required: true, description: 'One short line for the user: what you need it for' },
      access: { type: 'string', description: 'read (default) or write' },
    },
    async execute(args, signal) {
      const id = String(args.id ?? '').trim()
      const purpose = redactObservationText(String(args.purpose ?? '')).trim().slice(0, 300)
      const access = args.access ?? 'read'
      if (!id || !purpose || access !== 'read' && access !== 'write') throw new CoreError('INVALID_INPUT', 'Choose a connector, purpose and access level.')
      const work = await workScope()
      const response = await storage.transaction(work.instanceId, async tx => {
        await check(tx)
        const entry = (await services.statusIn(tx, work)).find(row => row.id === id)
        if (!entry) return 'This connector is unavailable for this work.'
        if (entry.connected && (entry.access === 'write' || entry.access === access)) {
          await services.authorizeIn(tx, work, id, access)
          return `${entry.name} is already connected; use its tools (${toolHint(id)}).`
        }
        const scope = await services.scopeIn(tx, work)
        signal.throwIfAborted()
        return ask(tx, { connectorId: entry.id, name: entry.name, connected: entry.connected, revision: entry.revision,
          purpose, access, generation: work.generation, workItemId: work.workItemId, workspaceId: scope.workspaceId,
          ...(scope.sourceId ? { sourceId: scope.sourceId } : {}), environmentId: scope.environmentId,
          expiresAt: Date.now() + signInTimeoutMs }, [...(entry.connected ? [allow] : []), connected, dismiss, decline, expired])
      })
      if (typeof response === 'string') return response
      pause(response)
      return `The card asking the user to connect ${response.connectorRequest!.name} is on screen. A note arrives when the user connects or dismisses it.`
    },
  }]
}

function workOf(attention: Attention, request: ConnectorRequest): BrowserWork {
  return { instanceId: attention.instanceId, ticketId: attention.ticketId, assignmentId: attention.assignmentId,
    workItemId: request.workItemId, environmentId: request.environmentId, generation: request.generation }
}

export async function answerConnectorIn(tx: AsyncTx, services: Services | undefined, attention: Attention,
  target: MainAnswerTarget | undefined, text: string) {
  const request = attention.connectorRequest
  if (!request) return
  if (!services || !target || target.workItemId !== request.workItemId || target.expectedGeneration !== request.generation
    || attention.status !== 'waiting' || !attention.options.includes(text)) {
    throw new CoreError('ATTENTION_STALE', 'Review the current connector request on the original work card.')
  }
  const work = workOf(attention, request)
  const scope = await services.scopeIn(tx, work)
  if (scope.workspaceId !== request.workspaceId || scope.sourceId !== request.sourceId || scope.environmentId !== request.environmentId) {
    throw new CoreError('ATTENTION_STALE', 'The source or workspace of this request changed.')
  }
  if (Date.now() >= request.expiresAt) {
    if (text !== expired) throw new CoreError('ATTENTION_STALE', 'The connector request expired.')
    return `Your request to connect ${request.name} expired. Ask again if you still need it.`
  }
  if (text === dismiss || text === decline) {
    return `The user ${text === dismiss ? 'dismissed' : 'declined'} your request to connect ${request.name}. Carry on without it, or tell the user what you cannot do without it.`
  }
  if (text === allow && request.connected) {
    const current = (await services.statusIn(tx, work)).find(row => row.id === request.connectorId)
    if (!current?.connected || current.revision !== request.revision) {
      throw new CoreError('CONNECTOR_CHANGED', 'The connector changed. Review its current access in Settings or dismiss this request.')
    }
    await services.grantWorkIn(tx, work, request.connectorId, request.access)
  } else if (text !== connected) {
    throw new CoreError('INVALID_INPUT', 'Choose an available connector action.')
  }
  await services.authorizeIn(tx, work, request.connectorId, request.access)
  return `The user connected ${request.name}. Its tools are available as ${toolHint(request.connectorId)} now. Carry on with what you needed it for.`
}

// An authorized settings change, restart or timeout settles only the original pending work. The answer transaction checks again.
export async function settleRequests(storage: Storage, instanceId: string, services: Services,
  answer: (command: MainAnswerTarget & { text: string }) => Promise<unknown>) {
  let after: string | undefined = pendingConnectorPrefix
  while (after) {
    const page = await storage.transaction(instanceId, tx => tx.scan<string>('attention-meta', { after: after!, limit: 50 }))
    for (const { id, value } of page.items) {
      if (!id.startsWith(pendingConnectorPrefix)) return
      const target = await storage.transaction(instanceId, async tx => {
        const attention = await tx.get<Attention>('attention', value)
        const request = attention?.connectorRequest
        if (!attention || !request || attention.status !== 'waiting') {
          await tx.remove('attention-meta', id)
          return
        }
        const item = await tx.get<MainWorkItem>('work-item', request.workItemId)
        const brief = item && await tx.get<MainWorkBrief>('work-brief', item.workBriefId)
        const link = brief && await tx.get<MainSessionLink>('main-session-link', brief.mainSessionId)
        if (!link || link.mainId !== brief?.mainId) return
        const timeout = Date.now() >= request.expiresAt
        if (!timeout) {
          const rows = await services.statusIn(tx, workOf(attention, request))
          const current = rows.find(row => row.id === request.connectorId)
          if (!current?.connected || current.access !== 'write' && current.access !== request.access) return
        }
        return { instanceId, conversationId: link.conversationId, expectedGeneration: request.generation,
          workItemId: request.workItemId, ticketId: attention.ticketId, attentionId: attention.id, attentionVersion: attention.sequence,
          commandId: 'connector:' + createHash('sha256').update(attention.id).digest('hex'), text: timeout ? expired : connected }
      }).catch(error => { if (!(error instanceof CoreError)) throw error })
      if (target) await answer(target).catch(error => { if (!(error instanceof CoreError)) throw error })
    }
    after = page.cursor
  }
}
