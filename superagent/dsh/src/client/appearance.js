import { createContext, createElement as h, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createAppearanceEditor, DISPLAY_PREFERENCES } from './appearance-preferences.js'
import { MAIN_LOOK } from './characters.js'
import { CheckIcon } from './icons.js'
import { t } from './i18n.js'
import { ACCENT_INKS, INKS, inkFill, isHex } from './inks.js'
import { BotMark } from './mark.js'
import { MenuSelect } from './menu-select.js'
import { MOTION_LEVELS, Segmented } from './motion.js'
import { notificationPreferences, saveNotificationPreference, subscribeNotifications } from './notification-preferences.js'
import { PERSONAL_SETTINGS_CSS } from './personal-settings-css.js'
import { ROLE_IDS, roleName } from './roles.js'
import { createSource } from './sources.js'
import { installStyles } from './styles.js'
import { allThemes, registry, shellTokens, themeCss } from './themes.js'

const STORAGE_KEY = 'ds-superagent:appearance'
const DEFAULTS = { theme: 'deepseek', accent: null, motion: 'normal' }
const appearance = createSource(DEFAULTS)
const Editor = createContext(null)
let mountedTheme

export function AppearanceEditor({ ctx, scope, call, instanceId, mainModel, children }) {
  const savedModel = useRef(mainModel)
  const editor = useMemo(() => createAppearanceEditor(ctx, localPreferences, { call, instanceId, mainModel: () => {
    const model = savedModel.current
    return model?.provider && model?.model ? { provider: model.provider, model: model.model } : undefined
  } }), [ctx, scope, call, instanceId])
  useLayoutEffect(() => {
    savedModel.current = mainModel
    editor.refreshModel()
  }, [editor, mainModel])
  useLayoutEffect(() => editor.connect(), [editor])
  return h(Editor.Provider, { value: editor }, children)
}

export function AppearanceSearch({ control }) {
  const editor = useContext(Editor)
  return editor ? h(AppearanceSearchContent, { editor, control }) : null
}

function AppearanceSearchContent({ editor, control }) {
  const state = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  useLayoutEffect(() => () => editor.stopProposal(), [editor])
  const displayControl = ['animation', 'color-mode', 'font-size'].includes(control)
  if (!displayControl && !state.review && !state.proposal) return null
  return h('div', { className: 'bt-set-card bt-set-quick' },
    displayControl ? h(DisplayPreferenceControls, { editor, control, staging: state.review !== null }) : null,
    state.proposal ? h(PreferenceProposal, { editor, proposal: state.proposal, busy: state.busy }) : h('div', { className: 'bt-actions' },
      state.review === null ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'data-display-action': 'batch',
        disabled: state.busy, onClick: editor.startReview }, t('Edit together')) : null,
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'data-display-action': 'propose',
        disabled: state.busy, onClick: editor.beginProposal }, t('Suggest changes'))),
    state.review ? h(AppearanceReview, { editor, state }) : null,
    h(AppearanceUndo, { editor, state }))
}

