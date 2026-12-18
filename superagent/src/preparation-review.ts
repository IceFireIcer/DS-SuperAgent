import { createHash, randomUUID } from 'node:crypto'
import type { ClientIdentity } from './client-access.js'
import type { Engine } from './engine.js'
import { isExecutionPaused } from './execution-pauses.js'
import { CoreError, identifier, type Work } from './model.js'
import type { NativeSessions } from './native-sessions.js'
import { preparationUsage } from './preparation-review-usage.js'
import { checkProactiveAction, currentProactiveSource, matchesProactiveRule, type ProactiveApproval } from './proactive-actions.js'
import { incidentRunView, proactiveSourceDenied } from './proactive-incidents.js'
import type { ProactiveWork, ProactiveWorkRecord } from './proactive-work.js'
import type { ProactiveArtifact, ProactiveOptions, ProactiveRule, ProactiveRun } from './proactive.js'
import type { ProductUsagePrice } from './product-usage.js'
import { sanitizeSecrets } from './sanitize.js'
import type { SourceEvent } from './source-events.js'
import type { AsyncTx, Storage } from './storage.js'

export const preparationReviewFields: Readonly<Record<string, readonly string[]>> = {
  'preparation-review': ['instanceId', 'runId', 'pendingCommandId'],
  'preparation-review-list': ['instanceId', 'after', 'limit'],
  'preparation-review-preview': ['instanceId', 'runId', 'expectedRevision', 'fileId', 'offset'],
  'preparation-review-command': ['instanceId', 'runId', 'expectedRevision', 'commandId', 'action'],
}

export type PreparationReviewGuard = (tx: AsyncTx) => Promise<void>
export interface PreparationReviewCommands {
  approve(sourceId: string, command: ProactiveApproval, actorId: string, guard: PreparationReviewGuard): Promise<ProactiveRun>
  stop(sourceId: string, command: { commandId: string; runId: string; reason: string }, guard: PreparationReviewGuard): Promise<ProactiveRun>
}
export interface PreparationReviewOptions {
  instanceId: string
  actorId: string
  storage: Storage
  proactive: ProactiveOptions
  sourceOwner: (sourceId: string) => Pick<Engine, 'readProactiveArtifact'> | undefined
  commands?: PreparationReviewCommands | undefined
  workRouter: Pick<ProactiveWork, 'stopInvalid'>
  sessions?: Pick<NativeSessions, 'readUsageSnapshot'> | undefined
  prices?: readonly ProductUsagePrice[] | undefined
  client?: ClientIdentity | undefined
}
type Access = Pick<PreparationReviewOptions, 'actorId' | 'proactive'>
interface Rules { revision: number; rules: ProactiveRule[] }
interface Control { paused: boolean; revision: number }
interface Receipt { runId: string; action: 'continue' | 'stop'; expectedRevision: string; complete: boolean }
const hash = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const invalid = () => new CoreError('INVALID_INPUT', 'Select one preparation and its reviewed version.')
const unavailable = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'This preparation is unavailable to the current actor.')
const changed = () => new CoreError('WORK_VERSION_CHANGED', 'Read the current preparation before acting.')
const expires = (run: ProactiveRun) => run.expiresAt ?? run.createdAt + (run.budgetSnapshot?.retentionMs ?? 7 * 86_400_000)
const fileId = (file: ProactiveArtifact) => hash(file.path, file.bytes, file.sha256)
const clean = (text: string) => sanitizeSecrets(text).slice(0, 16_384)
const visibleReasons = new Set(['REPEATED_ECHO', 'CONCURRENCY_LIMIT', 'COOLDOWN', 'NO_USEFUL_RESULT', 'HOST_RESTART',
  'PREPARATION_TIMED_OUT', 'NO_PREPARATION_ADAPTER', 'RULE_CHANGED', 'SOURCE_STOPPED', 'USAGE_PRICE_UNKNOWN',
  'USAGE_BUDGET_EXCEEDED', 'ARTIFACT_UNVERIFIED', 'PROACTIVE_PAUSED', 'PROCESSING_PAUSED', 'AMBIENT'])

