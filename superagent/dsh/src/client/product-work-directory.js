export function workDirectoryRoot(directory) {
  return directory?.unavailable ? undefined : directory?.root
}

// Both DSH picker Factories can be mounted. Only this product Host's advertised backend can serve the menu.
export function directoryMenuOptions({ default: saved, picker, directories }) {
  return {
    team: workDirectoryRoot(saved),
    picker: picker === 'native' || picker === 'browse' ? picker : null,
    folders: directories.map(({ root, title }) => ({ path: root, title })),
  }
}

export const workspaceChanged = 'bt-workspace-changed'

export function linkedTarget(targets, project, id) {
  const current = targets.get(id)
  const pinned = project?.remoteLinks?.find(link => link.id === id)
  if (!pinned && current?.kind === 'remote' && project?.environmentIds.includes(id)) {
    return { id, kind: 'remote', status: 'changed' }
  }
  if (pinned && (!current || current.status === 'unavailable')) return { ...pinned, status: 'unavailable' }
  if (pinned && (current.kind !== 'remote' || current.pairedAt !== pinned.pairedAt || current.root !== pinned.root
    || current.deviceId !== pinned.deviceId || current.deviceIncarnation !== pinned.deviceIncarnation)) {
    return { ...pinned, status: 'changed' }
  }
  return current ?? { id, kind: 'local', status: 'unavailable' }
}

export function targetNotice(status, t) {
  if (status === 'offline') return t('Offline · work will wait for this device')
  if (status === 'authorization-required') return t('Authorization required')
  if (status === 'changed') return t('Device changed. Remove and add the folder again.')
  if (status === 'unavailable') return t('Unavailable work directory')
  return ''
}
