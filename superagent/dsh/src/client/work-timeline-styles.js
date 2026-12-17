export const WORK_TIMELINE_CSS = `
.bt-work-board[data-work-view=timeline] .bt-work-results{display:flex;flex-direction:column;overflow:hidden;padding-bottom:0}
.bt-timeline{display:flex;flex:1;flex-direction:column;min-height:0;min-width:0;--timeline-key:180px;color:var(--bt-ink);font-size:var(--bt-font-body)}
.bt-timeline-tools{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding-block:8px}
.bt-timeline-tools [aria-pressed=true]{color:var(--bt-accent-text);background:var(--bt-active)}
.bt-timeline-tools span{margin-inline:auto 4px;color:var(--bt-ink-2);font-variant-numeric:tabular-nums}
.bt-timeline-scroll{overflow:auto;overscroll-behavior:contain;overflow-anchor:none;min-height:0;flex:1;scroll-padding:46px 12px 10px calc(var(--timeline-key) + 12px);border-block:1px solid var(--bt-line)}
.bt-timeline-plot{min-width:calc(var(--timeline-key) + 900px);--timeline-width:80%}
.bt-timeline-plot[data-untimed=true]{min-width:calc(var(--timeline-key) + 1080px);--timeline-width:66.6667%}
.bt-timeline-axis,.bt-timeline-lane{display:grid;grid-template-columns:var(--timeline-key) 1fr;position:relative;border-bottom:1px solid var(--bt-line)}
.bt-timeline-key,.bt-timeline-axis{background:var(--bt-main);position:sticky;z-index:2}
.bt-timeline-axis{top:0;z-index:3;color:var(--bt-ink-2);font-size:var(--bt-font-small);font-variant-numeric:tabular-nums}
.bt-timeline-key{left:0;display:grid;align-content:center;gap:3px;min-width:0;padding:10px 12px;border-right:1px solid var(--bt-line)}
.bt-timeline-key span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.bt-timeline small{font-size:var(--bt-font-small);color:var(--bt-ink-2)}
.bt-timeline-track{position:relative;width:var(--timeline-width);margin-left:6px;min-height:36px}
.bt-timeline-axis .bt-timeline-track span{position:absolute;top:50%;transform:translateY(-50%);padding-inline:5px;max-width:24%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-timeline-track i{position:absolute;inset-block:0;border-left:1px solid var(--bt-line)}
.bt-timeline [data-role=main]{--timeline-color:var(--bt-accent-text)}
.bt-timeline [data-role=router]{--timeline-color:var(--bt-ink-2)}
.bt-timeline [data-role=worker]{--timeline-color:var(--bt-ink)}
.bt-timeline-lane[data-selected=true] .bt-timeline-key{background:var(--bt-active)}
.bt-timeline-mark,.bt-timeline-sequence button{color:var(--bt-ink);font:inherit;text-align:start;background:transparent;border:0;cursor:pointer;border-radius:var(--bt-radius-input)}
.bt-timeline-mark{position:absolute;display:flex;flex-direction:column;justify-content:center;gap:1px;min-width:154px;height:40px;padding:0 4px 0 12px;line-height:1.2;box-sizing:border-box}
.bt-timeline-mark span,.bt-timeline-mark small{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-timeline-mark::before{position:absolute;content:'';left:0;top:5px;height:30px;border-left:4px solid var(--timeline-color);border-radius:4px}
.bt-timeline-mark[data-type=point]::before{width:7px;height:7px;top:10px;transform:rotate(45deg);border:0;background:var(--timeline-color)}
.bt-timeline-mark[data-type=interval]::after{position:absolute;content:'';inset:0 auto 0 0;width:var(--span);border-top:3px solid var(--timeline-color);pointer-events:none}
.bt-timeline-mark[data-ongoing=true]::after{border-top-style:dashed}
.bt-timeline-mark[data-historical=true]{--timeline-color:var(--bt-ink-2);color:var(--bt-ink-2)}
.bt-timeline-mark:hover,.bt-timeline-sequence button:hover{background:var(--bt-hover)}
.bt-timeline [aria-current=true]{background:var(--bt-active);color:var(--bt-accent-text)}
.bt-timeline button:focus-visible{outline:2px solid var(--bt-focus);outline-offset:1px;z-index:1}
.bt-timeline-sequence{list-style:none;margin:0;padding:2px}
.bt-timeline-sequence li+li{border-top:1px solid var(--bt-line)}
.bt-timeline-sequence button{width:100%;display:grid;gap:6px 16px;grid-template-columns:minmax(0,1fr) minmax(0,1fr);padding:12px;overflow-wrap:anywhere}
.bt-timeline-sequence span:nth-child(3){color:var(--bt-ink-2);font-variant-numeric:tabular-nums;font-size:var(--bt-font-small)}
.bt-timeline>p{margin:8px 0;color:var(--bt-ink-2);font-size:var(--bt-font-small);overflow-wrap:anywhere}
.bt-timeline-reading{max-height:5.4em;overflow:auto;overscroll-behavior:contain;line-height:1.4}
`