async function capabilities(tx: AsyncTx, { client, instanceId }: PreparationReviewOptions) {
  if (tx.instanceId !== instanceId) throw unavailable()
  if (!client) return true
  const current = await tx.get<ClientIdentity>('client', client.id)
  if (!current || current.id !== client.id || current.revokedAt !== undefined || client.revokedAt !== undefined) {
    throw new CoreError('CLIENT_REVOKED', 'This client credential was revoked.')
  }
  const allows = (capability: 'read' | 'command') => [client, current].every(identity =>
    identity.grants.some(grant => grant.instanceId === instanceId && grant.capabilities.includes(capability)))
  if (!allows('read')) throw new CoreError('INSTANCE_NOT_AUTHORIZED', 'This instance is unavailable.')
  return allows('command')
}

async function sourceIn(tx: AsyncTx, stored: ProactiveRun, { proactive, actorId }: Access) {
  if (stored.instanceId !== tx.instanceId || !proactive.authorizeWork || !proactive.sourceAvailable) return
  try {
    const run = await incidentRunView(tx, stored, proactive)
    if (!run.sourceInstanceId || run.scheduleActorId !== undefined && run.scheduleActorId !== actorId) return
    const event = run.incidentId ? await tx.get<SourceEvent>('source-event', run.eventId) : await currentProactiveSource(tx, run)
    if (!event || event.id !== run.eventId || event.instanceId !== tx.instanceId || event.source.sourceInstanceId !== run.sourceInstanceId
      || !proactive.sourceAvailable(run.sourceInstanceId, event.source.actorId)) return
    await proactive.authorizeWork(tx, run, event)
    return { run, event }
  } catch (error) {
    if (!proactiveSourceDenied(error)) throw error
  }
}

function currentRule(rules: Rules | undefined, run: ProactiveRun) {
  if (rules?.revision !== run.ruleRevision) return
  return rules.rules.find(rule => rule.id === run.ruleId && rule.enabled && rule.mode === run.mode
    && rule.match.sourceInstanceIds?.length === 1 && rule.match.sourceInstanceIds[0] === run.sourceInstanceId)
}

/** Resolve merged incidents and ordinary events under the same live grants as the detail page. */
export async function preparationReviewNotices(tx: AsyncTx, access: Access) {
  const rules = await tx.get<Rules>('proactive-rule', 'proactive-rules')
  const ids = await tx.get<string[]>('proactive-notice', 'recent') ?? []
  const rows: ProactiveRun[] = []
  const now = access.proactive.now?.() ?? Date.now()
  for (const id of new Set(ids.slice(0, 10))) {
    const stored = await tx.get<ProactiveRun>('proactive-run', id)
    if (!stored || stored.id !== id || stored.state !== 'prepared' || stored.authorization || stored.linkedRunId
      || stored.communication !== 'notify' || stored.cleanedAt !== undefined || expires(stored) <= now
      || currentRule(rules, stored)?.communication !== 'notify') continue
    const visible = await sourceIn(tx, stored, access)
    if (visible?.run.communication !== 'notify' || currentRule(rules, visible.run)?.communication !== 'notify') continue
    // The overview indexes the reservation rule. A replacement observation may use another compatible rule.
    rows.push({ ...visible.run, ruleId: stored.ruleId, ...(visible.run.summary ? { summary: clean(visible.run.summary) } : {}) })
  }
  return rows
}

