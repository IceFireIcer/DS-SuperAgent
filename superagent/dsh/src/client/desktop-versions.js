import { createElement as h, Fragment, useEffect, useState } from 'react'
import { t } from './i18n.js'
import { MenuSelect } from './menu-select.js'
import { Row } from './product-card.js'
import { InlineNotice } from './product-settings-components.js'

const checkTitles = { compatible: 'Compatible', incompatible: 'Incompatible', 'backup-required': 'Work must finish first',
  installing: 'Rollback installing', 'awaiting-installation': 'Rollback waiting for installation',
  prepared: 'Recovery point saved', canceled: 'Canceled', stale: 'Check compatibility again' }

function CompatibilityCheck({ updates, candidate, busy, onResult, setPreparing }) {
  const [report, setReport] = useState(null)
  const [pending, setPending] = useState(false)
  const check = async prepare => {
    setPending(true)
    setPreparing(prepare)
    try {
      const result = prepare ? await updates.prepareRollback({ id: report.id, version: candidate.version })
        : await updates.preflight(candidate.version)
      setReport(result)
      if (prepare && updates.rollbackState) onResult(await updates.rollbackState())
    } catch {
      setReport({ state: 'blocked', reason: 'Compatibility check unavailable. Try again.' })
    } finally { setPending(false); setPreparing(false) }
  }
  const backup = report?.backups?.[0]
  return h(Fragment, null,
    h(Row, { label: t('Desktop package'), hint: candidate.filename },
      typeof updates.preflight === 'function' ? h('button', { type: 'button', className: 'bt-soft', disabled: busy || pending,
        'aria-busy': pending, onClick: () => check(false) }, report ? t('Check compatibility again') : t('Check compatibility')) : null),
    !report ? h('p', { className: 'bt-product-operations-note' }, t('Data compatibility unknown. Selection only previews the package.')) : null,
    report ? h(InlineNotice, { tone: ['compatible', 'prepared'].includes(report.state) ? 'accent' : 'warn',
      title: t(checkTitles[report.state] ?? 'Compatibility unknown') },
      report.reason ? h('p', null, t(report.reason)) : null,
      report.schema ? h('p', null, t('Current schema {schema} · Sessions readable {readable} · DSH {source} → {target}', {
        schema: report.schema, readable: t(report.sessionsReadable ? 'Yes' : 'No'),
        source: report.sourceDshVersion ?? '—', target: report.dshVersion ?? '—' })) : null,
      backup && h('p', null, t('Latest backup: {time} · Source version: {version}', {
        time: new Date(backup.createdAt).toLocaleString(), version: backup.sourceVersion ?? t('Unknown') })),
      report.state === 'compatible' ? h('p', null, t('The Host will restart. A later restore replaces conversation and Session changes made after the snapshot.')) : null,
      report.state === 'prepared' && report.backup ? h('p', null, t('Recovery point {id} is ready for {version}. Installing remains a separate step.', {
        id: report.backup.id, version: candidate.version })) : null,
      report.state === 'compatible' && typeof updates.prepareRollback === 'function'
        ? h('button', { type: 'button', className: 'bt-soft', disabled: busy || pending,
            onClick: () => check(true) }, t('Create pre-rollback backup')) : null) : null)
}

export function DesktopVersions({ updates, busy }) {
  const [history, setHistory] = useState(null)
  const [version, setVersion] = useState('')
  const [rollback, setRollback] = useState(null)
  const [pageError, setPageError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [preparing, setPreparing] = useState(false)
  useEffect(() => {
    let active = true
    setRollback(null)
    void updates.rollbackState?.().then(value => { if (active) setRollback(value) }).catch(() => {})
    return () => { active = false }
  }, [updates])
  const load = async () => {
    setLoading(true)
    setFailed(false)
    setHistory(null)
    setVersion('')
    try {
      setHistory(await updates.history())
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }
  const reopen = async () => {
    setPageError(false)
    try { setPageError(!await updates.openRollback(rollback.id)) }
    catch { setPageError(true) }
  }
  const platform = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[history?.platform]
  const candidate = history?.versions.find(item => item.version === version)
  const channel = history?.channel === 'stable' ? t('Stable channel') : history?.channel
  const summary = history && !history.unsupported
    ? [history.current, channel, platform, history.arch, history.format].join(' · ') : null
  return h(Fragment, null,
    h(Row, { label: t('Desktop packages'), hint: summary }, h('button', { type: 'button', className: 'bt-soft',
      disabled: busy || loading || preparing, 'aria-busy': loading, onClick: load },
    loading ? t('Loading…') : failed ? t('Try again') : history ? t('Refresh versions') : t('Earlier versions'))),
    failed ? h(InlineNotice, { tone: 'danger' }, t('Could not load earlier versions. Check your connection and retry.')) : null,
    history?.unsupported ? h(InlineNotice, { tone: 'neutral' }, t('Version selection is unavailable for this installation.')) : null,
    history && !history.unsupported && (history.versions.length
      ? h(Row, { label: t('Target version'), hint: history.manual ? t('Manual installation') : t('Compatibility check required') },
          h(MenuSelect, { value: version, placeholder: t('Choose a version'), disabled: busy || preparing, onChange: setVersion,
            options: history.versions.map(item => ({ value: item.version, label: item.version })) }))
      : h(InlineNotice, { tone: 'neutral' }, t('No earlier packages match this channel and device.'))),
    preparing && updates.cancelRollback ? h('button', { type: 'button', className: 'bt-soft',
      onClick: () => { void updates.cancelRollback() } }, t('Cancel version change')) : null,
    rollback && rollback.state !== 'superseded' ? h(InlineNotice, { tone: ['installed', 'installing', 'awaiting-installation'].includes(rollback.state) ? 'accent' : 'warn',
      title: t({ installing: 'Rollback installing', prepared: 'Recovery point saved',
        'awaiting-installation': 'Rollback waiting for installation', installed: 'Rollback installed',
        interrupted: 'Version change interrupted', 'wrong-version': 'Rollback version mismatch', 'data-unverified': 'Rollback data needs review',
        'host-failed': 'Rollback Host failed', 'install-failed': 'Rollback installation failed' }[rollback.state] ?? 'Rollback status') },
      h('p', null, t('Target {version} · Running {actual}', { version: rollback.version, actual: rollback.actualVersion })),
      h('p', null, t('Recovery point: {id}', { id: rollback.backupId })),
      rollback.safetyBackupId && h('p', null, t('Safety copy before restore: {id}', { id: rollback.safetyBackupId })),
      ['prepared', 'interrupted', 'install-failed'].includes(rollback.state) && h('p', null,
        t('To try again, choose the package and check compatibility again.')),
      rollback.state === 'awaiting-installation' ? h(Fragment, null,
        h('p', null, t('Open the verified release page to install this package, then reopen the app.')),
        updates.openRollback ? h('button', { type: 'button', className: 'bt-soft', disabled: busy || preparing,
          onClick: reopen }, t('Open verified release page')) : null,
        pageError && h('p', { role: 'alert' }, t('Could not load earlier versions. Check your connection and retry.'))) : null) : null,
    candidate ? h(CompatibilityCheck, { key: candidate.version, updates, candidate, busy, onResult: setRollback, setPreparing }) : null)
}
