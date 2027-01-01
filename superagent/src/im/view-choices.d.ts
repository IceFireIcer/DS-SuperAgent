export interface ImViewChoice { label: string; action: string; values: Record<string, unknown> }
export function imViewChoices(view: Record<string, unknown>): ImViewChoice[]
