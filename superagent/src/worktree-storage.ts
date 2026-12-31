import { canonicalJson } from './commands.js'
import { CoreError } from './model.js'
import type { AsyncTx } from './storage.js'
import { digest } from './worktree-files.js'

// The per-record storage budget is 128 KiB. Snapshot chunks and their manifest share the owner's transaction.
export async function storeContent(tx: AsyncTx, key: string, value: unknown) {
  const bytes = Buffer.from(canonicalJson(value))
  const size = 64 * 1024
  const manifest = { chunks: Math.ceil(bytes.length / size), hash: digest(value) }
  if (manifest.chunks > 1024) throw new CoreError('WORKTREE_UNSUPPORTED', 'The combined snapshot exceeds the storage budget.')
  await tx.insert('worktree-baseline', 'manifest:' + key, manifest)
  for (let i = 0; i < manifest.chunks; i++) {
    await tx.insert('worktree-baseline', 'chunk:' + key + ':' + i, bytes.subarray(i * size, (i + 1) * size).toString('base64'))
  }
}

export async function loadContent<T>(tx: AsyncTx, key: string): Promise<T> {
  const manifest = await tx.get<{ chunks: number; hash: string }>('worktree-baseline', 'manifest:' + key)
  const missing = () => new CoreError('WORKTREE_INCOMPLETE', 'A snapshot component is missing or changed. Review the baseline again.')
  if (!manifest || !Number.isInteger(manifest.chunks) || manifest.chunks < 1 || manifest.chunks > 1024) throw missing()
  const chunks: Buffer[] = []
  for (let i = 0; i < manifest.chunks; i++) {
    const chunk = await tx.get<string>('worktree-baseline', 'chunk:' + key + ':' + i)
    if (!chunk) throw missing()
    chunks.push(Buffer.from(chunk, 'base64'))
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (digest(value) !== manifest.hash) throw missing()
  return value as T
}
