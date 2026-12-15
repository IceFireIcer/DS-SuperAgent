import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { reconcileSearchSelector, SEARCH_PATCH_NAME, searchSelectorPatch } from '../src/search-patch.mjs'

const DSH_WEB = '@deepseek-ai/dsh-web'

// A stand-in profile: dsh-base supplies the web row, Super-agent adds the auto
// provider and points the selector at it, and `user` rows model the profile's
// own cordis.patch.yml.
function profile(user = [], { auto = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ds-superagent-search-patch-'))
  const dir = join(root, 'ds-superagent')
  return {
    name: 'ds-superagent', root, dir, patchPath: join(dir, 'cordis.patch.yml'), skippedBundles: [],
    layers: [
      { packageName: '@deepseek-ai/dsh-base', packageDir: '', patchPaths: [], patches: [{ insert: [{ id: 'web', name: DSH_WEB, config: { searchProvider: 'deepseek-official', fetchProvider: 'http' } }] }] },
      { packageName: 'ds-superagent', packageDir: '', patchPaths: [], patches: [
        ...(auto ? [{ insert: [{ id: 'web-search-auto', name: 'ds-superagent/web-search' }] }] : []),
        { id: 'web', config: { searchProvider: 'auto', fetchProvider: 'http' } },
      ] },
    ],
    patches: user,
  }
}
const disabledAuto = { id: 'web-search-auto', name: 'ds-superagent/web-search', disabled: true }

describe('searchSelectorPatch', () => {
  const made = []
  const track = (...args) => { const p = profile(...args); made.push(p.root); return p }
  after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })

  test('restores the app bundles\' web selection when auto is disabled and still selected', () => {
    assert.deepEqual(searchSelectorPatch(track([disabledAuto])), [
      { id: 'web', name: DSH_WEB, config: { searchProvider: 'deepseek-official', fetchProvider: 'http' } },
    ])
  })

  test('restores route-based search with the RC1 web config and preserves a custom fetch provider', () => {
    const p = track([{ id: 'web', config: { searchProvider: 'auto', fetchProvider: 'custom-fetch' } }])
    p.layers[0].patches[0].insert[0].config = { fetchProvider: 'http' }
    assert.deepEqual(searchSelectorPatch(p, [disabledAuto]), [
      { id: 'web', name: DSH_WEB, config: { fetchProvider: 'custom-fetch' } },
    ])
    assert.equal(searchSelectorPatch(p, [disabledAuto, { id: 'web', config: { searchProvider: 'custom-search' } }]), undefined)
  })

  test('does nothing while the auto provider is enabled', () => {
    assert.equal(searchSelectorPatch(track()), undefined)
  })

  test('does nothing when the profile already names another provider', () => {
    assert.equal(searchSelectorPatch(track([disabledAuto, { id: 'web', config: { searchProvider: 'custom-one', fetchProvider: 'http' } }])), undefined)
  })
})

describe('reconcileSearchSelector', () => {
  test('writes the overlay where DSH only reads it through patchFiles, and drops it when satisfied', () => {
    const p = profile([disabledAuto])
    try {
      const [file] = reconcileSearchSelector(p)
      // Outside the profile directory itself, so DSH only reads it through patchFiles.
      assert.equal(file, join(p.dir, '..', SEARCH_PATCH_NAME))
      assert.notEqual(file, p.patchPath)
    } finally {
      rmSync(p.root, { recursive: true, force: true })
    }
  })

  test('removes a stale overlay when the auto provider is on again', () => {
    const p = profile([disabledAuto])
    try {
      const [file] = reconcileSearchSelector(p)
      assert.ok(existsSync(file))
      assert.match(readFileSync(file, 'utf8'), /searchProvider: deepseek-official/)
      // The user re-enables web-search-auto: no profile patch rows, nothing to do.
      p.patches = []
      assert.deepEqual(reconcileSearchSelector(p), [])
      assert.equal(existsSync(file), false)
    } finally {
      rmSync(p.root, { recursive: true, force: true })
    }
  })
})
