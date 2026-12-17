export const COLLABORATION_OVERVIEW_CSS = `
.bt-collab{--collab-gutter:clamp(16px,2vw,32px);flex:1;display:flex;flex-direction:column;min-height:0;min-width:0;color:var(--bt-ink);font-size:var(--bt-font-body)}
.bt-collab-head,.bt-collab-meta,.bt-collab-details>div,.bt-collab .bt-main-error{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.bt-collab-head{padding:16px var(--collab-gutter) 10px}
.bt-collab-head h1{margin:0 auto 0 0;font-size:var(--bt-font-page);line-height:1.3;font-weight:600}
.bt-collab-head .bt-select{width:auto;min-width:0;max-width:100%}
.bt-collab-totals{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 24px;margin:0;padding:0 var(--collab-gutter) 12px;border-bottom:1px solid var(--bt-line)}
.bt-collab-totals>div{display:flex;align-items:baseline;gap:8px;color:var(--bt-ink-2)}
.bt-collab-totals dd{margin:0;color:var(--bt-ink);font-weight:600;font-variant-numeric:tabular-nums}
.bt-collab-notice,.bt-collab .bt-main-error{padding:8px var(--collab-gutter)}
.bt-collab-notice{font-size:var(--bt-font-small);color:var(--bt-accent-text);background:var(--bt-active)}
.bt-collab-notice:empty{display:none}
.bt-collab-list{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;scroll-padding:12px;padding:0 var(--collab-gutter) 32px}
.bt-collab-list>section{width:min(100%,960px);margin-inline:auto;overflow-wrap:anywhere}
.bt-collab-list h2{margin:22px 0 6px;color:var(--bt-ink-2);font-size:var(--bt-font-body);font-weight:600}
.bt-collab-item{padding:12px 0;scroll-margin-block:8px}
.bt-collab-item+.bt-collab-item{border-top:1px solid var(--bt-line)}
.bt-collab-lead{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:12px}
.bt-collab-lead h3{margin:0;font-size:var(--bt-font-body);font-weight:600;line-height:1.5}
.bt-collab-lead h3 button{display:flex;align-items:baseline;gap:10px;text-align:start;background:transparent;color:inherit;font:inherit;cursor:pointer;min-height:32px;width:100%;border:0;padding:5px;border-radius:var(--bt-radius-row);overflow-wrap:anywhere}
.bt-collab-lead h3 button:hover{background:var(--bt-hover)}
.bt-collab-lead h3 button::before{content:'';width:6px;height:6px;flex:none;align-self:flex-start;margin-top:.45em;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg)}
.bt-collab-lead h3 button[aria-expanded=true]::before{transform:rotate(45deg)}
.bt-collab-meta,.bt-collab-details{padding-inline-start:23px}
.bt-collab-meta{gap:4px 12px;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-collab-details:not([hidden]){display:grid;justify-items:start;gap:10px;line-height:1.55}
.bt-collab-details:not(:empty){margin-top:10px}
.bt-collab-details p{margin:0;white-space:pre-wrap}
.bt-collab-details>div{justify-content:space-between;width:100%}
.bt-collab :is(button,select):focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
`
