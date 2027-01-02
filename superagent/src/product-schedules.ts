import { createHash } from 'node:crypto'
import { canonicalJson, commandTransaction } from './commands.js'
import { localToInstant, zoneOffsetMs } from './channels.js'
import { isExecutionPaused } from './execution-pauses.js'
import { goalActiveIn, type GoalStep } from './goal-scope.js'
import { CoreError, identifier } from './model.js'
import { directoryWait, type AutomationOwner } from './automation-main.js'
import { automationTarget, automationWorkspaceIn, type AutomationTarget } from './product-workspaces.js'
import type { ProactiveRun } from './proactive.js'
import type { ProactiveWorkRecord } from './proactive-work.js'
import { isCurrentSourceEvent, normalizeProactiveIncident, type ProactiveIncident, type SourceEvent } from './source-events.js'
import type { AsyncTx, Storage } from './storage.js'

export type ScheduleWhen = { kind: 'at'; at: number } | { kind: 'every'; minutes: number }
  | { kind: 'daily'; time: string } | { kind: 'weekly'; time: string; weekdays: number[] }
export type ScheduleTarget = ({ kind: 'main' } | { kind: 'proactive'; incident?: ProactiveIncident }) & Partial<AutomationTarget>
  | { kind: 'work'; workItemId: string; ticketId: string; conversationId?: string }
export type ScheduleFamily = 'calendar' | 'task'
export interface ProductSchedule {
  goal?: GoalStep
  ruleId: string
  instanceId: string
  title: string
  text: string
  timezone: string
  when: ScheduleWhen
  target: ScheduleTarget
  authorizedBy: string
  status: 'active' | 'cancelled' | 'completed'
  nextAt?: number | undefined
  createdAt: number
  updatedAt: number
}
export interface ScheduledOccurrence {
  ruleId: string
  dueAt: number
  status: 'pending' | 'waiting' | 'accepted' | 'delegated' | 'blocked' | 'cancelled' | 'missed' | 'failed'
  automation?: AutomationOwner
  conversationId?: string
  mainId?: string
  proactiveStates?: { runId: string; state: string; reason?: string; automation?: AutomationOwner }[]
  eventId?: string
  proactiveRunIds?: string[]
  sourceRevision?: number
  leaseUntil?: number
  handoffId?: string
  workBriefId?: string
  ticketIds: string[]
  inputId?: string
  executionStatus?: string
  reason?: string
  throughAt?: number
  attempts: number
  updatedAt: number
}
export interface ScheduleCreate {
  instanceId: string
  commandId: string
  title: string
  text: string
  timezone: string
  when: ScheduleWhen
  target: ScheduleTarget
}

const key = (ruleId: string) => JSON.stringify(['product-schedule', ruleId])
const occurrencePrefix = (ruleId: string) => JSON.stringify(['product-schedule-occurrence', ruleId])
const occurrenceKey = (ruleId: string, dueAt: number) => `${occurrencePrefix(ruleId)}:${String(dueAt).padStart(16, '0')}`
export const scheduledOccurrenceKey = occurrenceKey
const dayMs = 86_400_000
const catchUpMs = dayMs
const sourceKey = (family: ScheduleFamily) => family === 'task' ? 'product-task-source' : 'product-schedule-source'
const familyOf = (ruleId: string): ScheduleFamily => ruleId.startsWith('task-') ? 'task' : 'calendar'
interface ScheduleSourceState { enabled: boolean; revision?: number }

async function* occurrencePages(tx: AsyncTx, ruleId: string) {
  const prefix = occurrencePrefix(ruleId) + ':'
  let after = prefix
  for (;;) {
    const page = await tx.scan<ScheduledOccurrence>('product-schedule-occurrence', { after, limit: 100 })
    yield page.items.filter(entry => entry.id.startsWith(prefix)).map(entry => entry.value)
    if (!page.cursor?.startsWith(prefix)) return
    after = page.cursor
  }
}

function sourceStateIn(tx: AsyncTx, family: ScheduleFamily) {
  return tx.get<ScheduleSourceState>('product-schedule-source', sourceKey(family))
}

function schedulePaused(tx: AsyncTx, target: ScheduleTarget) {
  return isExecutionPaused(tx, target.kind === 'work'
    ? { background: true, workItemId: target.workItemId, ticketId: target.ticketId }
    : { background: true, projectId: target.projectId })
}

