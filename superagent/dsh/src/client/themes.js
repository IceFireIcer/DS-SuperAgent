// Derived from DS Bot 0.3.8 (Apache-2.0), ds-bot/src/client/themes.js.
import { ACCENT_INKS, INKS, isHex, luminance } from './inks.js'
import { SHAPES, markupCache, maskCache } from './characters.js'
import { createSource } from './sources.js'

// -------------------------------------------------------------------------
// Themes. A theme names eight colors per mode; every `--bt-*` variable and the shell
// tokens derive from them, so a registered theme recolors the whole team UI.

const THEME_KEYS = ['bg', 'sidebar', 'bubble', 'card', 'text', 'user', 'userText', 'accent']
const THEMES = {
  deepseek: {
    label: 'DeepSeek',
    light: { bg: '#fcfcfc', sidebar: '#f7f7f7', bubble: '#f0f0f2', card: '#ffffff', text: '#191919', user: '#cedcff', userText: '#141414', accent: '#405ff0' },
    dark: { bg: '#141414', sidebar: '#1b1b1b', bubble: '#272729', card: '#1f1f1f', text: '#f3f3f3', user: '#2a406d', userText: '#f3f3f3', accent: '#91abff' },
  },
  mono: {
    label: 'Mono',
    light: { bg: '#ffffff', sidebar: '#f9f9f9', bubble: '#f0f0f0', card: '#ffffff', text: '#0d0d0d', user: '#0d0d0d', userText: '#ffffff', accent: '#0d0d0d' },
    dark: { bg: '#0f0f0f', sidebar: '#171717', bubble: '#242424', card: '#1c1c1c', text: '#f4f4f4', user: '#f4f4f4', userText: '#0f0f0f', accent: '#f4f4f4' },
  },
  paper: {
    label: 'Paper',
    light: { bg: '#faf9f5', sidebar: '#f3f0e8', bubble: '#ebe7dc', card: '#ffffff', text: '#1f1e1b', user: '#2b2a26', userText: '#faf9f5', accent: '#d97757' },
    dark: { bg: '#1f1e1b', sidebar: '#262521', bubble: '#34322d', card: '#2a2925', text: '#f3f0e8', user: '#f3f0e8', userText: '#1f1e1b', accent: '#e08a6d' },
  },
  moonlight: {
    label: 'Moonlight',
    light: { bg: '#f7f9fc', sidebar: '#eef2f8', bubble: '#e5ebf5', card: '#ffffff', text: '#121826', user: '#1e3a8a', userText: '#ffffff', accent: '#1e86ff' },
    dark: { bg: '#0b1020', sidebar: '#10172a', bubble: '#1a2340', card: '#141c33', text: '#e8edf7', user: '#3b6fd8', userText: '#ffffff', accent: '#4f9dff' },
  },
}
const accentInk = accent => ((luminance(accent) + 0.05) ** 2 > 1.05 * 0.05 ? '#000000' : '#ffffff')
function mix(base, tint, amount) {
  return '#' + [1, 3, 5].map(index => {
    const from = parseInt(base.slice(index, index + 2), 16)
    const to = parseInt(tint.slice(index, index + 2), 16)
    return Math.round(from + (to - from) * amount).toString(16).padStart(2, '0')
  }).join('')
}
function readable(color, surfaces, ratio, fallback) {
  const values = surfaces.map(surface => luminance(surface) + 0.05)
  const passes = ink => {
    const light = luminance(ink) + 0.05
    return values.every(value => Math.max(light, value) / Math.min(light, value) >= ratio)
  }
  if (passes(color)) return color
  for (let step = 1; step < 20; step++) {
    const ink = mix(color, fallback, step / 20)
    if (passes(ink)) return ink
  }
  return fallback
}
const rgba = (hex, alpha) => `rgba(${[1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16)).join(',')},${alpha})`
function themeVars(mode, dark, accent = mode.accent) {
  const active = mix(mode.card, accent, dark ? 0.16 : 0.075)
  const soft = mix(mode.card, mode.text, dark ? 0.05 : 0.035)
  const hover = mix(mode.card, mode.text, dark ? 0.085 : 0.06)
  const pressed = mix(mode.card, mode.text, dark ? 0.13 : 0.1)
  const surfaces = [mode.bg, mode.sidebar, mode.card, mode.bubble, active, soft, hover, pressed]
  const secondary = readable(mix(mode.card, mode.text, 0.64), surfaces, 4.5, mode.text)
  const focus = readable(accent, surfaces, 3, mode.text)
  const foreground = accentInk(accent)
  // Deepen a light-on-dark button and lighten a dark-on-light one without losing text contrast.
  const tint = foreground === '#ffffff' ? '#000000' : '#ffffff'
  return {
    '--bt-ink': mode.text, '--bt-ink-2': secondary, '--bt-ink-3': secondary,
    '--bt-bubble': mode.bubble, '--bt-sidebar': mode.sidebar, '--bt-main': mode.bg, '--bt-card': mode.card,
    '--bt-surface-raised': mode.card,
    '--bt-surface-soft': soft, '--bt-surface-hover': hover, '--bt-surface-pressed': pressed,
    '--bt-shadow-sm': dark ? '0 1px 3px rgba(0,0,0,.28)' : '0 1px 3px rgba(0,0,0,.06)',
    '--bt-shadow-md': dark ? '0 4px 18px -4px rgba(0,0,0,.46)' : '0 6px 18px -5px rgba(0,0,0,.12),0 1px 3px rgba(0,0,0,.04)',
    '--bt-shadow-lg': dark ? '0 16px 48px -8px rgba(0,0,0,.58)' : '0 16px 48px -8px rgba(0,0,0,.15),0 2px 6px rgba(0,0,0,.05)',
    '--bt-line': rgba(mode.text, 0.08), '--bt-line-2': rgba(mode.text, 0.15), '--bt-line-weak': rgba(mode.text, 0.1),
    '--bt-hover': dark ? 'rgba(160,160,160,.12)' : 'rgba(119,119,119,.09)',
    '--bt-active': active, '--bt-focus': focus,
    '--bt-control-edge': readable(mix(mode.card, mode.text, 0.5), surfaces, 3, mode.text),
    '--bt-accent-text': readable(accent, surfaces, 4.5, mode.text),
    '--bt-accent': accent, '--bt-accent-ink': foreground,
    '--bt-accent-hover': mix(accent, tint, 0.12), '--bt-accent-pressed': mix(accent, tint, 0.23),
    '--bt-user': mode.user, '--bt-user-ink': mode.userText,
    '--bt-tag-bg': rgba(mode.text, dark ? 0.09 : 0.06), '--bt-tag-ink': secondary,
    '--bt-warn': readable(dark ? '#f0b84a' : '#8a5000', surfaces, 4.5, mode.text),
    '--bt-danger': readable(dark ? '#ff949c' : '#b72135', surfaces, 4.5, mode.text),
    '--bt-green': readable(dark ? '#59d49c' : '#067143', surfaces, 4.5, mode.text),
    '--bt-glass-bg': `color-mix(in srgb,var(--bt-main) ${dark ? 74 : 78}%,transparent)`,
    '--bt-glass-border': dark ? 'rgba(255,255,255,.13)' : 'rgba(255,255,255,.72)',
    '--bt-glass-rim': dark ? 'rgba(255,255,255,.11)' : 'rgba(20,20,20,.09)',
    '--bt-glass-shadow': dark
      ? '0 12px 32px -6px rgba(0,0,0,.42),0 2px 8px -1px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,255,.12)'
      : '0 8px 28px -6px rgba(0,0,0,.08),0 2px 6px -1px rgba(0,0,0,.04),inset 0 1px 0 rgba(255,255,255,.82)',
    '--bt-dialog-shadow': dark ? '0 24px 70px rgba(0,0,0,.55),0 2px 8px rgba(0,0,0,.3)' : '0 24px 70px rgba(0,0,0,.18),0 2px 8px rgba(0,0,0,.06)',
    '--bt-card-shadow': dark ? '0 1px 2px rgba(0,0,0,.35)' : '0 1px 2px rgba(0,0,0,.03)',
    '--bt-nav-thumb-bg': 'color-mix(in srgb,var(--bt-card) 82%,var(--bt-active))',
    '--bt-nav-thumb-shadow': dark ? '0 1px 3px rgba(0,0,0,.28)' : '0 1px 3px rgba(0,0,0,.08)',
    '--bt-accent-soft': `color-mix(in srgb,var(--bt-accent) ${dark ? 18 : 14}%,transparent)`,
    '--bt-danger-soft': `color-mix(in srgb,var(--bt-danger) ${dark ? 18 : 14}%,transparent)`,
    '--bt-danger-glow': `color-mix(in srgb,var(--bt-danger) ${dark ? 28 : 24}%,transparent)`,
    '--bt-q-edge': rgba(mode.text, dark ? 0.16 : 0.1),
    '--bt-q-rule': rgba(mode.text, dark ? 0.12 : 0.08),
    '--bt-q-rule-2': rgba(mode.text, dark ? 0.08 : 0.05),
    ...Object.fromEntries(Object.entries(INKS).map(([id, colors]) => [`--bt-ink-${id}`, colors[Number(dark)]])),
  }
}
const declarations = vars => Object.entries(vars).map(([name, value]) => `${name}:${value}`).join(';')
// A preset accent is saved as its light value; in dark mode it takes the preset's dark
// value, as role names do, so Charcoal does not vanish on a dark background. A custom
// accent is the same in both modes. A preset is matched the way Settings marks it.
const darkAccent = (accent) => {
  const ink = ACCENT_INKS.find(id => INKS[id][0] === accent)
  return ink === undefined ? accent : INKS[ink][1]
}
const DARK_ROOT = ':root:has(> body[data-ds-dark-theme])'
export const themeCss = (theme, accent, { fallback = false } = {}) => {
  const selected = isHex(accent) ? accent : undefined
  const selector = root => fallback ? `:where(${root})` : root
  return `${selector(':root')}{${declarations(themeVars(theme.light, false, selected))}}
${selector(DARK_ROOT)}{${declarations(themeVars(theme.dark, true, darkAccent(selected)))}}
${theme.css ?? ''}`
}

