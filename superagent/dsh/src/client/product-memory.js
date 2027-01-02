// Adapted from DS Bot 0.3.8 (Apache-2.0), ds-bot/src/client/memory-panel.js (see NOTICE).
import { createElement as h, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Card, Row } from './product-card.js'
import { DetailList, EmptyState, InlineNotice, StatusChip } from './product-settings-components.js'
import { CloseIcon } from './icons.js'
import { dateLocale, t } from './i18n.js'
import { redactObservationText } from './text.js'
import { useLinger } from './motion.js'
import { MemoryContextSettings } from './product-memory-context.js'
import { roleName } from './roles.js'
import { MenuSelect } from './menu-select.js'
import { useSettingsEdit, useSettingsForm } from './settings-edits.js'

function MemoryRetrieval() {
  return h('details', null, h('summary', null, t('Memory retrieval')),
    h('p', null, t('Main, work private, and explicitly shared memories have separate readers. Searching does not save new memory.')),
    h('p', null, t('Search runs locally on authorized memories and project information. The current agent decides what to use during its normal request. Retrieval needs no vector model or extra model call. Selected text uses part of the current context window.')))
}

const mainLabel = id => id && id !== 'main' ? `${roleName('main')} · ${id}` : roleName('main')
const scopeLabel = scope => scope.kind === 'main' ? mainLabel(scope.conversationId)
  : scope.kind === 'work' ? `${t('Work private')} · ${scope.workItemId}`
    : `${t('Explicitly shared')} · ${[scope.main ? roleName('main') : '', ...(scope.conversationIds ?? []).map(mainLabel), ...scope.workItemIds].filter(Boolean).join(', ') || t('No readers')}`

const sourceLabel = source => {
  if (!source) return t('Unknown original scope')
  if (source.role === 'user') return t('by you')
  if (source.role === 'main') return [mainLabel(source.conversationId), source.messageId].filter(Boolean).join(' · ')
  return `${roleName(source.role)} · ${source.workItemId ?? source.workBriefId}`
}

const dateLabel = value => new Date(value).toLocaleString(dateLocale())
const localDate = value => {
  if (value == null) return ''
  const date = new Date(value)
  return new Date(value - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

const confirmationLabel = entry => {
  if (entry.confirmation?.status === 'corrected') return t('Corrected')
  if (entry.confirmation?.status === 'verified') return t('Verified')
  return entry.confirmation ? t('Confirmed') : t('Saved memory')
}

function MemoryStatus({ entry }) {
  if (entry.validity === 'expired') return h(StatusChip, { tone: 'warn' }, t('Expired'))
  if (entry.validity === 'conflict') return h(StatusChip, { tone: 'danger' }, t('Conflict'))
  return h(StatusChip, null, confirmationLabel(entry))
}

function MemoryEvidence({ fact, instanceId, call, inactive }) {
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [instanceId, fact.id, fact.revision, inactive])
  const read = async () => {
    request.current?.abort()
    const controller = new window.AbortController()
    request.current = controller
    setResult(null); setBusy(true); setError('')
    try {
      const workspaceId = fact.workspaceId ?? fact.scope.workspaceId
      const detail = await call('project-index-read', { instanceId, id: fact.id, maxBytes: 4096,
        ...(workspaceId ? { workspaceId } : {}), ...(fact.scope.projectId ? { projectId: fact.scope.projectId } : {}) }, controller.signal)
      if (controller.signal.aborted) return
      if (detail.id !== fact.id || detail.revision !== fact.revision || detail.shared) throw new Error(t('Evidence changed or expired.'))
      setResult(detail)
    } catch (failure) { if (!controller.signal.aborted) setError(failure.message) }
    finally { if (!controller.signal.aborted) setBusy(false) }
  }
  return h('div', { className: 'bt-product-memory-evidence' },
    h('p', null, [fact.scope.projectId ?? fact.scope.workspaceId, fact.id, `v${fact.revision}`].filter(Boolean).join(' · ')),
    inactive ? null : h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
      onClick: () => void read() }, t('View evidence')),
    error ? h(InlineNotice, { tone: 'warn' }, error) : null,
    result && !inactive ? h('pre', { tabIndex: 0 }, [result.text, result.evidence?.summary, result.evidence?.evidence,
      result.source?.workItemId, result.source?.reportId].filter(Boolean).join('\n')) : null)
}

const originalScopeLabel = scope => {
  const kind = scope.kind === 'main' ? roleName('main')
    : scope.kind === 'work' ? t('Work private')
      : scope.kind === 'shared' ? t('Explicitly shared') : t('Unknown original scope')
  return [kind, scope.role ? roleName(scope.role) : '', scope.work, scope.label, ...(scope.sharedWith ?? [])].filter(Boolean).join(' · ')
}

const importStatusLabel = status => t(status === 'ready' ? 'Ready to import'
  : status === 'partial' ? 'Partially imported'
    : status === 'completed' ? 'Import completed'
      : status === 'cancelled' ? 'Import cancelled'
        : status === 'rejected' ? 'Import item rejected'
          : status === 'imported' ? 'Import item completed'
            : status === 'conflict' ? 'Import conflict' : status)

const fileBase64 = async file => {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return window.btoa(binary)
}

const importable = item => item.status === 'ready' || item.status === 'conflict' && item.reason !== 'SOURCE_CONTENT_CONFLICT'
const emptyChoice = () => ({ checked: false, kind: '', workId: '', conversationId: 'main',
  readers: { main: false, conversationIds: [], workItemIds: [] } })

function ProductMemoryEntryRow({ entry, remove, open, disabled, active, launcher }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!confirming) return undefined
    const timer = setTimeout(() => setConfirming(false), 3000)
    return () => clearTimeout(timer)
  }, [confirming])
  const meta = [scopeLabel(entry.scope), entry.provenance?.originalOwner ?? sourceLabel(entry.confirmation?.source),
    entry.updatedAt != null && dateLabel(entry.updatedAt), entry.expiresAt != null && `${t('Expires')} ${dateLabel(entry.expiresAt)}`]
    .filter(Boolean).join(' · ')
  const click = async () => {
    if (!confirming) { setConfirming(true); return }
    setBusy(true)
    if (!await remove(entry)) { setBusy(false); setConfirming(false) }
  }
  return h('li', { className: 'bt-product-memory-entry', 'data-busy': busy || undefined },
    h('div', null, meta ? h('span', { className: 'bt-product-memory-entry-meta' }, meta) : null,
      h('span', { className: 'bt-product-memory-entry-text' }, redactObservationText(entry.text ?? ''))),
    h(MemoryStatus, { entry }),
    h('button', { type: 'button', className: 'bt-soft', disabled, 'aria-expanded': active,
      ref: active ? launcher : null, onClick: () => open(entry) }, t('View full detail')),
    h('button', { type: 'button', className: 'bt-soft', disabled: disabled || busy, onClick: () => void click() },
      confirming ? t('Click again to remove') : t('Remove from memory')))
}

