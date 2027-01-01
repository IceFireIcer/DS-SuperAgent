import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { canonicalJson, commandTransaction } from './commands.js'
import { environmentLocation, sameEnvironment, type EnvironmentLocation, type ExecutionEnvironment } from './environment.js'
import { imSource, type ImMainRelay } from './im-main-relay.js'
import { CoreError, identifier, type DesktopSource } from './model.js'
import { credentialLike } from './product-memory-import.js'
import type { AsyncTx, Storage } from './storage.js'

const saveFields = ['instanceId', 'commandId', 'expectedRevision', 'name', 'sources']
export const workspaceFields = {
  'workspace-list': ['instanceId'],
  'workspace-save': [...saveFields, 'workspaceId', 'projectIds', 'defaultProjectId'],
  'workspace-project-save': [...saveFields, 'projectId', 'environmentIds'],
} as const

export interface ProductWorkspacesOptions {
  environments?: readonly ExecutionEnvironment[]
  sources?: () => readonly (Pick<DesktopSource, 'kind' | 'sourceInstanceId' | 'allowedThreadIds'> & { unavailable?: boolean } | undefined)[]
  im?: Pick<ImMainRelay, 'authorizedIn'> | undefined
}

export type WorkspaceSource = { id: string; name: string } & (
  | { kind: 'github' | 'feishu' | 'im'; sourceInstanceId: string; threadId?: string; unavailable?: true }
  | { kind: 'knowledge'; reference: string })

interface RemoteLink extends EnvironmentLocation { kind: 'remote'; label: string; pairedAt: number }
interface Pairing {
  label: string
  pairedAt: number
  state: Pick<EnvironmentLocation, 'id' | 'root' | 'deviceId' | 'deviceIncarnation'> & { instanceId: string }
}
type TargetStatus = 'available' | 'offline' | 'authorization-required' | 'unavailable' | 'changed'
interface WorkspaceTarget extends EnvironmentLocation { label: string; status: TargetStatus; pairedAt?: number }
export interface WorkspaceSelection {
  workspaceId: string
  automationActorId?: string
  projectId?: string
  environmentId: string
  target?: 'local-only' | 'remote-only'
}
export interface WorkspaceSnapshot {
  instanceId: string
  automationActorId?: string
  workspaceId: string
  workspaceName: string
  workspaceRevision: number
  projectId: string
  projectName: string
  projectRevision: number
  environmentId: string
  environment: EnvironmentLocation
  pairedAt?: number
  directory: string
  target: 'local-only' | 'remote-only'
  sources: WorkspaceSource[]
}

interface Directory { id: string; root: string }
interface Project {
  id: string
  revision: number
  name: string
  kind: 'repository' | 'directory' | 'manual'
  root: string | null
  environmentIds: string[]
  remoteLinks?: RemoteLink[]
  sources?: WorkspaceSource[]
}
interface Workspace {
  id: string
  revision: number
  name: string
  projectIds: string[]
  defaultProjectId?: string
  sources?: WorkspaceSource[]
}
export interface AutomationTarget {
  workspaceId: string
  goalId?: string
  projectId?: string
  environmentId?: string
}

export function automationTarget(input: Partial<AutomationTarget>): AutomationTarget | undefined {
  const { workspaceId, goalId, projectId, environmentId } = input
  if ([workspaceId, goalId, projectId, environmentId].every(value => value === undefined)) return
  identifier(workspaceId, 'workspaceId')
  if (goalId !== undefined) identifier(goalId, 'goalId')
  if (projectId !== undefined) identifier(projectId, 'projectId')
  if (environmentId !== undefined) identifier(environmentId, 'environmentId')
  return { workspaceId, ...(goalId && { goalId }), ...(projectId && { projectId }), ...(environmentId && { environmentId }) }
}

