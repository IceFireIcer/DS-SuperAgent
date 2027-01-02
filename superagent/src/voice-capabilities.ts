import { createRequire } from 'node:module'

interface Provider {
  id: string
  name: string
  location: 'host-local' | 'cloud'
  preparation?: { phase: string; reason?: string }
  availability?: { phase: string; reason?: string }
}
interface PublicContext { get(name: string): unknown }
interface Snapshot { selection?: { providerId: string }; selected?: string; providers: Provider[] }

const auditedVersion = '0.3.0-rc.1'
const require = createRequire(import.meta.url)
function packageVersion(name: string) {
  try {
    const { version } = require(name + '/package.json') as { version?: unknown }
    return typeof version === 'string' ? version : undefined
  } catch { return undefined }
}

function providerStatus(context: PublicContext, key: 'speechToText' | 'textToSpeech') {
  try {
    const service = context.get(key) as { snapshot(): Snapshot } | undefined
    const result = service?.snapshot()
    const provider = result?.providers.find(item => item.id === (result.selection?.providerId ?? result.selected))
    if (provider) {
      const { id, name, location } = provider
      const state = key === 'speechToText' ? provider.preparation : provider.availability
      const ready = !state || state.phase === 'ready' || key === 'speechToText' && ['standby', 'waking'].includes(state.phase)
      const reason = ready ? undefined : state?.reason ?? state?.phase
      return { ready, provider: { id, name, location }, reason }
    }
  } catch { /* A failed snapshot cannot qualify a service. */ }
  return { ready: false, provider: null }
}

export async function voiceAccountState(context: PublicContext) {
  try {
    const service = context.get('deepseekAccount') as { getState(): Promise<{ status: string }> } | undefined
    if (service) return (await service.getState()).status === 'credential-stored' ? 'signed-in' : 'signed-out'
  } catch { /* The account may have been withdrawn while reading its status. */ }
  return 'unknown'
}

/** The pinned services expose recording transcription and reply synthesis. Neither opens a duplex call. */
export function voiceCapabilityStatus(context: PublicContext, model: { provider: string; model: string } | undefined,
  access: { authorized: boolean; paired: boolean }, versionOf = packageVersion) {
  const blockers: { code: string; recovery: string }[] = []
  const hostVersion = versionOf('@deepseek-ai/dsh') ?? null
  if (!hostVersion) blockers.push({ code: 'HOST_VERSION_UNKNOWN', recovery: 'status' })
  else if (hostVersion !== auditedVersion) blockers.push({ code: 'HOST_VERSION_UNVERIFIED', recovery: 'status' })
  if (!access.authorized) blockers.push({ code: 'MAIN_COMMAND_REQUIRED', recovery: 'devices' })
  if (!model || model.provider === 'unconfigured' || model.model === 'unconfigured') blockers.push({ code: 'MAIN_MODEL_REQUIRED', recovery: 'roles' })
  const recognition = providerStatus(context, 'speechToText')
  const synthesis = providerStatus(context, 'textToSpeech')
  const recognitionVersion = versionOf('@deepseek-ai/dsh-experimental-speech-to-text') ?? null
  const synthesisVersion = versionOf('@deepseek-ai/dsh-text-to-speech') ?? null
  if (!recognitionVersion) blockers.push({ code: 'RECOGNITION_VERSION_UNKNOWN', recovery: 'status' })
  else if (recognitionVersion !== auditedVersion) blockers.push({ code: 'RECOGNITION_VERSION_UNVERIFIED', recovery: 'status' })
  if (!synthesisVersion) blockers.push({ code: 'SYNTHESIS_VERSION_UNKNOWN', recovery: 'status' })
  else if (synthesisVersion !== auditedVersion) blockers.push({ code: 'SYNTHESIS_VERSION_UNVERIFIED', recovery: 'status' })
  if (!recognition.provider) blockers.push({ code: 'RECOGNITION_UNAVAILABLE', recovery: 'plugins' })
  else if (!recognition.ready) blockers.push({ code: 'RECOGNITION_NOT_READY', recovery: 'account' })
  blockers.push({ code: 'DUPLEX_CONTRACT_MISSING', recovery: 'status' }, { code: 'CALL_METERING_MISSING', recovery: 'usage' })
  return { ready: false, hostVersion, auditedVersion, paired: access.paired, authorized: access.authorized,
    mainModel: model ? { provider: model.provider, model: model.model } : null, recognition, synthesis,
    versions: { recognition: recognitionVersion, synthesis: synthesisVersion },
    assessment: { method: 'public-api-inspection', calls: 0 },
    contract: { continuousInput: false, streamedReplyAudio: synthesis.ready, callCancellation: false, callUsage: false }, blockers }
}
