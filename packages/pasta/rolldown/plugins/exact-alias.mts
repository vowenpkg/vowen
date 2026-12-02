import path from 'node:path'
// Exact aliases only: no prefix match can accidentally redirect a sibling module.
export function exactAlias(aliases) {
  const entries = new Map(Object.entries(aliases))
  for (const [name, target] of entries) {
    if (!name || !path.isAbsolute(target))
      throw new Error('Aliases need a nonempty import and an absolute target')
  }
  return {
    name: 'vowen-exact-alias',
    resolveId(source) {
      return entries.get(source) ?? null
    },
  }
}
