import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import { Card, CharacterGrid, Row } from './product-card.js'
import { EmptyState, InlineNotice, StatusChip } from './product-settings-components.js'
import { productAvatarImage } from './product-avatar.js'
import { lookOf, BotMark } from './mark.js'
import { t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { ROLE_IDS, roleName } from './roles.js'
import { ROLE_SETTINGS_CSS, RoleChangeReview, sameProfile } from './role-settings.js'
import { resolveRoleModels } from '../../../src/role-models.ts'
import { RunPresetSettings, RUN_PRESET_CSS } from './run-presets.js'
import { useSettingsEdit } from './settings-edits.js'

const roleOptions = ROLE_IDS.map(value => ({ value, label: roleName(value) }))
const legacyFields = ['name', 'model', 'effort', 'instructions', 'skills', 'color', 'avatar']
const emptyDraft = () => ({ id: crypto.randomUUID(), name: '', provider: '', model: '', effort: '', instructions: '', skills: '', appearance: {} })
const appearanceOf = preset => lookOf({ id: preset.id, color: preset.appearance?.color, avatar: preset.appearance })

function restoredProfileMatches(expected, saved) {
  if (!expected?.model || !saved?.model) return expected === saved
  // The Host drops obsolete thinking levels after resolving the current model.
  if (saved.model.effort === undefined && expected.model.effort !== undefined) {
    return sameProfile({ ...expected, model: { ...expected.model, effort: undefined } }, saved)
  }
  return sameProfile(expected, saved)
}

function selectedCopy(text, sourceIdentity, sourceBotId, targetRole) {
  const state = JSON.parse(text)
  const bot = state?.bots?.[sourceBotId]
  if (!bot || typeof bot !== 'object' || Array.isArray(bot) || !Object.hasOwn(state.bots, sourceBotId)) {
    throw new Error(t('The copy has no selected role configuration.'))
  }
  const selected = Object.fromEntries(legacyFields.filter(field => Object.hasOwn(bot, field)).map(field => [field, bot[field]]))
  if (selected.avatar && typeof selected.avatar === 'object' && !Array.isArray(selected.avatar)) {
    selected.avatar = Object.fromEntries(['shape', 'image'].filter(field => Object.hasOwn(selected.avatar, field))
      .map(field => [field, selected.avatar[field]]))
  }
  const ignored = [...Object.keys(bot).filter(field => !legacyFields.includes(field)).map(field => `bot.${field}`),
    ...(bot.avatar && typeof bot.avatar === 'object' && !Array.isArray(bot.avatar)
      ? Object.keys(bot.avatar).filter(field => field !== 'shape' && field !== 'image').map(field => `bot.avatar.${field}`) : []),
    ...(Object.hasOwn(state, 'mainBotIds') ? ['state.mainBotIds'] : [])]
  return { copy: { sourceIdentity, sourceBotId, targetRole, state: { bots: { [sourceBotId]: selected } } }, ignored }
}

function draftFromPreview(record) {
  const profile = record.preview.draft
  return { id: `legacy-${record.preview.targetRole}-${record.preview.source.digest.slice(0, 20)}`,
    name: profile.name, provider: profile.model?.provider ?? '', model: profile.model?.model ?? '',
    effort: profile.model?.effort ?? '', instructions: profile.instructions, skills: profile.skills.join(', '),
    appearance: profile.appearance ?? {} }
}

function toPreset(draft) {
  const appearance = draft.appearance
  return { id: draft.id.trim(), name: draft.name.trim(), model: { provider: draft.provider.trim(), model: draft.model.trim(),
    ...(draft.effort.trim() ? { effort: draft.effort.trim() } : {}) }, instructions: draft.instructions,
  skills: draft.skills.split(/[\n,]/u).map(skill => skill.trim()).filter(Boolean),
  ...(Object.keys(appearance).length ? { appearance } : {}) }
}

function requireList(result) {
  if (!result || !Array.isArray(result.items) || result.items.some(entry => !entry?.preset?.model || !entry.id)) {
    throw new Error(t('Role presets are unavailable.'))
  }
  return result
}

function requireEntry(result) {
  if (!result || typeof result.id !== 'string' || !Number.isSafeInteger(result.revision) || result.revision < 1
    || result.status !== 'active') throw new Error(t('The preset was not confirmed.'))
  return result
}

function requirePreview(result) {
  if (!result || typeof result.id !== 'string' || !result.preview?.source?.digest || !result.preview?.draft
    || !Array.isArray(result.preview.fields) || !Array.isArray(result.preview.ignored) || !Array.isArray(result.preview.issues)) {
    throw new Error(t('The preview was not confirmed.'))
  }
  return result
}

function requireDecision(result) {
  if (!result || typeof result.id !== 'string' || !['selected', 'replaced', 'skipped', 'duplicate', 'conflict'].includes(result.status)) {
    throw new Error(t('The import decision was not confirmed.'))
  }
  if (['selected', 'replaced'].includes(result.status) && typeof result.presetId !== 'string') {
    throw new Error(t('The selected preset was not confirmed.'))
  }
  return result
}

function DraftFields({ draft, onChange, onUploading, busy }) {
  const [showCharacters, setShowCharacters] = useState(false)
  const advanced = useRef(Boolean(draft.effort || draft.skills))
  const patch = change => onChange(current => ({ ...current, ...change }))
  const appearance = change => onChange(current => ({ ...current, appearance: { ...current.appearance, ...change } }))
  const upload = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    onUploading(true)
    try { appearance({ image: await productAvatarImage(file) }) }
    catch (failure) { onChange(current => current, failure.message) }
    finally { onUploading(false) }
  }
  const field = (label, key, props = {}) => h(Row, { label: t(label), stack: key === 'instructions' || key === 'skills' },
    key === 'instructions' || key === 'skills'
      ? h('textarea', { className: 'bt-bs-input bt-bs-area', rows: key === 'instructions' ? 4 : 2,
        'aria-label': t(label), disabled: busy, value: draft[key], onChange: event => patch({ [key]: event.target.value }), ...props })
      : h('input', { className: 'bt-bs-input', 'aria-label': t(label), disabled: busy, value: draft[key],
        onChange: event => patch({ [key]: event.target.value }), ...props }))
  return h(Card, { title: t('Preset profile') },
    field('Name', 'name', { required: true, maxLength: 128, autoFocus: true }),
    field('Preset ID', 'id', { required: true, maxLength: 128 }),
    field('Model provider', 'provider', { required: true, maxLength: 128 }),
    field('Model ID', 'model', { required: true, maxLength: 128 }),
    field('Instructions', 'instructions', { maxLength: 16384 }),
    h('details', { open: advanced.current }, h('summary', null, t('Advanced settings')),
      field('Thinking effort', 'effort', { maxLength: 128 }),
      field('Skills', 'skills', { placeholder: t('Comma-separated skill names') })),
    h('div', { className: 'bt-set-row bt-product-preset-appearance' },
      h('span', { className: 'bt-set-copy' }, h('span', { className: 'bt-bs-label' }, t('Preset appearance')),
        h('span', { className: 'bt-set-hint' }, t('The appearance stays with the preset, not role permissions.'))),
      h(BotMark, { look: appearanceOf(draft), size: 36, label: t('Preset appearance') }),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
        'aria-expanded': showCharacters, onClick: () => setShowCharacters(value => !value) }, t('Choose character'))),
    showCharacters ? h('fieldset', { className: 'bt-product-preset-picker', disabled: busy }, h(CharacterGrid, {
      look: appearanceOf(draft), hasPhoto: Boolean(draft.appearance.image),
      onShape: shape => onChange(current => {
        const { image, ...rest } = current.appearance
        return { ...current, appearance: { ...rest, shape } }
      }),
      onColor: color => appearance({ color }),
    }), h('label', null, t('Upload image'), h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif',
      disabled: busy, onChange: event => { void upload(event) } })),
    draft.appearance.image ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy,
      onClick: () => onChange(current => {
        const { image, ...rest } = current.appearance
        return { ...current, appearance: rest }
      }) }, t('Remove photo')) : null) : null)
}

