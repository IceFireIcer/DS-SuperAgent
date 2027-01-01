export interface MailPreset {
  id: string
  name: string
  domains: string[]
  imap: { host: string; port: number; secure: boolean }
  smtp: { host: string; port: number; secure: boolean; starttls?: boolean }
}
export const PRESETS: MailPreset[]
export function presetOf(address: string): MailPreset | undefined
export const IMAP_ID: { name: string; vendor: string }
