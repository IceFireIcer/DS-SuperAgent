import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_OS !== 'Linux' || process.platform !== 'linux'
  || !/^ID=ubuntu$/mu.test(readFileSync('/etc/os-release', 'utf8'))) throw new Error('Only run in Ubuntu GitHub Actions.')

const [, , candidate, published] = process.argv
if (!candidate || !published?.endsWith(':v1.8.2')) throw new Error('Supply the candidate image and the v1.8.2 published image.')
const namespace = 'cc-upgrade-' + randomUUID()
const sidecar = namespace + '-mock'
const web = namespace + '-web'
const data = namespace + '-data'
const workspace = namespace + '-workspace'
const mounts = ['--mount', 'type=volume,src=' + data + ',dst=/data', '--mount', 'type=volume,src=' + workspace + ',dst=/workspace']
const created = []

function docker(args, input, allowFailure = false) {
  const result = spawnSync('docker', args, { encoding: 'utf8', input, timeout: 240_000, maxBuffer: 1024 * 1024 * 4 })
  if (!allowFailure && result.status !== 0) throw new Error('Docker ' + args[0] + ' failed with status ' + result.status)
  return result
}

// Keep an isolated model and an HTTP reverse proxy alive across Web replacements.
async function serve() {
  const http = await import('node:http')
  const { sendMockReply } = await import('/mock/mock-llm.mjs')
  const { previewAcceptanceReply } = await import('/mock/preview-acceptance-model.mjs')
  const stats = { requests: { main: 0, worker: 0, router: 0, auxiliary: 0 }, requestedTools: {}, held: {},
    proxied: 0, errors: 0, jobCallbacks: 0, resumed: 0, corrected: 0 }
  const gate = Promise.withResolvers()
  const approvals = new Map(['answer', 'contract', 'job'].map(name => [name, Promise.withResolvers()]))
  let upgraded = false
  http.createServer((request, response) => {
    stats.proxied++
    const proxy = http.request({ hostname: '127.0.0.1', port: 3080, method: request.method, path: request.url,
      headers: request.headers }, upstream => {
      response.writeHead(upstream.statusCode, upstream.headers)
      upstream.pipe(response)
    })
    proxy.on('error', () => { response.writeHead(502).end() })
    request.pipe(proxy)
  }).listen(3081, '127.0.0.1')
  http.createServer(async (request, response) => {
    const json = body => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (request.url === '/counts') return json(stats)
    if (request.url === '/upgraded') { upgraded = true; return json(true) }
    if (request.url === '/release') { gate.resolve(); return json(true) }
    const approval = approvals.get(request.url.slice('/approved/'.length))
    if (request.url.startsWith('/approved/') && approval) { approval.resolve(); return json(true) }
    if (request.url.endsWith('/models')) return json({ data: [{ id: 'deepseek-flash', object: 'model' }] })
    if (!request.url.endsWith('/messages') || request.method !== 'POST') return response.writeHead(404).end()
    try {
      let raw = ''
      for await (const part of request) raw += part
      const body = JSON.parse(raw)
      const tools = body.tools?.map(tool => tool.name) ?? []
      const role = tools.includes('delegate_work') ? 'main' : tools.includes('report_ready') ? 'worker'
        : tools.some(name => /^(establish_work_plan|deliver_result|assign_worker|record_work_update|acknowledge_attention_answer)/u.test(name)) ? 'router' : 'auxiliary'
      stats.requests[role]++
      const blocks = message => typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? []
      const prompts = body.messages.map(message => message.role === 'user'
        ? blocks(message).filter(part => part.type === 'text').map(part => part.text).join('\n').trim() : '')
      const index = prompts.findLastIndex((prompt, i) => prompt && !/^(You are repeating the exact same tool call|Repeated tool call detected:)/u.test(prompt)
        && (prompt.includes('CC new direction') || !blocks(body.messages[i]).some(part => part.type === 'tool_result')))
      const text = prompts[index] ?? ''
      // A stopped request can share the final user content block with its replacement.
      const taskLabel = !text.includes('[Work update]') && text.match(/CC (?:stop|steer|replace|ordinary|correct|new direction|active|plan|job)|PREVIEW parallel delivery/gu)?.at(-1)
      const completed = body.messages.slice(index + 1).flatMap(blocks).filter(part => part.type === 'tool_result').length
      const id = crypto.randomUUID()
      const invoke = (name, input) => ({ type: 'tool_use', id, name, input })
      const task = (goal, extra = {}) => ({ goal, constraints: 'Use only this project directory.',
        acceptanceCriteria: 'Read and check the requested file.', ...extra })
      const hold = label => { stats.held[label] = (stats.held[label] ?? 0) + 1 }
      let block
      if (role === 'main') {
        if (taskLabel === 'CC stop' || taskLabel === 'CC steer') { hold(taskLabel); return }
        if (taskLabel === 'CC correct' && !completed) {
          hold(taskLabel)
          await gate.promise
          block = invoke('read_work_evidence', { workItemId: 'unknown', kind: 'report' })
        } else if (taskLabel === 'CC new direction') {
          stats.corrected++
          block = { type: 'text', text: 'Correction received.' }
        } else if (taskLabel === 'CC active' && !completed) {
          block = invoke('delegate_work', { items: [task('CC inspect preview-beta.txt')] })
        } else if (taskLabel === 'CC plan' && !completed) {
          block = invoke('delegate_work', { items: [task('CC produce contract', { ref: 'contract' }),
            task('CC consume contract', { dependsOn: [{ ref: 'contract', artifact: 'cc-contract.txt', condition: 'available' }] })] })
        } else if (taskLabel === 'CC job' && !completed) {
          block = invoke('delegate_work', { items: [task('CC run a managed job and inspect cc-job.txt')] })
        } else if (!completed && stats.requests.main === 1 && prompts.some(prompt => prompt.includes('PREVIEW parallel delivery'))) {
          block = await previewAcceptanceReply(body, 'PREVIEW parallel delivery', id)
        }
      } else if (role === 'router' && tools.includes('acknowledge_attention_answer')) {
        if (!completed) block = invoke('acknowledge_attention_answer', {})
      } else if (role === 'router') {
        const prompt = prompts.findLast(value => /Ready report:|Notification |Accepted original request:|requestedItems|Call record_work_update/u.test(value))
        block = await previewAcceptanceReply(body, prompt ?? text, id)
      } else if (role === 'worker') {
        const history = prompts.join('\n')
        const read = path => invoke('read_file', { path })
        const ready = (file, artifact = false) => invoke('report_ready', { result: 'Checked ' + file,
          evidence: 'Read and checked ' + file, ...(artifact ? { artifacts: file } : {}) })
        const verify = file => invoke('run_shell', { command: 'node -e "if (!require(\'node:fs\').statSync(\'' + file + '\').size) process.exit(1)"' })
        if (history.includes('Goal:\nCC inspect') || text.includes('Continue after the Host was replaced')) {
          if (!upgraded) { hold('worker'); return }
          if (!completed) stats.resumed++
          block = [read('preview-beta.txt'), ready('preview-beta.txt')][completed]
        } else if (upgraded && history.includes('Goal:\nPREVIEW wait for A approval.') && history.includes('Approve A')) {
          const path = 'preview-alpha.txt'
          if (completed === 3) await approvals.get('answer').promise
          block = [invoke('write_file', { path, text: 'A approved and verified\n' }), read(path),
            verify(path), verify(path), ready(path, true)][completed]
        } else if (history.includes('Goal:\nCC produce')) {
          const file = 'cc-contract.txt'
          if (completed === 3) await approvals.get('contract').promise
          block = [invoke('write_file', { path: file, text: 'actual contract\n' }), read(file),
            verify(file), verify(file), ready(file, true)][completed]
        } else if (history.includes('Goal:\nCC consume')) {
          block = [read('cc-contract.txt'), ready('cc-contract.txt')][completed]
        } else if (history.includes('Goal:\nCC run a managed job')) {
          if (text.includes('Background job ') && text.includes('exit code 0')) {
            if (!completed) stats.jobCallbacks++
            block = [read('cc-job.txt'), ready('cc-job.txt')][completed]
          } else if (completed < 2) {
            if (completed === 1) await approvals.get('job').promise
            block = invoke('start_shell', {
              command: 'node -e "setTimeout(() => require(\'node:fs\').appendFileSync(\'cc-job.txt\', \'once\'), 1500)"' })
          }
        } else block = await previewAcceptanceReply(body, text, id)
      }
      if (block?.type === 'tool_use') stats.requestedTools[block.name] = (stats.requestedTools[block.name] ?? 0) + 1
      sendMockReply(response, body, id, block ?? { type: 'text', text: 'Accepted and recorded.' })
    } catch {
      stats.errors++
      if (!response.headersSent) response.writeHead(500)
      response.end()
    }
  }).listen(8765, '127.0.0.1')
}

