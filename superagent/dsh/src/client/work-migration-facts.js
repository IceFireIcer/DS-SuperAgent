import { createElement as h } from 'react'
import { dateLocale, t } from './i18n.js'

const reasons = {
  'source-owner': 'Only the original requester can hand off this work.',
  'status-unknown': 'Check the device and jobs to confirm the current assignment.',
  'handoff-pending': 'The Host is reconciling the original execution before switching generations.',
  'target-ineligible': 'The target Environment is not eligible for this handoff.',
  'source-environment-changed': 'Check the original device pairing and directory permissions.',
  'target-environment-changed': 'The target Environment changed after the work copy was prepared.',
  'handoff-copy-missing': 'Prepare and verify a work copy before handing off.',
  'handoff-copy-not-verified': 'The work copy has not been verified.',
  'handoff-copy-stale': 'The work copy belongs to another execution generation or Environment.',
  'assignment-changed': 'The work Assignment changed during the handoff.',
  'source-changed': 'The source changed. Prepare a new copy.',
  'target-commit-mismatch': 'The target repository version differs from the source.',
  'target-missing-change': 'The target is missing a prepared work-copy file.',
  'target-file-conflict': 'A prepared work-copy file conflicts with the target.',
  'unknown-target-change': 'Review changes outside the file list on the target.',
  'ticket-ended': 'The work has ended.',
  'ticket-constrained': 'The work is stopped or waiting for a person.',
  'ticket-stopping': 'The work has an active stop request.',
  'waiting-human': 'Answer the current work question before handing off.',
  'unknown-effect': 'Reconcile an external result before handing off.',
  'handoff-superseded': 'The source Assignment was replaced before recovery.',
  'session-flush-failed': 'The source Session could not be flushed.',
  'handoff-recovery-failed': 'The interrupted handoff could not be reconciled.',
  'active-turn': 'Wait for the Worker turn to reach a safe boundary.',
  'active-job': 'Wait for the background job to settle.',
  'active-subagent': 'Wait for the child Agent to settle.',
  'active-preview': 'Close the retained preview before handing off.',
  'handoff-stale': 'The work generation changed during the handoff.',
  'handoff-revalidation-failed': 'The target or work copy could not be revalidated after flush.',
  'same-environment': 'Choose a different target Environment.',
  'no-assignment': 'The work has no active Assignment.',
  'assignment-not-running': 'The source Assignment is not running.',
  'ready-report': 'A verified result already ended this Assignment.',
  'setup-failed': 'The source workspace setup failed.',
  'target-setup-failed': 'Target setup failed. Check the device and directory permissions.',
  'processing-paused': 'Processing is paused, so a handoff cannot start.',
  'git-unavailable': 'Install Git on both devices and check the copy again.',
  'not-a-git-repository': 'Use Git repository roots on both devices.',
  'not-the-repository-root': 'Use Git repository roots on both devices.',
  'repository-has-no-commit': 'The repository needs a base commit.',
  'rename-not-supported': 'Resolve renamed files before preparing the copy.',
  'symbolic-link-not-supported': 'Resolve symbolic links before preparing the copy.',
  'work-copy-inspection-unavailable': 'The device cannot inspect the working copy.',
  'work-copy-inspection-failed': 'The work copy could not be inspected safely.',
  'work-copy-scan-budget': 'The work copy uses a format or size outside the safe handoff limits.',
  'work-copy-change-budget': 'The work copy uses a format or size outside the safe handoff limits.',
  'work-copy-patch-budget': 'The work copy uses a format or size outside the safe handoff limits.',
  WORK_COPY_UNSUPPORTED: 'The work copy uses a format or size outside the safe handoff limits.',
  WORK_COPY_GIT_FAILED: 'The work copy could not be inspected safely.',
  DEVICE_OFFLINE: 'Device offline', ENVIRONMENT_OFFLINE: 'Device offline',
  DEVICE_UNAVAILABLE: 'Device offline', ENVIRONMENT_CHANGED: 'Check the original device pairing and directory permissions.',
  DEVICE_REVOKING: 'Check the original device pairing and directory permissions.',
  DEVICE_REVOKED: 'Check the original device pairing and directory permissions.',
  ENVIRONMENT_DENIED: 'Check the original device pairing and directory permissions.',
  PERMISSION_DENIED: 'Check the original device pairing and directory permissions.',
}

const permissions = { read: 'Read access', write: 'Write access', search: 'Search access', command: 'Command access' }
const steps = {
  requested: 'Handoff requested', 'safe-boundary': 'Worker boundary', 'jobs-reconciled': 'Job reconciliation',
  'session-flushed': 'Source Session saved', 'target-revalidated': 'Target check', 'copy-verified': 'Copy verification',
  'source-ended': 'Source assignment ended', 'target-created': 'Target assignment created',
  completed: 'Execution authority switched', recovered: 'Recovery check',
  stopped: 'Work stopped',
}
const actions = { turn: 'active-turn', job: 'active-job', 'remote-job': 'active-job', subagent: 'active-subagent',
  preview: 'active-preview', effect: 'unknown-effect' }
const states = { starting: 'Starting', running: 'Running', cancelling: 'Cancelling…', unknown: 'Status unconfirmed' }

function when(at) {
  if (!Number.isFinite(at) || Math.abs(at) > 8.64e15) return null
  const date = new Date(at)
  return h('time', { dateTime: date.toISOString() }, date.toLocaleString(dateLocale()))
}

