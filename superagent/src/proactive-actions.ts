import { CoreError } from './model.js'
import { digest, operationFingerprint, type OperationRequest } from './operation-approval.js'
import type { ProactiveOptions, ProactiveRule, ProactiveRun } from './proactive.js'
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

/** The caller chooses a verified result. Neither its text nor the model supplies an action or destination. */
export function proactiveAction(run: ProactiveRun, rule: ProactiveRule): OperationRequest {
  return {
    operationId: `proactive-ticket:${digest([run.instanceId, run.id])}`,
    capability: 'proactive', resource: run.sourceInstanceId, action: 'establish-ticket', workItemId: run.id,
    params: { ruleId: run.ruleId, revision: run.ruleRevision, eventId: run.eventId, scope: rule.scope ?? null,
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
  options: Pick<ProactiveOptions, 'authorizeAction' | 'authorizeWork' | 'sourceAvailable'>) {
  const request = proactiveAction(run, rule)
  const fingerprint = operationFingerprint(request)
  if (run.authorization && (run.authorization.action !== request.action || run.authorization.fingerprint !== fingerprint
    || run.authorization.kind === 'rule' && rule.mode !== 'execute')) {
    throw new CoreError('PROACTIVE_REVOKED', 'The approved preparation or action changed.')
  }
  if (options.sourceAvailable && !options.sourceAvailable(run.sourceInstanceId, event.source.actorId)) {
    throw new CoreError('SOURCE_STOPPED', 'The original source is stopped.')
  }
  const owner = await tx.get<{ runId: string }>('proactive-work-source', event.id)
  const prefix = `${JSON.stringify(['event-work-ownership', event.id])}:`
  const ownership = await tx.scan('event-work-ownership', { after: prefix, limit: 1 })
  if (owner && owner.runId !== run.id || ownership.items[0]?.id.startsWith(prefix)) {
    throw new CoreError('WORK_ALREADY_OWNED', 'This event already belongs to existing work.')
  }
  if (!options.authorizeAction || !options.authorizeWork) {
    throw new CoreError('PROACTIVE_REVOKED', 'Work and operation authorization are required to establish a Ticket.')
  }
  await options.authorizeWork(tx, run, event)
  await options.authorizeAction(tx, request)
  return fingerprint
}