function ProductMemoryProposalCard({ proposal, onAnswer, instanceId, call, disabled }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const titleId = useId()
  const answer = async approve => {
    setBusy(true); setError('')
    try { await onAnswer(proposal, approve) }
    catch (failure) { setError(failure?.message ?? String(failure)) }
    finally { setBusy(false) }
  }
  return h('section', { className: 'bt-product-memory-proposal', 'aria-labelledby': titleId, 'aria-busy': busy },
    h('h4', { id: titleId }, t('Learning proposal')),
    h('p', null, [t('Pending'), sourceLabel(proposal.source), dateLabel(proposal.createdAt)].join(' · ')),
    h('p', null, [scopeLabel(proposal.scope), redactObservationText(proposal.reason ?? '')].filter(Boolean).join(' · ')),
    h('pre', { tabIndex: 0 }, redactObservationText(proposal.text ?? '')),
    proposal.conflict ? h(InlineNotice, { tone: 'warn' }, t('This proposal differs from its source.')) : null,
    proposal.fact ? h(MemoryEvidence, { key: `${proposal.fact.id}-${proposal.fact.revision}`, fact: proposal.fact, instanceId, call }) : null,
    h('p', null, `${t('Expires')} ${dateLabel(Math.min(proposal.expiresAt, proposal.fact?.expiresAt ?? Infinity))}`),
    error ? h('p', { className: 'bt-product-memory-error', role: 'alert' }, error) : null,
    h('div', { className: 'bt-product-memory-form' },
      h('button', { type: 'button', className: 'bt-soft', disabled: disabled || busy, onClick: () => void answer(false) }, t('Decline')),
      h('button', { type: 'button', className: 'bt-soft', disabled: disabled || busy, onClick: () => void answer(true) }, t('Approve'))))
}

const readersFor = scope => ({
  main: scope.kind === 'main' ? !scope.conversationId || scope.conversationId === 'main' : !!scope.main,
  conversationIds: scope.kind === 'main' && scope.conversationId && scope.conversationId !== 'main'
    ? [scope.conversationId] : scope.conversationIds ?? [],
  workItemIds: scope.kind === 'work' ? [scope.workItemId] : scope.workItemIds ?? [],
})
const hasReaders = readers => readers.main || readers.conversationIds.length > 0 || readers.workItemIds.length > 0
const mainScope = id => id && id !== 'main' ? { kind: 'main', conversationId: id } : { kind: 'main' }
const describe = (title, id) => title && title !== id ? `${title} · ${id}` : id

function ConversationChoice({ conversations, value, onChange, label, disabled }) {
  const others = conversations.filter(item => item.conversationId !== 'main')
  if (!others.length && value === 'main') return null
  const options = [{ value: 'main', label: roleName('main') }]
  if (value !== 'main' && !others.some(item => item.conversationId === value)) options.push({ value, label: value })
  for (const item of others) options.push({ value: item.conversationId, label: describe(item.title, item.conversationId) })
  return h('label', null, t('Main conversation'), h(MenuSelect, { value, label, disabled, onChange, options }))
}

function WorkChoice({ workItems, value, label = t('Work'), onChange, disabled }) {
  return h(MenuSelect, { label, disabled, onChange, value: workItems.some(work => work.id === value) ? value : '',
    options: [{ value: '', label: t('Choose work') }, ...workItems.map(work => ({ value: work.id, label: describe(work.goal, work.id) }))] })
}

function MemoryReaders({ value, onChange, workItems, conversations, disabled, sourceId, original }) {
  const toggle = (field, id) => {
    const selected = value[field]
    onChange({ ...value, [field]: selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id] })
  }
  const labels = new Map(conversations.filter(item => item.conversationId !== 'main').map(item => [item.conversationId, item.title]))
  const goals = new Map(workItems.map(item => [item.id, item.goal]))
  for (const id of [...(original?.conversationIds ?? []), ...value.conversationIds]) if (!labels.has(id)) labels.set(id, id)
  for (const id of [...(original?.workItemIds ?? []), ...value.workItemIds]) if (!goals.has(id)) goals.set(id, id)
  return h('fieldset', { className: 'bt-product-memory-import-sharing', disabled },
    h('legend', null, t('Choose shared recipients')),
    h('label', null, h('input', { type: 'checkbox', checked: value.main, 'aria-label': sourceId && `${t('Share with Main')} ${sourceId}`,
      onChange: event => onChange({ ...value, main: event.target.checked }) }), roleName('main')),
    [...labels].map(([id, title]) => h('label', { key: `main-${id}` }, h('input', { type: 'checkbox',
      checked: value.conversationIds.includes(id), onChange: () => toggle('conversationIds', id) }), mainLabel(describe(title, id)))),
    [...goals].map(([id, goal]) => h('label', { key: `work-${id}` }, h('input', { type: 'checkbox',
      'aria-label': sourceId && `${t('Share with work')} ${id} ${sourceId}`,
      checked: value.workItemIds.includes(id), onChange: () => toggle('workItemIds', id) }), describe(goal, id))))
}

