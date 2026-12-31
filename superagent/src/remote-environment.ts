import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { canonicalJson } from './commands.js'
import { CoreError, identifier } from './model.js'
import type { Artifact, LocalJob, LocalJobOutput, LocalJobResult } from './local-environment.js'
import type { EnvironmentConfig, ExecutionEnvironment, PreparedEnvironment } from './environment.js'
import { deriveSharedKey, exchangeKeyPair, exportPublicKey, importPrivateKey, importPublicKey, openSealed, pairingProof,
  plainShape, publicKeyFingerprint, randomToken, remoteProtocolVersion, sameSet, seal, verifyPairingResponse,
  validRemoteCommandSpec, type KeyPairMaterial, type PairingTranscript, type RemoteCommandSpec, type RemoteOperation,
  type RemoteJobRecovery, type RemotePermission, type RemoteRequest } from './remote-protocol.js'
import { RemoteSubprocess, type RemoteCommandTransport, type RemoteJobHandle } from './remote-subprocess.js'
import { sanitizeSecrets } from './sanitize.js'
import { workCopySnapshotValue, type WorkCopySnapshot } from './work-copy.js'
import { checkedWorkerStatus, sameWorkerNode, workerNodeSessionId, type WorkerNodeDescription, type WorkerNodeIdentity,
  type WorkerNodeOperation, type WorkerNodeRequest, type WorkerNodeSnapshot } from './worker-node-protocol.js'
import { defaultAssetPageBytes, environmentAssetGaps, environmentFingerprint, fileAssetId, matchesEnvironment,
  assertReferenceShape, assetPageOptions, assetReferenceFromArgs, attachmentToolInput, maxAssetBytes, maxAssetPageBytes, pageOf,
  parseSpillAssetId, spillAssetId,
  unsupportedAssetCapabilities, type EnvironmentAssetCapabilities,
  type AssetLimits, type EnvironmentAssetPage, type EnvironmentAssetReference, type EnvironmentSkillSummary, type SpillStream } from './environment-assets.js'

export type RemoteEnvironmentPermission = RemotePermission

export interface RemotePairOptions {
  id: string
  instanceId: string
  allowedActorIds: string[]
  permissions: RemoteEnvironmentPermission[]
  endpoint: string
  pairingCode: string
  expectedDeviceId: string
  expectedDeviceKey: string
  timeoutMs?: number
}

export interface RemoteEnvironmentState {
  version: 3
  id: string
  instanceId: string
  allowedActorIds: string[]
  permissions: RemoteEnvironmentPermission[]
  endpoint: string
  deviceId: string
  deviceIncarnation: string
  deviceKeyFingerprint: string
  deviceExchangeKey: string
  pairingId: string
  hostExchangePrivate: string
  hostExchangePublic: string
  hostNonce: string
  root: string
  commands?: Record<string, RemoteCommandSpec>
  assets?: AssetLimits | null
  skills?: { supported: true } | null
}

export interface PersistedRemoteEnvironmentState extends Omit<RemoteEnvironmentState, 'hostExchangePrivate'> {
  hostExchangePrivateReference: string
}

interface PairResponse {
  v: number
  pairingId: string
  deviceId: string
  signingKey: string
  exchangeKey: string
  signature: string
  sealed: string
}

interface SealedPairing {
  deviceId: string
  incarnation: string
  root: string
  instanceId: string
  environmentId: string
  allowedActorIds: string[]
  permissions: RemoteEnvironmentPermission[]
  commands?: Record<string, RemoteCommandSpec>
  assets?: AssetLimits | null
  skills?: { supported: true } | null
  pairedAt: number
}

function endpointUrl(value: string) {
  let url: URL
  try { url = new URL(value) } catch { throw new CoreError('INVALID_CONFIG', 'The device endpoint must be an absolute HTTP URL.') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new CoreError('INVALID_CONFIG', 'The device endpoint cannot carry credentials, a query or a fragment.')
  }
  return url.origin + url.pathname.replace(/\/+$/u, '')
}

function isDeviceAbsolutePath(value: string) {
  return posix.isAbsolute(value) || win32.isAbsolute(value)
}

async function responseError(response: Response, fallback: string): Promise<CoreError> {
  const body = await response.json().catch(() => undefined) as { code?: unknown; message?: unknown } | undefined
  const code = typeof body?.code === 'string' ? body.code : fallback
  const message = typeof body?.message === 'string' ? body.message : 'The device rejected the request.'
  return new CoreError(code, message)
}

function commandSpecsValue(value: unknown): Record<string, RemoteCommandSpec> {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 16) {
    throw new CoreError('INVALID_CONFIG', 'The device command list is malformed.')
  }
  const commands: Record<string, RemoteCommandSpec> = {}
  for (const [name, candidate] of Object.entries(value)) {
    if (!name.trim() || Buffer.byteLength(name) > 512 || !candidate || typeof candidate !== 'object' || Array.isArray(candidate)
      || Object.keys(candidate).some(key => !['timeoutMs', 'backgroundTimeoutMs', 'pty'].includes(key))) {
      throw new CoreError('INVALID_CONFIG', 'A device command descriptor is malformed.')
    }
    const spec = candidate as RemoteCommandSpec
    if (!validRemoteCommandSpec(spec)) {
      throw new CoreError('INVALID_CONFIG', 'A device command descriptor has invalid deadlines.')
    }
    commands[name] = { timeoutMs: spec.timeoutMs, ...(spec.backgroundTimeoutMs === undefined ? {} : { backgroundTimeoutMs: spec.backgroundTimeoutMs }),
      ...(spec.pty ? { pty: true } : {}) }
  }
  return commands
}

function commandSpecsMatch(left: Record<string, RemoteCommandSpec>, right: Record<string, RemoteCommandSpec>) {
  return canonicalJson(left) === canonicalJson(right)
}

function assetsValue(value: unknown): AssetLimits | undefined {
  if (value === undefined || value === null) return undefined
  if (!plainShape(value, ['maxBytes', 'spillBytes']) || !Number.isSafeInteger((value as Record<string, unknown>).maxBytes)
    || !Number.isSafeInteger((value as Record<string, unknown>).spillBytes)) {
    throw new CoreError('INVALID_CONFIG', 'The device asset limits are malformed.')
  }
  const assets = value as unknown as AssetLimits
  if (assets.maxBytes < 1 || assets.spillBytes < 1) throw new CoreError('INVALID_CONFIG', 'The device asset limits must be positive.')
  return { maxBytes: assets.maxBytes, spillBytes: assets.spillBytes }
}

function skillsValue(value: unknown) {
  if (value === undefined || value === null) return undefined
  if (!plainShape(value, ['supported']) || (value as Record<string, unknown>).supported !== true) {
    throw new CoreError('INVALID_CONFIG', 'The device skill capability is malformed.')
  }
  return { supported: true as const }
}

