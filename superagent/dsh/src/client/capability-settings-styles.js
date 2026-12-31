export const CAPABILITY_SETTINGS_CSS = `
.bt-capabilities,.bt-computer-settings{grid-template-columns:minmax(0,1fr);overflow-wrap:anywhere}
.bt-capabilities form{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
.bt-extension-request{padding:12px 16px;overflow-wrap:anywhere}
.bt-extension-request+.bt-extension-request{border-top:1px solid var(--bt-line)}
.bt-extension-request summary{cursor:pointer;font-weight:550}
.bt-extension-request[open] summary,.bt-extension-request .bt-ps-description{margin-bottom:10px}
.bt-capabilities>.bt-ps-actions{justify-content:space-between}
.bt-capabilities .bt-ps-empty .bt-soft{margin-top:12px}
.bt-capabilities .bt-ps-row+.bt-ps-row{border-top:1px solid var(--bt-line)}
.bt-capabilities .bt-set-copy{display:grid;gap:4px}
.bt-capabilities .bt-set-hint,.bt-capabilities .bt-ps-detail dd{white-space:pre-wrap;overflow-wrap:anywhere}
.bt-capabilities .bt-ps-control textarea.bt-bs-input{min-height:144px;line-height:1.5}
:is(.bt-capabilities,.bt-computer-settings,.bt-plugin-state) :is(.bt-soft,.bt-ps-chip){
  box-sizing:border-box;max-width:100%;height:auto;white-space:normal;overflow-wrap:anywhere;text-align:start
}
:is(.bt-capabilities,.bt-computer-settings,.bt-plugin-state) .bt-soft{min-height:34px}
.bt-capabilities .bt-send{min-height:36px}
:is(.bt-capabilities,.bt-plugin-state) details{min-width:0;max-width:100%}
:is(.bt-capabilities,.bt-plugin-state) summary{cursor:pointer;color:var(--bt-ink-2);font-size:var(--bt-ps-small)}
:is(.bt-capabilities,.bt-plugin-state) details code{display:block;margin-block:8px;overflow-wrap:anywhere}
:is(.bt-capabilities,.bt-computer-settings,.bt-plugin-state) :is(button,select,input,textarea,summary):focus-visible{
  outline:2px solid var(--bt-focus,var(--bt-accent));outline-offset:2px
}
`
