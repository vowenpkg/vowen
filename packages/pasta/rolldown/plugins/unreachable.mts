// Explicit build assertions. A surviving stub is a build error, never a no-op.
export function unreachableModules(assertions) {
  const prefix = '\0vowen-unreachable-assertion:'
  const entries = new Map(Object.entries(assertions))
  for (const [name, entry] of entries) {
    if (
      !name ||
      !entry.reason ||
      !Array.isArray(entry.exports) ||
      !entry.exports.length
    )
      throw new Error(
        'Each unreachable module needs a reason and nonempty exports',
      )
    if (
      new Set(entry.exports).size !== entry.exports.length ||
      entry.exports.some(
        name => name !== 'default' && !/^[A-Za-z_$][\w$]*$/.test(name),
      )
    )
      throw new Error('Invalid or duplicate stub export')
  }
  return {
    name: 'vowen-unreachable',
    resolveId(source) {
      return entries.has(source)
        ? { id: prefix + source, moduleSideEffects: false }
        : null
    },
    load(id) {
      if (!id.startsWith(prefix)) return null
      const entry = entries.get(id.slice(prefix.length))
      if (!entry) return null
      // Export aliases also allow reserved words without generating invalid bindings.
      return entry.exports
        .map(
          (name, index) =>
            `function stub${index}(){throw new Error('Unreachable module executed')} export {stub${index} as ${name}}`,
        )
        .join('\n')
    },
    generateBundle(options, bundle) {
      for (const chunk of Object.values(bundle))
        if (chunk.type === 'chunk') {
          for (const [id, module] of Object.entries(chunk.modules)) {
            if (id.startsWith(prefix) && module.renderedLength > 0)
              this.error(
                `Unreachable assertion failed: ${id.slice(prefix.length)}`,
              )
          }
        }
    },
  }
}