export async function automationWorkspaceIn(tx: AsyncTx, target: AutomationTarget) {
  const workspace = target.workspaceId.startsWith('workspace-')
    ? await tx.get<Workspace>('workspace-registry', target.workspaceId) : undefined
  if (!workspace || workspace.id !== target.workspaceId || target.projectId && !workspace.projectIds.includes(target.projectId)) {
    throw new CoreError('ENVIRONMENT_DENIED', 'Choose a workspace and a linked project for this automation.')
  }
  return workspace
}

interface Receipt { fingerprint: string; item: Project | Workspace }
type Page<T> = { items: { id: string; value: T }[]; cursor?: string }

const pathKey = (root: string) => process.platform === 'win32' ? root.toLowerCase() : root

async function recognize(directory: Directory) {
  const selected = await realpath(directory.root).catch(() => undefined)
  if (!selected || pathKey(selected) !== pathKey(directory.root)) return
  if (!(await lstat(selected).catch(() => undefined))?.isDirectory()) return

  // A worktree can have a .git file. Only inspect marker metadata, never follow its target.
  let root = selected
  let kind: Project['kind'] = 'directory'
  for (let current = selected; ; current = dirname(current)) {
    const marker = await lstat(join(current, '.git')).catch(() => undefined)
    if (marker?.isDirectory() || marker?.isFile()) {
      root = current
      kind = 'repository'
      break
    }
    if (current === dirname(current)) break
  }
  const key = createHash('sha256').update(pathKey(root)).digest('hex').slice(0, 32)
  return { directory, key, kind, root, name: basename(root) || root }
}

async function registeredDirectories(tx: AsyncTx) {
  const directories: Directory[] = []
  let after: string | undefined
  do {
    const page: Page<Directory> = await tx.scan<Directory>('product-directory', { limit: 100, ...(after ? { after } : {}) })
    for (const { id, value } of page.items) if (value.id === id) directories.push(value)
    after = page.cursor
  } while (after)
  return directories
}

async function pendingDirectories(tx: AsyncTx) {
  const seen = new Set(await tx.get<string[]>('workspace-registry', 'directories'))
  return (await registeredDirectories(tx)).filter(directory => !seen.has(directory.id))
}

async function addRecognized(tx: AsyncTx, candidates: Awaited<ReturnType<typeof recognize>>[]) {
  // Remember discovery separately from membership so unlinking a folder survives reopening settings.
  const previous = await tx.get<string[]>('workspace-registry', 'directories')
  const seen = new Set(previous)
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate.directory.id)) continue
    const { directory, key, kind, root, name } = candidate
    const registered = await tx.get<Directory>('product-directory', directory.id)
    if (registered?.root !== directory.root) continue
    const id = `project-${key}`
    const existing = await tx.get<Project>('workspace-registry', id)
    if (!existing) {
      const project: Project = { id, revision: 1, name, kind, root, environmentIds: [directory.id] }
      const workspace: Workspace = { id: `workspace-${key}`, revision: 1, name, projectIds: [id] }
      await tx.insert('workspace-registry', project.id, project)
      await tx.insert('workspace-registry', workspace.id, workspace)
    } else if (!existing.environmentIds.includes(directory.id)) {
      await tx.replace('workspace-registry', id, { ...existing, revision: existing.revision + 1,
        environmentIds: [...existing.environmentIds, directory.id] })
    }
    seen.add(directory.id)
  }
  if (seen.size === (previous?.length ?? 0)) return
  if (previous) await tx.replace('workspace-registry', 'directories', [...seen])
  else await tx.insert('workspace-registry', 'directories', [...seen])
}

async function readRegistry(tx: AsyncTx) {
  const projects: Project[] = []
  const workspaces: Workspace[] = []
  // Command receipts and the directory index sort before the two public record types.
  let after: string | undefined = 'project-'
  while (after) {
    const page: Page<Project | Workspace> = await tx.scan<Project | Workspace>('workspace-registry', { limit: 100, after })
    for (const { value } of page.items) {
      if ('projectIds' in value) workspaces.push(value)
      else projects.push(value)
    }
    after = page.cursor
  }
  return { projects, workspaces }
}

