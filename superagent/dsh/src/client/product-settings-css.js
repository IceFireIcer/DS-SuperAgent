export const PRODUCT_SETTINGS_CSS = `
:root {
  --bt-ps-text: var(--bt-font-body);
  --bt-ps-small: 13px;
  --bt-ps-caption: var(--bt-font-small);
  --bt-ps-title: var(--bt-font-page);
  --bt-ps-stat: var(--bt-font-page);
  --bt-ps-radius-card: var(--bt-radius-card);
  --bt-ps-radius-control: var(--bt-radius-input);
  --bt-ps-radius-small: var(--bt-radius-menu-item);
  --bt-ps-radius-pill: var(--bt-radius-pill);
  --bt-ps-gap: 24px;
}
.bt-ps-page { min-height: 0; color: var(--bt-ink); font-family: var(--bt-font); }
.bt-ps-page > .bt-settings-head { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 16px 24px; }
.bt-ps-page > .bt-settings-head h2 { flex: 1; min-width: 0; margin: 0; font-size: var(--bt-ps-title); line-height: 28px; overflow-wrap: anywhere; }
.bt-ps-page > .bt-settings-scroll { min-height: 0; padding: 4px 24px 24px; gap: var(--bt-ps-gap); }
:is(.bt-ps-page, .bt-superagent-settings) .bt-settings-scroll { container: bt-settings-content / inline-size; }
.bt-superagent-settings .bt-settings-scroll { background: var(--bt-main); }
.bt-set-part-body, .bt-set-effective { display: flex; flex-direction: column; gap: 28px; min-width: 0; }
.bt-set-part-body[hidden], .bt-set-palette .bt-set-search-list[hidden] { display: none; }
.bt-set-part-body > .bt-ps-description, .bt-set-effective > .bt-ps-description { margin: 0; }
.bt-set-effective { gap: 4px; }
.bt-set-effective details { font-size: var(--bt-ps-small); line-height: 20px; }
.bt-set-effective summary {
  display: flex; align-items: center; gap: 8px; width: fit-content; max-width: 100%; padding-block: 4px;
  color: var(--bt-ink-2); cursor: pointer; list-style: none; font-weight: 500;
}
.bt-set-effective summary::-webkit-details-marker { display: none; }
.bt-set-effective summary::before {
  content: ''; flex: none; width: 6px; height: 6px; margin-inline: 2px;
  border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; rotate: -45deg;
}
.bt-set-effective details[open] > summary::before { rotate: 45deg; }
.bt-set-effective details[open] > summary, .bt-set-effective summary:hover { color: var(--bt-accent-text); }
.bt-set-effective .bt-ps-details { margin-top: 8px; border-radius: var(--bt-ps-radius-control); background: var(--bt-surface-raised); }

.bt-ps-content { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: var(--bt-ps-gap); min-width: 0; }
.bt-ps-section, .bt-ps-content { font-size: var(--bt-ps-text); line-height: var(--bt-line-body); }
.bt-ps-section { display: flex; flex-direction: column; gap: 4px; }
.bt-ps-section > h3, .bt-set-part .bt-set-section > h3 {
  margin: 0; padding: 0; font-size: var(--bt-font-heading); line-height: var(--bt-line-control); font-weight: 600; color: var(--bt-ink);
}
.bt-set-part .bt-set-section:not(.bt-ps-section) > h3 { margin-bottom: 4px; }
.bt-set-section:not(.bt-ps-section) > .bt-set-card + .bt-set-card { margin-block-start: var(--bt-ps-gap); }
.bt-ps-hint, .bt-ps-description, .bt-set-part .bt-set-hint {
  font-size: var(--bt-ps-small); line-height: 19px; color: var(--bt-ink-2); overflow-wrap: anywhere;
}
.bt-superagent-settings :where(details > summary) { min-height: 28px; cursor: pointer; }
.bt-ps-section > .bt-ps-description { margin: 0 0 4px; }
.bt-ps-card {
  min-width: 0; background: var(--bt-surface-raised); border: 1px solid var(--bt-line);
  border-radius: var(--bt-ps-radius-card); box-shadow: var(--bt-card-shadow);
}
/* The settings sheet groups rows by whitespace. Independent role editors and
   cards rendered outside the sheet still need their own edges. */
.bt-set-part .bt-set-section:not(:where(.bt-role-editor *)) > .bt-set-card {
  --bt-ps-inset: 0px;
  background: none; border: 0; border-radius: var(--bt-radius-none); box-shadow: none;
}
.bt-ps-card > :not(.bt-set-row, .bt-ps-empty, .bt-ps-details, .bt-ps-notice) { padding: 12px var(--bt-ps-inset, 16px); }
.bt-ps-card > p { margin: 0; }
.bt-ps-card > button.bt-soft { margin: 8px var(--bt-ps-inset, 16px); align-self: flex-start; padding: 4px 12px; }
.bt-ps-row.bt-set-row, .bt-set-part .bt-set-row {
  gap: 16px; min-height: 48px; padding: 8px var(--bt-ps-inset, 16px);
  line-height: var(--bt-line-body); overflow-wrap: anywhere;
}
.bt-set-part .bt-set-copy { gap: 2px; }
.bt-set-part .bt-set-section:not(:where(.bt-role-editor *)) > .bt-set-card > .bt-set-row { border-radius: var(--bt-radius-none); }
.bt-set-part .bt-set-row:has(:focus-visible) { background: color-mix(in srgb, var(--bt-accent-soft) 35%, transparent); }
.bt-ps-row.bt-ps-stack { align-items: stretch; flex-direction: column; gap: 8px; }
.bt-ps-label { font-weight: 500; color: var(--bt-ink); }
.bt-ps-control, .bt-ps-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; max-width: 100%; }
.bt-ps-row .bt-set-copy { min-width: 0; }
.bt-ps-row .bt-ps-control { flex: 0 1 auto; width: fit-content; max-width: min(420px, 58%); }
.bt-ps-stack .bt-ps-control { width: 100%; max-width: 100%; }
.bt-ps-stack .bt-ps-control > :is(input:not([type=checkbox]), textarea) { flex: 1 1 auto; }
.bt-ps-control > :is(input, select, textarea) { min-width: 0; max-width: 100%; }
.bt-ps-control > .bt-switch {
  position: relative; flex: none; width: 36px; height: 20px; padding: 0; border: 0; cursor: pointer;
  border-radius: var(--bt-ps-radius-pill); background: var(--bt-control-edge);
}
.bt-ps-control > .bt-switch[aria-checked=true] { background: var(--bt-accent); }
.bt-ps-control > .bt-switch:disabled { opacity: .45; cursor: default; }
.bt-ps-control .bt-switch-knob {
  position: absolute; inset: 2px auto auto 2px; width: 16px; height: 16px;
  border-radius: var(--bt-ps-radius-pill); background: var(--bt-knob); box-shadow: var(--bt-shadow-sm);
}
.bt-ps-control > .bt-switch[aria-checked=true] .bt-switch-knob { transform: translateX(16px); }
:is(.bt-ps-page, .bt-ps-content, .bt-ps-card) .bt-bs-input {
  box-sizing: border-box; min-width: 0; max-width: 100%; min-height: 36px; padding: 4px 12px;
  border: 1px solid var(--bt-control-edge); border-radius: var(--bt-ps-radius-control);
  background: var(--bt-surface-raised); color: var(--bt-ink); font: inherit;
}
:is(.bt-ps-page, .bt-ps-content, .bt-ps-card) textarea.bt-bs-input { padding: 8px 12px; resize: vertical; }
:is(.bt-ps-page, .bt-ps-content, .bt-ps-card) :is(button, input, select, textarea, summary, a[href]):focus-visible {
  outline: 2px solid var(--bt-focus); outline-offset: 2px;
}
.bt-ps-content :is(input[type=checkbox], input[type=radio]) { accent-color: var(--bt-accent); }
.bt-ps-content input[type=file] { max-width: 100%; color: var(--bt-ink-2); font: inherit; }
.bt-ps-content input[type=file]::file-selector-button {
  min-height: 32px; margin-inline-end: 8px; padding: 0 12px; border: 1px solid var(--bt-line);
  border-radius: var(--bt-ps-radius-control); background: var(--bt-surface-soft); color: var(--bt-ink); font: inherit;
  font-size: var(--bt-ps-small); cursor: pointer;
}

.bt-ps-empty { padding: 24px 16px; text-align: center; color: var(--bt-ink-2); font-size: var(--bt-ps-text); line-height: 20px; }
.bt-ps-empty p { margin: 0; }
.bt-ps-empty > * + * { margin-top: 8px; }
.bt-ps-stats {
  display: grid; grid-template-columns: repeat(var(--bt-ps-columns), minmax(0, 1fr)); gap: 16px;
  margin: 0; padding: 16px; background: var(--bt-surface-raised); border-radius: var(--bt-ps-radius-card);
}
.bt-ps-stat { display: flex; flex-direction: column; gap: 4px; overflow-wrap: anywhere; }
.bt-ps-stat dt { font-size: var(--bt-ps-small); line-height: 18px; color: var(--bt-ink-2); }
.bt-ps-stat dd { margin: 0; font-size: var(--bt-ps-stat); line-height: 28px; font-weight: 600; font-variant-numeric: tabular-nums; }
.bt-ps-stat dd.bt-ps-description { font-size: var(--bt-ps-small); line-height: 18px; font-weight: 400; }
.bt-ps-chip {
  display: inline-flex; align-items: center; align-self: flex-start; max-width: 100%; box-sizing: border-box;
  padding: 2px 6px; border-radius: var(--bt-radius-tag); font-size: var(--bt-ps-caption); line-height: 16px;
  overflow-wrap: anywhere; background: var(--bt-tag-bg); color: var(--bt-tag-ink);
}
.bt-ps-chip[data-tone=accent] { background: var(--bt-accent-soft); color: var(--bt-ink); }
.bt-ps-chip[data-tone=success] { background: color-mix(in srgb, var(--bt-green) 14%, transparent); color: var(--bt-ink); }
.bt-ps-chip[data-tone=warn] { background: color-mix(in srgb, var(--bt-star) 14%, transparent); color: var(--bt-warn); }
.bt-ps-chip[data-tone=danger] { background: color-mix(in srgb, var(--bt-danger) 10%, transparent); color: var(--bt-ink); }
.bt-ps-notice {
  display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 12px 16px;
  border-radius: var(--bt-ps-radius-control); color: var(--bt-ink); background: var(--bt-surface-soft);
}
.bt-ps-card > .bt-ps-notice { margin: 8px; border: 0; }
.bt-ps-notice[data-tone=accent] { background: var(--bt-accent-soft); }
.bt-ps-notice[data-tone=warn] { background: color-mix(in srgb, var(--bt-star) 10%, transparent); }
.bt-ps-notice[data-tone=success] { background: color-mix(in srgb, var(--bt-green) 10%, transparent); }
.bt-ps-notice[data-tone=danger] { background: var(--bt-danger-soft, color-mix(in srgb, var(--bt-danger) 10%, transparent)); }
.bt-ps-notice-copy { flex: 1 1 180px; min-width: 0; }
.bt-ps-notice-copy strong { display: block; font-size: var(--bt-ps-text); line-height: 20px; font-weight: 600; }
.bt-ps-notice-copy strong + .bt-ps-description { margin-top: 4px; }
.bt-ps-details { margin: 0; }
.bt-ps-detail { display: flex; align-items: baseline; gap: 12px; padding: 12px var(--bt-ps-inset, 16px); font-size: var(--bt-ps-text); line-height: 20px; overflow-wrap: anywhere; }
.bt-ps-detail + .bt-ps-detail { border-top: 1px solid var(--bt-line); }
.bt-ps-detail dt { flex: 1; min-width: 0; }
.bt-ps-detail dd { margin: 0; max-width: 70%; text-align: end; font-size: var(--bt-ps-small); line-height: 20px; color: var(--bt-ink-2); }

.bt-superagent-settings .bt-set-part :is(.bt-set-row:has(> .bt-set-copy):has(> .bt-set-control), .bt-ps-detail) {
  display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); align-items: center; gap: 8px 24px;
}
.bt-superagent-settings .bt-set-part :is(.bt-set-copy, .bt-set-control, .bt-ps-detail dd, .bt-main-settings-route) {
  min-width: 0; width: 100%; max-width: 100%; white-space: normal; overflow-wrap: anywhere;
}
.bt-superagent-settings .bt-set-part .bt-set-control { flex-wrap: wrap; justify-content: flex-end; }
.bt-superagent-settings .bt-set-part .bt-set-control > .bt-choice:only-child { max-width: min(100%, 320px); }
.bt-superagent-settings .bt-set-part .bt-ps-stack .bt-set-control { justify-content: flex-start; }
.bt-superagent-settings .bt-set-part .bt-ps-stack .bt-set-control > .bt-choice:only-child { max-width: 100%; }
.bt-superagent-settings .bt-set-control > :is(input:not([type=checkbox], [type=radio], [type=color]), textarea, select) {
  box-sizing: border-box; width: 100%; min-width: 0; max-width: 100%; min-height: 36px;
}
.bt-superagent-settings .bt-set-part .bt-set-row:is(.bt-ps-stack, :has(textarea), :has(.bt-set-hint:only-child)) { grid-template-columns: minmax(0, 1fr); }
.bt-superagent-settings .bt-set-part :is(.bt-set-section, .bt-set-card, .bt-ps-section, .bt-ps-content, fieldset, form) { box-sizing: border-box; min-width: 0; max-width: 100%; }
.bt-superagent-settings .bt-set-part :is(pre, .bt-table-scroll) { max-width: 100%; overflow: auto; }
.bt-superagent-settings .bt-set-part :is(code, .bt-set-hint, .bt-ps-description) { overflow-wrap: anywhere; white-space: pre-wrap; }
.bt-superagent-settings .bt-set-part .bt-set-control > a { color: var(--bt-accent-text); text-underline-offset: 3px; }
.bt-superagent-settings .bt-set-part .bt-choice-trigger {
  background: var(--bt-surface-soft); border: 1px solid var(--bt-line); padding-inline: 12px 10px;
}
.bt-superagent-settings .bt-set-part .bt-choice-trigger:enabled:hover { background: var(--bt-surface-hover); }
.bt-superagent-settings .bt-set-part .bt-choice-trigger[aria-expanded=true] {
  background: var(--bt-active); border-color: var(--bt-focus);
}
.bt-superagent-settings .bt-settings-save { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; padding-block: 12px; border-top: 1px solid var(--bt-line); }
.bt-settings-save [role=status] { margin-inline-end: auto; color: var(--bt-ink-2); font-size: var(--bt-ps-small); }
.bt-superagent-settings button:is(.bt-soft, .bt-send, .bt-primary, .bt-bs-danger) {
  --bt-button-bg: var(--bt-surface-soft);
  --bt-button-hover: var(--bt-surface-hover);
  --bt-button-pressed: var(--bt-surface-pressed);
  box-sizing: border-box; min-height: 34px; height: auto; max-width: 100%; padding: 6px 12px;
  font: 500 var(--bt-font-control)/var(--bt-line-heading) var(--bt-font); white-space: normal; overflow-wrap: anywhere;
  border: 1px solid var(--bt-line-2); border-radius: var(--bt-ps-radius-control); cursor: pointer;
  background: var(--bt-button-bg); color: var(--bt-ink);
}
.bt-superagent-settings button.bt-soft-sm { min-height: 32px; padding: 4px 10px; }
.bt-superagent-settings button:is(.bt-send, .bt-primary, .bt-soft:where([type=submit])) {
  --bt-button-bg: var(--bt-accent);
  --bt-button-hover: var(--bt-accent-hover);
  --bt-button-pressed: var(--bt-accent-pressed);
  color: var(--bt-accent-ink); font-weight: 600; border-color: var(--bt-focus);
}
.bt-superagent-settings button:is(.bt-danger, .bt-bs-danger) {
  --bt-button-bg: var(--bt-surface-raised);
  --bt-button-hover: color-mix(in srgb, var(--bt-danger) 5%, var(--bt-surface-raised));
  --bt-button-pressed: color-mix(in srgb, var(--bt-danger) 10%, var(--bt-surface-raised));
  color: var(--bt-danger); border-color: color-mix(in srgb, var(--bt-danger) 40%, transparent);
}
.bt-superagent-settings button:is(.bt-soft, .bt-send, .bt-primary, .bt-bs-danger):enabled:not([aria-disabled=true], [aria-busy=true]):hover {
  background: var(--bt-button-hover);
}
.bt-superagent-settings button:is(.bt-soft, .bt-send, .bt-primary, .bt-bs-danger):enabled:not([aria-disabled=true], [aria-busy=true]):active {
  background: var(--bt-button-pressed);
}
.bt-superagent-settings button:is(.bt-soft, .bt-send, .bt-primary, .bt-bs-danger):is(:disabled, [aria-disabled=true]) {
  background: var(--bt-surface-soft); color: var(--bt-ink-2); border-color: var(--bt-line); cursor: not-allowed; opacity: 1;
}
.bt-superagent-settings button:is(.bt-soft, .bt-send, .bt-primary, .bt-bs-danger)[aria-busy=true] {
  background: var(--bt-active); border-color: var(--bt-focus); color: var(--bt-accent-text); cursor: progress; opacity: 1;
}
.bt-superagent-settings button[aria-busy=true]::before {
  content: ''; display: inline-block; width: .8em; height: .8em; margin-inline-end: 6px; vertical-align: -.12em;
  border: 2px solid currentColor; border-inline-end-color: transparent; border-radius: var(--bt-radius-round);
}
.bt-superagent-settings .bt-appearance .bt-seg { min-width: 0; max-width: 100%; box-sizing: border-box; }
.bt-superagent-settings .bt-appearance .bt-seg button {
  flex: 1 1 auto; min-height: 32px; height: auto; padding: 4px 10px; line-height: var(--bt-line-heading);
}
.bt-superagent-settings .bt-seg button:enabled:hover { color: var(--bt-ink); background: var(--bt-surface-hover); }
.bt-superagent-settings .bt-seg button[aria-pressed=true] { color: var(--bt-ink); font-weight: 500; }
.bt-superagent-settings .bt-seg button:enabled:active { background: var(--bt-surface-pressed); }
.bt-superagent-settings .bt-soft[aria-pressed=true]:enabled {
  --bt-button-bg: var(--bt-active); border-color: var(--bt-focus); color: var(--bt-accent-text); font-weight: 600;
}
.bt-superagent-settings :is(input[type=checkbox], input[type=radio]) { accent-color: var(--bt-focus); }
.bt-superagent-settings input[type=checkbox][role=switch] {
  appearance: none; flex: none; width: 36px; height: 20px; margin: 0; padding: 2px; box-sizing: border-box;
  border: 0; border-radius: var(--bt-radius-pill); background: var(--bt-control-edge); cursor: pointer;
}
.bt-superagent-settings input[type=checkbox][role=switch]::before {
  content: ''; display: block; width: 16px; height: 16px; border-radius: var(--bt-radius-round);
  background: var(--bt-knob); box-shadow: var(--bt-shadow-sm);
}
.bt-superagent-settings input[type=checkbox][role=switch]:checked,
.bt-superagent-settings .bt-ps-control > .bt-switch[aria-checked=true] { background: var(--bt-focus); }
.bt-superagent-settings input[type=checkbox][role=switch]:checked::before { transform: translateX(16px); }
.bt-superagent-settings input[type=checkbox][role=switch]:disabled { opacity: .5; cursor: not-allowed; }
.bt-superagent-settings [role=switch]:enabled:hover { box-shadow: 0 0 0 3px var(--bt-hover); }
.bt-superagent-settings [role=switch]:enabled:active { box-shadow: 0 0 0 3px var(--bt-line-2); }
@media (forced-colors: active) {
  .bt-superagent-settings input[type=checkbox][role=switch] { appearance: auto; }
  .bt-superagent-settings input[type=checkbox][role=switch]::before { content: none; }
}
@keyframes bt-settings-busy { to { rotate: 1turn; } }
@container bt-settings-content (width < 640px) {
  .bt-superagent-settings .bt-set-part :is(.bt-set-row:has(> .bt-set-copy):has(> .bt-set-control), .bt-ps-detail) { grid-template-columns: minmax(0, 1fr); }
  .bt-superagent-settings .bt-set-part .bt-set-control { justify-content: flex-start; }
  .bt-superagent-settings .bt-set-part .bt-set-control > .bt-choice:only-child { max-width: 100%; }
  .bt-superagent-settings .bt-set-part .bt-ps-detail dd { text-align: start; }
  .bt-superagent-settings .bt-main-settings-use { grid-template-columns: auto minmax(0, 1fr); }
  .bt-superagent-settings .bt-main-settings-use :is(time, .bt-main-settings-use-session) { grid-column: 1 / -1; }
  .bt-ps-row.bt-set-row { align-items: stretch; flex-direction: column; gap: 8px; }
  .bt-ps-row .bt-ps-control { width: 100%; max-width: 100%; }
  .bt-ps-stats { grid-template-columns: repeat(min(var(--bt-ps-columns), 2), minmax(0, 1fr)); }
}

@media (prefers-reduced-motion: no-preference) {
  body:not([data-bt-motion=quiet]) .bt-superagent-settings input[role=switch]::before { transition: transform var(--bt-duration-base) var(--bt-ease-spring); }
  body:not([data-bt-motion=quiet]) .bt-superagent-settings button[aria-busy=true]::before { animation: bt-settings-busy .85s linear infinite; }
  body:not([data-bt-motion=quiet]) .bt-set-effective summary::before { transition: rotate var(--bt-duration-base) var(--bt-ease-spring); }
  body:not([data-bt-motion=quiet]) .bt-set-part .bt-set-row,
  body:not([data-bt-motion=quiet]) .bt-ps-control > .bt-switch { transition: background-color var(--bt-duration-fast); }
  body:not([data-bt-motion=quiet]) .bt-ps-control .bt-switch-knob {
    transition: transform var(--bt-duration-base) var(--bt-ease-spring);
  }
  body:not([data-bt-motion=quiet]) .bt-ps-control > .bt-switch:active:not(:disabled) .bt-switch-knob { transform: translateX(2px) scaleX(1.25); }
  body:not([data-bt-motion=quiet]) .bt-ps-control > .bt-switch[aria-checked=true]:active:not(:disabled) .bt-switch-knob { transform: translateX(14px) scaleX(1.25); }
  @supports (interpolate-size: allow-keywords) and selector(details::details-content) {
    body:not([data-bt-motion=quiet]) .bt-set-part details::details-content {
      interpolate-size: allow-keywords; block-size: 0; overflow: clip; opacity: 0;
      transition: block-size var(--bt-duration-base) var(--bt-ease-out), opacity var(--bt-duration-fast),
        content-visibility var(--bt-duration-base) allow-discrete;
    }
    body:not([data-bt-motion=quiet]) .bt-set-part details[open]::details-content {
      block-size: auto; opacity: 1; overflow: visible;
      transition: block-size var(--bt-duration-base) var(--bt-ease-out), opacity var(--bt-duration-base),
        content-visibility var(--bt-duration-base) allow-discrete, overflow 0s var(--bt-duration-base) allow-discrete;
    }
  }
}
body[data-bt-motion=quiet] :is(.bt-ps-control > .bt-switch, .bt-ps-control .bt-switch-knob, .bt-set-disclosure > svg) { transition: none; }
@media (prefers-reduced-motion: reduce) {
  .bt-ps-control > .bt-switch, .bt-ps-control .bt-switch-knob, .bt-set-disclosure > svg { transition: none; }
}
`