function PreferenceProposal({ editor, proposal, busy }) {
  const issues = proposal.issues ?? []
  const editing = proposal.status !== 'review'
  if (!editing && !issues.length) return null
  const sourceLabel = proposal.model ? t('Use Main model {provider}/{model}', proposal.model) : t('Main has no saved model selected')
  return h('section', { className: 'bt-appearance-proposal', 'aria-label': t('Suggest display changes') },
    editing ? h('label', null, h('span', null, t('Describe display changes')),
      h('textarea', { value: proposal.instruction, maxLength: 500, disabled: busy, 'aria-label': t('Describe display changes'),
        onChange: event => editor.updateInstruction(event.currentTarget.value) })) : null,
    editing ? h('label', { className: 'bt-appearance-proposal-consent' },
      h('input', { type: 'checkbox', disabled: busy || !proposal.model, checked: proposal.consented,
        'aria-label': sourceLabel,
        onChange: event => editor.consentProposal(event.currentTarget.checked) }),
      h('span', { className: 'bt-appearance-proposal-source' }, sourceLabel),
      proposal.model && t("Send this instruction and the displayed preferences to Main's selected model.")) : null,
    proposal.status === 'confirm' ? h('div', { className: 'bt-appearance-proposal-source' },
      Object.entries(proposal.current).map(([key, value]) => t(DISPLAY_PREFERENCES[key].label) + ' · ' + displayValue(key, value)).join(' / ')) : null,
    proposal.status === 'failed' ? h('p', { role: 'alert' }, t('Request failed')) : null,
    proposal.empty ? h('p', { role: 'alert' }, t('No valid display changes were suggested.')) : null,
    issues.length ? h('ul', { className: 'bt-appearance-proposal-issues', 'aria-label': t('Review notes') },
      issues.map(issue => h('li', { key: issue }, t(issue)))) : null,
    editing ? h('div', { className: 'bt-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy && proposal.status !== 'running',
        onClick: proposal.status === 'running' ? editor.stopProposal : editor.dismissProposal }, t(proposal.status === 'running' ? 'Cancel' : 'Keep searching')),
      !busy ? h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm',
        disabled: busy || !proposal.consented || !proposal.instruction.trim() || !proposal.model,
        onClick: proposal.status === 'confirm' ? () => { void editor.generate() } : () => editor.confirmProposal() },
      t(proposal.status === 'confirm' ? 'Confirm and generate' : proposal.status === 'failed' ? 'Retry proposal' : 'Review and continue')) : null) : null)
}

function AppearanceUndo({ editor, state }) {
  const undo = event => {
    // A successful undo removes its own button. Keep the next Escape inside the palette.
    const palette = event.currentTarget.closest('.bt-set-palette')
    palette?.querySelector('.bt-set-search-input')?.focus({ preventScroll: true })
    void editor.undo()
  }
  if (!state.undo.length && !state.undoIssues.length) return null
  return h('div', { className: 'bt-actions bt-appearance-undo' },
    state.undoIssues.map(({ key, status }) => h('span', { key, role: 'alert' }, t(status === 'conflict'
      ? '{setting} changed elsewhere. The newer value was kept.' : 'Could not restore {setting}.', { setting: t(DISPLAY_PREFERENCES[key].label) }))),
    state.undo.length ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'data-display-action': 'undo',
      disabled: state.busy || Boolean(Object.keys(state.pending).length), onClick: undo },
    t(state.undoIssues.length ? 'Retry undo' : 'Undo')) : null)
}

export function getAppearance() {
  const fontSize = mountedTheme?.getTheme?.()?.fontSizes?.text
  return { ...appearance.getSnapshot(), ...(fontSize !== undefined ? { fontSize } : {}) }
}

export function normalizeAppearance(prefs) {
  const { theme, accent, motion } = prefs ?? {}
  return {
    theme: Object.hasOwn(allThemes(), theme) ? theme : DEFAULTS.theme,
    accent: isHex(accent) ? accent : null,
    motion: MOTION_LEVELS.includes(motion) ? motion : DEFAULTS.motion,
  }
}

function readAppearance(value) {
  try { return normalizeAppearance(JSON.parse(value())) } catch { return DEFAULTS }
}

export function setAppearance(patch) {
  if (Object.hasOwn(patch, 'fontSize')) mountedTheme?.setFontSize('text', patch.fontSize)
  const next = normalizeAppearance({ ...localPreferences.read(), ...patch })
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    if (JSON.stringify(normalizeAppearance(JSON.parse(window.localStorage.getItem(STORAGE_KEY)))) !== JSON.stringify(next)) return false
  } catch { return false }
  appearance.set(next)
  return true
}

const localPreferences = {
  read: () => { try { return normalizeAppearance(JSON.parse(window.localStorage.getItem(STORAGE_KEY))) } catch { return appearance.getSnapshot() } },
  write: setAppearance,
  subscribe: appearance.subscribe,
}

