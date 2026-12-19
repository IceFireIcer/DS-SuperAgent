import type { ContextObservationRange, ContextTurnView } from './context-observations.js'
import type { AsyncTx } from './storage.js'
import type { MainWorkBrief } from './work-delegation.js'
import { observationId } from './work-observations.js'

type Measurement = ContextTurnView['remaining']
type Turn = Pick<ContextTurnView, 'id' | 'startSeq' | 'endSeq' | 'observedAt' | 'provider' | 'model'
  | 'windowTokens' | 'reserveTokens' | 'input' | 'output' | 'remaining'>

export type RoleContextReading = Measurement & {
  generation?: string
  turnId?: string
  startSeq?: number
  endSeq?: number
  observedAt?: number
  provider?: string
  model?: string
  windowTokens?: number
  previousWindowTokens?: number
  reserveTokens?: number
  input?: Measurement
  output?: Measurement
  workBriefId?: string
  briefTitle?: string
  observationId?: string
}

const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0

function reading(value: Measurement): Measurement {
  return (value?.kind === 'actual' || value?.kind === 'estimated') && count(value.tokens)
    ? { kind: value.kind, tokens: value.tokens } : { kind: 'unavailable' }
}

// Keep the retained request's window and accounting together. The currently configured route may have changed.
export function roleContextReading(turn: Turn, generation?: string | number, routerBriefId?: string): RoleContextReading {
  const remaining = reading(turn.remaining)
  const windowTokens = turn.windowTokens
  const validWindow = count(windowTokens) && windowTokens > 0
  return {
    ...(validWindow && remaining.kind !== 'unavailable' && remaining.tokens <= windowTokens
      ? remaining : { kind: 'unavailable' as const }),
    turnId: turn.id, startSeq: turn.startSeq, endSeq: turn.endSeq, observedAt: turn.observedAt,
    ...(generation === undefined ? {} : { generation: String(generation) }),
    ...(turn.provider ? { provider: turn.provider } : {}), ...(turn.model ? { model: turn.model } : {}),
    ...(validWindow ? { windowTokens } : {}), ...(count(turn.reserveTokens) ? { reserveTokens: turn.reserveTokens } : {}),
    input: reading(turn.input), output: reading(turn.output),
    ...(routerBriefId ? { workBriefId: routerBriefId,
      observationId: observationId({ version: 1, role: 'router', workBriefId: routerBriefId }) } : {}),
  }
}

interface RouterTurn {
  workBriefId: string
  routerSessionId?: string
  sessionId: string
  generation?: number
  status: string
  startSeq?: number
  endSeq?: number
}

// Earlier dispatch and delivery requests stored only the physical Router Session. Match the exact
// completed range recorded by delegation, never the most recent brief on the shared Session.
export function routerContextOwner(tx: AsyncTx, mainId: string, routerSessionId: string, range: ContextObservationRange) {
  const owners = new Map<string, string | null>()
  const loaded = new Set<string>()
  async function load(prefix: string) {
    let after = prefix
    for (let page = 0; page < 10; page++) {
      const result = await tx.scan<RouterTurn>('work-router-turn', { after, limit: 100 })
      for (const { id, value } of result.items) {
        if (!id.startsWith(prefix)) return
        if (!value.workBriefId || !id.startsWith(`${JSON.stringify(['work-router-turn', value.workBriefId])}:`)
          || value.routerSessionId && value.routerSessionId !== routerSessionId || value.sessionId !== range.sessionId
          || value.generation !== range.generation || !['completed', 'failed'].includes(value.status)
          || !count(value.startSeq) || !count(value.endSeq)) continue
        const key = `${value.startSeq}:${value.endSeq}`
        const previous = owners.get(key)
        owners.set(key, previous === undefined || previous === value.workBriefId ? value.workBriefId : null)
      }
      if (!result.cursor?.startsWith(prefix)) return
      after = result.cursor
    }
  }
  return async (turn: Pick<Turn, 'startSeq' | 'endSeq'> & { workBriefId?: string }) => {
    const prefix = turn.workBriefId ? `${JSON.stringify(['work-router-turn', turn.workBriefId])}:` : ''
    if (!loaded.has('') && !loaded.has(prefix)) {
      await load(prefix)
      loaded.add(prefix)
    }
    const id = owners.get(`${turn.startSeq}:${turn.endSeq}`)
    if (!id || turn.workBriefId && id !== turn.workBriefId) return
    const brief = await tx.get<MainWorkBrief>('work-brief', id)
    if (brief?.id === id && brief.instanceId === tx.instanceId && brief.mainId === mainId
      && brief.routerSessionId === routerSessionId) return brief
  }
}
