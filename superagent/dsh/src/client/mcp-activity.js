import { createElement as h, useEffect, useState } from 'react'
import { hostText, t } from './i18n.js'

const events = { loaded: 'Loaded directly', searched: 'Found by search', activated: 'Schema read and activated',
  called: 'Called', denied: 'Not dispatched', failed: 'Discovery failed' }
const reasons = { CAPABILITY_BUDGET: 'Context budget exceeded', TOOL_BUDGET: 'Tool limit reached',
  GRANT_DENIED: 'Access revoked or unavailable', MCP_TOOL_STALE: 'Expired tool handle',
  MCP_TOOL_NOT_SELECTED: 'Tool description required', MCP_OUTCOME_UNKNOWN: 'Outcome unknown' }

function activityLabel(item) {
  const result = item.outcome && ({ success: 'Succeeded', failed: 'Failed', unknown: 'Unknown' })[item.outcome]
  const reason = item.code && reasons[item.code]
  return [t(events[item.event] ?? 'Unknown'), result && t(result), reason ? t(reason) : item.code].filter(Boolean).join(' · ')
}

export function McpActivity({ id, instanceId, host = false, detail, call, onOpenWork, onOpenCapability }) {
  const [expanded, setExpanded] = useState(Boolean(detail))
  const [view, setView] = useState(null)
  const [error, setError] = useState('')
  const [after, setAfter] = useState()
  const [refresh, setRefresh] = useState(0)
  const workItemId = detail?.workItemId
  const ticketId = detail?.ticketId
  useEffect(() => {
    if (!expanded) return
    let active = true
    setError('')
    const target = host ? { host } : id ? { id } : { workItemId, ticketId }
    void call('capability-mcp-history', { instanceId, ...target, ...(after ? { after } : {}) }).then(next => {
      if (!active) return
      setView(previous => {
        if (!previous || !after) return next
        const merged = new Map([...previous.items, ...next.items].map(item => [item.id, item]))
        return { ...next, items: [...merged.values()] }
      })
    }, failure => {
      if (active) { setView(null); setError(failure.message) }
    })
    return () => { active = false }
  }, [call, instanceId, id, host, workItemId, ticketId, expanded, after, refresh])
  const reload = () => { setView(null); setAfter(undefined); setRefresh(value => value + 1) }
  const entry = !detail ? h('button', { className: 'bt-soft', type: 'button', 'aria-expanded': expanded,
    onClick: () => { setExpanded(!expanded); setView(null); setAfter(undefined) } }, t('MCP activity')) : null
  if (!expanded) return entry
  const summary = view?.summary
  return h('section', { 'data-mcp-history': '', 'aria-busy': !view && !error }, entry,
    error ? h('p', { role: 'alert' }, hostText(error)) : null,
    summary ? h('p', null, t('MCP ledger · {calls} calls · {successes} succeeded', {
      calls: summary.calls, successes: summary.successes }), h('br'),
    t('Schema estimate · {tokens} tokens · Tool cost · {cost}', {
      tokens: summary.schemaTokens ?? t('Unknown'), cost: t('Unknown') })) : !error ? h('p', null, t('Loading…')) : null,
    view?.legacy || view?.truncated || view && !view.items.length ? h('p', null, t('Some MCP activity is unknown.')) : null,
    view?.items.map(item => h('article', { key: item.id, 'data-mcp-event': item.event },
      h('strong', null, activityLabel(item)),
      h('span', null, [t(item.mode === 'direct' ? 'Direct loading' : item.mode === 'discovery' ? 'On demand' : 'Unknown'),
        item.serverName, item.toolName].filter(Boolean).join(' · ')),
      h('span', null, [item.role === 'subagent' ? t('Subagent') : 'Worker', item.work.workItemId,
        item.generation && t('Generation') + ' ' + item.generation, item.environmentId,
        item.at && new Date(item.at).toLocaleString()].filter(Boolean).join(' · ')),
      h('span', null, [t('Tool version') + ' ' + (item.toolVersion ?? t('Unknown')),
        item.bytes !== undefined && item.bytes + ' UTF-8 bytes', item.tokens !== undefined && '≈ ' + item.tokens + ' tokens'].filter(Boolean).join(' · ')),
      item.event === 'called' ? h('span', null, t('MCP ledger · Input {input} B · Result {result} B · {duration} ms', {
        input: item.inputBytes ?? t('Unknown'), result: item.resultBytes ?? t('Unknown'), duration: item.elapsedMs ?? t('Unknown') })) : null,
      onOpenCapability && (item.capabilityId || item.mode === 'direct') ? h('button', { type: 'button', className: 'bt-soft',
        'data-mcp-capability': item.capabilityId ?? 'host', onClick: event => void onOpenCapability(item, event.currentTarget)
          .catch(failure => setError(failure.message)) }, t('Capability settings')) : null,
      onOpenWork ? h('button', { type: 'button', className: 'bt-soft', 'data-mcp-work': item.work.workItemId,
        onClick: event => onOpenWork(item.work, event.currentTarget) }, t('Open work')) : null)),
    view?.cursor ? h('button', { type: 'button', className: 'bt-soft', onClick: () => setAfter(view.cursor) }, t('Load more')) : null,
    view || error ? h('button', { type: 'button', className: 'bt-soft', onClick: reload }, t('Refresh')) : null)
}
