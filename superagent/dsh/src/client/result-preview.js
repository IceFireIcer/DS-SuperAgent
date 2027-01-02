import { createElement as h, Fragment, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { productCall } from './api.js'
import { t } from './i18n.js'
import { comparePreviewLines, MAX_VIEW_BYTES, previewTable, restorePreviewOrigin, samePreview } from './result-preview-content.js'
import { previewSession } from './result-preview-session.js'
import { ResultReview } from './result-review.js'
import { MenuSelect } from './menu-select.js'

export { RESULT_PREVIEW_CSS } from './result-preview-styles.js'

const reasons = {
  'version-unavailable': 'This result version is unavailable. Refresh the work details.',
  'reference-unavailable': 'The report has no verified link to this original file.',
  'reader-unavailable': 'The original file reader is unavailable.',
  'damaged-preview': 'This image could not be decoded.',
  'too-large': 'The original exceeds the 8 MiB viewer limit.',
}
const labels = {
  text: 'File contents', prose: 'Document text', image: 'Image', web: 'Static web page',
  data: 'Data', document: 'Document', binary: 'Binary file', sources: 'Research sources',
}
const button = (label, onClick, props) => h('button', { type: 'button', className: 'bt-soft', onClick, ...props }, t(label))
const versionLabel = value => [value.artifact?.path, t('Direction v{version}', { version: value.directionVersion }),
  value.reportId, value.resultVersion.slice(0, 12)].filter(Boolean).join(' · ')

function VersionChoice({ side, versions, compare, session, disabled }) {
  const index = versions.findIndex(value => samePreview(value, side?.selection))
  return h('label', null, t(compare ? 'Compare with' : 'Selected result'),
    h(MenuSelect, { className: 'bt-select', label: t(compare ? 'Compare with' : 'Selected result'), disabled, value: index,
      onChange: value => session.select(versions[Number(value)], compare),
      options: [
        ...(compare || index === -1 ? [{ value: -1, label: compare ? t('No comparison') : versionLabel(side.selection), disabled: !compare }] : []),
        ...versions.map((version, i) => ({ value: i, label: versionLabel(version) })),
      ] }))
}

function Scope({ side, compare, session, busy, hasPrevious }) {
  const { selection, page, kind, reason, sources } = side
  const { artifact } = selection
  const paged = page && !['image', 'binary', 'document'].includes(kind)
  return h('section', { className: 'bt-preview-scope' },
    h('h4', null, t(compare ? 'Comparison result' : 'Selected result'), ' · ', t(labels[kind] ?? 'File contents')),
    h('div', null, versionLabel(selection)),
    paged ? h('small', null, t('Bytes {start}–{end} of {total}', {
      start: page.totalBytes ? page.offset + 1 : 0, end: page.nextOffset, total: page.totalBytes })) : null,
    h('details', null, h('summary', null, t('Version and evidence')),
      h('p', null, t('Worker report {report}', { report: selection.reportId })),
      h('code', null, selection.resultVersion),
      artifact ? h('p', null, t('{bytes} bytes', artifact), ' · SHA-256 ', h('code', null, artifact.sha256)) : null),
    reason ? h('p', { role: 'status' }, t(reasons[reason] ?? reasons['version-unavailable'])) : null,
    h('div', { className: 'bt-preview-actions' },
      paged && hasPrevious ? button('Previous file page', () => session.turn(compare, false), { disabled: busy }) : null,
      paged && page.hasMore ? button('Next file page', () => session.turn(compare, true), { disabled: busy }) : null,
      page && !reason && artifact.bytes <= MAX_VIEW_BYTES && globalThis.crypto?.subtle
        ? button('Download verified original', () => session.open(side), { disabled: busy }) : null),
    page && !reason && artifact.bytes > MAX_VIEW_BYTES ? h('small', null, t(reasons['too-large'])) : null,
    page && !reason && !globalThis.crypto?.subtle ? h('small', null, t('File verification is unavailable in this browser.')) : null,
    sources.length ? h('div', { className: 'bt-preview-sources' },
      h('h4', null, t('Reported web sources')),
      sources.map(url => h('button', { className: 'bt-soft', type: 'button', key: url, disabled: busy,
        onClick: () => session.open(side, url) }, url))) : null,
    kind === 'sources' && !reason && !sources.length ? h('p', null, t('This report contains no accessible web references.')) : null)
}

function ImagePreview({ side }) {
  const [url, setUrl] = useState()
  const [broken, setBroken] = useState(false)
  useLayoutEffect(() => {
    const source = URL.createObjectURL(new Blob([side.image.bytes], { type: side.image.mediaType }))
    setUrl(source)
    return () => URL.revokeObjectURL(source)
  }, [side.image])
  if (broken) return h('p', { role: 'alert' }, t(reasons['damaged-preview']))
  return url ? h('div', { tabIndex: 0, className: 'bt-preview-scroll' }, h('img', { src: url,
    alt: side.selection.artifact.path, onError: () => setBroken(true) })) : null
}

function DataPreview({ side }) {
  const { page, selection } = side
  const [raw, setRaw] = useState(false)
  const table = page.offset ? null : previewTable(selection.artifact.path, page.text)
  if (!table?.rows.length) return h(Fragment, null, h('p', null, t('This page is shown as raw data.')),
    h(Raw, { side }))
  const rows = table.rows.map((cells, index) => h('tr', { key: index },
    cells.map((value, column) => h('td', { key: column }, value))))
  return h(Fragment, null,
    button(raw ? 'Show table' : 'Show raw data', () => setRaw(!raw)),
    raw ? h(Raw, { side }) : h(Fragment, null,
      table.partial || page.hasMore ? h('small', null, t('Partial table. Open the raw data to inspect this page.')) : null,
      h('div', { className: 'bt-preview-scroll', tabIndex: 0 },
        h('table', { 'aria-label': selection.artifact.path }, h('tbody', null, rows)))))
}

function Raw({ side }) {
  return h('pre', { tabIndex: 0, className: 'bt-preview-scroll', 'aria-label': side.selection.artifact.path }, side.page.text)
}

// Template content stays inert. Only text and block boundaries leave the detached document.
function webText(markup) {
  const template = document.createElement('template')
  template.innerHTML = markup
  const content = template.content
  for (const node of content.querySelectorAll('script,style,iframe,noscript,object,svg,template,head')) node.remove()
  for (const node of content.querySelectorAll('p,br,li,h1,h2,h3,h4,h5,h6,div,tr,pre,section')) node.after(String.fromCharCode(10))
  return content.textContent.trim()
}

function WebPreview({ side }) {
  const [raw, setRaw] = useState(false)
  return h(Fragment, null, button(raw ? 'Show page text' : 'Show HTML source', () => setRaw(!raw)),
    raw ? h(Raw, { side }) : h('div', { tabIndex: 0, className: 'bt-preview-scroll bt-preview-prose' },
      webText(side.page.text) || t('This page has no static text.')))
}

function Contents({ side }) {
  if (!side.page || side.reason) return null
  if (side.image) return h(ImagePreview, { side })
  if (side.kind === 'document' || side.kind === 'binary' || side.page.encoding !== 'utf8') {
    return h('p', { role: 'status' }, t('Inline viewing is unavailable for this file format.'))
  }
  if (side.kind === 'data') return h(DataPreview, { side })
  if (side.kind === 'web') return h(WebPreview, { side })
  if (side.kind === 'prose') return h('article', { className: 'bt-preview-scroll bt-preview-prose', tabIndex: 0 }, side.page.text)
  return h(Raw, { side })
}

function Difference({ selected, comparison }) {
  const rows = comparePreviewLines(selected.page.text, comparison.page.text)
  const columns = useRef([])
  function column(side, index, key, mark) {
    const number = key + 'Line'
    const lines = rows.map(row => {
      if (!row[number]) return ''
      return (row.changed ? mark : ' ') + String(row[number]).padStart(5) + '  ' + row[key]
    })
    return h('pre', { tabIndex: 0, className: 'bt-preview-scroll', 'aria-label': versionLabel(side.selection),
      ref: node => { columns.current[index] = node }, onScroll: event => {
        const other = columns.current[1 - index]
        if (other) other.scrollTop = event.currentTarget.scrollTop
      } }, lines.join(String.fromCharCode(10)))
  }
  return h('section', { className: 'bt-preview-diff' },
    h('p', null, t(rows.some(row => row.changed) ? 'Changed block on these pages · − selected · + comparison' : 'These pages match.')),
    h('div', { className: 'bt-preview-pair' }, column(selected, 0, 'left', '−'), column(comparison, 1, 'right', '+')))
}

function PreviewBody({ snapshot, session }) {
  const { data, busy, offsets, compareOffsets } = snapshot
  const { selected, comparison, versions } = data
  const alternatives = versions.filter(row => !samePreview(row, selected.selection))
  const difference = comparison && [selected, comparison].every(side => !side.reason && side.page?.encoding === 'utf8'
    && ['text', 'web', 'prose', 'data'].includes(side.kind))
  const layout = comparison ? 'bt-preview-pair' : 'bt-preview-single'
  return h(Fragment, null,
    h('div', { className: 'bt-preview-choices' },
      h(VersionChoice, { side: selected, versions, session, disabled: busy }),
      selected.selection.artifact && alternatives.length ? h(VersionChoice,
        { side: comparison, versions: alternatives, compare: true, session, disabled: busy }) : null),
    h('div', { className: layout },
      h(Scope, { side: selected, session, busy, hasPrevious: offsets.length > 1 }),
      comparison ? h(Scope, { side: comparison, compare: true, session, busy, hasPrevious: compareOffsets.length > 1 }) : null),
    difference ? h(Difference, { selected, comparison }) : h('div', { className: layout },
      h('div', null, h(Contents, { side: selected })), comparison ? h('div', null, h(Contents, { side: comparison })) : null))
}

function PreviewDialog({ detail, selection, close, handlers, reading, onVersion }) {
  const title = useId()
  const dialog = useRef(null)
  const exit = useRef(null)
  const [full, setFull] = useState(false)
  const { criterionId } = selection
  const criterion = detail.resultReview.criteria?.find(row => row.id === criterionId)
  const [session] = useState(() => previewSession({ conversationId: detail.conversationId, mainId: detail.mainId,
    ...(criterionId && { criterionId }) }, selection, handlers, reading, onVersion))
  const snapshot = useSyncExternalStore(session.state.subscribe, session.state.getSnapshot, session.state.getSnapshot)
  const modal = !reading || full
  useLayoutEffect(() => {
    if (!modal) return
    const node = dialog.current
    if (node.showModal) node.showModal()
    else node.open = true
    exit.current.focus()
    return () => node.close?.()
  }, [modal])
  useLayoutEffect(session.mount, [session])
  const body = useRef(null)
  useLayoutEffect(() => {
    if (!reading || !snapshot.data) return
    const node = body.current
    const columns = [...node.querySelectorAll('.bt-preview-scroll')]
    node.scrollTop = reading.top ?? 0
    columns.forEach((column, index) => {
      column.scrollTop = reading.columns?.[index]?.top ?? 0
      column.scrollLeft = reading.columns?.[index]?.left ?? 0
    })
    return () => {
      reading.top = node.scrollTop
      reading.columns = columns.map(column => ({ top: column.scrollTop, left: column.scrollLeft }))
    }
  }, [reading, modal, snapshot.data])
  function escape(event) {
    if (event.type === 'keydown' && (event.key !== 'Escape' || event.nativeEvent.isComposing)) return
    event.preventDefault()
    event.stopPropagation()
    if (reading && full) setFull(false)
    else close()
  }
  return h(modal ? 'dialog' : 'section', { ref: dialog, className: 'bt-result-preview', 'aria-labelledby': title, 'data-full': full,
    onKeyDown: escape, onCancel: escape },
  h('header', null, h('h3', { id: title }, t('Read-only result preview')),
    button(full ? 'Restore preview size' : 'Full details', () => setFull(!full), { 'aria-pressed': full }),
    button('Close preview', close, { ref: exit })),
  h('div', { ref: body, className: 'bt-preview-body', 'aria-busy': !!(snapshot.busy || snapshot.loading) },
    criterion && !snapshot.error ? h('strong', null, criterion.text) : null,
    snapshot.loading ? h('p', { role: 'status' }, t('Loading…')) : null,
    snapshot.error ? h('p', { role: 'alert' }, t(snapshot.error)) : null,
    snapshot.error && !snapshot.revoked ? button('Reload preview', () => session.load()) : null,
    snapshot.data ? h(PreviewBody, { snapshot, session, key: JSON.stringify([snapshot.data.selected.selection,
      snapshot.data.comparison?.selection, snapshot.offsets.at(-1), snapshot.compareOffsets.at(-1)]) }) : null))
}

export function ResultPreviewTab({ details, selection }) {
  const { detail, result, evidence, reading } = selection
  const handlers = useRef(null)
  handlers.current = { call: details.call, onRevoked: details.revoked }
  return h(PreviewDialog, { detail, selection: { ...result, criterionId: evidence?.criterionId }, reading, onVersion: details.openPreview,
    handlers, close: () => details.closeTab(selection.id) })
}

function ReviewEntry({ detail, children, ...access }) {
  const handlers = useRef(access)
  handlers.current = access
  const [dialog, setDialog] = useState()
  const restore = useRef()
  const sequence = useRef(0)
  function onPreview(selection, trigger) {
    if (!detail?.resultReview?.summary || detail.resultReview.summary.restricted) return
    if (['instanceId', 'workBriefId', 'workItemId', 'ticketId'].some(key => detail[key] !== selection[key])) return
    restore.current = restorePreviewOrigin(trigger)
    setDialog({ key: ++sequence.current, selection })
  }
  useLayoutEffect(() => {
    if (!dialog && restore.current) {
      restore.current()
      restore.current = undefined
    }
  }, [dialog])
  return h(Fragment, null,
    typeof children === 'function' ? children(onPreview) : h(ResultReview, { detail, onPreview }),
    dialog ? h(PreviewDialog, { ...dialog, detail, handlers, close: () => setDialog(undefined) }) : null)
}

export function ResultReviewWithPreview({ detail, call = productCall, scopeKey, ...props }) {
  const review = detail?.resultReview
  const identity = ['instanceId', 'conversationId', 'mainId', 'workBriefId', 'workItemId', 'ticketId', 'directionVersion']
  const key = JSON.stringify([scopeKey, ...identity.map(name => detail?.[name]), detail?.intake, detail?.assignment?.generation,
    detail?.reportId, detail?.resultVersion, review?.generation, review?.summary?.restricted, review?.summary?.reportId,
    review?.summary?.resultVersion, review?.criteria?.map(row => row.id),
    review?.previousReports?.map(row => [row.reportId, row.directionVersion, row.resultVersion])])
  return h(ReviewEntry, { key, detail, call, ...props })
}
