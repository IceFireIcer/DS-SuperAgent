export const MAX_VIEW_BYTES = 8 * 1024 * 1024
const workKeys = ['instanceId', 'workBriefId', 'workItemId', 'ticketId']
const versionKeys = [...workKeys, 'directionVersion', 'reportId', 'resultVersion']

export function previewSelection(value) {
  const selection = Object.fromEntries(versionKeys.map(key => [key, value[key]]))
  if (value.artifact) {
    const { path, sha256, bytes } = value.artifact
    selection.artifact = { path, sha256, bytes }
  }
  return selection
}

export function samePreview(a, b) {
  return a && b && versionKeys.every(key => a[key] === b[key]) && !!a.artifact === !!b.artifact
    && ['path', 'sha256', 'bytes'].every(key => a.artifact?.[key] === b.artifact?.[key])
}

const invalid = () => Object.assign(new Error('The preview page does not match the selected result.'), { code: 'WORK_VERSION_CHANGED' })

export function pageBytes(page) {
  if (!page || !['base64', 'utf8'].includes(page.encoding) || typeof page.text !== 'string' || page.text.length > 43692) throw invalid()
  const bytes = page.encoding === 'base64' ? Uint8Array.from(atob(page.text), value => value.charCodeAt(0)) : new TextEncoder().encode(page.text)
  if (bytes.length > 32768 || !Number.isSafeInteger(page.totalBytes) || !Number.isSafeInteger(page.offset)
    || page.offset < 0 || page.nextOffset !== page.offset + bytes.length
    || page.nextOffset > page.totalBytes || page.nextOffset === page.offset && page.offset !== page.totalBytes
    || page.hasMore !== (page.nextOffset < page.totalBytes)) throw invalid()
  return bytes
}

export function previewResponse(value, selected, comparison, offset = 0, compareOffset = 0, origin) {
  if (!samePreview(value?.selected?.selection, selected) || !value.origin
    || workKeys.some(key => value.origin[key] !== selected[key])
    || ['conversationId', 'mainId', 'criterionId'].some(key => value.origin[key] !== origin[key])
    || comparison && !samePreview(value?.comparison?.selection, comparison)
    || !comparison && value.comparison || !Array.isArray(value.versions)
    || value.versions.some(row => workKeys.some(key => row[key] !== selected[key]) || !!row.artifact !== !!selected.artifact)) throw invalid()
  for (const [side, expected] of [[value.selected, offset], [value.comparison, compareOffset]]) {
    if (!side) continue
    if (!Array.isArray(side.sources) || side.sources.length > 20 || side.sources.some(url => !safeSource(url))) throw invalid()
    if (side.reason || !side.selection.artifact) {
      if (side.page || !side.selection.artifact && side.kind !== 'sources') throw invalid()
      continue
    }
    if (!side.page || side.page.offset !== expected || side.page.totalBytes !== side.selection.artifact.bytes) throw invalid()
    pageBytes(side.page)
  }
  return value
}

function safeSource(value) {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.href === value
  } catch { return false }
}

export async function completePreview(call, origin, selected, signal, firstPage) {
  if (selected.artifact.bytes > MAX_VIEW_BYTES) throw Object.assign(new Error('The file exceeds the viewer limit.'), { code: 'PREVIEW_TOO_LARGE' })
  const bytes = new Uint8Array(selected.artifact.bytes)
  let offset = 0
  let first
  do {
    signal.throwIfAborted()
    let side = offset === 0 && firstPage
    if (!side) {
      const response = await call('result-preview', { ...origin, ...previewSelection(selected), offset }, signal)
      side = previewResponse(response, selected, undefined, offset, 0, origin).selected
    }
    signal.throwIfAborted()
    if (side.reason) throw Object.assign(new Error('The selected file is unavailable.'), { code: 'WORK_VERSION_CHANGED' })
    first ??= side
    bytes.set(pageBytes(side.page), offset)
    offset = side.page.nextOffset
  } while (offset < selected.artifact.bytes)
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  signal.throwIfAborted()
  const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  if (actual !== selected.artifact.sha256) throw Object.assign(invalid(), { code: 'DAMAGED_PREVIEW' })
  return { bytes, mediaType: first.mediaType, kind: first.kind }
}

// Align the shared prefix and suffix. The middle remains an explicit changed block with both original line numbers.
export function comparePreviewLines(before, after) {
  const left = before.split('\n'), right = after.split('\n')
  let prefix = 0, suffix = 0
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++
  while (suffix < left.length - prefix && suffix < right.length - prefix
    && left[left.length - suffix - 1] === right[right.length - suffix - 1]) suffix++
  const rows = left.slice(0, prefix).map((text, index) => ({ left: text, right: text, leftLine: index + 1, rightLine: index + 1, changed: false }))
  const count = Math.max(left.length - prefix - suffix, right.length - prefix - suffix)
  for (let index = 0; index < count; index++) {
    const l = prefix + index < left.length - suffix, r = prefix + index < right.length - suffix
    rows.push({ left: l ? left[prefix + index] : undefined, right: r ? right[prefix + index] : undefined,
      leftLine: l ? prefix + index + 1 : undefined, rightLine: r ? prefix + index + 1 : undefined, changed: true })
  }
  for (let index = suffix; index > 0; index--) rows.push({ left: left[left.length - index], right: right[right.length - index],
    leftLine: left.length - index + 1, rightLine: right.length - index + 1, changed: false })
  return rows
}

function delimited(text, separator) {
  const rows = [], row = []
  let value = '', quoted = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { value += '"'; index++ }
      else if (quoted || !value) quoted = !quoted
      else return null
    } else if (char === separator && !quoted) { row.push(value); value = '' }
    else if (char === '\n' && !quoted) { row.push(value.replace(/\r$/u, '')); rows.push([...row]); row.length = 0; value = '' }
    else value += char
    if (rows.length > 200 || row.length > 30) return { rows: rows.slice(0, 200).map(cells => cells.slice(0, 30)), partial: true }
  }
  if (quoted) return null
  if (value || row.length) { row.push(value); rows.push(row) }
  return { rows: rows.slice(0, 200).map(cells => cells.slice(0, 30)), partial: rows.length > 200 || rows.some(cells => cells.length > 30) }
}

export function previewTable(path, text) {
  if (/\.csv$/iu.test(path)) return delimited(text, ',')
  if (/\.tsv$/iu.test(path)) return delimited(text, '\t')
  try {
    const value = JSON.parse(text)
    if (!Array.isArray(value)) return null
    const objects = value.every(row => row && typeof row === 'object' && !Array.isArray(row))
    if (!objects) return null
    const keys = [...new Set(value.flatMap(row => Object.keys(row)))].slice(0, 30)
    const cell = value => typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value)
    return { rows: [keys, ...value.slice(0, 200).map(row => keys.map(key => Object.hasOwn(row, key) ? cell(row[key]) : ''))],
      partial: value.length > 200 || value.some(row => Object.keys(row).some(key => !keys.includes(key))) }
  } catch { return null }
}

export function restorePreviewOrigin(trigger) {
  const positions = []
  for (let node = trigger?.parentElement; node; node = node.parentElement) positions.push([node, node.scrollTop, node.scrollLeft])
  return () => {
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    for (const [node, top, left] of positions) if (node.isConnected) { node.scrollTop = top; node.scrollLeft = left }
  }
}
