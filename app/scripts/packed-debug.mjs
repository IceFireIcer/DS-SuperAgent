import childProcess from 'node:child_process'
import { createInterface } from 'node:readline'
import { integrationBudget } from '../../superagent/test/integration-budget.mjs'

export function launchPacked(executable, env, { inspectMain = false } = {}) {
  // A port released by a probe can be reused by the next probe or another process.
  const args = ['--remote-debugging-port=0']
  if (inspectMain) args.push('--inspect=127.0.0.1:0')
  const app = childProcess.spawn(executable, args, { env, stdio: ['inherit', 'inherit', 'pipe'] })
  const ready = Promise.withResolvers()
  const timer = setTimeout(() => ready.reject(new Error('Timed out waiting for Electron debugging ports.')),
    integrationBudget(30_000)).unref()
  app.once('error', ready.reject)
  app.once('exit', () => ready.reject(new Error('The app exited before announcing its debugging ports.')))

  let port
  let mainPort
  const output = createInterface({ input: app.stderr, crlfDelay: Infinity })
  output.on('error', ready.reject)
  output.on('line', line => {
    const endpoint = /^(DevTools|Debugger) listening on ws:\/\/127\.0\.0\.1:(\d+)\//u.exec(line)
    if (endpoint) {
      if (endpoint[1] === 'DevTools') port = Number(endpoint[2])
      else mainPort = Number(endpoint[2])
      if (port && (!inspectMain || mainPort)) ready.resolve({ port, mainPort })
    } else if (line.includes('Cannot start http server for devtools')) {
      ready.reject(new Error('DevTools could not bind its debugging port.'))
    } else if (line.includes('Starting inspector on') && line.includes('failed')) {
      ready.reject(new Error('The main process inspector could not bind its debugging port.'))
    } else {
      console.error(line)
    }
  })
  return { app, ports: ready.promise.finally(() => clearTimeout(timer)) }
}
