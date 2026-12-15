import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Daily CI exercises the product loop without replaying every database/process fixture.
// This is a smoke selection, not an assertion that indirect regressions are covered.
export const smokeTests = [
  'effects', 'execution', 'main-conversation', 'main-delegation', 'main-parallel-delegation', 'policy', 'storage',
  't59-profile', 'work-observations',
].map(name => `test/${name}.test.mjs`)

const terminalTest = 'test/product-terminal.test.mjs'
const estimatedSeconds = new Map([
  ['test/cli.test.mjs', 15],
  ['test/concurrency.test.mjs', 25],
  ['test/handoff-recovery.test.mjs', 20],
  ['test/hosted-product-postgres.test.mjs', 71],
  ['test/main-parallel-delegation.test.mjs', 16],
  ['test/postgres-storage.test.mjs', 32],
  ['test/product-attachments.test.mjs', 16],
  ['test/product-execution.test.mjs', 37],
  ['test/product-github-delivery.test.mjs', 24],
  ['test/product-github-proactive.test.mjs', 15],
  ['test/product-mcp-configuration.test.mjs', 28],
  ['test/product-office.test.mjs', 22],
  ['test/product-scenario.test.mjs', 19],
  ['test/product-watchdog.test.mjs', 78],
  ['test/remote-command.test.mjs', 34],
  ['test/remote-recovery.test.mjs', 180],
  ['test/remote-stop.test.mjs', 19],
  ['test/work-observations.test.mjs', 63],
  ['test/worker-mcp-credential.test.mjs', 33],
])

const weight = file => estimatedSeconds.get(file) ?? 8

export function planDailyShards(selected) {
  const windows = selected.filter(file => file !== terminalTest)
    .sort((left, right) => weight(right) - weight(left) || left.localeCompare(right, 'en'))
  const seconds = windows.reduce((total, file) => total + weight(file), 0)
  const count = Math.min(windows.length, 6, Math.max(2, Math.ceil(seconds / 90)))
  const shards = Array.from({ length: count }, (_, index) => ({
    id: `win${index + 1}`, label: `Windows ${index + 1}/${count}`, seconds: 0, files: [],
  }))
  for (const file of windows) {
    const lightest = shards.reduce((best, shard) => shard.seconds < best.seconds ? shard : best)
    lightest.files.push(file)
    lightest.seconds += weight(file)
  }
  if (selected.includes(terminalTest)) {
    shards.push({ id: 'pty', label: 'Ubuntu PTY', seconds: weight(terminalTest), files: [terminalTest] })
  }
  const assigned = new Set(shards.flatMap(shard => shard.files))
  if (assigned.size !== selected.length || selected.some(file => !assigned.has(file))) {
    throw new Error('Daily shards must cover each selected Server test exactly once.')
  }
  return shards
}

export function planFullShards(files) {
  const selected = selectFullServerTests(files, 'win32')
  const shards = planDailyShards(selected)
  return shards.map((shard, index) => ({ ...shard, index: index + 1, count: shards.length }))
}

export function requireServerReceipts(plan, completed) {
  if (!Array.isArray(plan) || !plan.length || new Set(plan.map(shard => shard.id)).size !== plan.length) {
    throw new Error('Server validation requires a nonempty plan with unique shard IDs.')
  }
  for (const { id } of plan) {
    if (!/^(?:win[1-6]|pty)$/u.test(id) || completed?.[id] !== 'passed') {
      throw new Error(`Missing successful receipt for Server shard ${id}.`)
    }
  }
}

export function selectDailyShard(shard, tests, platform) {
  const files = shard?.files
  if (!Array.isArray(files) || !files.length || new Set(files).size !== files.length || files.some(file => !tests.has(file))) {
    throw new Error('A daily shard needs a nonempty list of unique, known Server test files.')
  }
  const windows = platform === 'win32' && /^win[1-6]$/u.test(shard.id) && !files.includes(terminalTest)
  const pty = platform === 'linux' && shard.id === 'pty' && files.length === 1 && files[0] === terminalTest
  if (!windows && !pty) throw new Error('Invalid daily shard or test platform.')
  return files
}

function report(markdown) {
  console.log(markdown)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
}

