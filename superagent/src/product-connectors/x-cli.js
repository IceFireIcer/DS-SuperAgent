// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, posix, resolve, win32 } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

// DSH's scrubbedParentEnv() drops names matching /KEY|PASSWORD|SECRET|TOKEN/i,
// which strips GIT_CONFIG_KEY_n while leaving GIT_CONFIG_COUNT and GIT_CONFIG_VALUE_n,
// causing git to exit 128 (#2291). Remove the whole inherited command-line Git config
// group at child-env boundaries while keeping GIT_CONFIG_GLOBAL / GIT_CONFIG_SYSTEM.

export const INJECTED_GIT_CONFIG_ENV_RE = /^GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+)$/i

export function isInjectedGitConfigEnvKey(key) {
  return INJECTED_GIT_CONFIG_ENV_RE.test(String(key ?? ''))
}

// The CLI signs in by itself; an API key or another agent's backend variable in
// our environment would shadow that or leak, so neither reaches the child.
const DROP_EXACT = new Set([
  'GROK_HOME', 'GROK_AUTH_PATH', 'ACP_BACKEND', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'XAI_API_KEY', 'ELECTRON_RUN_AS_NODE',
])
const DROP_PREFIX = ['DS_SUPERAGENT_', 'DSH_', 'ANTIGRAVITY_', 'AGY_', 'DEEPSEEK_']
export const PROBE_FORCE_KILL_AFTER_MS = 1_000
const MAX_PROBE_OUTPUT_BYTES = 1024 * 1024
const POST_KILL_CLOSE_MS = 250

function isFile(path) {
  try { return statSync(path).isFile() } catch { return false }
}

function findEnvKey(env, upperName) {
  if (env === undefined || env === null) return undefined
  return Object.keys(env).find(key => key.toUpperCase() === upperName && env[key] !== undefined)
}

function setCaseInsensitiveEnv(env, name, value) {
  const upper = name.toUpperCase()
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper && key !== name) delete env[key]
  }
  env[name] = value
}

export function isDroppedEnvKey(key) {
  const upper = String(key ?? '').toUpperCase()
  return /(?:KEY|PASSWORD|SECRET|TOKEN)/u.test(upper) || isInjectedGitConfigEnvKey(upper)
    || DROP_EXACT.has(upper)
    || DROP_PREFIX.some(prefix => upper.startsWith(prefix))
}

export function cleanEnv(extra = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    // Git's injected config is one group; dropping only KEY leaves COUNT/VALUE malformed.
    if (isDroppedEnvKey(key)) continue
    env[key] = value
  }
  // A CLI found outside our sparse PATH (a script with `#!/usr/bin/env node`)
  // needs the same folders to find its interpreter. Windows spells it `Path`.
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
  env[pathKey] = searchDirs().join(delimiter)
  for (const [key, value] of Object.entries(extra)) {
    setCaseInsensitiveEnv(env, key, value)
  }
  // An isolated Grok home (any spec carrying GROK_HOME) and the host's
  // GROK_AUTH_PATH single-file override are mutually exclusive: if both reach
  // the child, the CLI reads and writes the GLOBAL credential file while every
  // probe watches the isolated one. The override never survives into such a
  // child — login, logout, status probes and the ACP engine alike.
  if (Object.keys(env).some(key => key.toUpperCase() === 'GROK_HOME')) {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'GROK_AUTH_PATH') delete env[key]
    }
  }
  return env
}

// Background probes disable mise auto-install/network metadata fetches unless the
// user explicitly configured a non-empty MISE_OFFLINE; live sessions keep plain cleanEnv().
export function withProbeEnv(env = cleanEnv()) {
  const next = { ...env }
  const existingKey = findEnvKey(next, 'MISE_OFFLINE')
  if (existingKey === undefined || String(next[existingKey]).trim() === '') {
    setCaseInsensitiveEnv(next, existingKey ?? 'MISE_OFFLINE', '1')
  }
  return next
}

function isChildAlive(child) {
  return child !== undefined && child.exitCode == null && child.signalCode == null
}

