export const DECISION_CENTER_CSS = `
.bt-decisions{
  --decision-gutter:clamp(16px,2vw,24px);
  container:decisions / inline-size;display:grid;flex:1;min-width:0;min-height:0;
  grid-template-columns:auto minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) auto;
  background:var(--bt-surface-soft,var(--bt-sidebar));color:var(--bt-ink);font:400 var(--bt-font-body)/1.5 var(--bt-font)
}
.bt-decision-filters,.bt-decision-pages,.bt-decision-actions,.bt-decision-meta,.bt-decision-review,.bt-decision-resolved{display:flex;min-width:0;align-items:center;flex-wrap:wrap;gap:8px}
.bt-decision-filters,.bt-decision-pages{grid-column:1/-1;padding:12px var(--decision-gutter);font-variant-numeric:tabular-nums}
.bt-decision-filters{grid-row:1;gap:4px;background:var(--bt-surface-raised,var(--bt-main))}
.bt-decisions .bt-soft{min-width:0;min-height:34px;max-width:100%;height:auto;white-space:normal;overflow-wrap:anywhere}
.bt-decision-filters .bt-soft,.bt-decision-meta .bt-soft,.bt-decision-resolved .bt-soft{padding:4px 8px;font-size:13px;color:var(--bt-ink-2);background:transparent}
.bt-decision-filters .bt-soft{position:relative;display:flex;align-items:center;gap:8px;text-align:start}
.bt-decision-filters .bt-soft:enabled:hover,.bt-decision-meta .bt-soft:enabled:hover,.bt-decision-resolved .bt-soft:enabled:hover{background:var(--bt-surface-hover,var(--bt-hover));color:var(--bt-ink)}
.bt-decision-filters .bt-soft[aria-pressed=true],.bt-decision-filters .bt-soft[aria-pressed=true]:hover{background:var(--bt-accent-soft,var(--bt-active));color:var(--bt-accent-text);font-weight:600}
.bt-decision-filters .bt-soft:last-child{margin-inline-start:auto;color:var(--bt-ink)}
.bt-decision-filters span{font-weight:600;font-size:var(--bt-font-small);margin-inline-start:auto}
.bt-decision-filters [data-decision-filter]:not([data-decision-filter=all]) span,
.bt-decisions:not(:has(.bt-decision-row)) .bt-decision-filters span{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.bt-decision-pages{grid-row:3;justify-content:center;gap:16px;color:var(--bt-ink-2);font-size:13px;padding-block:8px 16px}
.bt-decision-pages .bt-soft{background:var(--bt-surface-raised,var(--bt-main));font-size:13px}
.bt-decision-pages .bt-soft:enabled:hover{background:var(--bt-surface-hover,var(--bt-hover))}
.bt-decision-scroll{grid-row:2;grid-column:1/-1;min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain;scroll-padding:16px;scrollbar-gutter:stable;padding:var(--decision-gutter);overflow-wrap:anywhere}
.bt-decision-scroll>ul,.bt-decision-scroll>p,.bt-decision-resolved{list-style:none;width:min(100%,960px);box-sizing:border-box;padding:0;margin:0 auto}
.bt-decision-scroll>ul,.bt-decision-resolved{background:var(--bt-surface-raised,var(--bt-main));border-radius:var(--bt-radius-card);box-shadow:var(--bt-shadow-sm)}
.bt-decision-scroll>p{padding:clamp(32px,8vh,80px) 16px;text-align:center;color:var(--bt-ink-2)}
.bt-decisions [role=alert]{color:var(--bt-danger,var(--bt-ink))}
.bt-decision-scroll>p[role=alert]{padding:16px;text-align:start}
.bt-decision-row{display:grid;position:relative;grid-template-columns:minmax(0,1fr);gap:4px;margin-inline:8px;padding:16px 16px 20px;scroll-margin-block:8px}
.bt-decision-row+.bt-decision-row{border-top:1px solid var(--bt-line)}
.bt-decision-row::before{content:'';position:absolute;inset:20px auto 20px -8px;width:3px;border-radius:var(--bt-radius-tag);background:var(--bt-accent);scale:1 0}
.bt-decision-row:focus-within::before,.bt-decision-row:has(.bt-question-header[aria-expanded=true])::before{scale:1 1}
.bt-decision-meta{gap:4px 12px;min-height:24px;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-decision-meta>span:first-child,.bt-decision-review h3,.bt-decision-resolved>div{flex:1 1 200px;min-width:0}
.bt-decision-meta time,.bt-decision-resolved time{font-variant-numeric:tabular-nums}
.bt-decision-meta .bt-soft{margin-inline-end:-8px;min-height:32px;color:var(--bt-accent-text)}
.bt-decision-row h3,.bt-decisions .bt-question-title{margin:0;font-size:var(--bt-font-large);line-height:1.5;font-weight:600;text-wrap:pretty}
.bt-decision-row p,.bt-decision-resolved p{margin:0;white-space:pre-wrap}
.bt-decision-review{gap:12px 24px;padding-block:4px}
.bt-decision-review .bt-send{background:var(--bt-accent-soft,var(--bt-active));color:var(--bt-accent-text);font-weight:600;font-size:13px}
.bt-decision-review .bt-send:hover{background:var(--bt-active)}
.bt-decision-native,.bt-decision-proposal,.bt-decision-operation,.bt-decision-missing{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0}
.bt-decision-native{gap:12px}
.bt-decision-native>p,.bt-decision-missing p{font-size:13px;color:var(--bt-ink-2)}
.bt-decision-actions{margin-top:4px}
.bt-decision-proposal p,.bt-decision-native>p{max-width:76ch}
.bt-decision-proposal summary{cursor:pointer;color:var(--bt-accent-text);padding-block:4px;font-size:13px}
.bt-decision-proposal details[open] p{padding:8px 12px;background:var(--bt-surface-soft,var(--bt-hover));border-radius:var(--bt-radius-input)}
.bt-decision-version{font-size:var(--bt-font-small);color:var(--bt-ink-2);font-variant-numeric:tabular-nums}
.bt-decision-operation{padding-block:4px}
.bt-decision-operation dl{display:grid;gap:8px 24px;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));margin:0;padding:12px 16px;background:var(--bt-surface-soft,var(--bt-hover));border-radius:var(--bt-radius-input)}
.bt-decision-operation dl>div{display:grid;align-items:baseline;grid-template-columns:minmax(88px,32%) minmax(0,1fr);gap:12px}
.bt-decision-operation dt{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-decision-operation dd{margin:0;white-space:pre-wrap;font-size:13px}
.bt-decision-resolved{align-items:flex-start;gap:12px;padding:20px 24px;margin-bottom:16px}
.bt-decision-resolved strong{color:var(--bt-accent-text)}
.bt-decision-resolved :is(time,span){display:inline-block;margin-inline-start:12px;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-decision-resolved p{margin-top:8px;max-width:76ch;max-height:14em;overflow:auto;line-height:1.6}
.bt-decision-resolved p:first-of-type{font-weight:600;font-size:var(--bt-font-heading)}
.bt-decision-resolved p+p{border-inline-start:2px solid var(--bt-line-2);padding-inline-start:12px}
.bt-decisions :is(button,summary):focus-visible,.bt-decision-resolved:focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
.bt-decisions button:disabled{opacity:.55;cursor:default}

/* MainQuestion shares the decision row's paper. Keep the prompt above the source and answer controls. */
.bt-decisions .bt-decision-row>.bt-question{border:0;border-radius:0;background:transparent}
.bt-decisions .bt-question .bt-question-header{align-items:start;padding:8px;margin-inline:-8px;width:calc(100% + 16px);max-width:none;border-radius:var(--bt-radius-input)}
.bt-decisions .bt-question-header .bt-question-title{grid-row:1;grid-column:1;min-width:0}
.bt-decisions .bt-question-source{grid-column:1/-1;grid-row:2;font-size:13px;font-weight:400;color:var(--bt-ink-2)}
.bt-decisions .bt-question-state{grid-column:2;grid-row:1;min-height:24px;font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-decisions .bt-question-panel:not([hidden]){gap:12px;padding:4px 0 0}
.bt-decisions .bt-question-context{gap:4px 16px;padding:0;border:0;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-decisions .bt-question-context>span:first-child,.bt-decisions .bt-question-context>span:last-child{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.bt-decisions .bt-question-context .bt-question-link{margin-inline-start:auto;text-decoration:none;color:var(--bt-accent-text);font-size:13px}
.bt-decisions .bt-question-context details[open]{padding:0 12px 8px;background:var(--bt-surface-soft,var(--bt-hover));border-radius:var(--bt-radius-input)}
.bt-decisions .bt-question-context pre{max-height:12em;margin-block:4px;font-size:var(--bt-font-small)}
.bt-decisions .bt-question-fields{gap:12px}
.bt-decisions .bt-question :is(.bt-input,.bt-select,.bt-question-option){border-color:var(--bt-line-2);background:var(--bt-surface-raised,var(--bt-main));border-radius:var(--bt-radius-input)}
.bt-decisions .bt-question textarea.bt-input{min-height:80px;line-height:1.6;padding:12px;background:var(--bt-surface-soft,var(--bt-hover));border-color:transparent}
.bt-decisions .bt-question textarea.bt-input:focus{background:var(--bt-surface-raised,var(--bt-main))}
.bt-decisions .bt-question .bt-question-option[aria-pressed=true]{color:var(--bt-accent-text);background:var(--bt-accent-soft,var(--bt-active));border-color:var(--bt-focus)}
.bt-decisions .bt-question .bt-question-option[aria-pressed=false]:hover{background:var(--bt-surface-hover,var(--bt-hover))}
@container decisions (min-width:980px){
  .bt-decision-filters:has([data-decision-filter]){grid-column:1;grid-row:2;display:flex;flex-direction:column;flex-wrap:nowrap;align-items:stretch;box-sizing:border-box;width:232px;overflow:auto;padding:24px 0 24px 16px;background:transparent}
  .bt-decision-filters [data-decision-filter].bt-soft{flex:none;min-height:40px;padding-inline:12px;font-size:var(--bt-font-body)}
  .bt-decision-filters [data-decision-filter]::before{content:'';position:absolute;inset:10px auto 10px 0;width:3px;border-radius:var(--bt-radius-tag);scale:1 0;background:var(--bt-accent)}
  .bt-decision-filters [aria-pressed=true]::before{scale:1 1}
  .bt-decision-filters:has([data-decision-filter]) .bt-soft:last-child{margin:16px auto 0 0;padding-inline:12px;color:var(--bt-ink-2)}
  .bt-decision-filters:has([data-decision-filter])~:is(.bt-decision-scroll,.bt-decision-pages){grid-column:2}
}
@container decisions (max-width:800px){
  .bt-decision-filters{padding:8px 12px}
  .bt-decision-row{padding:12px 8px 16px}
  .bt-decision-resolved{padding:16px}
  .bt-decision-meta{column-gap:8px}
}
@container (max-width:460px){
  .bt-decisions .bt-question .bt-question-header{grid-template-columns:minmax(0,1fr)}
  .bt-decisions .bt-question-state{grid-column:1;grid-row:3}
  .bt-decisions .bt-question-state svg:last-child{margin-inline-start:auto}
}
@media(prefers-reduced-motion:no-preference){
  @keyframes bt-decision-expand{from{opacity:0;translate:0 -4px}to{opacity:1;translate:0 0}}
  body:not([data-bt-motion=quiet]) :is(.bt-decision-filters [data-decision-filter],.bt-decision-row)::before{transition:scale var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-decisions .bt-question-state svg:last-child{transition:transform var(--bt-duration-base) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) .bt-decisions :is(.bt-question-panel:not([hidden]),.bt-decision-resolved,.bt-decision-proposal details[open] p){animation:bt-decision-expand var(--bt-duration-base) var(--bt-ease-out)}
}
`
