export const WORK_GRAPH_CSS = `
.bt-work-graph{min-width:0;container:bt-graph / inline-size;color:var(--bt-ink);font:400 var(--bt-font-body)/1.5 var(--bt-font);overflow-wrap:anywhere;scroll-padding-block:64px 20px;--graph-line:color-mix(in srgb,var(--bt-ink-2) 46%,var(--bt-board-paper))}
dialog.bt-work-graph{box-sizing:border-box;border:0;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0 clamp(24px,4vw,72px) 32px;background:var(--bt-board-soft);overflow:auto;overscroll-behavior:contain}
.bt-work-graph small,.bt-graph-impact,.bt-graph-edge,.bt-work-graph>p{font-size:var(--bt-font-small);font-variant-numeric:tabular-nums;color:var(--bt-ink-2)}
.bt-work-graph :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-plan-evidence{display:grid;gap:6px;min-width:0;font-size:var(--bt-font-small);overflow-wrap:anywhere}
.bt-plan-evidence small{font-size:inherit;color:var(--bt-ink-2)}
.bt-plan-evidence [data-blocker]{color:var(--bt-warn,var(--bt-ink-2))}
.bt-plan-evidence .bt-graph-jump,.bt-return-to-branch{color:var(--bt-accent-text);text-align:start;white-space:normal;max-width:100%;overflow-wrap:anywhere;cursor:pointer}
.bt-return-to-branch{align-self:flex-start;margin-inline:var(--bt-board-gutter)}
.bt-plan-evidence button:focus-visible,.bt-return-to-branch:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-graph-tools,.bt-graph-group header,.bt-graph-origin,.bt-graph-flow,.bt-graph-link,.bt-graph-actions{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.bt-graph-tools{justify-content:flex-end;gap:4px;padding-bottom:12px}
.bt-graph-tools .bt-soft{background:transparent;border-color:transparent;color:var(--bt-ink-2);font-size:13px}
.bt-graph-tools .bt-soft:hover{color:var(--bt-ink);background:var(--bt-board-hover)}
.bt-graph-tools [aria-pressed=true]{background:var(--bt-board-selected);color:var(--bt-accent-text)}
dialog.bt-work-graph .bt-graph-tools{position:sticky;top:0;padding-block:12px;background:var(--bt-board-soft);z-index:2}
.bt-work-graph>p{margin:0 0 12px}
.bt-graph-group{min-width:0;background:var(--bt-board-paper);border:1px solid var(--bt-line);border-radius:var(--bt-radius-card);padding:16px 20px}
.bt-graph-group+.bt-graph-group{margin-top:20px}
.bt-graph-group header{gap:4px 16px;padding-bottom:8px;border-bottom:1px solid var(--bt-line)}
.bt-graph-group h2{margin:0;font-size:var(--bt-font-large);font-weight:600;line-height:1.4;min-width:0;text-wrap:pretty}
.bt-graph-group button{box-sizing:border-box;min-height:34px;min-width:0;max-width:100%;font:inherit;cursor:pointer;text-align:start;overflow-wrap:anywhere;white-space:normal;border-radius:var(--bt-radius-input)}
.bt-graph-group button:disabled{cursor:default}
.bt-graph-group h2 button,.bt-graph-jump{display:inline-flex;align-items:center;gap:8px;background:transparent;border:0;color:inherit;padding:4px 8px}
.bt-graph-group h2 button{margin-inline-start:-8px}
.bt-graph-group h2 button small{font-weight:400;flex:none}
.bt-graph-group h2 button span{color:var(--bt-ink-2)}
.bt-graph-origin{margin-top:12px;width:fit-content;max-width:100%;flex-direction:row-reverse}
.bt-graph-origin .bt-graph-edge i{transform:rotate(180deg)}
.bt-graph-branches{position:relative;margin:0;padding:0;list-style:none}
.bt-graph-branch{position:relative;min-width:0;padding:12px 0 4px;scroll-margin:64px 0 16px;--route-width:44px}
.bt-graph-branch:last-child{padding-bottom:0}
.bt-graph-branches[data-routed=true] .bt-graph-branch{padding-inline-start:24px}
.bt-graph-branches[data-routed=true] .bt-graph-branch::before{content:'';position:absolute;inset-inline-start:20px;top:0;bottom:0;border-inline-start:1px solid var(--graph-line)}
.bt-graph-branches[data-routed=true] .bt-graph-branch:last-child::before{height:52px}
.bt-graph-flow{flex-wrap:nowrap;gap:8px;margin-bottom:4px}
.bt-graph-node{display:grid;grid-template-columns:minmax(0,1fr);align-content:center;gap:4px;background:var(--bt-board-paper);color:var(--bt-ink);border:1px solid var(--bt-board-edge);padding:8px 12px}
.bt-graph-group .bt-graph-role{font-weight:600;background:var(--bt-board-soft);border-color:transparent;width:fit-content}
.bt-graph-group .bt-graph-role[data-role=main]{color:var(--bt-accent-text);background:var(--bt-board-selected)}
.bt-graph-flow .bt-graph-role,.bt-graph-flow .bt-graph-ticket{flex:0 1 132px;min-height:60px;background:var(--bt-board-soft);border-color:transparent}
.bt-graph-group .bt-graph-role[data-role=worker]{color:var(--bt-green)}
.bt-graph-group .bt-graph-ticket{background:transparent;border-color:var(--bt-line)}
.bt-graph-role small,.bt-graph-ticket small{font-weight:400;font-variant-numeric:tabular-nums}
.bt-graph-work{flex:1 1 180px;min-height:60px}
.bt-graph-work strong{font-weight:600;font-size:var(--bt-font-heading);line-height:1.4}
.bt-graph-work small{display:flex;align-items:center;gap:6px}
.bt-graph-work small::before{content:'';flex:none;width:6px;height:6px;border-radius:50%;background:currentColor}
.bt-graph-node:enabled:hover{background:var(--bt-board-hover);border-color:var(--bt-board-edge)}
.bt-graph-group .bt-graph-work[aria-current=true]{background:var(--bt-board-selected);border-color:var(--bt-accent);box-shadow:var(--bt-board-selection)}
.bt-graph-work[aria-current=true] strong{color:var(--bt-accent-text)}
.bt-graph-ticket span{font-weight:600}
.bt-graph-edge{display:inline-flex;flex-direction:column;align-items:stretch;gap:4px;min-width:36px;max-width:19%;text-align:center;flex:none}
.bt-graph-edge i{display:block;position:relative;border-top:1px solid currentColor;color:var(--graph-line)}
.bt-graph-edge i::after{content:'';position:absolute;right:0;top:-4px;width:6px;height:6px;border-top:1px solid currentColor;border-right:1px solid currentColor;transform:rotate(45deg)}
.bt-graph-origin .bt-graph-edge{max-width:none}
.bt-graph-flow>.bt-graph-edge:first-child{width:var(--route-width)}
.bt-graph-edge[data-relation=dependency] i{border-top-style:dashed}
.bt-graph-edge[data-relation=subscription] i{border-top:2px dotted currentColor}
.bt-graph-edge[data-relation=result] i{border-top:3px double currentColor}
.bt-graph-edge[data-relation=result] i::after{top:-5px}
.bt-graph-branch[data-selected=true] .bt-graph-flow .bt-graph-edge i,
.bt-graph-branch:focus-within .bt-graph-flow .bt-graph-edge i{color:var(--bt-accent)}
.bt-graph-link{gap:4px 8px;color:var(--bt-ink-2);padding-block:4px;font-size:13px}
.bt-graph-link>*{min-width:0;max-width:100%}
.bt-graph-branch:has(.bt-graph-flow>.bt-graph-edge:first-child)>:is(.bt-graph-link,.bt-graph-actions,small){margin-inline-start:calc(var(--route-width) + 8px)}
.bt-graph-branch>small{display:block;padding-block:4px}
.bt-graph-actions{gap:4px 12px}
.bt-graph-actions .bt-graph-link,.bt-graph-sources{padding:0}
.bt-graph-sources,.bt-graph-actions .bt-graph-link{column-gap:8px}
.bt-graph-actions .bt-graph-edge{max-width:none}
.bt-graph-report summary{display:inline-flex;align-items:center;gap:8px;cursor:pointer;color:var(--bt-ink-2);min-height:34px;border-radius:var(--bt-radius-input);padding-inline:8px}
.bt-graph-report summary:hover{background:var(--bt-board-hover);color:var(--bt-ink)}
.bt-graph-report summary::before{content:'';width:5px;height:5px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;rotate:-45deg}
.bt-graph-report[open] summary::before{rotate:45deg}
.bt-graph-report small{display:block;user-select:text;padding:4px 8px}
.bt-graph-link[data-dependency=failed] .bt-graph-impact,.bt-graph-work [data-mark=alert]{color:var(--bt-danger)}
.bt-graph-link[data-dependency=satisfied] .bt-graph-impact,.bt-graph-work [data-mark=done]{color:var(--bt-green,var(--bt-accent-text))}
.bt-graph-work [data-mark=working]{color:var(--bt-accent-text)}
.bt-graph-work [data-mark=waiting]{color:var(--bt-warn,var(--bt-ink-2))}
.bt-graph-group .bt-graph-jump{font-size:13px;color:var(--bt-accent-text);vertical-align:middle}
.bt-graph-group .bt-graph-original{color:var(--bt-ink-2);margin-inline-start:auto}
.bt-graph-group :is(h2 button,.bt-graph-jump):hover{background:var(--bt-board-hover);color:var(--bt-ink)}
.bt-graph-group .bt-graph-jump:hover{text-decoration:underline;text-underline-offset:3px}
.bt-graph-group :is(small,span,strong,.bt-graph-link,h2):empty{display:none}
.bt-work-graph[data-ordered=true] .bt-graph-branches{list-style:decimal;padding-inline-start:24px}
.bt-work-graph[data-ordered=true] .bt-graph-branch{padding:12px 4px}
.bt-work-graph[data-ordered=true] .bt-graph-branch::marker{font-size:13px;color:var(--bt-ink-2);font-variant-numeric:tabular-nums}
.bt-work-graph[data-ordered=true] .bt-graph-branch::before{display:none}
.bt-work-graph[data-ordered=true] .bt-graph-branch+.bt-graph-branch{border-top:1px solid var(--bt-line)}
@container bt-graph (width < 800px){
  .bt-graph-flow .bt-graph-role,.bt-graph-flow .bt-graph-ticket{flex-basis:108px;padding-inline:8px}
  .bt-graph-branch{--route-width:40px}
}
@container bt-graph (width < 600px){
  .bt-graph-group{padding:12px}
  .bt-graph-flow{display:grid;grid-template-columns:fit-content(32%) minmax(0,1fr)}
  .bt-graph-flow>.bt-graph-node{grid-column:2;width:100%;max-width:100%}
  .bt-graph-flow>.bt-graph-work:first-child{grid-column:1/-1}
  .bt-graph-flow .bt-graph-edge{grid-column:1;max-width:100%}
  .bt-graph-branch:has(.bt-graph-flow>.bt-graph-edge:first-child)>:is(.bt-graph-link,.bt-graph-actions,small){margin-inline-start:0}
  .bt-graph-group .bt-graph-original{margin-inline-start:0}
  .bt-graph-link{align-items:baseline}
  .bt-graph-branches[data-routed=true] .bt-graph-branch{padding-inline-start:16px}
  .bt-graph-branches[data-routed=true] .bt-graph-branch::before{inset-inline-start:12px}
}
@media(prefers-reduced-motion:no-preference){
  body:not([data-bt-motion=quiet]) .bt-graph-report summary::before{transition:rotate var(--bt-duration-base,160ms) var(--bt-ease-out,ease-out)}
  body:not([data-bt-motion=quiet]) :is(.bt-graph-node,.bt-graph-jump,.bt-graph-edge i){transition:background-color var(--bt-duration-fast,120ms),color var(--bt-duration-base,160ms),border-color var(--bt-duration-fast,120ms),box-shadow var(--bt-duration-base,160ms)}
  body:not([data-bt-motion=quiet]) .bt-graph-group .bt-graph-branches{animation:bt-surface-enter var(--bt-duration-fast) var(--bt-ease-out)}
}
`
