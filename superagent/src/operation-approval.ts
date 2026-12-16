import { createHash } from 'node:crypto'
import { canonicalJson } from './commands.js'
import { CoreError, identifier } from './model.js'

export type OperationPolicyLevel = 'global' | 'workspace' | 'project' | 'work' | 'operation'
export type OperationDecision = 'allow' | 'confirm' | 'deny'
export type OperationRisk = 'low' | 'medium' | 'high'

export interface OperationRequest {
  operationId: string
  capability: string
  resource: string
  action: string
  params?: unknown
  parameters?: unknown
  workspaceId?: string
  projectId?: string
  workItemId?: string
  ticketId?: string
  assignmentId?: string
  generation?: string
  deviceId?: string
  risk?: OperationRisk
  mode?: 'review' | 'collaborative' | 'autonomous'
}

export type OperationParameter = null | boolean | number | string | OperationParameter[] | { [key: string]: OperationParameter }

export interface NormalizedOperationRequest extends Omit<OperationRequest, 'parameters' | 'params'> {
  params: OperationParameter
  risk: OperationRisk
}

export type OperationContext = Omit<NormalizedOperationRequest, 'params'>
export type OperationApprovalStatus = 'pending' | 'approved' | 'denied' | 'revoked' | 'used' | 'blocked'

export interface OperationIdentity {
  request: OperationContext
  parameterDigest: string
  fingerprint: string
}

export interface OperationApproval extends OperationIdentity {
  id: string
  operationId: string
  policyRevision: string
  status: OperationApprovalStatus
  reusable: boolean
  createdAt: number
  decidedAt?: number
  revokedAt?: number
  usedAt?: number
}

function text(value: unknown, label: string) {
  identifier(value, label)
  return value
}

function optionalText(value: unknown, label: string) {
  return value === undefined ? undefined : text(value, label)
}

export const highRiskActions = ['deploy', 'deploy-production', 'production-deploy', 'delete', 'delete-data',
  'close-issue', 'publish-pr', 'send', 'pay', 'purchase']

export function needsFirstConfirmation(action: string) {
  return ['comment', 'push'].includes(action.toLowerCase())
}

export function operationRequestOf(value: unknown): NormalizedOperationRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CoreError('INVALID_INPUT', 'An operation request is required.')
  const input = value as Record<string, unknown>
  const action = text(input.action, 'action')
  const risk = input.risk === undefined ? 'low' : input.risk
  if (risk !== 'low' && risk !== 'medium' && risk !== 'high') throw new CoreError('INVALID_INPUT', 'Choose a valid operation risk.')
  const mode = input.mode
  if (mode !== undefined && mode !== 'review' && mode !== 'collaborative' && mode !== 'autonomous') {
    throw new CoreError('INVALID_INPUT', 'Choose a valid operation mode.')
  }
  if (input.params !== undefined && input.parameters !== undefined) throw new CoreError('INVALID_INPUT', 'Supply one set of operation parameters.')
  const rawParams = input.params === undefined ? input.parameters : input.params
  // Capture the exact invocation before the first await. Only its digest goes to storage and the UI.
  const params: OperationParameter = JSON.parse(canonicalJson(rawParams === undefined ? {} : rawParams))
  const workspaceId = optionalText(input.workspaceId, 'workspaceId')
  const projectId = optionalText(input.projectId, 'projectId')
  const workItemId = optionalText(input.workItemId, 'workItemId')
  const ticketId = optionalText(input.ticketId, 'ticketId')
  const assignmentId = optionalText(input.assignmentId, 'assignmentId')
  const generation = optionalText(input.generation, 'generation')
  const deviceId = optionalText(input.deviceId, 'deviceId')
  return {
    operationId: text(input.operationId, 'operationId'), capability: text(input.capability, 'capability'),
    resource: text(input.resource, 'resource'), action, params, risk: highRiskActions.includes(action.toLowerCase()) ? 'high' : risk,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(workItemId === undefined ? {} : { workItemId }),
    ...(ticketId === undefined ? {} : { ticketId }),
    ...(assignmentId === undefined ? {} : { assignmentId }),
    ...(generation === undefined ? {} : { generation }),
    ...(deviceId === undefined ? {} : { deviceId }),
    ...(mode === undefined ? {} : { mode }),
  }
}

export function digest(value: unknown) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

export function operationIdentity({ params, ...request }: NormalizedOperationRequest): OperationIdentity {
  const parameterDigest = digest(params)
  return { request, parameterDigest, fingerprint: digest([request, parameterDigest]) }
}

export function operationFingerprint(request: OperationRequest) {
  return operationIdentity(operationRequestOf(request)).fingerprint
}

export function operationParameterDigest(request: OperationRequest) {
  return digest(operationRequestOf(request).params)
}

export function projectApprovalKey({ request, parameterDigest }: OperationIdentity) {
  // Only a new operation ID can vary when reusing an explicit project approval.
  const { operationId: _operationId, ...context } = request
  return `reuse:${digest([context, parameterDigest])}`
}
