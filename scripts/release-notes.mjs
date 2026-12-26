import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pages } from './ci-github.mjs'
import { baseCommit, collectChanges, linkedContext } from './release-changes.mjs'
import { categories, summarize } from './release-summary.mjs'

function report(message, level = 'info') {
  const prefix = level === 'warning' ? '::warning title=Release notes::' : ''
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`${prefix}Release notes · ${message}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- Release notes · ${message}\n`)
}

export function latestStable(releases) {
  return releases.filter(release => !release.draft && !release.prerelease)
    .sort((left, right) => (right.published_at ?? '').localeCompare(left.published_at ?? ''))[0]
}

function marker({ candidate, previousTag, tag }) {
  let base
  try { base = baseCommit(previousTag) } catch { return '' }
  return `<!-- release-notes: ${tag} ${candidate.commitSha} ${previousTag || '-'} ${base || '-'} -->`
}

const endMarker = '<!-- /release-notes -->'

function escapeTitle(text) {
  return text.replace(/([\\`*_\[\]~])/gu, '\\$1')
}

function formatItems(items, language) {
  const sections = []
  for (const [category, headings] of categories) {
    const rows = items.filter(item => item.category === category)
    if (rows.length) sections.push(`### ${headings[language === 'zh' ? 0 : 1]}\n\n` +
      rows.map(item => `- ${item[language]}`).join('\n'))
  }
  return sections.join('\n\n')
}

function basicNotes({ changes, hasProductChanges }) {
  const titles = [...new Set(changes.map(change => change.title))]
  if (titles.length) return '### 本次更新 / Changes\n\n' + titles.slice(0, 80).map(text => `- ${escapeTitle(text)}`).join('\n')
  if (hasProductChanges) return '本次更新的改动详情见下方链接。\n\nSee the full list of changes below.'
  return '本次为内部维护更新。\n\nThis is a maintenance release.'
}

function render({ candidate, tag, previousTag }, content) {
  const repo = `https://github.com/${candidate.repository}`
  const link = previousTag ? `${previousTag}...${tag}` : tag
  const path = previousTag ? 'compare' : 'commits'
  return `# DS SuperAgent ${tag}\n\n${content}\n\n**Full Changelog** · [${link}](${repo}/${path}/${link})`
}

function factsFor(selection, collect, log) {
  try { return collect(selection) } catch {
    log('Could not recover the original change range. Using the version comparison link.')
    return { commits: [], changes: [], hasProductChanges: true }
  }
}

export async function prepareNotes(selection, config, { collect = collectChanges, context = linkedContext, request, log = report } = {}) {
  const facts = factsFor(selection, collect, log)
  const { changes, commits } = facts
  let content = basicNotes(facts)
  if (!changes.length) {
    log(facts.hasProductChanges ? 'No attributable product commits.' : 'Maintenance release.')
  } else if (!config.baseUrl || !config.model || !config.apiKey) {
    log('Using commit summaries. Configure RELEASE_NOTES_BASE_URL, RELEASE_NOTES_MODEL and RELEASE_NOTES_API_KEY to enable AI.', 'warning')
  } else {
    let references = {}
    try { references = context(selection.candidate.repository, changes) } catch {
      log('Linked issue and PR metadata unavailable. Using commit evidence only.')
    }
    try {
      const items = await summarize(changes, references, config, request)
      content = `${formatItems(items, 'zh')}\n\n---\n\n${formatItems(items, 'en')}`
      log(`Generated ${items.length} bilingual items from ${changes.length} product commits.`)
      for (const item of items) log(`${item.category} · ${item.sources.join(', ')}`)
    } catch (error) {
      log(`Using commit summaries due to ${error.message}.`, 'warning')
    }
  }
  const notes = render(selection, content)
  const lines = ['## Changelog', '', marker(selection) || '<!-- release-notes: unresolved -->', notes, endMarker]
  if (commits.length) {
    lines.push('', '## What changed / 改了什么', '', '<details>', `<summary>${commits.length} commits / ${commits.length} 条提交</summary>`, '')
    // Leave room for the verification checklist within GitHub's PR description limit.
    let remaining = 60000 - lines.join('\n').length
    for (const { id, title: subject } of commits) {
      const row = `- ${escapeTitle(subject)} (${id})`
      remaining -= row.length + 1
      if (remaining < 0) { lines.push('- …'); break }
      lines.push(row)
    }
    lines.push('', '</details>')
  }
  return lines.join('\n')
}

function reviewedNotes(selection) {
  const body = (selection.prBody ?? '').replaceAll('\r\n', '\n')
  const start = marker(selection)
  if (!start || body.split('<!-- release-notes:').length !== 2 || body.split(endMarker).length !== 2) return
  const lines = body.split('\n')
  const from = lines.indexOf(start)
  const to = lines.indexOf(endMarker)
  if (from < 0 || to <= from || lines[from + 1] !== `# DS SuperAgent ${selection.tag}`) return
  const content = lines.slice(from + 2, to)
  if (content.some(line => /^(?:## (?:How I checked|Checklist|What changed)|<!-- release-prepare-run:)/u.test(line))) return
  if (content.some(line => line.trim() && !/^(?:#|---|\*\*Full Changelog\*\*)/u.test(line))) {
    return lines.slice(from + 1, to).join('\n').trimEnd()
  }
}

export function promotionNotes(selection, { collect = collectChanges, log = report } = {}) {
  const notes = reviewedNotes(selection)
  if (notes) return notes
  log('Missing, malformed or stale PR notes. Recomputing changes against the published release.')
  return render(selection, basicNotes(factsFor(selection, collect, log)))
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY
  if (process.argv[2] === 'baseline') {
    console.log(latestStable(pages(`repos/${repository}/releases`))?.tag_name ?? '')
    return
  }
  const config = { baseUrl: process.env.RELEASE_NOTES_BASE_URL, model: process.env.RELEASE_NOTES_MODEL,
    apiKey: process.env.RELEASE_NOTES_API_KEY }
  delete process.env.RELEASE_NOTES_API_KEY
  const candidate = { repository, version: process.env.VERSION, commitSha: process.env.CANDIDATE_SHA }
  const section = await prepareNotes({ candidate, tag: `v${candidate.version}`, previousTag: process.env.BASE_TAG }, config)
  writeFileSync(join(process.env.RUNNER_TEMP, 'release-notes.md'), `${section}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