async function linkedWork(tx: AsyncTx, run: ProactiveRun, actorId: string, visible: ProactiveRun) {
  const record = await tx.get<ProactiveWorkRecord>('proactive-work', run.id)
  if (!record) return { canStop: true, canContinue: true }
  if (record.runId !== run.id || record.ruleRevision !== run.ruleRevision || record.ruleId !== run.ruleId
    || record.sourceInstanceId !== run.sourceInstanceId || record.eventId !== run.eventId) return { canStop: false }
  const { ticketId, status } = record
  if (status !== 'accepted' || !ticketId) return { status, canStop: status === 'routing' }
  const origin = await tx.get<{ runId: string; ticketId: string }>('proactive-work-source', visible.eventId)
  const ticket = await tx.get<Work['ticket']>('ticket', ticketId)
  if (origin?.runId !== run.id || origin.ticketId !== ticketId || ticket?.id !== ticketId || ticket.instanceId !== tx.instanceId) {
    return { canStop: false }
  }
  const trigger = await tx.get<Work['trigger']>('trigger', ticket.triggerId)
  if (trigger?.id !== ticket.triggerId || trigger.instanceId !== tx.instanceId || trigger.source?.kind !== 'desktop'
    || trigger.source.sourceInstanceId !== 'product-desktop' || trigger.source.actorId !== actorId
    || trigger.proactive?.runId !== run.id || trigger.proactive.ruleRevision !== run.ruleRevision
    || trigger.proactive.sourceEventId !== trigger.eventId) return { canStop: false }
  // The Ticket may have been accepted through another observation of this same incident.
  if (trigger.eventId !== visible.eventId) {
    if (!run.incidentId || !trigger.eventId) return { canStop: false }
    const original = await tx.get<{ runId: string; ticketId: string }>('proactive-work-source', trigger.eventId)
    if (original?.runId !== run.id || original.ticketId !== ticketId) return { canStop: false }
  } else if (trigger.proactive.sourceInstanceId !== visible.sourceInstanceId) return { canStop: false }
  const intent = await tx.get<Work['intent']>('intent', ticketId)
  const canStop = ticket.state === 'open' && ticket.constraint?.kind !== 'stopped' && intent?.instanceId === tx.instanceId
    && intent.ticketId === ticketId && intent.state !== 'ready' && !['stopping', 'stopped'].includes(intent.reason)
  return { ticketId, status, canStop, directionVersion: ticket.directionVersion }
}

function phase(run: ProactiveRun, expired: boolean) {
  if (run.state === 'running') return 'preparing'
  if (run.state === 'budget-exhausted' && run.budgetWait) return 'waiting'
  if (run.state !== 'prepared') return run.state
  if (run.authorization) return 'authorized'
  return expired ? 'expired' : 'reviewable'
}

async function approvalBlock(tx: AsyncTx, run: ProactiveRun, stored: ProactiveRun, event: SourceEvent,
  rules: Rules | undefined, proactive: ProactiveOptions) {
  const rule = currentRule(rules, run)
  if (!rule || !currentRule(rules, stored) || !stored.isolatedDirectory || !stored.directoryIdentity || !proactive.onPrepared
    || stored.mode === 'observe' || stored.addressing === 'ambient' || !event.text || !matchesProactiveRule(rule,
      { ...run, threadId: event.threadId, objectId: event.objectId, text: event.text })) return 'rule'
  const control = await tx.get<Control>('proactive-control', 'proactive-control')
  const processing = proactive.pauseSourceInstanceId ? await tx.get<Control>('processing-state',
    JSON.stringify(['processing-state', proactive.pauseSourceInstanceId])) : undefined
  if (control?.paused || (control?.revision ?? 1) !== stored.controlRevision || processing?.paused
    || (processing?.revision ?? 0) !== stored.processingRevision || await isExecutionPaused(tx, { background: true })) return 'paused'
  try {
    await checkProactiveAction(tx, run, rule, event, proactive, stored)
  } catch (error) {
    if (!proactiveSourceDenied(error)) throw error
    return error.code === 'WORK_ALREADY_OWNED' ? 'owned' : 'policy'
  }
}

