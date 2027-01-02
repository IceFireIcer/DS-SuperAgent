import { CoreError } from './model.js'

const choices = new Map<string, readonly (string | number)[]>([
  ['motion', ['quiet', 'normal', 'lively']],
  ['colorMode', ['light', 'dark', 'system']],
  ['fontSize', [12, 13, 14, 15, 16, 17, 18]],
])
const sensitive = /api[\s_-]*key|password|credentials?|secret|token|bearer\s+|authori[sz]ation|permission|(?:role|system)\s*(?:instructions?|prompt)|密[钥鑰码碼]|口令|凭据|憑證|令牌|授[权權]|[权權]限|角色指令|系统提示|系統提示|\bsk-[\w-]{12,}/iu
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const valid = (values: readonly (string | number)[], value: unknown): value is string | number =>
  (typeof value === 'string' || typeof value === 'number') && values.includes(value)

export function appearanceConflict() {
  return new CoreError('CONFIG_REVISION_CONFLICT', 'The Main model changed. Review the current model before retrying.')
}

export function appearancePrompt(instruction: unknown, current: unknown) {
  if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 500 || !record(current) || !Object.keys(current).length) {
    throw new CoreError('INVALID_INPUT', 'Provide the display preferences and an instruction of up to 500 characters.')
  }
  const available = new Map<string, readonly (string | number)[]>()
  const confirmed = new Map<string, string | number>()
  for (const [key, value] of Object.entries(current)) {
    const values = choices.get(key)
    if (!values || !valid(values, value)) throw new CoreError('INVALID_INPUT', 'Invalid display preference.')
    available.set(key, values)
    confirmed.set(key, value)
  }
  if (sensitive.test(instruction.normalize('NFKC'))) return null
  const text = [
    'Propose only requested display changes. Return JSON with suggestions (an array of key and value pairs) and issues (an array of codes).',
    'Use only the available keys and exact value types. Omit ambiguous or sensitive changes and report ambiguous or sensitive respectively.',
    JSON.stringify({ allowed: Object.fromEntries(available), current: Object.fromEntries(confirmed), instruction: instruction.trim() }),
  ].join('\n')
  return { text, available }
}

export function readAppearanceSuggestions(text: string, available: ReadonlyMap<string, readonly (string | number)[]>) {
  const invalid = { suggestions: [], issues: ['invalid'] }
  let result: unknown
  try { result = JSON.parse(text) } catch { return invalid }
  if (!record(result) || !Array.isArray(result.suggestions) || !Array.isArray(result.issues)) return invalid
  const issues = new Set<string>()
  const unknown = (key: string) => issues.add(sensitive.test(key) ? 'sensitive' : 'unknown')
  for (const key of Object.keys(result)) if (key !== 'suggestions' && key !== 'issues') unknown(key)
  for (const issue of result.issues) issues.add(issue === 'sensitive' || issue === 'ambiguous' ? issue : 'invalid')
  const values = new Map<string, string | number>()
  const conflicts = new Set<string>()
  for (const entry of result.suggestions) {
    if (!record(entry) || typeof entry.key !== 'string') { issues.add('invalid'); continue }
    const { key, value } = entry
    const extra = Object.keys(entry).filter(field => field !== 'key' && field !== 'value')
    if (extra.length) { extra.forEach(unknown); continue }
    if (!choices.has(key)) { unknown(key); continue }
    const allowed = available.get(key)
    if (!allowed) { issues.add('unavailable'); continue }
    if (!valid(allowed, value)) { issues.add('invalid'); continue }
    if (values.has(key) && values.get(key) !== value) {
      conflicts.add(key)
      issues.add('ambiguous')
    }
    values.set(key, value)
  }
  for (const key of conflicts) values.delete(key)
  return { suggestions: Array.from(values, ([key, value]) => ({ key, value })), issues: [...issues] }
}