function fixture(action) {
  const fs = require('node:fs')
  const crypto = require('node:crypto')
  const profile = '/data/profiles/web/package.json'
  const original = '/tmp/cc-original-profile'
  const sha = path => crypto.createHash('sha256').update(fs.readFileSync(path)).digest('hex')
  if (action === 'seed') {
    const role = { provider: 'deepseek-official', model: 'deepseek-flash' }
    fs.writeFileSync('/data/cordis.patch.yml', JSON.stringify([
      { id: 'llm-deepseek', config: { baseURL: 'http://127.0.0.1:8765/v1', apiKeyEnv: 'DEEPSEEK_API_KEY' } },
      { id: 'superagent', config: { main: role, router: role, worker: role } },
    ]))
    return true
  }
  if (action === 'fail') {
    fs.copyFileSync(profile, original)
    const manifest = JSON.parse(fs.readFileSync(profile))
    manifest.dependencies['cc-extra-for-upgrade-test'] = '1.0.0'
    fs.writeFileSync(profile, JSON.stringify(manifest))
  }
  if (action === 'restore') fs.writeFileSync(profile, fs.readFileSync(original))
  const files = [profile, '/data/profiles/web/node_modules/ds-superagent/package.json', '/data/core/state.sqlite',
    '/data/core/state.sqlite-wal', '/workspace/preview-beta.txt']
  if (files.filter(path => fs.existsSync(path)).length < 4 || !fs.existsSync('/workspace/preview-beta.txt')) throw new Error()
  return files.map(path => fs.existsSync(path) ? sha(path) : null)
}

