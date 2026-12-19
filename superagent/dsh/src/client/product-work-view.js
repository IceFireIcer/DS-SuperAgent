import { createElement as h } from 'react'
import { MarkdownText } from './dsh-primitives.js'
import { WidgetCard, WidgetView, ViewUi } from 'deep-view/react'
import { choiceValue, inputDefault, isFormula, resolve, viewInputs, viewScope } from 'deep-view/core'
import { CheckIcon } from './icons.js'
import { t } from './i18n.js'

const viewT = (key, params) => (key === 'Send' ? t('Send to Main') : t(key, params))
const VIEW_UI = { t: viewT, Markdown: MarkdownText }
const Card = props => h(ViewUi.Provider, { value: VIEW_UI }, h(WidgetCard, props))

export function ProductWorkView({ title, view, answer, onSubmit, busy = false }) {
  return h('div', { className: 'bt-main-work-view' },
    h(Card, { title, view, ...(onSubmit ? { onSubmit, busy } : { settled: true, answer }) }))
}

// The stock widget owns transient input state. Keep answer controls in the versioned
// question draft and let Deep View evaluate formulas and draw the display nodes.
export function WorkAnswerFields({ view, draft, change, submit, busy }) {
  const inputs = Object.fromEntries(viewInputs(view).map(node => [node.id, draft.inputs?.[node.id] ?? inputDefault(node)]))
  const lookup = viewScope(view, inputs)
  const display = value => {
    if (isFormula(value)) return resolve(value, lookup)
    if (Array.isArray(value)) return value.map(display)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, display(item)]))
  }
  const send = (node, values = {}) => submit({ action: node.id, values: Object.keys(inputs).length ? { ...values, inputs } : values })
  const render = (node, key) => {
    const { type, id, label } = node
    if (type === 'stack' || type === 'row') return h('div', { key, className: `bt-question-${type}` }, node.children.map(render))
    if (Object.hasOwn(inputs, id)) {
      const update = value => change({ inputs: { ...inputs, [id]: value } })
      const value = inputs[id]
      if (type === 'toggle') return h('label', { key, className: 'bt-question-check' },
        h('input', { type: 'checkbox', checked: value, disabled: busy, onChange: event => update(event.target.checked) }), label)
      if (type === 'choice') return h('label', { key, className: 'bt-question-field' }, label,
        h('select', { className: 'bt-select', disabled: busy, value: node.options.findIndex(option => choiceValue(option) === value),
          onChange: event => update(choiceValue(node.options[event.target.selectedIndex])) },
        node.options.map((option, index) => h('option', { key: index, value: index }, option.label))))
      return h('label', { key, className: 'bt-question-field' }, `${label} ${type === 'slider' ? value : ''} ${node.unit ?? ''}`.trim(),
        h('input', { className: 'bt-input', type: type === 'slider' ? 'range' : 'number', disabled: busy,
          min: node.min, max: node.max, step: node.step ?? 'any', value,
          onChange: event => update(event.target.value === '' ? '' : event.target.valueAsNumber) }))
    }
    if (type === 'options') {
      const selected = draft.choices?.[id] ?? []
      return h('div', { key, className: 'bt-question-stack' },
        node.multi ? h('span', { className: 'bt-question-note' }, t('Choose all that apply')) : null,
        node.options.map(option => {
          const chosen = selected.includes(option.label)
          return h('button', { type: 'button', key: option.label, className: 'bt-question-option', disabled: busy,
            'aria-pressed': node.multi ? chosen : undefined, onClick() {
              if (!node.multi) return send(node, { selected: [option.label] })
              const next = chosen ? selected.filter(value => value !== option.label) : [...selected, option.label]
              change({ choices: { ...draft.choices, [id]: next } })
            } }, chosen ? h(CheckIcon) : null, option.label,
          option.description ? h('span', { className: 'bt-question-note' }, option.description) : null)
        }),
        node.multi ? h('button', { type: 'button', className: 'bt-question-send', disabled: busy || !selected.length,
          onClick: () => send(node, { selected }) }, t('Send answer')) : null)
    }
    if (type === 'form') {
      const fields = Object.fromEntries(node.fields.map(field => [field.id, draft.forms?.[id]?.[field.id] ?? '']))
      return h('form', { key, className: 'bt-question-stack', onSubmit(event) {
        event.preventDefault()
        if (!busy) send(node, { fields })
      } }, node.fields.map(field => h('label', { key: field.id, className: 'bt-question-field' }, field.label ?? field.id,
        h('input', { className: 'bt-input', type: 'text', value: fields[field.id], maxLength: 2000, disabled: busy,
          placeholder: field.placeholder, onChange: event => change({ forms: { ...draft.forms, [id]: { ...fields, [field.id]: event.target.value } } }) }))),
      h('button', { type: 'submit', className: 'bt-question-send', disabled: busy }, node.submitLabel ?? t('Send answer')))
    }
    if (type === 'confirm') return h('div', { key, className: 'bt-question-row' },
      h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: () => send(node, { confirmed: false }) }, node.cancelLabel ?? t('Cancel')),
      h('button', { type: 'button', className: 'bt-question-send', disabled: busy, onClick: () => send(node, { confirmed: true }) }, node.confirmLabel ?? t('Confirm')))
    if (type === 'submit') return h('button', { key, type: 'button', className: 'bt-question-send', disabled: busy,
      onClick: () => send(node) }, label ?? t('Send answer'))
    return h(WidgetView, { key, view: display(node), settled: true })
  }
  return h(ViewUi.Provider, { value: VIEW_UI }, render(view, 'view'))
}
