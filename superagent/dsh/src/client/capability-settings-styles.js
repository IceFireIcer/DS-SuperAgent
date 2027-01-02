export const CAPABILITY_SETTINGS_CSS = `
.bt-capabilities,.bt-computer-settings{grid-template-columns:minmax(0,1fr);overflow-wrap:anywhere}
.bt-capabilities form{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
.bt-extension-request{padding:12px var(--bt-ps-inset,16px);overflow-wrap:anywhere}
.bt-extension-request+.bt-extension-request{border-top:1px solid var(--bt-line)}
.bt-extension-title{display:inline-flex;align-items:center;vertical-align:middle;justify-content:space-between;flex-wrap:wrap;gap:6px 12px;width:calc(100% - 20px);color:var(--bt-ink);font-size:var(--bt-font-body);font-weight:500}
.bt-extension-title>span:first-child{min-width:0}
.bt-extension-request>.bt-ps-actions{justify-content:flex-end;margin-block-start:8px}
.bt-extension-request[open] summary,.bt-extension-request .bt-ps-description{margin-bottom:10px}
.bt-capabilities>.bt-ps-actions{justify-content:space-between}
.bt-capabilities>.bt-cap-toolbar{justify-content:flex-end}
.bt-cap-toolbar+.bt-ps-section{margin-block-start:calc(12px - var(--bt-ps-gap))}
.bt-cap-toolbar .bt-app-search input:focus-visible{outline:none}
.bt-capabilities .bt-ps-empty .bt-soft{margin-top:12px}
.bt-capabilities .bt-set-copy{display:grid;gap:4px}
.bt-capabilities .bt-set-hint,.bt-capabilities .bt-ps-detail dd{white-space:pre-wrap;overflow-wrap:anywhere}
.bt-capabilities .bt-ps-control>.bt-ps-chip{flex:none}
.bt-capabilities .bt-product-resource-row{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;max-width:100%}
.bt-capabilities .bt-ps-control textarea.bt-bs-input{min-height:144px;line-height:1.5}
.bt-capabilities [data-capability-impact=summary]{margin:12px var(--bt-ps-inset,16px);color:var(--bt-ink);font-weight:500}
.bt-impact-rows{max-height:38vh;overflow:auto;overscroll-behavior:contain}
.bt-impact-rows+.bt-ps-actions{padding:12px var(--bt-ps-inset,16px);justify-content:flex-end}
:is(.bt-capabilities,.bt-work-detail) [data-mcp-history]{display:grid;gap:8px;padding:12px;overflow-wrap:anywhere;justify-items:start}
:is(.bt-capabilities,.bt-work-detail) [data-mcp-event]{display:grid;min-width:0;gap:5px;justify-items:start;border-top:1px solid var(--bt-line);padding-block:10px;width:100%}
:is(.bt-capabilities,.bt-work-detail) [data-mcp-event]>span{color:var(--bt-ink-2);font-size:var(--bt-ps-small,13px)}
:is(.bt-capabilities,.bt-computer-settings,.bt-plugin-state) :is(.bt-soft,.bt-ps-chip){
  box-sizing:border-box;max-width:100%;height:auto;white-space:normal;overflow-wrap:anywhere;text-align:start
}
:is(.bt-capabilities,.bt-computer-settings,.bt-plugin-state) .bt-soft{min-height:34px}
.bt-capabilities .bt-send{min-height:34px}
:is(.bt-capabilities,.bt-plugin-state) details{min-width:0;max-width:100%}
:is(.bt-capabilities,.bt-plugin-state) summary{cursor:pointer;color:var(--bt-ink-2);font-size:var(--bt-ps-small)}
:is(.bt-capabilities,.bt-plugin-state) details code{display:block;margin-block:8px;overflow-wrap:anywhere}
:is(.bt-capabilities,.bt-computer-settings,.bt-plugin-state) :is(button,select,input,textarea,summary):focus-visible{
  outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:2px
}
`