function recoveryValue(value: unknown): RemoteJobRecovery | undefined {
  if (value === undefined || value === null) return undefined
  if (!plainShape(value, ['observedAt', 'kind', 'processAlive', 'rangeAlive', 'rangeEvidence', 'reason'])
    || typeof value.observedAt !== 'number'
    || !['live-process', 'log-only', 'identity-changed', 'unverifiable'].includes(String(value.kind))
    || !['alive', 'gone', 'unknown'].includes(String(value.processAlive))
    || !['alive', 'gone', 'unknown'].includes(String(value.rangeAlive))
    || !['posix-proc', 'pid', 'none'].includes(String(value.rangeEvidence))
    || typeof value.reason !== 'string') {
    throw new CoreError('DEVICE_FAILED', 'The device returned invalid recovery evidence.')
  }
  return value as unknown as RemoteJobRecovery
}

export class RemoteEnvironment implements ExecutionEnvironment {
  readonly kind = 'remote' as const
  readonly config: Readonly<EnvironmentConfig>
  readonly deviceId: string
  readonly deviceIncarnation: string
  readonly deviceKeyFingerprint: string
  readonly endpoint: string
  private readonly identity: KeyPairMaterial
  private readonly key: Buffer
  private readonly pairingId: string
  private readonly deviceExchangeKey: string
  private readonly hostNonce: string
  private readonly commandSpecs: Record<string, RemoteCommandSpec>
  private assetsState: AssetLimits | undefined
  private skillsState: { supported: true } | undefined
  private readonly requestTimeoutMs: number
  private revokedState = false
  private revokingState = false
  private revokeSentState = false
  private closed = false
  private onlineState = true

  private constructor(options: RemotePairOptions & { endpoint: string }, pairing: { pairingId: string; deviceId: string;
    deviceIncarnation: string; deviceKeyFingerprint: string; deviceExchangeKey: string; hostNonce: string; root: string;
    commands: Record<string, RemoteCommandSpec>; assets?: AssetLimits;
    skills?: { supported: true }; identity: KeyPairMaterial; key: Buffer }) {
    this.deviceId = pairing.deviceId
    this.deviceIncarnation = pairing.deviceIncarnation
    this.deviceKeyFingerprint = pairing.deviceKeyFingerprint
    this.endpoint = options.endpoint
    this.identity = pairing.identity
    this.key = pairing.key
    this.pairingId = pairing.pairingId
    this.deviceExchangeKey = pairing.deviceExchangeKey
    this.hostNonce = pairing.hostNonce
    this.commandSpecs = pairing.commands
    this.assetsState = pairing.assets
    this.skillsState = pairing.skills
    this.requestTimeoutMs = options.timeoutMs ?? 10_000
    const config: EnvironmentConfig = { id: options.id, instanceId: options.instanceId, root: pairing.root,
      allowedActorIds: [...options.allowedActorIds].sort(), permissions: [...options.permissions].sort(), commands: {},
      commandNames: Object.keys(pairing.commands).sort() }
    Object.freeze(config.allowedActorIds); Object.freeze(config.permissions); Object.freeze(config.commands); Object.freeze(config)
    Object.freeze(config.commandNames)
    this.config = config
  }