function linkedIds(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > 1000 || new Set(value).size !== value.length) {
    throw new CoreError('INVALID_INPUT', 'Choose up to 1,000 distinct links.')
  }
  for (const id of value) identifier(id, label)
  return value
}

function sourceKey(...identity: string[]) {
  return `source-${createHash('sha256').update(canonicalJson(identity)).digest('hex')}`
}

type SourceCatalog = Map<string, WorkspaceSource>
type ImRoute = { threadId: string; address: { platform: string } }

async function sourceCatalog(tx: AsyncTx, options: ProductWorkspacesOptions, linked?: WorkspaceSource[]) {
  const catalog: SourceCatalog = new Map()
  for (const binding of options.sources?.() ?? []) {
    if (!binding) continue
    const { kind, sourceInstanceId } = binding
    const state = binding.unavailable ? { unavailable: true as const } : {}
    if (kind === 'github') {
      const id = sourceKey(kind, sourceInstanceId)
      catalog.set(id, { id, kind, sourceInstanceId, name: sourceInstanceId.replace(/^github:/u, ''), ...state })
    }
    if (kind === 'feishu') {
      for (const threadId of binding.allowedThreadIds ?? []) {
        const id = sourceKey(kind, sourceInstanceId, threadId)
        catalog.set(id, { id, kind, sourceInstanceId, threadId, name: threadId.replace(/^feishu:/u, ''), ...state })
      }
    }
  }
  const wanted = linked && new Set(linked.filter(source => source.kind === 'im').map(source => source.id))
  if (!options.im || wanted?.size === 0) return catalog

  // Each IM message has its own object ID. Pairing is specific to the thread and can be revoked.
  const seen = new Set<string>()
  let after: string | undefined
  do {
    const page: Page<ImRoute> = await tx.scan<ImRoute>('im-main-address', {
      limit: 100, ...(after ? { after } : {}),
    })
    for (const { id: objectId, value: { threadId, address } } of page.items) {
      if (seen.has(threadId)) continue
      const id = sourceKey('im', imSource, threadId)
      if (wanted && !wanted.has(id)) continue
      if (!await options.im.authorizedIn(tx, threadId, objectId)) continue
      seen.add(threadId)
      catalog.set(id, { id, kind: 'im', sourceInstanceId: imSource, threadId, name: address.platform })
      if (wanted?.delete(id) && !wanted.size) return catalog
    }
    after = page.cursor
  } while (after)
  return catalog
}

function knowledgeSource(draft: Record<string, unknown>): WorkspaceSource {
  if (draft.kind !== 'knowledge' || Object.keys(draft).some(key => !['kind', 'name', 'reference'].includes(key))) {
    throw new CoreError('INVALID_INPUT', 'Choose a registered source or enter a knowledge base reference.')
  }
  const name = typeof draft.name === 'string' ? draft.name.trim() : ''
  const reference = typeof draft.reference === 'string' ? draft.reference.trim() : ''
  identifier(name, 'name')
  identifier(reference, 'reference')
  if (name.length > 128 || credentialLike(name) || credentialLike(reference)
    || !/^(?:https:\/\/)?[\p{L}\p{N}][\p{L}\p{N}._~\-/]*$/u.test(reference)) {
    throw new CoreError('INVALID_INPUT', 'Enter a knowledge base ID or an HTTPS link without credentials or query parameters.')
  }
  return { id: sourceKey('knowledge', reference), kind: 'knowledge', name, reference }
}

function linkedSources(value: unknown, previous: WorkspaceSource[] = [], catalog: SourceCatalog) {
  if (!Array.isArray(value) || value.length > 100) throw new CoreError('INVALID_INPUT', 'Choose up to 100 sources.')
  const selected = new Map<string, WorkspaceSource>()
  for (const draft of value) {
    let source: WorkspaceSource | undefined
    if (typeof draft === 'string') {
      source = catalog.get(draft) ?? previous.find(item => item.id === draft)
      if (!source) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'Choose a registered source for this workspace.')
    } else if (draft && typeof draft === 'object' && !Array.isArray(draft)) {
      source = knowledgeSource(draft)
    } else throw new CoreError('INVALID_INPUT', 'Choose a registered source or enter a knowledge base reference.')
    if (selected.has(source.id)) throw new CoreError('INVALID_INPUT', 'Choose each source only once.')
    selected.set(source.id, source)
  }
  return [...selected.values()]
}

