import { createHash } from 'node:crypto'
import type { ClientIdentity } from './client-access.js'
import { canonicalJson } from './commands.js'
import { assertReferenceShape, environmentFingerprint, fileAssetId, matchesEnvironment,
  type EnvironmentAssetPage, type EnvironmentAssetReference } from './environment-assets.js'
import type { Artifact, Assignment, ReadyReport } from './execution.js'
import { CoreError, identifier } from './model.js'
import { readResultReview, resultReviewVersion, type ResultReviewAccess, type ResultReviewAddress,
  type ResultReviewVersion } from './result-review.js'
import type { AsyncTx, Storage } from './storage.js'

export const resultPreviewFields: Readonly<Record<string, readonly string[]>> = {
  'result-preview': ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId',
    'directionVersion', 'reportId', 'resultVersion', 'criterionId', 'artifact', 'compare', 'offset', 'compareOffset'],
}

type FileIdentity = Pick<Artifact, 'path' | 'bytes' | 'sha256'>
export interface ResultPreviewSelection extends ResultReviewVersion { artifact?: FileIdentity }
export interface ResultPreviewRequest extends ResultPreviewSelection {
  conversationId: string
  mainId: string
  criterionId?: string
  compare?: ResultPreviewSelection & { artifact: FileIdentity }
  offset?: number
  compareOffset?: number
}
export interface ResultPreviewOptions {
  instanceId: string
  storage: Pick<Storage, 'transaction'>
  access: ResultReviewAccess
  client?: ClientIdentity | undefined
  readAsset?: ((reference: EnvironmentAssetReference, options: { offset: number; maxBytes: number },
    signal?: AbortSignal) => Promise<EnvironmentAssetPage>) | undefined
}

const pageBytes = 32_768
const invalid = () => new CoreError('INVALID_INPUT', 'Select a reported file and its exact result version.')
const unavailable = () => new CoreError('NOT_FOUND', 'This result is unavailable in the selected conversation.')
const revoked = () => new CoreError('SOURCE_NOT_AUTHORIZED', 'This preview is unavailable to the current reader.')
const changed = () => new CoreError('WORK_VERSION_CHANGED', 'The selected result or its authorization changed.')
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const selectionKeys = ['instanceId', 'workBriefId', 'workItemId', 'ticketId', 'directionVersion', 'reportId', 'resultVersion', 'artifact']

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}

function selection(value: unknown, allowSources = false) {
  const row = object(value)
  for (const name of ['instanceId', 'workBriefId', 'workItemId', 'ticketId', 'reportId', 'resultVersion']) identifier(row[name] as string, name)
  if (!Number.isSafeInteger(row.directionVersion) || (row.directionVersion as number) < 1
    || !/^[a-f0-9]{64}$/u.test(row.resultVersion as string)) throw invalid()
  if (allowSources && row.artifact === undefined) return row as unknown as ResultPreviewSelection
  const file = object(row.artifact)
  if (Object.keys(file).some(key => !['path', 'bytes', 'sha256'].includes(key))
    || typeof file.path !== 'string' || !file.path || file.path.length > 1024
    || !Number.isSafeInteger(file.bytes) || (file.bytes as number) < 0
    || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(file.sha256)) throw invalid()
  return row as unknown as ResultPreviewSelection
}

function request(payload: unknown, instanceId: string) {
  const row = object(payload)
  if (Object.keys(row).some(key => !resultPreviewFields['result-preview']!.includes(key))) throw invalid()
  selection(row, true)
  identifier(row.conversationId as string, 'conversationId')
  identifier(row.mainId as string, 'mainId')
  if (row.instanceId !== instanceId) throw revoked()
  if (!row.artifact && (row.compare !== undefined || row.offset !== undefined)) throw invalid()
  if (row.criterionId !== undefined) identifier(row.criterionId as string, 'criterionId')
  for (const key of ['offset', 'compareOffset']) {
    if (row[key] !== undefined && (!Number.isSafeInteger(row[key]) || (row[key] as number) < 0)) throw invalid()
  }
  if (row.compare !== undefined) {
    const other = selection(row.compare)
    if (Object.keys(other).some(key => !selectionKeys.includes(key)) || ['instanceId', 'workBriefId', 'workItemId', 'ticketId']
      .some(key => other[key as keyof ResultPreviewSelection] !== row[key])) throw invalid()
  } else if (row.compareOffset !== undefined) throw invalid()
  return row as unknown as ResultPreviewRequest
}

