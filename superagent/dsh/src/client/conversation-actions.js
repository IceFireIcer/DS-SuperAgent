import { createElement as h, Fragment, useLayoutEffect, useRef, useState } from 'react'
import { productCall } from './api.js'
import { exportConversation, readExportPage } from './conversation-export.js'
import { CloseIcon, CopyIcon, DownloadIcon, FolderIcon } from './icons.js'
import { t } from './i18n.js'

const menuItem = { type: 'button', role: 'menuitem', tabIndex: -1 }

export function ConversationActions({ item, access, open, close, children, removal }) {
  if (!access) return h(Fragment, null, children, removal)
  return h(ReadableActions, { item, access, open, close, removal }, children)
}

function ReadableActions({ item, access, open, close, children, removal }) {
  const { instanceId, scope, remote, offerDownload, onRevoked } = access
  const { conversationId, mainId } = item
  const target = { instanceId, scope, conversationId, mainId }
  const directory = !remote && window.dsSuperagentApp?.conversationDirectory
  const directoryButton = useRef(null)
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
    const probe = new AbortController()
    setFeedback('')
    setReachable(null)
    setExporting(false)
    if (directory) void checkDirectory(false, probe.signal)
    return () => {
      probe.abort()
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

  async function checkDirectory(launch, signal) {
    try {
      const available = await directory(target, launch)
      if (signal.aborted) return
      if (available === true) {
        if (launch) close()
        else setReachable(true)
        return
      }
    } catch (error) {
      if (signal.aborted || error && onRevoked(error)) return
    }
    if (directoryButton.current === document.activeElement) markdown.current?.focus()
    setReachable(false)
    // Desktop IPC exposes only a boolean. Check visibility on the same local connection.
    try {
      if ((await window.dsSuperagentApp?.productClient?.status())?.connected) return
      await readExportPage(productCall, target, 'identity', undefined, signal)
    } catch (error) {
      if (!signal.aborted && error) onRevoked(error)
    }
  }

  const run = async action => {
    if (operation.current || !open) return
    const controller = new AbortController()
    operation.current = controller
    const { signal } = controller
    setFeedback('')
    try {
      if (action === 'directory') {
        await checkDirectory(true, signal)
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
      setFeedback(action === 'copy' ? t('Copy failed') : t('Export failed. Try again.'))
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
    reachable ? h('button', { ...menuItem, ref: directoryButton, onClick: () => run('directory') }, h(FolderIcon), t('Open work directory')) : null,
    h('button', { ...menuItem, ref: markdown, onClick: () => run('md') }, h(DownloadIcon), t('Export as Markdown')),
    h('button', { ...menuItem, ref: json, onClick: () => run('json') }, h(DownloadIcon), t('Export as JSON')),
    h('button', { ...menuItem, onClick: () => run('copy') }, h(CopyIcon), t('Copy conversation ID')),
    h('div', { className: 'bt-conversation-note', role: 'status' }, feedback || notice), removal)
}

export const CONVERSATION_ACTIONS_CSS = `
.bt-conversation-note{padding:6px 8px;color:var(--bt-ink-2);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.bt-conversation-note:empty{display:none}
`
