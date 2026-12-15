import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { planDailyShards, planFullShards, selectDailyShard, selectFullServerTests, selectSuperagentTests, smokeTests } from './superagent-ci-tests.mjs'

const tests = new Map([
  ...smokeTests.map(name => [name, "import { Engine } from '../dist/index.js'"]),
  ['test/postgres-storage.test.mjs', "import { PostgresStorage } from '../dist/postgres-storage.js'"],
  ['test/host-process.test.mjs', "import { Engine } from '../dist/index.js'; import './process-support.mjs'"],
  ['test/test-runner.test.mjs', ''],
  ['test/session-persistence-postgres.test.mjs', "import { PostgresStorage } from '../dist/postgres-storage.js'"],
])

test('ordinary changes retain the product smoke without every process/database fixture', () => {
  for (const paths of [[], ['superagent/src/index.ts'], ['superagent/src/engine.ts'], ['superagent/package-lock.json']]) {
    assert.deepEqual(selectSuperagentTests(paths, tests), [...smokeTests].sort())
  }
})

test('changed tests and direct source imports add their regression suites even when expensive', () => {
  const selected = selectSuperagentTests(['superagent/src/postgres-storage.ts', 'superagent/test/host-process.test.mjs'], tests)
  assert.deepEqual(selected, [...smokeTests, 'test/host-process.test.mjs', 'test/postgres-storage.test.mjs', 'test/session-persistence-postgres.test.mjs'].sort())
})

test('changed shared helpers and runner code select the corresponding tests', () => {
  assert.deepEqual(selectSuperagentTests(['superagent/test/process-support.mjs', 'superagent/scripts/test.mjs'], tests),
    [...smokeTests, 'test/host-process.test.mjs', 'test/test-runner.test.mjs'].sort())
})

test('central runtime and shared mock edits do not pull every reverse import into daily CI', () => {
  const broad = new Map(tests)
  broad.set('test/product-scenario.test.mjs', "import { Engine } from '../dist/index.js'")
  broad.set('test/native-integration.test.mjs', "import { nativeContext } from '../dev/native-mock.mjs'")
  assert.deepEqual(selectSuperagentTests([
    'superagent/src/engine.ts', 'superagent/src/index.ts', 'superagent/src/model.ts',
    'superagent/src/native-sessions.ts', 'superagent/dev/native-mock.mjs',
  ], broad), [...smokeTests].sort())
})

test('selection normalizes Windows paths, deduplicates and excludes removed files', () => {
  assert.deepEqual(selectSuperagentTests(['superagent\\src\\storage.ts', 'superagent/src/storage.ts', 'superagent/test/deleted.test.mjs'], tests), [...smokeTests].sort())
})

test('daily smoke runs in two balanced shards and the plan is independent of discovery order', () => {
  const shards = planDailyShards(smokeTests)
  assert.deepEqual(shards.map(shard => shard.id), ['win1', 'win2'])
  assert.deepEqual(shards.map(shard => shard.seconds), [71, 64])
  assert.deepEqual(shards.flatMap(shard => shard.files).sort(), [...smokeTests].sort())
  assert.deepEqual(planDailyShards([...smokeTests].reverse()), shards)
  assert.deepEqual(selectDailyShard(shards[0], tests, 'win32'), shards[0].files)
})

test('a single shared helper can fill six Windows shards and one dedicated Ubuntu PTY shard', () => {
  const affected = new Map(tests)
  for (let index = 0; index < 45; index++) affected.set(`test/consumer-${index}.test.mjs`, "import './shared.mjs'")
  const large = ['test/remote-recovery.test.mjs', 'test/product-watchdog.test.mjs', 'test/hosted-product-postgres.test.mjs']
  const terminal = 'test/product-terminal.test.mjs'
  for (const file of [...large, terminal]) affected.set(file, "import './shared.mjs'")
  const selected = selectSuperagentTests(['superagent/test/shared.mjs'], affected)
  const shards = planDailyShards(selected)
  assert.deepEqual(shards.map(shard => shard.id), ['win1', 'win2', 'win3', 'win4', 'win5', 'win6', 'pty'])
  assert.deepEqual(shards.flatMap(shard => shard.files).sort(), selected)
  assert.ok(shards.every(shard => shard.files.length > 0))
  assert.deepEqual(shards.slice(0, 3).map(shard => shard.files[0]), large)
  for (const shard of shards.slice(0, -1)) assert.ok(!selectDailyShard(shard, affected, 'win32').includes(terminal))
  assert.deepEqual(selectDailyShard(shards.at(-1), affected, 'linux'), [terminal])
})