function versions() {
  const { execFileSync, spawnSync } = require('node:child_process')
  const fs = require('node:fs')
  const pkg = require('/data/profiles/web/node_modules/ds-superagent/package.json')
  const dsh = execFileSync('dsh', ['--version'], { encoding: 'utf8' }).match(/\d+\.\d+\.\d+[-+.\w]*/u)?.[0]
  const lock = fs.readFileSync('/data/profiles/web/pnpm-lock.yaml', 'utf8')
  const components = {}
  const suffixes = ['agent', 'agent-loop', 'session', 'tools', 'tool-registry-native']
  const names = suffixes.map(suffix => '@deepseek-ai/dsh-' + suffix)
  const list = spawnSync('npm', ['ls', '--offline', '--global', '--all', '--json', ...names], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 30_000,
  })
  const inventory = new Map()
  function inspect(node) {
    for (const [name, pkg] of Object.entries(node.dependencies ?? {})) {
      if (names.includes(name) && pkg.version) {
        if (!inventory.has(name)) inventory.set(name, new Set())
        inventory.get(name).add(pkg.version)
      }
      inspect(pkg)
    }
  }
  if (list.stdout?.trim()) inspect(JSON.parse(list.stdout))
  for (const suffix of suffixes) {
    const name = '@deepseek-ai/dsh-' + suffix
    const fromProfile = lock.split(name + '@').slice(1).map(part => part.match(/^[\d.]+[-+.\w]*/u)?.[0]).filter(Boolean)
    const matches = new Set([...fromProfile, ...inventory.get(name) ?? []])
    components[suffix] = { versions: [...matches], profile: !!fromProfile.length, cli: inventory.has(name), peer: pkg.peerDependencies[name] }
  }
  return { product: pkg.version, plugin: pkg.name, dsh, components, node: process.version }
}

function volumeIdentity() {
  const fs = require('node:fs')
  const { createHash } = require('node:crypto')
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(1024 * 1024)
  let files = 0
  function visit(path) {
    const stat = fs.lstatSync(path)
    hash.update(JSON.stringify([path, stat.mode, stat.uid, stat.gid, stat.size, stat.mtimeMs]))
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(path).sort()) visit(path + '/' + name)
    } else if (stat.isSymbolicLink()) hash.update(fs.readlinkSync(path))
    else if (stat.isFile()) {
      const fd = fs.openSync(path, 'r')
      try {
        for (;;) {
          const length = fs.readSync(fd, buffer)
          if (!length) break
          hash.update(buffer.subarray(0, length))
        }
      } finally { fs.closeSync(fd) }
      files++
    }
  }
  visit('/data')
  visit('/workspace')
  return { files, digest: hash.digest('hex') }
}

// Run npm in a disposable container without either user volume. Require the actual packed plugin
// and the new public runtime to resolve at the same package root, with normal strict peer checks.
function assembleCandidate({ version, product, peers }) {
  const { spawnSync } = require('node:child_process')
  const { writeFileSync } = require('node:fs')
  const npm = args => spawnSync('npm', args, { encoding: 'utf8', timeout: 165_000, maxBuffer: 4 * 1024 * 1024 })
  const install = ['install', '--strict-peer-deps', '--no-audit', '--no-fund', '--save-exact']
  const packages = ['dsh', 'dsh-agent', 'dsh-agent-loop', 'dsh-session', 'dsh-tools', 'dsh-tool-registry-native']
    .map(name => '@deepseek-ai/' + name)
  const failure = (stage, result) => ({ stage, status: result.status,
    code: /npm (?:error|ERR!) code ([A-Z_0-9]+)/u.exec(result.stderr ?? '')?.[1] ?? 'UNKNOWN' })
  // npm requires project-scoped installs to declare their native build approvals in the manifest.
  const allowScripts = { ['@deepseek-ai/dsh-subprocess-local@' + version]: true, 'node-pty@1.2.0-beta.15': true, 'koffi@3.1.1': true }
  writeFileSync('package.json', JSON.stringify({ name: 'cc-runtime-check', version: '1.0.0', private: true, allowScripts }), { flag: 'wx' })
  const setup = npm([...install, ...packages.map(name => name + '@' + version), '@deepseek-ai/cordis@~4.3.0'])
  if (setup.status !== 0) return failure('runtime-install', setup)
  const list = npm(['ls', '--offline', '--depth=0', '--json'])
  if (list.status !== 0) return failure('runtime-list', list)
  const installed = JSON.parse(list.stdout).dependencies
  const components = Object.fromEntries([...packages, '@deepseek-ai/cordis'].map(name => [name, installed[name]?.version]))
  if (packages.some(name => components[name] !== version) || !/^4[.]3[.]\d+$/u.test(components['@deepseek-ai/cordis'])) {
    return { stage: 'runtime-list', code: 'VERSION_MISMATCH' }
  }
  const cli = npm(['exec', '--offline', '--', 'dsh', '--version'])
  if (cli.status !== 0 || !cli.stdout.includes(version)) return failure('runtime-cli', cli)
  const plugin = npm([...install, '/opt/ds-superagent.tgz'])
  if (plugin.status === 0) return { stage: 'plugin-install', code: 'ASSEMBLED', components }
  const diagnostic = failure('plugin-install', plugin)
  const conflicts = Object.entries(components).filter(([name, found]) => peers[name] && peers[name] !== found)
    .map(([name, found]) => ({ name, found, required: peers[name] }))
  const rejected = conflicts.find(({ name, required }) =>
    plugin.stderr.includes('peer ' + name + '@"' + required + '" from ds-superagent@' + product))
  return { ...diagnostic, components, conflicts, rejected }
}

