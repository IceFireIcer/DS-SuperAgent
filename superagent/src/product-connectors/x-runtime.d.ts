import type { NativeTool } from '../native-sessions.js'
import type { ServiceEntry } from './catalog.js'

export interface XSettings {
  enabled?: boolean
  mode?: 'api' | 'oauth' | 'cli'
  userId?: string
  account?: string
  connectedAt?: number
  scopes?: string[]
  command?: string
  readOnly?: boolean
}

export interface XConnectorOptions {
  fetch?: typeof fetch
  port?: number
  oauthClientId?: string
}

export interface XTool {
  name: string
  write: boolean
  tool: Pick<NativeTool, 'name' | 'description' | 'parameters'> & {
    execute(args: Record<string, unknown>, execution: {
      signal: AbortSignal
      perform(run: () => Promise<unknown>): Promise<unknown>
    }): Promise<string>
  }
}

export function install(rt: {
  home: string | undefined
  config: XConnectorOptions
  settings(): XSettings
  secret(name: string): string | undefined
  save(settings: XSettings, secrets?: Record<string, string | undefined>, current?: () => boolean): Promise<void>
}): {
  sync(): Promise<void>
  dispose(): Promise<void>
  isReady(): boolean
  activeToolNames(): string[]
  tools(): XTool[]
  rowFor(): ServiceEntry & { mode: string; state: string; loginId?: string; error?: string; tools: number }
  connect(body: Record<string, unknown>): Promise<void>
  completeOAuthCode(address: string): Promise<void>
  cancel(): Promise<void>
  disconnect(): Promise<void>
  retry(): Promise<void>
  set(body: Record<string, unknown>): Promise<void>
}