export async function scheduledAutomationIn(tx: AsyncTx, sourceId: string) {
  if (!sourceId.startsWith('schedule:')) return
  const schedule = await tx.get<ProductSchedule>('product-schedule', key(sourceId.slice('schedule:'.length)))
  if (schedule?.target.kind === 'proactive') return automationTarget(schedule.target)
}

export async function currentOccurrenceIn(tx: AsyncTx, rule: ProductSchedule, occurrence: ScheduledOccurrence) {
  const current = await tx.get<ProductSchedule>('product-schedule', key(rule.ruleId))
  const due = await tx.get<ScheduledOccurrence>('product-schedule-occurrence', occurrenceKey(rule.ruleId, occurrence.dueAt))
  const source = await sourceStateIn(tx, familyOf(rule.ruleId))
  return !!current && current.instanceId === tx.instanceId && current.authorizedBy === rule.authorizedBy && current.status !== 'cancelled'
    && canonicalJson(current.target) === canonicalJson(rule.target) && current.text === rule.text
    && !!due && !due.eventId && due.attempts === occurrence.attempts && due.leaseUntil === occurrence.leaseUntil
    && source?.enabled !== false && (source?.revision ?? 0) === occurrence.sourceRevision
}

function timeMinutes(time: string): number {
  if (typeof time !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(time)) {
    throw new CoreError('INVALID_INPUT', 'A daily or weekly schedule needs a time in HH:mm format.')
  }
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
}

export function validWhen(value: ScheduleWhen): ScheduleWhen {
  if (!value || typeof value !== 'object') throw new CoreError('INVALID_INPUT', 'Choose when this schedule runs.')
  if (value.kind === 'at' && Object.keys(value).length === 2 && Number.isSafeInteger(value.at) && value.at > 0) return value
  if (value.kind === 'every' && Object.keys(value).length === 2 && Number.isInteger(value.minutes) && value.minutes >= 1 && value.minutes <= 525_600) return value
  if (value.kind === 'daily' && Object.keys(value).length === 2) { timeMinutes(value.time); return value }
  if (value.kind === 'weekly' && Object.keys(value).length === 3 && Array.isArray(value.weekdays)
    && value.weekdays.length >= 1 && value.weekdays.length <= 7
    && value.weekdays.every(day => Number.isInteger(day) && day >= 1 && day <= 7)
    && new Set(value.weekdays).size === value.weekdays.length) { timeMinutes(value.time); return value }
  throw new CoreError('INVALID_INPUT', 'Choose a valid one-time, interval, daily or weekly schedule.')
}

function localDay(timezone: string, instant: number) {
  const local = instant + zoneOffsetMs(timezone, instant)
  return Math.floor(local / dayMs) * dayMs
}

function onWeekday(when: ScheduleWhen, local: number) {
  if (when.kind !== 'weekly') return true
  const iso = (new Date(local).getUTCDay() + 6) % 7 + 1
  return when.weekdays.includes(iso)
}

export function nextAt(rule: Pick<ProductSchedule, 'when' | 'timezone' | 'createdAt'>, after: number): number | undefined {
  const { when } = rule
  if (when.kind === 'at') return when.at > after ? when.at : undefined
  if (when.kind === 'every') {
    const interval = when.minutes * 60_000
    return rule.createdAt + (Math.floor((after - rule.createdAt) / interval) + 1) * interval
  }
  const minutes = timeMinutes(when.time)
  const start = localDay(rule.timezone, after)
  for (let offset = 0; offset <= 8; offset++) {
    const local = start + offset * dayMs + minutes * 60_000
    if (!onWeekday(when, local)) continue
    const instant = localToInstant(local, rule.timezone)
    if (instant !== undefined && instant > after) return instant
  }
  throw new CoreError('INVALID_CONFIG', 'No valid local schedule time exists within eight days.')
}

