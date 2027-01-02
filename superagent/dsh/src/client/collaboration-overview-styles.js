export const COLLABORATION_OVERVIEW_CSS = `
.bt-collab{
  --collab-gutter:clamp(16px,2vw,24px);
  --collab-inset:max(var(--collab-gutter),calc((100% - 1120px)/2));
  container:collaboration / inline-size;display:flex;flex:1;flex-direction:column;min-width:0;min-height:0;
  background:var(--bt-main);color:var(--bt-ink);font:400 var(--bt-font-body)/1.5 var(--bt-font)
}
.bt-collab-nav:has(+.bt-collab){border-bottom:0}
.bt-collab-head,.bt-collab-totals,.bt-collab-meta,.bt-collab-details>div,.bt-collab .bt-main-error{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.bt-collab-head{padding:16px var(--collab-inset) 12px;background:var(--bt-main)}
.bt-collab-head h1{margin:0 auto 0 0;font-size:var(--bt-font-page);line-height:1.3;font-weight:600}
.bt-collab-head:has(.bt-collab-totals>div:not([hidden])) h1{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden;white-space:nowrap}
.bt-collab-totals{margin:0;flex:1;gap:8px 20px}
.bt-collab-totals>div:not([hidden]){display:flex;align-items:baseline;gap:8px;font-size:13px;color:var(--bt-ink-2)}
.bt-collab-totals>div:not([hidden])~div:not([hidden]){padding-inline-start:20px;border-inline-start:1px solid var(--bt-line)}
.bt-collab-totals dd{order:-1;margin:0;color:var(--bt-ink);font-weight:600;font-size:var(--bt-font-page);line-height:1.3;font-variant-numeric:tabular-nums}
.bt-collab-totals>div:first-child dd{color:var(--bt-accent-text)}
.bt-collab :is(.bt-collab-head,.bt-return-head) .bt-select{width:auto;max-width:100%;min-height:32px;background:var(--bt-surface-soft);border-color:transparent;font-size:13px;cursor:pointer}
.bt-collab :is(.bt-collab-head,.bt-return-head) .bt-select:enabled:hover{background:var(--bt-surface-hover,var(--bt-hover))}
.bt-collab-head .bt-soft{font-size:13px;min-height:36px;padding-inline:12px;border-color:transparent;background:var(--bt-surface-soft)}
.bt-collab-head .bt-soft:enabled:hover{background:var(--bt-surface-hover)}
.bt-collab .bt-return-head{background:var(--bt-main);border-bottom:1px solid var(--bt-line);padding-block:4px 12px}
.bt-collab .bt-return-head button[aria-pressed=true]{background:var(--bt-surface-soft);color:var(--bt-ink)}
.bt-collab-notice,.bt-collab .bt-main-error{padding:8px var(--collab-inset)}
.bt-collab-notice{font-size:13px;color:var(--bt-accent-text);background:var(--bt-accent-soft,var(--bt-active))}
.bt-collab-notice:empty,.bt-collab-totals:not(:has(>div:not([hidden]))){display:none}
.bt-collab-workers{max-width:1120px;margin:0 auto 16px;padding-bottom:12px;border-bottom:1px solid var(--bt-line);min-width:0;overflow-wrap:anywhere}
.bt-collab-workers h2{font-size:var(--bt-font-body);margin:0 0 8px;font-weight:600}
.bt-collab-worker-counts{display:flex;flex-wrap:wrap;gap:6px 20px;color:var(--bt-ink-2);font-size:var(--bt-font-small)}
.bt-collab-workers ul{list-style:none;padding:0;margin:8px 0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:6px;max-height:224px;overflow:auto}
.bt-collab-workers li{min-width:0}
.bt-collab-workers li button{width:100%;display:flex;align-items:flex-start;flex-direction:column;text-align:start;white-space:normal}
.bt-collab-workers li strong{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.bt-collab-workers li span{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-collab-list{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;scroll-padding:16px;padding:24px var(--collab-gutter) 32px;overflow-wrap:anywhere}
.bt-collab-groups{display:grid;grid-template-columns:minmax(0,1fr);gap:28px 20px;align-items:start;max-width:1120px;margin-inline:auto}
.bt-collab-groups>section{container:collab-section / inline-size;min-width:0;grid-column:1/-1}
.bt-collab-groups>section:is([data-collab-section=decisions],[data-collab-section=review]){
  background:var(--bt-surface-raised);border:1px solid var(--bt-line);border-radius:var(--bt-radius-card);align-self:stretch
}
.bt-collab-groups h2{display:flex;align-items:center;gap:8px;margin:0;padding:0 16px 12px;color:var(--bt-ink-2);font-size:var(--bt-font-heading);font-weight:600}
.bt-collab-groups h2 svg{flex:none;width:18px;height:18px;color:var(--bt-ink-3)}
.bt-collab-groups :is([data-collab-section=decisions],[data-collab-section=review]) h2{padding:20px 20px 12px;color:var(--bt-ink);font-size:var(--bt-font-title)}
.bt-collab-groups [data-collab-section=decisions] h2 svg{color:var(--bt-accent-text)}
.bt-collab-groups [data-collab-section=review] h2 svg{color:var(--bt-green)}
.bt-collab-groups [data-collab-section=blocked] h2 svg{color:var(--bt-warn)}
.bt-collab-item{position:relative;margin-inline:8px;padding:12px 16px 12px 44px;scroll-margin-block:8px;border-radius:var(--bt-radius-row)}
.bt-collab-item:last-child{margin-bottom:8px}
.bt-collab-item+.bt-collab-item::before{content:'';position:absolute;inset:0 16px auto 44px;height:1px;background:var(--bt-line)}
.bt-collab-item:is(:hover,:focus-within){background:var(--bt-surface-soft)}
.bt-collab-item:has(h3 [aria-expanded=true]){background:color-mix(in srgb,var(--bt-accent) 9%,var(--bt-surface-raised));box-shadow:inset 3px 0 var(--bt-accent)}
.bt-collab-item:has(h3 [aria-expanded=true])::before,.bt-collab-item:has(h3 [aria-expanded=true])+.bt-collab-item::before{display:none}
.bt-collab-lead{display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px}
.bt-collab-description{flex:1 1 220px;min-width:0}
.bt-collab-lead h3{margin:0;font-size:var(--bt-font-heading);font-weight:600;line-height:1.5;text-wrap:pretty}
.bt-collab-lead h3 button{display:flex;align-items:flex-start;gap:12px;margin:-4px 0 -4px -28px;padding:4px 0;min-height:32px;width:calc(100% + 28px);text-align:start;background:transparent;color:inherit;font:inherit;cursor:pointer;border:0;border-radius:var(--bt-radius-menu-item);overflow-wrap:anywhere}
.bt-collab-lead h3 button svg{flex:none;width:16px;height:16px;margin-top:4px;color:var(--bt-ink-2)}
.bt-collab-lead h3 button[aria-expanded=true] svg{rotate:90deg;color:var(--bt-accent-text)}
.bt-collab-lead h3 button:hover{color:var(--bt-accent-text)}
.bt-collab-meta{gap:4px 12px;color:var(--bt-ink-2);font-size:var(--bt-font-small);margin-top:4px}
.bt-collab-meta:empty{display:none}
.bt-collab-meta time{font-variant-numeric:tabular-nums}
.bt-collab-details:not([hidden]){display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;line-height:1.6;margin-top:8px}
.bt-collab-details :is(p,details){flex-basis:100%;margin:0;max-width:76ch;white-space:pre-wrap}
.bt-collab-details summary{cursor:pointer;font-size:13px;color:var(--bt-ink-2);padding-block:4px}
.bt-collab-details .bt-collab-delivery{color:var(--bt-danger,var(--bt-ink))}
.bt-collab-details>div{justify-content:space-between;flex-basis:100%}
.bt-collab-item .bt-soft,.bt-collab-groups [data-collab-more]{display:inline-flex;align-items:center;gap:4px;min-height:32px;padding:4px 8px;font-size:13px;border-color:transparent;background:transparent;color:var(--bt-ink-2);white-space:normal}
.bt-collab-item .bt-soft[data-collab-action=work]{flex:none;width:max-content;white-space:nowrap;overflow-wrap:normal}
.bt-collab-item .bt-soft svg{flex:none;color:currentColor}
.bt-collab-lead>.bt-soft,.bt-collab-groups [data-collab-more]{color:var(--bt-accent-text)}
.bt-collab-lead>.bt-soft:is([data-collab-action=question],[data-collab-action=approval],[data-collab-action=result]){background:var(--bt-accent);color:var(--bt-accent-ink);font-weight:500;padding-inline-start:12px}
.bt-collab-item .bt-soft[data-collab-action]:hover,.bt-collab-groups [data-collab-more]:hover{color:var(--bt-accent-text);background:var(--bt-surface-hover,var(--bt-hover))}
.bt-collab-lead>.bt-soft:is([data-collab-action=question],[data-collab-action=approval],[data-collab-action=result]):hover{background:var(--bt-accent-hover);color:var(--bt-accent-ink)}
.bt-collab-details>.bt-soft:first-child{margin-inline-start:-8px}
.bt-collab-details>.bt-soft{color:var(--bt-accent-text)}
.bt-collab-groups [data-collab-more]{margin:8px 16px 16px}
.bt-collab-list .bt-empty{margin:0 auto;padding:clamp(32px,8vh,80px) 16px;line-height:1.6;color:var(--bt-ink-2)}
.bt-collab :is(button,select,summary):focus-visible{outline:2px solid var(--bt-focus);outline-offset:2px}
@container collaboration (min-width:940px){
  .bt-collab-groups:has(>[data-collab-section=decisions]+[data-collab-section=review]){grid-template-columns:minmax(0,1.1fr) minmax(0,1fr)}
  .bt-collab-groups:has(>[data-collab-section=decisions]+[data-collab-section=review])>:is([data-collab-section=decisions],[data-collab-section=review]){grid-column:auto}
}
@container collaboration (max-width:800px){
  .bt-collab-totals{gap:4px 16px}
  .bt-collab-totals>div:not([hidden])~div:not([hidden]){padding:0;border:0}
  .bt-collab-totals dd{font-size:var(--bt-font-display)}
  .bt-collab-list{padding-block-start:16px}
  .bt-collab-groups{gap:16px}
}
@container collab-section (max-width:560px){
  .bt-collab-groups h2{padding:16px 16px 8px}
  .bt-collab-item{padding:12px 8px 12px 36px}
  .bt-collab-item+.bt-collab-item::before{inset-inline:36px 8px}
}
@media(prefers-reduced-motion:no-preference){
  @keyframes bt-collab-reveal{from{opacity:0;translate:0 -4px}to{opacity:1;translate:0 0}}
  body:not([data-bt-motion=quiet]) .bt-collab-list:not([hidden]){animation:bt-surface-enter var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-collab-item{transition:background-color var(--bt-duration-fast),box-shadow var(--bt-duration-base) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-collab-lead h3 svg{transition:rotate var(--bt-duration-base) var(--bt-ease-spring)}
  body:not([data-bt-motion=quiet]) .bt-collab-item .bt-soft svg{transition:translate var(--bt-duration-fast) var(--bt-ease-out)}
  body:not([data-bt-motion=quiet]) .bt-collab-item .bt-soft:hover svg{translate:2px 0}
  body:not([data-bt-motion=quiet]) .bt-collab-details:not([hidden]){animation:bt-collab-reveal var(--bt-duration-base) var(--bt-ease-out)}
}
`