function killWindowsTree(child, spawnKiller = spawn) {
  if (!isChildAlive(child)) return
  const pid = child.pid
  const fallback = () => {
    if (isChildAlive(child)) {
      try { child.kill() } catch {}
    }
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    fallback()
    return
  }
  try {
    // On Windows, child.kill('SIGTERM') immediately calls TerminateProcess on the
    // parent only and orphans descendants. Run taskkill /T /F first and only fall
    // back to child.kill() if taskkill itself fails while the parent is still alive.
    const killer = spawnKiller('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    let fellBack = false
    const onFail = () => {
      if (fellBack) return
      fellBack = true
      fallback()
    }
    killer?.once?.('error', onFail)
    killer?.once?.('close', (code) => { if (code !== 0) onFail() })
    killer?.unref?.()
  } catch {
    fallback()
  }
}

function signalChild(child, signal, { processGroup = false, platform = process.platform, spawnKiller = spawn } = {}) {
  if (!isChildAlive(child)) return
  if (platform === 'win32') {
    killWindowsTree(child, spawnKiller)
    return
  }
  const pid = child.pid
  // Negative PID targets the detached child's process group so grandchildren holding
  // stdout/stderr pipes die together; guard pid > 1 to never signal pgid 0 or -1.
  if (processGroup && Number.isSafeInteger(pid) && pid > 1) {
    try {
      process.kill(-pid, signal)
      return
    } catch {}
  }
  try { child.kill(signal) } catch {}
}

// Runs a short-lived probe child with bounded timeout, SIGTERM->SIGKILL escalation
// across its process group/tree, and capped output so a hung or SIGTERM-ignoring CLI
// never stalls discovery or leaks orphan processes.
export function runProbeCommand(file, args, {
  env,
  timeoutMs = 5_000,
  forceKillAfterMs = PROBE_FORCE_KILL_AFTER_MS,
  maxOutputBytes = MAX_PROBE_OUTPUT_BYTES,
  signal,
  spawnOptions = {},
  spawnCommand = spawn,
} = {}) {
  if (signal?.aborted) {
    return Promise.resolve({ ok: false, timedOut: false, aborted: true, overflowed: false, stdout: '', stderr: '', code: null, signal: null, error: new Error('probe aborted') })
  }
  if (timeoutMs <= 0) {
    return Promise.resolve({ ok: false, timedOut: true, aborted: false, overflowed: false, stdout: '', stderr: '', code: null, signal: null, error: new Error('probe timed out') })
  }
  return new Promise((resolve) => {
    const processGroup = process.platform !== 'win32'
    let child
    try {
      child = spawnCommand(file, args, {
        ...spawnOptions,
        env: withProbeEnv(env ?? cleanEnv()),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: processGroup,
      })
    } catch (error) {
      resolve({ ok: false, timedOut: false, aborted: false, overflowed: false, stdout: '', stderr: '', code: null, signal: null, error })
      return
    }

    let settled = false
    let timedOut = false
    let aborted = false
    let overflowed = false
    let killing = false
    let stdout = ''
    let stderr = ''
    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    let timeoutTimer
    let forceKillTimer
    let postKillTimer

    const cleanup = () => {
      clearTimeout(timeoutTimer)
      clearTimeout(forceKillTimer)
      clearTimeout(postKillTimer)
      signal?.removeEventListener('abort', onAbort)
    }

    const finish = ({ code = null, sig = null, spawnError } = {}) => {
      if (settled) return
      settled = true
      cleanup()
      stdout += stdoutDecoder.end()
      stderr += stderrDecoder.end()
      const ok = spawnError === undefined && !timedOut && !aborted && !overflowed && code === 0 && sig === null
      const error = ok ? null : (spawnError ?? new Error(
        timedOut ? 'probe timed out'
          : aborted ? 'probe aborted'
            : overflowed ? 'probe output limit exceeded'
              : `probe exited${sig !== null ? ` on ${sig}` : code !== null ? ` with code ${code}` : ''}`,
      ))
      resolve({ ok, timedOut, aborted, overflowed, stdout, stderr, code, signal: sig, error })
    }

    const schedulePostKillClose = (fallbackSig) => {
      postKillTimer = setTimeout(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
        finish({ code: child.exitCode, sig: child.signalCode ?? fallbackSig })
      }, POST_KILL_CLOSE_MS)
      postKillTimer.unref?.()
    }

    const beginKill = () => {
      if (killing || settled) return
      killing = true
      clearTimeout(timeoutTimer)
      if (process.platform === 'win32') {
        signalChild(child, 'SIGKILL', { processGroup: false })
        schedulePostKillClose('SIGKILL')
        return
      }
      signalChild(child, 'SIGTERM', { processGroup })
      forceKillTimer = setTimeout(() => {
        if (settled) return
        signalChild(child, 'SIGKILL', { processGroup })
        schedulePostKillClose('SIGKILL')
      }, Math.max(0, forceKillAfterMs))
      forceKillTimer.unref?.()
    }

    const onAbort = () => {
      if (killing || settled) return
      aborted = true
      beginKill()
    }

    child.stdout?.on('data', (chunk) => {
      if (overflowed || killing || settled) return
      const size = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk)
      if (stdoutBytes + size > maxOutputBytes) {
        overflowed = true
        beginKill()
        return
      }
      stdoutBytes += size
      stdout += Buffer.isBuffer(chunk) ? stdoutDecoder.write(chunk) : String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      if (overflowed || killing || settled) return
      const size = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk)
      if (stderrBytes + size > maxOutputBytes) {
        overflowed = true
        beginKill()
        return
      }
      stderrBytes += size
      stderr += Buffer.isBuffer(chunk) ? stderrDecoder.write(chunk) : String(chunk)
    })

    child.once('error', spawnError => finish({ spawnError }))
    child.once('close', (code, sig) => finish({ code, sig }))

    timeoutTimer = setTimeout(() => {
      if (killing || settled) return
      timedOut = true
      beginKill()
    }, timeoutMs)
    timeoutTimer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function searchDirs() {
  const home = homedir()
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  for (const extra of [
    join(home, '.grok', 'bin'),
    join(home, '.local', 'bin'),
    join(home, '.npm-global', 'bin'),
    process.platform === 'darwin' ? join(home, 'Library', 'pnpm') : join(home, '.local', 'share', 'pnpm'),
    process.platform === 'win32' ? join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm') : '',
    process.platform === 'win32' ? join(home, 'scoop', 'shims') : '',
    join(home, 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]) {
    if (extra !== '' && !dirs.includes(extra) && existsSync(extra)) dirs.push(extra)
  }
  return dirs
}

export function findExecutable(name, { platform = process.platform, env = process.env, isFile: fileExists = isFile } = {}) {
  const windows = platform === 'win32'
  const pathJoin = windows ? win32.join : join
  const allowedExt = ['.cmd', '.exe', '.bat', '.com']
  const hasExtension = allowedExt.includes(win32.extname(name).toLowerCase())
  if (name.includes('/') || name.includes('\\')) {
    if (windows && !hasExtension) return undefined
    const path = name.startsWith('~') ? join(homedir(), name.slice(1)) : name
    return fileExists(path) ? path : undefined
  }
  const pathExt = env.PATHEXT === undefined ? allowedExt : env.PATHEXT.split(';').map(ext => ext.toLowerCase()).filter(ext => allowedExt.includes(ext))
  const extensions = windows && !hasExtension ? pathExt : ['']
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
  const dirs = windows ? [...(env[pathKey] ?? '').split(';').filter(Boolean), ...(platform === process.platform ? searchDirs() : [])] : searchDirs()
  const seen = windows ? new Set() : undefined
  for (const dir of dirs) {
    if (seen !== undefined) {
      if (!win32.isAbsolute(dir)) continue
      const key = win32.normalize(dir).replace(/\\+$/u, '')
      if (seen.has(key)) continue
      seen.add(key)
    }
    for (const ext of extensions) {
      const path = pathJoin(dir, `${name}${ext}`)
      if (fileExists(path)) return path
    }
  }
  return undefined
}

// npm's shims name their runner in _prog: "%dp0%\node.exe" when one lies beside them, else "node".
const SHIM_PROGRAM = /SET "_prog=(?:%dp0%\\)?([^"\\]+?)(?:\.exe)?"/iu
const CMD_SAFE = /^[\w\-.:/\\=@+,~ ]*$/u

