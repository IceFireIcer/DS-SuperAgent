import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { parse } from 'yaml'
import { workspaceDependencyPaths } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { OFFICE_PATCH_NAME, officeRuntime, reconcileOfficeRuntime } from '../src/office-patch.mjs'

let home
let runtimeDir
const manifest = { desktopVersion: '1.0.0', platform: process.platform, arch: process.arch,
  python: '3.12.14', node: '24.24.0', pythonPackages: { pypdf: '6.1.0' } }

function makePayload() {
  const source = join(runtimeDir, 'primary-runtime')
  const paths = workspaceDependencyPaths(source, manifest)
  for (const path of [paths.node, paths.python]) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '')
  }
  mkdirSync(paths.nodePackages, { recursive: true })
  mkdirSync(paths.pythonPackages, { recursive: true })
  writeFileSync(join(source, 'runtime.json'), JSON.stringify(manifest))
  const skill = join(runtimeDir, 'office-skills', 'office', 'SKILL.md')
  mkdirSync(dirname(skill), { recursive: true })
  writeFileSync(skill, '---\ndescription: office\n---\n')
  return { ...paths, skill }
}
// A stand-in profile under a throwaway DSH_HOME.
function profile() {
  const dir = join(home, 'profiles', 'ds-superagent')
  mkdirSync(dir, { recursive: true })
  return { name: 'ds-superagent', dir, patchPath: join(dir, 'cordis.patch.yml'), skippedBundles: [], layers: [], patches: [] }
}

before(() => {
  home = mkdtempSync(join(tmpdir(), 'ds-superagent-office-patch-'))
  runtimeDir = join(home, 'runtime')
})
after(() => { rmSync(home, { recursive: true, force: true }) })

describe('officeRuntime', () => {
  test('sees a complete payload and nothing else', () => {
    assert.equal(officeRuntime(runtimeDir), undefined)
    makePayload()
    const runtime = officeRuntime(runtimeDir)
    assert.equal(runtime.source, join(runtimeDir, 'primary-runtime'))
    assert.ok(existsSync(runtime.node))
    rmSync(join(runtime.source, 'runtime.json'))
    assert.equal(officeRuntime(runtimeDir), undefined)
  })
})

test('the Host rejects an incomplete, malformed or foreign interpreter payload', () => {
  for (const entry of ['python', 'node', 'skill', 'pythonPackages', 'nodePackages']) {
    const paths = makePayload()
    rmSync(paths[entry], { recursive: true })
    assert.equal(officeRuntime(runtimeDir), undefined)
  }
  makePayload()
  for (const value of [{}, { ...manifest, arch: 'other' }]) {
    writeFileSync(join(runtimeDir, 'primary-runtime', 'runtime.json'), JSON.stringify(value))
    assert.equal(officeRuntime(runtimeDir), undefined)
  }
})

describe('reconcileOfficeRuntime', () => {
  test('enables the existing workspace tool and configures the single Office skill', () => {
    const paths = makePayload()
    const { patchFiles, node } = reconcileOfficeRuntime(profile(), runtimeDir)
    assert.equal(node, paths.node)
    assert.deepEqual(patchFiles, [join(home, 'profiles', OFFICE_PATCH_NAME)])
    const patches = parse(readFileSync(patchFiles[0], 'utf8'))
    const entries = composeEntries([[{ insert: [
      { id: 'workspace-dependencies', name: '@deepseek-ai/dsh-tool-workspace-dependencies', disabled: true },
      { id: 'skill-office', name: '@deepseek-ai/dsh-skill-office', config: { pythonEnvironment: 'user' } },
    ] }], patches])
    assert.deepEqual(entries.map(entry => entry.id), ['workspace-dependencies', 'skill-office'])
    assert.equal(entries[0].disabled, false)
    assert.deepEqual(entries[0].config, { source: join(runtimeDir, 'primary-runtime') })
    assert.deepEqual(entries[1].config, { assetRoot: join(runtimeDir, 'office-skills'), pythonEnvironment: 'workspace-dependencies' })
  })

  test('writes no overlay and drops a stale one when the payload is gone', () => {
    makePayload()
    const p = profile()
    const [file] = reconcileOfficeRuntime(p, runtimeDir).patchFiles
    assert.ok(existsSync(file))
    rmSync(join(runtimeDir, 'primary-runtime', 'runtime.json'))
    assert.deepEqual(reconcileOfficeRuntime(p, runtimeDir), { patchFiles: [] })
    assert.equal(existsSync(file), false)
  })

  test('writes no overlay without a runtime directory', () => {
    assert.deepEqual(reconcileOfficeRuntime(profile(), ''), { patchFiles: [] })
  })
})
