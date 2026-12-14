import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { canonicalJson, commandTransaction } from './commands.js'
import { CoreError, identifier } from './model.js'
import type { AsyncTx, Storage } from './storage.js'

const saveFields = ['instanceId', 'commandId', 'expectedRevision', 'name']
export const workspaceFields = {
  'workspace-list': ['instanceId'],
  'workspace-save': [...saveFields, 'workspaceId', 'projectIds'],
  'workspace-project-save': [...saveFields, 'projectId', 'environmentIds'],
} as const

interface Directory { id: string; root: string }
interface Project {
  id: string
  revision: number
  name: string
  kind: 'repository' | 'directory' | 'manual'
  root: string | null
  environmentIds: string[]
}
interface Workspace { id: string; revision: number; name: string; projectIds: string[] }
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

async function pendingDirectories(tx: AsyncTx) {
  const seen = new Set(await tx.get<string[]>('workspace-registry', 'directories'))
  const pending: Directory[] = []
  let after: string | undefined
  do {
    const page: Page<Directory> = await tx.scan<Directory>('product-directory', { limit: 100, ...(after ? { after } : {}) })
    for (const { value } of page.items) if (!seen.has(value.id)) pending.push(value)
    after = page.cursor
  } while (after)
  return pending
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

export class ProductWorkspaces {
  constructor(private readonly storage: Storage, private readonly instanceId: string) {}

  async dispatch(endpoint: keyof typeof workspaceFields, payload: Record<string, unknown>) {
    if (payload.instanceId !== this.instanceId) throw new CoreError('SOURCE_NOT_AUTHORIZED', 'This workspace belongs to another Instance.')
    if (endpoint === 'workspace-list') {
      const pending = await this.storage.transaction(this.instanceId, pendingDirectories)
      // Filesystem probes must not hold the Instance write lock.
      const candidates = await Promise.all(pending.map(recognize))
      return this.storage.transaction(this.instanceId, async tx => {
        if (candidates.length) await addRecognized(tx, candidates)
        return readRegistry(tx)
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
      const fields = { id: id ?? `${prefix}${randomUUID()}`, revision: expectedRevision + 1, name }
      let item: Project | Workspace
      if (project) {
        for (const environmentId of links) {
          const directory = await tx.get<Directory>('product-directory', environmentId)
          if (directory?.id !== environmentId) throw new CoreError('ENVIRONMENT_DENIED', 'Choose a registered work directory.')
        }
        const source = existing && 'environmentIds' in existing ? existing : null
        item = { ...fields, root: source?.root ?? null, kind: source?.kind ?? 'manual', environmentIds: links }
      } else {
        for (const projectId of links) {
          if (!projectId.startsWith('project-') || !await tx.get('workspace-registry', projectId)) {
            throw new CoreError('INVALID_INPUT', 'Choose an existing project.')
          }
        }
        item = { ...fields, projectIds: links }
      }
      if (existing) await tx.replace('workspace-registry', item.id, item)
      else await tx.insert('workspace-registry', item.id, item)
      await tx.insert('workspace-registry', commandKey, { fingerprint, item })
      return item
    })
  }
}