// What a Windows shim starts: the quoted paths on its last line that passes the
// arguments on (%*), with the shim's folder (npm "%dp0%", pnpm "%~dp0") filled in.
function shimLaunch(shim, dir, { exists, find }) {
  const line = shim.split(/\r?\n/u).filter(text => text.includes('%*')).at(-1) ?? ''
  const paths = [...line.matchAll(/"([^"]+)"/gu)].map(match => match[1])
  if (paths.length === 0) return undefined
  const stripShimDir = path => path.replace(/^%~?dp0%?\\?/iu, '')
  const script = stripShimDir(paths.at(-1))
  if (/%[^%\\/]+%/u.test(script)) return undefined
  const target = win32.resolve(dir, script)
  if (paths.length === 1 && /\.exe$/iu.test(target)) return { file: target }
  const named = paths.length > 1 && paths[0] !== '%_prog%' ? win32.resolve(dir, stripShimDir(paths[0])) : undefined
  const program = SHIM_PROGRAM.exec(shim)?.[1] ?? 'node'
  const runner = named !== undefined && exists(named) ? named : exists(win32.join(dir, `${program}.exe`)) ? win32.join(dir, `${program}.exe`) : find(program)
  return runner !== undefined && /\.exe$/iu.test(runner) ? { file: runner, script: target } : undefined
}

