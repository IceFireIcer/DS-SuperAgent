import { CoreError, identifier } from './model.js'

export interface WorkerNodeTarget {
  endpoint: string
  nodeId?: string
  candidates?: string[]
}

export interface WorkPlanOptions {
  workerNode?: WorkerNodeTarget
  delivery?: { kind: 'joint'; memberRefs: string[]; joinRef: string }
  isolation?: { kind: 'worktree'; baselineId: string; byRef?: Record<string, string> }
}

function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !fields.includes(key))) {
    throw new CoreError('INVALID_INPUT', 'Choose supported work plan options.')
  }
  return value as Record<string, unknown>
}

export function workPlanOptions(input: WorkPlanOptions): WorkPlanOptions {
  const options: WorkPlanOptions = {}
  if (input.workerNode !== undefined) {
    const { endpoint, nodeId, candidates } = object(input.workerNode, ['endpoint', 'nodeId', 'candidates'])
    if (typeof endpoint !== 'string' || !/^[a-f0-9]{64}$/u.test(endpoint) || nodeId !== undefined && candidates !== undefined) {
      throw new CoreError('INVALID_INPUT', 'Select one verified Worker model endpoint and a node or candidate list.')
    }
    if (nodeId !== undefined) identifier(nodeId, 'Worker node')
    if (candidates !== undefined) {
      if (!Array.isArray(candidates) || !candidates.length || candidates.length > 64 || new Set(candidates).size !== candidates.length) {
        throw new CoreError('INVALID_INPUT', 'Choose up to 64 distinct registered Worker nodes.')
      }
      for (const id of candidates) identifier(id, 'Worker node')
    }
    options.workerNode = { endpoint, ...(nodeId ? { nodeId } : {}), ...(candidates ? { candidates: [...candidates].sort() } : {}) }
  }
  if (input.delivery !== undefined) {
    const value = object(input.delivery, ['kind', 'memberRefs', 'joinRef'])
    if (value.kind !== 'joint' || !Array.isArray(value.memberRefs) || value.memberRefs.length < 1
      || value.memberRefs.length > 3 || new Set(value.memberRefs).size !== value.memberRefs.length) {
      throw new CoreError('INVALID_INPUT', 'Choose distinct joint delivery branches and one joining item.')
    }
    identifier(value.joinRef, 'joining work reference')
    for (const ref of value.memberRefs) identifier(ref, 'joint delivery reference')
    if (value.memberRefs.includes(value.joinRef)) throw new CoreError('INVALID_INPUT', 'The joining item must have its own reference.')
    options.delivery = { kind: 'joint', memberRefs: [...value.memberRefs].sort(), joinRef: value.joinRef }
  }
  if (input.isolation !== undefined) {
    const value = object(input.isolation, ['kind', 'baselineId', 'byRef'])
    if (value.kind !== 'worktree') throw new CoreError('INVALID_INPUT', 'Choose a registered worktree baseline.')
    identifier(value.baselineId, 'baselineId')
    const byRef: Record<string, string> = Object.create(null)
    if (value.byRef !== undefined) {
      if (!value.byRef || typeof value.byRef !== 'object' || Array.isArray(value.byRef) || Object.keys(value.byRef).length > 4) {
        throw new CoreError('INVALID_INPUT', 'Choose a baseline for each referenced repository.')
      }
      for (const [ref, id] of Object.entries(value.byRef)) {
        identifier(ref, 'work item reference')
        identifier(id, 'baselineId')
        byRef[ref] = id
      }
    }
    options.isolation = { kind: 'worktree', baselineId: value.baselineId,
      ...(Object.keys(byRef).length ? { byRef } : {}) }
  }
  return options
}

export function validateWorkPlanOptions(options: WorkPlanOptions, items: { ref?: string }[]) {
  const refs = new Set(items.flatMap(item => item.ref ? [item.ref] : []))
  const requested = Object.keys(options.isolation?.byRef ?? {})
  if (options.delivery) requested.push(...options.delivery.memberRefs, options.delivery.joinRef)
  if (requested.some(ref => !refs.has(ref))) throw new CoreError('INVALID_INPUT', 'Preserve every referenced work item in the accepted plan.')
}
