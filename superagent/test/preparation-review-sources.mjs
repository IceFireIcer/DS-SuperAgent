import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'

// These internal review modules have no standalone JS entries in dist.
export async function reviewSources(...names) {
  const root = new URL('../src/', import.meta.url).href
  const loader = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(root) && specifier.startsWith('.') && specifier.endsWith('.js')) {
        const source = specifier.slice(0, -3) + '.ts'
        if (existsSync(new URL(source, context.parentURL))) return next(source, context)
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (!url.startsWith(root) || !url.endsWith('.ts')) return next(url, context)
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform', sourceUrl: url })
      return { format: 'module', shortCircuit: true, source }
    },
  })
  try {
    return await Promise.all(names.map(name => import(new URL(name + '.ts', root))))
  } finally {
    loader.deregister()
  }
}
