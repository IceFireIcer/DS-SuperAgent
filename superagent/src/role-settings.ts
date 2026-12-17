import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { RoleConfigUse } from './config.js'

/** The recent-use index is newest first. A running Session can have many older uses. */
export function roleSettingsActivity(context: Context, uses: readonly RoleConfigUse[]) {
  const agents = context.get('agents')
  if (!agents) return {}
  const seen = new Set<string>()
  const runningUseIds: string[] = []
  for (const use of uses) {
    if (seen.has(use.sessionId)) continue
    seen.add(use.sessionId)
    if (agents.get(SessionId(use.sessionId))?.status === 'running') runningUseIds.push(use.id)
  }
  return { runningUseIds, activityObservedAt: Date.now() }
}