async function snapshot(tx: AsyncTx, runId: string, options: PreparationReviewOptions) {
  const canCommand = await capabilities(tx, options)
  const stored = await tx.get<ProactiveRun>('proactive-run', runId)
  const visible = stored?.id === runId && await sourceIn(tx, stored, options)
  if (!stored || !visible) throw unavailable()
  const { run, event } = visible
  const owner = options.sourceOwner(run.sourceInstanceId)
  if (!owner) throw unavailable()
  const rules = await tx.get<Rules>('proactive-rule', 'proactive-rules')
  const historical = rules?.revision === run.ruleRevision ? rules : await tx.get<Rules>('proactive-rule-history',
    `${JSON.stringify(['proactive-rule-history'])}:${String(run.ruleRevision).padStart(10, '0')}`)
  const rule = historical?.revision === run.ruleRevision ? historical.rules.find(item => item.id === run.ruleId) : undefined
  const work = await linkedWork(tx, stored, options.actorId, run)
  const expired = run.cleanedAt !== undefined || expires(run) <= (options.proactive.now?.() ?? Date.now())
  const state = phase(run, expired)
  const blocked = state === 'reviewable' && !options.client
    ? await approvalBlock(tx, run, stored, event, rules, options.proactive) : undefined
  const canContinue = !!options.commands && !options.client && state === 'reviewable' && !blocked && !!work.canContinue
  const canStop = !!options.commands && canCommand && work.canStop
    && (state === 'preparing' || state === 'waiting' || state === 'reviewable' || state === 'authorized')
  const canPreview = !options.client && !expired && !!run.isolatedDirectory && !!run.directoryIdentity
    && ['prepared', 'suppressed', 'stopped'].includes(run.state)
  const revision = hash(options.instanceId, options.actorId, options.client?.id, stored, run.ruleId, run.eventId, event.version,
    rules?.revision, state, work, blocked, canContinue, canStop, canPreview)
  let linkedRunId: string | undefined
  if (run.incidentId && run.linkedRunId && run.linkedRunId !== run.id) {
    const original = await tx.get<ProactiveRun>('proactive-run', run.linkedRunId)
    if (original?.id === run.linkedRunId && original.incidentId === run.incidentId && await sourceIn(tx, original, options)) linkedRunId = original.id
  }
  const view = {
    instanceId: tx.instanceId, runId, revision, state, createdAt: run.createdAt, mode: run.mode, communication: run.communication,
    ruleId: run.ruleId, ruleRevision: run.ruleRevision, ruleName: rule && clean(rule.name), authorKind: run.authorKind, addressing: run.addressing,
    summary: run.summary && clean(run.summary), modelSteps: run.modelSteps, writtenBytes: run.writtenBytes,
    ...(run.reason && visibleReasons.has(run.reason) && { reason: run.reason }),
    authorization: run.authorization && { kind: run.authorization.kind, authorizedAt: run.authorization.authorizedAt },
    ...(run.budgetSnapshot && { budget: { used: run.budgetSnapshot.usedRuns, max: run.budgetSnapshot.maxRuns,
      remaining: run.budgetSnapshot.remainingRuns, windowMs: run.budgetSnapshot.windowMs } }),
    ...(run.isolatedDirectory && { expiresAt: expires(run), expired }),
    linkedRunId, ticketId: work.ticketId, routing: work.status, blocked, canPreview, canContinue, canStop,
    commandsAvailable: !!options.commands,
    ...(!options.client && { source: { sourceInstanceId: run.sourceInstanceId, eventId: event.id,
      threadId: event.threadId, objectId: event.objectId }, sourceVersion: event.version?.value,
      text: clean(run.text), scope: rule?.scope && clean(rule.scope), evidence: run.evidence && clean(run.evidence),
      files: (run.artifacts ?? []).map(file => ({ fileId: fileId(file), name: clean(file.path), bytes: file.bytes })) }),
  }
  return { owner, run, view, canCommand }
}

const commandKey = (options: PreparationReviewOptions, id: string) => hash(options.instanceId, options.actorId, options.client?.id, id)
const receiptKey = (key: string) => `preparation-review:${key}`

