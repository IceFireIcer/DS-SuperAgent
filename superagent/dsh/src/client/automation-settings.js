import { createElement as h, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { ExecutionPauseSettings } from './execution-pauses.js'
import { t } from './i18n.js'
import { ProductOperationsSettings } from './product-operations.js'
import { ProductProactiveSettings } from './product-proactive.js'
import { ProductScheduleSettings } from './product-schedules.js'
import { InlineNotice } from './product-settings-components.js'
import { ProductSupervisionSettings } from './product-supervision.js'
import { ABOUT_SETTINGS_SECTION } from './settings-about.js'
import { FeedbackSettings } from './settings-feedback.js'
import { SourceClassificationSettings } from './source-classification.js'
import { UsageBudgetSettings } from './usage-budgets.js'
import { FollowUpSummary, FOLLOW_UP_CSS } from './follow-up-summary.js'

const pages = {
  calendar: ProductScheduleSettings,
  'scheduled-tasks': ProductScheduleSettings,
  'execution-pauses': ExecutionPauseSettings,
  'source-classification': SourceClassificationSettings,
  preparations: ProductProactiveSettings,
  supervision: ProductSupervisionSettings,
  'usage-overview': ProductOperationsSettings,
  'usage-budgets': UsageBudgetSettings,
  status: ProductOperationsSettings,
  feedback: FeedbackSettings,
  about: ABOUT_SETTINGS_SECTION.render,
}
const remotePages = new Set(['feedback', 'about'])
const observations = new Set(['schedule-list', 'schedule-read', 'schedule-source-read', 'scheduled-task-list',
  'scheduled-task-read', 'scheduled-task-source-read', 'execution-pause-list', 'source-classification',
  'source-classification-history', 'proactive-rules', 'proactive-list', 'proactive-read', 'supervision',
  'usage-breakdown', 'usage-budget-list', 'product-status'])
const revokedCodes = new Set(['CLIENT_REVOKED', 'CLIENT_UNAUTHORIZED', 'INSTANCE_NOT_AUTHORIZED',
  'SOURCE_NOT_AUTHORIZED', 'HTTP_401', 'HTTP_403'])

function AutomationPage({ id, call, onRevoked, binding, readOnly, remote, navigate, app, openHealth, ...props }) {
  const [revoked, setRevoked] = useState(false)
  const [followUps, setFollowUps] = useState(false)
  const [followRevision, setFollowRevision] = useState(0)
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
    const active = signal ? window.AbortSignal.any([signal, controller.signal]) : controller.signal
    active.throwIfAborted()
    if (readOnly && !observations.has(endpoint)) throw new Error(t('Read-only'))
    try {
      const result = await call(endpoint, payload, active)
      active.throwIfAborted()
      if (result?.instanceId && result.instanceId !== binding.instanceId) {
        throw Object.assign(new Error(), { code: 'INSTANCE_NOT_AUTHORIZED' })
      }
      return result
    } catch (error) {
      active.throwIfAborted()
      if (revokedCodes.has(error?.code)) {
        controller.abort()
        setRevoked(true)
        revoke.current?.(error)
      }
      throw error
    }
  }, [call, binding.instanceId, readOnly])
  if (revoked) return h(InlineNotice, { tone: 'warn', action: h('button', { type: 'button', className: 'bt-soft',
    onClick: () => setRevoked(false) }, t('Retry')) }, t('Access changed. Reload to check your permissions.'))
  return h('div', { className: 'bt-automation-settings', 'data-settings-page': id },
    ['calendar', 'scheduled-tasks', 'preparations', 'supervision'].includes(id) && !remote && h('div', null,
      h('button', { type: 'button', className: 'bt-soft', 'aria-expanded': followUps,
        onClick: () => setFollowUps(value => !value) }, t('Follow-up summary')),
      followUps && h(FollowUpSummary, { instanceId: binding.instanceId, call: request, readOnly, navigate,
        onViewWork: props.onViewWork, onChanged: () => setFollowRevision(value => value + 1) })),
    h(pages[id], { ...props, binding, call: request, readOnly, remote, navigate: remote ? undefined : navigate,
      onNavigate: remote ? undefined : navigate, showBudgetImpact: id === 'usage-overview',
      app: remote ? null : app, openHealth: remote ? undefined : openHealth,
      followRevision, taskMode: id === 'scheduled-tasks', section: id === 'usage-overview' ? 'usage' : 'status' }))
}

export function createAutomationSections({ scope, remote = false, readOnly = false, ...props }) {
  const { instanceId, actorId, mainId, conversationId, generation } = props.binding
  const sections = {}
  for (const id of Object.keys(pages)) {
    if (remote && !remotePages.has(id)) continue
    const render = locked => ({ navigate } = {}) => h(AutomationPage, {
      key: JSON.stringify([scope, instanceId, actorId, mainId, conversationId, generation, id, locked, remote]),
      ...props, id, navigate, remote, readOnly: locked,
    })
    sections[id] = { readOnly: readOnly || remote, render: render(readOnly || remote), renderReadOnly: render(true) }
  }
  return sections
}

export const AUTOMATION_SETTINGS_CSS = `
${FOLLOW_UP_CSS}
.bt-automation-settings{container:automation / inline-size;width:100%;max-width:960px;min-width:0;overflow-wrap:anywhere}
.bt-automation-settings :is(.bt-ps-content,.bt-set-card,.bt-set-row,.bt-set-copy,.bt-ps-actions,details,fieldset){min-width:0;max-width:100%}
.bt-automation-settings :is(input,select,textarea,button,pre){box-sizing:border-box;max-width:100%;min-width:0}
.bt-automation-settings :is(.bt-ps-actions,.bt-actions,.bt-product-operations-actions,.bt-product-operations-toolbar){flex-wrap:wrap;gap:8px}
.bt-automation-settings :is(code,button,.bt-task-title){white-space:normal;overflow-wrap:anywhere}
.bt-automation-settings :is(pre,.bt-product-usage-heatmap){overflow-x:auto}
.bt-automation-settings :is(button,summary,a):focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
@container automation (width < 640px){
  .bt-automation-settings :is(.bt-set-row,.bt-product-operations-toolbar,.bt-product-preparation-row,.bt-product-operations-list li){display:flex;flex-direction:column;align-items:stretch;gap:8px}
  .bt-automation-settings .bt-product-schedule-history{flex-basis:auto}
  .bt-automation-settings :is(.bt-set-copy,.bt-ps-control,.bt-task-when){width:100%;flex-wrap:wrap}
}
`