function MemoryDetail({ entry, call, instanceId, workItems, conversations, busy, change, conflict, onEditing }) {
  const [readers, setReaders] = useState(() => readersFor(entry.scope))
  const [editing, setEditing] = useState(!!conflict)
  const [text, setText] = useState(conflict?.text ?? entry.text)
  const [reason, setReason] = useState(conflict?.reason ?? '')
  const initialExpiry = entry.validity === 'expired' ? '' : localDate(entry.expiresAt)
  const [expires, setExpires] = useState(conflict?.expires ?? initialExpiry)
  const inactive = entry.validity === 'expired' || entry.validity === 'conflict'
  const shared = entry.scope.kind === 'shared' && hasReaders(readersFor(entry.scope))
  const confirmation = entry.confirmation
  const evidence = entry.fact ?? entry.originalFact
  const dirty = editing && (text !== entry.text || reason.trim() !== '' || expires !== initialExpiry)
  const sharingDirty = !editing && JSON.stringify(readers) !== JSON.stringify(readersFor(entry.scope))
  const canCorrect = !!text.trim() && (text.trim() !== entry.text || !inactive && expires !== initialExpiry)
  const correctButton = useRef(null)
  const sharing = useRef(null)
  const cancel = () => {
    setEditing(false); setText(entry.text); setReason(''); setExpires(initialExpiry)
  }
  const wasEditing = useRef(false)
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) correctButton.current?.focus()
    wasEditing.current = editing
  }, [editing])
  const correct = event => {
    event?.preventDefault()
    if (busy || !canCorrect) return false
    const expiresAt = expires ? new Date(expires).getTime() : null
    return change('memory-correct', { text: text.trim(), ...(reason.trim() ? { reason: reason.trim() } : {}),
      ...(expires !== localDate(entry.expiresAt) ? { expiresAt } : {}) }, 'Memory corrected.', { text, reason, expires })
  }
  useSettingsEdit({ dirty, saving: () => busy, save: correct })
  const share = () => !busy && hasReaders(readers) && change('memory-share', readers, 'Memory sharing updated.')
  const cancelSharing = () => setReaders(readersFor(entry.scope))
  useSettingsEdit({ dirty: sharingDirty, saving: () => busy, save: share })
  useLayoutEffect(() => {
    onEditing(dirty || sharingDirty)
    return () => onEditing(false)
  }, [dirty, sharingDirty, onEditing])
  return h('div', null,
    h(DetailList, { items: [
      { label: t('Owner'), value: entry.ownerScope ? scopeLabel(entry.ownerScope)
        : entry.scope.kind === 'shared' ? t('No private owner recorded') : scopeLabel(entry.scope) },
      { label: t('Current readers'), value: scopeLabel(entry.scope) },
      { label: t('Source'), value: sourceLabel(confirmation?.source) },
      { label: t('Created'), value: dateLabel(entry.createdAt) },
      { label: t('Updated'), value: `${dateLabel(entry.updatedAt)} · v${entry.revision}` },
      { label: t('Expires'), value: entry.expiresAt == null ? t('No expiration') : dateLabel(entry.expiresAt) },
      ...(confirmation ? [{ label: confirmationLabel(entry), value: dateLabel(confirmation.confirmedAt) }] : []),
      ...(confirmation?.proposalId ? [{ label: t('Learning proposal'), value: confirmation.proposalId }] : []),
      ...(confirmation?.reason ? [{ label: t('Reason'), value: confirmation.reason }] : []),
    ] }),
    entry.provenance ? h('p', null, `${t('Imported from')} ${entry.provenance.originalOwner} · ${originalScopeLabel(entry.provenance.originalScope)}`) : null,
    inactive ? h(InlineNotice, { tone: 'warn' }, t('Evidence changed or expired.')) : null,
    evidence ? h(MemoryEvidence, { fact: evidence, inactive, instanceId, call }) : null,
    editing ? h('form', { className: 'bt-product-memory-form', onSubmit: correct, onKeyDown: event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
      event.preventDefault(); event.stopPropagation()
      if (!busy) cancel()
    } },
      conflict ? h(InlineNotice, { tone: 'warn' }, t('The saved memory changed. Compare the latest text above with your correction before saving again.')) : null,
      shared ? h(InlineNotice, { tone: 'warn' }, t('Correcting this memory revokes sharing.')) : null,
      h('label', { className: 'bt-memory-multiline' }, t('Corrected memory'),
        h('textarea', { value: text, maxLength: 4096, autoFocus: true, disabled: busy, 'aria-label': t('Corrected memory'),
          onChange: event => setText(event.target.value) })),
      h('label', { className: 'bt-memory-multiline' }, t('Correction reason'),
        h('textarea', { value: reason, maxLength: 512, disabled: busy, 'aria-label': t('Correction reason'),
          onChange: event => setReason(event.target.value) })),
      h('label', null, t('Expires'), h('input', { type: 'datetime-local', disabled: busy, value: expires,
        onChange: event => setExpires(event.target.value) })),
      h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: cancel }, t('Cancel')),
      h('button', { type: 'submit', className: 'bt-soft', disabled: busy || !canCorrect }, t('Save changes')))
      : h('div', { className: 'bt-product-memory-form' },
        h('button', { type: 'button', className: 'bt-soft', ref: correctButton, disabled: busy || sharingDirty,
          onClick: () => setEditing(true) }, t('Correct memory')),
        entry.canUndo ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
          onClick: () => change('memory-undo', {}, 'Correction undone.') }, t('Undo correction')) : null),
    !editing ? h('div', { ref: sharing, onKeyDown: event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || !sharingDirty) return
      event.preventDefault(); event.stopPropagation()
      if (!busy) cancelSharing()
    } },
    !inactive ? h(MemoryReaders, { value: readers, original: readersFor(entry.scope), onChange: setReaders,
      workItems, conversations, disabled: busy }) : null,
    h('div', { className: 'bt-product-memory-form' },
      !inactive ? h('button', { type: 'button', className: 'bt-soft', disabled: busy || !hasReaders(readers),
        onClick: share }, t('Update sharing')) : null,
      sharingDirty ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
        onClick: () => { cancelSharing(); sharing.current?.querySelector('input')?.focus() } }, t('Cancel')) : null,
      shared ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
        onClick: () => change('memory-share', { main: false, workItemIds: [], conversationIds: [] }, 'Sharing revoked.') }, t('Revoke sharing')) : null)) : null)
}

function MemorySideQuery({ instanceId, workItems, conversations, initialConversation, call }) {
  const [reader, setReader] = useState('main')
  const [conversationId, setConversationId] = useState(initialConversation)
  const [workItemId, setWorkItemId] = useState('')
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState(null)
  const [detail, setDetail] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(null)
  const target = reader === 'main' ? mainScope(conversationId) : { kind: 'work', workItemId }

  useLayoutEffect(() => () => pending.current?.abort(), [instanceId])
  const clear = () => {
    pending.current?.abort()
    setMatches(null); setDetail(null); setBusy(false); setError('')
  }
  const run = async (operation, receive) => {
    pending.current?.abort()
    const controller = new window.AbortController()
    pending.current = controller
    setBusy(true); setError('')
    try {
      const value = await operation(controller.signal)
      if (!controller.signal.aborted) receive(value)
    } catch (failure) {
      if (!controller.signal.aborted) { clear(); setError(failure.message) }
    } finally {
      if (!controller.signal.aborted) { pending.current = null; setBusy(false) }
    }
  }
  const search = event => {
    event.preventDefault()
    if (busy || !query.trim() || reader === 'work' && !workItemId) return
    setMatches(null); setDetail(null)
    void run(signal => call('memory-side-query', { instanceId, target, query: query.trim() }, signal), setMatches)
  }
  const open = (id, previous) => {
    if (busy) return
    if (!previous) setDetail(null)
    void run(signal => call('memory-side-read', { instanceId, target, id, maxBytes: 4096,
      ...(previous ? { after: previous.pagination.cursor } : {}) }, signal), next => {
      if (next.id !== id || previous && next.revision !== previous.revision) throw new Error(t('Evidence changed or expired.'))
      setDetail(previous ? { ...next, text: previous.text + next.text } : next)
    })
  }

  const detailScope = detail && matches?.find(match => match.id === detail.id)?.scope
  return h(Card, { title: t('Side query') },
    h('form', { className: 'bt-product-memory-form', onSubmit: search },
      h(MenuSelect, { value: reader, label: t('Reader'), onChange: next => { setReader(next); clear() },
        options: [{ value: 'main', label: roleName('main') }, { value: 'work', label: t('Work') }] }),
      reader === 'main' ? h(ConversationChoice, { conversations, value: conversationId, label: t('Main conversation'),
        onChange: id => { setConversationId(id); clear() } }) : null,
      reader === 'work' ? h(WorkChoice, { workItems, value: workItemId,
        onChange: id => { setWorkItemId(id); clear() } }) : null,
      h('input', { type: 'search', value: query, maxLength: 256, 'aria-label': t('Side query'),
        placeholder: t('Ask about saved memory'), onChange: event => { setQuery(event.target.value); clear() } }),
      h('button', { type: 'submit', className: 'bt-soft', disabled: busy || !query.trim() || reader === 'work' && !workItemId }, t('Search'))),
    busy ? h('p', { role: 'status' }, t('Loading…')) : null,
    error ? h(InlineNotice, { tone: 'danger' }, error) : null,
    matches?.length ? h('ul', { className: 'bt-mem-list' }, matches.map(match => h('li', { key: match.id, className: 'bt-mem-entry' },
      h('span', { className: 'bt-mem-entry-copy' }, h('span', { className: 'bt-mem-entry-text' }, redactObservationText(match.snippet ?? ''))),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: () => open(match.id) }, t('View full detail')))))
      : matches && !error ? h(EmptyState, { title: t('No matching memories.') }) : null,
    detailScope ? h('section', { className: 'bt-product-memory-detail', 'aria-label': t('Full detail') },
      h('strong', null, scopeLabel(detailScope)),
      h('pre', { tabIndex: 0 }, detail.text),
      detail.pagination.truncated ? h('button', { type: 'button', className: 'bt-soft', disabled: busy,
        onClick: () => open(detail.id, detail) }, t('Load more detail')) : null) : null)
}

