export const RESULT_PREVIEW_CSS = `
.bt-result-preview{box-sizing:border-box;width:min(960px,calc(100vw - 48px));max-width:none;max-height:calc(100vh - 48px);padding:0;margin:auto;background:var(--bt-card);color:var(--bt-ink);border:1px solid var(--bt-line);border-radius:12px;font:14px/1.55 var(--bt-font);font-variant-numeric:tabular-nums;overflow:hidden;overflow-wrap:anywhere}
.bt-result-preview[open]{display:flex;flex-direction:column}
.bt-detail-page>section.bt-result-preview{display:flex;min-height:0;flex:1;flex-direction:column;width:100%;max-height:none;border:0;border-radius:0;margin:0}
.bt-detail-page>section.bt-result-preview>header{gap:6px 8px;padding:10px 14px}
.bt-detail-page>section.bt-result-preview h3{flex-basis:100%}
.bt-detail-page>section.bt-result-preview .bt-preview-body{padding:12px 14px 16px}
.bt-result-preview::backdrop{background:color-mix(in srgb,var(--bt-ink) 26%,transparent)}
.bt-result-preview[data-full=true]{width:calc(100vw - 24px);height:calc(100vh - 24px);max-height:none}
.bt-result-preview>header,.bt-preview-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px}
.bt-result-preview>header{padding:10px 20px;border-bottom:1px solid var(--bt-line)}
.bt-result-preview :is(h3,h4){margin:0;font-size:14px;font-weight:600}
.bt-result-preview h3{margin-inline-end:auto;font-size:16px}
.bt-result-preview p{margin:6px 0;white-space:pre-wrap}
.bt-preview-body{min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px 20px 20px;container:result-preview / inline-size}
.bt-preview-body :is(small,summary,label){color:var(--bt-ink-2);font-size:13px}
.bt-preview-body summary{cursor:pointer;padding-block:4px}
.bt-result-preview button{font:inherit;cursor:pointer;min-height:36px;max-width:100%}
.bt-result-preview button.bt-soft{white-space:normal;overflow-wrap:anywhere;color:var(--bt-accent-text)}
.bt-result-preview :disabled{cursor:default;opacity:.55}
.bt-result-preview :focus-visible{outline:2px solid var(--bt-focus);outline-offset:-2px}
.bt-preview-choices,.bt-preview-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.bt-preview-choices{margin-block:10px 14px}
.bt-preview-choices label{display:grid;gap:4px;min-width:0}
.bt-preview-choices .bt-choice-trigger{box-sizing:border-box;width:100%;min-width:0;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-card);color:var(--bt-ink);padding:6px 10px;text-overflow:ellipsis}
.bt-preview-pair>*,.bt-preview-single>*{min-width:0}
.bt-preview-scope{padding:10px 0;border-block-start:1px solid var(--bt-line);font-size:13px}
.bt-preview-scope h4{margin-block-end:4px}
.bt-preview-sources{margin-block-start:8px;max-height:20vh;overflow:auto}
.bt-preview-sources button{display:block;text-align:start}
.bt-preview-scroll{box-sizing:border-box;margin:4px 0;overflow:auto;min-width:0;max-width:100%;max-height:46vh;overscroll-behavior:contain;background:var(--bt-sidebar);border:1px solid var(--bt-line);border-radius:8px}
.bt-result-preview[data-full=true] .bt-preview-scroll{max-height:74vh}
.bt-result-preview pre.bt-preview-scroll{padding:12px;white-space:pre;overflow-wrap:normal;word-break:normal;font:13px/20px var(--bt-mono,monospace);tab-size:4}
.bt-preview-prose{white-space:pre-wrap;line-height:1.7;padding:16px}
.bt-preview-scroll img{display:block;margin-inline:auto;max-width:100%;height:auto}
.bt-preview-scroll table{border-collapse:collapse;white-space:pre;width:max-content;min-width:100%;font-size:13px}
.bt-preview-scroll td{border:1px solid var(--bt-line);padding:5px 10px;vertical-align:top}
.bt-preview-scroll tr:nth-child(even){background:var(--bt-card)}
.bt-preview-diff p{font-size:13px;color:var(--bt-ink-2)}
.bt-preview-diff pre{height:40vh}
.bt-result-preview[data-full=true] .bt-preview-diff pre{height:65vh}
@container result-preview (max-width:680px){.bt-preview-choices,.bt-preview-pair{grid-template-columns:minmax(0,1fr)}}
@media(pointer:coarse){.bt-result-preview button{min-height:44px}}
`
