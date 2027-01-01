export const WORK_TIMELINE_CSS = `
.bt-work-board[data-work-view=timeline] .bt-work-results{display:flex;flex-direction:column;overflow:auto;padding-block:8px 12px}
.bt-timeline{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0;--timeline-key:184px;color:var(--bt-ink);font-size:var(--bt-font-body);overflow:auto;overscroll-behavior:contain}
.bt-work-board[data-history-locked] .bt-timeline{overflow:auto}
.bt-work-board[data-history-locked] .bt-timeline-reading{flex:none}
.bt-work-board[data-history-locked] .bt-timeline-scroll{min-height:8rem}
.bt-timeline+.bt-work-history-facts{flex:none;min-height:0;max-height:45%;overflow:auto;overscroll-behavior:contain;scroll-padding:12px;scrollbar-gutter:stable}
.bt-timeline-tools{display:flex;align-items:center;flex-wrap:wrap;gap:4px;padding:4px 0 12px}
.bt-timeline-tools .bt-soft{background:transparent;border-color:transparent;color:var(--bt-ink-2);padding-inline:12px;font-size:13px}
.bt-timeline-tools .bt-soft:enabled:hover{background:var(--bt-board-hover);color:var(--bt-ink)}
.bt-timeline-tools .bt-soft[aria-pressed=true]{background:var(--bt-board-selected);color:var(--bt-accent-text);font-weight:600}
.bt-timeline-tools span{margin-inline:auto 8px;color:var(--bt-ink-2);font-variant-numeric:tabular-nums;font-size:13px}
.bt-timeline-scroll{overflow:auto;overscroll-behavior:contain;overflow-anchor:none;min-height:8rem;flex:1;scroll-padding:48px 12px 12px calc(var(--timeline-key) + 12px);border-radius:var(--bt-radius-card);border:1px solid var(--bt-line);background:var(--bt-board-paper);isolation:isolate}
.bt-timeline-scroll:has(.bt-timeline-sequence){scroll-padding:8px}
.bt-timeline-plot{min-width:calc(var(--timeline-key) + 900px);--timeline-width:80%}
.bt-timeline-plot[data-untimed=true]{min-width:calc(var(--timeline-key) + 1080px);--timeline-width:66.6667%}
.bt-timeline-axis,.bt-timeline-lane{display:grid;grid-template-columns:var(--timeline-key) minmax(0,1fr);position:relative;border-bottom:1px solid var(--bt-line)}
.bt-timeline-key,.bt-timeline-axis{background:var(--bt-board-paper);position:sticky;z-index:2}
.bt-timeline-axis{top:0;z-index:3;color:var(--bt-ink-2);font-size:var(--bt-font-small);font-weight:500;font-variant-numeric:tabular-nums}
.bt-timeline-axis,.bt-timeline-axis .bt-timeline-key{background:var(--bt-board-soft)}
.bt-timeline-key{left:0;display:grid;grid-template-columns:minmax(0,1fr);align-content:center;gap:2px;min-width:0;padding:10px 16px;border-inline-end:1px solid var(--bt-line)}
.bt-timeline-key strong{font-size:var(--bt-font-small);color:var(--timeline-color)}
.bt-timeline-key span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.bt-timeline-key strong,.bt-timeline-sequence strong{font-weight:600}
.bt-timeline-key strong::before,.bt-timeline-sequence strong::before{display:inline-block;width:7px;height:7px;vertical-align:2px;margin-inline-end:8px;border-radius:50%;content:'';background:var(--timeline-color)}
.bt-timeline small{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-timeline-track{position:relative;width:var(--timeline-width);margin-left:6px;min-height:40px}
.bt-timeline-axis .bt-timeline-track span{position:absolute;top:50%;transform:translateY(-50%);padding-inline:6px;max-width:24%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-timeline-track i{position:absolute;inset-block:0;border-left:1px dashed var(--bt-line)}
.bt-timeline [data-role=main]{--timeline-color:var(--bt-accent-text)}
.bt-timeline [data-role=router]{--timeline-color:var(--bt-ink-2)}
.bt-timeline [data-role=worker]{--timeline-color:var(--bt-green,var(--bt-ink))}
.bt-timeline-lane:is(:hover,:focus-within),.bt-timeline-lane:is(:hover,:focus-within) .bt-timeline-key{background:var(--bt-board-soft)}
.bt-timeline-lane[data-selected=true],.bt-timeline-lane[data-selected=true] .bt-timeline-key{background:var(--bt-board-selected)}
.bt-timeline-lane[data-selected=true] .bt-timeline-key{box-shadow:var(--bt-board-selection)}
.bt-timeline-lane[data-selected=true] .bt-timeline-key span{color:var(--bt-accent-text);font-weight:500}
.bt-timeline-mark,.bt-timeline-sequence button{color:var(--bt-ink);font:inherit;text-align:start;background:transparent;border:0;cursor:pointer;border-radius:var(--bt-radius-input);box-sizing:border-box}
.bt-timeline-mark{position:absolute;display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:154px;height:40px;padding:0 6px 0 14px;line-height:1.2;border-radius:var(--bt-radius-menu-item);background:color-mix(in srgb,var(--timeline-color) 9%,var(--bt-board-paper))}
.bt-timeline-mark span,.bt-timeline-mark small{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-timeline-mark span{font-size:13px;font-weight:500}
.bt-timeline-mark small{font-variant-numeric:tabular-nums}
.bt-timeline-mark::before{position:absolute;content:'';left:0;top:5px;height:30px;border-left:3px solid var(--timeline-color);border-radius:var(--bt-radius-tag)}
.bt-timeline-mark[data-type=point]{background:transparent}
.bt-timeline-mark[data-type=point]::before{width:7px;height:7px;top:10px;transform:rotate(45deg);border:0;border-radius:var(--bt-radius-hairline);background:var(--timeline-color)}
.bt-timeline-mark[data-type=interval]::after{position:absolute;content:'';inset:0 auto 0 0;width:var(--span);border-top:3px solid var(--timeline-color);pointer-events:none}
.bt-timeline-mark[data-ongoing=true]::after{border-top-style:dashed}
.bt-timeline-mark[data-historical=true]{--timeline-color:var(--bt-ink-2);color:var(--bt-ink-2)}
.bt-timeline-mark:hover,.bt-timeline-sequence button:hover{background:var(--bt-board-hover)}
.bt-timeline [aria-current=true]{background:var(--bt-board-selected);color:var(--bt-accent-text)}
.bt-timeline-mark[aria-current=true]{box-shadow:inset 0 0 0 1px var(--bt-accent)}
.bt-timeline button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:1px;z-index:1}
.bt-timeline-sequence{list-style:none;margin:0;padding:4px}
.bt-timeline-sequence li+li{border-top:1px solid var(--bt-line)}
.bt-timeline-sequence button{width:100%;display:grid;align-items:baseline;gap:4px 16px;grid-template-columns:minmax(0,1fr) minmax(0,1.35fr);padding:12px 16px;overflow-wrap:anywhere}
.bt-timeline-sequence span:nth-child(2){font-weight:500}
.bt-timeline-sequence span:nth-child(3){color:var(--bt-ink-2);font-variant-numeric:tabular-nums;font-size:var(--bt-font-small)}
.bt-timeline-sequence button[aria-current=true]{box-shadow:var(--bt-board-selection)}
.bt-timeline>p{margin:4px 0 8px;color:var(--bt-ink-2);font-size:13px;overflow-wrap:anywhere}
.bt-timeline .bt-timeline-reading{max-height:5.4em;overflow:auto;overscroll-behavior:contain;line-height:1.5;margin:8px 0 0;padding:4px 8px;border-inline-start:2px solid var(--bt-accent);flex-shrink:0}
.bt-timeline :is(small,span,strong,p):empty{display:none}
@container bt-board (width >= 1024px){
  .bt-timeline-sequence button{grid-template-columns:minmax(0,1.3fr) minmax(0,1.08fr) minmax(0,1fr) minmax(0,.8fr);align-items:center;padding-block:16px}
}
@container bt-board (width < 760px){
  .bt-timeline{--timeline-key:156px}
  .bt-timeline-tools .bt-soft{padding-inline:8px;font-size:13px}
  .bt-timeline-tools span{margin-inline-end:0}
  .bt-timeline-sequence button{padding-inline:12px;gap:4px 12px}
}
@container bt-board (width < 560px){
  .bt-timeline-tools span{flex-basis:100%;order:1}
  .bt-timeline-sequence button{grid-template-columns:minmax(0,1fr)}
}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-timeline-scroll>:is(.bt-timeline-sequence,.bt-timeline-plot){animation:bt-surface-enter var(--bt-duration-fast) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) :is(.bt-timeline-key,.bt-timeline-lane,.bt-timeline-mark,.bt-timeline-sequence button){transition:background-color var(--bt-duration-base,160ms) var(--bt-ease-out,ease-out),box-shadow var(--bt-duration-base,160ms),color var(--bt-duration-fast,120ms)}
  body:not([data-bt-motion=quiet]) .bt-timeline-mark[data-type=point]::before{transition:scale var(--bt-duration-base,160ms) var(--bt-ease-spring,ease-out)}
  body:not([data-bt-motion=quiet]) .bt-timeline-mark[data-type=point]:is(:hover,:focus-visible,[aria-current=true])::before{scale:1.3}
}
`