function currentSources(sources: WorkspaceSource[], catalog: SourceCatalog): WorkspaceSource[] {
  return sources.map<WorkspaceSource>(source => source.kind === 'knowledge' ? source
    : catalog.get(source.id) ?? { ...source, unavailable: true })
}

function targetStatus(location: EnvironmentLocation, environment: ExecutionEnvironment | undefined): TargetStatus {
  if (!environment) return 'unavailable'
  if (!sameEnvironment(location, environment)) return 'changed'
  const { permissions, allowedActorIds } = environment.config
  if (!allowedActorIds.length || !permissions.includes('read') || !permissions.includes('write')
    || 'revoked' in environment && environment.revoked) return 'authorization-required'
  return environment.online === false ? 'offline' : 'available'
}

async function remoteLinkIn(tx: AsyncTx, environment: ExecutionEnvironment): Promise<RemoteLink | undefined> {
  if (environment.kind !== 'remote' || environment.config.instanceId !== tx.instanceId
    || !environment.deviceId || !environment.deviceIncarnation || 'revoked' in environment && environment.revoked) return
  const pairing = await tx.get<Pairing>('product-remote-environment', environment.config.id)
  if (!pairing || pairing.state.instanceId !== tx.instanceId || !Number.isSafeInteger(pairing.pairedAt)) return
  // The pairing record also holds transport and credential data. Only copy the public location.
  const { id, root, deviceId, deviceIncarnation } = pairing.state
  if (!deviceId || !deviceIncarnation) return
  const link: RemoteLink = { id, root, kind: 'remote', deviceId, deviceIncarnation, label: pairing.label, pairedAt: pairing.pairedAt }
  if (sameEnvironment(link, environment)) return link
}

export class ProductWorkspaces {
  constructor(private readonly storage: Storage, private readonly instanceId: string,
    private readonly options: ProductWorkspacesOptions = {}) {}

  private environment(id: string) {
    return this.options.environments?.find(item => item.config.instanceId === this.instanceId && item.config.id === id)
  }

  private async targetsIn(tx: AsyncTx, projects: Project[]) {
    const targets = new Map<string, WorkspaceTarget>()
    for (const { id, root } of await registeredDirectories(tx)) {
      const location = { id, root, kind: 'local' as const }
      targets.set(id, { ...location, label: basename(root) || root, status: targetStatus(location, this.environment(id)) })
    }
    for (const environment of this.options.environments ?? []) {
      if (environment.kind !== 'remote' || targets.has(environment.config.id)) continue
      const link = await remoteLinkIn(tx, environment)
      if (link) targets.set(link.id, { ...link, status: targetStatus(link, environment) })
    }
    for (const project of projects) {
      for (const link of project.remoteLinks ?? []) {
        if (!targets.has(link.id)) targets.set(link.id, { ...link, status: 'unavailable' })
      }
    }
    return [...targets.values()]
  }

  private async checkedEnvironment(tx: AsyncTx, id: string, pinned?: EnvironmentLocation, pairedAt?: number) {
    const environment = this.environment(id)
    if (!environment) throw new CoreError('ENVIRONMENT_DENIED', 'Authorize the selected work directory before continuing.')
    if (environment.kind !== (pinned?.kind ?? 'local') || !sameEnvironment(pinned, environment)) {
      throw new CoreError('ENVIRONMENT_CHANGED', 'The selected device or work directory changed. Review the project links.')
    }
    if (environment.kind === 'remote') {
      const current = await remoteLinkIn(tx, environment)
      if (!current) throw new CoreError('ENVIRONMENT_DENIED', 'Authorize the selected remote device before continuing.')
      if (current.pairedAt !== pairedAt) throw new CoreError('ENVIRONMENT_CHANGED', 'The remote device was paired again. Review the project links.')
    } else {
      const directory = await tx.get<Directory>('product-directory', id)
      if (directory?.id !== id) throw new CoreError('ENVIRONMENT_DENIED', 'Choose a registered work directory.')
      if (directory.root !== environment.config.root) throw new CoreError('ENVIRONMENT_CHANGED', 'The registered work directory changed.')
    }
    const location = environmentLocation(environment)
    if (targetStatus(location, environment) === 'authorization-required') {
      throw new CoreError('ENVIRONMENT_DENIED', 'The selected work directory needs read and write access.')
    }
    // An offline device remains an explicit target. Execution waits for this exact Environment.
    return location
  }