function checkCandidate(saved) {
  const before = call(sidecar, volumeIdentity)
  const { version: product, peerDependencies: peers } = JSON.parse(readFileSync(new URL('../superagent/package.json', import.meta.url)))
  const input = { version: '0.4.0-rc.2', product, peers }
  const source = 'process.stdout.write(JSON.stringify((' + assembleCandidate + ')(' + JSON.stringify(input) + ')))'
  const result = docker(['run', '--rm', '--name', namespace + '-candidate', '--workdir', '/tmp',
    '--entrypoint', 'node', candidate, '-e', source], undefined, true)
  const after = call(sidecar, volumeIdentity)
  if (!before.files || before.files !== after.files || before.digest !== after.digest) throw new Error('Original volume changed during candidate check')
  if (result.status !== 0) throw new Error('Candidate package probe failed, status ' + result.status)
  const report = JSON.parse(result.stdout)
  console.log('Candidate assembly', JSON.stringify({ product, candidate: input.version, previous: saved.runtime,
    originalVolumeFilesUnchanged: after.files, ...report }))
  if (report.stage !== 'plugin-install' || report.code !== 'ERESOLVE' || !report.rejected) {
    throw new Error('Candidate needs separate runtime validation or a specific peer-conflict diagnosis')
  }
  console.log('BLOCKED before profile boot: npm rejected the packed plugin peer. Reopening the original sample with DSH ' + saved.runtime)
}

