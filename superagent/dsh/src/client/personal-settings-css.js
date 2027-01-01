export const PERSONAL_SETTINGS_CSS = `
.bt-look-preview {
  display: grid; grid-template-columns: 148px minmax(0, 1fr); margin-block-end: 24px;
  border: 1px solid var(--bt-line); border-radius: var(--bt-radius-card); overflow: hidden;
  background: var(--bt-main); color: var(--bt-ink); box-shadow: var(--bt-shadow-sm);
}
.bt-look-roles { display: flex; flex-direction: column; gap: 4px; padding: 12px 8px; background: var(--bt-sidebar); }
.bt-look-roles > span {
  display: flex; align-items: center; gap: 8px; padding: 6px 10px; color: var(--bt-ink-2); font-size: var(--bt-font-small);
}
.bt-look-roles > span:first-child { border-radius: var(--bt-radius-input); background: var(--bt-active); color: var(--bt-ink); }
.bt-look-dialogue { display: flex; flex-direction: column; gap: 12px; padding: 16px; line-height: 1.5; overflow-wrap: anywhere; }
.bt-look-user { align-self: flex-end; max-width: 85%; border-radius: var(--bt-radius-bubble); padding: 8px 14px; color: var(--bt-user-ink); background: var(--bt-user); }
.bt-look-reply { display: flex; flex-direction: column; gap: 4px; }
body:not([data-bt-layout=flat]) .bt-look-reply {
  align-self: flex-start; padding: 8px 16px; background: var(--bt-bubble);
  border-radius: var(--bt-radius-popover); border-end-start-radius: var(--bt-radius-menu-item);
}
.bt-look-reply strong { font-size: var(--bt-font-small); font-weight: 600; }
.bt-look-delivery {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px; align-self: flex-start; max-width: 100%;
  padding: 10px 12px; border: 1px solid var(--bt-line); border-radius: var(--bt-radius-row); background: var(--bt-card);
}
.bt-look-delivery > span:last-child { margin-inline-start: 8px; font-size: var(--bt-font-small); color: var(--bt-accent-text); }
.bt-look-delivery > span:last-child::before {
  content: ''; display: inline-block; margin-inline-end: 6px; width: 6px; height: 6px; vertical-align: middle;
  background: var(--bt-accent); border-radius: var(--bt-radius-round);
}
.bt-appearance .bt-theme-samples { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; padding-block: 4px 16px; border: 0; }
.bt-theme-samples button {
  min-width: 0; display: flex; flex-direction: column; padding: 0; border: 1px solid var(--bt-line-2);
  background: var(--bt-card); border-radius: var(--bt-radius-input); overflow: hidden; cursor: pointer;
  color: var(--bt-ink); font: inherit; font-size: var(--bt-font-small); text-align: start;
}
.bt-theme-samples button:hover { border-color: var(--bt-control-edge); }
.bt-theme-samples button[aria-pressed=true] { border-color: var(--bt-focus); box-shadow: 0 0 0 1px var(--bt-focus); }
.bt-theme-sample { display: flex; flex-direction: column; gap: 8px; border-inline-start: 32px solid; padding: 12px; }
.bt-theme-sample > span { width: 65%; height: 8px; border-radius: var(--bt-radius-pill); }
.bt-theme-sample > span:last-child { width: 42%; align-self: flex-end; }
body:not([data-ds-dark-theme]) .bt-theme-sample[data-mode=dark],
body[data-ds-dark-theme] .bt-theme-sample[data-mode=light] { display: none; }
.bt-theme-caption { display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 6px 10px; overflow-wrap: anywhere; }
.bt-theme-caption > svg { color: var(--bt-accent-text); flex: none; }
.bt-appearance .bt-set-card + h3 { margin-top: 24px; }
.bt-ov-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.bt-ov-head h3 { font-size: var(--bt-font-heading); font-weight: 600; margin: 0; }
.bt-ov-page .bt-ov-bot { align-items: center; justify-content: center; gap: 6px; text-align: center; }
.bt-ov-bot-model[data-unavailable] { color: var(--bt-warn); }
.bt-ov-roles + .bt-set-effective, .bt-ov-tiles + .bt-ov-links { margin-top: 12px; }
@container bt-settings-content (width < 640px) {
  .bt-appearance .bt-theme-samples { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .bt-look-preview { grid-template-columns: minmax(0, 1fr); }
  .bt-look-roles { display: none; }
}
@media (prefers-reduced-motion: no-preference) {
  body:not([data-bt-motion=quiet]) .bt-theme-samples button { transition: transform var(--bt-duration-base) var(--bt-ease-spring), border-color var(--bt-duration-fast); }
  body:not([data-bt-motion=quiet]) .bt-theme-samples button:active { transform: scale(.98); }
}
`