async function detail(options: PreparationReviewOptions, runId: string, pendingCommandId: unknown) {
  if (pendingCommandId !== undefined) identifier(pendingCommandId, 'pendingCommandId')
  const { storage, instanceId } = options
  const before = await storage.transaction(instanceId, tx => snapshot(tx, runId, options))
  const usage = !options.client && await preparationUsage(before.run, options.sessions, options.prices)
  return storage.transaction(instanceId, async tx => {
    const { view, canCommand } = await snapshot(tx, runId, options)
    const receipt = pendingCommandId && await tx.get<Receipt>('work-command', receiptKey(commandKey(options, pendingCommandId)))
    return { ...view, ...(usage && view.revision === before.view.revision && { usage }),
      ...(receipt && receipt.runId === runId && { receipt: { commandId: pendingCommandId, action: receipt.action, complete: receipt.complete },
        canRetryDecision: canCommand && !!options.commands }) }
  })
}

async function preview(options: PreparationReviewOptions, runId: string, payload: Record<string, unknown>) {
  if (options.client) throw unavailable()
  const { instanceId, storage } = options
  const offset = payload.offset ?? 0
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw invalid()
  const { run, view, owner } = await storage.transaction(instanceId, tx => snapshot(tx, runId, options))
  if (view.revision !== payload.expectedRevision) throw changed()
  const file = run.artifacts?.find(file => fileId(file) === payload.fileId)
  if (!file || !view.canPreview || offset > file.bytes) throw unavailable()
  const page = await owner.readProactiveArtifact(run.id, file.path, offset, 8192)
  const current = await storage.transaction(instanceId, tx => snapshot(tx, runId, options))
  if (view.revision !== current.view.revision || page.runId !== runId || page.path !== file.path
    || page.sha256 !== file.sha256 || page.bytes !== file.bytes || typeof page.text !== 'string'
    || page.nextOffset !== Math.min(offset + 8192, file.bytes) || page.hasMore !== (page.nextOffset < file.bytes)) throw changed()
  return { instanceId, runId, fileId: payload.fileId, revision: view.revision, offset,
    text: page.text, hasMore: page.hasMore, nextOffset: page.nextOffset }
}

async function submit(options: PreparationReviewOptions, runId: string, payload: Record<string, unknown>) {
  const { commandId, action, expectedRevision } = payload
  identifier(commandId, 'commandId')
  identifier(expectedRevision, 'expectedRevision')
  if (action !== 'continue' && action !== 'stop') throw invalid()
  if (options.client && action !== 'stop') throw unavailable()
  const key = commandKey(options, commandId)
  const receipt: Receipt = { runId, action, expectedRevision, complete: action === 'continue' }
  async function check(tx: AsyncTx) {
    if (!await capabilities(tx, options)) throw unavailable()
    const current = await snapshot(tx, runId, options)
    const prior = await tx.get<Receipt>('work-command', receiptKey(key))
    if (prior) {
      if (prior.runId !== runId || prior.action !== action || prior.expectedRevision !== expectedRevision) {
        throw new CoreError('IDENTITY_CONFLICT', 'This preparation command changed its target or action.')
      }
    } else {
      if (current.view.revision !== expectedRevision) throw changed()
      if (action === 'continue' ? !current.view.canContinue : !current.view.canStop) throw unavailable()
    }
    return { ...current, prior }
  }
  const { run, prior } = await options.storage.transaction(options.instanceId, check)
  const commands = options.commands
  if (!commands) throw new CoreError('UNSUPPORTED_CAPABILITY', 'Versioned preparation decisions are unavailable.')
  // The owner runs this inside the same transaction as the original approval/stop and routing intent.
  const guard: PreparationReviewGuard = async tx => {
    const current = await check(tx)
    if (!current.prior) await tx.insert('work-command', receiptKey(key), receipt)
  }
  if (!prior && action === 'continue') {
    await commands.approve(run.sourceInstanceId, { commandId: key, runId, expectedRevision: run.ruleRevision }, options.actorId, guard)
  }
  if (action === 'stop' && !prior?.complete) {
    if (!prior) await commands.stop(run.sourceInstanceId, { commandId: key, runId, reason: 'Stopped by the user.' }, guard)
    const recorded = await options.storage.transaction(options.instanceId, tx => tx.get<Receipt>('work-command', receiptKey(key)))
    if (!recorded || recorded.runId !== runId || recorded.action !== action || recorded.expectedRevision !== expectedRevision) {
      throw new CoreError('COMMIT_UNKNOWN', 'Check the preparation stop before reconciling related work.')
    }
    await options.workRouter.stopInvalid('The preparation was stopped.')
    await options.storage.transaction(options.instanceId, async tx => {
      await check(tx)
      await tx.replace('work-command', receiptKey(key), { ...receipt, complete: true })
    })
  }
  const recorded = await options.storage.transaction(options.instanceId, async tx => {
    await capabilities(tx, options)
    return tx.get<Receipt>('work-command', receiptKey(key))
  })
  if (!recorded?.complete || recorded.runId !== runId || recorded.action !== action || recorded.expectedRevision !== expectedRevision) {
    throw new CoreError('COMMIT_UNKNOWN', 'Read the original preparation command receipt before retrying.')
  }
  return { runId, action, commandId, applied: true }
}