// The program and arguments that start `executable`. Node starts no `.cmd` or
// `.bat` without a shell (spawn EINVAL), and a shell would mangle a system prompt
// with quotes or line breaks. The shims that npm and pnpm install for a CLI only
// start a script with Node or a program beside them, so that runs directly.
export function launchOf(executable, args, { platform = process.platform, readFile = readFileSync, exists = existsSync, find = findExecutable } = {}) {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/iu.test(executable)) return { file: executable, args }
  let shim = ''
  try { shim = readFile(executable, 'utf8') } catch { /* started through cmd.exe below */ }
  const shimmed = shimLaunch(shim, win32.dirname(executable), { exists, find })
  if (shimmed !== undefined) return { file: shimmed.file, args: shimmed.script === undefined ? args : [shimmed.script, ...args] }
  // Another kind of batch file goes through cmd.exe, which only passes plain arguments intact.
  if (![executable, ...args].every(arg => CMD_SAFE.test(arg))) {
    throw new Error(`${win32.basename(executable)} is a batch file that DS SuperAgent cannot start with these arguments. Point the agent at its .exe or Node script instead.`)
  }
  const line = [executable, ...args].map(arg => (arg === '' || arg.includes(' ') ? `"${arg}"` : arg)).join(' ')
  return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true } }
}

export async function probeVersion(executable, args, env, { timeoutMs = 10_000, forceKillAfterMs = PROBE_FORCE_KILL_AFTER_MS, maxOutputBytes = MAX_PROBE_OUTPUT_BYTES, signal } = {}) {
  try {
    const launch = launchOf(executable, args)
    const result = await runProbeCommand(launch.file, launch.args, {
      timeoutMs,
      forceKillAfterMs,
      maxOutputBytes,
      signal,
      env: withProbeEnv(env ?? cleanEnv()),
      spawnOptions: launch.options,
    })
    if (!result.ok || result.timedOut || result.aborted || result.overflowed) return { ok: false, version: undefined }
    // Strip ANSI escapes and skip leading warning/error lines (e.g. a keychain
    // warning printed before the actual version string).
    // eslint-disable-next-line no-control-regex
    const clean = text => String(text ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    const lines = `${clean(result.stdout)}\n${clean(result.stderr)}`
      .split(/\r?\n/u)
      .map(line => line.trim())
      .filter(Boolean)
    const text = lines.find(line => /\d+\.\d+/.test(line) && !/^(?:error|warn(?:ing)?):/iu.test(line))
      ?? lines.find(line => !/^(?:error|warn(?:ing)?):/iu.test(line))
      ?? lines[0]
    return { ok: result.ok, version: text }
  } catch {
    return { ok: false, version: undefined }
  }
}

const isNonEmptyString = value => typeof value === 'string' && value.trim() !== ''

function readJsonFile(file) {
  try {
    const text = readFileSync(file, 'utf8')
    // A file written on Windows can start with a byte-order mark; `JSON.parse` rejects it, and the
    // catch below would then report a perfectly good credential file as unreadable.
    return JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text)
  } catch {
    return undefined
  }
}

const isAbsoluteFor = (value, platform) => (platform === 'win32' ? win32.isAbsolute(value) : (posix.isAbsolute(value) || isAbsolute(value)))

function rawEnvValue(env, name, platform) {
  if (env === undefined || env === null || name === undefined) return ''
  const key = platform === 'win32' ? findEnvKey(env, name.toUpperCase()) : name
  return key === undefined ? '' : String(env[key] ?? '')
}

