import { createElement as h, useId, useLayoutEffect, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { samePreview } from './result-preview-content.js'
import { ProductTour } from './product-tour.js'

export { RESULT_REVIEW_CSS } from './result-review-styles.js'

const statuses = { passed: 'Passed', failed: 'Failed', unverified: 'Unverified', expired: 'Expired' }
const deliveryStates = { sent: 'Delivered', dropped: 'Abandoned', unknown: 'Receipt unknown', pending: 'Waiting for delivery' }
const dependencyStates = { available: 'Report available', pending: 'Awaiting report', changed: 'Version changed', unverified: 'Unverified' }
const needed = {
  failed: 'A passing check is still needed.', expired: 'Verify this condition against the current version.',
  unverified: 'No completed check is linked to this condition.',
}

function time(value) {
  if (!Number.isFinite(value) || !Number.isFinite(new Date(value).getTime())) return t('Not recorded')
  return h('time', { dateTime: new Date(value).toISOString() }, new Date(value).toLocaleString(dateLocale()))
}

function status(value) {
  return h('span', { 'data-result-status': value }, t(statuses[value] ?? 'Unverified'))
}

function field(label, content) {
  return h('div', null, h('dt', null, t(label)), h('dd', null, content || t('Not recorded')))
}

function direction(version) {
  return version ? t('Direction v{version}', { version }) : t('Not recorded')
}

function method(check) {
  const kind = check?.measurement?.kind
  if (kind === 'sha256') return t('SHA-256 comparison')
  if (kind === 'bytes') return t('File size comparison')
  if (kind === 'office') return t('Office package check')
  return check?.method
}

function measuredValue(kind, value) {
  if (kind === 'bytes') return t('{bytes} bytes', { bytes: value })
  if (kind === 'office') return t('Package findings · {count}', { count: value })
  return h('code', null, value)
}

export function ResultReviewSummary({ summary, showPersonal = true }) {
  if (!summary) return null
  if (summary.restricted) return h('span', null, t('Verification restricted'))
  return h('span', { className: 'bt-result-summary', 'data-result-report': summary.reportId },
    status(summary.verification), summary.total ? h('span', null,
      t('{passed} of {total} passed', { passed: summary.passed, total: summary.total })) : null,
    showPersonal && Number.isFinite(summary.confirmedAt) ? h('span', null, t('Confirmed')) : null)
}

function Report({ report, onPreview, onVersion, version, criterionId, reportPanel, expanded }) {
  const selected = version && { ...version, reportId: report.reportId, directionVersion: report.directionVersion, resultVersion: report.resultVersion }
  const facts = h('dl', null, field('Report ID', report.reportId), field('Direction', direction(report.directionVersion)),
    field('Result fingerprint', h('code', null, report.resultVersion)), field('Reported by', report.assignmentId),
    field('Reported at', time(report.at)), field('Worker evidence', report.evidence),
    Number.isFinite(report.confirmedAt) ? field('Personal confirmation', time(report.confirmedAt)) : null,
    report.artifacts.map((file, index) => file.sha256 ? h('div', { key: index },
      h('dt', null, file.path), h('dd', null, h('code', null, t('SHA-256 {sha256}', { sha256: file.sha256 })))) : null))
  return h('div', { className: 'bt-result-report' },
    h('p', null, report.result),
    onVersion && selected ? h('button', { type: 'button', className: 'bt-soft',
      onClick: () => onVersion(selected) }, t('Open result version')) : null,
    report.artifacts.length ? h('ul', { 'aria-label': t('Reported files') }, report.artifacts.map((file, index) =>
      h('li', { key: index }, onPreview && version && file.sha256 ? h('button', { type: 'button', className: 'bt-soft',
        onClick: event => onPreview({ ...selected, criterionId, artifact: file }, event.currentTarget) }, file.path) : file.path,
      Number.isSafeInteger(file.bytes) ? h('small', null, t('{bytes} bytes', { bytes: file.bytes })) : null,
      file.sha256 ? null : h('small', null, t('File fingerprint unavailable.'))))) : null,
    report.moreFiles ? h('p', null, t('Only the first 10 files are shown.')) : null,
    onPreview && selected && /https?:[/][/]/iu.test(report.result + ' ' + report.evidence)
      ? h('button', { type: 'button', className: 'bt-soft', onClick: event => onPreview({ ...selected, criterionId }, event.currentTarget) }, t('Read report sources')) : null,
    reportPanel ? h('details', { ref: reportPanel, open: expanded }, h('summary', null, t('Report and files')), facts) : facts,
    report.tools.length ? h('details', null, h('summary', null, t('Tool runs in this report')),
      h('ul', null, report.tools.map((tool, index) => h('li', { key: index }, h('code', null, tool.tool), ' · ',
        t(tool.outcome === 'success' ? 'Succeeded' : 'Failed')))),
      report.partial ? h('p', null, t('Only the last 20 tool runs are shown.')) : null) : null)
}

function TestEvidence({ check }) {
  const { measurement } = check
  return h('div', { className: 'bt-result-check', 'data-result-job': check.jobId, 'data-result-checkpoint': check.checkpointId },
    h('strong', null, method(check) || t('Not recorded')), ' · ', status(check.status),
    h('dl', null,
      measurement ? field('Verification target', measurement.path) : null,
      measurement ? field('Expected value', measuredValue(measurement.kind, measurement.expected)) : null,
      measurement ? field('Observed value', measuredValue(measurement.kind, measurement.observed)) : null,
      measurement && measurement.kind !== 'sha256' ? field('File fingerprint', h('code', null, measurement.sha256)) : null,
      field('Direction', direction(check.directionVersion)),
      check.reportId ? field('Report ID', check.reportId) : null,
      check.resultVersion ? field('Result fingerprint', h('code', null, check.resultVersion)) : null,
      field('Target version', h('code', null, check.targetVersion)),
      check.decisionId ? field('Intake decision ID', check.decisionId) : null,
      check.mandateId ? field('Mandate ID', check.mandateId) : null,
      check.decision ? field('Decision', check.decision) : null,
      check.reason ? field('Reason', check.reason) : null,
      measurement ? field('Verified by', t('Product Host')) : null,
      field('Assignment ID', check.assignmentId), field('Execution generation', check.generation),
      field('Last observed', time(check.at)), check.jobId ? field('Validation job', check.jobId) : null,
      Number.isInteger(check.exitCode) ? field('Exit code', String(check.exitCode)) : null,
      field('Checkpoint', h('code', null, check.checkpointId))))
}

function Condition({ criterion, review, onPreview, reading }) {
  const { id, text, status: state, history = [], latest } = criterion
  const [expanded, setExpanded] = useState(() => Boolean(reading?.conditions?.has(id)))
  function setOpen(value) {
    if (reading) {
      reading.conditions ??= new Set()
      if (value) reading.conditions.add(id)
      else reading.conditions.delete(id)
    }
    setExpanded(value)
  }
  const button = useRef(null)
  const back = useRef(null)
  const position = useRef(null)
  const evidenceId = useId()
  const restricted = review.summary.restricted
  const available = !restricted && Boolean(review.report || history.length)
  const open = available && expanded
  const check = latest ?? history[0]
  const target = check ? [check.measurement?.path, direction(check.directionVersion), check.reportId].filter(Boolean).join(' · ')
    : [review.goal, review.report?.reportId].filter(Boolean).join(' · ')
  const pending = latest && ['starting', 'running'].includes(latest.state)
  const proof = pending ? 'Waiting for the test result.' : latest?.state === 'exited' && state === 'unverified'
    ? 'The job ended without a verified condition result.' : needed[state]

  function show() {
    const scroll = button.current.closest('.bt-detail-body')
    position.current = { scroll, top: scroll?.scrollTop }
    setOpen(true)
  }

  useLayoutEffect(() => {
    if (open && position.current) back.current?.focus()
    else if (position.current) {
      const { scroll, top } = position.current
      if (scroll?.isConnected) scroll.scrollTop = top
      button.current?.focus({ preventScroll: true })
      position.current = null
    }
  }, [open])

  return h('li', { 'data-result-criterion': id, onKeyDown: event => {
    if (open && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
      event.stopPropagation()
      event.preventDefault()
      setOpen(false)
    }
  } },
  h('div', { className: 'bt-result-condition' }, h('strong', null, text), restricted ? null : status(state)),
  restricted ? null : h('dl', null,
    field('Verification target', target), field('Method', method(check)),
    check?.measurement ? field('Verified by', t('Product Host')) : field('Assignment ID', check?.assignmentId),
    field('Last observed', time(check?.at))),
  !restricted && proof ? h('p', { className: 'bt-result-needed' }, t(proof)) : null,
  available ? h('button', { ref: button, type: 'button', className: 'bt-soft',
    'aria-expanded': open, 'aria-controls': evidenceId, 'aria-label': t('Evidence for {condition}', { condition: text }),
    onClick: open ? () => setOpen(false) : show }, t(open ? 'Hide evidence' : 'View evidence')) : null,
  open ? h('div', { className: 'bt-result-evidence', id: evidenceId },
    h('button', { ref: back, type: 'button', className: 'bt-soft', onClick: () => setOpen(false) }, t('Back to condition')),
    history.map(attempt => {
      const earlier = !attempt.current && review.previousReports?.find(row => row.reportId === attempt.reportId
        && row.resultVersion === attempt.resultVersion && row.directionVersion === attempt.directionVersion
        && row.assignmentId === attempt.assignmentId)
      return h('div', { key: attempt.checkpointId },
        !attempt.current ? h('p', null, t('Earlier evidence · expired for this result'))
          : attempt.checkpointId !== latest?.checkpointId ? h('p', null, t('Earlier attempt')) : null,
        h(TestEvidence, { check: attempt }),
        earlier ? h('details', null, h('summary', null, t('Report for this check')),
          h(Report, { report: earlier, onPreview, version: review.version, criterionId: id })) : null)
    }),
    review.report ? h('details', { open: !history.length || undefined }, h('summary', null, t('Worker report')),
      h(Report, { report: review.report, onPreview, version: review.version, criterionId: id })) : null) : null)
}

function ConfirmVersion({ review, call, onRefresh, onRevoked, onCheck, onVerify }) {
  const [state, setState] = useState('idle')
  const flight = useRef(null)
  useLayoutEffect(() => () => { flight.current?.abort() }, [])
  async function confirm() {
    if (flight.current) return
    const request = new AbortController()
    flight.current = request
    setState('saving')
    try {
      if (onVerify) {
        const latest = await onVerify()
        if (request.signal.aborted) return
        const current = latest?.resultReview
        if (!current || current.confirmationId !== review.confirmationId || current.personal?.status !== 'pending'
          || current.generation !== review.generation || !samePreview(current.version, review.version)
          || !reviewReport(latest, review.version)) {
          setState('changed')
          return
        }
      }
      try {
        await call('work-review', { ...review.version, mainId: review.mainId, conversationId: review.conversationId,
          commandId: review.confirmationId }, request.signal)
      } catch (error) {
        if (request.signal.aborted || onRevoked?.(error)) return
      }
      if (request.signal.aborted) return
      const fresh = (await onRefresh())?.resultReview
      if (!request.signal.aborted && (!fresh || fresh.confirmationId === review.confirmationId)) {
        setState(fresh?.personal?.status === 'confirmed' ? 'idle' : 'unknown')
      }
    } catch (error) {
      if (!request.signal.aborted && !onRevoked?.(error)) setState('unknown')
    } finally { flight.current = null }
  }
  const missing = review.criteria.filter(row => row.status !== 'passed')
  return h('details', { className: 'bt-confirm-version' }, h('summary', null, t('Review this version')),
    h('dl', null, field('Review target', review.goal), field('Direction', direction(review.directionVersion)),
      field('Report ID', review.version.reportId), field('Result fingerprint', h('code', null, review.version.resultVersion))),
    missing.length || !review.criteria.length || review.history === 'partial' ? h('div', null,
      h('p', null, t('Review the missing or failed checks below before confirming.')),
      missing.map(item => h('p', { key: item.id }, item.text, ' · ', status(item.status))),
      h('button', { type: 'button', className: 'bt-soft', onClick: onCheck }, t('Check the evidence'))) : null,
    h('button', { type: 'button', className: 'bt-soft bt-send', disabled: state === 'saving' || state === 'changed',
      onClick: confirm }, t('Confirm this version')),
    state === 'changed' && h('p', { role: 'alert' }, t('This result has changed. Review the current report and earlier versions.')),
    state === 'unknown' && h('p', { role: 'alert' }, t('Confirmation could not be verified. Refresh and try again.')))
}

function DeliveryTour({ review, report = review.report, earlier, canConfirm }) {
  const { criteria, previousReports, personal } = review
  const steps = [{ target: ':scope > .bt-result-report > p', title: t('Worker report'),
    description: earlier ? t('Report {report} is an earlier delivery. Its evidence only covers that version.', { report: report.reportId })
      : t('You are reviewing report {report}. Check the result and the files supplied by the Worker.', { report: report.reportId }) }]
  if (report.evidence || report.artifacts.length) steps.push({
    target: earlier ? ':scope > .bt-result-report > dl' : ':scope > .bt-result-report > details > summary',
    title: t('Report and files'),
    description: report.evidence ? t('Match the report ID and fingerprint with the source and Worker evidence.')
      : t('The report lists files but has no Worker evidence. Check any independent verification before deciding.'),
  })
  if (!earlier && criteria.length) steps.push({ target: '.bt-result-condition', title: t('Acceptance criteria'),
    description: criteria.some(condition => condition.history?.length || condition.latest)
      ? t('Check each condition against the current report. Open its evidence to see the test, source and version.')
      : t('No linked checks are recorded. Review the report before accepting these conditions.') })
  if (!earlier && previousReports?.length) steps.push({ target: '[data-earlier-reports] > summary', title: t('Earlier reports'),
    description: t('Compare the report IDs and files. Earlier checks only apply to the version they verified.') })
  if (!earlier && canConfirm && review.confirmationId && review.version && personal.status === 'pending') {
    steps.push({ target: '.bt-confirm-version > summary', title: t('Review this version'),
      description: t('Check the direction, report ID and fingerprint here. Confirm separately after the tour.') })
  } else if (!earlier) {
    steps.push({ target: '.bt-result-facts', title: t('Personal confirmation'), description: personal.status === 'confirmed'
      ? t('Your confirmation is recorded for this version.') : t('Confirmation is unavailable here. You can still check the delivery status.') })
  }
  return h(ProductTour, { scope: '.bt-result-review', label: t('How to review a delivery'), steps,
    key: JSON.stringify([review.version, report.reportId, steps.map(step => step.target)]) })
}

function ReviewBody({ review, onPreview, onVersion, reading, evidence, canConfirm, ...actions }) {
  const { report, summary, deliveries, personal, criteria, tests, dependencies, previousReports } = review
  const reportPanel = useRef(null)
  const selected = row => evidence?.reportId && row?.reportId === evidence.reportId
    && (!evidence.resultVersion || evidence.resultVersion === row.resultVersion)
    && (!evidence.assignmentId || evidence.assignmentId === row.assignmentId)
    && (!evidence.directionVersion || evidence.directionVersion === row.directionVersion)
  const past = previousReports?.find(selected)
  function check() {
    const panel = reportPanel.current
    if (!panel) return
    panel.open = true
    panel.querySelector('summary')?.focus()
  }
  const confirmation = personal.status === 'confirmed' ? h('span', null, t('Confirmed'), ' · ', time(personal.confirmedAt))
    : t(personal.status === 'pending' ? 'Awaiting your review' : 'Confirmation unavailable')
  return h('section', { className: 'bt-result-review', 'aria-label': t('Result review'), 'data-result-review': review.workItemId },
    !summary.restricted && report && h(DeliveryTour, { review, canConfirm }),
    !summary.restricted && report ? h(Report, { report, onPreview, onVersion, version: review.version, reportPanel,
      expanded: selected(report) && evidence.assignmentId ? true : undefined }) : h('small', null, direction(review.directionVersion)),
    h('dl', { className: 'bt-result-facts' },
      field('Worker report', summary.reportId ? t('Report received') : t('Awaiting report')),
      field('Verification', h(ResultReviewSummary, { summary, showPersonal: false })),
      field('Delivery', deliveries.length ? deliveries.map(row => h('div', { key: row.sequence },
        t(deliveryStates[row.state] ?? 'Receipt unknown'))) : t('No visible receipt')),
      field('Personal confirmation', confirmation)),
    evidence?.reportId && !selected(report) && !past ? h('p', { role: 'status' }, t('The selected report is unavailable.')) : null,
    canConfirm && !summary.restricted && review.confirmationId && review.version && personal.status === 'pending'
      ? h(ConfirmVersion, { ...actions, review, onCheck: check }) : null,
    summary.restricted ? h('p', null, t('Checkpoints, files and verification history are available on the host only.')) : null,
    !summary.restricted && dependencies?.length ? h('details', null, h('summary', null, t('Prerequisite results')),
      h('ul', null, dependencies.map(row => h('li', { key: row.ticketId }, h('strong', null, row.goal), ' · ',
        t(dependencyStates[row.state]), h('dl', null,
          field('Required direction', direction(row.requiredVersion)), field('Current direction', direction(row.currentVersion)),
          row.requiredReportId ? field('Required report', row.requiredReportId) : null))))) : null,
    h('h4', null, t('Acceptance criteria')),
    criteria.length ? h('ol', { className: 'bt-result-conditions' }, criteria.map(criterion =>
      h(Condition, { key: criterion.id, criterion, review, onPreview, reading }))) : h('p', null, t('No acceptance criteria recorded.')),
    !summary.restricted && tests.length ? h('details', null, h('summary', null, t('Tests without a condition link')),
      tests.map(check => h('div', { key: JSON.stringify([check.checkpointId, check.measurement?.path]) },
        check.current === false ? h('p', null, t('Earlier evidence · expired for this result')) : null,
        h(TestEvidence, { check })))) : null,
    !summary.restricted && previousReports?.length ? h('details', { 'data-earlier-reports': '', open: past ? true : undefined }, h('summary', null, t('Earlier reports')),
      previousReports.map(row => h('details', { key: row.reportId, open: selected(row) || undefined }, h('summary', null, direction(row.directionVersion), ' · ', time(row.at)),
        h(Report, { report: row, onPreview, onVersion, version: review.version })))) : null,
    review.history === 'partial' ? h('p', null, t('Some checks, prerequisites or earlier reports are unavailable.')) : null,
    review.history === 'none' && (review.directionVersion > 1 || summary.verification === 'expired')
      ? h('p', null, t('No earlier report is available for comparison.')) : null)
}

function matchesReport(detail, review) {
  const { summary, report, version } = review
  if (summary.directionVersion !== review.directionVersion || summary.generation !== review.generation
    || detail.reportId && detail.reportId !== summary.reportId || detail.resultVersion && detail.resultVersion !== summary.resultVersion) return false
  if (summary.restricted) return true
  if (!summary.reportId) return !report && !version
  return report?.reportId === summary.reportId && report.assignmentId === detail.assignment?.id
    && report.directionVersion === summary.directionVersion && report.resultVersion === summary.resultVersion
    && version?.reportId === summary.reportId && version.resultVersion === summary.resultVersion
    && ['instanceId', 'workBriefId', 'workItemId', 'ticketId', 'directionVersion'].every(key => version[key] === review[key])
}

const identity = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId', 'directionVersion']

function validReview(detail, review) {
  return review?.summary && identity.every(key => detail[key] === review[key])
    && detail.assignment?.generation === review.generation && matchesReport(detail, review)
}

export function reviewReport(detail, selection) {
  const review = detail?.resultReview
  if (!validReview(detail, review) || review.summary.restricted || !selection
    || ['instanceId', 'workBriefId', 'workItemId', 'ticketId'].some(key => selection[key] !== detail[key])) return
  const report = [review.report, ...(review.previousReports ?? [])].find(row => row && row.reportId === selection.reportId
    && row.resultVersion === selection.resultVersion && row.directionVersion === selection.directionVersion)
  if (selection.artifact && !report?.artifacts.some(artifact => samePreview(selection, { ...selection, artifact }))) return
  return report
}

export function ResultReview({ detail, onPreview, previous, version, reading, ...actions }) {
  if (!detail?.ticketId || detail.intake && detail.intake !== 'accepted') return null
  const review = detail.resultReview
  if (!review?.summary) return h('p', null, t('Result review unavailable.'))
  if (!validReview(detail, review)) {
    return h('p', { role: 'status' }, t('Work changed. Refresh to check the latest direction.'))
  }
  if (version && !samePreview(version, review.version)) {
    const report = reviewReport(detail, version)
    return report ? h('section', { className: 'bt-result-review', 'aria-label': t('Earlier reports') },
      h(DeliveryTour, { review, report, earlier: true }),
      h('p', { role: 'status' }, t('Earlier evidence · expired for this result')),
      h(Report, { report, version, onPreview })) : h('p', { role: 'status' }, t('The selected report is unavailable.'))
  }
  const key = JSON.stringify([...identity.map(name => review[name]), review.generation, review.summary.reportId,
    review.version?.resultVersion, review.summary.restricted])
  return h('div', null,
    !review.summary.restricted && previous?.workItemId === review.workItemId && previous.ticketId === review.ticketId
      && (previous.reportId !== review.version?.reportId || previous.resultVersion !== review.version?.resultVersion
        || previous.directionVersion !== review.directionVersion)
      ? h('p', { role: 'alert' }, t('This result has changed. Review the current report and earlier versions.'), ' ',
        direction(previous.directionVersion), ' · ', previous.reportId, ' · ', h('code', null, previous.resultVersion), ' → ',
        direction(review.directionVersion), ' · ', review.version?.reportId ?? t('Awaiting report'), ' ',
        h('code', null, review.version?.resultVersion)) : null,
    h(ReviewBody, { ...actions, key, review, reading, onPreview }))
}
