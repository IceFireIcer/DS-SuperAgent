export const RESULT_REVIEW_CSS = `
.bt-confirm-version{padding:4px 12px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input)}
.bt-confirm-version>summary{font-weight:600;color:var(--bt-accent-text)}
.bt-confirm-version button{margin-block:6px}
.bt-result-review{min-width:0;container:bt-results / inline-size;overflow-wrap:anywhere;font:var(--bt-font-body)/1.5 var(--bt-font);color:var(--bt-ink);margin:12px 0 20px}
.bt-result-review h3,.bt-result-review h4{font-size:14px;line-height:1.5;font-weight:600;margin:16px 0 6px}
.bt-result-review h3,.bt-result-condition,.bt-result-summary{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px}
.bt-result-condition strong{flex:1 1 140px;white-space:pre-wrap;min-width:0;font-weight:500}
.bt-result-review small,.bt-result-summary{font-size:13px;font-weight:400;color:var(--bt-ink-2);font-variant-numeric:tabular-nums}
.bt-result-review h3 small{margin-inline-start:auto}
[data-result-status]{color:var(--bt-ink-2);font-size:13px;font-weight:500}
[data-result-status=passed]{color:var(--bt-green)}
[data-result-status=failed]{color:var(--bt-danger,var(--bt-ink))}
[data-result-status=expired]{color:var(--bt-warn,var(--bt-ink))}
.bt-result-review dl{display:grid;gap:5px;border:0;padding:0;margin:8px 0;font-size:13px}
.bt-result-review dl>div{display:grid;grid-template-columns:minmax(72px,35%) minmax(0,1fr);gap:6px;align-items:baseline}
.bt-result-review dt{color:var(--bt-ink-2)}.bt-result-review dd{margin:0;min-width:0;white-space:pre-wrap}
.bt-result-review dl.bt-result-facts{padding-block:10px;border-block:1px solid var(--bt-line);gap:8px}
.bt-result-review p{white-space:pre-wrap;margin:8px 0;font-size:13px;color:var(--bt-ink-2)}
.bt-result-review .bt-result-report>p,.bt-result-review p.bt-result-needed{color:var(--bt-ink)}
.bt-result-review>.bt-result-report>p{font-size:var(--bt-font-body);line-height:1.6}
.bt-result-review ul,.bt-result-review ol{list-style:none;padding:0;margin:0}
.bt-result-review li{padding-block:6px}.bt-result-conditions>li{padding-block:12px;border-top:1px solid var(--bt-line)}
.bt-result-conditions>li:first-child{border-top:0}
.bt-result-report>ul>li{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;min-width:0}
.bt-result-report>ul>li>button.bt-soft{background:var(--bt-surface-soft);color:var(--bt-accent-text);border-color:transparent;font-weight:500;text-align:start}
.bt-result-report>ul>li>button.bt-soft:hover{background:var(--bt-surface-hover)}
.bt-result-review>.bt-confirm-version{margin-block:12px}
.bt-result-review button,.bt-result-review summary{min-height:32px;height:auto;max-width:100%;white-space:normal;text-align:start;cursor:pointer;overflow-wrap:anywhere}
.bt-result-review summary{color:var(--bt-accent-text);font-size:13px;box-sizing:border-box;padding-block:6px}
.bt-result-review :is(button,summary):focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-result-review code{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}.bt-result-report li :is(small,code){display:block}
.bt-result-evidence{border-inline-start:2px solid var(--bt-line-2);margin-top:10px;padding-inline-start:10px}
.bt-result-check{margin-block:12px}.bt-result-check strong{font-weight:500}
@container bt-results (width > 420px){.bt-result-review dl.bt-result-facts{grid-template-columns:repeat(2,minmax(0,1fr))}.bt-result-review dl.bt-result-facts>div{display:block}}
`
