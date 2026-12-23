import { createElement as h, useId, useRef, useState } from 'react'
import {
  compareInstructions, fixedInstructionText, instructionByteLimit, instructionBytes, instructionHistory,
  instructionProblem, renderRoleInstructions,
} from '../../../src/instruction-history.ts'
import { dateLocale, t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { ROLE_IDS } from './roles.js'

export function roleInstructionsProblem(roles) {
  for (const role of ROLE_IDS) {
    if (!roles[role]) continue
    const problem = instructionProblem(role, roles[role].instructions)
    if (problem) return { role, field: 'instructions' }
  }
  return null
}

function InstructionPreview({ value, problem }) {
  const [example, setExample] = useState(() => t('Summarize the changes in the draft.'))
  const rendered = problem ? '' : renderRoleInstructions(value, example)
  return h('div', { className: 'bt-role-instruction-panel' },
    h('label', { className: 'bt-role-instruction-example' },
      t('Example turn input'),
      h('input', { className: 'bt-bs-input', value: example, maxLength: 256,
        onChange: event => setExample(event.target.value) })),
    h('p', { className: 'bt-ps-hint' }, t('Preview uses the example for {{goal}}. At runtime it uses this role’s current turn input.')),
    h('div', { className: 'bt-ps-hint' }, t('Fixed hints'),
      h('div', null, h('code', null, '{{constraints}}'), ' → ', fixedInstructionText.constraints),
      h('div', null, h('code', null, '{{evidence}}'), ' → ', fixedInstructionText.evidence)),
    problem ? null : h('pre', { className: 'bt-role-instruction-text', tabIndex: 0 },
      rendered.trim() ? rendered : t('Built-in instructions only')))
}

function InstructionComparison({ versions, value, role, label, disabled, restore }) {
  const [revision, setRevision] = useState(() => versions.find(entry => entry.instructions !== value)?.revision)
  const saved = versions.find(entry => entry.revision === revision) ?? versions[0]
  if (!saved) return h('p', { className: 'bt-ps-hint' }, t('No saved instructions for this role yet.'))
  const problem = instructionProblem(role, saved.instructions)
  const same = saved.instructions === value
  const change = compareInstructions(saved.instructions, value)
  const column = (title, tag, text) => h('div', null,
    h('div', { className: 'bt-ps-hint' }, title),
    h('pre', { className: 'bt-role-instruction-text', tabIndex: 0 },
      change.prefix, text ? h(tag, null, text) : null, change.suffix,
      change.prefix || text || change.suffix ? null : t('Built-in instructions only')))
  return h('div', { className: 'bt-role-instruction-panel' },
    h('div', { className: 'bt-ps-actions' },
      h(MenuSelect, { label: t('{role} instruction version', { role: label }),
        value: saved.revision, disabled, onChange: setRevision,
        options: versions.map(entry => ({ value: entry.revision, label: t('Version {version}', { version: entry.revision }),
          detail: Number.isFinite(entry.updatedAt) ? new Date(entry.updatedAt).toLocaleString(dateLocale()) : undefined })) }),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: disabled || same || Boolean(problem),
        onClick: () => restore(saved.instructions) }, t('Restore version'))),
    problem ? h('p', { className: 'bt-main-error', role: 'alert' }, t(problem)) : null,
    same ? h('p', { className: 'bt-ps-hint' }, t('This version matches the draft.'))
      : h('div', { className: 'bt-role-instruction-comparison' },
        column(t('Version {version}', { version: saved.revision }), 'del', change.removed),
        column(t('Current draft'), 'ins', change.added)))
}