  static async pair(options: RemotePairOptions): Promise<RemoteEnvironment> {
    if (!options || Object.keys(options).some(key => !['id', 'instanceId', 'allowedActorIds', 'permissions', 'endpoint', 'pairingCode',
      'expectedDeviceId', 'expectedDeviceKey', 'timeoutMs'].includes(key))) {
      throw new CoreError('INVALID_CONFIG', 'Pairing accepts the Environment, actors, permissions, endpoint and pairing code only.')
    }
    identifier(options.id, 'environmentId'); identifier(options.instanceId, 'instanceId'); identifier(options.expectedDeviceId, 'expectedDeviceId')
    if (!Array.isArray(options.allowedActorIds) || !options.allowedActorIds.length) throw new CoreError('INVALID_CONFIG', 'A remote Environment needs explicit actors.')
    for (const actor of options.allowedActorIds) identifier(actor, 'allowedActorId')
    if (!Array.isArray(options.permissions) || !options.permissions.length || new Set(options.permissions).size !== options.permissions.length
      || options.permissions.some(permission => !['read', 'write', 'search', 'command'].includes(permission))) {
      throw new CoreError('INVALID_CONFIG', 'A remote Environment permits distinct read, write, search or command capabilities only.')
    }
    if (typeof options.pairingCode !== 'string' || !options.pairingCode) throw new CoreError('INVALID_CONFIG', 'A pairing code is required.')
    if (typeof options.expectedDeviceKey !== 'string' || !/^[a-f0-9]{64}$/u.test(options.expectedDeviceKey)) {
      throw new CoreError('INVALID_CONFIG', 'Pairing must pin the device signing-key fingerprint.')
    }
    if (options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 100 || options.timeoutMs > 60_000)) {
      throw new CoreError('INVALID_CONFIG', 'The pairing deadline must be between 100 ms and one minute.')
    }
    const endpoint = endpointUrl(options.endpoint)
    const identity = exchangeKeyPair()
    const hostNonce = randomToken()
    const transcript: PairingTranscript = { v: remoteProtocolVersion, instanceId: options.instanceId, environmentId: options.id,
      allowedActorIds: [...options.allowedActorIds].sort(), permissions: [...options.permissions].sort(),
      hostExchangeKey: exportPublicKey(identity.publicKey), hostNonce, expectedDeviceId: options.expectedDeviceId }
    let response: Response
    try {
      response = await fetch(`${endpoint}/pair`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ v: remoteProtocolVersion, transcript, proof: pairingProof(options.pairingCode, transcript) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000) })
    } catch { throw new CoreError('DEVICE_UNAVAILABLE', 'The device could not be reached for pairing.') }
    if (!response.ok) throw await responseError(response, 'PAIRING_FAILED')
    const answer = await response.json().catch(() => undefined)
    if (!plainShape(answer, ['v', 'pairingId', 'deviceId', 'signingKey', 'exchangeKey', 'signature', 'sealed'])
      || answer.v !== remoteProtocolVersion || typeof answer.pairingId !== 'string' || typeof answer.deviceId !== 'string'
      || typeof answer.signingKey !== 'string' || typeof answer.exchangeKey !== 'string' || typeof answer.signature !== 'string'
      || typeof answer.sealed !== 'string') throw new CoreError('PAIRING_FAILED', 'The device returned a malformed pairing response.')
    const paired = answer as unknown as PairResponse
    if (paired.deviceId !== options.expectedDeviceId) throw new CoreError('DEVICE_IDENTITY_MISMATCH', 'The device identity does not match this Environment.')
    const signingKey = importPublicKey(paired.signingKey)
    const fingerprint = publicKeyFingerprint(signingKey)
    if (options.expectedDeviceKey !== fingerprint) {
      throw new CoreError('DEVICE_IDENTITY_MISMATCH', 'The device key does not match the pinned key.')
    }
    if (!verifyPairingResponse(signingKey, transcript, paired.exchangeKey, paired.sealed, paired.signature)) {
      throw new CoreError('PAIRING_FAILED', 'The device did not prove its pairing response.')
    }
    const key = deriveSharedKey(identity.privateKey, importPublicKey(paired.exchangeKey), transcript)
    const sealed = openSealed(key, paired.sealed, transcript)
    if (!plainShape(sealed, ['deviceId', 'incarnation', 'root', 'instanceId', 'environmentId', 'allowedActorIds', 'permissions', 'commands', 'assets', 'skills', 'pairedAt'])
      || typeof sealed.deviceId !== 'string' || typeof sealed.incarnation !== 'string' || typeof sealed.root !== 'string'
      || typeof sealed.instanceId !== 'string' || typeof sealed.environmentId !== 'string' || !Array.isArray(sealed.allowedActorIds)
      || !Array.isArray(sealed.permissions) || typeof sealed.pairedAt !== 'number') {
      throw new CoreError('PAIRING_FAILED', 'The device pairing payload is malformed.')
    }
    const pairing = sealed as unknown as SealedPairing
    if (pairing.deviceId !== paired.deviceId || pairing.instanceId !== options.instanceId || pairing.environmentId !== options.id
      || !isDeviceAbsolutePath(pairing.root) || !sameSet(pairing.allowedActorIds, options.allowedActorIds) || !sameSet(pairing.permissions, options.permissions)) {
      throw new CoreError('GRANT_DENIED', 'The device granted a different Instance, Environment or permission set.')
    }
    const commands = commandSpecsValue(pairing.commands)
    const assets = assetsValue(pairing.assets)
    const skills = skillsValue(pairing.skills)
    if (options.permissions.includes('command') && !Object.keys(commands).length) {
      throw new CoreError('GRANT_DENIED', 'The device granted command access without configured commands.')
    }
    return new RemoteEnvironment({ ...options, endpoint }, { pairingId: paired.pairingId, deviceId: pairing.deviceId,
      deviceIncarnation: pairing.incarnation, deviceKeyFingerprint: fingerprint, deviceExchangeKey: paired.exchangeKey,
      hostNonce, root: pairing.root, commands, ...(assets ? { assets } : {}), ...(skills ? { skills } : {}), identity, key })
  }

  static restore(state: RemoteEnvironmentState): RemoteEnvironment {
    if (!plainShape(state, ['version', 'id', 'instanceId', 'allowedActorIds', 'permissions', 'endpoint', 'deviceId',
      'deviceIncarnation', 'deviceKeyFingerprint', 'deviceExchangeKey', 'pairingId', 'hostExchangePrivate',
      'hostExchangePublic', 'hostNonce', 'root', 'commands', 'assets', 'skills'])
      || state.version !== 3 || typeof state.id !== 'string' || typeof state.instanceId !== 'string'
      || !Array.isArray(state.allowedActorIds) || !Array.isArray(state.permissions) || typeof state.endpoint !== 'string'
      || typeof state.deviceId !== 'string' || typeof state.deviceIncarnation !== 'string' || typeof state.deviceKeyFingerprint !== 'string'
      || typeof state.deviceExchangeKey !== 'string' || typeof state.pairingId !== 'string' || typeof state.hostExchangePrivate !== 'string'
      || typeof state.hostExchangePublic !== 'string' || typeof state.hostNonce !== 'string' || typeof state.root !== 'string'
      || !isDeviceAbsolutePath(state.root) || !state.allowedActorIds.length || !state.permissions.length
      || !/^[a-f0-9]{64}$/u.test(state.deviceKeyFingerprint)
      || state.permissions.some(permission => !['read', 'write', 'search', 'command'].includes(permission))) {
      throw new CoreError('INVALID_CONFIG', 'The saved remote connection is malformed.')
    }
    identifier(state.id, 'environmentId'); identifier(state.instanceId, 'instanceId'); identifier(state.deviceId, 'deviceId')
    for (const actor of state.allowedActorIds) identifier(actor, 'allowedActorId')
    const identity = { privateKey: importPrivateKey(state.hostExchangePrivate), publicKey: importPublicKey(state.hostExchangePublic) }
    const transcript: PairingTranscript = { v: remoteProtocolVersion, instanceId: state.instanceId, environmentId: state.id,
      allowedActorIds: [...state.allowedActorIds].sort(), permissions: [...state.permissions].sort(),
      hostExchangeKey: state.hostExchangePublic, hostNonce: state.hostNonce, expectedDeviceId: state.deviceId }
    const key = deriveSharedKey(identity.privateKey, importPublicKey(state.deviceExchangeKey), transcript)
    const commands = commandSpecsValue(state.commands)
    const assets = assetsValue(state.assets)
    const skills = skillsValue(state.skills)
    if (state.permissions.includes('command') && !Object.keys(commands).length) {
      throw new CoreError('INVALID_CONFIG', 'The saved remote connection grants command access without configured commands.')
    }
    return new RemoteEnvironment({ id: state.id, instanceId: state.instanceId, allowedActorIds: state.allowedActorIds,
      permissions: state.permissions, endpoint: endpointUrl(state.endpoint), pairingCode: '', expectedDeviceId: state.deviceId,
      expectedDeviceKey: state.deviceKeyFingerprint }, { pairingId: state.pairingId, deviceId: state.deviceId,
      deviceIncarnation: state.deviceIncarnation, deviceKeyFingerprint: state.deviceKeyFingerprint,
      deviceExchangeKey: state.deviceExchangeKey, hostNonce: state.hostNonce, root: state.root, commands,
      ...(assets ? { assets } : {}), ...(skills ? { skills } : {}), identity, key })
  }

  static restorePersisted(state: PersistedRemoteEnvironmentState, hostExchangePrivate: string): RemoteEnvironment {
    if (!state || typeof state.hostExchangePrivateReference !== 'string' || !state.hostExchangePrivateReference) {
      throw new CoreError('INVALID_CONFIG', 'The saved remote connection is missing its credential reference.')
    }
    const { hostExchangePrivateReference: _hostExchangePrivateReference, ...restored } = state
    return RemoteEnvironment.restore({ ...restored, hostExchangePrivate })
  }

  snapshot(): RemoteEnvironmentState {
    if (this.closed) throw new CoreError('ENVIRONMENT_CLOSED', 'The remote Environment is closed.')
    if (this.revoked) throw new CoreError('DEVICE_REVOKED', 'A revoked device connection cannot be exported again.')
    return { version: 3, id: this.config.id, instanceId: this.config.instanceId, allowedActorIds: [...this.config.allowedActorIds],
      permissions: [...this.config.permissions] as RemoteEnvironmentPermission[], endpoint: this.endpoint, deviceId: this.deviceId,
      deviceIncarnation: this.deviceIncarnation, deviceKeyFingerprint: this.deviceKeyFingerprint,
      deviceExchangeKey: this.deviceExchangeKey, pairingId: this.pairingId,
      hostExchangePrivate: this.identity.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
      hostExchangePublic: exportPublicKey(this.identity.publicKey), hostNonce: this.hostNonce, root: this.config.root,
      commands: structuredClone(this.commandSpecs), ...(this.assetsState ? { assets: { ...this.assetsState } } : {}),
      ...(this.skillsState ? { skills: { ...this.skillsState } } : {}) }
  }

  persistedSnapshot(hostExchangePrivateReference: string): PersistedRemoteEnvironmentState {
    if (typeof hostExchangePrivateReference !== 'string' || !hostExchangePrivateReference) {
      throw new CoreError('INVALID_CONFIG', 'A remote Environment needs a durable credential reference.')
    }
    const { hostExchangePrivate: _hostExchangePrivate, ...state } = this.snapshot()
    return { ...state, hostExchangePrivateReference }
  }

  get revoked() { return this.revokedState || this.revokingState }
  get online() { return this.onlineState && !this.revoked && !this.closed }
  get assetSupport() {
    return { attachments: Boolean(this.assetsState), spill: Boolean(this.assetsState), skills: Boolean(this.skillsState) }
  }

  authorize(identity: { instanceId: string; actorId: string }) {
    if (this.closed) throw new CoreError('ENVIRONMENT_CLOSED', 'The remote Environment is closed.')
    if (this.revokedState) throw new CoreError('DEVICE_REVOKED', 'This device connection was revoked.')
    if (this.revokingState) throw new CoreError('DEVICE_REVOKING', 'This device connection is being revoked.')
    if (identity.instanceId !== this.config.instanceId || !this.config.allowedActorIds.includes(identity.actorId)) {
      throw new CoreError('ENVIRONMENT_DENIED', 'This actor or Instance cannot use the remote Environment.')
    }
  }

  async prepare(identity: { instanceId: string; actorId: string }, signal?: AbortSignal): Promise<PreparedEnvironment> {
    this.authorize(identity)
    const status = await this.call({ instanceId: identity.instanceId, environmentId: this.config.id, actorId: identity.actorId, operation: 'status', args: {} }, signal)
    const capacity = status && typeof status === 'object' ? (status as Record<string, unknown>).capacity : undefined
    if (!plainShape(status, ['deviceId', 'incarnation', 'root', 'instanceId', 'environmentId', 'permissions', 'allowedActorIds',
      'commands', 'assets', 'skills', 'version', 'fingerprint', 'capacity'])
      || status.deviceId !== this.deviceId || status.incarnation !== this.deviceIncarnation || status.root !== this.config.root
      || status.instanceId !== this.config.instanceId || status.environmentId !== this.config.id
      || status.version !== remoteProtocolVersion || status.fingerprint !== this.deviceKeyFingerprint
      || !plainShape(capacity, ['active', 'max']) || !Number.isInteger((capacity as Record<string, unknown>).active)
      || !Number.isInteger((capacity as Record<string, unknown>).max)
      || !commandSpecsMatch(this.commandSpecs, commandSpecsValue(status.commands))
      || canonicalJson(assetsValue(status.assets) ?? null) !== canonicalJson(this.assetsState ?? null)
      || canonicalJson(skillsValue(status.skills) ?? null) !== canonicalJson(this.skillsState ?? null)) {
      throw new CoreError('ENVIRONMENT_CHANGED', 'The paired device identity or working directory changed.')
    }
    this.onlineState = true
    return new RemoteBoundEnvironment(this, identity, this.commandSpecs)
  }

  async inspectArtifact(identity: { instanceId: string; actorId: string }, path: string, signal?: AbortSignal) {
    this.authorize(identity)
    return new RemoteBoundEnvironment(this, identity, this.commandSpecs).artifact(path, signal)
  }

  async probe(identity: { instanceId: string; actorId: string }, signal?: AbortSignal) {
    this.authorize(identity)
    const status = await this.call({ instanceId: identity.instanceId, environmentId: this.config.id, actorId: identity.actorId,
      operation: 'status', args: {} }, signal)
    const capacity = status && typeof status === 'object' ? (status as Record<string, unknown>).capacity : undefined
    if (!plainShape(status, ['deviceId', 'incarnation', 'root', 'instanceId', 'environmentId', 'permissions', 'allowedActorIds',
      'commands', 'assets', 'skills', 'version', 'fingerprint', 'capacity'])
      || status.deviceId !== this.deviceId || status.incarnation !== this.deviceIncarnation || status.root !== this.config.root
      || status.instanceId !== this.config.instanceId || status.environmentId !== this.config.id
      || status.version !== remoteProtocolVersion || status.fingerprint !== this.deviceKeyFingerprint
      || !plainShape(capacity, ['active', 'max']) || !Number.isInteger((capacity as Record<string, unknown>).active)
      || !Number.isInteger((capacity as Record<string, unknown>).max)
      || (capacity as { max: number }).max < 1 || (capacity as { active: number }).active < 0
      || !commandSpecsMatch(this.commandSpecs, commandSpecsValue(status.commands))
      || canonicalJson(assetsValue(status.assets) ?? null) !== canonicalJson(this.assetsState ?? null)
      || canonicalJson(skillsValue(status.skills) ?? null) !== canonicalJson(this.skillsState ?? null)) {
      throw new CoreError('ENVIRONMENT_CHANGED', 'The paired device identity or working directory changed.')
    }
    this.onlineState = true
    const observedCapacity = capacity as { active: number; max: number }
    const granted = status.permissions
    if (!Array.isArray(granted) || !Array.isArray(status.allowedActorIds) || !status.allowedActorIds.includes(identity.actorId)) {
      throw new CoreError('GRANT_DENIED', 'The device no longer confirms the paired actor and granted operations.')
    }
    return { online: true, root: this.config.root, version: `remote-v${remoteProtocolVersion}`,
      fingerprint: `${this.deviceId}:${this.deviceIncarnation}:${this.deviceKeyFingerprint}`,
      capabilities: this.config.permissions.filter(permission => granted.includes(permission)),
      capacity: { active: observedCapacity.active, max: observedCapacity.max },
      productCapabilities: { browser: false, mcp: false, office: false } }
  }

  workerPairingMatches(pairingId: string) {
    return !this.closed && !this.revoked && pairingId === this.pairingId
  }

  private assertWorkerIdentity(identity: WorkerNodeIdentity, actorId: string) {
    this.authorize({ instanceId: this.config.instanceId, actorId })
    if (!identity || !this.workerPairingMatches(identity.pairingId) || identity.actorId !== actorId
      || identity.environmentId !== this.config.id || identity.instanceId !== this.config.instanceId
      || identity.deviceId !== this.deviceId || identity.deviceIncarnation !== this.deviceIncarnation
      || identity.root !== this.config.root || typeof identity.rootFingerprint !== 'string'
      || !/^[a-f0-9]{64}$/u.test(identity.rootFingerprint) || !this.config.permissions.includes('read')) {
      throw new CoreError('DEVICE_IDENTITY_MISMATCH', 'The Worker runtime does not match this paired device and directory.')
    }
  }

  async describeWorker(identity: { instanceId: string; actorId: string }, signal?: AbortSignal): Promise<WorkerNodeDescription> {
    this.authorize(identity)
    const value = await this.call({ ...identity, environmentId: this.config.id, operation: 'worker.describe', args: {} }, signal)
    if (!plainShape(value, ['identity', 'status']) || !plainShape(value.identity, [
      'instanceId', 'environmentId', 'pairingId', 'actorId', 'deviceId', 'deviceIncarnation', 'root', 'rootFingerprint',
    ])) throw new CoreError('WORKER_NODE_PROTOCOL', 'The Worker device returned an invalid identity.')
    const worker = value.identity as unknown as WorkerNodeIdentity
    this.assertWorkerIdentity(worker, identity.actorId)
    return { identity: worker, status: checkedWorkerStatus(value.status) }
  }

  async requestWorker(operation: WorkerNodeOperation, request: WorkerNodeRequest, signal?: AbortSignal): Promise<WorkerNodeSnapshot> {
    this.assertWorkerIdentity(request, request.actorId)
    const payload = JSON.stringify(request)
    if (Buffer.byteLength(JSON.stringify({ payload })) > 90_000) throw new CoreError('INVALID_INPUT', 'The Worker request exceeds the device message budget.')
    const value = await this.call({ instanceId: request.instanceId, actorId: request.actorId, environmentId: this.config.id,
      operation: `worker.${operation}`, args: { payload } }, signal) as WorkerNodeSnapshot
    this.assertWorkerIdentity(request, request.actorId)
    if (!value || !sameWorkerNode(request, value) || value.runId !== request.runId || value.sessionId !== request.sessionId
      || value.ticketId !== request.ticketId || value.assignmentId !== request.assignmentId || value.generation !== request.generation
      || value.hostEpoch !== request.hostEpoch || !['running', 'failed', 'stopped', 'completed', 'unknown'].includes(value.state)
      || !Number.isSafeInteger(value.startedAt) || !Number.isSafeInteger(value.pid)
      || value.physicalSessionId !== workerNodeSessionId(request)) {
      throw new CoreError('WORKER_NODE_PROTOCOL', 'The Worker receipt belongs to another run or generation.')
    }
    return value
  }

  async inspectWorkCopy(identity: { instanceId: string; actorId: string }, signal?: AbortSignal): Promise<WorkCopySnapshot> {
    this.authorize(identity)
    if (!this.config.permissions.includes('read')) throw new CoreError('PERMISSION_DENIED', 'Work-copy inspection needs read permission.')
    return workCopySnapshotValue(await this.call({ instanceId: identity.instanceId, environmentId: this.config.id, actorId: identity.actorId,
      operation: 'workcopy.inspect', args: {} }, signal))
  }

  async assetCapabilities(identity: { instanceId: string; actorId: string }): Promise<EnvironmentAssetCapabilities> {
    this.authorize(identity)
    if (!this.online) return unsupportedAssetCapabilities([environmentAssetGaps.deviceOffline])
    if (!this.assetsState) {
      const skills = this.skillsState
        ? { supported: true, gaps: [] as string[] }
        : { supported: false, gaps: [environmentAssetGaps.deviceSkillStore] }
      return { ...unsupportedAssetCapabilities([environmentAssetGaps.deviceStore], skills.gaps), skills }
    }
    return {
      attachments: { supported: true, maxBytes: this.assetsState.maxBytes, gaps: [environmentAssetGaps.imageAdmission] },
      spill: { supported: true, maxBytes: this.assetsState.spillBytes, gaps: [] },
      skills: this.skillsState ? { supported: true, gaps: [] } : { supported: false, gaps: [environmentAssetGaps.deviceSkillStore] },
    }
  }

  get assetFingerprint() {
    return environmentFingerprint('remote', { deviceId: this.deviceId, deviceIncarnation: this.deviceIncarnation })
  }

  async revoke(signal?: AbortSignal) {
    if (this.closed) throw new CoreError('ENVIRONMENT_CLOSED', 'The remote Environment is closed.')
    if (this.revokedState) throw new CoreError('DEVICE_REVOKED', 'The earlier device revocation cannot be confirmed again.')
    if (this.revokeSentState) throw new CoreError('REVOKE_PENDING', 'The earlier device revocation is still pending.')
    this.beginRevocation()
    this.revokeSentState = true
    try {
      await this.call({ instanceId: this.config.instanceId, environmentId: this.config.id, actorId: this.config.allowedActorIds[0]!, operation: 'revoke', args: {} }, signal, true)
    } finally {
      // The host side stops using the connection even when the device acknowledgement is lost.
      this.revokingState = false
      this.revokedState = true
      this.onlineState = false
    }
  }

  beginRevocation() {
    this.revokingState = true
    this.onlineState = false
  }

  async close() {
    this.closed = true
    this.onlineState = false
  }

  async call(request: RemoteRequest,
    signal?: AbortSignal, permitRevoke = false): Promise<unknown> {
    if (this.closed) throw new CoreError('ENVIRONMENT_CLOSED', 'The remote Environment is closed.')
    if (this.revoked && !permitRevoke) throw new CoreError('DEVICE_REVOKED', 'This device connection was revoked.')
    const requestId = randomToken(18)
    const at = Date.now()
    let response: Response
    try {
      const deadline = AbortSignal.timeout(this.requestTimeoutMs)
      response = await fetch(`${this.endpoint}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ v: remoteProtocolVersion, pairingId: this.pairingId, requestId, at,
          body: seal(this.key, request, { v: remoteProtocolVersion, pairingId: this.pairingId, requestId, at }) }),
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline })
    } catch {
      this.onlineState = false
      throw new CoreError('DEVICE_UNAVAILABLE', 'The paired device is unavailable; no local substitute was used.')
    }
    if (!response.ok) {
      const error = await responseError(response, 'DEVICE_AUTH_FAILED')
      if (response.status === 401 && ['DEVICE_REVOKED', 'DEVICE_AUTH_FAILED'].includes(error.code)) {
        this.revokedState = error.code === 'DEVICE_REVOKED'
        this.onlineState = false
      }
      throw error
    }
    const answer = await response.json().catch(() => undefined)
    if (!plainShape(answer, ['v', 'requestId', 'body']) || answer.v !== remoteProtocolVersion
      || answer.requestId !== requestId || typeof answer.body !== 'string') {
      throw new CoreError('DEVICE_AUTH_FAILED', 'The device response is malformed.')
    }
    const opened = openSealed(this.key, answer.body, { v: remoteProtocolVersion, requestId })
    if (!plainShape(opened, ['ok', 'result', 'code', 'message']) || typeof opened.ok !== 'boolean') {
      throw new CoreError('DEVICE_AUTH_FAILED', 'The device response has an invalid shape.')
    }
    this.onlineState = true
    if (!opened.ok) throw new CoreError(typeof opened.code === 'string' ? opened.code : 'DEVICE_FAILED',
      typeof opened.message === 'string' ? opened.message : 'The device operation failed.')
    return opened.result
  }

  sanitize(text: string) {
    return sanitizeSecrets(text).split(this.config.root).join('<device-workdir>')
  }
}

class RemoteBoundEnvironment implements PreparedEnvironment {
  readonly cwd: string
  constructor(private readonly owner: RemoteEnvironment, private readonly identity: { instanceId: string; actorId: string },
    private readonly commandSpecs: Record<string, RemoteCommandSpec>) {
    this.cwd = owner.config.root
  }

  async invoke(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    this.owner.authorize(this.identity)
    if (name === 'save_attachment') return this.saveAttachmentTool(args, signal)
    if (name === 'read_asset') return this.readAssetTool(args, signal)
    if (name === 'list_skills') return { skills: await this.listSkills(signal) }
    if (name === 'run_command') {
      this.permission('command')
      return this.runCommand(this.commandName(args.name), args.jobId, signal)
    }
    if (name === 'read_file') {
      this.permission('read')
      return this.call('file.read', { path: this.relativePath(args.path) }, signal)
    }
    if (name === 'write_file') {
      this.permission('write')
      if (typeof args.text !== 'string' || Buffer.byteLength(args.text) > 65536) throw new CoreError('INVALID_INPUT', 'File writes are limited to 65536 UTF-8 bytes.')
      return this.call('file.write', { path: this.relativePath(args.path), text: args.text }, signal)
    }
    if (name === 'glob' || name === 'grep') {
      this.permission('search')
      if (name === 'grep') this.permission('read')
      if (!args.pattern || args.pattern.length > 256) throw new CoreError('INVALID_INPUT', 'Search needs a bounded nonempty pattern.')
      return this.call(name === 'glob' ? 'file.glob' : 'file.grep', { pattern: args.pattern }, signal)
    }
    throw new CoreError('UNSUPPORTED_CAPABILITY', 'This remote tool combination is not enabled.')
  }

  async inspectWorkCopy(signal?: AbortSignal): Promise<WorkCopySnapshot> {
    return this.owner.inspectWorkCopy(this.identity, signal)
  }

  private async saveAttachmentTool(args: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    this.permission('write')
    const reference = await this.saveAttachment(attachmentToolInput(args), signal)
    return { ...reference }
  }

  private async readAssetTool(args: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    this.permission('read')
    const reference = assetReferenceFromArgs(args, this.environmentIdentity())
    return { ...await this.readAsset(reference, assetPageOptions(args), signal) }
  }

  async resolveExecutable(name: string, signal?: AbortSignal): Promise<string> {
    this.owner.authorize(this.identity)
    this.permission('command')
    return this.subprocess().resolveExecutable(this.commandName(name), signal)
  }

  planCommand(name: string, mode: 'foreground' | 'background' = 'background') {
    this.owner.authorize(this.identity)
    this.permission('command')
    const planned = this.subprocess().plan({ name: this.commandName(name), mode })
    return { jobId: planned.jobId, remote: { deviceId: this.owner.deviceId,
      deviceIncarnation: this.owner.deviceIncarnation, actorId: this.identity.actorId,
      ownerId: this.identity.actorId, deadlineAt: planned.deadlineAt, deviceState: 'starting', rangeSettled: false } }
  }

  spawnCommand(name: string): RemoteJobHandle {
    this.owner.authorize(this.identity)
    this.permission('command')
    return this.subprocess().spawn({ name: this.commandName(name), mode: 'background' })
  }

  async startCommand(name: string, jobId?: string): Promise<LocalJob> {
    this.owner.authorize(this.identity)
    this.permission('command')
    return this.localJob(this.subprocess().spawn({ name: this.commandName(name), mode: 'background' }, jobId))
  }

  async attachCommand(jobId: string): Promise<LocalJob> {
    this.owner.authorize(this.identity)
    this.permission('command')
    return this.localJob(await this.subprocess().attach(jobId))
  }

  async inspectRange(jobId: string) {
    this.owner.authorize(this.identity)
    this.permission('command')
    const result = await this.call('command.inspect', { jobId, stdoutOffset: '0', stderrOffset: '0' })
    if (!plainShape(result, ['jobId', 'state', 'settled', 'exited', 'pid', 'exitCode', 'signal', 'cancelled',
      'ownerId', 'deadlineAt', 'recovery', 'stdoutFrom', 'stderrFrom', 'stdout', 'stderr'])
      || typeof result.state !== 'string' || typeof result.settled !== 'boolean'
      || typeof result.cancelled !== 'boolean' || result.jobId !== jobId) {
      throw new CoreError('DEVICE_FAILED', 'The device returned an invalid range snapshot.')
    }
    const stream = (value: unknown) => {
      if (!plainShape(value, ['text', 'nextOffset', 'lossy']) || typeof value.text !== 'string'
        || !Number.isInteger(value.nextOffset) || typeof value.lossy !== 'boolean') {
        throw new CoreError('DEVICE_FAILED', 'The device returned an invalid range output.')
      }
      return { text: this.owner.sanitize(value.text), nextOffset: value.nextOffset as number, lossy: value.lossy as boolean }
    }
    return { jobId, state: result.state, settled: result.settled, cancelled: result.cancelled,
      ownerId: typeof result.ownerId === 'string' ? result.ownerId : null,
      deadlineAt: typeof result.deadlineAt === 'number' ? result.deadlineAt : null,
      exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
      signal: typeof result.signal === 'string' ? result.signal : null,
      ...(recoveryValue(result.recovery) ? { recovery: recoveryValue(result.recovery)! } : {}),
      stdout: stream(result.stdout), stderr: stream(result.stderr) }
  }

  async cancelRange(jobId: string) {
    this.owner.authorize(this.identity)
    this.permission('command')
    await this.call('command.cancel', { jobId })
  }

  async spawnTerminal(input: { name: string; rows: number; cols: number; terminalType?: string }) {
    this.owner.authorize(this.identity)
    this.permission('command')
    return this.subprocess().spawnTerminal({ ...input, name: this.commandName(input.name) })
  }

  async artifact(path: string, signal?: AbortSignal): Promise<Artifact> {
    this.owner.authorize(this.identity)
    this.permission('read')
    const result = await this.call('file.artifact', { path: this.relativePath(path) }, signal)
    if (!plainShape(result, ['path', 'bytes', 'sha256']) || typeof result.path !== 'string' || typeof result.bytes !== 'number' || typeof result.sha256 !== 'string') {
      throw new CoreError('DEVICE_FAILED', 'The device returned an invalid artifact.')
    }
    return { path: result.path, bytes: result.bytes, sha256: result.sha256,
      reference: this.assetReference('artifact', { id: fileAssetId(result.sha256), path: result.path, bytes: result.bytes, sha256: result.sha256 }) }
  }

  private environmentIdentity() {
    return { id: this.owner.config.id, kind: this.owner.kind, fingerprint: this.owner.assetFingerprint,
      deviceId: this.owner.deviceId, deviceIncarnation: this.owner.deviceIncarnation }
  }

  private assetReference(kind: 'attachment' | 'artifact' | 'spill', input: { id: string; name?: string; path?: string; bytes: number; sha256: string; mediaType?: string }): EnvironmentAssetReference {
    return { kind, environmentId: this.owner.config.id, environmentKind: this.owner.kind,
      environmentFingerprint: this.owner.assetFingerprint, deviceId: this.owner.deviceId,
      deviceIncarnation: this.owner.deviceIncarnation, ...input }
  }

  async assetCapabilities(): Promise<EnvironmentAssetCapabilities> {
    return this.owner.assetCapabilities(this.identity)
  }

  async saveAttachment(input: { name: string; data: Uint8Array; mediaType?: string }, signal?: AbortSignal): Promise<EnvironmentAssetReference> {
    this.owner.authorize(this.identity)
    this.permission('write')
    if (!(input.data instanceof Uint8Array) || input.data.length > maxAssetBytes) {
      throw new CoreError('INVALID_INPUT', `Attachments are limited to ${maxAssetBytes} bytes.`)
    }
    const result = await this.call('asset.save', { name: input.name, data: Buffer.from(input.data).toString('base64'),
      ...(input.mediaType ? { mediaType: input.mediaType } : {}) }, signal)
    if (!plainShape(result, ['id', 'name', 'bytes', 'sha256', 'mediaType']) || typeof result.id !== 'string'
      || typeof result.name !== 'string' || typeof result.bytes !== 'number' || typeof result.sha256 !== 'string'
      || result.mediaType !== undefined && typeof result.mediaType !== 'string'
      || result.bytes !== input.data.length || result.sha256 !== createHash('sha256').update(input.data).digest('hex')) {
      throw new CoreError('DEVICE_FAILED', 'The device returned an invalid attachment reference.')
    }
    return this.assetReference('attachment', { id: result.id, name: result.name, bytes: result.bytes, sha256: result.sha256,
      ...(typeof result.mediaType === 'string' ? { mediaType: result.mediaType } : {}) })
  }

  async readAsset(reference: EnvironmentAssetReference, options: { offset?: number; maxBytes?: number } = {}, signal?: AbortSignal): Promise<EnvironmentAssetPage> {
    return this.readAssetPage(reference, options, signal, false)
  }

  async readProductAsset(reference: EnvironmentAssetReference, options: { offset?: number; maxBytes?: number } = {}, signal?: AbortSignal): Promise<EnvironmentAssetPage> {
    if (reference.kind !== 'attachment' && reference.kind !== 'artifact') {
      throw new CoreError('INVALID_INPUT', 'A product download needs an attachment or recorded artifact.')
    }
    return this.readAssetPage(reference, options, signal, true)
  }

  private async readAssetPage(reference: EnvironmentAssetReference, options: { offset?: number; maxBytes?: number },
    signal: AbortSignal | undefined, original: boolean): Promise<EnvironmentAssetPage> {
    this.owner.authorize(this.identity)
    this.permission('read')
    assertReferenceShape(reference)
    if (!matchesEnvironment(reference, this.environmentIdentity())) {
      throw new CoreError('REFERENCE_STALE', 'The reference belongs to a different execution world; read it only through that Environment\'s original identity.')
    }
    const offset = options.offset ?? 0
    const maxBytes = options.maxBytes ?? defaultAssetPageBytes
    if (reference.kind === 'skill') {
      return this.readSkillReference(reference, { offset, maxBytes }, signal)
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > reference.bytes) {
      throw new CoreError('INVALID_INPUT', 'Asset offsets must address bytes already observed.')
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > maxAssetPageBytes) {
      throw new CoreError('INVALID_INPUT', `Asset pages are between 1 and ${maxAssetPageBytes} bytes.`)
    }
    if (reference.kind === 'attachment') {
      const result = await this.call('asset.read', { id: reference.id, offset: String(offset), maxBytes: String(maxBytes) }, signal)
      if (!plainShape(result, ['id', 'bytes', 'sha256', 'offset', 'nextOffset', 'data', 'name', 'mediaType'])
        || result.id !== reference.id || result.bytes !== reference.bytes || result.sha256 !== reference.sha256
        || result.offset !== offset || typeof result.nextOffset !== 'number' || typeof result.data !== 'string'
        || result.name !== undefined && typeof result.name !== 'string' || result.mediaType !== undefined && typeof result.mediaType !== 'string') {
        throw new CoreError('DEVICE_FAILED', 'The device returned an invalid attachment page.')
      }
      const window = Buffer.from(result.data, 'base64')
      if (window.length !== result.nextOffset - offset) throw new CoreError('DEVICE_FAILED', 'The device attachment page has an invalid length.')
      return pageOf(reference, window, offset, maxBytes, original ? undefined : text => this.owner.sanitize(text))
    }
    if (reference.kind === 'spill') {
      const { jobId, stream } = parseSpillAssetId(reference.id)
      this.permission('command')
      const result = await this.call('command.spill', { jobId, stream, offset: String(offset), maxBytes: String(maxBytes),
        expectedBytes: String(reference.bytes), expectedSha256: reference.sha256 }, signal)
      if (!plainShape(result, ['jobId', 'stream', 'bytes', 'sha256', 'offset', 'nextOffset', 'data'])
        || result.jobId !== jobId || result.stream !== stream || result.bytes !== reference.bytes
        || result.sha256 !== reference.sha256 || result.offset !== offset || typeof result.nextOffset !== 'number'
        || typeof result.data !== 'string') {
        throw new CoreError('DEVICE_FAILED', 'The device returned an invalid spill page.')
      }
      const window = Buffer.from(result.data, 'base64')
      if (window.length !== result.nextOffset - offset) throw new CoreError('DEVICE_FAILED', 'The device spill page has an invalid length.')
      return pageOf(reference, window, offset, maxBytes)
    }
    if (!reference.path) throw new CoreError('INVALID_INPUT', 'An artifact reference needs its working-directory-relative path.')
    const result = await this.call('file.readRange', { path: reference.path, offset: String(offset), length: String(maxBytes),
      expectedBytes: String(reference.bytes), expectedSha256: reference.sha256 }, signal)
    if (!plainShape(result, ['path', 'bytes', 'sha256', 'offset', 'nextOffset', 'data']) || result.path !== reference.path
      || result.bytes !== reference.bytes || result.sha256 !== reference.sha256 || result.offset !== offset
      || typeof result.nextOffset !== 'number' || typeof result.data !== 'string') {
      throw new CoreError('DEVICE_FAILED', 'The device returned an invalid artifact page.')
    }
    const window = Buffer.from(result.data, 'base64')
    if (window.length !== result.nextOffset - offset) throw new CoreError('DEVICE_FAILED', 'The device artifact page has an invalid length.')
    return pageOf(reference, window, offset, maxBytes, original ? undefined : text => this.owner.sanitize(text))
  }

  async listSkills(signal?: AbortSignal): Promise<EnvironmentSkillSummary[]> {
    this.owner.authorize(this.identity)
    this.permission('read')
    const result = await this.call('skill.list', {}, signal)
    if (!plainShape(result, ['skills']) || !Array.isArray(result.skills)) throw new CoreError('DEVICE_FAILED', 'The device returned an invalid skill list.')
    return (result.skills as unknown[]).slice(0, 100).map(value => {
      if (!plainShape(value, ['name', 'description', 'path', 'source', 'provider', 'modelInvocable'])
        || typeof value.name !== 'string' || typeof value.description !== 'string'
        || value.path !== undefined && typeof value.path !== 'string'
        || typeof value.source !== 'string' || typeof value.provider !== 'string' || typeof value.modelInvocable !== 'boolean') {
        throw new CoreError('DEVICE_FAILED', 'The device returned an invalid skill summary.')
      }
      return { name: value.name, description: value.description, ...(typeof value.path === 'string' ? { path: value.path } : {}),
        source: value.source, provider: value.provider, modelInvocable: value.modelInvocable }
    })
  }

  private async readSkillReference(reference: EnvironmentAssetReference, options: { offset: number; maxBytes: number },
    signal?: AbortSignal): Promise<EnvironmentAssetPage> {
    this.permission('read')
    const name = reference.id.startsWith('skill:') ? reference.id.slice(6) : ''
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(name)) throw new CoreError('INVALID_INPUT', 'A skill reference needs its kebab-case name.')
    const result = await this.call('skill.get', { name }, signal)
    if (!plainShape(result, ['name', 'description', 'path', 'source', 'provider', 'content', 'bytes', 'sha256'])
      || result.name !== name || typeof result.content !== 'string' || typeof result.bytes !== 'number'
      || typeof result.sha256 !== 'string' || result.path !== undefined && typeof result.path !== 'string') {
      throw new CoreError('DEVICE_FAILED', 'The device returned an invalid skill body.')
    }
    const content = Buffer.from(result.content, 'utf8')
    if (content.length !== result.bytes || createHash('sha256').update(content).digest('hex') !== result.sha256) {
      throw new CoreError('DEVICE_FAILED', 'The device skill body does not match its digest.')
    }
    if (reference.bytes > 0 && (reference.bytes !== content.length || reference.sha256 !== result.sha256)) {
      throw new CoreError('REFERENCE_STALE', 'The skill body no longer matches its reference.')
    }
    if (options.offset > content.length) throw new CoreError('INVALID_INPUT', 'Asset offsets must address bytes already observed.')
    const enriched: EnvironmentAssetReference = { ...reference, name, bytes: content.length, sha256: result.sha256,
      ...(typeof result.path === 'string' ? { path: result.path } : {}) }
    return pageOf(enriched, content.subarray(options.offset), options.offset, options.maxBytes, text => this.owner.sanitize(text))
  }

  async spillReference(jobId: string, stream: SpillStream): Promise<EnvironmentAssetReference> {
    this.owner.authorize(this.identity)
    this.permission('command')
    const result = await this.call('command.spillInfo', { jobId, stream })
    if (!plainShape(result, ['jobId', 'stream', 'bytes', 'sha256']) || result.jobId !== jobId || result.stream !== stream
      || typeof result.bytes !== 'number' || typeof result.sha256 !== 'string') {
      throw new CoreError('DEVICE_FAILED', 'The device returned invalid spill evidence.')
    }
    return this.assetReference('spill', { id: spillAssetId(jobId, stream), bytes: result.bytes, sha256: result.sha256 })
  }

  sanitize(text: string) { return this.owner.sanitize(text) }

  private commandName(value: string | undefined) {
    if (!value) throw new CoreError('INVALID_INPUT', 'A device command needs one configured name.')
    if (!Object.hasOwn(this.commandSpecs, value)) {
      throw new CoreError('UNSUPPORTED_CAPABILITY', 'Only configured device command names can run.')
    }
    return value
  }

  private subprocess() {
    return new RemoteSubprocess(this.transport(), this.commandSpecs)
  }

  private transport(): RemoteCommandTransport {
    return {
      instanceId: this.identity.instanceId,
      environmentId: this.owner.config.id,
      actorId: this.identity.actorId,
      deviceId: this.owner.deviceId,
      incarnation: this.owner.deviceIncarnation,
      call: async (operation, args, signal) => {
        const result = await this.owner.call({ instanceId: this.identity.instanceId, environmentId: this.owner.config.id,
          actorId: this.identity.actorId, operation, args }, signal)
        if (!result || typeof result !== 'object' || Array.isArray(result)) {
          throw new CoreError('DEVICE_FAILED', 'The device returned an invalid command result.')
        }
        return result as Record<string, unknown>
      },
      sanitize: text => this.owner.sanitize(text),
    }
  }

  private async runCommand(name: string, jobId?: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const spec = this.commandSpecs[name]!
    const handle = this.subprocess().spawn({ name, mode: 'foreground' }, jobId)
    const deadline = AbortSignal.timeout(spec.timeoutMs + 5000)
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
    const onAbort = () => handle.terminate()
    if (combined.aborted) onAbort()
    else combined.addEventListener('abort', onAbort, { once: true })
    try {
      let outcome: { exitCode: number | null; signal: NodeJS.Signals | null } | undefined
      try {
        outcome = await abortRace(handle.done, combined)
      } catch (error) {
        if (!(error instanceof CoreError) || error.code !== 'COMMAND_ABORTED') {
          handle.terminate()
          await handle.waitForExit(AbortSignal.timeout(2000)).catch(() => false)
          throw error instanceof CoreError ? error
            : new CoreError('COMMAND_FAILED', 'The device command could not complete; provider diagnostics are withheld to protect credentials.')
        }
      }
      let settled = !combined.aborted && await handle.waitForExit(combined).catch(() => false)
      if (!settled && combined.aborted) settled = await handle.waitForExit(AbortSignal.timeout(5000)).catch(() => false)
      if (!settled) throw new CoreError('COMMAND_UNKNOWN', 'The device command did not confirm exit; no retry is authorized.')
      if (combined.aborted && !handle.cancelled) throw new CoreError('COMMAND_ABORTED', 'The command caller stopped waiting for the device.')
      const stdout = handle.collected.stdout!.readFrom(0)
      const stderr = handle.collected.stderr!.readFrom(0)
      return { exitCode: outcome?.exitCode ?? null, cancelled: handle.cancelled,
        stdout: stdout.lossy ? '[Truncated output withheld to protect credentials.]' : stdout.text,
        stderr: stderr.lossy ? '[Truncated output withheld to protect credentials.]' : stderr.text,
        truncated: stdout.lossy || stderr.lossy }
    } finally {
      combined.removeEventListener('abort', onAbort)
    }
  }

  private localJob(handle: RemoteJobHandle): LocalJob {
    const read = (reader: { readFrom(offset: number): { text: string; lossy: boolean } }): LocalJobOutput => {
      const value = reader.readFrom(0)
      return value.lossy ? { text: '', lossy: true } : { text: value.text, lossy: false }
    }
    const done = (async (): Promise<LocalJobResult> => {
      try {
        const outcome = await handle.done
        const settled = await handle.waitForExit(AbortSignal.timeout(2000)).catch(() => false)
        return { exitCode: outcome.exitCode, cancelled: handle.cancelled, truncated: handle.truncated, settled,
          outcome: handle.cancelled ? 'cancelled' : settled && handle.state === 'exited' ? 'exited' : 'unknown' }
      } catch (error) {
        return { exitCode: null, cancelled: handle.cancelled, truncated: handle.truncated, settled: handle.settled,
          outcome: 'unknown',
          reason: handle.recovery?.reason ?? (error instanceof CoreError ? error.message : 'The device job could not be observed.') }
      }
    })()
    void done.catch(() => {})
    return { jobId: handle.jobId, get remote() { return handle.observation }, done,
      read: () => ({ stdout: read(handle.collected.stdout!), stderr: read(handle.collected.stderr!) }),
      terminate: () => handle.terminate(), waitForExit: signal => handle.waitForExit(signal) }
  }

  private permission(name: RemoteEnvironmentPermission) {
    if (!this.owner.config.permissions.includes(name)) throw new CoreError('PERMISSION_DENIED', 'This remote capability was not enabled by the deployment.')
  }

  private relativePath(value: string | undefined) {
    if (typeof value !== 'string' || !value) throw new CoreError('INVALID_INPUT', 'A remote file operation needs one relative path.')
    return value
  }

  private async call(operation: RemoteOperation, args: Record<string, string>, signal?: AbortSignal) {
    return this.owner.call({ instanceId: this.identity.instanceId, environmentId: this.owner.config.id, actorId: this.identity.actorId, operation, args }, signal) as Promise<Record<string, unknown>>
  }
}

function abortRace<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) { reject(new CoreError('COMMAND_ABORTED', 'The device command was cancelled.')); return }
    const onAbort = () => reject(new CoreError('COMMAND_ABORTED', 'The device command was cancelled.'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      error => { signal.removeEventListener('abort', onAbort); reject(error) })
  })
}
