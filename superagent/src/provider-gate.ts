// Adapted from DS Bot v0.4.14 host/provider-gate.js and host/overload.js.
// The product already owns the Session role, recovery phase and authority checks.
import type { Context } from '@deepseek-ai/cordis'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { NativeSessionRequest } from './native-sessions.js'

const DEFAULT_RECOVERY_WINDOW_MS = 60_000
const CONGESTION_CODES = new Set(['TIMEOUT', 'RATE_LIMIT', 'SERVER', 'TRANSPORT'])

interface Classification { priority: number; isResume: boolean }
interface Entry { isResume: boolean; epoch: number; peakConcurrency: number }
interface Waiter extends Classification {
  seq: number
  signal: AbortSignal | undefined
  resolve(value: Entry | undefined): void
  cleanup(): void
}
interface ProviderState {
  limit: number
  inFlight: number
  resumeInFlight: number
  cleanStreak: number
  lastCongestedAt: number
  congestedEpoch: number
  active: Set<Entry>
  queue: Waiter[]
}

type Failure = {
  code?: string; status?: number; message?: string; providerCode?: string; errorCode?: string; type?: string
  error?: { code?: string; type?: string }
}

// Explicit auth/quota/billing signals (including explicit HTTP/status 401/402/403)
// always take precedence so non-standard provider errors are never misclassified as
// transient server overload (#2555).
const NON_OVERLOAD_INDICATOR = /\b(?:insufficient_quota|quota|billing|unauthorized|invalid[_\s-]?api[_\s-]?key|api[_\s-]?key\s+(?:is\s+)?invalid|authentication\s+fail(?:ed|ure)?|payment\s+required|credit\s+balance|out\s+of\s+(?:quota|balance|credits?)|usage\s+limit\s+exceeded)\b|(?:^(?:401|402|403)(?:\s|:|$)|\b(?:http(?:\/\d(?:\.\d)?)?\s+|status(?:[\s_-]*code)?\s*[:=(]?\s*|(?:error|code|returned)\s*[:=(]?\s*)(?:401|402|403)(?=$|[\s:,)\]]|\.(?:\s|$)))/i
const NON_OVERLOAD_STATUSES = new Set([401, 402, 403])
const NON_OVERLOAD_CODES = new Set([
  'AUTH', 'QUOTA', 'ACCOUNT_QUOTA', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL',
  'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_SIGNED_OUT', 'ACCOUNT_TOKEN_INVALID',
  'LOCAL_AGENT_QUOTA', 'LOCAL_AGENT_SIGNIN', 'LOCAL_AGENT_MISSING',
  'CONTENT_POLICY', 'CONTENT_REFUSED', 'INPUT_CONTENT_BLOCKED', 'INVALID_REQUEST', 'INVALID_CONFIG',
  'CONTEXT_WINDOW_EXCEEDED', 'IMAGE_REQUEST_TOO_LARGE', 'REQUEST_TOO_LARGE', 'TOOL_HISTORY_INVALID',
  'UNKNOWN_MODEL', 'MODEL_UNSUPPORTED', 'UNSUPPORTED_CONTENT',
])
const OVERLOAD_STATUSES = new Set([503, 529])
const OVERLOAD_PROVIDER_CODES = new Set(['overloaded_error', 'service_unavailable'])
// Narrow text matching to explicit capacity/overload phrases, provider error
// codes, or HTTP/status-prefixed 503/529 (never bare 503 inside paths/ids such as 503/model.json).
const OVERLOAD_MESSAGE = /\b(?:overloaded_error|service_unavailable|service\s+(?:is\s+)?(?:temporarily\s+)?unavailable|overloaded|at\s+capacity|server(?:s)?\s+(?:is|are)\s+(?:currently\s+)?busy|high\s+demand|temporarily\s+overloaded)\b|(?:^(?:503|529)(?:\s|:|$)|\b(?:http(?:\/\d(?:\.\d)?)?\s+|status(?:[\s_-]*code)?\s*[:=(]?\s*|(?:error|code|returned)\s*[:=(]?\s*)(?:503|529)(?=$|[\s:,)\]]|\.(?:\s|$)))/i

/**
 * Whether an error/failure represents a temporary provider capacity/overload
 * condition, prioritizing structured HTTP status (503/529) and provider error
 * codes while giving explicit auth/quota/billing indicators precedence. A nested
 * upstream error body (`error.error.type` / `error.error.code`, the shape many
 * providers echo inside their JSON-RPC or SDK errors) is checked as well.
 */
