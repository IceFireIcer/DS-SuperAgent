import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

rmSync(new URL('../dist/', import.meta.url), { recursive: true, force: true })

const typescript = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url))
const declarations = spawnSync(process.execPath, [typescript, '--noEmit', 'false', '--declaration', '--emitDeclarationOnly', '--outDir', 'dist'], { stdio: 'inherit' })
if (declarations.error) throw declarations.error
if (declarations.status !== 0) process.exit(declarations.status ?? 1)

const entryPoints = ['index', 'storage', 'commands', 'postgres-storage', 'sqlite-worker', 'cli', 'session-persistence', 'session-persistence-postgres', 'remote-device', 'client-access', 'client-gateway', 'profile', 'session-reader', 'watchdog', 'watchdog-process', 'watchdog-cli', 'product-watchdog', 'browser-host', 'credential-import-host', 'supervisor', 'supervisor-session', 'config-instructions', 'worker-mcp-tool', 'worker-mcp-calls', 'product-memory', 'product-usage', 'product-providers'].map(name => `src/${name}.ts`).filter(existsSync)
entryPoints.push('src/phone-relay-cli.ts', 'src/phone-link-api.ts')
entryPoints.push('src/desktop-session-gate.ts')
entryPoints.push('src/main-conversation.ts', 'src/conversation-organization.ts', 'src/conversation-obligations.ts')
entryPoints.push('src/path-grants.ts')
entryPoints.push('src/instruction-history.ts')
entryPoints.push('src/context-observations.ts', 'src/context-pressure.ts', 'src/work-observations.ts')
entryPoints.push('src/background-budget.ts', 'src/source-evaluations.ts', 'src/source-intake.ts', 'src/effects.ts')
entryPoints.push('src/proactive.ts', 'src/proactive-work.ts', 'src/product-proactive.ts')
entryPoints.push('src/proactive-incidents.ts', 'src/router-capabilities.ts', 'src/operation-receipts.ts')
entryPoints.push('src/execution-pauses.ts')
entryPoints.push('src/context.ts')
entryPoints.push('src/work-checkpoints.ts', 'src/checkpoint-recovery.ts', 'src/usage-budgets.ts', 'src/source-classification.ts', 'src/context-recall.ts', 'src/capability-lifecycle.ts')
entryPoints.push('src/product-schedules.ts')
entryPoints.push('src/project-index.ts', 'src/proactive-actions.ts', 'src/context-compaction.ts', 'src/skill-discovery.ts', 'src/skill-resources.ts', 'src/mcp-discovery.ts')
entryPoints.push('src/source-events.ts', 'src/work-inputs.ts', 'src/im-main-relay.ts', 'src/product-workspaces.ts', 'src/model.ts')
entryPoints.push('src/capability-policy.ts', 'src/auxiliary-models.ts', 'src/operation-policy.ts')
entryPoints.push('src/context-window.ts', 'src/context-evidence.ts', 'src/native-sessions.ts', 'src/native-tool-registry.ts')
if (entryPoints.length) await build({ entryPoints, outdir: 'dist', platform: 'node', target: 'node22', format: 'esm', bundle: true, splitting: true, packages: 'external' })
