import { createHash } from 'node:crypto'
import { CoreError } from './model.js'
import type { ProductCredentialRecords } from './product-credential-vault.js'

interface DisabledProvider { id: string; profile: Record<string, unknown> }

const allowed = new Set(['models', 'displayName', 'api', 'baseURL', 'apiKeyEnv', 'modelOverrides', 'retryPolicy',
  'defaultInput', 'defaultContextWindow', 'defaultMaxTokens', 'requestImageMaxBytes', 'compat'])

// DSH has no enabled flag. Keep the user layer and its existing reference before removing the live route.
export function providerArchive(records: Partial<ProductCredentialRecords>, instanceId?: string) {
  if (!instanceId || !records?.readRecord || !records.modifyRecord) return
  const scope = 'ds-superagent-profile/providers-' + createHash('sha256').update(instanceId).digest('hex')
  function payload(record: Awaited<ReturnType<ProductCredentialRecords['readRecord']>>) {
    if (record === undefined) return []
    if (record.kind !== 'grant' || !Array.isArray(record.payload)) {
      throw new CoreError('INVALID_CONFIG', 'The disabled provider settings are unavailable.')
    }
    return record.payload as DisabledProvider[]
  }
  return {
    async list() { return payload(await records.readRecord!(scope)) },
    async store(id: string, profile?: Record<string, unknown>) {
      if (profile && !archivable(profile)) throw new CoreError('INVALID_INPUT', 'Only providers managed in these settings can be disabled.')
      await records.modifyRecord!(scope, async current => {
        const next = payload(current).filter(item => item.id !== id)
        if (profile) next.push({ id, profile })
        return { kind: 'grant', payload: next }
      })
    },
  }
}

export function archivable(profile: Record<string, unknown>) {
  return Object.keys(profile).every(field => allowed.has(field))
    && (profile.baseURL === undefined || typeof profile.baseURL === 'string' && URL.canParse(profile.baseURL)
      && !/[?#]/u.test(profile.baseURL) && !new URL(profile.baseURL).username && !new URL(profile.baseURL).password)
}