export const FOUNDATION_TOKENS_CSS = `
:root{
  --bt-star:#ff9800;
  --bt-knob:#ffffff;
  --bt-static-light:#ffffff;
  --bt-mark-ink:var(--bt-ink);
  --bt-mark-linear:#5e6ad2;
  --bt-mark-sentry:#6c5fc7;
  --bt-mark-stripe:#635bff;
  --bt-mark-square:#006aff;
  --bt-mark-supabase:#3ecf8e;
  --bt-mark-neon:#00c885;
  --bt-mark-intercom:#0057ff;
  --bt-mark-webflow:#146ef5;
  --bt-mark-wix:#0c6efc;
  --bt-mark-netlify:#00c7b7;
  --bt-mark-dropbox:#0061ff;
  --bt-mark-zapier:#ff4f00;
  --bt-mark-todoist:#e44332;
  --bt-mark-miro:#f59e0b;
  --bt-mark-postman:#ff6c37;
  --bt-mark-asana:#f06a6a;
  --bt-mark-box:#0061d5;
  --bt-mark-hubspot:#ff7a59;
  --bt-mark-icloud:#3693f3;
  --bt-mark-telegram:#26a5e4;
  --bt-mark-wechat:#07c160;
  --bt-mark-discord:#5865f2;
  --bt-mark-qq:#1ebafc;
  --bt-mark-atlassian:#2684ff;
  --bt-mark-atlassian-2:#0052cc;
  --bt-mark-cloudflare:#f38020;
  --bt-mark-cloudflare-2:#faae40;
  --bt-mark-paypal:#1557c0;
  --bt-mark-paypal-2:#2997ff;
  --bt-mark-paypal-3:#00457c;
  --bt-mark-airtable:#fcb400;
  --bt-mark-airtable-2:#18bfff;
  --bt-mark-airtable-3:#f82b60;
  --bt-mark-clickup:#49ccf9;
  --bt-mark-clickup-2:#7b68ee;
  --bt-mark-figma:#f24e1e;
  --bt-mark-figma-2:#ff7262;
  --bt-mark-figma-3:#a259ff;
  --bt-mark-figma-4:#1abcfe;
  --bt-mark-figma-5:#0acf83;
  --bt-mark-gmail:#4285f4;
  --bt-mark-gmail-2:#34a853;
  --bt-mark-gmail-3:#fbbc04;
  --bt-mark-gmail-4:#ea4335;
  --bt-mark-gmail-5:#c5221f;
  --bt-mark-slack:#36c5f0;
  --bt-mark-slack-2:#2eb67d;
  --bt-mark-slack-3:#ecb22e;
  --bt-mark-slack-4:#e01e5a;
  --bt-mark-canva:#00c4cc;
  --bt-mark-canva-2:#7d2ae8;
  --bt-mark-monday:#ff3d57;
  --bt-mark-monday-2:#ffcb00;
  --bt-mark-monday-3:#00ca72;
  --bt-mark-attio:#6366f1;
  --bt-mark-exa:#254bf6;
  --bt-mark-deepwiki:#2b7fff;
  --bt-mark-deepwiki-2:#0d9488;
  --bt-mark-context7:#059669;
  --bt-mark-mslearn:#f25022;
  --bt-mark-mslearn-2:#7fba00;
  --bt-mark-mslearn-3:#00a4ef;
  --bt-mark-mslearn-4:#ffb900;
  --bt-mark-amap:#42a5f5;
  --bt-mark-amap-2:#1565c0;
  --bt-mark-amap-3:#1e88e5;
  --bt-mark-amap-4:#3b82f6;
  --bt-mark-amap-5:#e60012;
  --bt-recording:#ff3e51;
  --bt-recording-ring:color-mix(in srgb,var(--bt-recording) 35%,transparent);
  --bt-hairline:rgba(228,228,228,.04);
  --bt-shadow-ink:#000;
  --bt-scrim:rgba(0,0,0,.17);
  --bt-font-fallback:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
  --bt-font:var(--dsw-font-family,var(--bt-font-fallback));
  --bt-font-hidden:0;
  --bt-font-badge:8.5px;
  --bt-font-caption:11px;
  --bt-font-small:12px;
  --bt-font-body:14px;
  --bt-font-control:14px;
  --bt-font-heading:15px;
  --bt-font-large:16px;
  --bt-font-title:17px;
  --bt-font-display:18px;
  --bt-font-page:22px;
  --bt-line-caption:16px;
  --bt-line-body:21px;
  --bt-line-heading:20px;
  --bt-line-control:22px;
  --bt-radius-none:0;
  --bt-radius-hairline:1px;
  --bt-radius-tag:6px;
  --bt-radius-menu-item:9px;
  --bt-radius-input:11px;
  --bt-radius-row:13px;
  --bt-radius-card:17px;
  --bt-radius-popover:20px;
  --bt-radius-bubble:21px;
  --bt-radius-dialog:26px;
  --bt-radius-composer:28px;
  --bt-corner:superellipse(1.55);
  --bt-duration-fast:120ms;
  --bt-duration-base:190ms;
  --bt-duration-enter:240ms;
  --bt-ease-out:cubic-bezier(.18,.76,.23,1);
  --bt-radius-pill:999px;
  --bt-radius-round:50%;
  --bt-msg-w:.8;
  --bt-flat-w:1;
}
${DARK_ROOT}{--bt-scrim:rgba(0,0,0,.5)}
body[data-bt-motion=quiet]{--bt-duration-fast:0ms;--bt-duration-base:0ms;--bt-duration-enter:0ms}
@media(prefers-reduced-motion:reduce){:root{--bt-duration-fast:0ms;--bt-duration-base:0ms;--bt-duration-enter:0ms}}
${themeCss(THEMES.deepseek, undefined, { fallback: true })}`
export const shellTokens = ({ light, dark }) => ({
  '--dsw-alias-bg-base': { light: light.bg, dark: dark.bg },
  '--dsw-specific-sidebar-fill': { light: light.bg, dark: dark.bg },
  '--dsw-specific-input-major': { light: light.bg, dark: dark.sidebar },
  '--dsw-alias-label-primary': { light: light.text, dark: dark.text },
  '--dsw-alias-label-secondary': { light: rgba(light.text, 0.74), dark: rgba(dark.text, 0.74) },
  '--dsw-alias-label-tertiary': { light: rgba(light.text, 0.6), dark: rgba(dark.text, 0.6) },
})

