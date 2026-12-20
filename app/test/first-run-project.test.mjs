import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { paths, state } from './helpers/fake-electron.mjs'
import { installHooks } from './helpers/register.mjs'

await installHooks()
const { chooseLocations } = await import('../src/first-run.mjs')

after(() => rmSync(paths.root, { recursive: true, force: true }))

const useThrowawayHome = t => {
  const root = realpathSync.native(mkdtempSync(join(paths.root, 'first-run-')))
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  for (const name of [homeKey, 'DS_SUPERAGENT_HOME', 'DSH_HOME']) {
    const previous = process.env[name]
    delete process.env[name]
    t.after(() => {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    })
  }
  process.env[homeKey] = root
  assert.ok(homedir() === root)
  state.paths.userData = join(root, 'desktop')
  mkdirSync(state.paths.userData)
  state.dialogs.length = 0
  state.openAnswer = undefined
  state.dialogAnswer = { response: 2 }
  return { root, locations: join(state.paths.userData, 'locations.json') }
}

test('a first start without a saved project asks only for the app data folder', async t => {
  useThrowawayHome(t)
  let boxes = 0
  state.dialogAnswer = options => {
    if (boxes++ === 0) {
      assert.match(options.detail, /^Data: /u)
      assert.doesNotMatch(options.detail, /Workspace:/u)
      return { response: 1 }
    }
    return { response: 2 }
  }

  assert.deepEqual(await chooseLocations(new AbortController().signal), { quit: true })
  const folders = state.dialogs.filter(options => options.properties?.includes('openDirectory'))
  assert.equal(folders.length, 1, 'the user is not asked for a project before Main starts')
  assert.match(folders[0].title, /data/iu)
  assert.doesNotMatch(folders[0].title, /Worker/u)
})

test('Start after reset skips the retained product at the old default and occupied siblings', async t => {
  const { root, locations } = useThrowawayHome(t)
  const previous = join(root, '.ds-superagent')
  const core = join(previous, 'superagent', 'core')
  mkdirSync(core, { recursive: true })
  const history = join(core, 'state.sqlite')
  writeFileSync(history, 'mock history')
  mkdirSync(join(root, '.ds-superagent-2'))
  const dataDir = join(root, '.ds-superagent-3')
  state.dialogAnswer = () => ({ response: state.dialogs.length === 1 ? 0 : 2 })

  assert.deepEqual(await chooseLocations(new AbortController().signal), { dataDir })
  assert.equal(state.dialogs[0].detail, `Data: ${dataDir}`)
  assert.deepEqual(JSON.parse(readFileSync(locations, 'utf8')), { dataDir })
  assert.equal(existsSync(join(dataDir, 'superagent')), true)
  assert.equal(existsSync(join(dataDir, 'superagent', 'core', 'state.sqlite')), false)
  assert.ok(readFileSync(history, 'utf8') === 'mock history')
})

test('a profile that appears during setup can still be picked explicitly', async t => {
  const { root, locations } = useThrowawayHome(t)
  const dataDir = join(root, '.ds-superagent')
  state.openAnswer = { canceled: false, filePaths: [dataDir] }
  let boxes = 0
  state.dialogAnswer = options => {
    boxes++
    if (boxes === 1) {
      assert.equal(options.detail, `Data: ${dataDir}`)
      mkdirSync(join(dataDir, 'superagent', 'sessions'), { recursive: true })
      return { response: 0 }
    }
    if (boxes === 2) {
      assert.equal(options.detail, `Data: ${dataDir}-2`)
      return { response: 1 }
    }
    return { response: boxes === 3 ? 0 : 2 }
  }

  assert.deepEqual(await chooseLocations(new AbortController().signal), { dataDir })
  assert.equal(boxes, 3)
  assert.deepEqual(JSON.parse(readFileSync(locations, 'utf8')), { dataDir })
})

test('saved locations without a project stay Main-only and create no workspace', async t => {
  const { root, locations } = useThrowawayHome(t)
  const dataDir = join(root, '.ds-superagent')
  mkdirSync(join(dataDir, 'superagent'), { recursive: true })
  writeFileSync(locations, JSON.stringify({ dataDir }))

  assert.deepEqual(await chooseLocations(new AbortController().signal), { dataDir })
  assert.deepEqual(JSON.parse(readFileSync(locations, 'utf8')), { dataDir })
  assert.equal(existsSync(join(dataDir, 'superagent')), true)
  assert.equal(existsSync(join(dataDir, 'workspace')), false)
})

test('a saved project remains selected instead of being replaced by a default', async t => {
  const { root, locations } = useThrowawayHome(t)
  const dataDir = join(root, '.ds-superagent')
  const workspace = join(root, 'my-project')
  mkdirSync(join(dataDir, 'superagent'), { recursive: true })
  mkdirSync(workspace)
  writeFileSync(locations, JSON.stringify({ dataDir, workspace }))

  assert.deepEqual(await chooseLocations(new AbortController().signal), { dataDir, workspace })
  assert.deepEqual(JSON.parse(readFileSync(locations, 'utf8')), { dataDir, workspace })
})

test('finishing a first start stores only the chosen data folder', async t => {
  const { root, locations } = useThrowawayHome(t)
  const dataDir = join(root, 'fresh-data')
  let boxes = 0
  state.dialogAnswer = () => ({ response: boxes++ === 0 ? 1 : 0 })
  state.openAnswer = { canceled: false, filePaths: [dataDir] }

  assert.deepEqual(await chooseLocations(new AbortController().signal), { dataDir })
  assert.deepEqual(JSON.parse(readFileSync(locations, 'utf8')), { dataDir })
  assert.equal(existsSync(join(dataDir, 'superagent')), true)
  assert.equal(existsSync(join(dataDir, 'workspace')), false)
})
