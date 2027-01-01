import type { Context } from '@deepseek-ai/cordis'
import type { createProductProviders } from './product-providers.js'

export function createProviderPlans(context: Context, desktopIpc: boolean, stateRoot: string, instanceId: string,
  productProviders: ReturnType<typeof createProductProviders>): {
  dispatch(input: Record<string, unknown>, remote: boolean): Promise<unknown>
  restore(): Promise<void>
  close(): Promise<void>
}
