import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { compareDataCompatibility } from './desktop-compatibility.mjs'

export function createDesktopRollback({ current, readTarget, readData, confirm, prepare }) {
  let review
  let preparing
  let sequence = 0
  const stale = () => ({ state: 'stale', reason: 'The version or product state changed. Check compatibility again.' })
  const check = async (version, requestContext) => {
    if (preparing) return { state: 'busy' }
    review = undefined
    const request = ++sequence
    const owner = await current(requestContext)
    const target = await readTarget(version)
    const data = await readData()
    const latest = await current(requestContext)
    if (request !== sequence || !isDeepStrictEqual(owner, latest) || target.version !== version) return stale()
    const compatibility = compareDataCompatibility({ current: owner.contract, target: target.dataCompatibility, data })
    const report = { id: randomUUID(), version, filename: target.filename, ...compatibility,
      sourceVersion: owner.version, sourceDshVersion: owner.contract.dshVersion,
      dshVersion: target.dataCompatibility?.dshVersion ?? null, schema: data.schema, sessionVersion: owner.contract.sessionVersion,
      storage: data.storage, sessionsReadable: data.sessionsReadable, backups: data.backups ?? [] }
    review = { owner, target, data, report, requestContext }
    return report
  }
  const stillReviewed = async value => {
    const fresh = await current(value.requestContext)
    return value === review && isDeepStrictEqual(value.owner, fresh)
  }
  const prepareReviewed = async value => {
    if (!await stillReviewed(value)) return stale()
    if (!await confirm(value.report)) return { state: 'canceled' }
    if (!await stillReviewed(value)) return stale()
    const target = await readTarget(value.target.version)
    const data = await readData()
    if (!await stillReviewed(value) || !isDeepStrictEqual(target, value.target) || data.baseline !== value.data.baseline
      || compareDataCompatibility({ current: value.owner.contract, target: target.dataCompatibility, data }).state !== 'compatible') return stale()
    const outcome = await prepare({ baseline: data.baseline, sourceVersion: value.owner.version,
      targetVersion: target.version, target, owner: value.owner, current: () => stillReviewed(value) })
    const result = { ...value.report, state: outcome.state ?? 'prepared', backup: outcome.backup ?? outcome }
    if (value === review) value.result = result
    return result
  }
  return {
    check,
    prepare(request) {
      if (!review || request?.id !== review.report.id || request.version !== review.target.version) return Promise.resolve(stale())
      if (preparing) return preparing
      if (review.result) return Promise.resolve(review.result)
      if (review.report.state !== 'compatible') return Promise.resolve(review.report)
      preparing = prepareReviewed(review).finally(() => { preparing = undefined })
      return preparing
    },
  }
}
