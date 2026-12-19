import { t } from './i18n.js'
import { uploadPayload, uploadWithRetry } from './product-attachments.js'

export const attachmentBusy = item => ['reading', 'uploading', 'removing'].includes(item.phase)

export function attachmentMismatch(item, environmentId) {
  return item.environmentId !== environmentId ? t('Choose {name} again for this Environment.', { name: item.name }) : null
}

export function withInputAttachments(payload, items) {
  if (items.length && payload.target === 'auto') throw new Error(t('Remove attached files before using automatic target selection.'))
  const ids = items.map(item => {
    const mismatch = attachmentMismatch(item, payload.environmentId)
    if (mismatch) throw new Error(mismatch)
    if (item.error || !item.id || attachmentBusy(item)) throw new Error(item.error || t('Wait for the current action before sending.'))
    return item.id
  })
  if (payload.attachments && (ids.length !== payload.attachments.length || ids.some((id, index) => id !== payload.attachments[index]))) {
    throw new Error(t('The attached files have changed. Review them before sending.'))
  }
  return ids.length ? { ...payload, attachments: ids } : payload
}

export function createInputAttachments({ key, instanceId, call, getSnapshot, update, onRevoked }) {
  const editable = () => {
    const state = getSnapshot()
    return state.sending === false && !state.directoryBusy && (!state.pending || state.pending.needsInput)
  }
  const has = item => getSnapshot().attachments.includes(item)
  const setItems = attachments => update({ attachments, uploading: attachments.some(attachmentBusy) })
  const replace = (item, next) => {
    const items = getSnapshot().attachments
    if (!items.includes(item)) return
    if (!next || next.id && items.some(other => other !== item && other.id === next.id)) {
      setItems(items.filter(other => other !== item))
    } else {
      setItems(items.map(other => other === item ? next : other))
    }
  }
  const fail = (item, error) => {
    if (has(item) && !onRevoked(error)) replace(item, { ...item, phase: 'failed', error: t(error.message || 'Main is unavailable.') })
  }

  async function upload(item) {
    const { file, environmentId, localId } = item
    const uploading = { ...item, phase: 'uploading' }
    let payload
    try { payload = await uploadPayload(file) }
    catch (error) { fail(item, error); return }
    if (!has(item)) return
    replace(item, uploading)
    const uploadFile = async (endpoint, request) => {
      if (!has(uploading)) throw new Error(t('Main is unavailable.'))
      const result = await call(endpoint, request)
      if (typeof result?.id !== 'string' || !result.id.trim() || result.environmentId !== environmentId
        || result.name !== file.name || result.bytes !== file.size
        || result.state !== undefined && result.state !== 'active'
        || result.commandId !== undefined && result.commandId !== request.commandId
        || result.instanceId !== undefined && result.instanceId !== instanceId) {
        throw new Error(t('Choose {name} again for this Environment.', { name: file.name }))
      }
      return result
    }
    let store
    try { store = globalThis.sessionStorage } catch { /* The current window retains the retry identity. */ }
    try {
      const result = await uploadWithRetry(uploadFile, store, instanceId, environmentId, payload, item.uploadScope)
      replace(uploading, { ...result, localId, phase: 'ready' })
    } catch (error) { fail(uploading, error) }
  }

  async function addFiles(files, environmentId) {
    if (!editable() || !files.length) return
    if (!environmentId) { update({ error: t('Choose a work directory before adding files.') }); return }
    const { attachments } = getSnapshot()
    if (attachments.length + files.length > 10) { update({ error: t('Choose at most 10 files.') }); return }
    const items = [...attachments]
    for (const file of files) {
      // Identical files can be selected together. Keep their retry commands independent until each is confirmed.
      const used = new Set(items.filter(item => item.file && item.name === file.name && item.bytes === file.size
        && item.environmentId === environmentId).map(item => item.uploadScope))
      let uploadScope = key
      for (let slot = 1; used.has(uploadScope); slot++) uploadScope = `${key}:${slot}`
      items.push({ localId: crypto.randomUUID(), phase: 'reading', file, uploadScope, name: file.name, bytes: file.size, environmentId })
    }
    update({ attachments: items, uploading: true, error: null })
    await Promise.all(items.slice(attachments.length).map(upload))
  }

  async function removeAttachment(item) {
    if (!editable() || !has(item) || attachmentBusy(item)) return
    if (!item.id) { replace(item, null); return }
    const removing = { ...item, phase: 'removing', error: null }
    replace(item, removing)
    try {
      const result = await call('attachment-revoke', { instanceId, id: item.id })
      if (result?.id !== undefined && result.id !== item.id || result?.state !== undefined && result.state !== 'revoked'
        || result?.instanceId !== undefined && result.instanceId !== instanceId) throw new Error(t('Awaiting confirmation'))
      replace(removing, null)
    } catch (error) { fail(removing, error) }
  }

  async function retryAttachment(item, environmentId) {
    if (!editable() || !has(item) || item.phase !== 'failed') return
    if (item.id) return removeAttachment(item)
    if (!environmentId || item.environmentId !== environmentId) return
    const retry = { ...item, phase: 'reading', error: null }
    replace(item, retry)
    await upload(retry)
  }

  return { addFiles, retryAttachment, removeAttachment }
}
