export const CONVERSATION_SEARCH_CSS = `
.bt-conversation-search,.bt-search-return{box-sizing:border-box;background:var(--bt-card);color:var(--bt-ink);font:400 14px/1.5 var(--bt-font);border:1px solid var(--bt-line);box-shadow:0 12px 40px color-mix(in srgb,var(--bt-shadow-ink) 16%,transparent)}
.bt-conversation-search[open]{display:flex;flex-direction:column;gap:12px;width:min(860px,calc(100vw - 48px));max-height:calc(100dvh - 64px);overflow:auto;margin:auto;border-radius:16px;padding:16px 20px 20px;animation:bt-search-in .16s ease-out}
.bt-conversation-search::backdrop{background:var(--bt-scrim)}
.bt-conversation-search[data-leaving]{pointer-events:none;animation:bt-search-in .12s ease-in reverse both}
.bt-conversation-search header,.bt-search-query,.bt-search-notice,.bt-search-result,.bt-search-return{display:flex;align-items:center;gap:8px}
.bt-conversation-search header{justify-content:space-between}
.bt-conversation-search :is(h2,h3){margin:0;font:600 16px/1.4 var(--bt-font);overflow-wrap:anywhere}
:is(.bt-conversation-search,.bt-search-return) button,.bt-search-filters :is(input,.bt-choice-trigger){box-sizing:border-box;min-width:0;min-height:36px;padding:6px 10px;font:500 13px/1.45 var(--bt-font);border-radius:8px;color:var(--bt-ink);background:transparent;border:0;cursor:pointer}
:is(.bt-conversation-search,.bt-search-return) button{display:inline-flex;justify-content:center;align-items:center;gap:6px}
:is(.bt-conversation-search,.bt-search-return) button:hover:enabled{background:var(--bt-hover)}
:is(.bt-conversation-search,.bt-search-return) button:disabled{cursor:default;opacity:.55}
:is(.bt-conversation-search,.bt-search-return) :is(button,input,article):focus-visible,.bt-conversation-search .bt-choice-trigger:focus-visible,.bt-native-message-actions [data-main-message-id]:focus{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-search-query{padding:4px 4px 4px 12px;border:1px solid var(--bt-line-2);border-radius:12px;color:var(--bt-ink-2);background:var(--bt-main)}
.bt-search-query input{flex:1;min-width:0;min-height:36px;background:transparent;border:0;color:var(--bt-ink);font:inherit}
.bt-search-query button,.bt-search-query button:hover:enabled{background:var(--bt-accent);color:var(--bt-accent-ink);padding-inline:16px}
.bt-search-query button:hover:enabled{filter:brightness(.95)}
.bt-search-filters{display:grid;grid-template-columns:1fr 1.2fr 1fr 1.05fr 1.05fr;gap:10px;margin-top:12px}
.bt-search-filters label{display:grid;min-width:0;gap:4px;font-size:13px;color:var(--bt-ink-2)}
.bt-search-filters :is(input,.bt-choice-trigger){width:100%;padding-inline:8px;background:var(--bt-main);border:1px solid var(--bt-line-2);font-weight:400}
.bt-search-filters .bt-choice{width:100%}
.bt-search-count,.bt-search-meta{color:var(--bt-ink-2);font-size:13px;font-variant-numeric:tabular-nums}
.bt-search-notice{justify-content:space-between;overflow-wrap:anywhere;font-size:13px}
.bt-search-notice[role=alert]{border-inline-start:2px solid var(--bt-danger);padding-inline-start:10px}
.bt-search-results,.bt-search-original{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable}
.bt-search-results:empty{display:none}
.bt-search-result{border-top:1px solid var(--bt-line);padding:4px 0}
.bt-search-result .bt-search-hit{display:grid;flex:1;justify-content:stretch;gap:3px;text-align:start;padding:10px;overflow-wrap:anywhere;font-size:14px;font-weight:400}
.bt-search-result .bt-search-hit[aria-current],.bt-search-original article[aria-current]{background:var(--bt-active)}
.bt-conversation-search mark{background:color-mix(in srgb,var(--bt-accent) 20%,transparent);color:inherit;border-radius:4px}
.bt-search-result .bt-search-hit+button,.bt-search-notice button,.bt-search-back{color:var(--bt-accent-text)}
.bt-search-back{align-self:flex-start}.bt-search-more{width:100%}
.bt-search-original article{padding:12px;border-radius:10px;overflow-wrap:anywhere}
.bt-search-original p{margin:4px 0;white-space:pre-wrap}
.bt-search-return{position:fixed;z-index:90;inset-block-start:64px;inset-inline-start:50%;transform:translateX(-50%);padding:4px;gap:0;border-radius:12px}
@keyframes bt-search-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:translateY(0)}}
@media (pointer:coarse){:is(.bt-conversation-search,.bt-search-return) :is(button,input),.bt-conversation-search .bt-choice-trigger,.bt-conversation-bar [data-nav-key=search]{min-height:44px}.bt-conversation-search input{font-size:16px}}
body[data-bt-motion=quiet] .bt-conversation-search[open]{animation:none}
@media (prefers-reduced-motion:reduce){.bt-conversation-search[open]{animation:none}}
`
