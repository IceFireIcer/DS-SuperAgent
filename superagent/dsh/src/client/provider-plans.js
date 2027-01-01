// Adapted from DS Bot v0.4.14 for DS SuperAgent. See NOTICE.
import { createElement as h, useMemo, useRef, useState } from 'react'
import { ChatGPTSettings } from './chatgpt-settings.js'
import { XaiPlanSettings } from './xai-plan-settings.js'
import { CheckIcon } from './icons.js'
import { t } from './i18n.js'

const plans = [
  { id: 'openai-chatgpt', name: 'ChatGPT Plan', Settings: ChatGPTSettings },
  { id: 'xai-plan', name: 'SpaceXSI Plan', Settings: XaiPlanSettings },
]

function PlanAccount({ plan, instanceId, call, provider, onChanged, mainRef, onChooseMain }) {
  const [open, setOpen] = useState(false)
  const latest = useRef()
  latest.current = { call, onChanged }
  const actions = useMemo(() => {
    const request = (action, body) => latest.current.call('provider-plan', { instanceId, provider: plan.id, action, ...body })
    return {
      providers: () => latest.current.onChanged?.(),
      chatgpt: () => request('status'),
      chatgptSignIn: body => request('sign-in', body),
      chatgptCancel: () => request('cancel'),
      chatgptModels: () => request('models'),
      chatgptSignOut: () => request('sign-out'),
      xaiPlan: () => request('status'),
      xaiPlanSignIn: body => request('sign-in', { flow: body.method }),
      xaiPlanCode: body => request('code', { input: body.input }),
      xaiPlanCancel: () => request('cancel'),
      xaiPlanModels: () => request('models'),
      xaiPlanSignOut: () => request('sign-out'),
    }
  }, [instanceId, plan])
  const models = provider?.checkableModels ?? provider?.models ?? []
  const choices = () => models.length > 0 && h('div', { className: 'bt-xai-plan-sub' },
    h('span', { className: 'bt-secret-edit-label' }, t('Choose a model for Main')),
    h('div', { className: 'bt-provider-models' }, models.map(model => {
      const ref = plan.id + '/' + model.id
      const chosen = ref === mainRef
      return h('button', { key: ref, type: 'button', className: 'bt-provider-model-choice',
        title: model.id, 'aria-pressed': chosen, disabled: !onChooseMain, onClick: () => onChooseMain(ref) },
      model.name || model.id, chosen && h(CheckIcon))
    })))
  return h('details', { className: 'bt-provider', onToggle: event => setOpen(event.currentTarget.open) },
    h('summary', { className: 'bt-set-row bt-provider-summary' },
      h('span', { className: 'bt-provider-title' }, t(plan.name)),
      provider && h('span', { className: 'bt-set-hint' }, t('{count} models', { count: models.length }))),
    open && h('div', { className: 'bt-provider-edit' }, h(plan.Settings, { provider, actions, apply: result => result, choices })))
}

export function PlanSettings({ instanceId, providers = [], readOnly, ...props }) {
  if (readOnly) return h('p', { className: 'bt-set-hint' }, t('Read-only'))
  return h('section', { className: 'bt-set-section bt-ps-section bt-provider-section' },
    h('h3', null, t('Subscription plans')),
    h('div', { className: 'bt-set-card bt-ps-card' }, plans.map(plan => h(PlanAccount, {
      ...props, plan, instanceId, key: instanceId + '/' + plan.id, provider: providers.find(item => item.id === plan.id),
    }))))
}

export const PLAN_SETTINGS_CSS = `
.bt-chatgpt .bt-set-hint{margin:0}
.bt-chatgpt [data-error]{color:var(--bt-danger)}
.bt-chatgpt button:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-xai-plan-account{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;min-width:0;overflow-wrap:anywhere}
.bt-xai-plan-actions{flex-wrap:wrap;justify-content:flex-end}
.bt-xai-plan-sub{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;padding:10px 16px;min-height:0}
.bt-xai-plan-sub .bt-connector-form-row{flex:1;min-width:0}
.bt-xai-plan-sub .bt-connector-form-row>:first-child{flex:1 1 160px;min-width:0}
.bt-xai-plan-sub .bt-set-hint{margin:0}
.bt-xai-plan-sub [data-error]{color:var(--bt-danger)}
.bt-pv-state{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:16px;color:var(--bt-ink-2);white-space:nowrap}
.bt-pv-state::before{content:"";width:7px;height:7px;border-radius:50%;corner-shape:round;background:var(--bt-ink-3)}
.bt-pv-state[data-state=set]::before{background:var(--bt-green)}
.bt-pv-state[data-state=missing]{color:var(--bt-danger)}
.bt-pv-state[data-state=missing]::before{background:var(--bt-danger)}
.bt-xai-plan .bt-connector-device{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.bt-xai-plan .bt-connector-form-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bt-xai-plan .bt-connector-code{font-family:ui-monospace,Menlo,monospace;font-size:16px;letter-spacing:.12em;padding:4px 10px;border-radius:8px;background:var(--bt-hover)}
`
