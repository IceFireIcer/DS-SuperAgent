import { randomUUID } from 'node:crypto'
import { access, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute } from 'node:path'

const requestType = 'ds-superagent:conversation-directory'
const resultType = 'ds-superagent:conversation-directory-result'

export function resolveConversationDirectory(message, product, send) {
  if (message?.type !== requestType || typeof message.id !== 'string') return false
  void product.dispatch('main-conversation-directory', message.target).catch(() => null)
    .then(path => send({ type: resultType, id: message.id, path })).catch(() => {})
  return true
}

function requestDirectory(host, target) {
  const id = randomUUID()
  return new Promise(resolve => {
    const finish = path => { clearTimeout(timer); unlisten(); resolve(path) }
    const timer = setTimeout(() => finish(null), 5000)
    const unlisten = host.onMessage(message => {
      if (message?.type === resultType && message.id === id) finish(message.path)
    })
    try { host.send({ type: requestType, id, target }) }
    catch { finish(null) }
  })
}

// Only the Host can supply a path. The renderer identifies a logical conversation, even for a second click.
export async function conversationDirectory({ host, target, open, current, shell }) {
  if (!host || !current() || !target || typeof open !== 'boolean') return false
  const { instanceId, conversationId, mainId, scope } = target
  if (Object.keys(target).length !== 4 || ![instanceId, conversationId, mainId, scope].every(value =>
    typeof value === 'string' && value && value.length <= 512)) return false
  const path = await requestDirectory(host, { instanceId, conversationId, mainId, scope })
  if (!current() || typeof path !== 'string' || !isAbsolute(path)) return false
  try {
    if (await realpath(path) !== path || !(await stat(path)).isDirectory()) return false
    await access(path, constants.R_OK)
    if (!current()) return false
    return !open || await shell.openPath(path) === ''
  } catch { return false }
}
