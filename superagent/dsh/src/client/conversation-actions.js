import { createElement as h, Fragment, useLayoutEffect, useRef, useState } from 'react'
import { productCall } from './api.js'
import { exportConversation, readExportPage } from './conversation-export.js'
import { CloseIcon, CopyIcon, DownloadIcon, FolderIcon } from './icons.js'
import { t } from './i18n.js'

const menuItem = { type: 'button', role: 'menuitem', tabIndex: -1 }

export function ConversationActions({ item, access, open, close, children }) {
  if (!access) return children
  return h(ReadableActions, { item, access, open, close }, children)
}

function ReadableActions({ item, access, open, close, children }) {
  const { instanceId, scope, remote, offerDownload, onRevoked } = access
  const { conversationId, mainId } = item
  const target = { instanceId, scope, conversationId, mainId }
  const directory = !remote && window.dsSuperagentApp?.conversationDirectory
  const [reachable, setReachable] = useState(null)
  const [feedback, setFeedback] = useState('')
  const [exporting, setExporting] = useState(false)
  const operation = useRef(null)
  const cancelButton = useRef(null)
  const retry = useRef(null)
  const markdown = useRef(null)
  const json = useRef(null)

  useLayoutEffect(() => {
    if (!open) return
    let current = true
    setFeedback('')
    setReachable(null)
    setExporting(false)
    if (directory) {
      directory(target, false).then(ok => { if (current) setReachable(ok) }, () => { if (current) setReachable(false) })
    }
    return () => {
      current = false
      operation.current?.abort()
      operation.current = null
      retry.current = null
    }
  }, [open, instanceId, scope, conversationId, mainId, directory])

  useLayoutEffect(() => {
    if (exporting) cancelButton.current?.focus()
    else if (retry.current) {
      retry.current.current?.focus()
      retry.current = null
    }
  }, [exporting])

  const run = async action => {
    if (operation.current || !open) return
    const controller = new AbortController()
    operation.current = controller
    const { signal } = controller
    setFeedback('')
    try {
      if (action === 'directory') {
        const opened = await directory(target, true)
        if (!signal.aborted && opened) close()
        else if (!signal.aborted) setReachable(false)
      } else if (action === 'copy') {
        const identity = await readExportPage(productCall, target, 'identity', undefined, signal)
        signal.throwIfAborted()
        await navigator.clipboard.writeText(identity.conversationId)
        if (!signal.aborted) setFeedback(t('Copied'))
      } else {
        retry.current = action === 'json' ? json : markdown
        setExporting(true)
        const complete = await exportConversation({ call: productCall, target, signal, format: action, offerDownload })
        if (!signal.aborted) setFeedback(complete ? t('Download requested.') : t('Partial download requested. See missing records in the file.'))
      }
    } catch (error) {
      if (signal.aborted || onRevoked(error)) return
      if (action === 'directory') setReachable(false)
      else setFeedback(action === 'copy' ? t('Copy failed') : t('Export failed. Try again.'))
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setExporting(false)
      }
    }
  }
  if (exporting) return h(Fragment, null,
    h('div', { className: 'bt-conversation-note', role: 'status' }, t('Exporting conversation…')),
    h('button', { ...menuItem, ref: cancelButton, onClick: () => {
      operation.current?.abort()
      operation.current = null
      setExporting(false)
      setFeedback(t('Export cancelled.'))
    } }, h(CloseIcon), t('Cancel export')))

  const notice = remote ? t('This directory is on the remote Host.')
    : !directory ? t('Open directories in the desktop app.')
      : reachable === false ? t('Unavailable work directory') : null
  return h(Fragment, null, children,
    reachable ? h('button', { ...menuItem, onClick: () => run('directory') }, h(FolderIcon), t('Open work directory')) : null,
    h('button', { ...menuItem, ref: markdown, onClick: () => run('md') }, h(DownloadIcon), t('Export as Markdown')),
    h('button', { ...menuItem, ref: json, onClick: () => run('json') }, h(DownloadIcon), t('Export as JSON')),
    h('button', { ...menuItem, onClick: () => run('copy') }, h(CopyIcon), t('Copy conversation ID')),
    h('div', { className: 'bt-conversation-note', role: 'status' }, feedback || notice))
}

export const CONVERSATION_ACTIONS_CSS = `
.bt-conversation-note{padding:6px 8px;color:var(--bt-ink-2);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.bt-conversation-note:empty{display:none}
`