export function installAppearance(hostTheme) {
  mountedTheme = hostTheme
  appearance.set(readAppearance(() => window.localStorage.getItem(STORAGE_KEY)))
  const controls = installStyles(PERSONAL_SETTINGS_CSS, 'personal-settings')
  const style = installStyles('', 'appearance')
  const body = document.body
  const previousMotion = body.getAttribute('data-bt-motion')
  let activeTheme
  let releaseTokens
  const render = () => {
    const { theme, accent, motion } = appearance.getSnapshot()
    const themes = allThemes()
    const palette = themes[theme] ?? themes.deepseek
    const next = themeCss(palette, accent)
    if (style.textContent !== next) style.textContent = next
    body.dataset.btMotion = motion
    if (palette !== activeTheme) {
      const releasePrevious = releaseTokens
      releaseTokens = hostTheme?.overrideTokens?.('ds-superagent', shellTokens(palette))
      releasePrevious?.()
      activeTheme = palette
    }
  }
  const syncStorage = (event) => {
    if (event.key === STORAGE_KEY || event.key === null) appearance.set(readAppearance(() => window.localStorage.getItem(STORAGE_KEY)))
  }
  render()
  const stop = appearance.subscribe(render)
  const stopRegistry = registry.subscribe(render)
  window.addEventListener('storage', syncStorage)
  return () => {
    stop()
    stopRegistry()
    window.removeEventListener('storage', syncStorage)
    controls.remove()
    style.remove()
    if (previousMotion === null) body.removeAttribute('data-bt-motion')
    else body.setAttribute('data-bt-motion', previousMotion)
    releaseTokens?.()
    if (mountedTheme === hostTheme) mountedTheme = undefined
  }
}

function AppearanceRow({ label, children }) {
  return h('div', { className: 'bt-set-row' },
    h('div', { className: 'bt-set-copy' }, h('span', { className: 'bt-set-label' }, label)), children)
}

function ChoiceRow({ label, value, labels, onChange, target, disabled }) {
  return h(AppearanceRow, { label }, h(Segmented, { label, value },
    Object.entries(labels).map(([id, text]) => h('button', {
      key: id, type: 'button', 'data-choice': id, 'aria-pressed': value === id,
      disabled, 'data-settings-target': value === id ? target : undefined, onClick: () => onChange(id),
    }, t(text)))))
}

function AppearancePreview({ size }) {
  return h('div', { className: 'bt-look-preview', role: 'group', 'aria-label': t('Preview') },
    h('div', { className: 'bt-look-roles', 'aria-hidden': true },
      ROLE_IDS.map(id => h('span', { key: id },
        h(BotMark, { size: 24, look: id === 'main' ? MAIN_LOOK : undefined, bot: { id, color: id === 'router' ? 'cyan' : undefined } }),
        roleName(id)))),
    h('div', { className: 'bt-look-dialogue', style: { fontSize: size } },
      h('div', { className: 'bt-look-user' }, t('Make a mobile preview of the album.')),
      h('div', { className: 'bt-look-reply' }, h('strong', null, roleName('main')), t('The preview is ready. I kept the original page order.')),
      h('div', { className: 'bt-look-delivery' },
        h(BotMark, { bot: { id: 'worker' }, size: 20 }), t('Winter album.pdf'),
        h('span', null, t('Ready for review')))))
}

function ThemeSamples({ themes, selected, onChange }) {
  return h('div', { className: 'bt-theme-samples', role: 'group', 'aria-label': t('Theme') },
    Object.entries(themes).map(([id, theme]) => h('button', {
      key: id, type: 'button', 'aria-pressed': id === selected, 'data-theme-id': id,
      onClick: () => onChange(id),
    },
    ['light', 'dark'].map(mode => {
      const palette = theme[mode]
      return h('span', { key: mode, 'aria-hidden': true, className: 'bt-theme-sample', 'data-mode': mode,
        style: { background: palette.bg, borderInlineStartColor: palette.sidebar } },
      h('span', { style: { background: palette.bubble } }), h('span', { style: { background: palette.accent } }))
    }),
    h('span', { className: 'bt-theme-caption' }, t(theme.label), id === selected && h(CheckIcon)))))
}

function FontSizeRow({ size, onChange, disabled }) {
  const { min, max } = DISPLAY_PREFERENCES.fontSize
  const value = Math.max(min, Math.min(max, size))
  const label = t('Content font size')
  return h(AppearanceRow, { label }, h('div', { className: 'bt-range', style: { '--bt-fill': `${((value - min) / (max - min)) * 100}%` } },
    h('input', { type: 'range', min, max, step: 1, value, 'data-settings-target': 'font-size', 'aria-label': label, 'aria-valuetext': `${size}px`,
      disabled, onChange: event => onChange(Number(event.target.value)) }),
    h('output', null, `${size}px`)))
}

