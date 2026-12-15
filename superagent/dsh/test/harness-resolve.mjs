// Tests import the browser-side peers outside a dsh profile. DSH_HARNESS wins, then the
// superagent package's npm install or its optional dev/harness install, then a nearby
// deepseek-harness checkout.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const plugin = resolve(import.meta.dirname, '..')
const packageRoot = resolve(plugin, '..')
const above = (start) => {
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'deepseek-harness'))) return join(dir, 'deepseek-harness')
    if (dirname(dir) === dir) return undefined
  }
}
const installed = join(packageRoot, 'node_modules')
const nestedHarness = join(plugin, 'dev', 'harness')
const findHarness = () => {
  if (process.env.DSH_HARNESS) return process.env.DSH_HARNESS
  if (existsSync(join(installed, '@deepseek-ai', 'dsh'))) return packageRoot
  if (existsSync(join(nestedHarness, 'node_modules'))) return nestedHarness
  const near = above(dirname(plugin))
  if (near) return near
  const beside = resolve(plugin, '../deepseek-harness')
  try {
    const git = (...args) => execFileSync('git', ['-C', dirname(plugin), 'rev-parse', ...args], { encoding: 'utf8' }).trim()
    return above(join(dirname(git('--path-format=absolute', '--git-common-dir')), git('--show-prefix'))) ?? beside
  } catch {
    return beside
  }
}
const harness = findHarness()
// Tests that load other harness packages (jsdom) read the same checkout.
process.env.DSH_HARNESS = harness
// Source checkouts link Host and Web packages from different bundles. Published installs resolve both at the root.
const packageAnchor = bundle => {
  const manifest = resolve(harness, 'packages/bundle', bundle, 'package.json')
  return pathToFileURL(existsSync(manifest) ? manifest : resolve(harness, 'package.json')).href
}
const hostAnchor = packageAnchor('base')
const webAnchor = packageAnchor('web-app')
const pluginUrl = `${pathToFileURL(plugin).href}/`
const dynamicClients = new Set([
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith('@deepseek-ai/') || !context.parentURL?.startsWith(pluginUrl)) {
      return nextResolve(specifier, context)
    }
    // The browser loader accepts both spellings. Node's bare package is the empty Host plugin.
    const id = dynamicClients.has(specifier) ? `${specifier}/client` : specifier
    return nextResolve(id, { ...context, parentURL: id.endsWith('/client') ? webAnchor : hostAnchor })
  },
})
