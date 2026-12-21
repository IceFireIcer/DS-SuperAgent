// The app's single DS-SuperAgent DSH profile.
import { writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { stringify } from 'yaml'
import { PROFILE_TEMPLATES, RETIRED_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { composeEntries, initProfile, loadLayeredEnv, loadOptionalPatches, loadProfileDirectory, readProfileManifest, resolveProfileDir, writeProfileBundles,
  writeProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { reconcileOfficeRuntime } from './office-patch.mjs'
import { desktopGatewayJournal, desktopProviderRoutes } from './provider-routes.mjs'
import { reconcileSearchSelector } from './search-patch.mjs'
import { reconcileSuperagentProfile } from './superagent-patch.mjs'

export const SUPERAGENT_PROFILE = 'ds-superagent'
export const BUNDLES = [...new Set([...PROFILE_TEMPLATES.web.bundles,
  '@deepseek-ai/dsh-experimental-voice-input-bundle', 'ds-superagent'])]
const OPTIONAL_BUNDLES = ['@deepseek-ai/dsh-experimental-voice-input-bundle']

// Bundles that earlier builds put in this profile and that no current profile may load.
const LEGACY_BUNDLES = ['ds-bot', 'deepseek-bot-engine', 'dsbot-engine', 'ds-superagent-host', 'ds-superagent-ui']

// The app's own manifest is the installation: DSH imports plugins only from the installation's dependency
// graph, resolves bundles there first, and keeps the bundles it names as direct dependencies from removal.
export const INSTALL_ANCHOR = fileURLToPath(new URL('../package.json', import.meta.url))

/**
 * Put the app's bundles at the head of the single product profile and keep the user's after them.
 * initProfile writes the list only into a new profile, so a profile from an earlier build keeps its old list.
 */
export function claimBundles(dir, bundles = BUNDLES) {
  const manifest = readProfileManifest('dsh', dir)
  const listed = manifest.dsh?.profile?.bundles ?? []
  const claimed = bundles.filter(name => !OPTIONAL_BUNDLES.includes(name) || listed.includes(name))
  const next = [...claimed, ...listed.filter(name => !claimed.includes(name) && !LEGACY_BUNDLES.includes(name) && !RETIRED_BUNDLES.has(name))]
  const updated = next.join('\n') !== listed.join('\n') ? writeProfileBundles(dir, manifest, next) : manifest
  let changed = updated !== manifest
  const cleaned = { ...updated }
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    if (cleaned[field] === undefined) continue
    const entries = Object.entries(cleaned[field]).filter(([name]) => !LEGACY_BUNDLES.includes(name))
    if (entries.length === Object.keys(cleaned[field]).length) continue
    cleaned[field] = Object.fromEntries(entries)
    changed = true
  }
  if (changed) writeProfileManifest(dir, cleaned)
}

/** Create or update the one DS-SuperAgent profile under the current DSH_HOME and load it. */
export function loadAppProfile() {
  const home = process.env.DSH_HOME
  if (!home || !isAbsolute(home)) throw new Error('The desktop profile requires an absolute DSH_HOME.')
  const dir = resolveProfileDir(SUPERAGENT_PROFILE, home)
  initProfile(dir, BUNDLES)
  claimBundles(dir)
  const profile = loadProfileDirectory('dsh', dir, INSTALL_ANCHOR)
  const lost = profile.skippedBundles.filter(({ packageName }) => BUNDLES.includes(packageName))
  if (lost.length > 0) throw new Error(`The app could not load its own bundles:\n${lost.map(({ packageName, reason }) => `${packageName}: ${reason}`).join('\n')}`)
  return profile
}

/** Apply the same product overlays for the desktop Host and the isolated profile probe. */
export function appProfilePatches(profile, options) {
  return appProfileLaunch(profile, options).patchFiles
}

export function appProfileLaunch(profile, { desktop = false, environment } = {}) {
  const profiles = dirname(profile.dir)
  const homeLayer = loadOptionalPatches('dsh', join(dirname(profiles), 'cordis.patch.yml')) ?? []
  const routes = desktop ? desktopProviderRoutes(profile, homeLayer, environment ?? loadLayeredEnv('dsh', profile.dir),
    desktopGatewayJournal(profile)) : undefined
  const office = reconcileOfficeRuntime(profile)
  if (office.node) process.env.DS_SUPERAGENT_OFFICE_NODE = office.node
  else delete process.env.DS_SUPERAGENT_OFFICE_NODE
  const file = join(profiles, 'desktop.patch.yml')
  writeFileSync(file, stringify([
    ...(routes?.patches ?? []),
    // Only the shell receives the launch URL. The web bundle normally prints it on readiness.
    { id: 'web-runtime', config: { openBrowser: false, printUrl: false, surfaceContext: true } },
    // Both native paths can write Sessions outside the product Main controller.
    { id: 'deepseek-chat-import', disabled: true },
    { id: 'tool-session-control', disabled: true },
  ]), 'utf8')
  const patchFiles = [...reconcileSearchSelector(profile, homeLayer), ...office.patchFiles,
    ...reconcileSuperagentProfile(profile, true, { desktop }), file]
  return { patchFiles, environment: routes?.environment ?? environment, completeGatewayRecovery: routes?.completeGatewayRecovery }
}

/** Collect the token provider's browser handoff in the listener's own Cordis isolation. */
export function desktopEntryUrl(ctx) {
  const server = ctx.get('webServer')
  const origin = 'http://127.0.0.1:' + server.port
  const entries = []
  ctx.emit(server, 'webserver/entry-url', origin, entries)
  for (const entry of entries) {
    if (!entry.open || entry.label !== 'dsh web' || !URL.canParse(entry.url)) continue
    const url = new URL(entry.url)
    if (url.origin === origin && url.pathname === '/' && !url.username && !url.password && url.searchParams.get('token')) return url.href
  }
  throw new Error('The desktop profile did not provide an authenticated loopback entry URL.')
}

export { profileHome } from './product.mjs'

/** Check the configured provider without loading plugins or evaluating user expressions. */
export function assertLocalBackupProfile(home) {
  const profile = loadProfileDirectory('dsh', resolveProfileDir(SUPERAGENT_PROFILE, home), INSTALL_ANCHOR)
  const layers = profile.layers.map(layer => layer.patches)
  const homeLayer = loadOptionalPatches('dsh', join(home, 'cordis.patch.yml')) ?? []
  const rows = entries => entries.flatMap(entry => {
    if (entry.disabled === true) return []
    return entry.group && Array.isArray(entry.config) ? rows(entry.config) : [entry]
  })
  const jsonl = '@deepseek-ai/dsh-session-persistence-jsonl'
  const productLayers = profile.layers.filter(layer => !layer.packageName || BUNDLES.includes(layer.packageName))
  const defaults = rows(composeEntries(productLayers.map(layer => layer.patches)))
  const base = defaults.find(entry => entry.name === jsonl)
  const postgres = defaults.find(entry => entry.id === 'session-persistence-postgres')
  const selected = rows(composeEntries([...layers, profile.patches, homeLayer]))
  const configured = selected.filter(entry => entry.name === jsonl)
  const [store] = configured
  const root = store?.config?.root
  const local = typeof root === 'string' && isAbsolute(root) ? resolve(root) === resolve(home, 'sessions')
    : base?.config?.root !== undefined && isDeepStrictEqual(root, base.config.root)
  // Only trust the product's own environment conditions, without executing profile expressions.
  const active = !store?.disabled || isDeepStrictEqual(store.disabled, base?.disabled)
  const alternate = selected.some(entry => {
    if (entry.isolate?.sessionPersistence !== undefined) return true
    if (entry.name === jsonl) return false
    if (entry.id === 'session-persistence-postgres') {
      return !postgres?.disabled || entry.name !== postgres.name || !isDeepStrictEqual(entry.disabled, postgres.disabled)
    }
    return entry.name?.startsWith('@deepseek-ai/dsh-session-persistence-') || entry.name?.startsWith('ds-superagent/session-persistence')
  })
  if (process.env.DS_SUPERAGENT_POSTGRES?.trim() || profile.skippedBundles.length || configured.length !== 1 || !active || !local || alternate) {
    throw Object.assign(new Error('The product Session store could not be verified for offline backup.'), { code: 'BACKUP_SESSION_STORE_MISMATCH' })
  }
}