function NotificationSettings() {
  const enabled = useSyncExternalStore(subscribeNotifications, () => notificationPreferences().enabled)
  const results = useSyncExternalStore(subscribeNotifications, () => notificationPreferences().importantResults)
  const [failed, setFailed] = useState(false)
  const toggle = (name, label, checked, disabled = false) => h(AppearanceRow, { label },
    h('input', { type: 'checkbox', role: 'switch', 'aria-label': label, checked, disabled,
      onChange: event => setFailed(!saveNotificationPreference(name, event.target.checked)) }))
  return h('div', { className: 'bt-set-card' },
    toggle('enabled', t('Decision and authorization notifications'), enabled),
    toggle('importantResults', t('Notify me about results awaiting my review'), results, !enabled),
    failed && h('p', { role: 'alert' }, t('Could not save notification preferences.')))
}

function DisplayPreferenceControls({ editor, control, staging = false }) {
  const state = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  const selected = { 'color-mode': 'colorMode', animation: 'motion', 'font-size': 'fontSize' }[control]
  const keys = selected ? [selected] : Object.keys(DISPLAY_PREFERENCES)
  return keys.map(key => {
    const field = DISPLAY_PREFERENCES[key]
    const current = (staging ? state.review?.[key]?.value : undefined) ?? state.pending[key] ?? state.current[key]
    if (current === undefined) return selected ? h('p', { key, role: 'status' }, t('This setting is unavailable here.')) : null
    const failure = !staging && state.failures[key]
    const change = value => { if (staging) editor.stage(key, value); else void editor.save(key, value) }
    return h('div', { key }, field.choices ? h(ChoiceRow, { label: t(field.label), value: current, labels: field.choices,
      target: key === 'motion' ? 'animation' : 'color-mode', disabled: state.busy, onChange: change })
      : h(FontSizeRow, { size: current, disabled: state.busy, onChange: change }),
    failure ? h('div', { className: 'bt-set-save-error', role: 'alert' }, t('Could not save {setting}.', { setting: t(field.label) }),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => { void editor.save(key, failure.value, failure.before) } }, t('Retry'))) : null)
  })
}

const REVIEW_STATUS = { draft: 'Ready to apply', saved: 'Saved', failed: 'Failed', conflict: 'Conflict', unavailable: 'Unavailable' }

function displayValue(key, value) {
  const field = DISPLAY_PREFERENCES[key]
  return field.choices ? t(field.choices[value]) : value + 'px'
}

function AppearanceReview({ editor, state }) {
  const rows = Object.values(state.review)
  const retry = rows.some(row => row.selected && row.status === 'failed')
  const pending = rows.some(row => row.selected && ['draft', 'failed'].includes(row.status))
  return h('section', { className: 'bt-appearance-review', 'aria-label': t('Review display changes') },
    h('h3', null, t('Review display changes')),
    rows.map(row => {
      const field = DISPLAY_PREFERENCES[row.key]
      const label = t(field.label)
      return h('div', { key: row.key, 'data-preference': row.key, className: 'bt-appearance-review-row' },
        h('label', null, h('input', { type: 'checkbox', checked: row.selected, disabled: state.busy || row.status === 'saved',
          onChange: () => editor.toggle(row.key) }), label),
        h('span', null, displayValue(row.key, row.before), ' → ', displayValue(row.key, row.value)),
        field.choices ? h('select', { 'aria-label': t('New value of {name}', { name: label }), value: row.value, disabled: state.busy,
          onChange: event => editor.stage(row.key, event.target.value) },
          Object.entries(field.choices).map(([value, text]) => h('option', { key: value, value }, t(text))))
          : h('input', { type: 'number', min: field.min, max: field.max, step: 1, value: row.value, disabled: state.busy,
            'aria-label': t('New value of {name}', { name: label }), onChange: event => editor.stage(row.key, Number(event.target.value)) }),
        h('small', null, t(field.source)),
        h('span', { role: 'status' }, t(row.selected ? REVIEW_STATUS[row.status] : 'Not selected')))
    }),
    h('div', { className: 'bt-actions' },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'data-display-action': 'discard', disabled: state.busy,
        onClick: editor.dismissReview }, t(rows.length && rows.every(row => row.status === 'saved' || !row.selected) ? 'Done' : 'Discard changes')),
      h('button', { type: 'button', className: 'bt-send bt-soft bt-soft-sm', 'data-display-action': 'apply', disabled: !pending || state.busy,
        onClick: () => { void editor.apply() } }, t(state.busy ? 'Saving…' : retry ? 'Retry failed' : 'Apply selected'))))
}

