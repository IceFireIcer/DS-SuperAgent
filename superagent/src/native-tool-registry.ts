import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

export function installAgentTools(scoped: Context, agent: Agent,
  entries: { definition: ToolDefinition; when: () => boolean }[]): () => void {
  const registry = new AgentToolRegistry()
  let disposed = false

  function refresh() {
    if (disposed) return
    try {
      const names: string[] = []
      for (const { definition, when } of entries) {
        if (when()) names.push(definition.name)
      }
      registry.set(agent, names)
    } catch (error) {
      // Session observers contain errors, so withdraw stale tools before reporting a failed refresh.
      registry.set(agent, [])
      throw error
    }
  }

  scoped.effect(function* () {
    yield scoped.tools.restrict({ allow: [] })
    for (const { definition } of entries) yield registry.register(definition)
    refresh()
    yield scoped.tools.include(registry)
    // DSH captures the next ToolStep before prompt assembly. Finish the entire current batch first.
    yield scoped.on('session/event', (session, event) => {
      if (event.type === 'step/end' && session === agent.session) refresh()
    })
    yield () => { disposed = true }
  })
  return refresh
}