function sameFile(a: FileIdentity, b: FileIdentity) {
  return a.path === b.path && a.bytes === b.bytes && a.sha256 === b.sha256
}

export function referenceFor(file: Artifact, run: Assignment) {
  const reference = file.reference
  const world = run.environment
  if (!reference || !world) return
  try { assertReferenceShape(reference) } catch { return }
  if (reference.kind !== 'artifact' || reference.id !== fileAssetId(file.sha256) || reference.path !== file.path
    || reference.bytes !== file.bytes || reference.sha256 !== file.sha256) return
  if (reference.environmentKind !== world.kind || reference.environmentId !== world.id) return
  if (world.kind === 'remote') {
    if (!world.deviceId || !world.deviceIncarnation || !matchesEnvironment(reference, { ...world,
      fingerprint: environmentFingerprint('remote', { deviceId: world.deviceId, deviceIncarnation: world.deviceIncarnation }) })) return
  } else {
    // Base locations can omit the probe. The bound reader still checks the retained fingerprint against the live root.
    if (reference.deviceId || reference.deviceIncarnation || !/^local:.+/u.test(reference.environmentFingerprint)
      || reference.environmentFingerprint === 'local:unknown'
      || world.fingerprint && reference.environmentFingerprint !== environmentFingerprint('local', { local: world.fingerprint })) return
  }
  return reference
}