// Only the launch path crosses stdin. Diagnostics include control states, never
// HTTP bodies, conversation text, environment values or profile files.
async function exercise() {
  const { readFileSync } = require('node:fs')
  const { isDeepStrictEqual } = require('node:util')
  const { setTimeout: sleep } = require('node:timers/promises')
  const { login, phase, saved } = JSON.parse(readFileSync(0, 'utf8'))
  const model = async (path = 'counts') => (await fetch('http://127.0.0.1:8765/' + path)).json()
  const check = (condition, label) => { if (!condition) throw { label } }
  const same = (left, right, label) => check(isDeepStrictEqual(left, right), label)
  let lastPage
  const progress = label => process.stderr.write(phase + ' ' + label + '\n')
  const until = async (label, probe, timeout = 48_000) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const value = await probe()
      if (value) return value
      await sleep(250)
    }
    check(false, label)
  }
  const direct = 'http://127.0.0.1:3080'
  const proxy = 'http://127.0.0.1:3081'
  const initial = (await model()).proxied
  const response = await fetch(direct + login, { redirect: 'manual' })
  check(response.status === 303, 'login')
  const cookie = response.headers.getSetCookie().map(item => item.split(';')[0]).join('; ')
  // The proxy is a different route to the same public authority. Keep the
  // authority unchanged so both requests use the original launch session.
  const request = (endpoint, payload, origin, authenticate = true) => new Promise((resolve, reject) => {
    const client = require('node:http').request(origin + '/api/product', { method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { host: new URL(direct).host, ...(authenticate && { cookie }), 'content-type': 'application/json' } }, result => {
      const body = []
      result.on('data', part => body.push(part))
      result.on('error', reject)
      result.on('end', () => resolve(new Response(Buffer.concat(body), { status: result.statusCode })))
    })
    client.on('error', reject)
    client.end(JSON.stringify({ endpoint, payload }))
  })
  let instanceId
  const api = async (endpoint, payload = {}, origin = direct) => {
    const response = await request(endpoint, endpoint === 'open' ? {} : { instanceId, ...payload }, origin)
    if (endpoint === 'open' && response.status === 404) return undefined
    const result = await response.json().catch(() => ({}))
    if (!response.ok || !result.ok) {
      const code = /^[A-Z_]+$/u.test(result.error?.code) ? result.error.code : response.status
      check(false, 'API ' + endpoint + ' ' + code + (origin === proxy ? ' via proxy' : ' direct'))
    }
    return result.value
  }
  try {
    const opened = await until('open Main', () => api('open'))
    instanceId = opened.instanceId
    const conversationId = opened.conversationId ?? 'main'
    const main = value => [value.instanceId, value.conversationId ?? 'main', value.mainId, value.mainSessionId, value.routerSessionId]
    check(main(opened).every(Boolean), 'required Main identities')
    same(main(opened), main(await api('open', {}, proxy)), 'direct and reverse proxy identity')
    if (saved.main) same(main(opened), saved.main, 'original Main and Router Sessions')
    saved.main = main(opened)
    for (const origin of [direct, proxy]) {
      const guest = await request('history', { instanceId, conversationId }, origin, false)
      check(!guest.ok, 'guest must be refused')
      await guest.body.cancel()
    }
    progress('authenticated with Main ' + opened.mainId + ' and original Session ' + opened.mainSessionId)
    if (phase === 'upgrade') {
      // The published release predates destination fingerprints. The isolated operator explicitly
      // permits this fixture's old text Sessions to return to its only model service on loopback.
      const catalog = await api('providers')
      const route = catalog.providers.find(item => item.id === 'deepseek-official'
        && item.models.some(model => model.id === 'deepseek-flash'))
      check(/^[a-f0-9]{64}$/u.test(route?.destination), 'original model destination')
      for (const action of ['history', 'tools', 'tool-results', 'memory']) {
        await api('operation-policy-save', { commandId: 'upgrade-' + action, expectedRevision: 0, level: 'global',
          capability: 'model-context', resource: route.destination, action, decision: 'allow', enabled: true })
      }
      const directory = (await api('directory-options')).directories.find(row => row.root === '/workspace')
      check(directory?.id, 'original isolated workspace')
      saved.directory = directory.id
      for (const action of ['read', 'write', 'shell']) {
        await api('operation-policy-save', { commandId: 'upgrade-environment-' + action, expectedRevision: 0, level: 'global',
          capability: 'environment', resource: directory.id, action, decision: action === 'shell' ? 'confirm' : 'allow', enabled: true })
      }
      progress('operator confirmed the original model endpoint for legacy history, tools, results and recall')
    }
    const history = async (origin = direct) => (lastPage = await api('history', { conversationId, limit: 100 }, origin))
    const send = (commandId, text, options = {}) => api('send', { conversationId, commandId, text, waitFor: 'accepted', ...options })
    const receipt = async commandId => (await api('history', { conversationId, commandId }, proxy)).receipt
    const settled = (command, status = 'completed') => until(command + ' ' + status,
      async () => { const item = await receipt(command); return item?.status === status && item })
    const by = (page, goal) => page.works?.find(item => item.brief.goal === goal)
    async function approveShell(label, goal) {
      const pending = await until('one original shell approval for ' + label, async () => {
        const work = by(await history(), goal)
        if (!work?.control?.assignment) return
        const { approvals } = await api('operation-approval-list')
        return approvals.find(row => row.status === 'pending' && !row.stale && row.request.capability === 'environment'
          && row.request.resource === saved.directory && row.request.action === 'shell' && row.request.risk === 'high'
          && row.request.ticketId === work.receipt.ticketId && row.request.assignmentId === work.control.assignment.id
          && row.request.generation === String(work.control.assignment.generation))
      })
      const result = await api('operation-approval-decide', { commandId: 'approve-' + label, approvalId: pending.id,
        approved: true, reusable: false, policyRevision: pending.policyRevision, fingerprint: pending.fingerprint }, proxy)
      check(result.approval.id === pending.id && result.approval.status === 'approved', 'exact approval ' + label)
      await model('approved/' + label)
      progress('confirmed one isolated shell operation for ' + label)
    }
    const alpha = 'PREVIEW wait for A approval.'
    const beta = 'PREVIEW finish B independently.'
    const running = 'CC inspect preview-beta.txt'
    const card = work => [work.brief.id, work.brief.workItemId, work.brief.mainMessageId, work.brief.sourceEventId,
      work.receipt.ticketId, work.control.assignment.sessionId, work.control.permissions.actorId]
    const attention = work => ({ conversationId, workItemId: work.brief.workItemId, ticketId: work.receipt.ticketId,
      attentionId: work.control.attention.id, attentionVersion: work.control.attention.version })
    const ready = (page, goal) => {
      const work = by(page, goal)
      return work?.outcome?.status === 'success' && work.update?.id && work.progress?.deliveries.some(row => row.state === 'sent')
        && page.messages.some(row => row.workUpdate?.updateId === work.update.id)
    }
    const sent = async (page, goal, origin = direct) => {
      const work = by(page, goal)
      check(ready(page, goal) && work.outcome.reportId && work.progress.report?.id === work.outcome.reportId, 'report and result')
      const review = await api('delivery-review', { conversationId, mainId: opened.mainId, workBriefId: work.brief.id,
        workItemId: work.brief.workItemId, ticketId: work.receipt.ticketId }, origin)
      const receipts = review.items.filter(row => row.purpose === 'result')
      const local = receipts[0]
      check(receipts.length === 1 && local.platform === 'local' && local.attempts === 1 && local.state === 'sent'
        && local.eventId === work.brief.sourceEventId && local.actorId === work.control.permissions.actorId, 'one result at original audience')
      check(page.messages.filter(row => row.role === 'main' && row.workUpdate?.updateId === work.update.id).length === 1,
        'one visible Main response')
      return [work.update.id, work.outcome.reportId, local.deliveryId, local.attemptKey]
    }
    const artifact = async (page, goal, path, expected, origin = direct) => {
      const workItemId = by(page, goal).brief.workItemId
      const file = await api('artifact-read', { conversationId, workItemId, path }, origin)
      same(file.text, expected, 'reported file content')
      same(readFileSync('/workspace/' + path, 'utf8'), expected, 'physical file content')
    }
    if (phase === 'release') {
      await api('preset-create', { commandId: 'preset-old', preset: { id: 'legacy', name: 'Upgrade',
        model: { provider: 'deepseek-official', model: 'deepseek-flash' }, instructions: 'Verify the requested file.', skills: [] } })
      const rule = await api('schedule-create', { commandId: 'future', title: 'Upgrade', text: 'Review future work.',
        timezone: 'UTC', when: { kind: 'at', at: Date.now() + 86400000 }, target: { kind: 'main' } })
      saved.ruleId = rule.ruleId
      await send('parallel', 'PREVIEW parallel delivery')
      await settled('parallel')
      await until('A waiting and B delivered', async () => {
        const page = await history()
        return by(page, alpha)?.control?.attention?.status === 'waiting' && ready(page, beta)
      })
    }
    const preset = (await api('preset-list')).items.find(item => item.id === 'legacy')
    const rule = await api('schedule-read', { ruleId: saved.ruleId })
    const usage = await api('product-usage')
    check(preset?.revision === 1 && rule.status === 'active' && rule.target.kind === 'main', 'legacy preset and schedule')
    check(usage.total.calls >= (saved.calls ?? 1) && usage.roles.worker.calls > 0 && usage.total.totalTokens >= (saved.tokens ?? 1),
      'historical usage retained')
    const legacy = [preset, rule.ruleId, rule.target, rule.nextAt, rule.authorizedBy, rule.text]
    if (saved.legacy) same(legacy, saved.legacy, 'legacy settings and target')
    Object.assign(saved, { legacy, calls: usage.total.calls, tokens: usage.total.totalTokens })
    if (phase === 'restored') {
      await send('running', 'CC active')
      await settled('running')
      await until('first Worker call in progress', async () => by(await history(), running)?.control?.assignment?.state === 'running'
        && (await model()).held.worker)
    }
    for (const origin of [direct, proxy]) {
      const page = await history(origin)
      const a = by(page, alpha)
      const b = by(page, beta)
      const original = [card(a), card(b), await sent(page, beta, origin)]
      check(original.flat().every(Boolean) && a.brief.id === b.brief.id && a.receipt.ticketId !== b.receipt.ticketId, 'parallel allocation')
      if (saved.original) same(original, saved.original, 'original work identity and confirmed result')
      saved.original = original
      if (phase !== 'restart') {
        check(a.control.attention?.status === 'waiting' && a.control.permissions.canAnswer && !a.control.attention.read,
          'unanswered question, unread owner and permission')
        if (saved.question) same(attention(a), saved.question, 'unanswered original target')
        saved.question = attention(a)
      }
      if (phase !== 'release') {
        const active = by(page, running)
        if (saved.active) same(card(active), saved.active, 'retained active work and Worker Session')
        saved.active = card(active)
        if (phase === 'restored') {
          check(active.control.assignment.state === 'running', 'active during replacement')
          saved.generation = active.control.assignment.generation
        }
      }
      await artifact(page, beta, 'preview-beta.txt', 'B completed independently\n', origin)
    }
    progress('legacy preset, future schedule, original actor, Session, history, file and single sent result ' + saved.original[2][2]
      + ', retained calls=' + usage.total.calls + ' tokens=' + usage.total.totalTokens)
    if (phase === 'upgrade') {
      // The interrupted v1.8.2 relay still owns its ordered lane for up to 61 seconds.
      await until('active recovered to same Session', async () => {
        const page = await history()
        const current = by(page, running)
        if (current?.status === 'failed') {
          const checks = await api('work-checkpoints', { ticketId: current.receipt.ticketId, limit: 10 })
          const failure = checks.items.find(row => row.stage === 'failure')
          const cause = /destination lacks permission|Session is already|Session.*owned|not configured|model changed|unauthorized|migration.required|timed out|no longer|session.*unavailable|provider.*unavailable/iu
          const reason = cause.exec(failure?.reason ?? '')?.[0]
          check(false, 'active Worker failed ' + (reason ? reason.split(' ')[0] : 'other'))
        }
        return ready(page, running)
      }, 100_000)
      check(by(lastPage, running).control.assignment.generation !== saved.generation, 'successor generation')
      await api('work-question-read', saved.question, proxy)
      const work = by(await history(), alpha)
      check(work.control.attention.read && work.control.permissions.canAnswer, 'read receipt after proxy reconnect')
      const answer = { ...saved.question, commandId: 'answer-once', expectedGeneration: work.control.assignment.generation,
        expectedDirectionVersion: work.control.ticketVersion, text: 'Approve A' }
      const first = await api('work-answer', answer, proxy)
      same(first.input.id, (await api('work-answer', answer)).input.id, 'same answer receipt')
      await approveShell('answer', alpha)
      await until('A completes after answer', async () => ready(await history(), alpha))
      progress('successor resumed, one answer and result')
      const correcting = await send('correcting', 'CC correct')
      await until('correcting Main call', async () => (await model()).held['CC correct'])
      const queued = await send('queued', 'CC ordinary')
      const correction = { mode: 'correct', replyTo: correcting.messageId }
      await send('correction', 'CC new direction', correction)
      await model('release')
      await settled('correcting')
      const changed = await settled('correction')
      check(changed.correction.mode === 'same-turn' && changed.correction.firstRequest.step === 2, 'step input received by Main')
      same((await settled('queued')).messageId, queued.messageId, 'queued after step input')
      same((await send('queued', 'CC ordinary')).messageId, queued.messageId, 'ordinary input replay')
      await send('slow', 'CC steer')
      await until('steer Main call', async () => (await model()).held['CC steer'])
      await send('replacement', 'CC replace', { mode: 'steer' })
      await settled('slow', 'stopped')
      await settled('replacement')
      const stop = await send('stopping', 'CC stop')
      await until('stop Main call', async () => (await model()).held['CC stop'])
      await api('stop-main', { conversationId, commandId: 'stop-once', messageId: stop.messageId }, proxy)
      await settled('stopping', 'stopped')
      progress('queue replay, step 2 correction, steer and explicit stop')
      await send('dependency', 'CC plan')
      await settled('dependency')
      await approveShell('contract', 'CC produce contract')
      await until('explicit dependencies', async () => {
        const page = await history()
        return ready(page, 'CC produce contract') && ready(page, 'CC consume contract')
      })
      progress('dependent tickets both delivered')
      await send('background', 'CC job')
      await settled('background')
      await approveShell('job', 'CC run a managed job and inspect cc-job.txt')
      await until('job returned to Worker', async () => ready(await history(), 'CC run a managed job and inspect cc-job.txt'))
    }
    if (phase === 'upgrade' || phase === 'restart') {
      const page = await history(proxy)
      const producer = by(page, 'CC produce contract')
      const consumer = by(page, 'CC consume contract')
      const plan = await api('work-plan-read', { conversationId, workBriefId: producer.brief.id })
      const consumerEntry = plan.items.find(row => row.id === consumer.brief.workItemId)
      same(consumerEntry.dependencies, [{ workItemId: producer.brief.workItemId, artifact: 'cc-contract.txt', condition: 'available' }],
        'explicit dependencies retained')
      await artifact(page, alpha, 'preview-alpha.txt', 'A approved and verified\n', proxy)
      await artifact(page, 'CC produce contract', 'cc-contract.txt', 'actual contract\n', proxy)
      same(readFileSync('/workspace/cc-job.txt', 'utf8'), 'once', 'job effect applied once')
      const results = []
      for (const goal of [alpha, beta, running, 'CC produce contract', 'CC consume contract', 'CC run a managed job and inspect cc-job.txt']) {
        results.push(await sent(page, goal, proxy))
      }
      if (saved.results) same(results, saved.results, 'no repeated delivery after restart')
      saved.results = results
      const counts = await model()
      const approvals = (await api('operation-approval-list')).approvals.filter(row => row.request.action === 'shell')
      check(approvals.length === 3 && approvals.every(row => row.status === 'used' && !row.reusable), 'three consumed approvals')
      check(counts.jobCallbacks === 1 && counts.requestedTools.start_shell === 2 && counts.corrected === 1,
        'one blocked job request, one approved launch, one callback and one correction')
      progress('real files=4, shell approvals used=3, managed job writes=1 callbacks=1, six local recipients with one delivery attempt each')
    }
    const stats = await model()
    check(stats.proxied > initial && !stats.errors, 'reverse proxy and mock')
    progress('counts ' + JSON.stringify(stats))
    process.stdout.write(JSON.stringify(saved))
  } catch (error) {
    const work = lastPage?.works?.map(row => [row.receipt?.status, row.status, row.outcome?.status,
      row.control?.assignment?.state, row.control?.attention?.status, row.progress?.reason, row.progress?.deliveries?.map(item => item.state)])
    const line = error?.stack?.match(/\[eval\]:\d+:\d+/u)?.[0]
    progress('FAILED ' + (error?.label ?? line ?? 'browser request') + ' ' + JSON.stringify({ work, counts: await model() }))
    process.exitCode = 1
  }
}

