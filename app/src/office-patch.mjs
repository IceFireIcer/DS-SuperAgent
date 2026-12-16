// DSH Web owns the Office kit, the single Office skill and the workspace tool.
// A custom product profile opts into its bundled runtime through these two rows.
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { parsePrimaryRuntime, workspaceDependencyPaths } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { stringify } from 'yaml'

export const OFFICE_PATCH_NAME = 'office.patch.yml'

/** Return the bundled interpreter only for a complete payload for this Host. */
export function officeRuntime(runtimeDir) {
  if (!runtimeDir || !isAbsolute(runtimeDir)) return undefined
  const source = join(runtimeDir, 'primary-runtime')
  const assetRoot = join(runtimeDir, 'office-skills')
  try {
    const manifest = parsePrimaryRuntime(JSON.parse(readFileSync(join(source, 'runtime.json'), 'utf8')))
    if (manifest.platform !== process.platform || manifest.arch !== process.arch) return undefined
    const { node, nodePackages, python, pythonPackages } = workspaceDependencyPaths(source, manifest)
    if (!node || !nodePackages || !statSync(node).isFile() || !statSync(nodePackages).isDirectory()
      || !statSync(python).isFile() || !statSync(pythonPackages).isDirectory()
      || !statSync(join(assetRoot, 'office', 'SKILL.md')).isFile()) return undefined
    return { source, node, assetRoot }
  } catch {
    // A partial development payload leaves Web's user-Python configuration in effect.
    return undefined
  }
}

/**
 * @param {import('@deepseek-ai/dsh-app-boot').Profile} profile
 * @param {string} [runtimeDir] - Resources directory, or build/runtime in development.
 * @returns {{ patchFiles: string[], node?: string }} Overlay and interpreter for the product Office CLI.
 */
export function reconcileOfficeRuntime(profile, runtimeDir = process.env.DS_SUPERAGENT_RUNTIME_DIR) {
  const file = join(dirname(profile.dir), OFFICE_PATCH_NAME)
  const runtime = officeRuntime(runtimeDir)
  if (!runtime) {
    rmSync(file, { force: true })
    return { patchFiles: [] }
  }
  writeFileSync(file, stringify([
    { id: 'workspace-dependencies', disabled: false, config: { source: runtime.source } },
    { id: 'skill-office', config: { assetRoot: runtime.assetRoot, pythonEnvironment: 'workspace-dependencies' } },
  ]), 'utf8')
  return { patchFiles: [file], node: runtime.node }
}