function MemoryDialog({ open, onClose, ...query }) {
  const [kept, leaving] = useLinger(open, 160)
  const title = useId()
  const dialog = useRef(null)
  useEffect(() => {
    if (!kept) return
    const node = dialog.current
    const trigger = node.ownerDocument.activeElement
    node.showModal()
    return () => {
      if (node.open) node.close()
      if (trigger?.isConnected) trigger.focus()
    }
  }, [kept])
  if (!kept) return null
  return h('dialog', { ref: dialog, className: 'bt-mem bt-product-memory-dialog', 'aria-labelledby': title,
    'data-leaving': leaving || undefined, onCancel: event => { event.preventDefault(); onClose() },
    onKeyDown: event => { if (event.key === 'Escape' || event.key === 'Tab') event.stopPropagation() } },
  h('header', { className: 'bt-mem-head' }, h('h2', { id: title }, t('Memory')),
    h('span', { className: 'bt-mem-head-gap' }), h('button', { className: 'bt-icon-btn', type: 'button',
      'aria-label': t('Close memory dialog'), onClick: onClose }, h(CloseIcon))),
  h('div', { className: 'bt-mem-body bt-product-memory' }, !leaving ? h(MemorySideQuery, query) : null))
}

export function ProductMemorySettings(props) {
  const { binding, scope, readOnly } = props
  const conversationId = props.conversationId ?? binding?.conversationId ?? 'main'
  if (!binding?.instanceId || binding.conversationId && binding.conversationId !== conversationId
    || readOnly && !props.conversationId && !binding.conversationId) {
    return h('div', { className: 'bt-ps-content bt-product-memory' },
      h(InlineNotice, null, t('Read-only')),
      h(MemoryRetrieval))
  }
  const key = JSON.stringify([scope, binding.instanceId, binding.actorId, binding.mainId, conversationId, Boolean(readOnly)])
  return h(MemoryAccess, { ...props, key, initialConversation: conversationId })
}

const denied = ['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED',
  'MEMORY_DENIED', 'HTTP_401', 'HTTP_403']
const uncertain = ['NETWORK', 'PRODUCT_UNAVAILABLE', 'COMMIT_UNKNOWN', 'HTTP_502', 'HTTP_503', 'HTTP_504']

function MemoryAccess({ call, onRevoked, ...props }) {
  const [revoked, setRevoked] = useState(false)
  const session = useRef(null)
  const revoke = useRef(onRevoked)
  useLayoutEffect(() => { revoke.current = onRevoked }, [onRevoked])
  useLayoutEffect(() => {
    const controller = new window.AbortController()
    session.current = controller
    return () => controller.abort()
  }, [revoked])
  const request = useCallback(async (endpoint, payload, signal) => {
    const controller = session.current
    const active = signal ? window.AbortSignal.any([controller.signal, signal]) : controller.signal
    active.throwIfAborted()
    try {
      const value = await call(endpoint, payload, active)
      active.throwIfAborted()
      if (value?.instanceId && value.instanceId !== props.binding.instanceId) {
        throw Object.assign(new Error(), { code: 'INSTANCE_NOT_AUTHORIZED' })
      }
      return value
    } catch (error) {
      active.throwIfAborted()
      if (denied.includes(error?.code)) {
        controller.abort()
        setRevoked(true)
        if (error.code !== 'MEMORY_DENIED') revoke.current?.(error)
      }
      const message = redactObservationText(error?.message || t('Could not finish the request. Check the Host connection and try again.'))
      throw Object.assign(new Error(message), { code: error?.code })
    }
  }, [call, props.binding.instanceId])
  if (revoked) return h(InlineNotice, { tone: 'warn', action: h('button', { type: 'button', className: 'bt-soft',
    onClick: () => setRevoked(false) }, t('Retry')) }, t('Memory access changed. Reload to check your current permissions.'))
  if (props.readOnly) return h('div', { className: 'bt-ps-content bt-product-memory' },
    h(InlineNotice, null, t('Manage saved memories in the authorized local window.')),
    h(MemoryRetrieval),
    h(MemoryContextSettings, { key: props.binding.generation, instanceId: props.binding.instanceId,
      conversationId: props.initialConversation, generation: props.binding.generation, call: request }))
  return h(MemorySettings, { ...props, call: request })
}