function publishDailyPlan(selected) {
  const shards = planDailyShards(selected)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `shards=${JSON.stringify(shards)}\n`)
  report([
    `### Daily Server plan · ${selected.length} files across ${shards.length} shards`,
    '', '| Runner | Files | Estimate | Test files |', '| --- | ---: | ---: | --- |',
    ...shards.map(shard => `| ${shard.label} | ${shard.files.length} | ${shard.seconds}s | ${shard.files.map(file => `\`${file}\``).join(', ')} |`),
  ].join('\n'))
}

function publishFullPlan(files) {
  const shards = planFullShards(files)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `shards=${JSON.stringify(shards)}\n`)
  report([
    `### Release Server plan · ${files.length} files across ${shards.length} Windows shards`,
    '', '| Runner | Files | Estimate | Test files |', '| --- | ---: | ---: | --- |',
    ...shards.map(shard => `| ${shard.label} | ${shard.files.length} | ${shard.seconds}s | ${shard.files.map(file => `\`${file}\``).join(', ')} |`),
  ].join('\n'))
}

export function selectFullServerTests(files, platform) {
  if (platform !== 'win32' && platform !== 'linux') throw new Error(`Full Server tests: unsupported platform ${platform}.`)
  if (!files.includes(terminalTest)) throw new Error(`Full Server tests: missing PTY fixture ${terminalTest}.`)
  if (platform === 'linux') return [terminalTest]
  return files.filter(file => file !== terminalTest).sort()
}

// Central runtime and shared fixture edits are exercised by the product smoke.
// Reverse imports would select almost every integration suite, including slow
// process/remote fixtures that belong to full release validation.
const sharedModules = new Set([
  'dev/native-mock.mjs',
  'src/engine.ts',
  'src/execution.ts',
  'src/index.ts',
  'src/main-conversation.ts',
  'src/model.ts',
  'src/native-sessions.ts',
  'src/product-host.ts',
  'src/work-delegation.ts',
  'src/work-observations.ts',
])

export function selectSuperagentTests(paths, tests) {
  const selected = new Set(smokeTests.filter(name => tests.has(name)))
  for (const raw of paths) {
    const path = raw.replaceAll('\\', '/').replace(/^\.\//u, '')
    if (!path.startsWith('superagent/')) continue
    const local = path.slice('superagent/'.length)
    if (tests.has(local)) selected.add(local)
    const name = local.split('/').at(-1).replace(/\.(?:ts|mjs)$/u, '')
    const matching = `test/${name}.test.mjs`
    if (tests.has(matching)) selected.add(matching)
    if (local === 'scripts/test.mjs') selected.add('test/test-runner.test.mjs')
    // The public index is a barrel used by nearly every integration fixture. Its
    // import alone cannot identify a targeted test, so it keeps the smoke set.
    const imported = local.startsWith('src/') && !sharedModules.has(local)
      ? `../dist/${local.slice(4).replace(/\.ts$/u, '.js')}`
      : local.startsWith('test/') ? `./${local.slice(5)}`
        : local.startsWith('dev/') && !sharedModules.has(local) ? `../${local}` : undefined
    if (!imported) continue
    for (const [file, source] of tests) {
      if (source.includes(`'${imported}'`) || source.includes(`"${imported}"`)) selected.add(file)
    }
  }
  return [...selected].filter(name => tests.has(name)).sort()
}

function main() {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const directory = join(root, 'superagent')
  const files = readdirSync(join(directory, 'test')).filter(name => name.endsWith('.test.mjs')).map(name => `test/${name}`)
  const [mode, ...flags] = process.argv.slice(2)
  let selected
  let shard
  if (mode === '--full') {
    selected = selectFullServerTests(files, process.platform)
    const correctFlags = process.platform === 'win32' ? flags.length === 1 && /^--test-shard=[1-4]\/4$/u.test(flags[0]) : !flags.length
    if (!correctFlags) throw new Error('Full Server tests require one of four Windows shards or one unsharded Ubuntu PTY job.')
    console.log(`Full Super-agent Server selection for ${process.platform}: ${selected.length}/${files.length} test files${flags.length ? ` (${flags[0]})` : ''}.`)
  } else if (mode === '--plan-full') {
    if (flags.length) throw new Error('Full release planning does not accept additional flags.')
    return publishFullPlan(files)
  } else if (mode === '--full-shard') {
    if (flags.length || !process.env.CI_TEST_SHARD) throw new Error('Full release shards require the planned CI_TEST_SHARD and no additional flags.')
    shard = JSON.parse(process.env.CI_TEST_SHARD)
    selected = selectDailyShard(shard, new Set(files), process.platform)
  } else if (mode === '--daily') {
    if (flags.length || !process.env.CI_TEST_SHARD) throw new Error('Daily Server tests require the planned CI_TEST_SHARD and no additional flags.')
    shard = JSON.parse(process.env.CI_TEST_SHARD)
    selected = selectDailyShard(shard, new Set(files), process.platform)
  } else if (mode === '--plan-daily' || mode === undefined) {
    if (flags.length || !files.length) throw new Error('Daily planning requires a Server test directory and no additional flags.')
    const tests = new Map(files.map(file => [file, readFileSync(join(directory, file), 'utf8')]))
    const base = process.env.CI_TEST_BASE
    const paths = !base || /^0+$/u.test(base) ? [] : execFileSync('git', [
      'diff', '--no-renames', '--name-only', '-z', base, 'HEAD', '--', 'superagent/',
    ], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
    selected = process.env.CI_TEST_FULL === 'true' || !base || /^0+$/u.test(base)
      ? [...tests.keys()].sort()
      : selectSuperagentTests(paths, tests)
    if (mode === '--plan-daily') return publishDailyPlan(selected)
  } else {
    throw new Error(`Unknown Server test selection mode ${mode}.`)
  }
  if (!selected.length) throw new Error('Refuse to pass an empty Server test selection.')
  console.log(selected.join('\n'))
  const started = performance.now()
  const result = spawnSync(process.execPath, ['scripts/test.mjs', ...flags, ...selected], {
    cwd: directory, stdio: 'inherit',
  })
  if (shard) {
    const elapsed = ((performance.now() - started) / 1000).toFixed(1)
    report(`### ${shard.label} · ${selected.length} files · ${shard.seconds}s estimated · ${elapsed}s elapsed including build`)
    if (result.status === 0 && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${shard.id}=passed\n`)
  }
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main() }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
