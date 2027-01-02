import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, lstat, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { integrationBudget } from '../../superagent/test/integration-budget.mjs'
import { assertHostLockFree, hostLockPath } from '../src/host-lock.mjs'
import { createOperationsLog } from '../src/operations-log.mjs'
import { profileHome } from '../src/product.mjs'
import { rollbackJournal } from '../src/rollback-install.mjs'

async function fixtureFile(path) {
  const info = await lstat(path)
  assert.ok(info.isFile() && info.nlink === 1 && await realpath(path) === path, 'Expected a private check-packed fixture file')
  return info
}

async function digest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

// Every attempt needs fresh startup evidence. A repeated failure deliberately keeps the previous journal entry.
async function waitForFailure({ instance, journal, log, expected, code, since }) {
  const deadline = Date.now() + integrationBudget(40_000)
  while (Date.now() < deadline) {
    assert.ok(instance.app.exitCode === null && instance.app.signalCode === null, 'Recovery must wait for an explicit quit')
    const events = (await createOperationsLog(log).read()).filter(event => event.at >= since)
    assert.ok(!events.some(event => ['HOST_READY', 'ROLLBACK_INSTALLING', 'UPDATE_INSTALL_REQUESTED', 'ROLLBACK_SNAPSHOT_RESTORED'].includes(event.code)),
      'A failed start must not open work, run another installer or restore data')
    if (events.some(event => event.code === code) && isDeepStrictEqual(await journal.read(), expected)) return
    await sleep(200)
  }
  throw new Error(`Expected ${code} and rollback state ${expected.state} on this startup.`)
}

// The caller owns the subsequent healthy launches and UI verification, using the original pending operation.
export async function checkRollbackRecovery({ operation, env, executable, launch, stop }) {
  for (const context of [process.env, env]) {
    assert.ok(context.GITHUB_ACTIONS === 'true' && context.RUNNER_ENVIRONMENT === 'github-hosted', 'Expected a hosted Actions runner')
  }
  const shell = env.DS_SUPERAGENT_SHELL_DATA
  const root = dirname(shell)
  assert.ok(env.DS_SUPERAGENT_MOCK_MODEL === '1' && !env.DS_SUPERAGENT_POSTGRES && isAbsolute(executable)
    && dirname(root) === await realpath(tmpdir()) && /^ds-superagent-packed-[a-zA-Z0-9]{6}$/u.test(basename(root))
    && env.DS_SUPERAGENT_HOME === join(root, 'home') && shell === join(root, 'shell')
    && env.DSH_HOME === join(root, 'personal-dsh') && env.DS_SUPERAGENT_WORKSPACE === join(root, 'workspace'),
  'Expected the isolated check-packed home, shell and workspace')
  const home = profileHome(env.DS_SUPERAGENT_HOME)
  const lock = hostLockPath(home)
  assertHostLockFree(lock)
  const program = await digest(executable)
  const journal = rollbackJournal(shell)
  await fixtureFile(join(shell, 'desktop-rollback.json'))
  const original = await journal.read()
  assert.ok(isDeepStrictEqual(original, operation) && ['installing', 'awaiting-installation'].includes(original.state),
    'Expected the original pending rollback before its first restart')
  const log = join(shell, 'logs', 'operations.jsonl')
  const snapshot = join(shell, 'backups', original.backupId)
  const manifest = join(snapshot, 'manifest.json')
  const business = join(home, 'core', 'state.sqlite')
  const profile = join(home, 'profiles', 'ds-superagent', 'cordis.patch.yml')
  const overlay = join(home, 'profiles', 'desktop.patch.yml')
  for (const path of [log, manifest, join(snapshot, 'business.sqlite'), business, profile]) await fixtureFile(path)
  const mode = (await fixtureFile(overlay)).mode & 0o777
  const before = await Promise.all([profile, overlay, business].map(digest))
  const bytes = await readFile(manifest)
  const saved = JSON.parse(bytes)
  assert.ok(saved.operationId === original.id && saved.id === original.backupId && saved.purpose === 'rollback'
    && saved.sourceVersion === original.sourceVersion && saved.targetVersion === original.version
    && saved.business.digest === await digest(join(snapshot, 'business.sqlite')), 'Expected a verified rollback snapshot')
  const results = []
  const twice = async (scenario, initial, state, code) => {
    const expected = state === 'prepared' ? initial : { ...initial, state, actualVersion: original.version }
    await journal.write(initial)
    for (let attempt = 0; attempt < 2; attempt++) {
      const since = Date.now()
      const instance = await launch()
      try {
        await waitForFailure({ instance, journal, log, expected, code, since })
      } finally { await stop(instance) }
      assertHostLockFree(lock)
      assert.ok(isDeepStrictEqual(await journal.read(), expected), 'Quit changed the recovery decision')
    }
    const result = { scenario, state, starts: 2, actualVersion: original.version, format: original.format }
    results.push(result)
    console.log(`check-packed: ${JSON.stringify({ rollbackRecovery: result })}`)
  }

  const different = { ...original, version: '0.0.0' }
  try {
    await twice('unexpected-target', different, 'wrong-version', 'PROFILE_PREPARATION_FAILED')
    try {
      const damaged = bytes.toString('utf8').replace(saved.business.digest, '0'.repeat(64))
      assert.equal(JSON.parse(damaged).business.digest, '0'.repeat(64))
      await writeFile(manifest, damaged, { flag: 'r+' })
      await twice('bad-snapshot-digest', original, 'data-unverified', 'PROFILE_PREPARATION_FAILED')
    } finally {
      await writeFile(manifest, bytes, { flag: 'r+' })
      assert.ok(bytes.equals(await readFile(manifest)), 'Snapshot manifest was not restored')
    }
    // The Host writes this generated overlay before opening the engine. A failed write leaves the live data untouched.
    try {
      await chmod(overlay, mode & ~0o222)
      await assert.rejects(async () => {
        const probe = await open(overlay, 'r+')
        await probe.close()
      },
        error => ['EACCES', 'EPERM', 'EROFS'].includes(error.code), 'The Host fault requires a read-only generated overlay')
      await twice('first-host-start', original, 'host-failed', 'HOST_FAILED')
      const prior = { ...different, sourceVersion: original.version }
      await twice('before-handoff', { ...prior, state: 'prepared' }, 'prepared', 'HOST_FAILED')
      if (original.state === 'installing') await twice('replacement-interrupted', prior, 'interrupted', 'HOST_FAILED')
    } finally {
      await chmod(overlay, mode)
      assert.equal((await fixtureFile(overlay)).mode & 0o777, mode)
    }
  } finally {
    await journal.write(original)
    assert.ok(isDeepStrictEqual(await journal.read(), original), 'Rollback journal was not restored')
  }
  assert.deepEqual(await Promise.all([profile, overlay, business].map(digest)), before)
  assert.equal(await digest(executable), program, 'Recovery changed the installed program')
  return results
}
