// Adapted from DS Bot v0.4.14 host/providers.js for the public DSH retryPolicy schema.
import { RETRY_CODE_CHOICES, resolveRetryPolicy, type BackoffConfig, type RetryPolicyConfig } from '@deepseek-ai/dsh-llm'
import { CoreError } from './model.js'

const MAX_DELAY_MS = 2_147_483_647
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const invalid = (message: string) => new CoreError('INVALID_INPUT', message)

export function parseRetryPolicy(raw: unknown): RetryPolicyConfig | null | undefined {
  if (raw === undefined || raw === null) return raw
  if (!isRecord(raw)) throw invalid('The retry policy must be an object')
  const mode = raw.mode === 'always' ? 'always' : raw.mode === 'normal' ? 'normal' : undefined
  if (mode === undefined) throw invalid('Choose a retry mode')
  const out: RetryPolicyConfig = { mode }
  if (out.mode === 'normal') {
    if (raw.maxRetries !== undefined) {
      if (typeof raw.maxRetries !== 'number' || !Number.isSafeInteger(raw.maxRetries) || raw.maxRetries < 0) throw invalid('Retries must be a whole number')
      out.maxRetries = raw.maxRetries
    }
    if (raw.retryableCodes !== undefined) {
      const codes = Array.isArray(raw.retryableCodes) ? [...new Set(raw.retryableCodes.filter(code => typeof code === 'string').map(code => code.trim()).filter(Boolean))] : []
      if (codes.length === 0) throw invalid('Keep at least one error to retry')
      out.retryableCodes = codes
    }
  }
  if (raw.backoff !== undefined) {
    if (!isRecord(raw.backoff)) throw invalid('The backoff must be an object')
    const backoff: BackoffConfig = {}
    for (const field of ['initialDelayMs', 'maxDelayMs'] as const) {
      const value = raw.backoff[field]
      if (value === undefined || value === null) continue
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw invalid('A delay must be a number above zero')
      if (value > MAX_DELAY_MS) throw invalid('A delay must be at most 2147483647 ms')
      backoff[field] = value
    }
    if (backoff.initialDelayMs !== undefined && backoff.maxDelayMs !== undefined && backoff.initialDelayMs > backoff.maxDelayMs) {
      throw invalid('The first delay cannot be longer than the longest delay')
    }
    const jitter = raw.backoff.jitterRatio
    if (jitter !== undefined && jitter !== null) {
      if (typeof jitter !== 'number' || !Number.isFinite(jitter) || jitter < 0 || jitter > 1) throw invalid('Jitter must be between 0 and 1')
      backoff.jitterRatio = jitter
    }
    if (Object.keys(backoff).length > 0) out.backoff = backoff
  }
  // Omitted backoff bounds inherit DSH defaults. Check the effective pair before committing settings.
  try { resolveRetryPolicy(out, 'retryPolicy') }
  catch { throw invalid('The first delay cannot be longer than the longest delay') }
  return out
}

export function retryDefaults(base?: unknown) {
  return {
    modes: ['normal', 'always'], codes: RETRY_CODE_CHOICES,
    defaults: resolveRetryPolicy(undefined, 'retryPolicy'),
    inherited: parseRetryPolicy(base) ?? null,
  }
}
