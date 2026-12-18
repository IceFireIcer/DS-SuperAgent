export const DECISION_CENTER_CSS = `
.bt-decisions{--decision-gutter:clamp(16px,2vw,32px);display:flex;flex:1;flex-direction:column;min-width:0;min-height:0;font:400 var(--bt-font-body)/1.5 var(--bt-font);color:var(--bt-ink)}
.bt-decision-filters,.bt-decision-pages,.bt-decision-actions,.bt-decision-meta,.bt-decision-review,.bt-decision-resolved{display:flex;flex-wrap:wrap;gap:8px;align-items:center;min-width:0}
.bt-decision-filters,.bt-decision-pages{padding:12px var(--decision-gutter);font-variant-numeric:tabular-nums}
.bt-decision-filters{border-bottom:1px solid var(--bt-line)}
.bt-decision-filters button[aria-pressed=true]{background:var(--bt-active);color:var(--bt-accent-text)}
.bt-decision-filters button:last-child{margin-inline-start:auto}
.bt-decision-filters span{margin-inline-start:6px;font-weight:600}
.bt-decision-pages{justify-content:center;border-top:1px solid var(--bt-line);color:var(--bt-ink-2)}
.bt-decision-scroll{min-height:0;flex:1;overflow:auto;overscroll-behavior:contain;scroll-padding:12px;scrollbar-gutter:stable;padding:0 var(--decision-gutter) 24px;overflow-wrap:anywhere}
.bt-decision-scroll>ul,.bt-decision-scroll>p,.bt-decision-resolved{list-style:none;width:min(100%,920px);padding:0;margin:0 auto}
.bt-decision-scroll>p{padding-block:24px;color:var(--bt-ink-2)}
.bt-decision-row{padding:16px 0;display:grid;grid-template-columns:minmax(0,1fr);gap:8px;scroll-margin-block:8px}
.bt-decision-row+.bt-decision-row{border-top:1px solid var(--bt-line)}
.bt-decision-meta{color:var(--bt-ink-2);font-size:var(--bt-font-small);gap:4px 12px}
.bt-decision-meta span,.bt-decision-review h3,.bt-decision-resolved>div{flex:1 1 200px;min-width:0}
.bt-decision-row h3{margin:0;font-size:var(--bt-font-body);font-weight:600}
.bt-decision-native,.bt-decision-proposal,.bt-decision-operation,.bt-decision-missing{display:grid;gap:8px;min-width:0}
.bt-decision-row p,.bt-decision-resolved p{margin:0;white-space:pre-wrap}
.bt-decision-operation dl{display:grid;gap:3px;margin:0}
.bt-decision-operation dl>div{display:grid;grid-template-columns:minmax(110px,22%) minmax(0,1fr);gap:12px}
.bt-decision-operation dt,.bt-decision-missing p{color:var(--bt-ink-2)}
.bt-decision-operation dd{margin:0;white-space:pre-wrap}
.bt-decision-resolved{padding:12px 16px;margin-block:12px;background:var(--bt-active);border-radius:var(--bt-radius-row);box-sizing:border-box}
.bt-decision-resolved time{margin-inline-start:12px;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-decision-resolved p{max-height:10em;overflow:auto}
.bt-decisions :is(button,summary):focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-decisions button:disabled{opacity:.55;cursor:default}
.bt-decision-proposal summary{cursor:pointer;color:var(--bt-accent-text)}
.bt-decision-version{font-size:var(--bt-font-small);color:var(--bt-ink-2);font-variant-numeric:tabular-nums}
.bt-decisions .bt-soft{white-space:normal;height:auto;min-height:34px;max-width:100%;overflow-wrap:anywhere}
.bt-decision-resolved:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
`