export function RoleInstructions({ role, label, value, history = [], revision, disabled, onChange }) {
  const id = useId()
  const field = useRef(null)
  const hasPosition = useRef(false)
  const [panel, setPanel] = useState(null)
  const problem = instructionProblem(role, value)
  const insert = variable => {
    const input = field.current
    const start = hasPosition.current ? input.selectionStart : input.value.length
    const end = hasPosition.current ? input.selectionEnd : start
    input.setRangeText(variable, start, end, 'end')
    onChange(input.value)
    input.focus()
  }
  const button = (variable, required) => h('button', {
    type: 'button', className: 'bt-soft bt-soft-sm', disabled, onClick: () => insert(variable),
    'aria-label': t(required ? 'Insert {variable} (required)' : 'Insert {variable}', { variable }),
  }, variable, required ? h('span', { 'aria-hidden': true }, '*') : null)
  const restore = instructions => {
    onChange(instructions)
    field.current?.focus()
  }
  const toggle = (name, title) => h('button', { type: 'button', className: 'bt-soft bt-soft-sm',
    'aria-expanded': panel === name, 'aria-controls': panel === name ? `${id}-panel` : undefined,
    onClick: () => setPanel(panel === name ? null : name) }, title)
  const name = t('{role} instructions', { role: label })
  return h('div', { className: 'bt-role-instructions', role: 'group', 'aria-label': label },
      h('div', { className: 'bt-ps-actions' },
        button('{{goal}}', role === 'router' || role === 'worker'),
        button('{{constraints}}', role === 'worker'),
        button('{{evidence}}', false)),
      h('textarea', { ref: field, className: 'bt-bs-input bt-bs-area bt-main-settings-prompt', value, spellCheck: false,
        disabled, 'aria-label': name, 'aria-invalid': Boolean(problem),
        'aria-describedby': `${id}-bytes${problem ? ` ${id}-problem` : ''}`,
        onFocus: () => { hasPosition.current = true },
        onChange: event => {
          hasPosition.current = true
          onChange(event.target.value)
        } }),
      problem ? h('p', { id: `${id}-problem`, className: 'bt-main-error', role: 'alert' }, t(problem)) : null,
      h('div', { className: 'bt-ps-actions' },
        toggle('preview', t('Preview')), toggle('history', t('Compare versions')),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: disabled || !value,
          onClick: () => restore('') }, t('Restore default')),
        h('span', { id: `${id}-bytes`, className: 'bt-ps-hint' }, `${instructionBytes(value)} / ${instructionByteLimit} ${t('bytes')}`)),
      panel ? h('div', { id: `${id}-panel`, className: 'bt-role-instruction-panel' },
        h('p', { className: 'bt-ps-description' },
          t('Saved instructions follow the built-in rules on the next turn. Running turns keep their version.')),
        panel === 'preview' ? h(InstructionPreview, { value, problem })
          : h(InstructionComparison, { versions: instructionHistory(history, role, revision), value, role, label, disabled, restore })) : null)
}

export const ROLE_INSTRUCTIONS_CSS = `
.bt-role-instructions, .bt-role-instruction-panel, .bt-role-instruction-example { display: grid; gap: 8px; min-width: 0; }
.bt-role-instructions { width: 100%; }
.bt-role-instructions p { margin: 0; }
.bt-role-instructions .bt-choice { min-width: 0; max-width: 100%; }
.bt-role-instructions .bt-ps-actions > .bt-ps-hint { margin-inline-start: auto; font-variant-numeric: tabular-nums; }
.bt-role-instruction-comparison { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 8px; }
.bt-role-instruction-comparison > div { min-width: 0; }
.bt-role-instruction-text { margin: 0; padding: 8px 10px; max-height: 15em; overflow: auto; white-space: pre-wrap;
  overflow-wrap: anywhere; font: inherit; background: var(--bt-main); border-radius: var(--bt-ps-radius-control); }
.bt-role-instruction-text:focus-visible { outline: 2px solid var(--bt-accent); outline-offset: 2px; }
.bt-role-instruction-text del { background: color-mix(in srgb, var(--bt-danger) 12%, transparent); }
.bt-role-instruction-text ins { background: color-mix(in srgb, var(--bt-green) 16%, transparent); }
`
