import { WORK_GRAPH_CSS } from './work-graph-styles.js'
import { WORK_TIMELINE_CSS } from './work-timeline-styles.js'

export const WORK_BOARD_CSS = `
.bt-work-board{
  --bt-board-gutter:clamp(16px,2vw,24px);
  --bt-board-paper:var(--bt-surface-raised,var(--bt-card));
  --bt-board-soft:var(--bt-surface-soft,var(--bt-sidebar));
  --bt-board-hover:var(--bt-surface-hover,var(--bt-hover));
  --bt-board-tint:var(--bt-accent-soft,var(--bt-active));
  --bt-board-selected:color-mix(in srgb,var(--bt-accent) 9%,var(--bt-board-paper));
  --bt-board-selection:inset 3px 0 var(--bt-accent);
  --bt-board-edge:var(--bt-line-2);
  --bt-board-shadow:var(--bt-shadow-sm,var(--bt-card-shadow,none));
  flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;container:bt-board / inline-size;
  color:var(--bt-ink);background:var(--bt-main);font:400 var(--bt-font-body)/1.5 var(--bt-font)
}
.bt-work-board :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-work-board button.bt-soft{height:auto;white-space:normal;max-width:100%;min-height:34px;overflow-wrap:anywhere}
.bt-work-toolbar{
  display:grid;grid-template-columns:minmax(0,1fr);flex:none;gap:16px;box-sizing:border-box;
  max-height:40%;overflow:auto;overscroll-behavior:contain;padding:20px var(--bt-board-gutter) 16px;
  background:var(--bt-main);border-bottom:1px solid var(--bt-line)
}
.bt-work-toolbar:has(+.bt-work-history-controls){padding-bottom:8px;border-bottom:0}
.bt-work-board .bt-work-history-controls{background:var(--bt-main)}
.bt-work-board .bt-work-history-controls .bt-soft{border-color:transparent}
.bt-board-heading,.bt-board-filters,.bt-board-footer,.bt-board-pager,.bt-board-row-actions,.bt-work-actions,.bt-board-empty-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.bt-board-heading h1{font-size:var(--bt-font-page);font-weight:600;line-height:1.3;margin:0 4px 0 0}
.bt-board-modes{display:flex;flex-wrap:wrap;min-width:0;max-width:100%;gap:4px;margin-inline-start:auto}
.bt-board-modes button,.bt-board-filters button,.bt-board-pager button{display:inline-flex;align-items:center;justify-content:center;gap:6px}
.bt-board-modes button{
  position:relative;flex:auto;min-height:36px;padding:4px 12px;font:500 var(--bt-font-body)/1.4 var(--bt-font);
  color:var(--bt-ink-2);border:0;background:transparent;border-radius:var(--bt-radius-input);cursor:pointer
}
.bt-board-modes button::after{
  content:'';position:absolute;inset:auto 12px 0;height:2px;background:var(--bt-accent);
  border-radius:var(--bt-radius-pill);transform:scaleX(0);opacity:0
}
.bt-board-modes button:hover{color:var(--bt-ink);background:var(--bt-board-hover)}
.bt-board-modes button[aria-pressed=true]{color:var(--bt-accent-text)}
.bt-board-modes button[aria-pressed=true]::after{transform:scaleX(1);opacity:1}
.bt-board-select,.bt-board-search{display:flex;align-items:center;position:relative;min-width:0;max-width:100%;color:var(--bt-ink-2)}
.bt-board-search>svg{position:absolute;inset-inline-start:12px;pointer-events:none;width:16px;height:16px}
.bt-board-search{flex:1 1 164px}
.bt-board-select>.bt-choice{width:100%}
.bt-work-toolbar :is(.bt-work-search,.bt-select){width:100%;height:36px;min-width:0;max-width:100%;background:var(--bt-board-soft);border-color:transparent;font-size:var(--bt-font-body)}
.bt-work-toolbar .bt-work-search{padding-inline-start:36px;border:1px solid var(--bt-board-edge);background:var(--bt-board-paper)}
.bt-work-toolbar .bt-select{justify-content:space-between;padding-inline:12px;cursor:pointer;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.bt-work-toolbar .bt-work-search:hover{border-color:var(--bt-control-edge)}
.bt-work-toolbar .bt-select:hover{background:var(--bt-board-hover)}
.bt-work-toolbar :is(.bt-work-search,.bt-select):focus{border-color:var(--bt-focus)}
.bt-work-toolbar .bt-board-scope{background:transparent;border-color:transparent;padding-inline-start:8px;color:var(--bt-ink-2);font-weight:500}
.bt-work-toolbar .bt-board-scope:hover{background:var(--bt-board-soft);color:var(--bt-ink);border-color:transparent}
.bt-board-select:focus-within,.bt-board-search:focus-within{color:var(--bt-accent-text)}
.bt-board-select[data-field=scope]{max-width:min(100%,240px)}
.bt-board-select[data-field=filter]{flex:0 1 184px}
.bt-board-select[data-field=sort]{flex:0 1 144px}
.bt-board-filters .bt-soft{min-height:36px;padding-inline:10px;background:var(--bt-board-soft);border-color:transparent}
.bt-board-filters .bt-board-clear{color:var(--bt-ink-2);background:transparent}
.bt-board-filters .bt-soft:hover{background:var(--bt-board-hover)}
.bt-board-filters [aria-expanded=true],.bt-board-empty-actions .bt-soft:first-child,.bt-board-footer>.bt-soft{color:var(--bt-accent-text);background:var(--bt-board-tint)}
.bt-board-filters [aria-expanded=true] svg:last-child{rotate:180deg}
.bt-board-more{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,164px),1fr));gap:8px;min-width:0}
.bt-board-message,.bt-board-footer{color:var(--bt-ink-2);font-size:var(--bt-font-small);margin:0}
.bt-work-results{flex:1;min-height:0;min-width:0;overflow:auto;overflow-anchor:none;overscroll-behavior:contain;scroll-padding:16px;scrollbar-gutter:stable;padding:16px var(--bt-board-gutter) max(24px,env(safe-area-inset-bottom,0px))}
.bt-work-results>.bt-main-error{display:flex;align-items:center;flex-wrap:wrap;gap:12px;overflow-wrap:anywhere;padding-block:12px}
.bt-work-empty{display:grid;justify-items:center;gap:12px;padding:clamp(24px,10vh,96px) 16px;text-align:center}
.bt-work-empty p{margin:0;font-weight:500;font-size:var(--bt-font-heading)}
.bt-board-empty-icon{display:grid;place-items:center;color:var(--bt-accent-text)}
.bt-board-empty-icon svg{width:28px;height:28px}
.bt-board-empty-actions{justify-content:center}
.bt-board-empty-actions:empty,.bt-board-row-actions:empty,.bt-work-actions:empty,.bt-board-summary>:empty,.bt-work-board-item>ul:not(:has(li:not(:empty))),.bt-work-board-item>ul>li:empty{display:none}

.bt-work-group{min-width:0}
.bt-board-list{background:var(--bt-board-paper);border:1px solid var(--bt-line);border-radius:var(--bt-radius-card)}
.bt-work-board-item{display:grid;align-items:start;grid-template-columns:minmax(0,1fr);gap:12px;min-width:0;padding:16px;overflow-wrap:anywhere;scroll-margin-block:8px}
.bt-work-board-item>*{min-width:0}
.bt-board-list .bt-work-board-item{grid-template-columns:minmax(0,1fr) minmax(0,1.25fr) minmax(168px,.65fr);column-gap:24px;padding:16px 20px}
.bt-board-list .bt-work-board-item:first-child{border-start-start-radius:inherit;border-start-end-radius:inherit}
.bt-board-list .bt-work-board-item:last-child{border-end-start-radius:inherit;border-end-end-radius:inherit}
.bt-board-list .bt-work-board-item+.bt-work-board-item{border-top:1px solid var(--bt-line)}
.bt-board-list .bt-work-board-item:is(:has(.bt-board-row-actions:empty),:has(.bt-work-history-facts)){grid-template-columns:minmax(0,1fr) minmax(0,1.65fr)}
.bt-board-list .bt-work-board-item:hover{background:color-mix(in srgb,var(--bt-board-hover) 45%,var(--bt-board-paper))}
.bt-board-summary{display:grid;gap:4px}
.bt-board-summary h3,.bt-work-group h2{margin:0;font-size:var(--bt-font-heading);font-weight:600;line-height:1.45;text-wrap:pretty}
.bt-board-summary h3{order:-1}
.bt-board-status,.bt-board-origin,.bt-board-facts time{font-size:var(--bt-font-small);color:var(--bt-ink-2);margin:0}
.bt-board-status{display:flex;align-items:center;gap:4px 12px;flex-wrap:wrap;font-variant-numeric:tabular-nums}
.bt-board-status [role=status]{display:inline-flex;align-items:center;gap:6px;font-weight:500;color:var(--bt-accent-text)}
.bt-board-status [role=status]::before,.bt-board-columns h2::before{content:'';flex:none;width:7px;height:7px;border-radius:50%;background:currentColor}
.bt-board-status [data-mark=idle]{color:var(--bt-ink-2)}
.bt-board-status [data-mark=alert]{color:var(--bt-danger)}
.bt-board-status [data-mark=waiting]{color:var(--bt-warn,var(--bt-ink-2))}
.bt-board-status [data-mark=done]{color:var(--bt-green,var(--bt-accent-text))}
.bt-board-facts{display:grid;grid-template-columns:fit-content(35%) minmax(0,1fr);gap:6px 12px;align-items:baseline;margin:0}
.bt-board-facts dt{color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-board-facts dd{margin:0;white-space:pre-wrap}
.bt-board-facts .bt-board-wait{color:var(--bt-warn);font-weight:500}
.bt-board-facts time{display:inline-block;margin-inline-start:8px;font-variant-numeric:tabular-nums}
.bt-board-row-actions,.bt-work-actions{align-items:flex-start;gap:4px}
.bt-board-row-actions .bt-soft{background:transparent;border-color:transparent;color:var(--bt-ink-2);padding-inline:8px;font-size:13px}
.bt-board-row-actions .bt-soft:hover{background:var(--bt-board-hover);color:var(--bt-ink)}
.bt-board-row-actions .bt-work-open{color:var(--bt-accent-text)}
.bt-board-row-actions .bt-work-open[aria-expanded=true],.bt-work-actions [aria-expanded=true],.bt-work-actions [type=submit]{background:var(--bt-board-tint);color:var(--bt-accent-text)}
.bt-work-stop .bt-soft:hover:enabled{color:var(--bt-danger);background:color-mix(in srgb,var(--bt-danger) 9%,transparent)}
.bt-work-actions form{display:grid;gap:8px;flex-basis:100%;min-width:0;justify-items:start}
.bt-work-actions label,.bt-work-actions textarea{box-sizing:border-box;width:100%;min-width:0}
.bt-work-actions textarea{min-height:80px;resize:vertical}
.bt-work-actions p{margin:0}
.bt-work-actions .bt-main-error{display:block}
.bt-work-board-item>:is(.bt-q-dock,.bt-question,.bt-main-questions,ul){grid-column:1/-1;margin:0;width:100%;box-sizing:border-box;max-width:none}
.bt-work-board-item>.bt-question{border-radius:var(--bt-radius-row);background:var(--bt-board-paper)}
.bt-work-board-item>ul{list-style:none;padding:0 0 0 12px;border-inline-start:2px solid var(--bt-line-2);color:var(--bt-ink-2);font-size:13px;white-space:pre-wrap}
.bt-work-board-item>ul>li+li{margin-top:4px}

.bt-board-columns{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(252px,1fr);align-items:start;gap:12px}
.bt-board-columns .bt-work-group{
  display:grid;grid-template-columns:minmax(0,1fr);align-items:start;gap:8px;--group-color:var(--bt-ink-3);
  padding:8px;border-radius:var(--bt-radius-card);background:var(--bt-board-soft)
}
.bt-board-columns .bt-work-group:only-child{grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))}
.bt-board-columns .bt-work-group:only-child>.bt-work-board-item:only-of-type{grid-column:1/-1}
.bt-board-columns [data-work-group=running]{--group-color:var(--bt-accent)}
.bt-board-columns [data-work-group=waiting]{--group-color:var(--bt-warn,var(--bt-ink-2))}
.bt-board-columns [data-work-group=review]{--group-color:var(--bt-green,var(--bt-accent))}
.bt-board-columns h2{display:flex;align-items:center;gap:8px;grid-column:1/-1;padding:4px 8px;min-width:0;overflow-wrap:anywhere}
.bt-board-columns h2::before{background:var(--group-color);width:8px;height:8px}
.bt-board-columns h2 span{margin-inline-start:auto;font-weight:500;font-size:13px;font-variant-numeric:tabular-nums;color:var(--bt-ink-2)}
.bt-board-columns .bt-work-board-item{
  container:bt-work-card / inline-size;grid-auto-columns:minmax(0,1.3fr);padding:14px;gap:12px;
  background:var(--bt-board-paper);border:1px solid var(--bt-line);border-radius:var(--bt-radius-row);box-shadow:var(--bt-card-shadow)
}
.bt-board-columns .bt-work-board-item:is(:hover,:focus-within){border-color:var(--bt-board-edge);box-shadow:var(--bt-board-shadow)}
.bt-board-columns .bt-board-row-actions{border-block-start:1px solid var(--bt-line);padding-top:6px}
.bt-board-columns .bt-board-facts{gap:8px 12px}
@container bt-work-card (width >= 680px){
  .bt-board-columns .bt-board-summary{grid-column:1}
  .bt-board-columns :is(.bt-board-facts,.bt-work-history-facts){grid-column:2;grid-row:1}
  .bt-board-columns .bt-work-board-item>:is(.bt-board-row-actions,.bt-q-dock,.bt-question,.bt-main-questions,ul){grid-column:1 / span 2}
}
.bt-work-board .bt-work-board-item:is([data-selected=true],:has(.bt-work-open[aria-current=true])){background:var(--bt-board-selected);box-shadow:var(--bt-board-selection)}
.bt-work-board-item[data-selected=true] .bt-board-summary h3{color:var(--bt-accent-text)}
.bt-brief-item:has(.bt-work-open[aria-current=true]){background:var(--bt-active);box-shadow:inset 3px 0 var(--bt-accent)}
.bt-board-footer{flex:none;padding:8px var(--bt-board-gutter);border-top:1px solid var(--bt-line);font-variant-numeric:tabular-nums;background:var(--bt-board-paper)}
.bt-board-pager{margin-inline-start:auto}
.bt-board-pager .bt-soft{background:transparent}
.bt-board-pager .bt-soft:hover:enabled{background:var(--bt-board-hover)}
@container bt-work-card (width < 340px){
  .bt-board-columns .bt-board-facts{grid-template-columns:minmax(0,1fr);gap:2px}
  .bt-board-columns .bt-board-facts time{display:block;margin:2px 0 0}
  .bt-board-columns .bt-board-facts dd+dt{margin-top:6px}
}
@container bt-board (width < 900px){
  .bt-board-list .bt-work-board-item{grid-template-columns:minmax(0,1fr) minmax(0,1.24fr);padding:14px 16px;gap:6px 16px}
  .bt-board-list .bt-board-row-actions{grid-column:1/-1}
  .bt-board-list .bt-work-actions{flex:1}
  .bt-work-toolbar{gap:8px;padding-block:12px}
  .bt-board-modes button{padding-inline:8px;gap:4px}
  .bt-board-select[data-field=filter]{flex-basis:168px}
  .bt-board-select[data-field=sort]{flex-basis:140px}
  .bt-board-filters{gap:6px}
  .bt-board-more{grid-template-columns:repeat(2,minmax(0,1fr))}
  .bt-board-more .bt-board-select:only-child{grid-column:1/-1}
}
@container bt-board (width < 700px){
  .bt-board-modes{margin-inline-start:0;flex-basis:100%}
  .bt-board-modes button{padding-inline:6px}
  .bt-board-filters .bt-board-select{flex:auto;width:132px}
  .bt-board-filters .bt-board-search{flex:1 1 100%}
}
@container bt-board (width < 620px){
  .bt-board-list .bt-work-board-item,.bt-board-list .bt-work-board-item:has(.bt-work-history-facts),.bt-board-list .bt-work-board-item:has(.bt-board-row-actions:empty){grid-template-columns:minmax(0,1fr)}
  .bt-board-facts{column-gap:12px}
  .bt-board-footer{gap:4px}
  .bt-board-pager{gap:4px}
}
@keyframes bt-work-reveal{from{opacity:0;translate:0 -3px}to{opacity:1;translate:0 0}}
@media (prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-work-results>:is(.bt-board-list,.bt-board-columns,.bt-work-graph,.bt-timeline){animation:bt-surface-enter var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-board-modes button::after{transition:transform var(--bt-duration-base) var(--bt-ease-out),opacity var(--bt-duration-fast)}
  body:not([data-bt-motion=quiet]) .bt-board-row-actions .bt-work-open svg:last-child{transition:translate var(--bt-duration-fast) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-board-row-actions .bt-work-open:is(:hover,:focus-visible) svg:last-child{translate:2px 0}
  body:not([data-bt-motion=quiet]) :is(.bt-board-more,.bt-history-evidence,.bt-history-source,.bt-work-actions form){animation:bt-work-reveal var(--bt-duration-enter,180ms) var(--bt-ease-out,ease-out)}
  body:not([data-bt-motion=quiet]) :is(.bt-board-filters [aria-expanded] svg:last-child,.bt-history-toggle svg,.bt-board-modes svg){transition:rotate var(--bt-duration-base,160ms) var(--bt-ease-out,ease-out),scale var(--bt-duration-base,160ms) var(--bt-ease-spring,ease-out)}
  body:not([data-bt-motion=quiet]) .bt-board-modes [aria-pressed=true] svg{scale:1.1}
  body:not([data-bt-motion=quiet]) :is(.bt-board-modes button,.bt-work-board-item,.bt-work-toolbar .bt-select,.bt-board-search input){transition:background-color var(--bt-duration-fast,120ms),color var(--bt-duration-fast,120ms),border-color var(--bt-duration-fast,120ms),box-shadow var(--bt-duration-base,160ms)}
}
` + WORK_GRAPH_CSS + WORK_TIMELINE_CSS
