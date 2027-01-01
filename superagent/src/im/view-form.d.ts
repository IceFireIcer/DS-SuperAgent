import type { ImViewChoice } from './view-choices.js'

export function imViewFormText(view: Record<string, unknown>, code: string): string
export function parseImViewForm(view: Record<string, unknown>, text: string): ImViewChoice | { error: string }
