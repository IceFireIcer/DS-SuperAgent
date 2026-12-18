import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ContextObserver } from './context-observations.js'
import { dateLocale, hostText, t } from './i18n.js'
import { CopyText } from './copy-text.js'
import { roleName } from './roles.js'
import { RouterHandoffs, ROUTER_HANDOFF_CSS } from './router-handoff.js'
import { workStatusCopy } from './work-feedback.js'

const buckets = { pending: 'Pending dispatch', coordinating: 'Coordinating', waiting: 'Waiting for dependencies' }
const dependencyLabels = { pending: 'Awaiting result', changed: 'Prerequisite changed', satisfied: 'Result verified',
  unverified: 'Prerequisite unverified' }
const turnLabels = { pending: 'Pending', completed: 'Completed', failed: 'Failed' }
const pages = ['Work breakdown', 'Automatic handoffs', 'Events and subscriptions', 'Turn context']

function briefStatus(status) {
  return Object.hasOwn(buckets, status) ? t(buckets[status]) : workStatusCopy(status)
}

function sameScope(data, { instanceId, conversationId, mainId }) {
  return data && data.instanceId === instanceId && data.conversationId === conversationId && data.mainId === mainId
}

function useRouterObservation({ instanceId, mainId, conversationId, call, card, overview, onRevoked }, workBriefId) {
  const [response, setResponse] = useState(null)
  const [revision, setRevision] = useState(0)
  const hasWork = Boolean(overview?.items.length || card.workBriefId || card.routerList?.items.length)
  const observationId = workBriefId && (card.observation?.id ?? card.observationId)
  const activity = JSON.stringify(overview?.items.map(item => [item.workBriefId, item.status, item.updatedAt]))
  useEffect(() => {
    if (!hasWork || !instanceId) return
    const controller = new AbortController()
    const { signal } = controller
    let timer
    async function refresh() {
      try {
        const request = { instanceId, conversationId, ...(workBriefId ? { workBriefId } : {}) }
        const data = await call('router-observation', request, signal)
        if (signal.aborted) return
        if (!sameScope(data, { instanceId, mainId, conversationId }) || !Array.isArray(data.items) || !data.counts
          || data.selected?.workBriefId !== workBriefId || observationId && data.selected?.observationId !== observationId
          || data.selected?.handoff && data.selected.handoff.workBriefId !== workBriefId
          || workBriefId && !data.items.some(item => item.workBriefId === workBriefId && item.observationId === data.selected.observationId)) {
          setResponse({ failed: true })
          return
        }
        setResponse({ data })
        // Worker assignments and dependencies can change without a new Router turn.
        if (data.items.length) timer = setTimeout(refresh, 10000)
      } catch (error) {
        if (signal.aborted) return
        setResponse({ failed: true })
        onRevoked?.(error)
      }
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [instanceId, mainId, conversationId, call, workBriefId, observationId, hasWork, activity, revision, onRevoked])
  return { ...response, hasWork, retry() { setResponse(null); setRevision(value => value + 1) } }
}

function Overview({ list, choose, selectedId, focusId }) {
  const previous = useRef(null)
  useLayoutEffect(() => { previous.current?.focus() }, [focusId])
  const buttons = list.items.map(item => h('button', { type: 'button', key: item.workBriefId,
    ref: item.workBriefId === focusId ? previous : null, className: 'bt-router-brief', 'data-router-brief': item.workBriefId,
    'aria-pressed': selectedId === item.workBriefId, onClick: () => choose(item) },
  h('span', { className: 'bt-router-line' }, h('strong', null, item.title), h('span', null, briefStatus(item.status))),
  h('span', { className: 'bt-router-note' }, item.total ? t('{total} planned · {accepted} accepted · {assigned} assigned · {rejected} declined', item)
    : workStatusCopy('planning')),
  item.nextStep ? h('span', null, t('Next step'), ' · ', hostText(item.nextStep)) : null))
  if (selectedId) return h('details', { className: 'bt-router-switch' },
    h('summary', null, t('Switch delegation'), ' · ', list.items.length), buttons)
  return h('section', { 'aria-label': t('Router overview') },
    h('dl', { className: 'bt-router-counts', 'aria-live': 'polite' }, Object.entries(buckets).map(([key, label]) =>
      h('div', { key }, h('dt', null, t(label)), h('dd', { 'data-router-count': key }, list.counts[key])))),
    h('h2', null, t('WorkBriefs'), ' · ', list.items.length), buttons)
}

function Fields({ rows }) {
  return h('dl', { className: 'bt-router-fields' }, rows.map(([label, value]) => h('div', { key: label },
    h('dt', null, t(label)), h('dd', null, value || t('Not recorded')))))
}

function requirements(item) {
  return [['Constraints', item.constraints], ['Acceptance criteria', item.acceptanceCriteria]]
}

function TechnicalDetails({ values }) {
  const text = Object.entries(values).filter(([, value]) => value != null).map(([key, value]) => `${key}: ${value}`).join('\n')
  return h('details', { className: 'bt-router-technical' }, h('summary', null, t('Technical details')),
    h('pre', null, text), h(CopyText, { text, label: t('Copy details') }))
}

function Dependencies({ item }) {
  if (!item.dependencies.length) return null
  return h('section', { className: 'bt-router-dependencies' }, h('strong', null, t('Prerequisites for {goal}', { goal: item.goal })),
    h('ul', null, item.dependencies.map((dependency, index) => h('li', { key: dependency.ticketId ?? index },
      dependency.goal ? `${dependency.goal} · ` : null, t(dependencyLabels[dependency.status]),
      dependency.requiredVersion != null ? ` · ${t('Required v{version}', { version: dependency.requiredVersion })}` : null,
      dependency.currentVersion != null ? ` · ${t('Current v{version}', { version: dependency.currentVersion })}` : null))))
}

function WorkItem({ item }) {
  const { assignment } = item
  const rows = [...requirements(item), ['Task plan', item.requiresReplan ? t('Plan needs review') : item.plan],
    ['Intake', workStatusCopy(item.intake)], ['Ticket', item.ticketId ? t('Direction v{version}', { version: item.directionVersion }) : null],
    ['Execution by', assignment ? `${roleName('worker')} · ${item.goal}` : t('No assignment recorded')]]
  if (item.reason) rows.push(['Reason', hostText(item.reason)])
  rows.push(['Next step', item.nextStep && hostText(item.nextStep)])
  return h('article', { className: 'bt-router-item', 'data-router-item': item.workItemId },
    h('div', { className: 'bt-router-line' }, h('h3', null, item.goal), h('strong', null, workStatusCopy(item.status))),
    h(Fields, { rows }), h(Dependencies, { item }),
    h(TechnicalDetails, { values: { workItemId: item.workItemId, ticketId: item.ticketId, assignmentId: assignment?.id,
      generation: assignment?.generation, sessionId: assignment?.sessionId, environmentId: assignment?.environmentId,
      prerequisites: item.dependencies.map(dependency => dependency.ticketId).filter(Boolean).join(', ') || undefined } }))
}

function Breakdown({ brief }) {
  const generated = /^(\d+) independent work items from one Main request\.$/u.exec(brief.goal)
  const rows = generated && brief.constraints === 'Each item has its own constraints.'
    && brief.acceptanceCriteria === 'Each item has its own observable acceptance criteria.'
    ? [['Goal', t('{count} independent work items from one Main request.', { count: generated[1] })],
      ['Constraints', hostText(brief.constraints)], ['Acceptance criteria', hostText(brief.acceptanceCriteria)]]
    : [['Goal', brief.goal], ...requirements(brief)]
  if (!brief.items.length) rows.push(['Next step', brief.nextStep && hostText(brief.nextStep)])
  return h('section', { 'aria-label': t('Work breakdown') },
    h(Fields, { rows }), h(TechnicalDetails, { values: { workBriefId: brief.workBriefId } }),
    brief.items.length ? brief.items.map(item => h(WorkItem, { key: item.workItemId, item }))
      : brief.requestedItems.map((item, index) => h('article', { key: index, className: 'bt-router-item' },
        h('h3', null, item.goal), h('span', null, workStatusCopy('planning')), h(Fields, { rows: requirements(item) }))))
}

function generationName(turn) {
  const label = t(turn.current ? 'Current generation' : 'Historical generation')
  return Number.isSafeInteger(turn.generation) ? `${label} · ${turn.generation + 1}` : label
}

function Contexts({ brief, call, instanceId, conversationId }) {
  const turns = new Map()
  for (const turn of brief.turns) if (turn.hasContext) turns.set(turn.generation, turn)
  if (!turns.size) return h('p', null, t('No turn context recorded.'))
  return [...turns.values()].map(turn => h('div', { className: 'bt-router-line bt-router-item', key: turn.generation ?? 'legacy' },
    h('strong', null, generationName(turn)), h(ContextObserver, { call, instanceId, conversationId, role: 'router',
      observationId: brief.observationId, generation: turn.generation == null ? undefined : String(turn.generation) })))
}

function showLocalDetails() {
  try { return JSON.parse(localStorage.getItem('ds-superagent:prefs'))?.thinking === true }
  catch { return false }
}

function EventDetails({ brief, observation, localDetails, onDetails }) {
  if (localDetails !== true || !showLocalDetails() || observation?.role !== 'router'
    || observation.workBriefId !== brief.workBriefId || observation.id !== brief.observationId) return null
  const events = observation.events?.filter(event => event.kind === 'assistant-message' && event.thinking?.trim()
    || event.kind === 'tool-result' && event.detail?.trim())
  if (!events?.length) return null
  return h('section', { className: 'bt-router-item' }, events.map((event, index) => h('details', { key: `${event.seq}:${index}` },
    h('summary', null, t(event.kind === 'assistant-message' ? 'Thinking process' : 'Tool output')),
    h('pre', null, event.kind === 'assistant-message' ? event.thinking : event.detail))),
  onDetails ? h('button', { type: 'button', className: 'bt-soft', onClick: onDetails }, t('Activity')) : null)
}

function SourceLinks({ item, onOpenSource }) {
  if (!item.ticketId || !onOpenSource || item.sourceEventCount == null) return null
  const open = eventId => event => onOpenSource({ ticketId: item.ticketId, ...(eventId ? { eventId } : {}) }, event.currentTarget)
  return h('div', { className: 'bt-router-sources' },
    h('button', { type: 'button', className: 'bt-soft', onClick: open(), 'data-router-source': item.ticketId },
      t('Source events · {count}', { count: item.sourceEventCount })),
    item.sourceEvents?.slice(0, 3).map(event => h('button', { key: event.eventId, type: 'button', className: 'bt-soft',
      onClick: open(event.eventId) }, event.sourceInstanceId, ' · ', t('Version {version}', { version: event.version.value }),
    ' · ', t(event.type === 'deleted' ? 'Withdrawn' : event.current ? 'Current' : 'Historical version'))),
    item.sourceIncomplete ? h('span', { role: 'status' }, t('Some history is outside this query. Counts may be incomplete.')) : null)
}

function Events({ brief, observation, error, localDetails, onDetails, onOpenSource }) {
  const date = new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'short', timeStyle: 'medium' })
  const subscribed = brief.items.filter(item => item.subscriptions.length || onOpenSource && item.sourceEventCount != null)
  return h('section', { 'aria-label': t('Events and subscriptions') }, h('h3', null, t('Router turns')),
    brief.turns.length ? brief.turns.map((turn, index) => h('div', { key: index, className: 'bt-router-line bt-router-turn' },
      h('span', null, t(turn.phase === 'route' ? 'Initial routing' : 'Routing update'), ' · ', t(turnLabels[turn.status])),
      h('span', null, generationName(turn), turn.late ? ` · ${t('Late turn')}` : null),
      h('time', null, date.format(turn.createdAt)))) : h('p', null, t('Not recorded')),
    error ? h('p', { role: 'alert' }, t('Router activity is unavailable.')) : null,
    observation?.id === brief.observationId && observation.historyStatus === 'missing'
      ? h('p', null, t('The Session history is missing. Durable work facts remain available.')) : null,
    h(EventDetails, { brief, observation, localDetails, onDetails }),
    h('h3', null, t('Thread subscriptions')),
    subscribed.length ? subscribed.map(item => h('article', { key: item.workItemId, className: 'bt-router-item' },
      h('strong', null, item.goal), item.subscriptions.map((subscription, index) => h('div', { key: index },
        h('span', null, t(subscription.mode === 'worker' ? 'Forward to Worker' : 'Context only'), ' · ',
          t(subscription.required ? 'Required subscription' : 'Optional subscription')),
        h(TechnicalDetails, { values: { sourceInstanceId: subscription.sourceInstanceId, threadId: subscription.threadId, ticketId: item.ticketId } }))),
      h(SourceLinks, { item, onOpenSource })))
      : h('p', null, t('No subscriptions recorded.')))
}

