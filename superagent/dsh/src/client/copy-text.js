import { createElement as h, useEffect, useState } from 'react'
import { t } from './i18n.js'

export function CopyText({ text, label = t('Copy') }) {
  const [result, setResult] = useState('')
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(''), 1800)
    return () => clearTimeout(timer)
  }, [result])
  return h('button', { type: 'button', className: 'bt-soft', onClick: async () => {
    try { await navigator.clipboard.writeText(text); setResult(t('Copied')) }
    catch { setResult(t('Copy failed')) }
  }, onBlur: () => setResult('') }, result || label)
}
