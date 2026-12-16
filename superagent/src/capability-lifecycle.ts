import { estimateContextTokens, type ContextWindowPlan } from './context-window.js'
import { CoreError } from './model.js'

export interface CapabilityLifetime {
  phase?: string
  generation?: string
  sessionId?: string
  budgetTokens?: number
}

interface Selection {
  kind: 'skill' | 'mcp'
  name: string
  capabilityId?: string
  tokens: number
  release(): void
}

interface Active extends Selection {
  uses: number
  last: number
}

interface Instruction {
  id: string
  name: string
  text: string
  persistent: boolean
}

const verificationTools = new Set(['run_command', 'run_shell', 'start_command', 'start_shell', 'start_terminal'])
const discovery = new Set(['list_skills', 'search_skills', 'mcp_search'])
const readers = new Set(['read_skill', 'read_skill_resource', 'mcp_describe', 'mcp_call', 'mcp_list_active'])

/** These outputs are bound to live grants and must be fetched through their original tools. */
export function isCapabilityResult(name?: string) {
  return !!name && (discovery.has(name) || readers.has(name))
}

/** Only live selections own handles. A new runtime builds its own set from the current grants. */
export class CapabilityLifecycle {
  private readonly active = new Map<string, Active>()
  private readonly references = new Map<string, string>()
  private readonly instructionsById = new Map<string, Instruction>()
  private readonly revoked = new Set<string>()
  private readonly children = new Set<CapabilityLifecycle>()
  private readonly boundaries = new Set<() => void>()
  private readonly limit: number
  private budget: number
  private step = 0
  private revision = 0
  private closed = false
  private narrow = false
  private compacting = false
  private phase: string
  private readonly pending = new Map<string, number>()

  constructor(private readonly scope: CapabilityLifetime = {}, initial: readonly Instruction[] = [],
    private readonly refresh?: () => Promise<void>) {
    this.phase = scope.phase ?? 'initial'
    this.narrow = ['verification', 'report', 'context-handoff', 'environment-handoff', 'resume', 'host-takeover', 'followup', 'background'].includes(this.phase)
    this.limit = scope.budgetTokens ?? 32768
    if (!Number.isSafeInteger(this.limit) || this.limit < 0) throw new CoreError('INVALID_INPUT', 'Invalid capability budget.')
    this.budget = this.limit
    for (const item of initial) this.instructionsById.set(item.id, item)
    this.trim()
  }

  child() {
    this.assertCurrent()
    const child = new CapabilityLifecycle({ ...this.scope, phase: this.phase, budgetTokens: this.budget }, [], this.refresh)
    for (const id of this.revoked) child.revoke(id)
    this.children.add(child)
    return child
  }

  get epoch() { return this.revision }

  assertCurrent(epoch = this.revision) {
    if (this.closed || epoch !== this.revision) throw new CoreError('STALE_ASSIGNMENT', 'Rediscover capabilities in the current Worker phase.')
  }

  onBoundary(reset: () => void) { this.boundaries.add(reset) }

  private referenceText() {
    if (!this.references.size) return ''
    const note = `Search again to load these previous skills. ${JSON.stringify([...this.references.values()].slice(-8))}`
    const activeCost = [...this.active.values()].reduce((sum, entry) => sum + entry.tokens, 0)
    return estimateContextTokens(`\n\n${note}`) + activeCost <= this.availableTokens ? note : ''
  }

  instructions() {
    const texts = [...this.instructionsById.values()].map(item => item.text)
    const note = this.referenceText()
    if (note) texts.push(note)
    return texts
  }

  snapshot() {
    const active = [...this.active.values()]
    const injected = [...this.instructionsById.values()].filter(item => !active.some(entry => entry.capabilityId === item.id))
    return { phase: this.phase, generation: this.scope.generation, sessionId: this.scope.sessionId,
      budgetTokens: this.budget, references: [...this.references.values()],
      active: [...active.map(({ kind, name, uses, tokens }) => ({ kind, name, uses, tokens })),
        ...injected.map(item => ({ kind: 'skill' as const, name: item.name, uses: 0, tokens: estimateContextTokens(`\n\n${item.text}`) }))] }
  }

  private instructionCost() {
    return [...this.instructionsById.values()].reduce((total, item) => total + estimateContextTokens(`\n\n${item.text}`), 0)
  }

  get availableTokens() { return Math.max(0, this.budget - this.instructionCost()) }

  private forgetInstruction(item: Instruction) {
    this.instructionsById.delete(item.id)
    this.references.set(item.id, item.name)
  }

  allowed(id: string) { return !this.closed && !this.revoked.has(id) }

