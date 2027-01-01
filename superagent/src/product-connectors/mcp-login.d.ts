import type { ServiceEntry } from './catalog.js'

export interface GrantTokens { access_token: string; refresh_token?: string; expires_in?: number }
export interface GrantData { client?: Record<string, string>; oauth?: Record<string, string> }
export function signIn(token: string, options: { fetch: typeof fetch }): Promise<{login: string}>
export function connectorLogins(request: typeof fetch): {
  view(id: string, remote: boolean): { state?: string; error?: string; loginId?: string; pending?: object; redirectUri?: string }
  start(entry: ServiceEntry, client: GrantData['client'],
    save: (grant: GrantData & { tokens: GrantTokens }, current: () => boolean) => Promise<void>): Promise<void>
  answer(id: string, loginId: string, action: string, body: Record<string, unknown>): Promise<void>
  forget(id: string): Promise<boolean>
  close(): void
}
export function refreshGrant(saved: GrantData & { refreshToken: string }, request: typeof fetch): Promise<GrantTokens>
