import type { CapabilityId, HostCapabilities } from './capability-locations.js'

export class CoreError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'CoreError' }
}

export type PathGrantOperation = 'read' | 'write' | 'search' | 'command'
export interface PathGrant {
  path: string
  operations: PathGrantOperation[]
}

export type SourceKind = 'desktop' | 'github' | 'feishu' | 'schedule' | 'im'
export interface Source {
  kind: SourceKind
  sourceInstanceId: string
  actorId: string
}

export interface DesktopSource {
  kind?: SourceKind
  sourceInstanceId: string
  actorId: string
  allowedActorIds: string[]
  /** Actors allowed to submit trusted behavior-configuration instructions; never inferred from source text. */
  authoringActorIds?: string[]
  /** Product capabilities provided by this Host, never by a remote Environment. */
  hostCapabilities?: HostCapabilities
  allowedThreadIds?: string[]
  allowedThreadPrefixes?: string[]
  versionOrder?: 'sequence' | 'opaque'
  intake?: IntakePolicy
}

export type IntakeActorKind = 'human' | 'bot' | 'ci' | 'system'
export type IntakeAddressing = 'direct' | 'mention' | 'ambient'
export interface IntakeRule { id: string; actorKinds: IntakeActorKind[]; addressing: IntakeAddressing[]; mode: 'explicit' | 'inferred' }
export interface IntakeAssessment { eventId: string; outcome: 'accept' | 'reject'; reason: string; evidence?: string; capabilities?: CapabilityId[] }
export interface IntakePolicy {
  mode?: 'off' | 'observe' | 'auto'
  classificationPrompt?: string
  classificationMaxTokens?: number
  maxBatchSize: number
  maxQueuedEvals?: number
  maxAttempts: number
  timeoutMs: number
  allowedRequesterIds: string[]
  allowedBotActorIds: string[]
  selfActorIds?: string[]
  rules: IntakeRule[]
  assess?: (events: Record<string, unknown>[], signal: AbortSignal, onDelivered: () => Promise<void>,
    revalidate?: () => Promise<void>) => Promise<IntakeAssessment[]>
}

export interface SubmitRequest {
  commandId: string
  eventId: string
  text: string
  mode?: 'explicit'
  execution?: 'local'
  environmentId?: string
  target?: 'local-only' | 'remote-only' | 'auto'
  capabilities?: CapabilityId[]
}

export interface Receipt {
  instanceId: string
  ticketId: string
  triggerId: string
  acceptedCommandId: string
  status: 'pending'
}

export interface Work {
  trigger: { workspace?: import('./product-workspaces.js').WorkspaceSnapshot; id: string; instanceId: string; source: Source; eventId: string; text: string; environmentId?: string; target?: 'local-only' | 'remote-only' | 'auto'; targetSource?: 'default' | 'ticket' | 'explicit'; capabilities?: CapabilityId[]; threadId?: string; nativeVersion?: { order: 'sequence' | 'opaque'; value: string }; nativeImages?: import('@deepseek-ai/dsh-attachment').ImageAttachmentRef[];
    expectedPairedAt?: number; pathGrants?: PathGrant[]; pathGrantVersion?: number;
    workerNode?: import('./work-plan-options.js').WorkerNodeTarget
    proactive?: { runId: string; sourceInstanceId: string; sourceEventId: string; ruleRevision: number; maxArtifactBytes: number };
    deliveryOrigin?: { sourceEventId: string; source: Source; authorId: string; eventId: string; threadId?: string; nativeVersion: { order: 'sequence' | 'opaque'; value: string }; reference: string } }
  decision: { id: string; instanceId: string; triggerId: string; outcome: 'accept'; policyVersion: string }
  mandate: { id: string; instanceId: string; decisionId: string; scope: string; strength: 'explicit' | 'inferred'; environment: 'local' | 'remote' | 'auto'; capabilities?: CapabilityId[] }
  ticket: { id: string; instanceId: string; mandateId: string; triggerId: string; state: 'open' | 'ended'; directionVersion?: number; constraint?: { kind: 'stopped' | 'waiting-human'; attentionId?: string; stopId?: string; reason?: string } }
  intent: { id: string; instanceId: string; ticketId: string; state: 'pending' | 'running' | 'ready'; reason: 'worker-not-enabled' | 'router-pending' | 'worker-running' | 'worker-idle' | 'worker-handback' | 'worker-background' | 'worker-failed' | 'ready-report' | 'setup-failed' | 'setup-pending' | 'followup-pending' | 'waiting-human' | 'stopping' | 'stopped' | 'slot-queued' | 'slot-priority-waiting' | 'environment-waiting' | 'recovery-exhausted' | 'recovery-pending' | 'recovery-blocked' | 'context-rollover' | 'handoff-pending'; failure?: { code?: string; message: string; failedAt: number; assignmentId: string }; environment: 'local' | 'remote' | 'auto' }
}

