// Disabling web-search-auto leaves the web row pointing at a missing provider (#128).
// Restore the bundle selector on the next launch using an overlay outside the profile.
import { dirname, join } from 'node:path'
import { rmSync, writeFileSync } from 'node:fs'
import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { stringify } from 'yaml'

export const SEARCH_PATCH_NAME = 'search-selector.patch.yml'

/**
 * The overlay rows that put the `web` row back on the app's own bundles'
 * selection, or `undefined` when none is needed.
 * @param {import('@deepseek-ai/dsh-app-boot').Profile} profile
 * @param {import('@deepseek-ai/cordis-plugin-include').PatchOptions[]} [homeLayer] Home-level overrides.
 * @returns {import('@deepseek-ai/cordis-plugin-include').PatchOptions[] | undefined}
 */
export function searchSelectorPatch(profile, homeLayer = []) {
  const layers = profile.layers
  const entries = composeEntries([...layers.map(layer => layer.patches), profile.patches, homeLayer])
  if (entries.find(entry => entry.id === 'web-search-auto')?.disabled !== true) return undefined
  const web = entries.find(entry => entry.id === 'web')
  if (web?.config?.searchProvider !== 'auto') return undefined
  // The web row as it composes from the bundles alone, before Super-agent's selection.
  const base = layers.filter(({ packageName }) => packageName !== 'ds-superagent')
  const original = composeEntries(base.map(layer => layer.patches)).find(entry => entry.id === 'web')
  if (!original || original.config?.searchProvider === 'auto') return undefined
  // DSH now selects the search backend per model route when the field is absent.
  const config = { ...web.config }
  if (original.config?.searchProvider === undefined) delete config.searchProvider
  else config.searchProvider = original.config.searchProvider
  return [{ id: 'web', name: original.name, config }]
}

/**
 * Write the reconciliation overlay next to the profiles and report it for
 * `patchFiles`; when none is needed, drop a stale one from an earlier launch.
 * @param {import('@deepseek-ai/dsh-app-boot').Profile} profile
 * @param {import('@deepseek-ai/cordis-plugin-include').PatchOptions[]} [homeLayer] Home-level overrides.
 * @returns {string[]} the `patchFiles` argument for this launch
 */
export function reconcileSearchSelector(profile, homeLayer = []) {
  const file = join(dirname(profile.dir), SEARCH_PATCH_NAME)
  const rows = searchSelectorPatch(profile, homeLayer)
  if (rows === undefined) {
    rmSync(file, { force: true })
    return []
  }
  writeFileSync(file, stringify(rows), 'utf8')
  return [file]
}