function call(container, fn, argument) {
  const source = 'process.stdout.write(JSON.stringify((' + fn + ')(' + JSON.stringify(argument) + ')))'
  return JSON.parse(docker(['exec', container, 'node', '-e', source]).stdout)
}

async function run(phase, image, saved = {}) {
  console.log('Starting', phase, image)
  if (phase === 'upgrade') docker(['exec', sidecar, 'node', '-e', 'fetch("http://127.0.0.1:8765/upgraded")'])
  docker(['run', '--detach', '--name', web, '--network', 'container:' + sidecar, ...mounts,
    '-e', 'DSH_HOST=127.0.0.1', '-e', 'DSH_TRUSTED_HOST=127.0.0.1', '-e', 'DSH_TELEMETRY_DISABLED=1',
    '-e', 'DS_SUPERAGENT_LEASE_MS=2000', '-e', 'DEEPSEEK_API_KEY=mock-key', image])
  const deadline = Date.now() + 60_000
  let login
  do {
    const logs = docker(['logs', web])
    const output = logs.stdout + logs.stderr
    login = stripVTControlCharacters(output).match(/dsh web:\s+https?:\/\/[^\s/]+(\/\?token=[^\s)]+)/u)?.[1]
    if (login) {
      if (phase === 'upgrade' && !output.includes('previous Web profile retained')) throw new Error('No previous profile retained')
      break
    }
    await sleep(400)
  } while (Date.now() < deadline)
  if (!login) throw new Error('No Web login supplied during ' + phase)
  const actual = call(web, versions)
  const expected = image === published ? '1.8.2' : JSON.parse(readFileSync(new URL('../superagent/package.json', import.meta.url))).version
  if (actual.product !== expected || actual.plugin !== 'ds-superagent') throw new Error('Incorrect product version')
  console.log(phase, JSON.stringify(actual))
  if (!actual.dsh || Object.values(actual.components).some(item => item.versions.some(version => version !== actual.dsh))) {
    throw new Error('Profile and CLI versions disagree')
  }
  const source = '(' + exercise + ')().catch(() => process.exit(1))'
  const check = docker(['exec', '-i', sidecar, 'node', '-e', source], JSON.stringify({ phase, saved, login }), true)
  for (const line of check.stderr.split('\n')) if (line.startsWith(phase + ' ')) console.log(line)
  if (check.status !== 0) throw new Error(phase + ' Web acceptance failed with status ' + check.status)
  if (phase === 'restored') docker(['kill', web])
  else docker(['stop', '--time', '10', web])
  docker(['rm', web])
  await sleep(2500)
  return { ...JSON.parse(check.stdout), runtime: actual.dsh }
}