const customThemes = {}
export const registry = createSource(0)
const isPoint = point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)
export function registerShape(id, shape) {
  if (typeof id !== 'string' || !/^[a-z][\w-]{0,31}$/.test(id)) throw new Error('Shape ids are lowercase words')
  if (typeof shape?.body !== 'function' || typeof shape.body('#000') !== 'string') throw new Error('A shape needs body(paint) returning SVG markup')
  const at = shape.eyes?.at
  if (!Array.isArray(at) || at.length !== 2 || !at.every(isPoint)) throw new Error('A shape needs eyes.at: two [x, y] points')
  const size = Number.isFinite(shape.size) && shape.size > 0 ? shape.size : 100
  const pick = (key, fallback) => (Number.isFinite(shape.eyes[key]) ? shape.eyes[key] : fallback)
  const eyes = at.map(([x, y]) => [x, y, pick('w', size * 0.1), pick('h', size * 0.23), pick('tilt', -27)])
  const previous = SHAPES[id]
  SHAPES[id] = {
    label: String(shape.label ?? id),
    size,
    body: shape.body,
    eyes,
    ...(typeof shape.wrap === 'string' ? { wrap: shape.wrap } : {}),
  }
  const refresh = () => {
    markupCache.clear()
    maskCache.delete(id)
    registry.set(value => value + 1)
  }
  refresh()
  return () => {
    if (previous) SHAPES[id] = previous
    else delete SHAPES[id]
    refresh()
  }
}
export function registerTheme(id, theme) {
  if (typeof id !== 'string' || !/^[a-z][\w-]{0,31}$/.test(id)) throw new Error('Theme ids are lowercase words')
  for (const mode of ['light', 'dark']) {
    for (const key of THEME_KEYS) if (!isHex(theme?.[mode]?.[key])) throw new Error(`Theme ${mode}.${key} must be a #rrggbb color`)
  }
  const previous = customThemes[id]
  customThemes[id] = { label: String(theme.label ?? id), light: theme.light, dark: theme.dark, css: typeof theme.css === 'string' ? theme.css : '' }
  registry.set(value => value + 1)
  return () => {
    if (previous) customThemes[id] = previous
    else delete customThemes[id]
    registry.set(value => value + 1)
  }
}
export const allThemes = () => ({ ...THEMES, ...customThemes })
