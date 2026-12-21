export const WORKER_OBSERVATION_CSS = `
.bt-worker{min-width:0;overflow-wrap:anywhere;font-size:var(--bt-font-body);line-height:1.55}
.bt-worker :is(button,summary){cursor:pointer;max-width:100%}
.bt-worker :focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-worker-top,.bt-worker-actions,.bt-worker-picker,.bt-worker nav{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.bt-worker-top{min-height:56px;padding:8px 20px;box-sizing:border-box;flex:none;border-bottom:1px solid var(--bt-line)}
.bt-worker-top .bt-observation-role{font:inherit;font-weight:600;border:0;color:var(--bt-ink);letter-spacing:normal;text-transform:none;padding:0}
.bt-worker-top .bt-observation-status[data-state=working]{color:var(--bt-accent)}
.bt-worker-top .bt-worker-actions{margin-inline-start:auto}
.bt-worker-scroll{min-height:0;flex:1;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;container-type:inline-size}
.bt-worker-scroll:focus-visible{outline-offset:-3px}
.bt-worker-content,.bt-worker-scroll>[role]{max-width:820px;box-sizing:border-box;margin:auto;padding:20px 24px 40px}
.bt-worker h2,.bt-worker h3,.bt-worker p,.bt-worker dl,.bt-worker ul,.bt-worker ol,.bt-worker pre{margin:0}
.bt-worker h2{font-size:19px;line-height:1.4;font-weight:600;white-space:pre-wrap}
.bt-worker h3{font:inherit;font-weight:600;margin:20px 0 6px}
.bt-worker p{white-space:pre-wrap;margin:4px 0 10px}
.bt-worker .bt-worker-muted,.bt-worker time,.bt-worker dt,.bt-worker summary,.bt-worker-picker{color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-worker-picker{align-items:end;margin:16px 0 12px;gap:12px}
.bt-worker-picker label{flex:1 1 11em;min-width:0}
.bt-worker-picker label:first-child{flex-grow:2}
.bt-worker-picker .bt-choice-trigger{display:flex;box-sizing:border-box;width:100%;min-width:0;min-height:36px;margin-top:4px;padding:6px 8px;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-card);color:var(--bt-ink);font:inherit;text-overflow:ellipsis}
.bt-worker nav{border-bottom:1px solid var(--bt-line);gap:0 14px;margin-bottom:16px}
.bt-worker nav button,.bt-worker-runs button{background:transparent;border:0;color:var(--bt-ink-2);font:inherit;text-align:start;overflow-wrap:anywhere}
.bt-worker nav button{padding:8px 0;border-bottom:2px solid transparent;min-height:38px}
.bt-worker nav button:hover,.bt-worker summary:hover{color:var(--bt-ink)}
.bt-worker nav button[aria-pressed=true]{color:var(--bt-accent);border-color:currentColor;font-weight:600}
.bt-worker-fields>div,.bt-worker-runs button{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:4px 16px;border-bottom:1px solid var(--bt-line);padding:9px 0;align-items:baseline}
.bt-worker-fields dd{margin:0;white-space:pre-wrap;font-variant-numeric:tabular-nums}
.bt-worker details{margin:12px 0}.bt-worker summary{padding:5px 0}
.bt-worker pre{white-space:pre-wrap;overflow-wrap:anywhere;max-width:100%;padding:12px;border-radius:8px;background:var(--bt-hover);font-size:var(--bt-font-small)}
.bt-worker-ids .bt-soft,.bt-worker .bt-context-observer{margin-top:12px}
.bt-worker ul,.bt-worker ol{padding-inline-start:20px}
.bt-worker .bt-worker-files,.bt-worker .bt-worker-events,.bt-worker .bt-worker-runs{list-style:none;padding:0}
.bt-worker-events li,.bt-worker-files li{padding:10px 0;border-bottom:1px solid var(--bt-line)}
.bt-worker-events+.bt-worker-actions{margin-top:14px}
.bt-worker-runs button{width:100%;grid-template-columns:minmax(0,1fr) minmax(0,1.5fr);padding:12px;box-sizing:border-box}
.bt-worker-runs strong{color:var(--bt-ink)}
.bt-worker-runs button:hover,.bt-worker-runs button[aria-pressed=true]{background:var(--bt-hover)}
.bt-worker-runs button[aria-pressed=true]{box-shadow:inset 3px 0 var(--bt-accent)}
@container (max-width:480px){.bt-worker-content{padding:14px 16px 32px}.bt-worker-fields>div,.bt-worker-runs button{grid-template-columns:minmax(0,1fr)}.bt-worker-picker{gap:8px}}
`