function SelectedBrief({ brief, page, setPage, ...props }) {
  const generation = props.card.routerHandoffGeneration
  const content = () => {
    if (page === 'Automatic handoffs') return h(RouterHandoffs, { brief, generation, Dependencies, TechnicalDetails })
    if (page === 'Events and subscriptions') return h(Events, { brief, ...props })
    if (page === 'Turn context') return h(Contexts, { brief, ...props })
    return h(Breakdown, { brief })
  }
  return h('section', { 'data-router-selected': brief.workBriefId },
    h('div', { className: 'bt-router-line' }, h('h2', null, brief.title), h('strong', null, briefStatus(brief.status))),
    h('div', { role: 'group', 'aria-label': t('Work brief'), className: 'bt-router-tabs' }, pages.map(label =>
      h('button', { type: 'button', key: label, 'aria-pressed': page === label, onClick: () => setPage(label) }, t(label)))),
    content())
}

function RouterPage(props) {
  const { card, workBriefId, onBrief, onMain, instanceId, mainId, conversationId } = props
  const { data, failed, hasWork, retry } = useRouterObservation(props, workBriefId)
  const [page, setPage] = useState(card.routerHandoffs || card.routerHandoffGeneration != null ? 'Automatic handoffs' : pages[0])
  useLayoutEffect(() => {
    if (card.routerHandoffGeneration != null) setPage('Automatic handoffs')
  }, [card.routerHandoffGeneration])
  // Only the conversation's overview survives a selection change. Never carry over detail or session events.
  const list = data ? { instanceId, mainId, conversationId, items: data.items, counts: data.counts }
    : !failed && sameScope(card.routerList, props) ? card.routerList : null
  const idle = !hasWork || list?.items.length === 0
  const back = useRef(null)
  useLayoutEffect(() => { if (card.routerHandoffGeneration == null) back.current?.focus() }, [workBriefId, card.routerHandoffGeneration])
  function choose(item) {
    if (item.workBriefId === workBriefId) return
    onBrief({ ...item, routerList: list, routerSelected: true, routerHandoffs: page === 'Automatic handoffs',
      observation: { id: item.observationId, role: 'router',
      workBriefId: item.workBriefId, title: item.title, status: item.status, current: true, createdAt: item.createdAt } })
  }
  return h('section', { className: 'bt-main-conversation bt-observation bt-role-conversation bt-router-overview bt-router-observation',
    'aria-label': roleName('router') },
  h('header', { className: 'bt-main-header' }, h('strong', { className: 'bt-observation-role' }, roleName('router')),
    idle ? h('span', { className: 'bt-observation-status', role: 'status' }, t('Waiting for delegation')) : null,
    h('span', { className: 'bt-observation-readonly' }, t('Read-only')),
    onMain ? h('button', { type: 'button', className: 'bt-soft', onClick: onMain }, t('Back to Main')) : null),
  h('div', { className: 'bt-main-history' }, h('div', { className: 'bt-router-content' },
    workBriefId ? h('button', { ref: back, type: 'button', className: 'bt-soft', onClick: () =>
      onBrief({ routerSelected: false, routerList: list, focusBriefId: workBriefId }) }, t('Back to Router')) : null,
    idle ? h('p', { className: 'bt-main-empty' }, t('No WorkBriefs yet.')) : null,
    !idle && list ? h(Overview, { list, choose, selectedId: workBriefId, focusId: card.focusBriefId }) : null,
    failed ? h('div', { role: 'alert' }, t('Router activity is unavailable.'), ' ',
      h('button', { type: 'button', className: 'bt-soft', onClick: retry }, t('Refresh'))) : null,
    !idle && !failed && !data ? h('p', { role: 'status' }, t('Loading…')) : null,
    data?.selected ? h(SelectedBrief, { ...props, brief: data.selected, page, setPage }) : null)))
}

