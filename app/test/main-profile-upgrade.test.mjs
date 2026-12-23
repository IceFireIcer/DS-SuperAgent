import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { app, paths } from './helpers/fake-electron.mjs'
import { state as hostState } from './helpers/fake-host-process.mjs'
import { startApp, waitFor } from './helpers/app-harness.mjs'
import { installHooks } from './helpers/register.mjs'
import { initProfile, resolveProfileDir } from '@deepseek-ai/dsh-app-boot'
import { SUPERAGENT_PROFILE } from '../src/profile.mjs'

await installHooks()
Object.defineProperty(process, 'platform', { value: 'win32' })

test('the installed app starts with unresolved work and keeps a non-restorable upgrade snapshot', async t => {
  t.after(() => { hostState.release(); app.quit() })
  await startApp({ prepare: hostHome => {
    // Upgrade inspection runs before the new Host claims the current bundle list.
    const profile = resolveProfileDir(SUPERAGENT_PROFILE, hostHome)
    initProfile(profile, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app',
      '@deepseek-ai/dsh-experimental-voice-input-bundle', 'ds-superagent'])
    const core = join(hostHome, 'core')
    mkdirSync(core, { recursive: true })
    writeFileSync(join(core, 'profile-version.json'), JSON.stringify({ version: '1.3.6/1.3.6/0.2.2-rc.1' }))
    using db = new DatabaseSync(join(core, 'state.sqlite'))
    db.exec('CREATE TABLE records(instance_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(instance_id, kind, id)); PRAGMA user_version=2;')
    db.prepare('INSERT INTO records VALUES (?, ?, ?, ?)').run('local', 'effect', 'pending-action', '{"state":"pending"}')
  } })

  const operations = join(paths.userData, 'logs', 'operations.jsonl')
  const logged = pattern => existsSync(operations) && pattern.test(readFileSync(operations, 'utf8'))
  await waitFor(() => hostState.starts > 0 || logged(/PROFILE_PREPARATION_FAILED/u),
    'finish upgrade preparation', 3000)
  assert.equal(hostState.starts, 1, 'the newly installed app must start its Host')
  hostState.release()
  await waitFor(() => hostState.running, 'start the Host')
  await waitFor(() => logged(/UPGRADE_BACKUP_RESTORE_BLOCKED/u), 'log the non-restorable upgrade snapshot')

  const backups = readdirSync(join(paths.userData, 'backups'))
  assert.equal(backups.length, 1)
  const manifest = JSON.parse(readFileSync(join(paths.userData, 'backups', backups[0], 'manifest.json'), 'utf8'))
  assert.equal(manifest.purpose, 'upgrade')
  assert.equal(manifest.sessions.count, 0)
  assert.equal(manifest.business.unresolved, 1)
  assert.equal(manifest.business.blockers.effect, 1)
})