function MemorySettings({ binding, initialConversation, works = [], conversations = [], call }) {
  const instanceId = binding.instanceId
  const workItems = works.filter(work => work.brief?.workItemId && work.receipt?.status === 'accepted')
    .map(work => ({ id: work.brief.workItemId, goal: work.brief.goal }))
  const [items, setItems] = useState(null)
  const [proposals, setProposals] = useState(null)
  const [cursor, setCursor] = useState(null)
  const [query, setQuery] = useState('')
  const [text, setText] = useState('')
  const [expires, setExpires] = useState('')
  const [kind, setKind] = useState('main')
  const [conversationId, setConversationId] = useState(initialConversation)
  const [workId, setWorkId] = useState('')
  const [accessWorkId, setAccessWorkId] = useState('')
  const [readers, setReaders] = useState(() => readersFor(mainScope(initialConversation)))
  const [selected, setSelected] = useState(null)
  const [full, setFull] = useState(null)
  const [access, setAccess] = useState(null)
  const [accessRefresh, setAccessRefresh] = useState(0)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [conflict, setConflict] = useState(null)
  const [searching, setSearching] = useState(false)
  const [importBatch, setImportBatch] = useState(null)
  const [importBatches, setImportBatches] = useState(null)
  const [savedImportId, setSavedImportId] = useState('')
  const [importChoices, setImportChoices] = useState({})
  const [importBusy, setImportBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [readFailed, setReadFailed] = useState([])
  const pending = useRef(new Map())
  const listRequest = useRef(0)
  const detailRequest = useRef(0)
  const activeQuery = useRef('')
  const live = useRef(false)
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  // A lost reply may follow a committed write. Only the same intent may replay its command receipt.
  const command = async (endpoint, fields) => {
    const key = JSON.stringify(fields)
    const prior = pending.current.get(endpoint)
    const commandId = prior?.key === key ? prior.commandId : crypto.randomUUID()
    pending.current.set(endpoint, { key, commandId })
    try {
      const result = await call(endpoint, { instanceId, commandId, ...fields })
      pending.current.delete(endpoint)
      return result
    } catch (failure) {
      if (!uncertain.includes(failure.code)) pending.current.delete(endpoint)
      throw failure
    }
  }

  const reload = async (search = activeQuery.current, reopenId, draft) => {
    const request = ++listRequest.current
    const detail = ++detailRequest.current
    setSelected(null); setFull(null); setConflict(null)
    setSearching(true); setItems(null); setCursor(null)
    activeQuery.current = search
    const [page, pendingProposals, savedImports] = await Promise.allSettled([
      call('memory-list', { instanceId, limit: 50, ...(search ? { query: search } : {}) }),
      call('memory-proposals', { instanceId }),
      call('memory-import-list', { instanceId, limit: 20 }),
    ])
    if (request !== listRequest.current) return
    setSearching(false)
    setItems(page.value?.items ?? null); setCursor(page.value?.cursor ?? null)
    setProposals(pendingProposals.value ?? null); setImportBatches(savedImports.value?.items ?? null)
    setReadFailed([page.status === 'rejected' && 'Saved memory', pendingProposals.status === 'rejected' && 'Learning proposals',
      savedImports.status === 'rejected' && 'Saved memory imports'].filter(Boolean))
    if (reopenId && detail === detailRequest.current) await open({ id: reopenId }, draft)
  }
  useEffect(() => {
    void reload().catch(failure => setError(failure.message))
    return () => { listRequest.current++; detailRequest.current++ }
  }, [instanceId, call])
  useEffect(() => {
    let live = true
    setAccess(null)
    if (accessWorkId) void call('memory-access-read', { instanceId, workItemId: accessWorkId })
      .then(value => { if (live) setAccess(value) }, failure => { if (live) setError(failure.message) })
    return () => { live = false }
  }, [instanceId, accessWorkId, accessRefresh, call])
  const availableWorkIds = JSON.stringify(workItems.map(work => work.id).sort())
  useEffect(() => {
    if (accessWorkId && !workItems.some(work => work.id === accessWorkId)) {
      setAccess(null)
      setAccessWorkId('')
    }
  }, [availableWorkIds, accessWorkId])

  const run = async (action, success, reopenId, draft) => {
    if (busy || importBusy) return false
    setBusy(true); setError(''); setNotice('')
    try {
      const message = await action()
      await reload(activeQuery.current, reopenId)
      setNotice(t(message ?? success))
      return true
    } catch (failure) {
      if (failure.code === 'MEMORY_STALE') {
        setAccessRefresh(value => value + 1)
        await reload(activeQuery.current, reopenId, draft)
      } else if (uncertain.includes(failure.code)) {
        setAccessRefresh(value => value + 1)
        await reload(activeQuery.current, reopenId, draft)
      } else if (failure.code === 'NOT_FOUND') {
        clearImport()
        await reload()
      }
      setError(failure.message)
      return false
    }
    finally { setBusy(false) }
  }
  const scope = () => kind === 'main' ? mainScope(conversationId)
    : kind === 'work' ? { kind: 'work', workItemId: workId }
      : { kind: 'shared', ...readers }
  const canSave = text.trim() && (kind !== 'work' || workItems.some(work => work.id === workId))
    && (kind !== 'shared' || hasReaders(readers))
  const save = () => {
    const input = { scope: scope(), text: text.trim(), ...(expires ? { expiresAt: new Date(expires).getTime() } : {}) }
    return run(async () => {
      const result = await command('memory-save', input)
      if (result.status !== 'saved') throw new Error(t('Memory was already forgotten.'))
      setText(''); setExpires('')
    }, 'Memory saved.')
  }
  const memoryForm = useSettingsForm({ submit: save, busy: busy || importBusy, valid: canSave })
  const detailPanel = useRef(null)
  const detailLauncher = useRef(null)
  const searchField = useRef(null)
  useLayoutEffect(() => {
    if (selected && !conflict) detailPanel.current?.focus()
  }, [selected?.id])
  const closeDetail = () => {
    detailRequest.current++
    setFull(null); setSelected(null); setConflict(null)
    const target = detailLauncher.current ?? searchField.current
    target?.focus()
  }
  const open = async (entry, draft) => {
    const request = ++detailRequest.current
    setError(''); setFull(null); setSelected(entry); setConflict(draft ?? null)
    try {
      const detail = await call('memory-read', { instanceId, id: entry.id, maxBytes: 4096 })
      if (request !== detailRequest.current) return
      if (detail.id !== entry.id) throw new Error(t('Evidence changed or expired.'))
      setFull(detail); setSelected(detail)
    } catch (failure) { if (request === detailRequest.current) { setError(failure.message); setSelected(null) } }
  }
  const moreText = async () => {
    if (!full?.pagination.cursor || !selected) return
    const request = ++detailRequest.current
    try {
      const next = await call('memory-read', { instanceId, id: selected.id, after: full.pagination.cursor, maxBytes: 4096 })
      if (request !== detailRequest.current) return
      if (next.id !== selected.id || next.revision !== full.revision) throw new Error(t('Evidence changed or expired.'))
      setFull({ ...next, text: full.text + next.text })
    } catch (failure) { if (request === detailRequest.current) { setError(failure.message); setFull(null); setSelected(null) } }
  }
  const clearImport = () => {
    pending.current.delete('memory-import-preview')
    setImportBatch(null); setImportChoices({}); setSavedImportId('')
  }
  const remove = entry => run(async () => {
    await command('memory-forget', { id: entry.id, expectedRevision: entry.revision })
    clearImport()
  }, 'Memory forgotten.')
  const change = (endpoint, fields, success, draft) => {
    if (!full) return false
    return run(async () => {
      const result = await command(endpoint, { id: full.id, expectedRevision: full.revision, ...fields })
      if (result.status === 'forgotten') throw new Error(t('Memory was already forgotten.'))
      if (full.provenance || endpoint === 'memory-share' || endpoint === 'memory-correct') clearImport()
    }, success, full.id, draft)
  }
  const toggleAccess = () => {
    if (!accessWorkId || !access || busy) return
    void run(async () => {
      const result = await command('memory-grant', { workItemId: accessWorkId,
        expectedRevision: access.revision, enabled: !access.enabled })
      setAccess(result)
      if (!result.enabled) clearImport()
      return result.enabled ? 'Work memory access granted.' : 'Work memory access revoked.'
    })
  }
  const decide = (proposal, approve) => run(async () => {
    const result = await command('memory-decide', { proposalId: proposal.id, approve })
    return result.status === 'stale' ? 'Learning proposal expired or lost authorization.'
      : result.status === 'approved' ? 'Learning approved and saved.' : 'Learning declined.'
  })
  const search = event => {
    event.preventDefault()
    if (editing) return
    setNotice(''); setError('')
    void reload(query.trim())
  }
  const loadMore = async () => {
    if (!cursor || searching) return
    setSearching(true)
    const search = activeQuery.current
    const request = ++listRequest.current
    try {
      const page = await call('memory-list', { instanceId, limit: 50, after: cursor, ...(search ? { query: search } : {}) })
      if (request === listRequest.current) {
        setItems(current => [...new Map([...current, ...page.items].map(item => [item.id, item])).values()])
        setCursor(page.cursor ?? null)
      }
    } catch (failure) { if (request === listRequest.current) setError(failure.message) }
    finally { if (request === listRequest.current) setSearching(false) }
  }
  const acceptImportBatch = (batch, expectedId) => {
    if (batch?.targetInstanceId !== instanceId || !batch.id || expectedId && batch.id !== expectedId || !Array.isArray(batch.items)) {
      clearImport()
      throw new Error(t('This import belongs to a different target. Reload the preview.'))
    }
    setImportBatch(batch)
    setSavedImportId(batch.id)
    setImportBatches(current => [{ id: batch.id, sourceName: batch.sourceName, status: batch.status },
      ...(current ?? []).filter(item => item.id !== batch.id)].slice(0, 20))
    setImportChoices(Object.fromEntries(batch.items.map(item => [item.sourceId, emptyChoice()])))
  }
  const chooseImportFile = async event => {
    const file = event.target.files?.[0]
    if (!file || importBusy) return
    setImportBusy(true); setError(''); setNotice(''); setImportBatch(null); setImportChoices({}); setSavedImportId('')
    try {
      if (file.size > 512 * 1024) throw new Error(t('Memory export must be at most 512 KiB.'))
      const dataBase64 = await fileBase64(file)
      if (!live.current) return
      const batch = await command('memory-import-preview', { sourceName: file.name, dataBase64 })
      acceptImportBatch(batch)
      setNotice(t('Memory export previewed. Choose each item and target explicitly.'))
    } catch (failure) { setError(failure.message) }
    finally { setImportBusy(false); event.target.value = '' }
  }
  const updateImportChoice = (sourceId, patch) => setImportChoices(current => ({
    ...current, [sourceId]: { ...current[sourceId], ...patch },
  }))
  const editableImport = importBatch?.status === 'ready' || importBatch?.status === 'partial'
  const chosen = editableImport ? importBatch.items.filter(item => importable(item) && importChoices[item.sourceId]?.checked) : []
  const importSelected = async () => {
    if (!editableImport || importBusy || busy || editing) return false
    setImportBusy(true); setError(''); setNotice('')
    try {
      const selections = chosen.map(item => {
        const choice = importChoices[item.sourceId]
        if (choice.kind === 'main') return { sourceId: item.sourceId, scope: mainScope(choice.conversationId) }
        if (choice.kind === 'worker' && workItems.some(work => work.id === choice.workId)) return { sourceId: item.sourceId,
          scope: { kind: 'work', workItemId: choice.workId } }
        if (choice.kind === 'shared' && hasReaders(choice.readers)) return { sourceId: item.sourceId,
          scope: { kind: 'shared', ...choice.readers } }
        throw new Error(t('Choose a target for every selected item.'))
      })
      if (!selections.length) throw new Error(t('Select at least one memory item.'))
      if (selections.length > 50) throw new Error(t('Select up to 50 items at a time.'))
      const batch = await command('memory-import-commit', { batchId: importBatch.id, selections })
      acceptImportBatch(batch, importBatch.id)
      await reload()
      setNotice(t(batch.status === 'completed' ? 'Memory import completed.'
        : 'Memory import saved. Review remaining or conflicting items.'))
      return selections.every(selection => batch.items.some(item => item.sourceId === selection.sourceId && item.status === 'imported'))
    } catch (failure) {
      setError(failure.message)
      if (['MEMORY_IMPORT_STALE', 'MEMORY_IMPORT_CONFLICT', 'MEMORY_IMPORT_CANCELLED'].includes(failure.code)) {
        await openSavedImport(importBatch.id)
      }
      return false
    }
    finally { setImportBusy(false) }
  }
  useSettingsEdit({ dirty: chosen.length > 0, saving: () => importBusy, save: importSelected })
  const changeImportStatus = async retry => {
    if (!importBatch || importBusy) return
    setImportBusy(true); setError(''); setNotice('')
    try {
      const batch = await command(retry ? 'memory-import-retry' : 'memory-import-cancel', { batchId: importBatch.id })
      acceptImportBatch(batch, importBatch.id)
      setNotice(t(retry ? 'Memory import is ready to continue.' : 'Memory import cancelled.'))
    } catch (failure) { setError(failure.message) }
    finally { setImportBusy(false) }
  }
  const openSavedImport = async (batchId = savedImportId) => {
    if (!batchId) return
    setImportBusy(true); setNotice(''); setImportBatch(null); setImportChoices({})
    try {
      acceptImportBatch(await call('memory-import-read', { instanceId, batchId }), batchId)
      setNotice(t('Saved memory import opened.'))
    } catch (failure) { setError(failure.message) }
    finally { setImportBusy(false) }
  }
  const saving = busy || importBusy
  const locked = saving || editing
  const savedName = importBatches?.find(batch => batch.id === savedImportId)?.sourceName

  return h('div', { className: 'bt-ps-content bt-product-memory' },
    error ? h(InlineNotice, { tone: 'danger' }, error) : null,
    readFailed.length ? h(InlineNotice, { tone: 'warn', action: h('button', { type: 'button', className: 'bt-soft',
      onClick: () => void reload(), disabled: locked }, t('Retry')) },
    t('Could not load: {sections}', { sections: readFailed.map(label => t(label)).join(', ') })) : null,
    notice ? h(InlineNotice, { tone: 'success' }, notice) : null,
    h(MemoryDialog, { key: availableWorkIds, open: dialogOpen, onClose: () => setDialogOpen(false),
      instanceId, workItems, conversations, initialConversation, call }),
    h(Card, { title: t('Saved memory') },
      h('form', { className: 'bt-product-memory-form bt-memory-search', onSubmit: search },
        h('input', { type: 'search', ref: searchField, value: query, maxLength: 256, disabled: editing, 'aria-label': t('Search memory'), placeholder: t('Search memory'),
          onChange: event => setQuery(event.target.value) }),
        h('button', { type: 'submit', className: 'bt-soft', disabled: editing }, t('Search')),
        typeof window.HTMLDialogElement?.prototype?.showModal === 'function'
          ? h('button', { type: 'button', className: 'bt-soft', 'aria-haspopup': 'dialog', disabled: saving,
            onClick: () => setDialogOpen(true) }, t('Open memory dialog'))
          : h(InlineNotice, { tone: 'warn' }, t('This window cannot open the memory dialog.'))),
      h(MemoryRetrieval),
      searching ? h('p', { role: 'status' }, t('Loading…')) : null,
      items?.length ? h('ul', { className: 'bt-product-memory-list' }, items.map(entry => h(ProductMemoryEntryRow, {
        launcher: detailLauncher,
        key: `${entry.id}-${entry.revision}`, entry, open, remove, disabled: locked, active: selected?.id === entry.id,
      }))) : items ? h(EmptyState, { title: t(activeQuery.current ? 'No matching memories.' : 'Nothing saved yet') }) : null,
      cursor ? h('button', { type: 'button', className: 'bt-soft', disabled: searching || locked, onClick: () => void loadMore() }, t('Load more')) : null,
      selected ? h('section', { className: 'bt-product-memory-detail', 'aria-label': t('Full detail'), tabIndex: -1, ref: detailPanel,
        onKeyDown: event => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
          event.preventDefault(); event.stopPropagation()
          if (!locked) closeDetail()
        } },
        h('div', { className: 'bt-ps-actions' }, h('strong', null, t('Full detail')),
          h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: locked, onClick: closeDetail }, t('Close details'))),
        full ? h('pre', { tabIndex: 0 }, full.text) : h('p', { role: 'status' }, t('Loading…')),
        full?.pagination.truncated ? h('button', { type: 'button', className: 'bt-soft', onClick: () => void moreText() }, t('Load more detail')) : null,
        full && !full.pagination.truncated ? h(MemoryDetail, { key: `${full.id}-${full.revision}`, entry: full,
          call, instanceId, workItems, conversations, busy: saving, change, conflict, onEditing: setEditing }) : null) : null),
    h(Card, { title: t('Import memory') },
      h('p', null, t('Preview a portable JSON memory copy before importing selected items.')),
      importBatches?.length ? h('div', { className: 'bt-product-memory-form' },
        h(MenuSelect, { value: savedImportId, label: t('Saved memory imports'), disabled: saving,
          onChange: id => {
            setSavedImportId(id)
            setImportBatch(null); setImportChoices({}); setNotice(''); setError('')
          },
          options: [{ value: '', label: t('Choose saved import') }, ...importBatches.map(batch => ({
            value: batch.id, label: `${batch.sourceName} · ${importStatusLabel(batch.status)}`,
          }))] }),
        h('button', { type: 'button', className: 'bt-soft', disabled: saving || !savedImportId,
          onClick: () => { setError(''); void openSavedImport() } }, t('Open import')),
        savedName && !importBatch ? h('span', { className: 'bt-memory-filename' }, savedName) : null) : null,
      h('label', { className: 'bt-product-memory-import-file' }, t('Choose memory export'),
        h('input', { type: 'file', accept: '.json,application/json', 'aria-label': t('Choose memory export'),
          disabled: saving, onChange: event => void chooseImportFile(event) })),
      importBusy ? h('p', { role: 'status' }, t('Loading…')) : null,
      importBatch ? h('section', { className: 'bt-product-memory-import', 'aria-label': t('Memory import preview') },
        h('div', { className: 'bt-product-memory-import-meta' },
          h('strong', null, importBatch.sourceName),
          h('span', null, `${t('Original owner')}: ${importBatch.origin.owner}`),
          importBatch.origin.instanceId ? h('span', null, `${t('Original instance')}: ${importBatch.origin.instanceId}`) : null,
          h('span', null, `${t('Original hash')}: ${importBatch.sourceHash}`),
          h('span', null, `${t('Target instance')}: ${importBatch.targetInstanceId}`),
          h('span', null, `${t('Import status')}: ${importStatusLabel(importBatch.status)}`),
          h('span', null, t('Imported {imported} · Ready {ready} · Conflicts {conflicts} · Rejected {rejected}', {
            imported: importBatch.items.filter(item => item.status === 'imported').length,
            ready: importBatch.items.filter(item => item.status === 'ready').length,
            conflicts: importBatch.items.filter(item => item.status === 'conflict').length,
            rejected: importBatch.items.filter(item => item.status === 'rejected').length,
          }))),
        importBatch.status !== 'cancelled' && importBatch.items.length ? h('ul', { className: 'bt-product-memory-import-items' }, importBatch.items.map(item => {
          const choice = importChoices[item.sourceId] ?? emptyChoice()
          const active = editableImport && importable(item)
          return h('li', { key: item.sourceId }, h('div', { className: 'bt-product-memory-import-head' },
            h('input', { type: 'checkbox', checked: choice.checked, disabled: !active || saving,
              'aria-label': `${t('Import item')} ${item.sourceId}`,
              onChange: event => updateImportChoice(item.sourceId, { ...emptyChoice(), checked: event.target.checked }) }),
            h('strong', null, item.sourceId),
            h('span', null, `${t('Original scope')}: ${originalScopeLabel(item.originalScope)}`),
            h(StatusChip, { tone: ['conflict', 'rejected'].includes(item.status) ? 'danger' : 'neutral' },
              importStatusLabel(item.status), item.reason ? ` · ${t(item.reason)}` : '')),
            item.text ? h('pre', { tabIndex: 0 }, item.text) : h('p', null, t('Rejected item content is not retained.')),
            item.status === 'imported' ? h('p', null, `${t('Imported to')}: ${scopeLabel(item.target)}`) : null,
            item.status === 'conflict' ? h('p', null,
              `${t('Conflicts with')}: ${item.existingMemoryId ?? item.existingBatchId ?? t('Earlier import')}`) : null,
            choice.checked && active ? h('div', { className: 'bt-product-memory-form' },
              h('label', null, t('Target role'),
                h(MenuSelect, { value: choice.kind, label: `${t('Target role')} ${item.sourceId}`, disabled: saving,
                  onChange: kind => updateImportChoice(item.sourceId, { ...emptyChoice(), checked: true, kind }),
                  options: [{ value: '', label: t('Choose target') },
                    ...(importBatch.targetRoles ?? ['main', 'worker', 'shared']).map(role => ({
                      value: role, label: role === 'main' || role === 'worker' ? roleName(role) : t('Explicitly shared'),
                    }))] })),
              choice.kind === 'main' ? h(ConversationChoice, { conversations, value: choice.conversationId, disabled: saving,
                label: `${t('Main conversation')} ${item.sourceId}`,
                onChange: conversationId => updateImportChoice(item.sourceId, { conversationId }) }) : null,
              choice.kind === 'worker' ? h('label', null, `${t('Target work')} `,
                h(WorkChoice, { workItems, value: choice.workId, label: `${t('Target work')} ${item.sourceId}`, disabled: saving,
                  onChange: workId => updateImportChoice(item.sourceId, { workId }) })) : null,
              choice.kind === 'shared' ? h(MemoryReaders, { value: choice.readers, sourceId: item.sourceId,
                workItems, conversations, disabled: saving, onChange: readers => updateImportChoice(item.sourceId, { readers }) }) : null,
              h('span', null, `${t('Target instance')}: ${importBatch.targetInstanceId}`)) : null)
        })) : null,
        h('div', { className: 'bt-product-memory-form' },
          editableImport ? h('span', { role: 'status' }, t('Selected {count} of 50 allowed per import', { count: chosen.length })) : null,
          editableImport ? h('button', { type: 'button', className: 'bt-soft', disabled: locked || !chosen.length || chosen.length > 50,
            onClick: () => void importSelected() }, t('Import selected')) : null,
          editableImport ? h('button', { type: 'button', className: 'bt-soft', disabled: saving,
              onClick: () => void changeImportStatus(false) }, t('Cancel import')) : null,
          importBatch.status === 'cancelled' ? h('button', { type: 'button', className: 'bt-soft', disabled: saving,
            onClick: () => void changeImportStatus(true) }, t('Retry import')) : null)) : null),
    h(Card, { title: t('Save memory') },
      h('form', { className: 'bt-product-memory-form', ...memoryForm },
        h(Row, { label: t('Owner') }, h(MenuSelect, { value: kind, label: t('Owner'), disabled: saving, onChange: setKind,
          options: [{ value: 'main', label: roleName('main') }, { value: 'work', label: t('Work private') },
            { value: 'shared', label: t('Explicitly shared') }] })),
        kind === 'main' ? h(ConversationChoice, { value: conversationId, label: roleName('main'),
          onChange: setConversationId, conversations, disabled: saving }) : null,
        kind === 'work' ? h(WorkChoice, { workItems, value: workId, disabled: saving, onChange: setWorkId }) : null,
        kind === 'shared' ? h(MemoryReaders, { value: readers, onChange: setReaders, workItems, conversations, disabled: saving }) : null,
        h('label', { className: 'bt-memory-multiline' }, t('Memory text'),
          h('textarea', { value: text, maxLength: 4096, disabled: saving, 'aria-label': t('Memory text'), placeholder: t('One lasting fact'),
            onChange: event => setText(event.target.value) })),
        h('label', null, t('Expires'), h('input', { type: 'datetime-local', disabled: saving, value: expires,
          onChange: event => setExpires(event.target.value) })),
        h('button', { type: 'submit', className: 'bt-soft', disabled: locked || !canSave }, t('Save')))),
    h(Card, { title: t('Work memory access') },
      h('p', null, t('Worker memory access is off until you grant it for this work. Revoking blocks later reads and proposals.')),
      h('div', { className: 'bt-product-memory-form' },
        h(WorkChoice, { workItems, value: accessWorkId, disabled: saving,
          onChange: id => { setAccess(null); setAccessWorkId(id) } }),
        accessWorkId && access ? h('button', { type: 'button', className: 'bt-soft', disabled: locked, onClick: toggleAccess },
          t(access.enabled ? 'Revoke Worker access' : 'Grant Worker access')) : null)),
    h(Card, { title: t('Learning proposals') }, proposals?.length
      ? proposals.map(proposal => h(ProductMemoryProposalCard, { key: proposal.id, proposal, onAnswer: decide,
        instanceId, call, disabled: locked }))
      : proposals ? h(EmptyState, { title: t('No learning proposals are waiting for review.') }) : null),
    h(MemoryContextSettings, { key: binding.generation, instanceId, conversationId: initialConversation, generation: binding.generation, call }))
}

