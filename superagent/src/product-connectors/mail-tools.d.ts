import type { NativeTool } from '../native-sessions.js'
import type { MailSession } from './mail-session.js'

export type MailTool = 'mail_search' | 'mail_read' | 'mail_draft' | 'mail_update' | 'mail_send'
export function nativeMailTools(invoke: (tool: MailTool, args: Record<string, unknown>, signal: AbortSignal) => Promise<string>): NativeTool[]
export function parseAddresses(value: string): string[]
export function allAddressesAllowed(to: string, cc: string, bcc: string, allowed: string[]): boolean
export function resolveAttachments(dir: string | undefined, names: string[], signal: AbortSignal): Promise<Array<{ filename: string; content: Buffer }>>
export function saveAttachments(session: MailSession, messages: Awaited<ReturnType<MailSession['read']>>['messages'],
  dir: string, signal: AbortSignal, authorize: () => Promise<void>): Promise<string[]>