/** The verified original audience, independent of the source that executes the Ticket. */
export function triggerDeliveryTarget(trigger: Work['trigger']) {
  const origin = trigger.deliveryOrigin
  return origin ? { source: { ...origin.source, actorId: origin.authorId }, eventId: origin.eventId, ...(origin.threadId ? { threadId: origin.threadId } : {}) }
    : { source: trigger.source, eventId: trigger.eventId, ...(trigger.threadId ? { threadId: trigger.threadId } : {}) }
}

export interface CommandRecord { fingerprint: string; receipt: Receipt }
export interface EventRecord { fingerprint: string; receipt: Receipt }

const coreRecordKinds = ['trigger', 'decision', 'mandate', 'ticket', 'intent', 'command', 'event', 'effect', 'effect-key', 'effect-meta', 'effect-receipt', 'assignment', 'assignment-history', 'report', 'report-history', 'session', 'delivery', 'delivery-history', 'delivery-meta', 'setup', 'setup-retry', 'source-event', 'source-object', 'source-command', 'source-mode', 'source-members', 'source-members-history', 'eval', 'eval-command', 'eval-dismissal', 'policy-reevaluation', 'thread-subscription', 'ticket-thread-subscription', 'work-input', 'pending-input', 'work-fanout', 'work-fanout-target', 'work-ownership', 'event-work-ownership', 'work-note', 'work-note-meta', 'work-command', 'work-requeue', 'subscription-decision', 'recovery-decision', 'retry-decision', 'session-rollover', 'role-config', 'role-config-history', 'role-config-use', 'role-config-use-recent', 'role-config-use-meta', 'execution-policy', 'execution-policy-history', 'execution-selection', 'handoff-copy', 'handoff-copy-history', 'handoff-state', 'handoff-history', 'channel-cursor', 'schedule-state', 'schedule-rule', 'schedule-rule-history', 'schedule-occurrence', 'delivery-target', 'delivery-target-decision', 'delivery-condition', 'delivery-condition-history', 'proactive-rule', 'proactive-rule-history', 'proactive-run', 'attention', 'attention-head', 'attention-meta', 'stop-state', 'stop-head', 'stop-history', 'resume-decision', 'policy-state', 'policy-history', 'processing-state', 'execution-slot', 'execution-slot-meta', 'status-report', 'status-history', 'job', 'remote-job', 'job-command', 'job-active', 'preview', 'preview-command', 'preview-history', 'subagent', 'subagent-command', 'background', 'session-meta', 'session-event', 'session-writer', 'host-lease', 'host-takeover', 'client', 'client-command', 'client-event', 'client-event-key', 'client-journal', 'watchdog-state', 'supervisor-observation', 'supervisor-proposal', 'behavior-instruction', 'config-draft'] as const
export const recordKinds = [...coreRecordKinds, 'main-state', 'main-message', 'main-command', 'main-message-command',
  'main-conversation', 'main-conversation-title', 'main-conversation-command', 'main-session-link',
  'conversation-organization', 'conversation-reading', 'conversation-organization-command', 'activity-cursor',
  'product-schedule', 'product-schedule-command', 'product-schedule-occurrence', 'product-schedule-source', 'proactive-control', 'proactive-notice', 'proactive-candidate', 'proactive-work', 'proactive-work-source',
  'product-goal', 'product-goal-round', 'product-report', 'product-report-receipt',
  'main-turn-stop', 'main-turn-stop-command', 'main-update-command', 'main-active-command', 'main-reconcile-command',
  'main-health', 'runtime-device-health', 'main-source-handoff', 'main-source-command', 'main-source-reply', 'main-source-rollover', 'main-session-rollover',
  'work-brief', 'work-brief-command', 'work-review', 'work-adjustment', 'work-adjustment-message',
  'work-split', 'work-plan-conflict', 'work-plan-conflict-head', 'work-item', 'work-item-ticket', 'work-receipt',
  'work-dependency-release',
  'worktree-baseline', 'worktree-checkout', 'work-integration', 'work-verification', 'work-joint',
  'work-plan-command', 'work-plan-revision',
  'work-template', 'work-template-version', 'work-template-command',
  'work-ticket', 'work-router-binding', 'work-router-turn', 'work-router-state', 'work-router-handoff', 'work-follow-up', 'work-follow-up-command', 'work-update', 'work-update-head',
  'work-attention-answer', 'work-outcome', 'instance-directory', 'instance-directory-command', 'product-directory',
  'project-index',
  'context-checkpoint',
  'work-checkpoint', 'usage-budget',
  'execution-pause',
  'proactive-incident', 'proactive-evidence', 'operation-receipt',
  'background-budget', 'context-observation',
  'workspace-registry', 'operation-policy', 'auxiliary-model', 'auxiliary-usage', 'context-evidence', 'product-remote-environment', 'product-remote-environment-command',
  'resource-credential', 'resource-command', 'resource-request', 'resource-vault-intent', 'resource-rotation-intent', 'product-attachment',
    'browser-resource', 'browser-command', 'browser-grant', 'browser-lease', 'browser-operation', 'browser-control',
    'browser-import', 'browser-import-command', 'browser-import-source',
  'product-feishu-credential', 'product-feishu-credential-command', 'product-github-credential', 'product-github-credential-command',
  'product-mcp-selection', 'product-mcp-command', 'worker-mcp-call', 'worker-mcp-block', 'worker-mcp-denial', 'worker-mcp-activity',
  'connector-services', 'connector-service-command',
  'role-preset', 'role-preset-version', 'role-preset-image', 'role-preset-command', 'role-preset-preview',
  'worker-profile', 'worker-profile-version', 'worker-profile-command', 'worker-profile-selection', 'worker-model-routing',
  'worker-node', 'worker-node-command', 'worker-node-run', 'worker-node-event', 'worker-node-session',
  'role-preset-import', 'role-preset-review', 'role-preset-source', 'role-preset-application', 'supervisor-run', 'supervisor-cursor-key',
  'product-memory', 'product-memory-command', 'product-memory-access', 'product-memory-proposal', 'external-memory-grant',
  'product-memory-import', 'product-memory-import-item', 'product-memory-import-source', 'product-credential-import',
  'product-credential-import-command', 'main-work-direction', 'capability-definition', 'capability-command', 'capability-turn',
  'product-im-account', 'im-main-address', 'product-connectors-state', 'product-connectors-command', 'product-mailbox-reply',
  'phone-link-settings', 'browser-plugin-selection', 'computer-policy'] as const
export type RecordKind = typeof recordKinds[number]

export function identifier(value: unknown, label: string): asserts value is string {
  const hasInvalidCharacter = typeof value === 'string' && Array.from(value).some(character => {
    const code = character.codePointAt(0)!
    return code < 32 || code === 127 || code >= 0xd800 && code <= 0xdfff
  })
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > 512 || hasInvalidCharacter) {
    throw new CoreError('INVALID_INPUT', `${label} must be a well-formed nonempty identifier of at most 512 bytes without control characters.`)
  }
}