function isOverloadFailure(error: Failure) {
  if (error == null || typeof error !== 'object') return false
  const rawCode = typeof error.code === 'string' ? error.code : ''
  const status = typeof error.status === 'number' ? error.status : undefined
  const raw = typeof error.message === 'string' ? error.message.trim() : ''
  if (NON_OVERLOAD_CODES.has(rawCode) || (status !== undefined && NON_OVERLOAD_STATUSES.has(status))) return false
  if (raw !== '' && NON_OVERLOAD_INDICATOR.test(raw)) return false
  if (rawCode === 'LOCAL_AGENT_BUSY') return true
  if (status !== undefined && OVERLOAD_STATUSES.has(status)) return true
  const nested = error.error !== null && typeof error.error === 'object' ? error.error : undefined
  for (const field of [error.providerCode, error.errorCode, error.type, nested?.type, nested?.code]) {
    if (typeof field === 'string' && OVERLOAD_PROVIDER_CODES.has(field.trim().toLowerCase())) return true
  }
  return raw !== '' && OVERLOAD_MESSAGE.test(raw)
}

function congestionKind(failure: Failure) {
  if (failure === undefined || failure === null) return undefined
  const code = failure.code === 'PI_AI_ERROR' && isOverloadFailure(failure)
    ? 'SERVER'
    : failure.code ?? ''
  if (!CONGESTION_CODES.has(code)) return undefined
  return code === 'TIMEOUT' ? 'timeout' : 'overload'
}

function classifyRequest(request?: NativeSessionRequest): Classification {
  if (!request) return { priority: 2, isResume: false }
  const isResume = request.phase === 'host-takeover' || request.phase === 'resume'
    || request.messageId?.startsWith('main-continue:') === true || request.messageId?.startsWith('main-source-recovery:') === true
  if (isResume || request.usageScope?.lane === 'background') return { priority: 2, isResume }
  const interactive = request.role === 'main' && request.source?.kind !== 'superagent-relay'
  return { priority: interactive ? 0 : 1, isResume: false }
}

export function abortedChunk(message = 'Request aborted'): StreamChunk {
  return {
    type: 'finish',
    reason: {
      kind: 'aborted',
      failure: { code: 'ABORTED', message },
    },
  }
}

const gates = new WeakMap<Context, ReturnType<typeof createProviderGate>>()

export function providerGate(context: Context) {
  let gate = gates.get(context)
  if (!gate) {
    gate = createProviderGate()
    gates.set(context, gate)
  }
  return gate
}