export function RouterObservation(props) {
  const workBriefId = props.card.routerSelected ? props.card.workBriefId : undefined
  const key = JSON.stringify([props.instanceId, props.mainId, props.conversationId, workBriefId])
  return h(RouterPage, { ...props, key, workBriefId })
}

export const ROUTER_OBSERVATION_CSS = `
${ROUTER_HANDOFF_CSS}
.bt-router-observation .bt-main-header{height:auto;min-height:56px;flex-wrap:wrap}
.bt-router-observation .bt-main-header button{margin-inline-start:auto}
.bt-router-content{max-width:880px;margin:0 auto;overflow-wrap:anywhere;font:400 14px/1.55 var(--bt-font)}
.bt-router-content h2,.bt-router-content h3{margin:18px 0 10px;font-size:16px;line-height:1.4}
.bt-router-content h3{font-size:14px}
.bt-router-content dt,.bt-router-note,.bt-router-content time,.bt-router-content summary{color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-router-content summary{width:fit-content;cursor:pointer;padding:6px 0}
.bt-router-content pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0;font-size:var(--bt-font-small);user-select:text}
.bt-router-content dd{margin:0;white-space:pre-wrap;min-width:0}
.bt-router-sources{display:flex;flex-wrap:wrap;gap:6px 10px;margin-top:8px}
.bt-router-sources button{white-space:normal;overflow-wrap:anywhere;text-align:start;max-width:100%}
.bt-router-counts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:0 0 24px}
.bt-router-counts>div+div{border-inline-start:1px solid var(--bt-line);padding-inline-start:18px}
.bt-router-counts dd{font:600 24px/1.3 var(--bt-font);font-variant-numeric:tabular-nums}
.bt-router-line{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:4px 14px;min-width:0}
.bt-router-line>:first-child{min-width:0;flex:1 1 50%}
.bt-router-line>:nth-child(2){color:var(--bt-ink-cyan);font-size:var(--bt-font-small)}
.bt-router-brief,.bt-router-tabs button{font:inherit;color:inherit;cursor:pointer;border:0;background:transparent;text-align:start}
.bt-router-brief{display:flex;flex-direction:column;gap:4px;width:100%;padding:14px 10px;border-top:1px solid var(--bt-line-2);overflow-wrap:anywhere}
.bt-router-brief:hover,.bt-router-tabs button:hover{background:var(--bt-hover)}
.bt-router-brief[aria-pressed=true]{background:var(--bt-active)}
.bt-router-switch{margin:10px 0}.bt-router-switch[open]{max-height:38vh;overflow:auto}
.bt-router-tabs{display:flex;flex-wrap:wrap;gap:4px 14px;margin:6px 0 18px;border-bottom:1px solid var(--bt-line)}
.bt-router-tabs button{padding:8px 2px;border-bottom:2px solid transparent}
.bt-router-tabs button[aria-pressed=true]{border-color:var(--bt-ink-cyan);color:var(--bt-ink-cyan);font-weight:600}
.bt-router-fields{display:grid;gap:6px;margin:8px 0}
.bt-router-fields>div{display:grid;grid-template-columns:minmax(90px,21%) minmax(0,1fr);gap:12px;align-items:baseline}
.bt-router-item,.bt-router-turn{border-top:1px solid var(--bt-line-2);padding:10px 0;margin-top:6px}
.bt-router-turn{font-size:var(--bt-font-small)}.bt-router-item h3{margin:4px 0}
.bt-router-dependencies{border-inline-start:2px solid var(--bt-ink-cyan);margin:12px 0;padding-inline-start:12px}
.bt-router-dependencies ul{padding-inline-start:18px;margin:6px 0}
.bt-router-observation :is(summary,button):focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
`
