import { createElement as h, useEffect, useLayoutEffect, useState } from 'react'
import { t } from './i18n.js'
import { reducedMotion, useLinger } from './motion.js'
import { ProductLogo } from './product-logo.js'

export function emptyMainHistory(state) {
  return Boolean(state.conversationId && state.conversationsLoaded && state.messagesComplete && !state.messagesLoading
    && (!state.binding?.conversationId || state.binding.conversationId === state.conversationId)
    && !['offline', 'unreachable', 'bridge'].includes(state.runtime?.connection)
    && !state.error && !state.messages.length && !state.activeTurn && !state.health?.queuedInputs && !state.health?.failedInputs
    && !state.works.length && !state.sources.length && !state.preparations.length
    && !state.mainEvidence && !state.mainEvidenceLoading && !state.mainEvidenceError)
}

export function emptyNativeMain(session, events, sessionId) {
  // A Session can have an empty event window while opening or paging in history.
  if (!session || session.sessionId !== sessionId || !events) return false
  return session.openState === 'open' && session.historyLoadStatus === 'idle' && !session.hasMore && !session.removed
    && !session.running && !session.awaitingFirstTurn && !session.pendingSubmissions.length
    && !session.openError && !session.promptError && !session.lastAgentError && !events.hasMore
    && !events.entries.some(({ event }) => event.type.endsWith('/message') || event.type.startsWith('turn/')
      || event.type === 'assistant/live-chunk' || event.type.startsWith('tool/'))
}

const periods = [
  { until: 6, greeting: 'Good evening' },
  { until: 12, greeting: 'Good morning' },
  { until: 18, greeting: 'Good afternoon' },
  { until: 30, greeting: 'Good evening' }, // setHours(30) is 06:00 tomorrow, including across a clock change.
]
const periodAt = date => periods.find(period => date.getHours() < period.until)

function WelcomeGreeting() {
  const [period, setPeriod] = useState(() => periodAt(new window.Date()))
  useEffect(() => {
    let timer
    const update = () => {
      window.clearTimeout(timer)
      if (document.hidden) return
      const now = new window.Date()
      const current = periodAt(now)
      setPeriod(current)
      const next = new window.Date(now)
      next.setHours(current.until, 0, 0, 0)
      timer = window.setTimeout(update, next - now)
    }
    update()
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    window.addEventListener('pageshow', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('focus', update)
      window.removeEventListener('pageshow', update)
    }
  }, [])
  return h('h1', { className: 'bt-main-greeting' }, t(period.greeting))
}

function conversationProject(row) {
  const placement = row?.placement
  if (!placement?.projectId || placement.mainId !== row.mainId) return null
  return placement
}

export function welcomeProjects({ conversations = [], conversationId, connection } = {}, currentLocation) {
  // Only the local, active conversation list carries authorized project names.
  if (connection?.connected || !conversationId) return {}
  const selected = currentLocation?.projectId && !currentLocation.blocked
  const associated = conversationProject(conversations.find(row => row.conversationId === conversationId))
  const currentId = selected ? currentLocation.projectId : associated?.projectId
  const current = selected ? currentLocation.project : associated?.projectName
  let recent
  for (const row of conversations) {
    const project = conversationProject(row)
    if (!project?.projectName?.trim() || project.projectId === currentId) continue
    if (!Number.isSafeInteger(row.updatedAt) || row.updatedAt <= 0) continue
    // A single maximum also collapses repeated projects, independent of sidebar order.
    if (!recent || row.updatedAt > recent.updatedAt
      || row.updatedAt === recent.updatedAt && row.conversationId < recent.conversationId) recent = row
  }
  return { current: current?.trim(), recent: recent?.placement.projectName.trim() }
}

// Both history surfaces reuse the same input for the lifetime of an authorized conversation.
const visited = new WeakSet()

export function MainWelcome({ input, composing, state, currentLocation }) {
  const [visible, fading] = useLinger(!composing, 160)
  const [entering, setEntering] = useState(() => !composing && !visited.has(input) && !reducedMotion())
  const [hidden, setHidden] = useState(() => document.hidden)
  useLayoutEffect(() => { visited.add(input) }, [input])
  useLayoutEffect(() => {
    if (!entering) return
    if (composing || reducedMotion()) { setEntering(false); return }
    const visibility = () => setHidden(document.hidden)
    const motion = () => { if (reducedMotion()) setEntering(false) }
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const observer = new MutationObserver(motion)
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-bt-motion'] })
    media?.addEventListener?.('change', motion)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      media?.removeEventListener?.('change', motion)
      observer.disconnect()
    }
  }, [composing, entering])
  if (!visible || fading && reducedMotion()) return null
  const { current, recent } = welcomeProjects(state, currentLocation)
  return h('div', { className: 'bt-main-blank', 'data-entering': entering ? '' : undefined,
    'data-paused': entering && hidden ? '' : undefined, 'data-fading': fading ? '' : undefined, 'aria-hidden': fading || undefined },
  h('div', { className: 'bt-main-welcome' },
    h('div', { className: 'bt-main-blank-mark', 'aria-hidden': true, onAnimationEnd: () => setEntering(false) },
      h(ProductLogo, { size: 64, label: null })),
    h(WelcomeGreeting),
    h('p', { className: 'bt-main-prompt' }, current
      ? t('What shall we create in {project} today?', { project: current }) : t('What shall we create today?')),
    recent ? h('p', { className: 'bt-main-recent-project' }, t('Recent project'), '　', h('bdi', null, recent)) : null))
}
