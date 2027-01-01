// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.
import { readFile } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'

const importFiles = () => {
  const home = homedir()
  const appData = platform() === 'win32' ? (process.env.APPDATA ?? join(home, 'AppData', 'Roaming')) : null
  const files = [
    { source: 'claude', key: 'mcpServers', path: platform() === 'darwin' ? join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') : platform() === 'win32' ? join(appData, 'Claude', 'claude_desktop_config.json') : join(home, '.config', 'Claude', 'claude_desktop_config.json') },
    { source: 'cursor', key: 'mcpServers', path: join(home, '.cursor', 'mcp.json') },
    { source: 'vscode', key: 'servers', path: platform() === 'darwin' ? join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json') : platform() === 'win32' ? join(appData, 'Code', 'User', 'mcp.json') : join(home, '.config', 'Code', 'User', 'mcp.json') },
  ]
  return files
}
// Scan and import read a server address the same way: only a string counts.
// A non-string `url` (a number, object or array in a hand-edited config) must
// not shadow a valid string `serverUrl`, and it must never be stored as-is.
const importUrl = (spec) => (typeof spec?.url === 'string' ? spec.url : typeof spec?.serverUrl === 'string' ? spec.serverUrl : undefined)
export const importScan = async () => {
  const found = []
  for (const file of importFiles()) {
    let parsed
    try { parsed = JSON.parse(await readFile(file.path, 'utf8')) } catch { continue }
    const servers = parsed?.[file.key]
    if (servers === null || typeof servers !== 'object' || Array.isArray(servers)) continue
    for (const [name, spec] of Object.entries(servers)) {
      if (spec === null || typeof spec !== 'object') continue
      const url = importUrl(spec)
      const command = typeof spec.command === 'string' ? spec.command : undefined
      if (url === undefined && command === undefined) continue
      const settings = url !== undefined
        ? { name, url, headers: spec.headers ?? {} }
        : { name, command, args: spec.args ?? [], env: spec.env ?? {} }
      found.push({ source: file.source, name, kind: url !== undefined ? 'Address' : 'Command', settings })
    }
  }
  return found
}
