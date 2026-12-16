import type { ExecutionEnvironment, PreparedEnvironment } from './environment.js'
import type { CapabilityLifecycle } from './capability-lifecycle.js'
import { estimateContextTokens } from './context-window.js'
import { readLocalSkill, type EnvironmentSkillSummary } from './environment-assets.js'
import { contextSummary } from './context-evidence.js'
import { CoreError, identifier } from './model.js'
import type { NativeTool } from './native-sessions.js'
import { sanitizeSecrets } from './sanitize.js'
import { localSkillResource, localSkillVersion, skillPage, skillResourcePath } from './skill-resources.js'

export interface SkillSummary {
  id: string
  version: string
  name: string
  description?: string
  whenToUse?: string
}

export interface SkillContent {
  instructions: string
  resources?: Readonly<Record<string, string>>
}

/** Both lookups are scoped to the current Worker. A version includes the granting bundle, if any. */
export interface SkillLibrary {
  list(): Promise<readonly SkillSummary[]>
  read(id: string, version: string): Promise<SkillContent>
}

export interface SkillDiscoveryOptions {
  lifecycle?: CapabilityLifecycle | undefined
  environment?: ExecutionEnvironment | undefined
  bound?: PreparedEnvironment | undefined
  library?: SkillLibrary | undefined
  query?: string | undefined
  revalidate(): Promise<void>
}

type Candidate = { source: 'local'; summary: EnvironmentSkillSummary } | { source: 'library'; summary: SkillSummary }
interface Selection {
  key: string
  candidate: Candidate
  version: string
  body?: string
  resources: Map<string, string>
}

const maxMatches = 8
const pageFields = { offset: { type: 'string' }, maxBytes: { type: 'string' } } as const

function stale() {
  return new CoreError('REFERENCE_STALE', 'This skill changed. Search again before reading it.')
}

function score(summary: SkillSummary | EnvironmentSkillSummary, query: string, terms: string[]) {
  const name = summary.name.toLowerCase()
  if (name === query) return 1000
  const description = `${summary.description ?? ''} ${summary.whenToUse ?? ''}`.toLowerCase()
  let rank = query.includes(name) ? 100 : description.includes(query) ? 8 : 0
  for (const term of terms) {
    if (name.includes(term)) rank += 4
    else if (description.includes(term)) rank++
  }
  return rank
}

function checkPageVersion(previous: string | undefined, digest: string, offset: number) {
  if (previous && previous !== digest) throw stale()
  if (!previous && offset) throw new CoreError('INVALID_INPUT', 'Start reading at offset zero.')
}

