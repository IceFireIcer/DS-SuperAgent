const prefix = 'superagent:main-input:'
const retention = 24 * 60 * 60 * 1000

function owner(connection, instanceId) {
  return [connection?.connected ? connection.address : 'local', connection?.client?.id, instanceId]
}

// A physical Session can change while the same logical Main is processing a command.
export function mainInputKey(connection, instanceId, conversationId, page) {
  return prefix + JSON.stringify([...owner(connection, instanceId), conversationId, page.inputScope ?? page.mainId])
}

function withKeys(operation) {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open('superagent-main-inputs', 1)
    opening.onupgradeneeded = () => opening.result.createObjectStore('keys')
    opening.onerror = reject
    opening.onblocked = () => {
      opening.onsuccess = () => opening.result.close()
      reject(new Error('The browser key store is busy.'))
    }
    opening.onsuccess = () => {
      const db = opening.result
      try {
        const tx = db.transaction('keys', 'readwrite')
        const request = operation(tx.objectStore('keys'))
        tx.oncomplete = () => resolve(request.result)
        tx.onabort = reject
      } catch (error) { reject(error) }
      finally { db.close() }
    }
  })
}

function removeEntry(name) {
  try { localStorage.removeItem(name) } catch { /* Browser storage may have been disabled. */ }
  void withKeys(store => store.delete(name)).catch(() => {})
}

function remaining(savedAt) {
  if (!Number.isSafeInteger(savedAt)) return 0
  const age = Date.now() - savedAt
  return age >= 0 ? retention - age : 0
}

function parameters(name, savedAt, iv) {
  return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(JSON.stringify([name, savedAt])) }
}

// Only the submitted command and its uploaded references can be retried. Never serialize the
// composer, the next draft, selection, file bytes or connection credentials.
function submitted({ request, attachments }) {
  const { text, commandId, target, environmentId, expectedPairedAt, workspaceId, projectId } = request
  return { request: { commandId, text, target, environmentId, expectedPairedAt, workspaceId, projectId,
    workerProfiles: request.workerProfiles, attachments: request.attachments },
    attachments: attachments.map(({ id, name, bytes, kind, environmentId, mediaType, state }) =>
      ({ id, name, bytes, kind, environmentId, mediaType, state })) }
}

export async function rememberInput(scope, pending) {
  const { savedAt, request: { commandId } } = pending
  const name = `${scope}:${commandId}`
  const marker = JSON.stringify({ commandId, savedAt })
  try {
    localStorage.setItem(name, marker)
    if (!globalThis.indexedDB || !crypto.subtle) return
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = new TextEncoder().encode(JSON.stringify(submitted(pending)))
    const sealed = await crypto.subtle.encrypt(parameters(name, savedAt, iv), key, data)
    await withKeys(store => store.put(key, name))
    // A concurrent acceptance or a revocation can remove the marker during encryption.
    if (localStorage.getItem(name) === marker) {
      localStorage.setItem(name, JSON.stringify({ commandId, savedAt, iv: [...iv], sealed: [...new Uint8Array(sealed)] }))
      return
    }
  } catch { /* Keep only the receipt lookup identity when protected storage is unavailable. */ }
  void withKeys(store => store.delete(name)).catch(() => {})
}

export async function recoverInput(scope, pending) {
  const { savedAt, request: { commandId } } = pending
  const name = `${scope}:${commandId}`
  try {
    const saved = localStorage.getItem(name)
    const entry = JSON.parse(saved)
    if (!Array.isArray(entry?.sealed) || !Array.isArray(entry.iv) || entry.iv.length !== 12
      || entry.commandId !== commandId || entry.savedAt !== savedAt || remaining(savedAt) <= 0) return null
    const key = await withKeys(store => store.get(name))
    const bytes = await crypto.subtle.decrypt(parameters(name, savedAt, new Uint8Array(entry.iv)), key, new Uint8Array(entry.sealed))
    if (remaining(savedAt) <= 0 || localStorage.getItem(name) !== saved) return null
    const payload = JSON.parse(new TextDecoder().decode(bytes))
    return payload.request.commandId === commandId ? payload : null
  } catch { return null }
}

export function forgetInput(scope, pending) {
  removeEntry(`${scope}:${pending.request.commandId}`)
}

export function expireInput(scope, pending) {
  const name = `${scope}:${pending.request.commandId}`
  const timer = setTimeout(() => removeEntry(name), Math.max(0, remaining(pending.savedAt)))
  timer.unref?.()
  return timer
}

function names(store) {
  return Array.from({ length: store.length }, (_, index) => store.key(index)).filter(name => name?.startsWith(prefix))
}

export function clearInputRecovery(connection, instanceId) {
  if (!instanceId) return
  const start = prefix + JSON.stringify(owner(connection, instanceId)).slice(0, -1) + ','
  try {
    for (const name of names(localStorage)) if (name.startsWith(start)) removeEntry(name)
  } catch { /* An unavailable store cannot restore a command. */ }
  try {
    for (const name of names(sessionStorage)) if (name.startsWith(start)) sessionStorage.removeItem(name)
  } catch { /* Older clients used tab storage. */ }
}

export function pendingInputs(scope) {
  const found = new Map()
  for (const type of ['sessionStorage', 'localStorage']) {
    try {
      const store = globalThis[type]
      if (!store) continue
      for (const name of names(store)) {
        let saved
        try { saved = JSON.parse(store.getItem(name)) } catch { /* Drop incomplete records. */ }
        const commandId = saved?.commandId ?? saved?.request?.commandId
        if (typeof commandId !== 'string' || !commandId || commandId.length > 128 || remaining(saved?.savedAt) <= 0) {
          if (type === 'localStorage') removeEntry(name)
          else store.removeItem(name)
          continue
        }
        // Discard legacy plaintext immediately. Its identity is sufficient to query the Host.
        if (saved.request) {
          store.removeItem(name)
          const marker = JSON.stringify({ commandId, savedAt: saved.savedAt })
          if (!localStorage.getItem(`${name}:${commandId}`)) localStorage.setItem(`${name}:${commandId}`, marker)
          if (type === 'sessionStorage') continue
        }
        if (name === `${scope}:${commandId}` || saved.request && name === scope) {
          found.set(commandId, { request: { commandId }, savedAt: saved.savedAt })
        }
      }
    } catch { /* Navigation in the current window still uses the in-memory request. */ }
  }
  return [...found.values()].sort((a, b) => a.savedAt - b.savedAt)
}
