// Adapted from DS Bot v0.3.8 (Apache-2.0), ds-bot/src/client/{cells,text,turn-error}.js.
import { createElement as h, useLayoutEffect, useRef } from 'react'
import { ChevronDownIcon, InfoIcon } from './icons.js'
import { dateLocale, t } from './i18n.js'

const SEPARATOR_GAP_MS = 30 * 60 * 1000
const emptyEvents = { getSnapshot: () => undefined, subscribe: () => () => {} }

const hostFailureLabels = new Map([
  ['ACCOUNT_SIGNED_OUT', 'message.failure.accountSignedOut'],
  ['ACCOUNT_SIGN_IN_REQUIRED', 'message.failure.accountSignInRequired'],
  ['AUTH', 'message.failure.auth'],
  ['INTERRUPTED', 'message.failure.interrupted'],
  ['QUOTA', 'message.failure.quota'],
  ['ACCOUNT_QUOTA', 'message.failure.quota'],
])
const failureLabels = new Map([
  ['MISSING_CREDENTIAL', 'The selected model needs an API key.'],
  ['INVALID_CREDENTIAL', 'This API key is not in the right format.'],
  ['ACCOUNT_TOKEN_INVALID', 'The DeepSeek account sign-in has expired.'],
  ['CONTENT_POLICY', 'The model service blocked this request with its content filter.'],
  ['CONTENT_REFUSED', 'The model service refused the request'],
  ['INVALID_TOOL_ARGUMENTS', 'The model supplied invalid tool arguments.'],
  ['TRANSPORT', 'Could not reach the model service.'],
  ['TIMEOUT', 'Could not reach the model service.'],
  ['RATE_LIMIT', 'Too many requests. Wait a moment, then try again.'],
  ['SERVER', 'The model service failed.'],
])
const credentialCodes = new Set(['MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'ACCOUNT_TOKEN_INVALID'])

function MainReasoningBody({ text, running, renderFactorySlot }) {
  const body = useRef(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    if (running && atEnd.current && body.current) body.current.scrollTop = body.current.scrollHeight
  }, [running, text])
  return h('div', {
    ref: body,
    className: 'bt-think-text bt-main-thinking',
    'data-running': running || undefined,
    role: 'region',
    'aria-label': t('Thinking'),
    tabIndex: 0,
    onScroll(event) {
      const element = event.currentTarget
      atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 2
    },
  }, renderFactorySlot('conversation.chat.reasoning.content', { text, running }))
}

function MainFailureCell({ node, t: chatText }) {
  const { code, message } = node.data
  const stopped = code === 'ACCOUNT_SIGNED_OUT' || code === 'INTERRUPTED'
  const hostLabel = hostFailureLabels.get(code)
  const label = failureLabels.get(code)
  const summary = hostLabel ? chatText(hostLabel) : label ? t(label) : message
  const detail = !hostLabel && !credentialCodes.has(code) && message !== summary ? message : null

  const title = chatText(stopped ? 'message.taskStopped' : 'message.turnError')
  return h('div', { className: 'bt-main-system-fact bt-main-failure', role: 'status', 'data-stopped': stopped || undefined },
    h('span', null, h(InfoIcon), title),
    summary && summary !== title ? h('p', { className: 'bt-main-error' }, summary) : null,
    code && code !== 'INTERRUPTED' ? h('code', null, code) : null,
    detail ? h('details', null, h('summary', null, t('Technical details'), h(ChevronDownIcon)),
      h('p', { tabIndex: 0 }, detail)) : null)
}

function clockLabel(time) {
  const date = new Date(time)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const locale = dateLocale()
  const stamp = date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  if (date.toDateString() === today.toDateString()) return t('Today {time}', { time: stamp })
  if (date.toDateString() === yesterday.toDateString()) return t('Yesterday {time}', { time: stamp })
  const year = date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
  return `${date.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric', year })} ${stamp}`
}

function MainTurnSeparator({ turn, useMainEvents }) {
  const end = turn.end
  const nextStart = useMainEvents(events => {
    if (!Number.isFinite(end?.time)) return undefined
    return events?.entries.find(({ event }) => event.type === 'turn/start' && event.seq > end.seq)?.event.time
  })
  if (!Number.isFinite(nextStart) || nextStart - end.time < SEPARATOR_GAP_MS) return null
  const label = clockLabel(nextStart)
  return h('div', { className: 'bt-time-sep bt-main-time', role: 'separator', 'aria-label': label }, label)
}

export function installMainCells(ctx) {
  const register = (options, component) => ctx.slots.inject(options.name, () => ctx.slots.register(options, component))
  const disposers = [
    register({ name: 'conversation.chat.reasoning.body', priority: -100 }, MainReasoningBody),
    register({ name: 'conversation.chat.node', key: 'turn-error', locale: 'chat', priority: -100 }, MainFailureCell),
    register({ name: 'conversation.chat.turnTail', id: 'superagent-turn-separator', order: 1000,
      inject: sessionId => ({ hooks: { mainEvents: ctx.sessions.binding(sessionId)?.eventSource ?? emptyEvents } }) }, MainTurnSeparator),
  ]
  return () => { for (const dispose of disposers) dispose() }
}

export const MAIN_CELL_CSS = `
.bt-think-text.bt-main-thinking{margin-block:8px;padding:4px 12px;max-height:min(24vh,160px);border-inline-start:2px solid var(--bt-line-2);font-size:13px;line-height:1.6;color:var(--bt-ink-2)}
.bt-main-thinking[data-running]{border-inline-start-color:color-mix(in srgb,var(--bt-accent) 52%,var(--bt-line))}
.bt-think-text.bt-main-thinking:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px;border-color:transparent;border-radius:var(--bt-radius-tag)}
.bt-time-sep.bt-main-time{gap:12px;margin:16px 0 8px;color:var(--bt-ink-2);font:400 12px/1.5 var(--bt-font);font-variant-numeric:tabular-nums}
.bt-main-time::before,.bt-main-time::after{content:'';flex:1;max-width:96px;border-block-start:1px solid var(--bt-line)}
.bt-main-messages .bt-main-system-fact,.bt-main-system-fact.bt-main-failure{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;min-width:0;padding:12px 16px;border:0;border-radius:var(--bt-radius-row);background:var(--bt-surface-soft);font:400 14px/1.55 var(--bt-font);overflow-wrap:anywhere}
.bt-main-messages .bt-main-system-fact>span,.bt-main-failure>span{margin:0;font-size:13px;font-weight:600;letter-spacing:normal;text-transform:none}
.bt-main-failure>span{display:inline-flex;align-items:center;gap:8px}
.bt-main-failure:not([data-stopped])>span{color:var(--bt-danger)}
.bt-main-failure>span svg{flex:none;align-self:center}
.bt-main-system-fact.bt-main-failure>p{flex:1 1 240px;font:inherit;color:var(--bt-ink)}
.bt-main-failure code{font:400 12px/1.5 ui-monospace,Consolas,monospace;color:var(--bt-ink-2)}
.bt-main-failure details{flex-basis:100%;min-width:0;font-size:13px}
.bt-main-failure summary{display:flex;align-items:center;gap:4px;width:fit-content;max-width:100%;list-style:none;cursor:pointer;border-radius:var(--bt-radius-tag);padding:4px 0}
.bt-main-failure details[open] summary svg{transform:rotate(180deg)}
.bt-main-failure summary:hover{color:var(--bt-ink)}
.bt-main-failure details :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-main-failure details p{white-space:pre-wrap;max-height:16em;overflow:auto}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-main-thinking{transition:border-color var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-main-failure summary svg{transition:transform var(--bt-duration-base) var(--bt-ease-out)}
}
`
