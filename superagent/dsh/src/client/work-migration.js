import { createElement as h, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { Blockers, CopyFacts, Operations, Place, placeName, RecordFacts } from './work-migration-facts.js'
import { MenuSelect } from './menu-select.js'

const phases = {
  requested: 'Handoff requested', flushing: 'Flushing source Session', switching: 'Switching execution Environment',
  blocked: 'Handoff blocked', switched: 'Authority switched. Waiting for the target Worker.', started: 'Target Worker admitted',
  unconfirmed: 'Status unconfirmed', historical: 'Previous handoff',
}
const authority = { assigned: 'Current execution authority', stopped: 'Work stopped', ended: 'Execution ended',
  unconfirmed: 'Status unconfirmed' }
const commands = { prepare: 'work-handoff-prepare', verify: 'work-handoff-verify', handoff: 'work-handoff' }
const busyLabels = { prepare: 'Preparing handoff…', verify: 'Verifying handoff copy…', handoff: 'Handing off…',
  check: 'Checking device and jobs…' }
const refreshFailed = 'Check the device and jobs before retrying.'
const changed = 'The handoff changed. Review the latest details.'
const locationChanged = 'The device or directory changed. Choose the handoff target again.'
const confirmed = 'Command receipt found. Review the handoff status.'
const addressFields = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId']
const sameWork = (detail, other) => addressFields.every(key => detail[key] === other?.[key])
const locationKey = place => place && JSON.stringify([place.id, place.kind, place.locationKey, place.root, place.deviceId,
  place.deviceIncarnation, place.pairedAt, [...place.permissions].sort()])

// Persist only the versioned intent. Reopening a panel must never submit it automatically.
const pendingByWindow = new WeakMap()
function pendingCommand(key) {
  const saved = pendingByWindow.get(window)?.get(key)
  if (saved) return saved
  try {
    const previous = JSON.parse(window.sessionStorage.getItem(key))
    if (previous && Object.hasOwn(commands, previous.step) && typeof previous.id === 'string'
      && typeof previous.targetId === 'string' && typeof previous.expectedMigration === 'string'
      && typeof previous.generation === 'string') return previous
  } catch { /* Session storage is optional. */ }
}

function remember(key, command) {
  if (!pendingByWindow.has(window)) pendingByWindow.set(window, new Map())
  const pending = pendingByWindow.get(window)
  if (command) pending.set(key, command)
  else pending.delete(key)
  try {
    if (command) window.sessionStorage.setItem(key, JSON.stringify(command))
    else window.sessionStorage.removeItem(key)
  } catch { /* The in-memory copy also survives closing the panel. */ }
}

function checkLocation(environments, place, target = false) {
  if (!place || !Array.isArray(environments)) return refreshFailed
  const matches = environments.filter(item => item.id === place.id)
  const [actual] = matches
  if (matches.length !== 1 || actual.kind !== place.kind || !Array.isArray(actual.permissions)
    || ['root', 'deviceId', 'deviceIncarnation', 'pairedAt'].some(field => place[field] !== undefined && actual[field] !== place[field])
    || actual.permissions.length !== place.permissions.length
    || !place.permissions.every(permission => actual.permissions.includes(permission))) return locationChanged
  if (actual.online === false || place.kind === 'remote' && actual.online !== true) return 'Device offline'
  if (target && actual.eligible === false) return 'The target Environment is not eligible for this handoff.'
}

async function checkJobs(detail, call, signal, canCommand) {
  const address = Object.fromEntries(addressFields.map(field => [field, detail[field]]))
  if (!address.mainId || !address.workBriefId) return refreshFailed
  let view = await call('work-control-read', address, signal)
  signal.throwIfAborted()
  if (!sameWork(detail, view) || !Array.isArray(view.inFlight) || !view.revision || !view.permissions
    || view.generation !== detail.assignment?.generation || view.ticketVersion !== detail.directionVersion) return refreshFailed
  if (canCommand && view.permissions.reconcile && view.inFlight.some(item => item.kind === 'remote-job')) {
    const commandId = crypto.randomUUID()
    view = await call('work-control-command', { ...address, commandId, action: 'reconcile', expectedRevision: view.revision,
      expectedTicketVersion: view.ticketVersion, expectedGeneration: view.generation }, signal)
    signal.throwIfAborted()
    if (!sameWork(detail, view) || view.appliedCommandId !== commandId || !Array.isArray(view.inFlight)
      || view.generation !== detail.assignment?.generation || view.ticketVersion !== detail.directionVersion) return refreshFailed
  }
  if (view.inFlight.some(item => item.kind === 'remote-job')) return 'Confirm that all remote processes have stopped.'
  if (view.unknown) return 'Reconcile an external result before handing off.'
  if (view.inFlight.length) return refreshFailed
}

function checkDestination(environments, target, state) {
  const sourceIssue = checkLocation(environments, state.current)
  if (sourceIssue || !target) return sourceIssue
  const destination = state.targets.find(item => item.id === target.id)
  if (locationKey(target) !== locationKey(destination)) return locationChanged
  return checkLocation(environments, destination, true)
}

function useHandoff({ detail, call, refresh, revoke, identity, canCommand }) {
  const writable = detail.migration.writable && canCommand !== false
  const [busy, setBusy] = useState('')
  const [attempt, setAttempt] = useState(() => writable ? pendingCommand(identity) : undefined)
  const [issue, setIssue] = useState(attempt ? refreshFailed : '')
  const flight = useRef(null)
  useLayoutEffect(() => () => {
    flight.current?.abort()
    flight.current = null
  }, [])

  async function run(step, target) {
    if (flight.current || step !== 'check' && !writable) return
    const { instanceId, conversationId, workItemId, ticketId, assignment } = detail
    const check = step === 'check'
    const controller = new AbortController()
    const { signal } = controller
    flight.current = controller
    setBusy(step)
    setIssue('')
    let request = attempt
    let environments
    let failure
    try {
      if (check) {
        const options = await call('execution-options', { instanceId }, signal)
        if (signal.aborted) return
        environments = options?.environments
        const sourceIssue = checkLocation(environments, detail.migration.current)
        const jobIssue = await checkJobs(detail, call, signal, writable && !sourceIssue)
        failure = sourceIssue || jobIssue
      } else {
        if (request?.step !== step || request.targetId !== target.id || request.generation !== assignment.generation
          || request.expectedMigration !== target.expectedMigration) {
          request = { step, targetId: target.id, generation: assignment.generation,
            expectedMigration: target.expectedMigration, id: crypto.randomUUID() }
          remember(identity, request)
          setAttempt(request)
        }
        await call(commands[step], { instanceId, conversationId, workItemId, ticketId, commandId: request.id,
          expectedGeneration: assignment.generation, expectedMigration: target.expectedMigration,
          ...(step === 'verify' ? {} : { targetEnvironmentId: target.id }),
          ...(step === 'handoff' ? { reason: 'Hand off from Work details.' } : {}) }, signal)
      }
    } catch (error) {
      if (signal.aborted) return
      if (revoke?.(error)) {
        remember(identity, null)
        flight.current = null
        setIssue(refreshFailed)
        setBusy('')
        return
      }
      failure = error?.code === 'HANDOFF_STALE' ? changed : refreshFailed
    }
    if (signal.aborted) return
    try {
      // A lost receipt can follow a durable switch. Only a new detail read identifies the current owner.
      const latest = await refresh(request ? { migrationCommandId: request.id } : undefined)
      if (signal.aborted) return
      if (!latest?.migration || !sameWork(detail, latest)) {
        setIssue(refreshFailed)
        return
      }
      const state = latest.migration
      const applied = request && state.appliedCommandId === request.id
      const original = request && state.targets.find(item => item.id === request.targetId)
      const advanced = request && (latest.assignment?.generation !== request.generation
        || original?.expectedMigration !== request.expectedMigration)
      if (check && !failure && latest.assignment?.generation === assignment?.generation) {
        // A selection made after a disconnect cannot stand in for the pending command's destination.
        failure = checkDestination(environments, request && !advanced ? original : target, state)
      }
      const settled = check ? !failure && (applied || advanced) : !failure || applied
      if (request && settled) {
        remember(identity, null)
        setAttempt(undefined)
      }
      if (applied && settled && (check || failure)) setIssue(confirmed)
      else if (failure) setIssue(failure)
      else if (check && advanced) setIssue(changed)
    } catch (error) {
      if (!signal.aborted) {
        if (revoke?.(error)) remember(identity, null)
        setIssue(refreshFailed)
      }
    } finally {
      if (!signal.aborted) {
        flight.current = null
        setBusy('')
      }
    }
  }
  return { run, busy, issue, attempt, writable }
}

function HandoffActions({ target, current, busy, disabled, run, selectedCopy }) {
  const [confirmedVersion, setConfirmedVersion] = useState(null)
  const trigger = useRef(null)
  const cancel = useRef(null)
  const canSwitch = selectedCopy && target.canHandoff && !disabled
  const confirming = canSwitch && confirmedVersion === target.expectedMigration
  useLayoutEffect(() => {
    if (confirming) cancel.current.focus()
    else if (confirmedVersion) setConfirmedVersion(null)
  }, [confirming, confirmedVersion])
  function dismiss() {
    setConfirmedVersion(null)
    trigger.current.focus()
  }
  const button = (label, props) => h('button', { type: 'button', className: 'bt-soft', ...props }, t(label))
  return h('div', { className: 'bt-migration-actions', onKeyDown: event => {
    if (confirming && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    }
  } },
  button('Prepare handoff', { disabled: disabled || !target.canPrepare || confirming, onClick: () => run('prepare', target) }),
  selectedCopy ? button('Verify handoff copy', { disabled: disabled || !target.canVerify || confirming,
    onClick: () => run('verify', target) }) : null,
  selectedCopy ? button('Hand off work', { ref: trigger, disabled: !canSwitch, 'aria-expanded': confirming,
    onClick: () => setConfirmedVersion(target.expectedMigration) }) : null,
  confirming ? h('div', { role: 'group', className: 'bt-migration-confirm', 'aria-label': t('Confirm handoff') },
    h('strong', null, placeName(current), ' → ', placeName(target)),
    h('p', null, t('End the source assignment and continue this work on the target with the same history.')),
    button('Cancel', { ref: cancel, onClick: dismiss }),
    button('Confirm handoff', { disabled: !!busy, onClick: () => {
      setConfirmedVersion(null)
      void run('handoff', target)
    } })) : null)
}

function MigrationPanel(props) {
  const { detail, call, refresh } = props
  const { phase, current, record, copy, targets, operations, blockers } = detail.migration
  const { run, busy, issue, attempt, writable } = useHandoff(props)
  const savedTarget = copy?.current && locationKey(copy.source) === locationKey(current) && locationKey(copy.target)
  const [choice, setChoice] = useState(() => {
    const previous = attempt && targets.find(item => item.id === attempt.targetId && item.expectedMigration === attempt.expectedMigration)
    return locationKey(previous) ?? props.reading?.handoffTarget ?? savedTarget ?? null
  })
  const active = ['requested', 'flushing', 'switching'].includes(phase)
  const pending = active || phase === 'switched' || phase === 'unconfirmed'
  const transferred = record?.state === 'completed' && record.copyId === copy?.id
  const selected = active ? locationKey(record?.target) : choice ?? savedTarget
  const target = selected && targets.find(item => locationKey(item) === selected)
  const selectedCopy = !!target && selected === savedTarget
  const selectable = writable && !pending && detail.migration.authority === 'assigned'
  const needsCheck = !!issue && issue !== confirmed && (issue !== changed || !!attempt)
  const disabled = !!busy || needsCheck || !call || !refresh || !detail.assignment?.generation || !current
    || !target?.expectedMigration || !target.eligible || target.online === false || current?.online === false
    || !!operations.length || !!blockers.length
  const status = authority[detail.migration.authority] ?? 'Status unconfirmed'
  const issues = pending ? blockers.filter(code => code !== 'handoff-pending') : blockers
  return h('section', { className: 'bt-migration', 'aria-label': t('Execution Environment handoff'), 'aria-busy': !!busy },
    h('style', null, styles),
    h('div', { role: 'status' }, h('strong', null, t(status)),
      phases[phase] ? h('p', null, t(phases[phase])) : null,
      busy ? h('p', null, t(busyLabels[busy])) : null),
    current ? h(Place, { label: detail.migration.authority === 'assigned' ? 'Execution location' : 'Last assignment', place: current }) : null,
    !writable ? h('p', null, t('Read-only connection')) : null,
    selectable && targets.length ? h('label', null, t('Handoff target'),
      h(MenuSelect, { className: 'bt-select', label: t('Handoff target'), value: target?.id ?? '', disabled: !!busy,
        onChange: id => {
          const key = locationKey(targets.find(item => item.id === id)) ?? ''
          if (props.reading) props.reading.handoffTarget = key
          setChoice(key)
        },
        options: [{ value: '', label: t('Choose a handoff target') },
          ...targets.map(item => ({ value: item.id, label: placeName(item) }))] })) : null,
    selectable && !targets.length ? h('p', null, t('No other Environment is available for handoff.')) : null,
    selectable && selected && !target ? h('p', { role: 'status' }, t(locationChanged)) : null,
    selectable && target ? h(Place, { label: 'Target', place: target }) : null,
    selectable && target && !target.eligible && !target.missingPermissions?.length ? h(Blockers, { codes: ['target-ineligible'] }) : null,
    h(Operations, { items: operations }), h(Blockers, { codes: issues }),
    h(CopyFacts, { copy, selected: selectedCopy, transferred }),
    h(RecordFacts, { record, phase }),
    issue ? h('p', { role: needsCheck ? 'alert' : 'status' }, t(issue)) : null,
    call && refresh ? h('button', { type: 'button', className: 'bt-soft', disabled: !!busy,
      onClick: () => run('check', target) }, t('Check device and jobs')) : null,
    selectable && target ? h(HandoffActions, { key: selected, target, current, selectedCopy, disabled, busy, run }) : null)
}

export function WorkMigration(props) {
  const { ticketId, assignment, migration } = props.detail
  if (!ticketId) return null
  if (!Array.isArray(migration?.targets) || !Array.isArray(migration.operations) || !Array.isArray(migration.blockers)) {
    return h('div', null, h('p', null, t('Handoff details unavailable.')),
      props.refresh ? h('button', { type: 'button', className: 'bt-soft', onClick: async () => {
        try { await props.refresh() } catch (error) { props.revoke?.(error) }
      } }, t('Retry')) : null)
  }
  const identity = `ds-superagent:work-migration:${JSON.stringify([props.scope, ...addressFields.map(key => props.detail[key])])}`
  return h(MigrationPanel, { ...props, identity,
    key: JSON.stringify([identity, assignment?.generation, migration.writable, props.canCommand]) })
}

const styles = `
.bt-migration{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin:16px 0;padding:14px 0;border-block:1px solid var(--bt-line);font:400 13px/19px var(--bt-font);color:var(--bt-ink);overflow-wrap:anywhere}
.bt-migration h3,.bt-migration p,.bt-migration ul,.bt-migration ol{margin:0}
.bt-migration h3{font-size:14px;line-height:20px}
.bt-migration strong{font-weight:600}
.bt-migration [role=status] strong{color:var(--bt-accent-text)}
.bt-migration .bt-migration-place,.bt-migration label,.bt-migration-record,.bt-migration-copy{display:grid;grid-template-columns:minmax(0,1fr);gap:4px}
.bt-migration .bt-select{max-width:100%;min-width:0;width:100%;height:32px;text-overflow:ellipsis}
.bt-migration small,.bt-migration time{display:block;color:var(--bt-ink-2);font-size:12px;line-height:17px}
.bt-migration ul,.bt-migration ol{padding-inline-start:18px}
.bt-migration li{margin:4px 0}
.bt-migration .bt-migration-issues,.bt-migration [role=alert]{color:var(--bt-danger)}
.bt-migration details,.bt-migration summary{margin:0}
.bt-migration details[open] summary{margin-bottom:6px}
.bt-migration-actions,.bt-migration-confirm{display:flex;gap:6px;flex-wrap:wrap}
.bt-migration-confirm{padding:10px;border-radius:var(--bt-radius-card);background:var(--bt-sidebar);border:1px solid var(--bt-line)}
.bt-migration-confirm strong,.bt-migration-confirm p{flex-basis:100%}
.bt-migration button.bt-soft{justify-self:start;min-height:32px;height:auto;max-width:100%;white-space:normal}
.bt-migration :is(button,summary):focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:2px}
`
