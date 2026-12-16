import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

export function api(path, body) {
  const args = ['api', path]
  if (body) args.push('--method', 'POST', '--input', '-')
  const text = execFileSync('gh', args, {
    encoding: 'utf8', input: body ? JSON.stringify(body) : undefined,
    stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 32 * 1024 * 1024,
  })
  return text ? JSON.parse(text) : undefined
}

export function* batches(path, field, size = 100) {
  for (let page = 1; ; page++) {
    const response = api(`${path}${path.includes('?') ? '&' : '?'}per_page=${size}&page=${page}`)
    const batch = field ? response[field] : response
    yield batch
    if (batch.length < size || page * size >= response.total_count) return
  }
}

export function pages(path, field) {
  return [...batches(path, field)].flat()
}

export function output(values) {
  for (const [key, value] of Object.entries(values)) {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
    console.log(`${key}=${value}`)
  }
}

export function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

export function isAncestor(base, head = 'HEAD') {
  try { git('merge-base', '--is-ancestor', base, head); return true }
  catch { return false }
}

export function downloadArtifact(repository, runId, name, directory) {
  execFileSync('gh', ['run', 'download', String(runId), '--repo', repository, '--name', name, '--dir', directory], {
    stdio: 'inherit',
  })
}