try {
  for (const volume of [data, workspace]) {
    docker(['volume', 'create', volume])
    created.push(volume)
  }
  const dev = fileURLToPath(new URL('../superagent/dsh/dev', import.meta.url))
  docker(['run', '--detach', '--name', sidecar, '--network', 'none', ...mounts,
    '--mount', 'type=bind,src=' + dev + ',dst=/mock,readonly', '--entrypoint', 'node', candidate,
    '--input-type=module', '-e', 'await (' + serve + ')()'])
  call(sidecar, fixture, 'seed')
  const legacy = await run('release', published)
  const before = call(sidecar, fixture, 'snapshot')
  const blocked = call(sidecar, fixture, 'fail')
  const failure = docker(['run', '--rm', '--network', 'none', '--name', namespace + '-check', ...mounts, candidate, '--help'], undefined, true)
  if (!failure.status || !failure.stderr.includes('Extra profile dependencies require a manual upgrade')) throw new Error('Expected dependency refusal')
  const unchanged = call(sidecar, fixture, 'snapshot')
  const restored = call(sidecar, fixture, 'restore')
  if (JSON.stringify(blocked) !== JSON.stringify(unchanged) || JSON.stringify(before) !== JSON.stringify(restored)) {
    throw new Error('Changed manifest, installed package, SQLite or workspace after failed upgrade')
  }
  console.log('Blocked before profile replacement. Manifest, release plugin, SQLite, WAL and artifact bytes retained. Reopening v1.8.2.')
  const active = await run('restored', published, legacy)
  const upgraded = await run('upgrade', candidate, active)
  checkCandidate(upgraded)
  await run('restart', candidate, upgraded)
  console.log('PASS migrated original Main over direct and proxied authenticated requests, three states, no duplicate local result')
} finally {
  for (const id of [web, namespace + '-check', namespace + '-candidate', sidecar]) docker(['rm', '--force', id], undefined, true)
  for (const volume of created) docker(['volume', 'rm', volume])
}
