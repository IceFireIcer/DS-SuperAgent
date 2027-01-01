import { CoreError } from './model.js'
import { digest, operationFingerprint, type OperationRequest } from './operation-approval.js'
import type { ProactiveCandidate, ProactiveOptions, ProactiveRule, ProactiveRun } from './proactive.js'
import { authorizedScheduleEvent } from './product-schedules.js'
import type { CredentialResourceView } from './resource-credentials.js'
import { isCurrentSourceEvent, type SourceEvent } from './source-events.js'
import type { AsyncTx } from './storage.js'

export interface ProactiveApproval { commandId: string; runId: string; expectedRevision: number }
export type ProactiveAuthorization = {
  action: 'establish-ticket'
  fingerprint: string
  authorizedAt: number
} & ({ kind: 'rule' } | { kind: 'approval'; actorId: string; commandId: string })

export function matchesProactiveRule(rule: ProactiveRule, candidate: ProactiveCandidate) {
  const { match } = rule
  return rule.enabled && (!match.sourceInstanceIds || match.sourceInstanceIds.includes(candidate.sourceInstanceId))
    && (!candidate.scheduleActorId || match.sourceInstanceIds?.length === 1)
    && match.actorKinds.includes(candidate.authorKind) && match.addressing.includes(candidate.addressing)
    && (!match.textPattern || new RegExp(match.textPattern, 'iu').test(candidate.text))
}

/** A poller can remain healthy until its next request after a source grant was revoked. */
export async function proactiveSourceGrant(tx: AsyncTx, sourceId: string) {
  const kind = sourceId.startsWith('github:') ? 'product-github-credential'
    : sourceId.startsWith('feishu:') ? 'product-feishu-credential' : undefined
  if (!kind) return undefined
  const selected = await tx.get<{ resourceId: string | null; updatedAt: number }>(kind, sourceId)
  if (!selected?.resourceId) return undefined
  const resource = await tx.get<CredentialResourceView>('resource-credential', selected.resourceId)
  const grant = resource?.grants.find(item => item.scope.role === 'main' && item.scope.sourceInstanceId === sourceId
    && !item.scope.workItemId && !item.scope.environmentId && item.purposes.includes('source'))
  if (resource?.status !== 'active' || !grant) return null
  return digest([selected.resourceId, selected.updatedAt ?? null, grant.id])
}

export async function ownedByOtherWork(tx: AsyncTx, eventId: string, runId?: string) {
  const owner = await tx.get<{ runId: string }>('proactive-work-source', eventId)
  if (owner && owner.runId !== runId || await tx.get('event', eventId)) return true
  const prefix = `${JSON.stringify(['event-work-ownership', eventId])}:`
  const ownership = await tx.scan('event-work-ownership', { after: prefix, limit: 1 })
  return !!ownership.items[0]?.id.startsWith(prefix)
}

/** The caller chooses a verified result. Neither its text nor the model supplies an action or destination. */
export function proactiveAction(run: ProactiveRun, rule: ProactiveRule): OperationRequest {
  return {
    operationId: `proactive-ticket:${digest([run.instanceId, run.id])}`,
    capability: 'proactive', resource: run.sourceInstanceId, action: 'establish-ticket', workItemId: run.id,
    params: { ruleId: run.ruleId, revision: run.ruleRevision, eventId: run.eventId, scope: rule.scope ?? null,
      ...(run.automation && { automation: run.automation }),
      ...(run.incidentId ? { incidentId: run.incidentId, facts: run.text } : {}),
      summary: run.summary ?? null, evidence: run.evidence ?? null, artifacts: run.artifacts ?? [],
      maxArtifactBytes: rule.budget.maxArtifactBytes ?? 5 * 1024 * 1024 },
  }
}

export async function currentProactiveSource(tx: AsyncTx, run: ProactiveRun) {
  const event = await tx.get<SourceEvent>('source-event', run.eventId)
  if (!event || !await isCurrentSourceEvent(tx, event) || event.source.sourceInstanceId !== run.sourceInstanceId
    || event.authorId !== run.authorId || event.authorKind !== run.authorKind || event.addressing !== run.addressing
    || event.threadId !== run.threadId || event.objectId !== run.objectId || event.text?.slice(0, 4096) !== run.text) {
    throw new CoreError('SOURCE_NOT_CURRENT', 'The preparation source event is no longer current and verified.')
  }
  if (run.scheduleActorId !== undefined) {
    await authorizedScheduleEvent(tx, event, run.scheduleActorId, 'proactive')
  } else if (event.source.kind === 'schedule') {
    throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Only a product schedule can authorize scheduled work.')
  }
  const grant = await proactiveSourceGrant(tx, run.sourceInstanceId)
  if (grant === null || grant !== run.sourceGrant) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'The selected source grant changed.')
  return event
}

export async function checkProactiveAction(tx: AsyncTx, run: ProactiveRun, rule: ProactiveRule, event: SourceEvent,
  options: Pick<ProactiveOptions, 'authorizeAction' | 'authorizeWork' | 'sourceAvailable'>, reservation = run) {
  if (run.id !== reservation.id || run.incidentId !== reservation.incidentId || run.ruleId !== rule.id
    || run.eventId !== event.id || run.sourceInstanceId !== event.source.sourceInstanceId) {
    throw new CoreError('PROACTIVE_REVOKED', 'The source does not authorize this preparation.')
  }
  const request = proactiveAction(run, rule)
  // The local approval seals the original result. Operation policy always sees the live source and its own rule.
  const fingerprint = operationFingerprint(proactiveAction(reservation, rule))
  if (reservation.authorization && (reservation.authorization.action !== request.action || reservation.authorization.fingerprint !== fingerprint
    || reservation.authorization.kind === 'rule' && rule.mode !== 'execute')) {
    throw new CoreError('PROACTIVE_REVOKED', 'The approved preparation or action changed.')
  }
  if (options.sourceAvailable && !options.sourceAvailable(run.sourceInstanceId, event.source.actorId)) {
    throw new CoreError('SOURCE_STOPPED', 'The original source is stopped.')
  }
  if (await ownedByOtherWork(tx, event.id, run.id)) {
    throw new CoreError('WORK_ALREADY_OWNED', 'This event already belongs to existing work.')
  }
  if (!options.authorizeAction || !options.authorizeWork) {
    throw new CoreError('PROACTIVE_REVOKED', 'Work and operation authorization are required to establish a Ticket.')
  }
  await options.authorizeWork(tx, run, event)
  await options.authorizeAction(tx, request)
  return fingerprint
}
