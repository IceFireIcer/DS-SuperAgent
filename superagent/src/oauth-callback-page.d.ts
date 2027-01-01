import type { ServerResponse } from 'node:http'

export function preferredCallbackLang(acceptLanguage?: string): 'en' | 'zh'
export function sendOAuthCallbackPage(response: ServerResponse, options: {
  status?: number
  ok?: boolean
  title?: string
  body?: string
  lang?: string
  closeConnection?: boolean
}): void