export function latestDue(rule: Pick<ProductSchedule, 'when' | 'timezone' | 'createdAt' | 'nextAt'>, now: number): number {
  const { when } = rule
  if (when.kind === 'at') return when.at
  if (when.kind === 'every') {
    const interval = when.minutes * 60_000
    return rule.createdAt + Math.floor((now - rule.createdAt) / interval) * interval
  }
  const minutes = timeMinutes(when.time)
  const today = localDay(rule.timezone, now)
  for (let offset = 0; offset <= 8; offset++) {
    const local = today - offset * dayMs + minutes * 60_000
    if (!onWeekday(when, local)) continue
    const instant = localToInstant(local, rule.timezone)
    if (instant !== undefined && instant <= now) return instant
  }
  return rule.nextAt!
}

export async function scheduleSourceEnabled(tx: AsyncTx, event: SourceEvent) {
  const ruleId = event.source.sourceInstanceId.startsWith('schedule:') ? event.source.sourceInstanceId.slice('schedule:'.length) : ''
  return (await sourceStateIn(tx, familyOf(ruleId)))?.enabled !== false
}

export async function authorizedScheduleEvent(tx: AsyncTx, event: SourceEvent, authorizedBy: string, target: ScheduleTarget['kind']) {
  const ruleId = event.source.sourceInstanceId.startsWith('schedule:') ? event.source.sourceInstanceId.slice('schedule:'.length) : ''
  const rule = ruleId && await tx.get<ProductSchedule>('product-schedule', key(ruleId))
  const source = await sourceStateIn(tx, familyOf(ruleId))
  if (!rule || rule.ruleId !== ruleId || source?.enabled === false || rule.instanceId !== tx.instanceId || rule.authorizedBy !== authorizedBy || rule.target.kind !== target
    || rule.status === 'cancelled' || event.source.kind !== 'schedule' || event.source.actorId !== 'schedule'
    || event.authorKind !== 'system' || event.authorId !== 'schedule' || event.addressing !== 'direct'
    || event.threadId !== `schedule:${ruleId}` || event.objectId !== `occurrence:${event.version.value}`
    || event.type !== 'created' || event.version.order !== 'sequence' || event.text !== rule.text
    || canonicalJson(event.incident ?? null) !== canonicalJson(rule.target.kind === 'proactive' ? rule.target.incident ?? null : null)
    || !await isCurrentSourceEvent(tx, event)) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The scheduled occurrence is no longer authorized for this target.')
  }
  const occurrence = await tx.get<ScheduledOccurrence>('product-schedule-occurrence', occurrenceKey(ruleId, Number(event.version.value)))
  if (!occurrence || occurrence.ruleId !== ruleId || String(occurrence.dueAt) !== event.version.value
    || occurrence.status === 'cancelled' || occurrence.status === 'missed' || occurrence.eventId && occurrence.eventId !== event.id
    || (target === 'proactive' || rule.target.kind === 'main' && rule.target.workspaceId)
      && (occurrence.status === 'blocked' || occurrence.sourceRevision !== (source?.revision ?? 0))) {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The scheduled occurrence is no longer current.')
  }
  // A pause can land after claim. Roll back fresh intake, but keep committed source receipts valid.
  if (rule.goal && !await goalActiveIn(tx, rule.goal) || !occurrence.eventId && await schedulePaused(tx, rule.target)) {
    throw new CoreError('EXECUTION_PAUSED', 'This scheduled occurrence is paused.')
  }
  return rule
}

export class ProductSchedules {
  constructor(private readonly storage: Storage, private readonly instanceId: string, private readonly actorId: string,
    private readonly authorizeTarget: (tx: AsyncTx, target: ScheduleTarget) => Promise<void>,
    private readonly deliver: (rule: ProductSchedule, occurrence: ScheduledOccurrence) => Promise<Partial<ScheduledOccurrence>>,
    private readonly now: () => number = Date.now) {}