export function ProductPresetSettings(props) {
  if (props.readOnly) return h(InlineNotice, null, t('Role presets require the local authorized product settings.'))
  return h(PresetEditor, { ...props, key: props.binding.instanceId })
}

function PresetEditor({ binding, call: requestProduct, settingsRevision, roleSettings, onApplied, onReload, rolesDirty, initialId }) {
  const instanceId = binding.instanceId
  const [revoked, setRevoked] = useState(false)
  const live = useRef(true)
  const call = useCallback(async (endpoint, payload) => {
    try { return await requestProduct(endpoint, payload) }
    catch (failure) {
      if (['CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED', 'SOURCE_NOT_AUTHORIZED', 'CLIENT_REVOKED'].includes(failure?.code)) {
        live.current = false
        setRevoked(true)
      }
      throw failure
    }
  }, [requestProduct])
  const [items, setItems] = useState(null)
  const [cursor, setCursor] = useState(null)
  const [listError, setListError] = useState('')
  const [mode, setMode] = useState(null)
  const [draft, setDraft] = useState(null)
  const [preview, setPreview] = useState(null)
  const [replacement, setReplacement] = useState(null)
  const [reviewCopy, setReviewCopy] = useState(null)
  const [ignored, setIgnored] = useState([])
  const [sourceText, setSourceText] = useState('')
  const [sourceIdentity, setSourceIdentity] = useState('')
  const [sourceBotId, setSourceBotId] = useState('')
  const [targetRole, setTargetRole] = useState('worker')
  const [applyRole, setApplyRole] = useState('worker')
  const [review, setReview] = useState(null)
  const [previous, setPrevious] = useState({})
  const [confirmed, setConfirmed] = useState(null)
  const [refreshError, setRefreshError] = useState(false)
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [activity, setActivity] = useState(null)
  const [activityError, setActivityError] = useState('')
  const [activityBusy, setActivityBusy] = useState(false)
  const commands = useRef({})
  const request = useRef(0)
  const submitting = useRef(false)
  const uploading = useRef(false)
  const trigger = useRef(null)
  const formLauncher = useRef(null)
  const targetEntry = useRef(null)
  const focusedId = useRef(null)
  useEffect(() => {
    if (!initialId || !targetEntry.current || focusedId.current === initialId) return
    targetEntry.current.focus()
    focusedId.current = initialId
  }, [items, initialId])
  const dirty = mode === 'new' && draft && (draft.name || draft.provider || draft.model || draft.instructions || draft.skills
    || draft.effort || Object.keys(draft.appearance).length) || mode === 'import' && (sourceText || sourceIdentity || sourceBotId)
  useSettingsEdit({ dirty: Boolean(dirty), saving: () => !!busy })
  useEffect(() => {
    if (mode || busy || !formLauncher.current) return
    formLauncher.current.focus()
    formLauncher.current = null
  }, [mode, busy])
  const revision = roleSettings?.revision ?? settingsRevision
  const awaitingRefresh = confirmed !== null && revision < confirmed
  const blocked = stale || awaitingRefresh || refreshError || Boolean(rolesDirty) || !Number.isSafeInteger(revision)
    || revision < 1 || !roleSettings?.roles || revision !== settingsRevision

  const refresh = useCallback(async (after, append = false) => {
    const own = ++request.current
    try {
      const pages = []
      const seen = new Set()
      let cursor = after
      do {
        if (seen.has(cursor)) throw new Error(t('Role presets are unavailable.'))
        seen.add(cursor)
        const page = requireList(await call('preset-list', { instanceId, limit: 50, ...(cursor ? { after: cursor } : {}) }))
        if (own !== request.current) return
        pages.push(...page.items)
        cursor = page.cursor ?? null
        if (!initialId || append || page.items.some(item => item.id === initialId)) break
      } while (cursor)
      setItems(previous => append ? [...(previous ?? []), ...pages] : pages)
      setCursor(cursor)
      setListError('')
    } catch (failure) { if (own === request.current) setListError(failure.message) }
  }, [call, instanceId, initialId])
  useEffect(() => {
    live.current = true
    void refresh()
    return () => { live.current = false; request.current++ }
  }, [refresh])
  useEffect(() => { setStale(false); setRefreshError(false) }, [revision])

  const commandId = (kind, payload) => {
    const fingerprint = JSON.stringify(payload)
    if (commands.current[kind]?.fingerprint !== fingerprint) commands.current[kind] = { fingerprint, id: crypto.randomUUID() }
    return commands.current[kind].id
  }
  const submit = async (kind, endpoint, payload, receive) => {
    if (!live.current || submitting.current || uploading.current) return
    submitting.current = true
    setBusy(kind); setError(''); setNotice('')
    const id = commandId(kind, payload)
    try {
      const result = await call(endpoint, { instanceId, commandId: id, ...payload })
      if (!live.current) return
      await receive(result, id)
      delete commands.current[kind]
    } catch (failure) {
      if (!live.current) return
      if (kind === 'apply' && (failure?.code === 'COMMIT_UNKNOWN' || failure?.code === 'CLIENT_JOURNAL_UNAVAILABLE')) {
        try {
          const recorded = await call('preset-application-read', { instanceId, commandId: id })
          if (live.current && recorded) {
            await receive(recorded, id)
            delete commands.current[kind]
            return
          }
        } catch { /* The original command ID remains available for retry. */ }
      }
      if ((kind === 'apply' || kind === 'restore') && failure?.code === 'CONFIG_REVISION_CONFLICT') setStale(true)
      setError(failure?.message ?? t('The preset operation failed.'))
    } finally { submitting.current = false; setBusy(null) }
  }

  const loadActivity = async (previous = null) => {
    setActivityBusy(true); setActivityError('')
    try {
      const [imports, applications] = await Promise.all([
        previous?.importsCursor === null ? { items: [] } : call('preset-imports', { instanceId, limit: 50,
          ...(previous?.importsCursor ? { after: previous.importsCursor } : {}) }),
        previous?.applicationsCursor === null ? { items: [] } : call('preset-applications', { instanceId, limit: 50,
          ...(previous?.applicationsCursor ? { after: previous.applicationsCursor } : {}) }),
      ])
      if (!Array.isArray(imports?.items) || !Array.isArray(applications?.items)) throw new Error(t('Preset activity is unavailable.'))
      setActivity({ imports: [...(previous?.imports ?? []), ...imports.items], applications: [...(previous?.applications ?? []), ...applications.items],
        importsCursor: imports.cursor ?? null, applicationsCursor: applications.cursor ?? null })
    } catch (failure) { setActivityError(failure?.message ?? t('Preset activity is unavailable.')) }
    finally { setActivityBusy(false) }
  }

  const reloadSettings = async () => {
    if (!onReload || submitting.current || rolesDirty || !live.current) return
    submitting.current = true
    setBusy('reload'); setError('')
    try { await onReload(); setRefreshError(false) }
    catch (failure) { setError(failure?.message ?? t('Could not refresh role settings.')) }
    finally { submitting.current = false; setBusy(null) }
  }

  const create = event => {
    event.preventDefault()
    const preset = toPreset(draft)
    void submit('create', 'preset-create', { preset }, async result => {
      requireEntry(result)
      if (result.id !== preset.id) throw new Error(t('The created preset does not match your draft.'))
      setMode(null); setDraft(null); setNotice(t('Preset created.'))
      await refresh()
    })
  }
  const prepare = event => {
    event.preventDefault()
    let selected
    try { selected = selectedCopy(sourceText, sourceIdentity.trim(), sourceBotId.trim(), targetRole) }
    catch (failure) { setError(failure.message); return }
    void submit('preview', 'preset-preview', { copy: selected.copy }, result => {
      const record = requirePreview(result)
      if (record.preview.source.identity !== selected.copy.sourceIdentity || record.preview.source.botId !== selected.copy.sourceBotId
        || record.preview.targetRole !== targetRole) {
        throw new Error(t('The preview does not match the selected source and target.'))
      }
      setReplacement(null); setReviewCopy(selected.copy); setIgnored(selected.ignored); setDraft(draftFromPreview(record)); setPreview(record)
    })
  }
  const decide = decision => {
    const payload = { previewId: preview.id, decision,
      ...(decision !== 'skip' ? { copy: reviewCopy, preset: toPreset(draft) } : {}),
      ...(decision === 'replace' ? { expectedDecisionId: replacement.conflictWith } : {}) }
    void submit(decision, 'preset-select', payload, async result => {
      const record = requireDecision(result)
      if (record.previewId !== preview.id) throw new Error(t('The import decision does not match this review.'))
      if (record.status === 'conflict') {
        setReplacement(record.reason === 'PRESET_CONTENT_CONFLICT' && record.conflictWith ? record : null)
        setError(t('Import conflict: {reason}. Review the source and preset again.', { reason: t(record.reason ?? 'unknown') }))
        return
      }
      if (decision !== 'skip' && record.status === 'skipped' || decision === 'skip' && ['selected', 'replaced'].includes(record.status)
        || decision === 'replace' && record.status !== 'replaced') {
        throw new Error(t('The import decision does not match your choice.'))
      }
      if (['selected', 'replaced'].includes(record.status) && record.presetId !== payload.preset.id) {
        throw new Error(t('The selected preset does not match your review.'))
      }
      setReplacement(null)
      setNotice(t(record.status === 'duplicate' ? 'This import decision was already recorded.'
        : record.status === 'skipped' ? 'Import skipped.'
          : record.status === 'replaced' ? 'Source binding replaced; the earlier preset remains available.'
            : 'Preset selected from the reviewed copy.'))
      setPreview(null); setReviewCopy(null); setDraft(null); setSourceText(''); setMode(null)
      await refresh()
    })
  }
  const startReview = (button, next) => {
    trigger.current = button
    setError(''); setNotice('')
    setReview({ ...next, revision })
  }
  const cancelReview = () => {
    setReview(null)
    trigger.current?.focus()
  }
  const beforeApplication = item => {
    const role = item.targetRole
    const saved = previous[role]
    if (saved?.revision === item.revision - 1) return saved
    const entry = roleSettings?.history?.find(version => version.revision === item.revision - 1)
    if (entry?.roles?.[role]) return { profile: entry.roles[role], revision: entry.revision }
  }
  const restoreButton = (role, saved) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
    disabled: Boolean(busy) || blocked || Boolean(mode) || sameProfile(saved.profile, roleSettings?.roles?.[role]),
    onClick: event => {
      setApplyRole(role)
      startReview(event.currentTarget, { role, profile: saved.profile, restore: true, source: saved.revision })
    } }, t('Review {role} from v{revision}', { role: roleName(role), revision: saved.revision }))
  const confirm = () => {
    if (blocked || !review || review.revision !== revision || review.role !== applyRole) return
    const { role, entry, restore, profile } = review
    const next = resolveRoleModels({ ...roleSettings.roles, [role]: profile })
    const payload = restore ? { roles: next, expectedRevision: revision }
      : { presetId: entry.id, targetRole: role, expectedRevision: revision }
    void submit(restore ? 'restore' : 'apply', restore ? 'settings-save' : 'preset-apply', payload, async (result, id) => {
      const matches = restore ? ROLE_IDS.every(key => restoredProfileMatches(next[key], result?.roles?.[key]))
        : result?.instanceId === instanceId && result.commandId === id && result.presetId === entry.id
          && result.targetRole === role && result.presetRevision === entry.revision
      if (!matches || result?.revision !== revision + 1) {
        throw new Error(t('The role configuration revision was not confirmed.'))
      }
      setConfirmed(result.revision)
      setReview(null)
      setActivity(null)
      if (!restore && roleSettings.roles[role]) setPrevious(current => ({ ...current,
        [role]: { revision, profile: roleSettings.roles[role] } }))
      setNotice(t('Configuration v{revision} is active for new turns.', { revision: result.revision }))
      try { await onApplied?.(result) }
      catch (failure) {
        setRefreshError(true)
        setError(failure?.message ?? t('Could not refresh role settings.'))
      }
    })
  }

  if (revoked) return h(InlineNotice, { tone: 'danger' }, t('Role presets require the local authorized product settings.'))
  return h('section', { className: 'bt-ps-content bt-product-presets', 'aria-label': t('Role presets') },
    Array.isArray(roleSettings?.runPresets) ? h(RunPresetSettings, { binding, call, roleSettings, rolesDirty,
      onApplied, onReload, onRevoked: () => setRevoked(true) }) : null,
    h(Card, { title: t('Role presets') },
      h('div', { className: 'bt-set-row bt-product-preset-actions' },
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy) || items === null || Boolean(listError) || Boolean(mode || review),
          onClick: event => { formLauncher.current = event.currentTarget; setDraft(emptyDraft()); setMode('new'); setError(''); setNotice('') } }, t('New preset')),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy) || items === null || Boolean(listError) || Boolean(mode || review),
          onClick: event => { formLauncher.current = event.currentTarget; setMode('import'); setError(''); setNotice('') } }, t('Review old configuration'))),
      listError ? h(InlineNotice, { tone: 'danger', action:
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => { void refresh() } }, t('Retry')) }, listError) : null,
      items === null && !listError ? h('p', { className: 'bt-set-row bt-main-status', role: 'status' }, t('Loading…')) : null,
      items?.length === 0 ? h(EmptyState, { title: t('No role presets yet.'),
        detail: t('Save a name, model, instructions, skills and appearance for one role at a time.') }) : null,
      items?.length ? h('div', { className: 'bt-set-row bt-product-preset-target' },
        h('label', null, t('Apply to'), h(MenuSelect, { label: t('Apply to'), value: applyRole, options: roleOptions,
          disabled: Boolean(busy), onChange: role => { setApplyRole(role); setReview(null) } })),
        !Number.isSafeInteger(revision) ? h('span', { className: 'bt-set-hint' }, t('Open role settings to load its current revision.')) : null,
        previous[applyRole] ? restoreButton(applyRole, previous[applyRole]) : null) : null,
      items?.map(entry => h('div', { key: entry.id, className: 'bt-set-row bt-product-preset-item',
        ref: entry.id === initialId ? targetEntry : undefined, tabIndex: -1 },
        h(BotMark, { look: appearanceOf(entry.preset), size: 36, label: entry.preset.name }),
        h('span', { className: 'bt-set-copy' }, h('strong', null, entry.preset.name),
          h('span', { className: 'bt-set-hint' }, `${entry.preset.model.provider}/${entry.preset.model.model} · ${t('Preset')} v${entry.revision}`),
          entry.origin ? h('span', { className: 'bt-set-hint' }, `${t('From')} ${entry.origin.source.identity} / ${entry.origin.source.botId} → ${roleName(entry.origin.targetRole)}`) : null),
        entry.status === 'active' ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
          disabled: Boolean(busy) || Boolean(listError) || Boolean(mode) || blocked,
          'aria-label': t('Preview {preset} for {role}', { preset: entry.preset.name, role: roleName(applyRole) }),
          onClick: event => startReview(event.currentTarget, { role: applyRole, entry, profile: entry.preset,
            source: `${entry.preset.name} v${entry.revision}` }) }, t('Preview changes'))
          : h(StatusChip, null, t('Deleted')))),
      cursor ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy),
        onClick: () => { void refresh(cursor, true) } }, t('Load more')) : null,
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: activityBusy,
        onClick: () => { void loadActivity() } }, t('Preset activity'))),
    activityError ? h(InlineNotice, { tone: 'danger' }, activityError) : null,
    activity ? h(Card, { title: t('Preset activity') },
      activity.imports.map(item => h('p', { key: item.id, className: 'bt-set-row bt-set-hint' },
        `${item.source.identity} / ${item.source.botId} → ${roleName(item.targetRole)}: ${t(item.status)}${item.reason ? ` (${t(item.reason)})` : ''}`)),
      activity.applications.map(item => {
        const saved = beforeApplication(item)
        return h('div', { key: `${item.sourceInstanceId}:${item.actorId}:${item.commandId}`, className: 'bt-set-row bt-product-preset-actions' },
          h('span', { className: 'bt-set-hint' }, `${item.presetId} v${item.presetRevision} → ${roleName(item.targetRole)}: ${t('Configuration')} v${item.revision}`),
          saved ? restoreButton(item.targetRole, saved) : h('span', { className: 'bt-set-hint' }, t('Previous profile unavailable')))
      }),
      !activity.imports.length && !activity.applications.length ? h(EmptyState, { title: t('No preset activity yet.') }) : null,
      activity.importsCursor || activity.applicationsCursor ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
        disabled: activityBusy, onClick: () => { void loadActivity(activity) } }, t('Load more')) : null) : null,
    rolesDirty ? h(InlineNotice, null, t('Save or discard your role edits before changing a role here.')) : null,
    stale || refreshError || awaitingRefresh && !busy ? h('div', { className: 'bt-set-row' },
      h('p', { role: 'alert', className: 'bt-main-error' }, t(stale ? 'Role settings changed. Reload settings before applying a preset.'
        : 'Configuration saved. Could not refresh model settings.')),
      onReload ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy || rolesDirty),
        onClick: () => { void reloadSettings() } }, t('Reload settings')) : null) : null,
    error ? h(InlineNotice, { tone: 'danger' }, error) : null,
    notice ? h('p', { role: 'status', className: 'bt-main-status' }, notice) : null,
    review && review.revision !== revision ? h(InlineNotice, { action: h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
      onClick: () => setReview(current => ({ ...current, revision })) }, t('Review latest version')) },
    t('The configuration changed elsewhere. Your edits are still here.')) : null,
    review ? h(RoleChangeReview, { snapshot: roleSettings, review, instanceId, call, blocked: blocked || review.revision !== revision,
      busy: Boolean(busy), onCancel: cancelReview, onConfirm: confirm }) : null,
    mode === 'import' && !preview ? h('form', { className: 'bt-product-preset-form', onSubmit: prepare },
      h(Card, { title: t('Review old configuration') },
        h(Row, { label: t('Copy identity'), hint: t('A name for the explicit copy you provide.') },
          h('input', { className: 'bt-bs-input', 'aria-label': t('Copy identity'), value: sourceIdentity, required: true, autoFocus: true,
            disabled: Boolean(busy), onChange: event => setSourceIdentity(event.target.value) })),
        h(Row, { label: t('Legacy role ID') }, h('input', { className: 'bt-bs-input', 'aria-label': t('Legacy role ID'),
          value: sourceBotId, required: true, disabled: Boolean(busy), onChange: event => setSourceBotId(event.target.value) })),
        h(Row, { label: t('Target role') }, h('div', { className: 'bt-product-preset-target' },
          h(BotMark, { look: lookOf({ id: `role-${targetRole}`, color: roleSettings?.roles?.[targetRole]?.appearance?.color,
            avatar: roleSettings?.roles?.[targetRole]?.appearance }), size: 32,
            label: roleName(targetRole) }),
          h(MenuSelect, { label: t('Target role'), value: targetRole, options: roleOptions,
            disabled: Boolean(busy), onChange: setTargetRole }))),
        h(Row, { label: t('Legacy role configuration'), hint: t('Paste a legacy role profile copy. Only the selected configuration fields are reviewed.'), stack: true },
          h('textarea', { className: 'bt-bs-input bt-bs-area', 'aria-label': t('Legacy role configuration'), rows: 5,
            required: true, value: sourceText, disabled: Boolean(busy), onChange: event => setSourceText(event.target.value) }))),
      h('div', { className: 'bt-actions' }, h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy),
        onClick: () => { setMode(null); setSourceText('') } }, t('Cancel')),
      h('button', { type: 'submit', className: 'bt-send bt-soft-sm', disabled: Boolean(busy) }, busy ? t('Loading…') : t('Preview')))) : null,
    preview ? h('div', { className: 'bt-product-preset-form' },
      h(Card, { title: t('Review source and target') },
        h('p', { className: 'bt-set-row' }, `${preview.preview.source.identity} / ${preview.preview.source.botId} → ${roleName(preview.preview.targetRole)}`),
        h('p', { className: 'bt-set-row bt-set-hint' }, `${t('Source digest')}: ${preview.preview.source.digest}`),
        preview.preview.fields.map(field => h('p', { key: field.from, className: 'bt-set-row bt-set-hint' }, `${field.from} → ${field.to}`)),
        new Set([...preview.preview.ignored, ...ignored]).size ? h('p', { className: 'bt-set-row bt-set-hint' },
          `${t('Ignored fields')}: ${[...new Set([...preview.preview.ignored, ...ignored])].join(', ')}`) : null,
        preview.preview.issues.map((issue, index) => h('p', { key: index, role: 'status', className: 'bt-set-row bt-main-error' },
          `${issue.field}: ${t(issue.reason)}`))),
      h(DraftFields, { draft, busy: Boolean(busy),
        onUploading: value => { uploading.current = value; setBusy(value ? 'image' : null) },
        onChange: (value, failure) => { setDraft(value); setReplacement(null); setError(failure ?? '') } }),
      replacement ? h('p', { className: 'bt-set-row bt-set-hint' }, t('Replace only this source binding; the earlier preset stays available.')) : null,
      h('div', { className: 'bt-actions' },
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy),
          onClick: () => decide('skip') }, t('Skip import')),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy),
          onClick: () => { setPreview(null); setReplacement(null); setReviewCopy(null); setDraft(null) } }, t('Review again')),
        replacement ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy),
          onClick: () => decide('replace') }, t('Replace source binding')) : null,
        h('button', { type: 'button', className: 'bt-send bt-soft-sm', disabled: Boolean(busy),
          onClick: () => decide('select') }, busy ? t('Saving…') : t('Select preset')))) : null,
    mode === 'new' && draft ? h('form', { className: 'bt-product-preset-form', onSubmit: create },
      h(DraftFields, { draft, busy: Boolean(busy),
        onUploading: value => { uploading.current = value; setBusy(value ? 'image' : null) },
        onChange: (value, failure) => { setDraft(value); setError(failure ?? '') } }),
      h('div', { className: 'bt-actions' }, h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: Boolean(busy),
        onClick: () => { setMode(null); setDraft(null) } }, t('Cancel')),
      h('button', { type: 'submit', className: 'bt-send bt-soft-sm', disabled: Boolean(busy) }, busy ? t('Saving…') : t('Create preset')))) : null)
}

