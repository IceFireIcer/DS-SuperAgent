export const SOURCE_CENTER_CSS = `
.bt-source-center{container-type:inline-size;box-sizing:border-box;flex:1 1 auto;min-height:0;height:100%;overflow:auto;padding:20px 24px;min-width:0;color:var(--bt-ink);font:400 14px/1.55 var(--bt-font);overflow-wrap:anywhere;user-select:text}
.bt-source-toolbar,.bt-source-line{display:flex;align-items:center;flex-wrap:wrap;gap:12px}
.bt-source-toolbar{margin-bottom:20px;align-items:end}
.bt-source-toolbar h1{font-size:20px;line-height:1.4;margin:0 auto 0 0}
.bt-source-center label{min-width:0;max-width:100%;display:grid;gap:6px;font-size:13px}
.bt-source-center select{min-width:0;max-width:min(100%,320px);min-height:36px;padding:6px 10px;border:1px solid var(--bt-line);border-radius:6px;background:var(--bt-card);color:inherit;font:inherit}
.bt-source-columns{display:grid;grid-template-columns:minmax(230px,.5fr) minmax(0,1fr);align-items:start;gap:24px}
.bt-source-center:not(.has-selection) .bt-source-columns{grid-template-columns:minmax(0,1fr)}
.bt-source-list{min-width:0}.bt-source-list>ol{list-style:none;margin:12px 0;padding:0;display:grid;gap:8px}
.bt-source-list li{min-width:0}.bt-source-list li>button{min-width:0;box-sizing:border-box;width:100%;display:grid;gap:6px;text-align:start;background:var(--bt-card);color:inherit;border:1px solid var(--bt-line);border-radius:8px;padding:12px;font:inherit;cursor:pointer;overflow-wrap:anywhere}
.bt-source-list li>button[aria-pressed=true]{background:var(--bt-active);border-color:var(--bt-focus);box-shadow:inset 3px 0 0 var(--bt-focus)}
.bt-source-list li>button span,.bt-source-list time,.bt-source-count{color:var(--bt-ink-2);font-size:12px}
.bt-source-detail{min-width:0;border-inline-start:1px solid var(--bt-line);padding-inline-start:24px}
.bt-source-detail h2{font-size:18px;line-height:1.5;margin:20px 0 12px;overflow-wrap:anywhere}
.bt-source-detail h3{font-size:15px;margin:24px 0 12px}.bt-source-detail h4{font-size:14px;margin:0}
.bt-source-content{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}
.bt-source-fields{margin:12px 0;display:grid;gap:10px}.bt-source-fields>div{display:grid;grid-template-columns:minmax(100px,.42fr) minmax(0,1fr);gap:12px}
.bt-source-fields dt{color:var(--bt-ink-2);font-size:12px}.bt-source-fields dd{margin:0;font-size:13px;overflow-wrap:anywhere}
.bt-source-chain{margin:12px 0;padding-inline-start:24px}.bt-source-chain>li{padding:0 0 16px 8px}.bt-source-chain p{font-size:13px;line-height:1.6;margin:8px 0}
.bt-source-target{border:1px solid var(--bt-line);border-radius:8px;margin:12px 0;padding:14px;overflow-wrap:anywhere}
.bt-source-target strong{font-size:12px}.bt-source-receipts{display:grid;gap:12px;padding-inline-start:18px;font-size:13px}
.bt-source-receipts>li>time{display:block;color:var(--bt-ink-2);margin:4px 0}
.bt-source-technical{font-size:12px;color:var(--bt-ink-2);font-variant-numeric:tabular-nums;margin-top:12px}.bt-source-technical summary{cursor:pointer;padding:4px 0}
.bt-source-center button:focus-visible,.bt-source-center select:focus-visible,.bt-source-center summary:focus-visible{outline:2px solid var(--bt-focus);outline-offset:3px}
.bt-source-list li>button:hover{background:var(--bt-hover)}
.bt-source-list li>button>strong{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.bt-source-list li>button[aria-pressed=true] strong,.bt-source-target strong{color:var(--bt-ink-cyan)}
.bt-source-center time{font-variant-numeric:tabular-nums}
.bt-source-center summary{cursor:pointer}
.bt-source-detail{scroll-margin-top:12px}
.bt-source-detail h2:focus{outline:none}
.bt-source-list>ol,.bt-source-target{max-width:100%}
@container (max-width:700px){.bt-source-columns{grid-template-columns:minmax(0,1fr)}.bt-source-center.has-selection .bt-source-list{display:none}.bt-source-detail{border-inline-start:0;padding-inline-start:0}}
`