  private authorize(instanceId: string) {
    if (instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The schedule belongs to a different Instance.')
  }

  async sourceState(request: { instanceId: string }, family: ScheduleFamily = 'calendar') {
    this.authorize(request?.instanceId)
    return this.storage.transaction(this.instanceId, async tx => {
      const current = await sourceStateIn(tx, family)
      return { enabled: current?.enabled !== false, revision: current?.revision ?? 0 }
    })
  }

  async setSource(command: { instanceId: string; commandId: string; enabled: boolean; expectedRevision?: number }, family: ScheduleFamily = 'calendar') {
    if (!command || Object.keys(command).some(field => !['instanceId', 'commandId', 'enabled', 'expectedRevision'].includes(field))
      || typeof command.enabled !== 'boolean') throw new CoreError('INVALID_INPUT', 'Schedule source control needs an enabled state.')
    if (command.expectedRevision !== undefined && (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0)) {
      throw new CoreError('INVALID_INPUT', 'Schedule source revision must be a nonnegative integer.')
    }
    this.authorize(command.instanceId); identifier(command.commandId, 'commandId')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const identity = command.expectedRevision === undefined ? ['schedule-source-v1', command.enabled]
        : ['schedule-source-v2', command.enabled, command.expectedRevision]
      const fingerprint = createHash('sha256').update(canonicalJson(identity)).digest('hex')
      const receiptKey = `${family === 'task' ? 'task-source' : 'source'}:${command.commandId}`
      const prior = await tx.get<{ fingerprint: string; enabled: boolean }>('product-schedule-command', receiptKey)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This source control was reused for another state.')
        return { enabled: prior.enabled }
      }
      const current = await sourceStateIn(tx, family)
      if (command.expectedRevision !== undefined && command.expectedRevision !== (current?.revision ?? 0)) {
        throw new CoreError('CONFIG_REVISION_CONFLICT', 'The schedule source changed after this update was prepared.')
      }
      const revision = (current?.revision ?? 0) + Number((current?.enabled ?? true) !== command.enabled)
      const state = { enabled: command.enabled, revision, updatedAt: this.now() }
      if (!await tx.replace('product-schedule-source', sourceKey(family), state)) await tx.insert('product-schedule-source', sourceKey(family), state)
      await tx.insert('product-schedule-command', receiptKey, { fingerprint, enabled: command.enabled })
      return { enabled: command.enabled }
    })
  }

  async create(command: ScheduleCreate, family: ScheduleFamily = 'calendar'): Promise<ProductSchedule> {
    if (!command || Object.keys(command).some(field => !['instanceId', 'commandId', 'title', 'text', 'timezone', 'when', 'target'].includes(field))) {
      throw new CoreError('INVALID_INPUT', 'Creating a schedule accepts a title, request, timezone, timing and target.')
    }
    this.authorize(command.instanceId); identifier(command.commandId, 'commandId')
    if (typeof command.title !== 'string' || !command.title.trim() || Buffer.byteLength(command.title) > 120
      || typeof command.text !== 'string' || !command.text.trim() || Buffer.byteLength(command.text) > 32_768) {
      throw new CoreError('INVALID_INPUT', 'A schedule needs a bounded title and request.')
    }
    if (typeof command.timezone !== 'string' || !command.timezone || command.timezone.length > 128) throw new CoreError('INVALID_INPUT', 'Choose a timezone.')
    try { new Intl.DateTimeFormat('en-US', { timeZone: command.timezone }) }
    catch { throw new CoreError('INVALID_INPUT', 'The schedule timezone is not recognized.') }
    const when = validWhen(command.when)
    const target = command.target?.kind === 'proactive' && command.target.incident !== undefined
      ? { ...command.target, incident: normalizeProactiveIncident(command.target.incident) } : command.target
    const fields = ['kind', 'workspaceId', 'goalId', 'projectId', 'environmentId']
    if (!target || target.kind !== 'main' && target.kind !== 'work' && target.kind !== 'proactive'
      || target.kind === 'main' && Object.keys(target).some(field => !fields.includes(field))
      || target.kind === 'proactive' && Object.keys(target).some(field => !fields.includes(field) && field !== 'incident')
      || target.kind === 'work' && Object.keys(target).some(field => !['kind', 'workItemId', 'ticketId', 'conversationId'].includes(field))) {
      throw new CoreError('INVALID_INPUT', 'Choose Main, proactive rules or one authorized work item.')
    }
    if (target.kind === 'work') {
      identifier(target.workItemId, 'workItemId'); identifier(target.ticketId, 'ticketId')
      if (target.conversationId !== undefined) identifier(target.conversationId, 'conversationId')
    }
    const automation = target.kind === 'work' ? undefined : automationTarget(target)
    if (family === 'task' && target.kind === 'work') throw new CoreError('INVALID_INPUT', 'A scheduled task must target Main or proactive rules.')
    const id = `${family === 'task' ? 'task' : 'schedule'}-${createHash('sha256').update(JSON.stringify([this.instanceId, this.actorId, command.commandId])).digest('hex')}`
    const receiptKey = `${family === 'task' ? 'task-create' : 'create'}:${command.commandId}`
    const fingerprint = createHash('sha256').update(canonicalJson(command)).digest('hex')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<{ fingerprint: string; ruleId: string }>('product-schedule-command', receiptKey)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This schedule command was reused for different input.')
        const existing = await tx.get<ProductSchedule>('product-schedule', key(prior.ruleId))
        if (!existing) throw new CoreError('INCOMPLETE_STATE', 'The accepted schedule rule is missing.')
        return existing
      }
      if (automation) await automationWorkspaceIn(tx, automation)
      await this.authorizeTarget(tx, target)
      const createdAt = this.now()
      if (when.kind === 'at' && when.at <= createdAt) throw new CoreError('INVALID_INPUT', 'A one-time schedule must be in the future.')
      const rule: ProductSchedule = { ruleId: id, instanceId: this.instanceId, title: command.title.trim(), text: command.text.trim(),
        timezone: command.timezone, when: structuredClone(when), target: structuredClone(target), authorizedBy: this.actorId,
        status: 'active', createdAt, updatedAt: createdAt,
        nextAt: nextAt({ when, timezone: command.timezone, createdAt }, createdAt) }
      await tx.insert('product-schedule', key(id), rule)
      await tx.insert('product-schedule-command', receiptKey, { fingerprint, ruleId: id })
      return rule
    })
  }

  async cancel(command: { instanceId: string; commandId: string; ruleId: string }, family: ScheduleFamily = 'calendar') {
    if (!command || Object.keys(command).some(field => !['instanceId', 'commandId', 'ruleId'].includes(field))) throw new CoreError('INVALID_INPUT', 'Cancel one schedule by ID.')
    this.authorize(command.instanceId); identifier(command.commandId, 'commandId'); identifier(command.ruleId, 'ruleId')
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const commandKey = `${family === 'task' ? 'task-cancel' : 'cancel'}:${command.commandId}`
      const fingerprint = createHash('sha256').update(canonicalJson(['schedule-cancel-v1', command.ruleId])).digest('hex')
      const prior = await tx.get<{ fingerprint: string }>('product-schedule-command', commandKey)
      if (prior && prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This schedule cancellation was reused for a different rule.')
      const rule = await tx.get<ProductSchedule>('product-schedule', key(command.ruleId))
      if (!rule || rule.authorizedBy !== this.actorId || familyOf(rule.ruleId) !== family) throw new CoreError('NOT_FOUND', 'This schedule is unavailable.')
      if (rule.status === 'cancelled') {
        if (!prior) await tx.insert('product-schedule-command', commandKey, { fingerprint, ruleId: rule.ruleId })
        return rule
      }
      const next: ProductSchedule = { ...rule, status: 'cancelled', nextAt: undefined, updatedAt: this.now() }
      await tx.replace('product-schedule', key(rule.ruleId), next)
      if (!prior) await tx.insert('product-schedule-command', commandKey, { fingerprint, ruleId: rule.ruleId })
      return next
    })
  }

  async list(request: { instanceId: string }, family: ScheduleFamily | 'all' = 'calendar') {
    this.authorize(request?.instanceId)
    return this.storage.transaction(this.instanceId, async tx => {
      const items: ProductSchedule[] = []
      let after = ''
      for (let page = 0; page < 10; page++) {
        const batch = await tx.scan<ProductSchedule>('product-schedule', { limit: 100, after })
        items.push(...batch.items.map(entry => entry.value).filter(rule => rule.authorizedBy === this.actorId
          && (family === 'all' || familyOf(rule.ruleId) === family)))
        if (!batch.cursor) return { items }
        after = batch.cursor
      }
      throw new CoreError('SCHEDULE_LIMIT', 'Schedule history exceeds the 1000-rule budget.')
    })
  }

  async get(request: { instanceId: string; ruleId: string }, family: ScheduleFamily = 'calendar') {
    this.authorize(request?.instanceId); identifier(request.ruleId, 'ruleId')
    return this.storage.transaction(this.instanceId, async tx => {
      const rule = await tx.get<ProductSchedule>('product-schedule', key(request.ruleId))
      if (!rule || rule.authorizedBy !== this.actorId || familyOf(rule.ruleId) !== family) throw new CoreError('NOT_FOUND', 'This schedule is unavailable.')
      const occurrences: ScheduledOccurrence[] = []
      const recent: ScheduledOccurrence[] = []
      let historyTruncated = false
      for await (const page of occurrencePages(tx, rule.ruleId)) {
        recent.push(...page)
        if (recent.length > 1000) {
          historyTruncated = true
          recent.splice(0, recent.length - 1000)
        }
      }
      for (let occurrence of recent) {
          if (occurrence.proactiveRunIds?.length || occurrence.eventId && rule.target.kind === 'proactive') {
            const link = occurrence.eventId && await tx.get<{ ticketId: string }>('proactive-work-source', occurrence.eventId)
            const ticketIds: string[] = link ? [link.ticketId] : []
            const proactiveStates: NonNullable<ScheduledOccurrence['proactiveStates']> = []
            for (const runId of occurrence.proactiveRunIds ?? []) {
              const work = await tx.get<ProactiveWorkRecord>('proactive-work', runId)
              if (work?.ticketId && work.eventId === occurrence.eventId) {
                if (!ticketIds.includes(work.ticketId)) ticketIds.push(work.ticketId)
                if (work.workBriefId) occurrence = { ...occurrence, workBriefId: work.workBriefId }
              }
              const run = await tx.get<ProactiveRun>('proactive-run', runId)
              if (!run || run.eventId !== occurrence.eventId) continue
              if (run.automation) occurrence = { ...occurrence, automation: run.automation,
                mainId: run.automation.mainId, conversationId: run.automation.conversationId }
              proactiveStates.push({ runId, state: run.state, ...(run.reason && { reason: run.reason }),
                ...(run.automation && { automation: run.automation }) })
            }
            if (proactiveStates.length) occurrence = { ...occurrence, proactiveStates }
            if (ticketIds.length) occurrence = { ...occurrence, status: 'delegated', ticketIds }
            else {
              const waiting = proactiveStates.find(item => item.state === 'waiting' || item.state === 'observed'
                && (item.reason === 'AUTOMATION_DIRECTORY_REQUIRED' || item.reason === 'EXECUTION_PAUSED'))
              if (waiting) occurrence = { ...occurrence, status: 'waiting', ...(waiting.reason && { reason: waiting.reason }) }
              else if (proactiveStates.length && proactiveStates.every(item => item.state === 'suppressed' || item.state === 'stopped')) {
                occurrence = { ...occurrence, status: 'blocked', reason: proactiveStates[0]!.reason ?? 'PROACTIVE_REVOKED' }
              }
            }
          }
          if (occurrence.handoffId) {
            const handoff = await tx.get<{ state: string; workBriefId?: string; lastError?: string }>('main-source-handoff', occurrence.handoffId)
            const split = handoff?.workBriefId ? await tx.get<{ itemIds: string[] }>('work-split', handoff.workBriefId) : undefined
            const receipts = await Promise.all((split?.itemIds ?? []).map(id => tx.get<{ ticketId?: string; status?: string; reason?: string }>('work-receipt', id)))
            const rejection = receipts.find(receipt => receipt?.status === 'rejected')
            const reason = rejection?.reason ?? handoff?.lastError
            occurrence = { ...occurrence, status: rejection || handoff?.state === 'discarded' ? 'blocked'
              : handoff?.state === 'delegated' && receipts.some(receipt => receipt?.ticketId) ? 'delegated' : occurrence.status,
              ...(handoff?.workBriefId ? { workBriefId: handoff.workBriefId } : {}),
              ...(reason ? { reason } : {}),
              ticketIds: receipts.flatMap(receipt => receipt?.ticketId ? [receipt.ticketId] : []) }
          }
          const workItemIds = occurrence.workBriefId
            ? (await tx.get<{ itemIds: string[] }>('work-split', occurrence.workBriefId))?.itemIds ?? [] : []
          const outcomes = await Promise.all(workItemIds.map(id => tx.get<{ status: string }>('work-outcome', id)))
          const ticket = occurrence.ticketIds[0] ? await tx.get<{ constraint?: { kind: string }; state: string }>('ticket', occurrence.ticketIds[0]) : undefined
          const intent = occurrence.ticketIds[0] ? await tx.get<{ reason: string }>('intent', occurrence.ticketIds[0]) : undefined
          const executionStatus = ticket?.constraint?.kind ?? outcomes.find(outcome => outcome?.status)?.status ?? intent?.reason
          if (executionStatus) occurrence = { ...occurrence, executionStatus }
          occurrences.push(occurrence)
      }
      return { ...rule, occurrences, ...(historyTruncated && { historyTruncated }) }
    })
  }

  async tick(now = this.now()) {
    if (!Number.isSafeInteger(now)) throw new CoreError('INVALID_INPUT', 'A schedule tick needs a safe millisecond timestamp.')
    const enabled = new Map(await Promise.all((['calendar', 'task'] as const).map(async family =>
      [family, (await this.sourceState({ instanceId: this.instanceId }, family)).enabled] as const)))
    const { items: all } = await this.list({ instanceId: this.instanceId }, 'all')
    const items = all.filter(rule => enabled.get(familyOf(rule.ruleId)))
    const processed: ScheduledOccurrence[] = []
    for (const item of items.filter(rule => rule.status === 'active')) {
      const occurrence = await commandTransaction(this.storage, this.instanceId, async tx => {
        const rule = await tx.get<ProductSchedule>('product-schedule', key(item.ruleId))
        if (!rule || rule.status !== 'active' || rule.nextAt === undefined || rule.nextAt > now) return undefined
        const source = await sourceStateIn(tx, familyOf(rule.ruleId))
        if (source?.enabled === false || await schedulePaused(tx, rule.target)) return undefined
        const latest = latestDue(rule, now)
        if (latest > rule.nextAt) {
          const missed: ScheduledOccurrence = { ruleId: rule.ruleId, dueAt: rule.nextAt, throughAt: latest,
            status: 'missed', ticketIds: [], attempts: 0, updatedAt: this.now() }
          if (!await tx.get('product-schedule-occurrence', occurrenceKey(rule.ruleId, missed.dueAt))) {
            await tx.insert('product-schedule-occurrence', occurrenceKey(rule.ruleId, missed.dueAt), missed)
          }
        }
        if (rule.when.kind === 'at' && now - latest > catchUpMs) {
          const missed: ScheduledOccurrence = { ruleId: rule.ruleId, dueAt: latest, status: 'missed', ticketIds: [], attempts: 0, updatedAt: this.now() }
          if (!await tx.get('product-schedule-occurrence', occurrenceKey(rule.ruleId, latest))) {
            await tx.insert('product-schedule-occurrence', occurrenceKey(rule.ruleId, latest), missed)
          }
          await tx.replace('product-schedule', key(rule.ruleId), { ...rule, status: 'completed', nextAt: undefined, updatedAt: this.now() })
          return undefined
        }
        const due: ScheduledOccurrence = { ruleId: rule.ruleId, dueAt: latest, status: 'pending', ticketIds: [], attempts: 0, updatedAt: this.now(),
          ...(rule.target.kind === 'proactive' || rule.target.kind === 'main' && rule.target.workspaceId ? { sourceRevision: source?.revision ?? 0 } : {}) }
        if (!await tx.get('product-schedule-occurrence', occurrenceKey(rule.ruleId, latest))) {
          await tx.insert('product-schedule-occurrence', occurrenceKey(rule.ruleId, latest), due)
        }
        const upcoming = nextAt(rule, latest)
        await tx.replace('product-schedule', key(rule.ruleId), { ...rule, status: upcoming === undefined ? 'completed' : 'active', nextAt: upcoming, updatedAt: this.now() })
        return due
      })
      if (occurrence) processed.push(occurrence)
    }
    for (const rule of items) {
      const pending = await this.storage.transaction(this.instanceId, async tx => {
        const due: ScheduledOccurrence[] = []
        // History limits must never make later occurrences undiscoverable by a restarted poller.
        for await (const page of occurrencePages(tx, rule.ruleId)) {
          for (const entry of page) {
            if (entry.status === 'waiting' || entry.status === 'pending' || entry.status === 'failed' && entry.attempts < 3) due.push(entry)
          }
        }
        return due
      })
      for (const item of pending) {
        const claimed = await this.claim(item, now)
        if (!claimed) continue
        const { current, occurrence } = claimed
        try {
          const result = await this.deliver(current, occurrence)
          await this.updateOccurrence(occurrence, result)
        } catch (error) {
          const latest = await this.storage.transaction(this.instanceId, async tx => ({
            rule: await tx.get<ProductSchedule>('product-schedule', key(rule.ruleId)),
            source: await tx.get<{ enabled: boolean }>('product-schedule-source', sourceKey(familyOf(rule.ruleId))),
          }))
          let patch: Partial<ScheduledOccurrence>
          if (latest.rule?.status === 'cancelled') patch = { status: 'cancelled', reason: 'SCHEDULE_CANCELLED' }
          else if (current.target.kind === 'main' && current.target.workspaceId && directoryWait(error)) {
            patch = { status: 'waiting', attempts: occurrence.attempts - 1, reason: 'AUTOMATION_DIRECTORY_REQUIRED' }
          } else if (error instanceof CoreError && error.code === 'EXECUTION_PAUSED') {
            patch = { status: 'pending', attempts: occurrence.attempts - 1, reason: error.code }
          } else if (latest.source?.enabled === false) patch = { status: 'pending', reason: 'SCHEDULE_SOURCE_CLOSED' }
          else patch = { status: 'failed', reason: error instanceof CoreError ? error.code : 'DELIVERY_FAILED' }
          await this.updateOccurrence(occurrence, patch)
        }
      }
    }
    return { occurrences: processed }
  }

  private async claim(item: ScheduledOccurrence, tickAt: number) {
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const id = occurrenceKey(item.ruleId, item.dueAt)
      const current = await tx.get<ProductSchedule>('product-schedule', key(item.ruleId))
      const due = await tx.get<ScheduledOccurrence>('product-schedule-occurrence', id)
      const now = this.now()
      if (!current || current.authorizedBy !== this.actorId || !due || due.attempts !== item.attempts
        || !['pending', 'failed', 'waiting'].includes(due.status) || (due.leaseUntil ?? 0) > now) return
      if (current.status === 'cancelled') {
        await tx.replace('product-schedule-occurrence', id, { ...due, status: 'cancelled', reason: 'SCHEDULE_CANCELLED', updatedAt: now })
        return
      }
      const source = await sourceStateIn(tx, familyOf(current.ruleId))
      if (source?.enabled === false) return
      if (current.goal && !await goalActiveIn(tx, current.goal)) return
      if (current.target.kind === 'main' && current.target.workspaceId && tickAt - due.dueAt > catchUpMs) {
        await tx.replace('product-schedule-occurrence', id, { ...due, status: 'missed', reason: 'SCHEDULE_EXPIRED', updatedAt: now })
        return
      }
      if ((current.target.kind === 'proactive' || current.target.kind === 'main' && current.target.workspaceId)
        && due.sourceRevision !== (source?.revision ?? 0)) {
        await tx.replace('product-schedule-occurrence', id, { ...due, status: 'blocked', reason: 'SCHEDULE_SOURCE_CHANGED', updatedAt: now })
        return
      }
      if (await schedulePaused(tx, current.target)) return
      // A lost Host can retry the same source command after the lease expires.
      const occurrence = { ...due, attempts: due.attempts + 1, leaseUntil: now + 60_000, updatedAt: now }
      delete occurrence.reason
      await tx.replace('product-schedule-occurrence', id, occurrence)
      return { current, occurrence }
    })
  }

  private async updateOccurrence(occurrence: ScheduledOccurrence, patch: Partial<ScheduledOccurrence>) {
    await this.storage.transaction(this.instanceId, async tx => {
      const id = occurrenceKey(occurrence.ruleId, occurrence.dueAt)
      const current = await tx.get<ScheduledOccurrence>('product-schedule-occurrence', id)
      if (!current || current.attempts !== occurrence.attempts || current.leaseUntil !== occurrence.leaseUntil) return
      // A committed source receipt wins even if the delivery callback lost its response.
      const next = current.eventId ? current : { ...current, ...patch }
      delete next.leaseUntil
      await tx.replace('product-schedule-occurrence', id, { ...next, updatedAt: this.now() })
    })
  }
}
