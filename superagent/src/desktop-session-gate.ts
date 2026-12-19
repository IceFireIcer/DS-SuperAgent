import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { ClassicSessionAccess } from './classic-session.js'
import type { ProductHost } from './product-host.js'

type UpgradeRoute = {
  path: string
  handler(request: IncomingMessage, socket: Duplex, head: Buffer, peer?: PeerScope): void | Promise<void>
}
type WebServer = { registerUpgrade(route: UpgradeRoute): () => void }
type Connection = { browserPeer: PeerScope }
type Notification = { event: string; args: readonly unknown[] }
type Invocation = {
  event: string
  request: { signal?: AbortSignal }
  context: { agentId: string }
  resolve(outcome: { kind: 'next' }): void
}
type EventSource = (signal: AbortSignal) => AsyncIterable<Notification | Invocation>
type Gateway = { registerRemoteEvents(source: EventSource, host: { home: string }): () => Promise<void> }

export const name = 'superagent-desktop-session-gate'
export const inject = ['superagentDesktopWebServer', 'superagentDesktopGateway', 'connection', 'superagentProduct']

export function apply(context: Context) {
  const webServer = context.get('superagentDesktopWebServer') as WebServer
  const gateway = context.get('superagentDesktopGateway') as Gateway
  const connection = context.get('connection') as Connection
  const product = context.get('superagentProduct') as ProductHost
  const classic = () => context.get('superagentClassicSession') as ClassicSessionAccess | undefined
  const sockets = new Set<Duplex>()
  let desktopPeer: PeerScope | undefined

  function revoke(detach = false) {
    classic()?.revoke()
    if (!detach || !desktopPeer) return
    const previous = desktopPeer
    desktopPeer = undefined
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    void previous.dispose().catch(() => {})
  }

  context.provide('superagentDesktopSessionGate', {
    hasDesktopOwner() {
      return sockets.size > 0 && desktopPeer?.principal.kind === 'owner'
        && desktopPeer.interactions === 'answer' && !desktopPeer.signal.aborted
    },
    bindDesktop(peer: PeerScope | undefined, proof: string) {
      if (!peer || peer === connection.browserPeer || peer.principal.kind !== 'owner'
        || peer.interactions !== 'answer' || peer.signal.aborted) return false
      if (peer !== desktopPeer) revoke(true)
      desktopPeer = peer
      classic()?.bindDesktop(peer, proof)
      return true
    },
    revoke,
  })
  context.effect(() => () => revoke(true))

  async function isMainSession(sessionId: string, allowed?: ReadonlySet<string>) {
    const binding = await product.dispatch('open').catch(() => undefined) as { instanceId: string } | undefined
    if (!binding) return false
    const main = await product.dispatch('main-session-read', { instanceId: binding.instanceId, sessionId })
      .catch(() => undefined) as { mainId: string; mainSessionId?: string; mainSessionMode?: string; readableThroughSeq?: number } | undefined
    return main?.mainSessionMode === 'native' && main.mainSessionId === sessionId && main.readableThroughSeq === undefined
      && (!allowed || allowed.has(main.mainId))
  }

  context.provide('webServer', {
    registerUpgrade(route: UpgradeRoute) {
      return webServer.registerUpgrade({ ...route, handler(request, socket, head, peer) {
        if (!peer || peer !== desktopPeer || peer.signal.aborted) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          return
        }
        sockets.add(socket)
        socket.once('close', () => { sockets.delete(socket) })
        return route.handler(request, socket, head, peer)
      } })
    },
  })
  context.provide('typertGateway', {
    registerRemoteEvents(source: EventSource, host: { home: string }) {
      return gateway.registerRemoteEvents(signal => {
        const events = source(signal)
        return (async function* () {
          for await (const event of events) {
            if ('context' in event) {
              const peer = desktopPeer
              const sessionId = event.context.agentId
              if (peer && await isMainSession(sessionId)) {
                const lifetime = AbortSignal.any([peer.signal, ...(event.request.signal ? [event.request.signal] : [])])
                if (!lifetime.aborted) {
                  yield { ...event, request: { ...event.request, signal: lifetime } }
                  continue
                }
              }
              event.resolve({ kind: 'next' })
              continue
            }
            if (event.event.startsWith('api-session/')) {
              if (!desktopPeer || desktopPeer.signal.aborted) continue
              const value = event.args[0]
              const sessionId = value && typeof value === 'object' && 'sessionId' in value ? value.sessionId : value
              if (typeof sessionId !== 'string') continue
              const grant = classic()?.forPeer(desktopPeer)
              if (!await isMainSession(sessionId, grant?.mainIds) || grant?.signal.aborted) continue
            }
            yield event
          }
        })()
      }, host)
    },
  })
}