export const PRODUCT_PRESET_CSS = `
${ROLE_SETTINGS_CSS}
${RUN_PRESET_CSS}
.bt-product-presets .bt-set-row{min-width:0;overflow-wrap:anywhere}
.bt-product-preset-actions,.bt-product-preset-target,.bt-product-preset-appearance{display:flex;align-items:center;flex-wrap:wrap;gap:12px}
.bt-product-preset-target label{display:flex;align-items:center;gap:8px;white-space:nowrap;max-width:100%}
.bt-product-preset-target label>.bt-choice{width:auto;min-width:0}
.bt-product-preset-item .bt-set-copy{min-width:0}
.bt-product-preset-form{display:flex;flex-direction:column;gap:12px}
.bt-product-preset-form .bt-bs-input,.bt-product-preset-form .bt-choice{min-width:0;max-width:100%}
.bt-product-preset-form .bt-bs-area{width:100%;box-sizing:border-box}
.bt-product-preset-form .bt-actions{justify-content:flex-end;flex-wrap:wrap;gap:8px}
.bt-product-preset-picker{display:flex;flex-direction:column;gap:12px;margin:0;padding:12px;border:0;border-top:.5px solid var(--bt-line);min-width:0}
.bt-product-preset-picker .bt-color{width:28px;height:28px}
.bt-product-preset-item:focus,.bt-product-presets button:focus-visible,.bt-product-presets input:focus-visible,.bt-product-presets select:focus-visible,
.bt-product-presets textarea:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-product-preset-item{flex-wrap:wrap}
`