export function placeName(place) {
  if (!place) return t('Location unavailable')
  return [t(place.kind === 'remote' ? 'Remote' : 'Local'), place.label,
    place.deviceId !== place.label && place.deviceId, place.id, place.root,
    place.online === false && t('Device offline')].filter(Boolean).join(' · ')
}

function accessLabels(keys) {
  return keys.filter(key => Object.hasOwn(permissions, key)).map(key => t(permissions[key])).join(' · ')
}

export function Place({ label, place }) {
  return h('div', { className: 'bt-migration-place' }, h('strong', null, t(label)),
    h('span', { dir: 'auto' }, placeName(place)), place ? h('small', null, accessLabels(place.permissions)) : null,
    place?.deviceIncarnation ? h('small', null, t('Device incarnation'), ' · ', h('code', null, place.deviceIncarnation)) : null,
    Number.isSafeInteger(place?.pairedAt) ? h('small', null, t('Paired at'), ' ', when(place.pairedAt)) : null,
    place?.missingPermissions?.length ? h('p', { className: 'bt-migration-issues' },
      t('Required directory permissions'), ' · ', accessLabels(place.missingPermissions)) : null)
}

export function Blockers({ codes }) {
  if (!codes?.length) return null
  const messages = new Set(codes.map(code => Object.hasOwn(reasons, code) ? reasons[code] : 'This handoff step is blocked.'))
  return h('ul', { className: 'bt-migration-issues' }, [...messages].map(key => h('li', { key }, t(key))))
}

export function Operations({ items }) {
  if (!items.length) return h('p', null, t('No operations in progress.'))
  return h('div', null, h('strong', null, t('Operations in progress')),
    h('ul', null, items.map(({ id, kind, state }) => h('li', { key: `${kind}:${id}` },
      [kind === 'remote-job' && t('Remote'), id, t(states[state] ?? 'Status unconfirmed')].filter(Boolean).join(' · '),
      ' · ', t(kind === 'remote-job' && state === 'unknown' ? 'Confirm that all remote processes have stopped.' : reasons[actions[kind]])))))
}

export function CopyFacts({ copy, selected, transferred }) {
  if (!copy) return h('p', null, t('No work copy prepared.'))
  const verified = copy.status === 'verified' && Number.isFinite(copy.verifiedAt)
  const status = verified ? 'Handoff copy verified' : copy.status === 'prepared' ? 'Handoff prepared' : 'Handoff blocked'
  return h('div', { className: 'bt-migration-copy' },
    h('strong', null, t(status)),
    h('p', null, placeName(copy.source), ' → ', placeName(copy.target)),
    !copy.current && !transferred ? h(Blockers, { codes: ['handoff-copy-stale'] }) : null,
    h(Blockers, { codes: copy.blockers }),
    copy.current && selected && !verified && copy.status === 'prepared'
      ? h('p', null, t(copy.fileCount ? 'Synchronize the prepared changes to the target, then verify the copy.'
        : 'Verify the prepared work copy before handing off.')) : null,
    h('details', null, h('summary', null, t('Sync checklist'), ' · ', copy.fileCount, ' · ', copy.totalBytes, ' ', t('bytes')),
      h('p', null, t('Prepared at'), ' ', when(copy.preparedAt)),
      copy.verifiedAt !== undefined ? h('p', null, t('Last verified'), ' ', when(copy.verifiedAt)) : null,
      copy.baseCommit ? h('p', null, t('Base version'), ' · ', copy.branch, ' ', h('code', null, copy.baseCommit)) : null,
      copy.patch ? h('p', null, t('Patch digest'), ' · ', h('code', null, copy.patch)) : null,
      copy.files ? h('ul', { 'aria-label': t('Prepared work-copy files') }, copy.files.map(file =>
        h('li', { key: file.path }, h('code', { dir: 'auto' }, file.path), ' · ', t(file.state), ' · ', file.bytes, ' ', t('bytes'),
          file.executable ? ` · ${t('Executable')}` : null, h('small', null, file.sha256))))
        : h('p', null, t('Review the file list on the local Host.'))))
}

export function RecordFacts({ record, phase }) {
  if (!record) return null
  return h('div', { className: 'bt-migration-record' },
    h('p', null, t('Handoff record'), ' · ', when(record.requestedAt)),
    h('p', null, placeName(record.source), ' → ', placeName(record.target)),
    h(Blockers, { codes: record.blockers }),
    h('details', null, h('summary', null, t('Handoff steps')),
      h('ol', null, record.steps.map(({ name, state, at }, index) => h('li', { key: `${name}:${index}` },
        t(steps[name] ?? 'Handoff status'), state === 'blocked' ? ` · ${t('Handoff blocked')}` : '', ' ', when(at))),
      record.promptStartedAt !== undefined ? h('li', null, t('Target Worker admitted'), ' ', when(record.promptStartedAt)) : null),
      record.settledJobs !== undefined ? h('p', null, t('Reconciled jobs'), ' · ', record.settledJobs) : null,
      h('small', null, record.id, record.copyId && ` · ${record.copyId}`),
      h('small', null, t('Source'), ' · ', record.sourceAssignmentId, ' · ', record.sourceGeneration),
      record.targetAssignmentId ? h('small', null, t('Target'), ' · ', record.targetAssignmentId, ' · ', record.targetGeneration) : null,
      phase === 'unconfirmed' ? h('p', null, t('Check the device and jobs to confirm the current assignment.')) : null))
}