export function AppearanceSettings({ ctx }) {
  const provided = useContext(Editor)
  const editor = useMemo(() => provided ?? createAppearanceEditor(ctx, localPreferences), [ctx, provided])
  useLayoutEffect(() => provided ? undefined : editor.connect(), [provided, editor])
  const display = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  const locale = ctx.get('locale')
  const subscribeLocale = useCallback(listener => ctx.on('locale/change', listener), [ctx])
  const activeLocale = useCallback(() => locale?.getLocale?.().active ?? '', [locale])
  const language = useSyncExternalStore(subscribeLocale, activeLocale)
  const languages = locale?.getLocale?.()
  const prefs = useSyncExternalStore(appearance.subscribe, appearance.getSnapshot)
  useSyncExternalStore(registry.subscribe, registry.getSnapshot)
  const themes = allThemes()
  const theme = Object.hasOwn(themes, prefs.theme) ? prefs.theme : DEFAULTS.theme
  const selectTheme = id => setAppearance({ theme: id })
  const custom = prefs.accent !== null && !ACCENT_INKS.some(ink => INKS[ink][0] === prefs.accent)
  const accentButton = (color, label, ink) => h('button', {
    key: label, type: 'button', className: ink ? 'bt-swatch' : 'bt-swatch bt-swatch-default',
    title: label, 'aria-label': label, 'aria-pressed': prefs.accent === color,
    style: ink ? { background: inkFill(ink) } : undefined,
    onClick: () => setAppearance({ accent: color }),
  })
  return h('section', { className: 'bt-set-section bt-appearance' },
    h(AppearancePreview, { size: display.current.fontSize }),
    h(AppearanceUndo, { editor, state: display }),
    h('div', { className: 'bt-set-card' },
      h(DisplayPreferenceControls, { editor, control: 'color-mode' }),
      h(AppearanceRow, { label: t('Theme') }, h(MenuSelect, {
        'data-choice': 'theme', label: t('Theme'), value: theme, onChange: selectTheme,
        options: Object.entries(themes).map(([id, palette]) => ({ value: id, label: t(palette.label) })),
      })),
      h(ThemeSamples, { themes, selected: theme, onChange: selectTheme }),
      h(AppearanceRow, { label: t('Accent') }, h('div', { className: 'bt-swatches', role: 'group', 'aria-label': t('Accent') },
        accentButton(null, t('Theme accent')),
        ACCENT_INKS.map(ink => accentButton(INKS[ink][0], t(ink === 'deepseek' ? 'DeepSeek' : ink[0].toUpperCase() + ink.slice(1)), ink)),
        h('label', { className: 'bt-swatch bt-swatch-custom', title: t('Custom accent'), 'data-on': custom },
          h('input', { type: 'color', value: prefs.accent ?? themes[theme].light.accent, 'aria-label': t('Custom accent'),
            onChange: event => setAppearance({ accent: event.target.value }) })))),
      h(DisplayPreferenceControls, { editor, control: 'animation' }),
      h(DisplayPreferenceControls, { editor, control: 'font-size' }),
      languages?.locales?.length && locale.setLocale ? h(AppearanceRow, { label: t('Language') }, h(MenuSelect, {
        'data-choice': 'language', label: t('Language'), value: language, onChange: id => locale.setLocale(id),
        options: languages.locales.map(({ id, label }) => ({ value: id, label: label ?? id, lang: id })),
      })) : null),
    h('h3', null, t('Notifications')),
    h(NotificationSettings))
}
