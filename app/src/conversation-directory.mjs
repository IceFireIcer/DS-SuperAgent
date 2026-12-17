import { randomUUID } from 'node:crypto'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

const requestType = 'ds-superagent:conversation-directory'
const resultType = 'ds-superagent:conversation-directory-result'

export function resolveConversationDirectory(message, product, send) {
  if (message?.type !== requestType || typeof message.id !== 'string') return false
  void product.dispatch('main-conversation-directory', message.target).catch(() => null)
    .then(path => send({ type: resultType, id: message.id, path })).catch(() => {})
  return true
}

async function requestDirectory(host, target) {
  const id = randomUUID()
  const reply = Promise.withResolvers()
  const unlisten = host.onMessage(message => {
    if (message?.type === resultType && message.id === id) reply.resolve(message.path)
  })
  const timer = setTimeout(() => reply.resolve(null), 5000)
  try {
    host.send({ type: requestType, id, target })
    return await reply.promise
  } finally {
    clearTimeout(timer)
    unlisten()
  }
}

// Only the Host can supply a path. The renderer identifies a logical conversation, even for a second click.
export async function conversationDirectory({ host, target, open, current, shell }) {
  const connected = () => current() && host.isRunning?.() !== false
  if (!host || !connected() || !target || typeof open !== 'boolean') return false
  const { instanceId, conversationId, mainId, scope } = target
  if (Object.keys(target).length !== 4 || ![instanceId, conversationId, mainId, scope].every(value =>
    typeof value === 'string' && value && value.length <= 512)) return false
  const identity = { instanceId, conversationId, mainId, scope }
  try {
    const path = await requestDirectory(host, identity)
    if (!connected() || typeof path !== 'string' || !isAbsolute(path) || await realpath(path) !== path) return false
    const checked = await lstat(path, { bigint: true })
    if (!checked.isDirectory()) return false
    // On Windows access(R_OK) does not check the directory's ACL.
    const directory = await opendir(path)
    await directory.close()
    if (!connected()) return false
    if (!open) return true
    // Access or the Main binding can change while the filesystem check is in flight.
    if (await requestDirectory(host, identity) !== path || !connected()) return false
    const latest = await lstat(path, { bigint: true })
    if (!connected() || !latest.isDirectory() || checked.dev !== latest.dev
      || checked.ino !== latest.ino || checked.birthtimeNs !== latest.birthtimeNs) return false
    return await shell.openPath(path) === ''
  } catch { return false }
}