  async connectorDirectoryIn(tx: AsyncTx, environmentId: string) {
    const environment = this.environment(environmentId)
    if (tx.instanceId !== this.instanceId || environment?.kind !== 'local' || !environment.config.permissions.includes('command')) {
      throw new CoreError('ENVIRONMENT_DENIED', 'Choose a local directory with command permission.')
    }
    return (await this.checkedEnvironment(tx, environmentId)).root
  }

  async assertPairingIn(tx: AsyncTx, environmentId: string, expectedPairedAt: number) {
    if (tx.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This device belongs to another Instance.')
    const environment = this.environment(environmentId)
    if (environment?.kind !== 'remote') {
      throw new CoreError('ENVIRONMENT_DENIED', 'Authorize the selected remote device before continuing.')
    }
    await this.checkedEnvironment(tx, environmentId, environmentLocation(environment), expectedPairedAt)
  }

  async automationIn(tx: AsyncTx, target: AutomationTarget, actorId: string): Promise<WorkspaceSnapshot> {
    return this.localTargetIn(tx, target, actorId, true)
  }

  async chatIn(tx: AsyncTx, workspaceId: string, projectId: string | undefined, actorId: string) {
    return this.localTargetIn(tx, { workspaceId, ...(projectId && { projectId }) }, actorId, false)
  }

  private async localTargetIn(tx: AsyncTx, target: AutomationTarget, actorId: string, automation: boolean) {
    const workspace = await automationWorkspaceIn(tx, target)
    const projectId = target.projectId ?? workspace.defaultProjectId ?? (workspace.projectIds.length === 1 ? workspace.projectIds[0] : undefined)
    const project = projectId && await tx.get<Project>('workspace-registry', projectId)
    const local = project ? project.environmentIds.filter(id => !project.remoteLinks?.some(link => link.id === id)) : []
    const environmentId = target.environmentId ?? (local.length === 1 ? local[0] : undefined)
    if (!projectId || !environmentId || !local.includes(environmentId)) {
      throw new CoreError('AUTOMATION_DIRECTORY_REQUIRED', 'Choose one authorized local project directory in this workspace.')
    }
    if (!automation) await this.checkAutomationDirectory(environmentId, actorId)
    return this.resolveIn(tx, { workspaceId: target.workspaceId, projectId, environmentId, target: 'local-only',
      ...(automation && { automationActorId: actorId }) })
  }

  private async checkAutomationDirectory(environmentId: string, actorId: string) {
    const environment = this.environment(environmentId)
    if (environment?.kind !== 'local' || !environment.config.allowedActorIds.includes(actorId) || environment.online === false) {
      throw new CoreError('ENVIRONMENT_DENIED', 'This automation needs a local directory authorized for its owner.')
    }
    const probe = await environment.probe?.({ instanceId: this.instanceId, actorId })
    if (!probe?.online || probe.root !== environment.config.root) {
      throw new CoreError('ENVIRONMENT_CHANGED', 'The automation directory is unavailable or changed.')
    }
  }

  async resolveIn(tx: AsyncTx, selection: WorkspaceSelection): Promise<WorkspaceSnapshot> {
    if (tx.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This workspace belongs to another Instance.')
    const { workspaceId, environmentId } = selection
    identifier(workspaceId, 'workspaceId')
    identifier(environmentId, 'environmentId')
    if (selection.projectId !== undefined) identifier(selection.projectId, 'projectId')
    const workspace = workspaceId.startsWith('workspace-') ? await tx.get<Workspace>('workspace-registry', workspaceId) : undefined
    const projectId = selection.projectId ?? workspace?.defaultProjectId
    if (!workspace || !projectId?.startsWith('project-') || !workspace.projectIds.includes(projectId)) {
      throw new CoreError('ENVIRONMENT_DENIED', 'Choose a project linked to this workspace.')
    }
    const project = await tx.get<Project>('workspace-registry', projectId)
    if (!project?.environmentIds.includes(environmentId)) {
      throw new CoreError('ENVIRONMENT_DENIED', 'Choose a directory linked to this project.')
    }
    const remote = project.remoteLinks?.find(link => link.id === environmentId)
    const environment = await this.checkedEnvironment(tx, environmentId, remote, remote?.pairedAt)
    if (selection.automationActorId) await this.checkAutomationDirectory(environmentId, selection.automationActorId)
    const target = environment.kind === 'remote' ? 'remote-only' : 'local-only'
    if (selection.target !== undefined && selection.target !== target) {
      throw new CoreError('ENVIRONMENT_DENIED', 'The selected project target changed.')
    }
    const linked = new Map<string, WorkspaceSource>()
    for (const source of [...(workspace.sources ?? []), ...(project.sources ?? [])]) linked.set(source.id, source)
    const sources = [...linked.values()]
    return { instanceId: this.instanceId, workspaceId, workspaceName: workspace.name, workspaceRevision: workspace.revision,
      ...(selection.automationActorId && { automationActorId: selection.automationActorId }),
      projectId, projectName: project.name, projectRevision: project.revision, environmentId, environment,
      directory: environment.root, target, ...(remote ? { pairedAt: remote.pairedAt } : {}),
      sources: currentSources(sources, await sourceCatalog(tx, this.options, sources)) }
  }

  async assertCurrentIn(tx: AsyncTx, snapshot: WorkspaceSnapshot): Promise<void> {
    if (tx.instanceId !== this.instanceId || snapshot.instanceId !== this.instanceId) {
      throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This workspace belongs to another Instance.')
    }
    // Unlinking a project changes future selections. Accepted work stays pinned to its original authorization.
    const { environment, environmentId, directory, target, pairedAt } = snapshot
    if (!environment || environment.id !== environmentId || environment.root !== directory
      || target !== (environment.kind === 'remote' ? 'remote-only' : 'local-only')) {
      throw new CoreError('ENVIRONMENT_CHANGED', 'The selected project target changed.')
    }
    if (snapshot.automationActorId) {
      const current = await this.automationIn(tx, snapshot, snapshot.automationActorId)
      if (current.directory !== directory) throw new CoreError('ENVIRONMENT_CHANGED', 'The automation directory changed.')
      return
    }
    await this.checkedEnvironment(tx, environmentId, environment, pairedAt)
  }

  async dispatch(endpoint: keyof typeof workspaceFields, payload: Record<string, unknown>) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This workspace belongs to another Instance.')
    if (endpoint === 'workspace-list') {
      const pending = await this.storage.transaction(this.instanceId, pendingDirectories)
      // Filesystem probes must not hold the Instance write lock.
      const candidates = await Promise.all(pending.map(recognize))
      return this.storage.transaction(this.instanceId, async tx => {
        if (candidates.length) await addRecognized(tx, candidates)
        const registry = await readRegistry(tx)
        const catalog = await sourceCatalog(tx, this.options)
        const targets = await this.targetsIn(tx, registry.projects)
        for (const item of [...registry.projects, ...registry.workspaces]) {
          if (item.sources) item.sources = currentSources(item.sources, catalog)
        }
        return { ...registry, ...(targets.length ? { targets } : {}),
          ...(catalog.size ? { sourceOptions: [...catalog.values()] } : {}) }
      })
    }

    const project = endpoint === 'workspace-project-save'
    const id = project ? payload.projectId : payload.workspaceId
    const { commandId, expectedRevision } = payload
    identifier(commandId, 'commandId')
    if (id !== undefined) identifier(id, project ? 'projectId' : 'workspaceId')
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new CoreError('INVALID_INPUT', 'Provide the current revision.')
    }
    const name = typeof payload.name === 'string' ? payload.name.trim() : ''
    if (!name || name.length > 128) throw new CoreError('INVALID_INPUT', 'Enter a name of up to 128 characters.')
    identifier(name, 'name')
    const links = project ? linkedIds(payload.environmentIds, 'environmentId') : linkedIds(payload.projectIds, 'projectId')
    const fingerprint = createHash('sha256').update(canonicalJson([endpoint, payload])).digest('hex')
    const commandKey = `command:${commandId}`
    return commandTransaction(this.storage, this.instanceId, async tx => {
      const prior = await tx.get<Receipt>('workspace-registry', commandKey)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new CoreError('IDENTITY_CONFLICT', 'This workspace command was already used for another change.')
        return prior.item
      }
      const prefix = project ? 'project-' : 'workspace-'
      const existing = id?.startsWith(prefix) ? await tx.get<Project | Workspace>('workspace-registry', id) : undefined
      if (id && !existing) throw new CoreError('INVALID_INPUT', 'Choose an existing project or workspace.')
      if (expectedRevision !== (existing?.revision ?? 0)) {
        throw new CoreError('CONFIG_REVISION_CONFLICT', 'Workspace settings changed. Reload before saving.')
      }
      const sources = payload.sources === undefined ? existing?.sources
        : linkedSources(payload.sources, existing?.sources, await sourceCatalog(tx, this.options))
      const fields = { id: id ?? `${prefix}${randomUUID()}`, revision: expectedRevision + 1, name,
        ...(sources?.length ? { sources } : {}) }
      let item: Project | Workspace
      if (project) {
        const source = existing && 'environmentIds' in existing ? existing : null
        const remoteLinks: RemoteLink[] = []
        for (const environmentId of links) {
          // Renaming or editing another link must never adopt a replacement device with the same ID.
          const previous = source?.remoteLinks?.find(link => link.id === environmentId)
          if (previous) {
            remoteLinks.push(previous)
            continue
          }
          const directory = await tx.get<Directory>('product-directory', environmentId)
          if (directory?.id === environmentId || source?.environmentIds.includes(environmentId)) continue
          const environment = this.environment(environmentId)
          const remote = environment && await remoteLinkIn(tx, environment)
          if (!remote) throw new CoreError('ENVIRONMENT_DENIED', 'Choose a registered work directory.')
          remoteLinks.push(remote)
        }
        item = { ...fields, root: source?.root ?? null, kind: source?.kind ?? 'manual', environmentIds: links,
          ...(remoteLinks.length ? { remoteLinks } : {}) }
      } else {
        for (const projectId of links) {
          if (!projectId.startsWith('project-') || !await tx.get('workspace-registry', projectId)) {
            throw new CoreError('INVALID_INPUT', 'Choose an existing project.')
          }
        }
        const previous = existing && 'projectIds' in existing ? existing.defaultProjectId : undefined
        const defaultProjectId = payload.defaultProjectId === undefined
          ? previous && links.includes(previous) ? previous : null
          : payload.defaultProjectId
        if (defaultProjectId !== null) {
          identifier(defaultProjectId, 'defaultProjectId')
          if (!links.includes(defaultProjectId)) throw new CoreError('INVALID_INPUT', 'Choose a default project linked to this workspace.')
        }
        item = { ...fields, projectIds: links, ...(defaultProjectId ? { defaultProjectId } : {}) }
      }
      if (existing) await tx.replace('workspace-registry', item.id, item)
      else await tx.insert('workspace-registry', item.id, item)
      await tx.insert('workspace-registry', commandKey, { fingerprint, item })
      return item
    })
  }
}