/** One factory per Worker turn. Only names actually returned to this caller can be selected. */
export function skillDiscoveryTools({ environment, bound, library, query = '', revalidate, lifecycle }: SkillDiscoveryOptions): NativeTool[] {
  const skillsPath = environment?.kind === 'local' && environment.config.permissions.includes('read') && bound?.listSkills
    ? environment.config.skillsPath : undefined
  if (!skillsPath && !library) return []
  const selections = new Map<string, Selection>()
  lifecycle?.onBoundary(() => selections.clear())
  const sanitize = (text: string) => {
    const safe = bound ? bound.sanitize(text) : sanitizeSecrets(text)
    return skillsPath ? safe.split(skillsPath).join('<skill-root>') : safe
  }
  const check = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    lifecycle?.assertCurrent()
    await revalidate()
    signal.throwIfAborted()
  }
  const listLocal = async (signal: AbortSignal) => {
    if (!skillsPath || !bound?.listSkills) return []
    const entries = await bound.listSkills(signal)
    return entries.filter(entry => entry.modelInvocable && entry.path)
  }
  const validate = async (entry: Selection, signal: AbortSignal) => {
    await check(signal)
    const { candidate, version } = entry
    if (candidate.source === 'local') {
      const { name, path, provider } = candidate.summary
      const current = (await listLocal(signal)).find(item => item.name === name)
      if (!current) throw new CoreError('GRANT_DENIED', 'The local skill is unavailable to this Worker.')
      if (!path || current.path !== path || current.provider !== provider || await localSkillVersion(skillsPath!, path) !== version) throw stale()
    } else {
      const current = (await library!.list()).find(item => item.id === candidate.summary.id)
      if (!current) throw new CoreError('GRANT_DENIED', 'The skill is no longer granted to this Worker.')
      if (current.version !== version || current.name !== candidate.summary.name) throw stale()
    }
    signal.throwIfAborted()
  }

  const listName = environment?.kind === 'remote' && environment.assetSupport?.skills ? 'search_skills' : 'list_skills'
  const list: NativeTool = {
    name: listName,
    description: 'Find authorized skills by name or use case, including skills beyond recommendations. Omit query to match the work request.',
    parameters: { query: { type: 'string' } },
    execute: async (args, signal) => {
      const epoch = lifecycle?.epoch
      const requested: unknown = args.query === undefined ? '' : args.query
      if (typeof requested !== 'string' || Buffer.byteLength(requested) > 512) {
        throw new CoreError('INVALID_INPUT', 'Enter a skill query of up to 512 bytes.')
      }
      await check(signal)
      const text = (requested.trim() || query.slice(0, 4096).trim()).toLowerCase()
      const terms = [...new Set(text.match(/[\p{L}\p{N}]+/gu) ?? [])].filter(term => term.length > 1).slice(0, 32)
      if (!text) return JSON.stringify({ skills: [] })
      const [local, approved] = await Promise.all([listLocal(signal), library?.list() ?? []])
      const candidates: Candidate[] = [
        ...local.map(summary => ({ source: 'local' as const, summary })),
        ...approved.map(summary => ({ source: 'library' as const, summary })),
      ]
      const matches = candidates.map(candidate => ({ candidate, rank: score(candidate.summary, text, terms) }))
        .filter(hit => hit.rank > 0).sort((left, right) => right.rank - left.rank || left.candidate.summary.name.localeCompare(right.candidate.summary.name))
      const found: { candidate: Candidate; version: string }[] = []
      for (const { candidate } of matches) {
        signal.throwIfAborted()
        let version: string
        if (candidate.source === 'local') {
          try { version = await localSkillVersion(skillsPath!, candidate.summary.path!) }
          catch (error) {
            if (error instanceof CoreError && ['PATH_DENIED', 'REFERENCE_STALE'].includes(error.code)) continue
            throw error
          }
        } else version = candidate.summary.version
        found.push({ candidate, version })
        if (found.length === maxMatches) break
      }
      await check(signal)
      lifecycle?.assertCurrent(epoch)
      const skills: { name: string; description: string; whenToUse: string }[] = []
      let tooLarge = false
      for (const { candidate, version } of found) {
        if (candidate.source === 'library' && lifecycle && !lifecycle.allowed(candidate.summary.id)) continue
        const summary = candidate.summary
        const key = candidate.source === 'local' ? `local:${candidate.summary.path}` : `library:${candidate.summary.id}`
        const label = sanitize(summary.name)
        let name = label
        let number = 1
        // A later, narrower search must never redirect a previous selection to a different skill with the same name.
        while (selections.has(name) && selections.get(name)?.key !== key) name = `${label} (${++number})`
        const hit = { name, description: contextSummary(sanitize(summary.description ?? ''), 320),
          whenToUse: contextSummary(sanitize(summary.whenToUse ?? ''), 192) }
        if (lifecycle && estimateContextTokens(JSON.stringify({ skills: [...skills, hit] })) > lifecycle.availableTokens) {
          tooLarge = true
          continue
        }
        if (selections.get(name)?.version !== version) {
          lifecycle?.release(key)
          selections.set(name, { key, candidate, version, resources: new Map() })
        }
        skills.push(hit)
      }
      if (tooLarge && !skills.length) throw new CoreError('CAPABILITY_BUDGET', 'The skill summaries exceed the current window.')
      return JSON.stringify({ skills })
    },
  }

  async function read(args: Record<string, unknown>, signal: AbortSignal, resource: boolean) {
    const epoch = lifecycle?.epoch
    lifecycle?.assertCurrent()
    identifier(args.name, 'name')
    const name = args.name
    const entry = selections.get(name)
    if (!entry) throw new CoreError('GRANT_DENIED', `Choose a skill returned by ${listName} in this turn.`)
    const path = resource ? skillResourcePath(args.path) : undefined
    if (path && !entry.body) throw new CoreError('GRANT_DENIED', 'Read the skill instructions before requesting a resource.')
    await validate(entry, signal)
    lifecycle?.assertCurrent(epoch)
    const { candidate, version } = entry
    let value: string | Buffer
    if (candidate.source === 'local') {
      value = path ? await localSkillResource(skillsPath!, candidate.summary.path!, version, path, signal)
        : await readLocalSkill(bound!, environment!.config.id, candidate.summary, signal)
    } else {
      const content = await library!.read(candidate.summary.id, version)
      if (path && (!content.resources || !Object.hasOwn(content.resources, path) || typeof content.resources[path] !== 'string')) {
        throw new CoreError('NOT_FOUND', 'This skill resource is unavailable.')
      }
      value = path ? content.resources![path]! : content.instructions
    }
    const initial = skillPage(value, args, sanitize)
    const digest = initial.digest
    let page = initial.page
    const result = () => JSON.stringify({ name, ...(path ? { path } : {}), ...page })
    let output = result()
    while (lifecycle && estimateContextTokens(output) > lifecycle.availableTokens) {
      const length = page.nextOffset - page.offset
      if (length <= 4) throw new CoreError('CAPABILITY_BUDGET', 'This skill page exceeds the current window.')
      page = skillPage(value, { ...args, maxBytes: String(Math.max(4, Math.floor(length / 2))) }, sanitize).page
      output = result()
    }
    await validate(entry, signal)
    lifecycle?.assertCurrent(epoch)
    if (selections.get(name) !== entry) throw stale()
    checkPageVersion(path ? entry.resources.get(path) : entry.body, digest, page.offset)
    lifecycle?.activate(entry.key, { kind: 'skill', name, tokens: estimateContextTokens(output),
      ...(candidate.source === 'library' ? { capabilityId: candidate.summary.id } : {}),
      release: () => selections.delete(name) })
    lifecycle?.touch(entry.key)
    if (path) entry.resources.set(path, digest)
    else entry.body = digest
    return output
  }

  return [list, {
    name: 'read_skill',
    description: `Select a name from ${listName} and read its instructions. Continue at nextOffset while truncated.`,
    parameters: { name: { type: 'string', required: true }, ...pageFields },
    execute: (args, signal) => read(args, signal, false),
  }, {
    name: 'read_skill_resource',
    description: 'Read a relative resource from a selected skill. Use / between directories and nextOffset for more. Scripts are read-only data.',
    parameters: { name: { type: 'string', required: true }, path: { type: 'string', required: true }, ...pageFields },
    execute: (args, signal) => read(args, signal, true),
  }]
}
