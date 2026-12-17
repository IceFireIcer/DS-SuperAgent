export const WORK_GRAPH_CSS = `
.bt-work-graph{min-width:0;container:bt-graph / inline-size;color:var(--bt-ink);font:400 var(--bt-font-body)/1.5 var(--bt-font);overflow-wrap:anywhere;scroll-padding-block:64px 20px}
dialog.bt-work-graph{box-sizing:border-box;border:0;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0 clamp(24px,5vw,88px) 36px;background:var(--bt-card);overflow:auto;overscroll-behavior:contain}
.bt-work-graph small,.bt-graph-impact,.bt-graph-edge,.bt-work-graph>p{font-size:var(--bt-font-small);font-variant-numeric:tabular-nums;color:var(--bt-ink-2)}
.bt-work-graph :focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-graph-tools,.bt-graph-group header,.bt-graph-origin,.bt-graph-flow,.bt-graph-link{display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap}
.bt-graph-tools{justify-content:flex-end;padding:10px 0}
dialog.bt-work-graph .bt-graph-tools{position:sticky;top:0;background:var(--bt-card);z-index:1;border-bottom:1px solid var(--bt-line)}
.bt-graph-group{padding-block:10px 20px;min-width:0}
.bt-graph-group+.bt-graph-group{border-top:1px solid var(--bt-line);padding-top:18px}
.bt-graph-group h2{margin:0;font-size:var(--bt-font-body);font-weight:600;min-width:0}
.bt-graph-group button{box-sizing:border-box;min-height:34px;min-width:0;max-width:100%;font:inherit;cursor:pointer;text-align:start;overflow-wrap:anywhere;white-space:normal;border-radius:var(--bt-radius-input)}
.bt-graph-group h2 button,.bt-graph-jump{display:inline-flex;align-items:center;gap:8px;background:transparent;border:0;color:inherit;padding:2px 4px}
.bt-graph-group h2 button small{font-weight:400;flex:none}
.bt-graph-origin{margin-top:12px;width:fit-content;max-width:100%;flex-direction:row-reverse}
.bt-graph-origin .bt-graph-edge i{transform:rotate(180deg)}
.bt-graph-branches{position:relative;margin:0;padding:0;list-style:none}
.bt-graph-branch{position:relative;min-width:0;padding:14px 8px 4px;scroll-margin:60px 0 16px}
.bt-graph-branches[data-routed=true] .bt-graph-branch{padding-inline-start:36px}
.bt-graph-branches[data-routed=true] .bt-graph-branch:before{content:'';position:absolute;inset-inline-start:20px;top:0;bottom:0;border-inline-start:2px solid var(--bt-line-2)}
.bt-graph-branches[data-routed=true] .bt-graph-branch:last-child:before{height:44px}
.bt-graph-flow{gap:8px}
.bt-graph-node{background:var(--bt-card);color:var(--bt-ink);border:1px solid var(--bt-line-2);padding:8px 12px;display:grid;gap:2px}
.bt-graph-group .bt-graph-role{font-weight:600;background:var(--bt-sidebar);width:fit-content}
.bt-graph-flow .bt-graph-role{max-width:24%}
.bt-graph-role small{font-weight:400}
.bt-graph-work{flex:1 1 160px}
.bt-graph-work strong{font-weight:600}
.bt-graph-work[aria-current=true]{border-color:var(--bt-accent);box-shadow:inset 3px 0 var(--bt-accent);background:var(--bt-active)}
.bt-graph-group .bt-graph-ticket{flex:0 1 140px}
.bt-graph-ticket span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.bt-graph-edge{display:inline-flex;flex-direction:column;align-items:stretch;gap:4px;min-width:36px;text-align:center;flex:none}
.bt-graph-edge i{display:block;position:relative;border-top:2px solid currentColor}
.bt-graph-edge i:after{content:'';position:absolute;right:0;top:-5px;width:6px;height:6px;border-top:2px solid currentColor;border-right:2px solid currentColor;transform:rotate(45deg)}
.bt-graph-edge[data-relation=dependency] i{border-top-style:dashed}
.bt-graph-edge[data-relation=subscription] i{border-top-style:dotted}
.bt-graph-edge[data-relation=result] i{border-top:4px double currentColor}
.bt-graph-edge[data-relation=result] i:after{top:-6px}
.bt-graph-link{padding:6px 0;gap:6px 10px;color:var(--bt-ink-2)}
.bt-graph-link>*{min-width:0;max-width:100%}
.bt-graph-link[data-dependency=failed] .bt-graph-impact,.bt-graph-work [data-mark=alert]{color:var(--bt-danger)}
.bt-graph-link[data-dependency=satisfied] .bt-graph-impact,.bt-graph-work [data-mark=done],.bt-graph-group .bt-graph-jump{color:var(--bt-accent-text)}
.bt-graph-group .bt-graph-jump{font-size:var(--bt-font-small);text-decoration:underline;text-underline-offset:3px}
.bt-graph-group button:hover:enabled{background:var(--bt-hover)}
.bt-work-graph[data-ordered=true] .bt-graph-branches{list-style:decimal;padding-inline-start:24px}
.bt-work-graph[data-ordered=true] .bt-graph-branch{padding-inline-start:4px}
.bt-work-graph[data-ordered=true] .bt-graph-branch:before{display:none}
.bt-work-graph[data-ordered=true] .bt-graph-branch+.bt-graph-branch{border-top:1px solid var(--bt-line)}
.bt-work-graph[data-ordered=true] .bt-graph-ticket span{white-space:normal;overflow-wrap:anywhere}
@container bt-graph (width < 700px){
  .bt-graph-flow{display:grid;grid-template-columns:fit-content(36%) minmax(0,1fr)}
  .bt-graph-flow>.bt-graph-node{grid-column:2;width:100%;max-width:100%}
  .bt-graph-flow>.bt-graph-work:first-child{grid-column:1/-1}
  .bt-graph-flow .bt-graph-edge{grid-column:1}
  .bt-graph-link{align-items:baseline}
}
`
