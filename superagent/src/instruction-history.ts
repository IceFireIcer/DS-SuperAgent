import type { RoleConfig, RoleConfigView } from './config.js'

// Shared by the settings editor and native Sessions. Keep this module independent of Host services.
export const instructionByteLimit = 16_384
export const fixedInstructionText = {
  constraints: 'current Ticket constraints',
  evidence: 'the supplied evidence cards',
} as const

export function instructionBytes(value: string) {
  return new TextEncoder().encode(value).byteLength
}

export function instructionProblem(label: string, instructions: unknown): string | undefined {
  if (typeof instructions !== 'string' || instructionBytes(instructions) > instructionByteLimit) {
    return 'Instructions must fit in 16,384 UTF-8 bytes.'
  }
  if (!instructions.trim()) return
  // Closing braces alone can be part of a JSON example in a free-form prompt.
  if (/\{\{(?!(?:goal|constraints|evidence)\}\})/u.test(instructions)) {
    return 'Use only complete {{goal}}, {{constraints}} or {{evidence}} placeholders.'
  }
  const role = label.toLowerCase()
  const missingGoal = (role === 'router' || role === 'worker') && !instructions.includes('{{goal}}')
  const missingConstraints = role === 'worker' && !instructions.includes('{{constraints}}')
  if (missingGoal && missingConstraints) return 'The {{goal}} and {{constraints}} placeholders are missing.'
  if (missingGoal) return 'The {{goal}} placeholder is missing.'
  if (missingConstraints) return 'The {{constraints}} placeholder is missing.'
}

export function renderRoleInstructions(instructions: string, turnInput: string): string {
  // A turn can itself quote a template. Insert its text verbatim, in a single pass.
  return instructions.replace(/\{\{(goal|constraints|evidence)\}\}/gu, (_match, key: 'goal' | 'constraints' | 'evidence') =>
    key === 'goal' ? turnInput : fixedInstructionText[key])
}

export interface InstructionVersion {
  revision: number
  updatedAt: number
  instructions: string
}

/** Only an instruction string can be restored into the current draft. Older configurations may lack Main. */
export function instructionHistory(history: readonly RoleConfigView[], role: keyof RoleConfig, revision: number): InstructionVersion[] {
  const versions: InstructionVersion[] = []
  for (const entry of history) {
    const instructions = entry.roles?.[role]?.instructions
    if (typeof instructions !== 'string' || !Number.isSafeInteger(entry.revision) || entry.revision < 1 || entry.revision > revision) continue
    versions.push({ revision: entry.revision, updatedAt: entry.updatedAt, instructions })
  }
  return versions.sort((left, right) => right.revision - left.revision)
}

/** Highlight the edited span in both versions without splitting a Unicode code point. */
export function compareInstructions(saved: string, draft: string) {
  const before = Array.from(saved)
  const after = Array.from(draft)
  const length = Math.min(before.length, after.length)
  let start = 0
  while (start < length && before[start] === after[start]) start++
  let tail = 0
  while (tail < length - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++
  return {
    prefix: before.slice(0, start).join(''),
    removed: before.slice(start, before.length - tail).join(''),
    added: after.slice(start, after.length - tail).join(''),
    suffix: before.slice(before.length - tail).join(''),
  }
}