  release(key: string) {
    const entry = this.active.get(key)
    if (!entry) return
    this.active.delete(key)
    if (entry.kind === 'skill' && !this.instructionsById.has(entry.capabilityId ?? key)) {
      this.references.set(entry.capabilityId ?? key, entry.name)
    }
    entry.release()
  }

  private trim(preferred?: string) {
    let left = this.budget
    for (const item of this.instructionsById.values()) {
      const cost = estimateContextTokens(`\n\n${item.text}`)
      if (cost > left) this.forgetInstruction(item)
      else left -= cost
    }
    const ordered = [...this.active.entries()].sort(([a, first], [b, second]) =>
      Number(b === preferred) - Number(a === preferred) || second.uses - first.uses || second.last - first.last)
    let tools = 0
    for (const [key, entry] of ordered) {
      if (entry.tokens > left || (entry.kind === 'mcp' && tools >= 8)) this.release(key)
      else {
        if (entry.kind === 'mcp') tools++
        left -= entry.tokens
      }
    }
  }

  activate(key: string, selection: Selection) {
    this.assertCurrent()
    if (selection.capabilityId && !this.allowed(selection.capabilityId)) {
      throw new CoreError('GRANT_DENIED', 'This capability has been revoked.')
    }
    if (!Number.isSafeInteger(selection.tokens) || selection.tokens < 0 || selection.tokens > this.availableTokens) {
      throw new CoreError('CAPABILITY_BUDGET', 'This selection exceeds the current capability window.')
    }
    const previous = this.active.get(key)
    this.active.set(key, { ...selection, uses: previous?.uses ?? 0, last: this.step })
    this.references.delete(selection.capabilityId ?? key)
    this.trim(key)
  }

  touch(key: string) {
    const item = this.active.get(key)
    if (item) { item.uses++; item.last = this.step }
  }

  revoke(id: string) {
    this.revoked.add(id)
    this.instructionsById.delete(id)
    for (const [key, item] of this.active) if (item.capabilityId === id) this.release(key)
    this.references.delete(id)
    for (const child of this.children) child.revoke(id)
  }

  private reset(keepFrequent: boolean) {
    this.revision++
    this.narrow = true
    this.pending.clear()
    for (const [key, entry] of this.active) {
      if (keepFrequent && entry.kind === 'mcp' && entry.uses >= 2) entry.uses = 0
      else this.release(key)
    }
    for (const item of this.instructionsById.values()) if (!item.persistent) this.forgetInstruction(item)
    for (const reset of this.boundaries) reset()
  }

  enterPhase(phase: string) {
    this.assertCurrent()
    if (phase === this.phase) return
    this.phase = phase
    this.reset(phase !== 'report')
    for (const child of this.children) if (!child.closed) child.enterPhase(phase)
  }

  rebuild() {
    this.assertCurrent()
    this.reset(false)
    for (const child of this.children) if (!child.closed) child.rebuild()
  }

  async beforeStep(plan?: ContextWindowPlan) {
    this.assertCurrent()
    await this.refresh?.()
    this.assertCurrent()
    if (!plan) return
    if (plan.compact && !this.compacting) this.rebuild()
    this.compacting = plan.compact
    this.budget = Math.min(this.limit, plan.budgets.tools, plan.remainingTokens)
    if (plan.externalize) {
      this.narrow = true
      for (const [key, entry] of this.active) if (entry.uses < 2 && this.step - entry.last > 1) this.release(key)
    }
    this.trim()
  }

  /** Record tool use before step/end so the next ToolStep sees it before prompt assembly. */
  used(name: string) {
    if (this.closed) return
    this.step++
    if (verificationTools.has(name)) this.enterPhase('verification')
    if (name === 'report_ready') this.enterPhase('report')
    if (discovery.has(name)) this.pending.set(name === 'mcp_search' ? 'mcp_describe' : 'read_skill', this.step)
    for (const [reader, found] of this.pending) if (this.step - found > 2) this.pending.delete(reader)
    for (const [key, item] of this.active) {
      if (this.step - item.last > (item.uses >= 2 ? 6 : 3)) {
        this.release(key)
        this.narrow = true
      }
    }
  }

  when(name: string) {
    if (this.closed) return false
    if (discovery.has(name) || name === 'mcp_list_active') return this.availableTokens > 0
    if (!readers.has(name)) return true
    if (!this.availableTokens) return false
    if (!this.narrow || this.pending.has(name)) return true
    const kind = name.startsWith('mcp_') ? 'mcp' : 'skill'
    return [...this.active.values()].some(entry => entry.kind === kind)
  }

  close() {
    if (this.closed) return
    this.reset(false)
    for (const child of this.children) child.close()
    this.children.clear()
    this.closed = true
    this.instructionsById.clear()
    this.references.clear()
    this.boundaries.clear()
  }
}