export const PRODUCT_MEMORY_CSS = `
.bt-product-memory-dialog:not([open]){display:none}
.bt-product-memory-dialog:modal{position:fixed;inset:0;margin:auto;padding:0}
.bt-product-memory-dialog::backdrop{background:var(--bt-scrim)}
.bt-product-memory-dialog[data-leaving]{animation:bt-dialog-sink .16s ease-in forwards;pointer-events:none}
@media(prefers-reduced-motion:reduce){.bt-product-memory-dialog[data-leaving]{animation:none}}
.bt-product-memory{container:bt-memory / inline-size;box-sizing:border-box;min-width:0;width:100%;max-width:100%;overflow-wrap:anywhere}
.bt-product-memory.bt-ps-content{grid-template-columns:minmax(0,1fr)}
.bt-product-memory.bt-mem-body>.bt-ps-section{flex:none}
.bt-product-memory :is(.bt-ps-section,.bt-ps-card>*,.bt-product-memory-form>*,label,fieldset,legend,li,pre,.bt-choice,textarea,input){box-sizing:border-box;min-width:0;max-width:100%}
.bt-product-memory :is(p,.bt-ps-description,.bt-ps-chip,.bt-mem-entry-text,legend,.bt-soft){white-space:normal;overflow-wrap:anywhere;line-height:1.5}
.bt-product-memory p:not(.bt-ps-empty p){font-size:var(--bt-ps-small);color:var(--bt-ink-2)}
.bt-product-memory .bt-soft{height:auto;min-height:36px;padding-block:6px}
.bt-product-memory .bt-ps-card>button.bt-soft{max-width:calc(100% - 32px)}
.bt-product-memory-form{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0}
.bt-product-memory-form+.bt-product-memory-form,.bt-product-memory-detail .bt-product-memory-form{margin-top:10px}
.bt-product-memory-form label:not(.bt-ps-row){display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:var(--bt-ps-small)}
.bt-product-memory-form>.bt-ps-row.bt-set-row{flex-basis:100%;padding:0}
.bt-product-memory-form :is(.bt-choice,input[type=search]){flex:1 1 14em}
.bt-product-memory-form>:is(label:not(.bt-ps-row),strong){flex:1 1 16em}
.bt-product-memory-form>:is(.bt-memory-multiline,.bt-memory-filename,.bt-ps-notice,fieldset){flex:1 1 100%}
.bt-product-memory-form>label.bt-memory-multiline{flex-basis:100%;display:grid;grid-template-columns:minmax(0,1fr)}
.bt-product-memory :is(input[type=search],input[type=datetime-local],textarea){min-height:36px;padding:7px 10px;border:1px solid var(--bt-line);border-radius:var(--bt-ps-radius-control);background:var(--bt-card);color:var(--bt-ink);font:inherit}
.bt-product-memory textarea{width:100%;min-height:88px;resize:vertical;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.5}
.bt-product-memory pre{max-height:240px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.5}
.bt-product-memory .bt-mem-entry{flex-wrap:wrap}
.bt-product-memory .bt-mem-entry-copy{flex:1 1 15em}
.bt-product-memory-detail{padding:10px 0;border-top:1px solid var(--bt-line-2);font-size:var(--bt-ps-small);overflow-wrap:anywhere}
.bt-product-memory-evidence,.bt-product-memory-entry-meta,.bt-product-memory-proposal p{overflow-wrap:anywhere}
.bt-product-memory-list{display:flex;flex-direction:column;gap:7px;margin:0;padding:0;list-style:none}
.bt-product-memory-entry{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:9px;border:1px solid var(--bt-line);border-radius:var(--bt-ps-radius-small)}
.bt-product-memory-entry>div{flex:1 1 15em;min-width:0;display:flex;flex-direction:column;gap:3px}
.bt-product-memory-entry-text{font-size:var(--bt-ps-small);line-height:17px;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.bt-product-memory-detail:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-product-memory-entry-meta{font-size:var(--bt-ps-caption);color:var(--bt-ink-2)}
.bt-product-memory-proposal{display:flex;flex-direction:column;gap:7px;padding:10px}
.bt-product-memory-proposal h4,.bt-product-memory-proposal p{margin:0}
.bt-product-memory-proposal pre,.bt-product-memory-import-items pre{margin:6px 0;padding:8px;border-radius:var(--bt-ps-radius-small);background:var(--bt-hover);font-size:var(--bt-ps-small)}
.bt-product-memory-error{color:var(--bt-danger)}
.bt-product-memory-import-file{display:flex;flex-direction:column;gap:6px;font-size:var(--bt-ps-small)}
.bt-product-memory-import{display:flex;flex-direction:column;gap:10px;margin-top:10px}
.bt-product-memory-import-meta{display:flex;flex-direction:column;gap:4px;padding:9px;border:1px solid var(--bt-line);border-radius:var(--bt-ps-radius-small);font-size:var(--bt-ps-small);overflow-wrap:anywhere}
.bt-product-memory-import-items{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.bt-product-memory-import-items>li{padding:10px;border:1px solid var(--bt-line);border-radius:var(--bt-ps-radius-small)}
.bt-product-memory-import-head{display:flex;flex-wrap:wrap;align-items:center;gap:7px;font-size:var(--bt-ps-small)}
.bt-product-memory-import-head>*{min-width:0;max-width:100%}
.bt-product-memory-import-sharing{display:flex;flex-wrap:wrap;gap:7px;margin:0;padding:7px;border:1px solid var(--bt-line);border-radius:var(--bt-ps-radius-small)}
.bt-product-memory-import-sharing legend{padding:0 4px;font-size:var(--bt-ps-small)}
.bt-product-memory .bt-product-memory-import-sharing label{display:flex;flex-wrap:nowrap;align-items:center;gap:4px;min-height:36px;font-size:var(--bt-ps-small)}
.bt-product-memory input[type=checkbox]{flex:none;accent-color:var(--bt-accent)}
.bt-product-memory summary,.bt-memory-policy summary{cursor:pointer}
.bt-memory-policy .bt-ps-detail{padding-inline:0;font-variant-numeric:tabular-nums}
.bt-product-memory :focus-visible{outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:2px}
@container bt-memory (width < 640px){
  .bt-product-memory-form>:is(.bt-choice,label:not(.bt-ps-row),input[type=search]),.bt-product-memory-entry>div{flex-basis:100%}
  .bt-product-memory-form>label:not(.bt-ps-row)>:is(.bt-choice,input[type=datetime-local]){flex-basis:100%;width:100%}
  .bt-product-memory .bt-ps-detail{flex-direction:column;align-items:stretch;gap:4px}
  .bt-product-memory .bt-ps-detail dd{max-width:100%;text-align:start}
}
@media(pointer:coarse){.bt-product-memory :is(.bt-soft,.bt-choice-trigger,input:not([type=checkbox])),.bt-product-memory .bt-product-memory-import-sharing label{min-height:44px}}
`
