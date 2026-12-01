import { createElement as h } from 'react'
import { t } from './i18n.js'
import { BotMark } from './mark.js'
import { roleName } from './roles.js'
import { workStatusCopy, workStatusMark } from './work-feedback.js'

const markState = status => status === 'routing' ? 'orbit'
  : status === 'accepted' || status === 'rejected' ? 'idle' : workStatusMark(status)

export function RouterOverview({ overview, onOpen, onBack }) {
  return h('section', { className: 'bt-observation bt-router-overview', 'aria-label': t('Router overview') },
    h('header', { className: 'bt-observation-header' },
      h('button', { type: 'button', className: 'bt-soft', onClick: onBack }, t('Back to Main')),
      h('div', { className: 'bt-observation-heading' },
        h('span', { className: 'bt-observation-role' }, roleName('router')),
        h('strong', null, t('Router overview'))),
      h('span', { className: 'bt-observation-readonly' }, t('Read-only'))),
    h('div', { className: 'bt-observation-body' },
      h('div', { className: 'bt-observation-content' },
        h('div', { className: 'bt-observation-summary' }, h('div', null,
          h('p', { className: 'bt-observation-status', role: 'status' }, workStatusCopy(overview.status)),
          h('p', null, t('{routing} routing · {accepted} accepted · {total} WorkBriefs',
            { routing: overview.routingCount, accepted: overview.acceptedCount, total: overview.total })))),
        h('section', { className: 'bt-router-overview-list', 'aria-label': t('WorkBriefs') },
          h('h2', null, t('WorkBriefs')),
          overview.items.length ? overview.items.map(item => h('button', {
            key: item.workBriefId,
            type: 'button',
            className: 'bt-router-brief',
            'data-router-brief': item.workBriefId,
            'aria-label': `${item.title}, ${workStatusCopy(item.status)}`,
            onClick: () => onOpen(item),
          },
          h('span', { className: 'bt-router-brief-mark' },
            h(BotMark, { bot: { id: `router:${item.workBriefId}` }, size: 28, state: markState(item.status) })),
          h('span', { className: 'bt-router-brief-copy' },
            h('span', { className: 'bt-router-brief-head' },
              h('strong', null, item.title),
              h('span', null, workStatusCopy(item.status))),
            item.summary ? h('span', { className: 'bt-router-brief-detail' }, t(item.summary)) : null,
            item.nextStep ? h('span', { className: 'bt-router-brief-next' },
              `${t('Next step')}: ${t(item.nextStep)}`) : null)))
            : h('p', { className: 'bt-empty' }, t('No WorkBriefs yet.'))))))
}

export const ROUTER_OVERVIEW_CSS = `
.bt-router-overview-list{display:flex;flex-direction:column;gap:8px}
.bt-router-overview-list h2{margin:0 0 2px;font-size:13px;line-height:18px}
.bt-router-brief{display:flex;align-items:flex-start;gap:10px;width:100%;padding:12px;border:1px solid var(--bt-line);border-radius:12px;background:var(--bt-card);color:var(--bt-ink);font:inherit;text-align:left;cursor:pointer;box-sizing:border-box}
.bt-router-brief:hover,.bt-router-brief:focus-visible{border-color:var(--bt-accent)}
.bt-router-brief:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-router-brief-mark{flex:none;display:flex;padding-top:2px}
.bt-router-brief-copy{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px;font-size:12px;line-height:16px}
.bt-router-brief-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.bt-router-brief-head strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:18px;font-weight:500}
.bt-router-brief-head span{flex:none;color:var(--bt-ink-2);font-size:11px;line-height:16px}
.bt-router-brief-detail,.bt-router-brief-next{overflow-wrap:anywhere;color:var(--bt-ink-2)}
.bt-router-brief-next{font-size:11px;line-height:16px}
@media(max-width:640px){.bt-router-brief-head strong{white-space:normal}}
`
