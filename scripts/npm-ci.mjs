import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout } from 'node:timers/promises'

const transient = /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ESOCKETTIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b|\b(?:502|503|504)\s+(?:Bad Gateway|Service Unavailable|Gateway Timeout)|npm (?:ERR!|error) code E(?:429|502|503|504)\b/iu

function runNpm({ directory, env }) {
  return new Promise((resolveRun, reject) => {
    // npm-cli.js avoids a shell on Windows and preserves argument boundaries.
    const command = process.platform === 'win32' ? process.execPath : 'npm'
    const args = process.platform === 'win32' ? [resolve(process.execPath, '../node_modules/npm/bin/npm-cli.js')] : []
    const child = spawn(command, [...args, 'ci', '--no-fund', '--no-audit'], { cwd: directory, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      process.stdout.write(chunk)
      output = (output + chunk).slice(-128000)
    })
    child.on('error', reject)
    child.on('close', status => resolveRun({ status, output }))
  })
}

export async function installDependencies({ directory, skipElectron = false, env = process.env, run = runNpm, wait = setTimeout }) {
  const installEnv = { ...env }
  if (skipElectron) installEnv.ELECTRON_SKIP_BINARY_DOWNLOAD = 'true'
  else delete installEnv.ELECTRON_SKIP_BINARY_DOWNLOAD
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await run({ directory, env: installEnv })
    if (result.status === 0) return
    if (attempt === 3 || !transient.test(result.output)) throw new Error(`npm ci failed on attempt ${attempt}\n${result.output}`)
    console.log(`Transient npm download failure, retrying in ${attempt * 10}s.`)
    await wait(attempt * 10000)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  installDependencies({ directory: resolve(process.env.GITHUB_WORKSPACE ?? '.', process.env.NPM_CI_DIRECTORY ?? '.'),
    skipElectron: process.env.NPM_CI_SKIP_ELECTRON === 'true',
  }).catch(error => { console.error(error.message); process.exitCode = 1 })
}
