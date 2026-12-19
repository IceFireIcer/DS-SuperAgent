import { linkedTarget, targetNotice } from './product-work-directory.js'
import { t } from './i18n.js'

export function locationKey({ workspaceId, projectId, environmentId, target }) {
  return JSON.stringify([workspaceId, projectId, environmentId, target])
}

function locationAddress({ target, environmentId, workspaceId, projectId }) {
  return { target, ...(environmentId ? { environmentId } : {}), ...(workspaceId ? { workspaceId, projectId } : {}) }
}

function validPairingTime(value) {
  return Number.isSafeInteger(value) && value >= 0
}

export function locationRequest(location) {
  const request = locationAddress(location)
  const pairedAt = location.expectedPairedAt ?? location.pairedAt
  // A workspace has its own pinned project link. Only a direct device needs a pairing on send.
  if (request.target === 'remote-only' && request.environmentId && !request.workspaceId && validPairingTime(pairedAt)) {
    request.expectedPairedAt = pairedAt
  }
  return request
}

export function pinLocation(location) {
  const { root, deviceId, deviceIncarnation, pairedAt = location.expectedPairedAt } = location
  return { ...locationAddress(location), root, deviceId, deviceIncarnation, pairedAt }
}

function replaced(previous, current) {
  const pairedAt = previous.expectedPairedAt ?? previous.pairedAt
  return pairedAt != null && pairedAt !== current.pairedAt || ['root', 'deviceId', 'deviceIncarnation'].some(field =>
    previous[field] != null && previous[field] !== current[field])
}

function environmentChoice(environment, link) {
  const { id, kind, root, deviceId, pairedAt = link?.pairedAt, permissions, online, reasons = [] } = environment
  const target = kind === 'remote' ? 'remote-only' : 'local-only'
  // Eligibility is a preview for the default policy. Its target exclusion does not revoke an explicit choice.
  const excluded = environment.version === 'not-probed' || reasons.some(reason => reason.startsWith('target '))
  let status = link?.status ?? 'available'
  if (link && (link.kind !== kind || replaced(environment, link))) status = 'changed'
  if (kind === 'remote' && !validPairingTime(pairedAt)) status = 'unavailable'
  if (status === 'available' || status === 'offline') {
    if (permissions && (!permissions.includes('read') || !permissions.includes('write'))
      || reasons.includes('actor is not authorized for this Environment')) status = 'authorization-required'
    else if (!excluded && online === false) status = 'offline'
  }
  const blocked = status !== 'available' && status !== 'offline'
  const notice = targetNotice(status, t)
  const ineligible = !excluded && environment.eligible === false
  return { environmentId: id, target, root, deviceId, pairedAt, deviceIncarnation: link?.deviceIncarnation ?? environment.deviceIncarnation,
    permissions, label: environment.label || link?.label || environment.title, status, blocked,
    notice: notice || (ineligible ? t('Not eligible') : ''),
    attachments: !environment.capabilities?.unavailable && environment.capabilities?.attachments?.supported !== false }
}

function workspaceChoices(registry, environments, targets) {
  const choices = []
  if (!registry) return choices
  const projects = new Map(registry.projects.map(project => [project.id, project]))
  for (const workspace of registry.workspaces) {
    const links = workspace.projectIds.map(id => projects.get(id)).filter(Boolean)
    links.sort((a, b) => Number(b.id === workspace.defaultProjectId) - Number(a.id === workspace.defaultProjectId))
    if (!links.length) choices.push({ workspaceId: workspace.id, workspace: workspace.name, blocked: true, notice: t('No folder') })
    for (const project of links) {
      const context = { workspaceId: workspace.id, workspace: workspace.name, projectId: project.id, project: project.name,
        defaultProject: workspace.defaultProjectId === project.id }
      if (!project.environmentIds.length) choices.push({ ...context, blocked: true, notice: t('No folder') })
      for (const id of project.environmentIds) {
        const link = linkedTarget(targets, project, id)
        const environment = environments.get(id)
        const choice = environment && link.status !== 'changed' && link.status !== 'unavailable'
          ? environmentChoice(environment, link)
          : { environmentId: id, deviceId: link.deviceId, target: link.kind === 'remote' ? 'remote-only' : 'local-only',
            blocked: true, notice: targetNotice(link.status === 'changed' ? 'changed' : 'unavailable', t) }
        choices.push({ ...context, ...choice })
      }
    }
  }
  return choices
}

function defaultRequest(options, connected, environments) {
  const { defaultTarget, preferredEnvironmentId } = options.execution.policy ?? {}
  if (defaultTarget === 'auto') return { target: 'auto' }
  if (defaultTarget === 'remote-only') {
    const preferred = environments.get(preferredEnvironmentId)
    const remote = [...environments.values()].filter(environment => environment.kind === 'remote')
    const environmentId = preferredEnvironmentId && preferred?.kind !== 'local' ? preferredEnvironmentId
      : remote.length === 1 ? remote[0].id : undefined
    return { target: 'remote-only', environmentId }
  }
  if (connected) {
    const local = [...environments.values()].filter(environment => environment.kind === 'local')
    return { target: 'local-only', environmentId: local.length === 1 ? local[0].id : undefined }
  }
  if (!options.default) return { target: 'auto', folderless: true }
  return { target: 'local-only', environmentId: options.default.environmentId, root: options.default.root,
    unavailable: options.default.unavailable }
}

export function mainLocationOptions(options, registry, connected, selection) {
  const environments = new Map(options.execution.environments?.map(environment => [environment.id, environment]))
  const saved = defaultRequest(options, connected, environments)
  const local = environments.get(saved.environmentId)
  if (saved.root && !saved.unavailable && local?.kind === 'local' && local.root === undefined) {
    environments.set(local.id, { ...local, root: saved.root })
  }
  const targets = new Map()
  if (!connected && registry) {
    for (const directory of options.directories ?? []) targets.set(directory.id, { ...directory, kind: 'local', status: 'available' })
    for (const target of registry.targets ?? []) targets.set(target.id, target)
  }
  const direct = [...environments.values()].map(environment => environmentChoice(environment, targets.get(environment.id)))
  const choices = [...direct, ...workspaceChoices(connected ? null : registry, environments, targets)]
  choices.push({ target: 'auto', folderless: saved.folderless })
  if (connected && !saved.environmentId && saved.target === 'local-only') choices.push({ target: 'local-only' })
  const waiting = !direct.some(item => item.target === 'remote-only' && !item.blocked && item.status !== 'offline')
  choices.push({ target: 'remote-only', notice: waiting ? t('No remote Environment is available. This work will wait for an eligible device.') : '' })
  const requested = selection ?? saved
  const key = locationKey(requested)
  const match = choices.find(choice => locationKey(choice) === key)
  let current = match
  if (requested.unavailable || !match) {
    current = { ...locationRequest(requested), blocked: true, notice: targetNotice('unavailable', t) }
  } else if (!match.blocked && replaced(requested, match)) {
    current = { ...locationRequest(requested), blocked: true, notice: targetNotice('changed', t) }
  }
  const unique = !current.blocked && current.environmentId && direct.filter(choice => !choice.blocked).length === 1
  return { choices, current, saved, unique: Boolean(unique) }
}
