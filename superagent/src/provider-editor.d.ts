import type { Context } from '@deepseek-ai/cordis'
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import type { ProviderSettings, ProviderCredentials, ProviderMutation, ProviderSections } from './product-providers.js'

type Payload = Record<string, unknown>
type Entry = LlmConfigurableProvider
interface Preset { id: string; name: string; api: string; baseURL: string; baseURLs?: Record<string, string> }
export function builtinPresets(): Preset[]
export function displayNameOf(provider: string, fallback?: string): string
export function providerMeta(provider: string, options?: { declared: boolean; baseURL: unknown }): Payload
export function presetOf(provider: string): Preset | undefined

interface ProviderServices {
  usable(): { settings: ProviderSettings; credentials: ProviderCredentials }
  sections(settings: ProviderSettings): ProviderSections
  profileOf(entry: Entry, map: ProviderSections, layer?: 'value' | 'base' | 'user'): unknown
  entryOf(provider: string): Entry | undefined
  refOf(profile: unknown): string | undefined
  keyRefFor(provider: string): string
  checkKey(key: unknown): string
  checkEndpoint(endpoint: unknown): string
  checkProviderModel(body: Payload, signal: AbortSignal): Promise<unknown>
  checkMutation(provider: string, body: Payload, models: unknown, all: boolean): Promise<void>
  updateSettings(settings: ProviderSettings, operations: ProviderMutation[], revision?: number, namespace?: string): Promise<void>
  keyState(provider: string, entry: Entry | undefined, map: ProviderSections, view?: boolean): Promise<unknown>
  saveKey(provider: string, entry: Entry, map: ProviderSections, value: unknown, changed: boolean,
    operations: ProviderMutation[]): Promise<() => Promise<void>>
  classifyProviderError(error: unknown): Error
  routeProblem(entry: Entry, map: ProviderSections): Error | undefined
  viewAfterSave(): Promise<unknown>
  publicEndpoint(value: unknown, preset?: Preset): string
}

export function createProviderEditor(context: Context, services: ProviderServices): {
  addProvider(payload: Payload): Promise<unknown>
  saveProvider(payload: Payload): Promise<unknown>
  saveProviderModels(payload: Payload): Promise<unknown>
  providerDetail(provider: string, options: { custom: boolean }): Promise<Payload>
  discoverModels(payload: Payload, options: { signal: AbortSignal }): Promise<Payload[]>
  testProvider(payload: Payload, options: { signal: AbortSignal }): Promise<{ ok: boolean; status?: number; code?: string; latencyMs: number }>
}
