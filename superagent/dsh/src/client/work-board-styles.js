import { WORK_GRAPH_CSS } from './work-graph-styles.js'
import { WORK_TIMELINE_CSS } from './work-timeline-styles.js'

export const WORK_BOARD_CSS = `
.bt-work-board{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;container:bt-board / inline-size;--bt-board-gutter:clamp(12px,2vw,32px);color:var(--bt-ink)}
.bt-work-toolbar{display:grid;flex:none;gap:12px;padding:16px var(--bt-board-gutter);border-bottom:1px solid var(--bt-line)}
.bt-board-heading,.bt-board-filters,.bt-board-more,.bt-board-footer,.bt-board-pager,.bt-board-row-actions,.bt-work-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.bt-board-heading h1{font-size:var(--bt-font-page);font-weight:600;line-height:1.3;margin:0 8px 0 0}
.bt-work-toolbar .bt-select{width:auto;min-width:0;max-width:100%;font-size:var(--bt-font-body);text-overflow:ellipsis}
.bt-board-modes{display:flex;flex-wrap:wrap;min-width:0;max-width:100%;gap:2px;padding:3px;background:var(--bt-sidebar);border:1px solid var(--bt-line);border-radius:var(--bt-radius-row);margin-inline-start:auto}
.bt-board-modes button{min-height:32px;padding:4px 12px;font:500 var(--bt-font-body)/1.4 var(--bt-font);color:var(--bt-ink-2);border:0;background:transparent;border-radius:var(--bt-radius-input);cursor:pointer}
.bt-board-modes button:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-board-modes button[aria-pressed=true]{background:var(--bt-active);color:var(--bt-accent-text)}
.bt-board-filters .bt-work-search{flex:1 1 180px;min-width:140px;width:auto;max-width:100%}
.bt-board-more .bt-select{flex:1 1 140px}
.bt-board-message,.bt-board-footer,.bt-work-empty{color:var(--bt-ink-2)}
.bt-board-message{margin:0;font-size:var(--bt-font-small)}
.bt-work-results{flex:1;min-height:0;min-width:0;overflow:auto;overflow-anchor:none;overscroll-behavior:contain;scroll-padding:12px;scrollbar-gutter:stable;padding:4px var(--bt-board-gutter) max(32px,env(safe-area-inset-bottom,0px))}
.bt-work-results>.bt-main-error{display:flex;align-items:center;gap:12px;overflow-wrap:anywhere;padding-block:12px}
.bt-work-empty{display:flex;flex-direction:column;align-items:center;gap:12px;padding-block:10vh;text-align:center}
.bt-work-empty p{margin:0}
.bt-work-group{min-width:0}
.bt-work-board-item{display:grid;align-items:start;grid-template-columns:minmax(0,1fr);gap:12px;padding:16px 12px;overflow-wrap:anywhere;scroll-margin-block:8px}
.bt-work-board-item>*{min-width:0}
.bt-board-list .bt-work-board-item{grid-template-columns:minmax(0,1fr) minmax(0,1.35fr) minmax(150px,.56fr);column-gap:20px}
:where([data-history-version]) .bt-board-list .bt-work-board-item{grid-template-columns:minmax(0,1fr) minmax(0,1.5fr)}
.bt-work-board-item[data-selected=true]{background:var(--bt-active);box-shadow:inset 3px 0 var(--bt-accent)}
.bt-board-list .bt-work-board-item+.bt-work-board-item{border-top:1px solid var(--bt-line)}
.bt-board-summary{display:grid;gap:4px}
.bt-board-summary h3,.bt-work-group h2{margin:0;font-size:var(--bt-font-body);font-weight:600;line-height:1.5}
.bt-board-status,.bt-board-origin,.bt-board-facts time{font-size:var(--bt-font-small);color:var(--bt-ink-2);margin:0}
.bt-board-status{display:flex;align-items:center;gap:4px 12px;flex-wrap:wrap;font-variant-numeric:tabular-nums}
.bt-board-status [role=status]{font-weight:500;color:var(--bt-accent-text)}
.bt-board-status [data-mark=idle]{color:var(--bt-ink-2)}
.bt-board-status [data-mark=alert]{color:var(--bt-danger,var(--bt-ink))}
.bt-board-facts{display:grid;grid-template-columns:fit-content(36%) minmax(0,1fr);gap:6px 12px;margin:0}
.bt-board-facts dt{color:var(--bt-ink-2)}
.bt-board-facts dd{margin:0;white-space:pre-wrap}
.bt-board-facts time{display:block;font-variant-numeric:tabular-nums}
.bt-board-row-actions{align-items:flex-start}
.bt-board-row-actions:empty{display:none}
.bt-work-board button.bt-soft{height:auto;white-space:normal;max-width:100%;min-height:34px;overflow-wrap:anywhere}
.bt-work-board-item .bt-q-dock,.bt-work-board-item>ul{grid-column:1/-1;margin:0;width:100%;box-sizing:border-box;max-width:none}
.bt-work-board-item>ul{padding-inline-start:20px;color:var(--bt-ink-2)}
.bt-work-actions{align-items:flex-start}
.bt-work-actions form{display:grid;gap:8px;flex-basis:100%;min-width:0;justify-items:start}
.bt-work-actions label,.bt-work-actions textarea{box-sizing:border-box;width:100%;min-width:0}
.bt-work-actions textarea{min-height:80px;resize:vertical}
.bt-work-actions p{margin:0}
.bt-work-actions .bt-main-error{display:block}
.bt-board-columns{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(244px,1fr);align-items:start;gap:14px;padding-top:8px}
.bt-board-columns h2{display:flex;align-items:center;gap:8px;padding:4px 2px 10px}
.bt-board-columns h2 span{font-weight:400;font-variant-numeric:tabular-nums;color:var(--bt-ink-2)}
.bt-board-columns .bt-work-board-item{background:var(--bt-card);border:1px solid var(--bt-line-2);border-radius:var(--bt-radius-row);padding:14px}
.bt-board-columns .bt-work-board-item+.bt-work-board-item{margin-top:10px}
.bt-board-columns .bt-board-facts{grid-template-columns:minmax(0,1fr);gap:2px}
.bt-board-columns .bt-board-facts dt{font-size:var(--bt-font-small)}
.bt-board-columns .bt-board-facts dd+dt{margin-top:4px}
.bt-work-board-item:has(.bt-work-open[aria-current=true]),.bt-brief-item:has(.bt-work-open[aria-current=true]){background:var(--bt-active);box-shadow:inset 3px 0 var(--bt-accent)}
.bt-board-footer{flex:none;padding:10px var(--bt-board-gutter);border-top:1px solid var(--bt-line);font-size:var(--bt-font-small);font-variant-numeric:tabular-nums}
.bt-board-pager{margin-inline-start:auto}
.bt-board-pager button{display:inline-flex;align-items:center;gap:4px}
.bt-work-board :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
@container bt-board (width < 880px){
  .bt-board-list .bt-work-board-item{grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);padding-inline:4px}
  .bt-board-list .bt-board-row-actions{grid-column:1/-1}
  .bt-board-list .bt-work-actions{flex:1}
  .bt-work-toolbar{gap:8px;padding-block:10px}
}
@container bt-board (width < 640px){
  .bt-board-modes{margin-inline-start:0;flex-basis:100%}
  .bt-board-modes button{flex:1 0 auto;padding-inline:8px}
  .bt-board-list .bt-work-board-item{grid-template-columns:minmax(0,1fr)}
  .bt-board-filters .bt-select{flex:1}
}
` + WORK_GRAPH_CSS + WORK_TIMELINE_CSS
