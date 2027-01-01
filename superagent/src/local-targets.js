// Adapted from DS Bot v0.4.14 for the product IM channel. See NOTICE.
const UNC_PREFIX = /^[\\/]{2}/
const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i
const FILE_URL = /^file:\/\//i
const PERCENT_RUN = /(?:%[0-9a-f]{2})+/gi

export const stripTargetSuffix = (raw) => {
  const text = String(raw ?? '').trim()
  const hash = text.indexOf('#')
  const query = text.indexOf('?')
  const cut = [hash, query].filter(index => index !== -1).reduce((best, index) => Math.min(best, index), text.length)
  return text.slice(0, cut)
}

// Decode each valid percent-encoded byte run once. Invalid percent signs stay
// verbatim, so a bad escape cannot hide valid encoded separators beside it.
export const decodePercentEncoding = value => String(value ?? '').replace(PERCENT_RUN, (run) => {
  try { return decodeURIComponent(run) } catch { return run }
})

const fileUrlIsUnc = (value) => {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLowerCase()
    if (hostname !== '' && hostname !== 'localhost') return true
    return UNC_PREFIX.test(url.pathname) || UNC_PREFIX.test(decodePercentEncoding(url.pathname))
  } catch {
    const authority = /^file:\/\/([^/?#\\]*)/i.exec(value)?.[1] ?? ''
    return /%(?:2f|5c)/i.test(authority) || UNC_PREFIX.test(decodePercentEncoding(authority))
  }
}

export const isUncPath = (value) => {
  const raw = String(value ?? '')
  for (const text of new Set([raw, decodePercentEncoding(raw)])) {
    if (UNC_PREFIX.test(text)) return true
    if (FILE_URL.test(text) && fileUrlIsUnc(text)) return true
  }
  return false
}

// Whether a Markdown destination is remote rather than a local file path. Query
// and fragment suffixes are removed before decoding so they cannot mask the path.
export const isRemoteLocalTarget = (target) => {
  const raw = stripTargetSuffix(target)
  if (raw === '') return true
  if (isUncPath(raw)) return true
  const decoded = decodePercentEncoding(raw)
  if (isUncPath(decoded)) return true
  for (const value of new Set([raw, decoded])) {
    if (FILE_URL.test(value)) {
      if (fileUrlIsUnc(value)) return true
      try {
        const hostname = new URL(value).hostname.toLowerCase()
        if (hostname !== '' && hostname !== 'localhost') return true
      } catch {
        return true
      }
      continue
    }
    if (WINDOWS_DRIVE.test(value)) continue
    if (SCHEME.test(value)) return true
  }
  return false
}
