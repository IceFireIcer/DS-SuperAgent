export interface ServiceEntry {
  id: string
  name: string
  category: string
  about: string
  remote?: { url: string }
  headers?: Record<string, string>
  auth: { kind: 'none' | 'oauth' | 'key' | 'cli'; token?: boolean; client?: { id: string; deviceFlow: boolean };
    scopes?: string[]; keyUrl?: string; query?: string; header?: string; prefix?: string; clientSetup?: { kind: string; appUrl: string } }
}
export const CATALOG: ServiceEntry[]
export function entryOf(id: string): ServiceEntry | undefined
export function customId(name: string, taken: Set<string>): string