test('daily planning skips empty scopes and scales by estimated time up to the number of files', () => {
  assert.deepEqual(planDailyShards([]), [])
  const [single] = planDailyShards(['test/remote-recovery.test.mjs'])
  assert.equal(single.seconds, 180)
  assert.equal(planDailyShards(['test/remote-recovery.test.mjs']).length, 1)
  assert.deepEqual(planDailyShards(['test/product-terminal.test.mjs']).map(shard => shard.id), ['pty'])
  for (const [count, expected] of [[22, 2], [23, 3], [34, 4], [46, 5], [57, 6], [80, 6]]) {
    const files = Array.from({ length: count }, (_, index) => `test/unknown-${index}.test.mjs`)
    const shards = planDailyShards(files)
    assert.equal(shards.length, expected)
    assert.equal(shards.reduce((total, shard) => total + shard.seconds, 0), count * 8)
  }
})

test('a daily runner rejects missing, empty, unknown, duplicate and wrong-platform files before running tests', () => {
  const terminal = 'test/product-terminal.test.mjs'
  const known = new Map([...tests, [terminal, '']])
  const [shard] = planDailyShards(smokeTests)
  assert.throws(() => selectDailyShard(undefined, known, 'win32'))
  for (const files of [[], ['test/missing.test.mjs'], ['--test-shard=1/2'], [smokeTests[0], smokeTests[0]], [terminal]]) {
    assert.throws(() => selectDailyShard({ ...shard, files }, known, 'win32'))
  }
  assert.throws(() => selectDailyShard(shard, known, 'linux'))
  assert.throws(() => selectDailyShard({ ...shard, id: 'pty' }, known, 'linux'))
  assert.throws(() => selectDailyShard({ ...shard, id: 'win7' }, known, 'win32'))
})

test('the daily CLI passes only assigned files and publishes a receipt only on success', {
  skip: !['win32', 'linux'].includes(process.platform),
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'superagent-daily-shards-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const runner = join(root, 'scripts', 'superagent-ci-tests.mjs')
  for (const path of ['scripts', 'superagent/scripts', 'superagent/test']) mkdirSync(join(root, path), { recursive: true })
  copyFileSync(new URL('./superagent-ci-tests.mjs', import.meta.url), runner)
  for (const file of smokeTests) writeFileSync(join(root, 'superagent', file), '')
  const terminal = 'test/product-terminal.test.mjs'
  writeFileSync(join(root, 'superagent', terminal), '')
  writeFileSync(join(root, 'superagent/scripts/test.mjs'), `
    import { writeFileSync } from 'node:fs'
    writeFileSync('args.json', JSON.stringify(process.argv.slice(2)))
    process.exitCode = Number(process.env.TEST_EXIT)
  `)
  const output = join(root, 'output')
  const summary = join(root, 'summary')
  const run = (args, shard, exit = 0) => {
    writeFileSync(output, '')
    const result = spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', env: {
      ...process.env, CI_TEST_BASE: '', CI_TEST_SHARD: JSON.stringify(shard), TEST_EXIT: String(exit),
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
    } })
    assert.equal(result.status, exit, result.stdout + result.stderr)
    return readFileSync(output, 'utf8').trim()
  }
  assert.equal(run(['--plan-daily']), `shards=${JSON.stringify(planDailyShards([...smokeTests, terminal]))}`)
  const shards = planDailyShards([...smokeTests, terminal])
  const shard = process.platform === 'win32' ? shards[0] : shards.at(-1)
  assert.equal(run(['--daily'], shard), `${shard.id}=passed`)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'superagent/args.json'), 'utf8')), shard.files)
  assert.match(readFileSync(summary, 'utf8'), /elapsed including build/u)
  assert.equal(run(['--daily'], shard, 23), '')
  assert.equal(run(['--daily'], undefined, 1), '')
  assert.equal(run(['--daily', '--test-shard=1/2'], shard, 1), '')
})

test('full Server allocation runs each discovered file exactly once across Windows and Linux', () => {
  const terminal = 'test/product-terminal.test.mjs'
  const files = [...tests.keys(), terminal]
  const windows = selectFullServerTests(files, 'win32')
  const linux = selectFullServerTests(files, 'linux')
  assert.deepEqual(windows, [...tests.keys()].sort())
  assert.deepEqual(linux, [terminal])
  assert.deepEqual([...windows, ...linux].sort(), files.sort())
})

test('full release planning balances all Windows Server files dynamically', () => {
  const terminal = 'test/product-terminal.test.mjs'
  const files = [...tests.keys(), terminal]
  const shards = planFullShards(files)
  const windows = selectFullServerTests(files, 'win32')
  assert.ok(shards.length >= 1 && shards.length <= 6)
  assert.deepEqual(shards.map(shard => [shard.index, shard.count]), shards.map((_, index) => [index + 1, shards.length]))
  assert.deepEqual(shards.flatMap(shard => shard.files).sort(), windows)
  assert.ok(shards.every(shard => /^win[1-6]$/u.test(shard.id) && shard.files.length > 0))
  assert.deepEqual(planFullShards([...files].reverse()), shards)
})

test('full Server allocation refuses a missing PTY fixture or unsupported platform', () => {
  assert.throws(() => selectFullServerTests([...tests.keys()], 'win32'), /missing PTY fixture/u)
  assert.throws(() => selectFullServerTests(['test/product-terminal.test.mjs'], 'darwin'), /unsupported platform/u)
})