export async function probeSignIn(_executable, _check, { platform, extraEnv: env }) {
  // Inside an isolated profile GROK_HOME alone decides where auth.json lives:
  // GROK_AUTH_PATH is a single-file escape hatch, and honoring it here would
  // let two profiles share (or probe) one auth store.
  const root = rawEnvValue(env, 'GROK_HOME', platform)
  if (!root) return null
  const file = join(root, 'auth.json')
  // Relative overrides depend on the CLI's working directory, which the inventory does not know.
  if (!isAbsoluteFor(file, platform) || !isFile(file)) return null
  const store = readJsonFile(file)
  if (!store || typeof store !== 'object' || Array.isArray(store)) return null
  // Grok stores browser logins by scope. Logout can leave an empty map on disk.
  const signedIn = Object.values(store).some(session => {
    if (session?.auth_mode !== 'oidc' || !isNonEmptyString(session.key)) return false
    if ([session.refresh_token, session.oidc_issuer, session.oidc_client_id].every(isNonEmptyString)) return true
    // Grok falls back to a 30-day lifetime when the issuer did not supply an expiry.
    const expiresAt = session.expires_at == null
      ? Date.parse(session.create_time) + 30 * 24 * 60 * 60 * 1000
      : Date.parse(session.expires_at)
    return expiresAt > Date.now()
  })
  return signedIn ? true : null
}

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F) return true
  }
  return false
}

// A pre-existing entry is NEVER removed — deleting a foreign file or tree to
// make room is data loss, not a fix. The folder must be a real directory (a
// symlink is refused at lstat), owned by this user where ownership is
// meaningful, and on POSIX carry no group/other permission bits; anything less
// fails closed and the CLI never starts.
export function ensureSecureSocketDir(dir) {
  if (typeof dir !== 'string' || dir.trim() === '' || hasControlChars(dir)) {
    throw new Error('Leader socket folder path is invalid')
  }
  let stat
  try {
    stat = lstatSync(dir)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (stat === undefined) {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    } catch (error) {
      if (error?.code === 'EEXIST') throw new Error('Leader socket folder could not be created securely')
      throw error
    }
    stat = lstatSync(dir)
  }
  if (!stat.isDirectory()) {
    throw new Error('Leader socket folder is occupied by something that is not a plain directory')
  }
  if (process.platform !== 'win32') {
    if ((stat.mode & 0o077) !== 0) {
      throw new Error('Leader socket folder is accessible to group or others')
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
    if (uid !== undefined && stat.uid !== uid) {
      throw new Error('Leader socket folder is owned by another user')
    }
  }
  try { chmodSync(dir, 0o700) } catch {}
  return dir
}

// A Grok profile's leader socket. The default `~/.grok/leader.sock` is shared by
// every home, so two accounts would interleave on one leader; each profile binds
// its own. POSIX sun_path is short (108 bytes) and $TMPDIR can be deep, so the
// socket always lives directly under /tmp (POSIX) or %TEMP% (Windows) with a
// deterministic 10-hex hash of user, home and route. `grok leader list` only
// discovers `~/.grok/leader-*.sock`; these paths intentionally isolate instead.
export function grokLeaderSocket(baseRoute, profileId, profileDir) {
  const hash = createHash('sha256').update(`grok-leader\0${homedir()}\0${baseRoute}\0${profileId}\0${profileDir ?? ''}`).digest('hex').slice(0, 10)
  const root = process.platform === 'win32' ? resolve(tmpdir(), `dssag-${hash}`) : `/tmp/dssag-${hash}`
  return { dir: root, path: join(root, 'leader.sock') }
}

// `grok agent --leader-socket <path> stdio` first parses and binds with Grok
// 1.0.97; its help output then shows the flag on login/agent/usage alike.
// Without a version at or above this, a named Grok account is not offered —
// fail closed rather than spawning a CLI that ignores the flag and silently
// shares the global leader.
export const MIN_GROK_SOCKET_VERSION = '1.0.97'

export function compareVersions(a, b) {
  // Version strings arrive as the CLI prints them ("grok 1.2.3", "v1.2.3-rc"):
  // only the first dotted numeric run counts, exactly like parseCliSemver.
  const parts = (value) => {
    const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(value ?? ''))
    if (match === null) return undefined
    return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
  }
  const left = parts(a)
  const right = parts(b)
  if (left === undefined || right === undefined) return 0
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1
  }
  return 0
}

export function grokSocketIsolationAvailable(version) {
  if (typeof version !== 'string' || version.trim() === '') return false
  if (!/(\d+)\.(\d+)(?:\.(\d+))?/.test(version)) return false
  return compareVersions(version, MIN_GROK_SOCKET_VERSION) >= 0
}
