interface GoogleGrant { access: string; refresh: string }
export function googleSignIn(fetcher?: typeof fetch): {
  ready(): boolean
  start(address: string, accept: (email: string, grant: string, signal: AbortSignal) => Promise<void>): Promise<{ loginId: string; openUrl: string }>
  refresh(grant: GoogleGrant, address: string): Promise<GoogleGrant>
  status(id: string, cancel?: boolean): 'pending' | 'authorized' | 'expired' | 'cancelled' | 'failed'
  disconnect(address: string): void
  close(): void
}
