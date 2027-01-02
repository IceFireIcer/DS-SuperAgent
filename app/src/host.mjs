// The Host boots the app's single DS-SuperAgent profile on a loopback port and reports the launch URL over IPC.
// Follows DeepSeek Harness apps/desktop-host/src/index.ts (MIT); see NOTICE.
import { join } from 'node:path'
import { loadLayeredEnv, reportSkippedBundles } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { INSTALL_ANCHOR, SUPERAGENT_PROFILE, appProfileLaunch, assertLocalBackupProfile, desktopEntryUrl, loadAppProfile } from './profile.mjs'
import { sessionInventory } from './product-backups.mjs'
import { createDesktopComputer } from './computer-bridge.mjs'
import { resolveConversationDirectory } from './conversation-directory.mjs'

const send = message => new Promise((resolve, reject) => {
  if (!process.connected || process.send === undefined) { resolve(); return }
  process.send(message, error => { if (error === null) resolve(); else reject(error) })
})
const computerAdapter = Symbol.for('ds-superagent.computer-adapter')

async function main() {
  const pnpm = process.argv[2]
  const profile = loadAppProfile()
  reportSkippedBundles('dsh', profile)
  const desktop = process.env.DS_SUPERAGENT_APP === '1'
  const { environment, patchFiles, completeGatewayRecovery } = appProfileLaunch(profile, { desktop, environment: loadLayeredEnv('dsh') })
  if (completeGatewayRecovery) globalThis[Symbol.for('ds-superagent.gateway-recovery')] = completeGatewayRecovery
  const computer = desktop && process.connected ? createDesktopComputer(send) : undefined
  if (computer) globalThis[computerAdapter] = computer
  const application = runProfile({
    environment,
    profile: SUPERAGENT_PROFILE,
    resolvedProfile: { profile, installAnchor: INSTALL_ANCHOR },
    patchFiles,
    args: ['--no-open', '--host', '127.0.0.1', '--port', process.env.DS_SUPERAGENT_PORT || '0'],
    ...(pnpm === undefined ? {} : {
      packageManager: { command: process.execPath, args: ['--expose-internals', pnpm], env: { ELECTRON_RUN_AS_NODE: '1' } },
    }),
  })
  let stopping
  const stop = purpose => stopping ??= (async () => {
    const running = await application.catch(() => undefined)
    let checkpoint
    let resetReady = false
    const computerClosed = await computer?.close().then(() => true, () => false)
    if (globalThis[computerAdapter] === computer) delete globalThis[computerAdapter]
    if (purpose === 'reset' && running && computerClosed !== false) {
      try {
        await running.ctx.get('superagentProduct').close('reset')
        resetReady = true
      } catch { /* The shell requires a clean close before it can queue a reset. */ }
    }
    if (purpose === 'backup' && running) {
      try {
        const product = running.ctx.get('superagentProduct')
        const persistence = running.ctx.get('sessionPersistence')
        if (!product || !persistence) throw new Error('Backup unavailable')
        assertLocalBackupProfile(process.env.DSH_HOME)
        await product.close()
        await persistence.flush()
        checkpoint = await sessionInventory(persistence, join(process.env.DSH_HOME, 'sessions'))
      } catch { /* The parent requires a verified inventory before taking a snapshot. */ }
    }
    await running?.shutdown.shutdown(0)
    await send({ type: 'shutdown-complete', resetReady, ...(checkpoint ? { checkpoint } : {}) })
    if (process.connected) process.disconnect()
  })()
  process.on('message', message => { if (message?.type === 'shutdown') void stop(message.purpose) })
  process.once('disconnect', () => { void stop() })
  const { ctx } = await application
  const [webServer, connection] = [ctx.get('webServer'), ctx.get('connection')]
  if (webServer === undefined || connection === undefined) {
    throw new Error(`The profile in ${profile.dir} does not start the engine's web server and connection`)
  }
  const missing = ['superagentProduct', 'workspaceRegistry', 'sessions', 'sessionData', 'sessionPersistence',
    'superagentSessionReader', 'sessionController', 'typertGateway'].filter(name => ctx.get(name) === undefined)
  if (missing.length > 0) throw new Error(`The profile in ${profile.dir} did not start ${missing.join(', ')}; the engine log has the cause`)
  const product = ctx.get('superagentProduct')
  if (ctx.get('sessionController') === ctx.get('superagentSessionReader') || ctx.get('sessionReferenceResolver')) {
    throw new Error('The profile did not isolate native Sessions from the product Gateway.')
  }
  const desktopGate = ctx.get('superagentDesktopSessionGate')
  if (desktop && !desktopGate) throw new Error('The profile did not start the desktop Session gate.')
  process.on('message', message => {
    if (desktop && resolveConversationDirectory(message, product, send)) return
    if (desktop && message?.type === 'ds-superagent:rollback-sessions' && typeof message.id === 'string'
      && /^[\da-f-]{36}$/u.test(message.id)) {
      if (stopping || !desktopGate?.hasDesktopOwner()) {
        void send({ type: 'ds-superagent:rollback-sessions-result', id: message.id, code: 'BACKUP_OWNER_REQUIRED' }).catch(() => {})
        return
      }
      void sessionInventory(ctx.get('sessionPersistence'), join(process.env.DSH_HOME, 'sessions'))
        .then(inventory => send({ type: 'ds-superagent:rollback-sessions-result', id: message.id, inventory }))
        .catch(error => send({ type: 'ds-superagent:rollback-sessions-result', id: message.id,
          code: error?.code === 'BACKUP_SESSION_STORE_MISMATCH' ? 'BACKUP_SESSION_STORE_MISMATCH' : 'BACKUP_SESSIONS_UNREADABLE' }))
        .catch(() => {})
      return
    }
    if (message?.type === 'ds-superagent:classic-bind') {
      const { id, cookie, proof } = message
      if (typeof id !== 'string' || typeof cookie !== 'string' || typeof proof !== 'string' || !/^[\da-f-]{36}$/u.test(proof)) return
      const admission = connection.admit({ headers: { host: `127.0.0.1:${webServer.port}`, cookie } })
      const bound = 'peer' in admission && desktopGate?.bindDesktop(admission.peer, proof) === true
      void send({ type: 'ds-superagent:classic-bound', id, bound }).catch(() => {})
      return
    }
    if (message?.type === 'ds-superagent:classic-revoke') {
      desktopGate?.revoke(message.detach === true)
      return
    }
    if (message?.type !== 'ds-superagent:workspace-read' || typeof message.id !== 'string' || !/^[\da-f-]{36}$/u.test(message.id)) return
    void (async () => {
      const { instanceId } = await product.dispatch('open')
      const { default: directory, directories } = await product.dispatch('directory-options', { instanceId })
      if (message.forReset) {
        if (!desktopGate?.hasDesktopOwner() || stopping) return null
        return { roots: directories.map(item => item.root) }
      }
      return { path: directory?.root ?? null }
    })().catch(() => null).then(result => send({ type: 'ds-superagent:workspace-read-result', id: message.id, ...result })).catch(() => {})
  })
  const url = desktopEntryUrl(ctx)
  await send({ type: 'ready', url, injections: webServer.collectIndexInjections(connection.browserPeer) })
}

main().catch(async error => {
  console.error(error)
  process.exitCode = 1
  const message = error instanceof Error ? error.message : String(error)
  await send({ type: 'fatal', message }).catch(() => undefined)
  if (process.connected) process.disconnect()
})