// A scan can end on a hidden rule. The client receives neither its storage key nor a count of hidden runs.
const cursors = new Map<string, { scope: string; after: string }>()
async function history(options: PreparationReviewOptions, payload: Record<string, unknown>) {
  const limit = payload.limit ?? 25
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) throw invalid()
  const scope = hash(options.instanceId, options.actorId, options.client?.id)
  let after: string | undefined
  if (payload.after !== undefined) {
    identifier(payload.after, 'after')
    const cursor = cursors.get(payload.after)
    if (!cursor || cursor.scope !== scope) throw changed()
    after = cursor.after
  }
  return options.storage.transaction(options.instanceId, async tx => {
    await capabilities(tx, options)
    const page = await tx.scan<ProactiveRun>('proactive-run', { limit, ...(after && { after }) })
    const items = []
    const now = options.proactive.now?.() ?? Date.now()
    for (const { id, value } of page.items) {
      if (id !== value.id) continue
      const visible = await sourceIn(tx, value, options)
      if (!visible || !options.sourceOwner(visible.run.sourceInstanceId)) continue
      const { run } = visible
      items.push({ runId: id, createdAt: run.createdAt, ruleId: run.ruleId, communication: run.communication,
        state: phase(run, run.cleanedAt !== undefined || expires(run) <= now),
        summary: run.summary && clean(run.summary).slice(0, 280), linked: !!run.linkedRunId })
    }
    if (!page.cursor) return { instanceId: tx.instanceId, items }
    const cursor = randomUUID()
    if (cursors.size >= 1024) cursors.delete(cursors.keys().next().value!)
    cursors.set(cursor, { scope, after: page.cursor })
    return { instanceId: tx.instanceId, items, cursor }
  })
}

export async function dispatchPreparationReview(endpoint: string, payload: Record<string, unknown>, options: PreparationReviewOptions) {
  const fields = preparationReviewFields[endpoint]
  if (!Object.hasOwn(preparationReviewFields, endpoint) || !fields || !payload || payload.instanceId !== options.instanceId
    || Object.keys(payload).some(field => !fields.includes(field))) throw invalid()
  if (endpoint === 'preparation-review-list') return history(options, payload)
  const { runId } = payload
  identifier(runId, 'runId')
  if (endpoint === 'preparation-review') return detail(options, runId, payload.pendingCommandId)
  if (endpoint === 'preparation-review-preview') return preview(options, runId, payload)
  return submit(options, runId, payload)
}