function createProviderGate() {
  const providers = new Map<string, ProviderState>()
  let nextSeq = 0
  const stateOf = (provider: string) => {
    let state = providers.get(provider)
    if (state === undefined) {
      state = {
        limit: Infinity,
        inFlight: 0,
        resumeInFlight: 0,
        cleanStreak: 0,
        lastCongestedAt: 0,
        congestedEpoch: 0,
        active: new Set(),
        queue: [],
      }
      providers.set(provider, state)
    }
    return state
  }

  const maybeRecoverIdle = (state: ProviderState) => {
    if (Number.isFinite(state.limit)
      && state.inFlight === 0
      && state.queue.length === 0
      && state.lastCongestedAt > 0
      && Date.now() - state.lastCongestedAt >= DEFAULT_RECOVERY_WINDOW_MS) {
      state.limit = Infinity
      state.cleanStreak = 0
      state.lastCongestedAt = 0
    }
  }

  const canAdmit = (state: ProviderState, isResume: boolean) => {
    if (state.inFlight >= state.limit) return false
    if (isResume && state.resumeInFlight >= 1) return false
    return true
  }

  const admitEntry = (state: ProviderState, isResume: boolean) => {
    state.inFlight += 1
    if (isResume) state.resumeInFlight += 1
    const entry = {
      isResume,
      epoch: state.congestedEpoch,
      peakConcurrency: state.inFlight,
    }
    state.active.add(entry)
    for (const active of state.active) {
      if (state.inFlight > active.peakConcurrency) active.peakConcurrency = state.inFlight
    }
    return entry
  }

  const drain = (state: ProviderState) => {
    maybeRecoverIdle(state)
    while (state.queue.length > 0) {
      let pickedIndex = -1
      for (let i = 0; i < state.queue.length; i += 1) {
        const candidate = state.queue[i]!
        if (!canAdmit(state, candidate.isResume)) continue
        if (pickedIndex === -1) {
          pickedIndex = i
          continue
        }
        const best = state.queue[pickedIndex]!
        if (candidate.priority < best.priority || (candidate.priority === best.priority && candidate.seq < best.seq)) {
          pickedIndex = i
        }
      }
      if (pickedIndex === -1) break
      const waiter = state.queue.splice(pickedIndex, 1)[0]!
      waiter.cleanup()
      if (waiter.signal?.aborted) {
        waiter.resolve(undefined)
        continue
      }
      const entry = admitEntry(state, waiter.isResume)
      waiter.resolve(entry)
    }
  }

  const acquire = (state: ProviderState, { priority, isResume }: Classification, signal?: AbortSignal) => {
    maybeRecoverIdle(state)
    if (signal?.aborted) return Promise.resolve(undefined)
    if (canAdmit(state, isResume)) {
      const entry = admitEntry(state, isResume)
      return Promise.resolve(entry)
    }
    return new Promise<Entry | undefined>((resolve) => {
      const waiter = {
        priority,
        isResume,
        seq: ++nextSeq,
        signal,
        resolve,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      }
      function onAbort() {
        const idx = state.queue.indexOf(waiter)
        if (idx !== -1) state.queue.splice(idx, 1)
        waiter.cleanup()
        resolve(undefined)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      state.queue.push(waiter)
    })
  }

  const recordSuccess = (state: ProviderState) => {
    if (!Number.isFinite(state.limit)) return
    state.cleanStreak += 1
    if (state.cleanStreak >= Math.max(2, state.limit)) {
      state.limit += 1
      state.cleanStreak = 0
    }
  }

  const recordFailure = (state: ProviderState, entry: Entry, failure: Failure) => {
    const kind = congestionKind(failure)
    if (kind === undefined || entry.peakConcurrency < 2) return
    state.lastCongestedAt = Date.now()
    state.cleanStreak = 0
    if (entry.epoch < state.congestedEpoch && (kind !== 'timeout' || state.limit <= 1)) return
    const base = Number.isFinite(state.limit) ? Math.min(state.limit, entry.peakConcurrency) : entry.peakConcurrency
    const nextLimit = kind === 'timeout' ? 1 : Math.max(1, Math.floor(base / 2))
    state.congestedEpoch += 1
    state.limit = Number.isFinite(state.limit) ? Math.min(state.limit, nextLimit) : nextLimit
  }

  type Read = { aborted: true } | { aborted: false; result: IteratorResult<StreamChunk> }
  const nextWithAbort = (iterator: AsyncIterator<StreamChunk>, signal?: AbortSignal): Promise<Read> => {
    if (signal === undefined) {
      return iterator.next().then(result => ({ aborted: false, result }))
    }
    if (signal.aborted) return Promise.resolve({ aborted: true })
    return new Promise<Read>((resolve, reject) => {
      const onAbort = () => resolve({ aborted: true })
      signal.addEventListener('abort', onAbort, { once: true })
      iterator.next().then(
        (result) => {
          signal.removeEventListener('abort', onAbort)
          resolve({ aborted: false, result })
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  // SuperAgent revalidates authority and reserves the actual attempt after admission.
  async function admit(options: { provider: string; signal?: AbortSignal }, request?: NativeSessionRequest) {
    const { provider, signal } = options
    const state = stateOf(provider)
    const entry = await acquire(state, classifyRequest(request), signal)
    if (!entry) return undefined

    const stream = async function* (next: () => AsyncIterable<StreamChunk>) {
      if (signal?.aborted) {
        yield abortedChunk('Request aborted before provider dispatch')
        return
      }
      let iterator: AsyncIterator<StreamChunk> | undefined
      let completed = false
      let recorded = false
      try {
        const inner = next()
        iterator = inner[Symbol.asyncIterator]()
        while (true) {
          const step = await nextWithAbort(iterator, signal)
          if (step.aborted) {
            yield abortedChunk('Request aborted')
            return
          }
          const { done, value } = step.result
          if (done) {
            completed = true
            if (!recorded) {
              recorded = true
              recordSuccess(state)
            }
            return
          }
          if (value?.type === 'finish' && !recorded) {
            recorded = true
            const kind = value.reason?.kind
            if (kind === 'error') {
              recordFailure(state, entry, value.reason?.failure)
            } else if (kind === 'stop' || kind === 'tool-calls' || kind === 'max-tokens') {
              recordSuccess(state)
            }
          }
          yield value
        }
      } catch (error) {
        if (!signal?.aborted && !recorded) {
          recordFailure(state, entry, (error as { failure?: Failure })?.failure ?? error as Failure)
        }
        throw error
      } finally {
        if (!completed && iterator !== undefined) {
          // Do not await an abandoned stream's return: a hung transport read can leave
          // generator teardown pending past cancellation, which would leak this slot.
          try {
            void Promise.resolve(iterator.return?.(undefined)).catch(() => {})
          } catch {}
        }
      }
    }
    return {
      stream,
      [Symbol.dispose]() {
        state.active.delete(entry)
        state.inFlight = Math.max(0, state.inFlight - 1)
        if (entry.isResume) state.resumeInFlight = Math.max(0, state.resumeInFlight - 1)
        drain(state)
      },
    }
  }

  const snapshot = (provider: string) => {
    const state = providers.get(provider)
    if (!state) return undefined
    maybeRecoverIdle(state)
    return { limit: Number.isFinite(state.limit) ? state.limit : null, inFlight: state.inFlight,
      resumeInFlight: state.resumeInFlight, queued: state.queue.length, cleanStreak: state.cleanStreak }
  }

  return { admit, snapshot }
}