function sources(evidence: string) {
  const urls = new Set<string>()
  for (const value of evidence.match(/https?:\/\/[^\s<>"'\])]+/giu) ?? []) {
    try {
      const url = new URL(value.replace(/[.,;。；，]+$/u, ''))
      if (url.username || url.password || url.href.length > 2048 || /redacted|%2a%2a%2a/iu.test(url.href)
        || [...url.searchParams.keys()].some(key => /token|key|sig(nature)?|credential|password|secret|auth/iu.test(key))) continue
      urls.add(url.href)
    } catch { /* Only valid, explicitly reported web references become browser targets. */ }
    if (urls.size === 20) break
  }
  return [...urls]
}

interface Resolved {
  selection: ResultPreviewSelection
  sources: string[]
  reference?: EnvironmentAssetReference
  reason?: 'version-unavailable' | 'reference-unavailable'
}

async function snapshot(tx: AsyncTx, input: ResultPreviewRequest, options: ResultPreviewOptions) {
  if (tx.instanceId !== options.instanceId || options.client || options.access.remote !== false) throw revoked()
  const address: ResultReviewAddress = { instanceId: input.instanceId, conversationId: input.conversationId,
    mainId: input.mainId, workBriefId: input.workBriefId, workItemId: input.workItemId, ticketId: input.ticketId }
  const review = await readResultReview(tx, address, options.access)
  if (!review) throw unavailable()
  if (review.summary.restricted || !('previousReports' in review)) throw revoked()
  if (input.criterionId && !review.criteria.some(row => row.id === input.criterionId)) throw changed()
  const reports = [...(review.report ? [review.report] : []), ...(review.previousReports ?? [])]
  const origin = { ...address, ...(input.criterionId ? { criterionId: input.criterionId } : {}) }
  const versions: ResultPreviewSelection[] = []
  for (const report of reports) {
    const version = { instanceId: input.instanceId, workBriefId: input.workBriefId, workItemId: input.workItemId,
      ticketId: input.ticketId, directionVersion: report.directionVersion, reportId: report.reportId, resultVersion: report.resultVersion }
    if (!input.artifact) {
      versions.push(version)
      continue
    }
    for (const artifact of report.artifacts) {
      if (artifact.path && /^[a-f0-9]{64}$/u.test(artifact.sha256) && Number.isSafeInteger(artifact.bytes) && artifact.bytes >= 0) {
        versions.push({ ...version, artifact })
      }
    }
  }
  const resolve = async (selected: ResultPreviewSelection): Promise<Resolved> => {
    const report = reports.find(row => row.reportId === selected.reportId && row.resultVersion === selected.resultVersion
      && row.directionVersion === selected.directionVersion)
    const exact = { instanceId: selected.instanceId, workBriefId: selected.workBriefId, workItemId: selected.workItemId,
      ticketId: selected.ticketId, directionVersion: selected.directionVersion, reportId: selected.reportId,
      resultVersion: selected.resultVersion, ...(selected.artifact && { artifact: selected.artifact }) }
    const base: Resolved = { selection: exact, sources: [] }
    const { artifact } = selected
    const index = artifact ? report?.artifacts.findIndex(file => sameFile(file, artifact)) ?? -1 : -1
    if (!report || artifact && index < 0) return { ...base, reason: 'version-unavailable' }
    const current = await tx.get<ReadyReport>('report', input.ticketId)
    const stored = current?.id === report.reportId && resultReviewVersion(current) === report.resultVersion ? current
      : await tx.get<ReadyReport>('report-history', JSON.stringify(['report-history', input.ticketId]) + ':' + report.reportId)
    if (!stored || stored.id !== report.reportId || stored.kind !== 'ready' || stored.ticketId !== input.ticketId
      || stored.assignmentId !== report.assignmentId || stored.directionVersion !== report.directionVersion
      || resultReviewVersion(stored) !== report.resultVersion) return { ...base, reason: 'version-unavailable' }
    const currentRun = await tx.get<Assignment>('assignment', input.ticketId)
    const run = currentRun?.id === stored.assignmentId ? currentRun
      : await tx.get<Assignment>('assignment-history', JSON.stringify(['assignment-history', input.ticketId]) + ':' + stored.assignmentId)
    if (!run || run.id !== stored.assignmentId || run.ticketId !== input.ticketId || run.sessionId !== stored.sessionId) throw changed()
    base.sources = sources(report.evidence + ' ' + report.result)
    if (!artifact) return base
    // The public path is redacted. Match its index to the stored object instead of treating it as a filesystem locator.
    const file = stored.artifacts?.[index]
    const reference = file && referenceFor(file, run)
    return { ...base, ...(reference ? { reference } : { reason: 'reference-unavailable' }) }
  }
  const selected = await resolve(input)
  const comparison = input.compare ? await resolve(input.compare) : undefined
  const fingerprint = digest([review.directionVersion, review.generation, review.summary, selected, comparison ?? null])
  return { selected, comparison, versions, origin, fingerprint }
}

function format(file: FileIdentity, reference?: EnvironmentAssetReference) {
  const name = file.path.toLowerCase()
  const mediaType = reference?.mediaType?.split(';')[0]?.trim().toLowerCase()
  if (name.endsWith('.html') || name.endsWith('.htm') || mediaType === 'text/html') return 'web'
  if (name.endsWith('.md') || name.endsWith('.txt') || name.endsWith('.markdown')) return 'prose'
  if (/\.(png|jpe?g|gif|webp)$/u.test(name) || ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mediaType ?? '')) return 'image'
  if (/\.(pdf|docx?|xlsx?|pptx?|od[tpst])$/u.test(name)) return 'document'
  if (/\.(csv|tsv|json)$/u.test(name)) return 'data'
  if (/\.(zip|7z|exe|dll|woff2?|ttf|bin)$/u.test(name)) return 'binary'
  return 'text'
}

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (/^GIF8[79]a/u.test(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
}

function verifiedPage(page: EnvironmentAssetPage, reference: EnvironmentAssetReference, offset: number) {
  if (!page || !page.reference || canonicalJson(page.reference) !== canonicalJson(reference)
    || page.sha256 !== reference.sha256 || page.totalBytes !== reference.bytes || page.offset !== offset
    || typeof page.text !== 'string' || !['base64', 'utf8'].includes(page.encoding)) throw changed()
  const bytes = Buffer.from(page.text, page.encoding === 'base64' ? 'base64' : 'utf8')
  if (page.encoding === 'base64' && bytes.toString('base64') !== page.text || bytes.length > pageBytes
    || bytes.length !== page.bytes || page.nextOffset !== offset + bytes.length || page.nextOffset > reference.bytes
    || page.nextOffset === offset && offset !== reference.bytes || page.truncated !== (page.nextOffset < reference.bytes)) throw changed()
  if (offset === 0 && !page.truncated && createHash('sha256').update(bytes).digest('hex') !== reference.sha256) throw changed()
  return bytes
}

async function read(selected: Resolved, offset: number, options: ResultPreviewOptions, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const { reference, ...base } = selected
  if (!selected.selection.artifact) return { ...base, kind: 'sources' }
  const kind = format(selected.selection.artifact, reference)
  if (selected.reason || !reference) return { ...base, kind }
  if (!options.readAsset) return { ...base, kind, reason: 'reader-unavailable' }
  if (offset > reference.bytes) throw invalid()
  let page: EnvironmentAssetPage
  try {
    page = await options.readAsset(reference, { offset, maxBytes: pageBytes }, signal)
  } catch (error) {
    const code = (error as { code?: string } | null)?.code
    if (signal?.aborted) throw error
    if (['SOURCE_NOT_AUTHORIZED', 'CLIENT_REVOKED', 'GRANT_DENIED', 'ENVIRONMENT_DENIED', 'INSTANCE_NOT_AUTHORIZED',
      'OPERATION_NOT_AUTHORIZED', 'CLIENT_UNAUTHORIZED', 'SOURCE_SCOPE_DENIED'].includes(code ?? '')) throw revoked()
    return { ...base, kind, reason: code === 'REFERENCE_STALE' || code === 'NOT_FOUND' ? 'version-unavailable' : 'reader-unavailable' }
  }
  const bytes = verifiedPage(page, reference, offset)
  const mediaType = kind === 'image' && offset === 0 ? imageType(bytes) : reference.mediaType
  if (kind === 'image' && offset === 0 && !mediaType) return { ...base, kind, reason: 'damaged-preview' }
  return { ...base, kind, ...(mediaType ? { mediaType } : {}),
    page: { offset, nextOffset: page.nextOffset, totalBytes: page.totalBytes, encoding: page.encoding, text: page.text, hasMore: page.truncated } }
}

/** The file read is surrounded by current conversation, work, report and grant checks. */
export async function dispatchResultPreview(endpoint: string, payload: unknown, options: ResultPreviewOptions, signal?: AbortSignal) {
  if (endpoint !== 'result-preview') throw invalid()
  const input = request(payload, options.instanceId)
  signal?.throwIfAborted()
  const before = await options.storage.transaction(options.instanceId, tx => snapshot(tx, input, options))
  const selected = await read(before.selected, input.offset ?? 0, options, signal)
  const comparison = before.comparison ? await read(before.comparison, input.compareOffset ?? 0, options, signal) : undefined
  signal?.throwIfAborted()
  const after = await options.storage.transaction(options.instanceId, tx => snapshot(tx, input, options))
  signal?.throwIfAborted()
  if (before.fingerprint !== after.fingerprint) throw changed()
  return { selected, ...(comparison ? { comparison } : {}), versions: after.versions, origin: after.origin }
}
