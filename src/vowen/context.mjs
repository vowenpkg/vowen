import { select } from './catalog.mjs'
import { parseConfig } from './config.mjs'

export const PROFILE_LAYERS = Object.freeze({
  javascript: Object.freeze([]),
  rust: Object.freeze(['rust', 'cargo']),
  cpp: Object.freeze(['cpp']),
  go: Object.freeze(['go']),
  wasm: Object.freeze([]),
})

function pathDepth(value) {
  return value === '.' ? 0 : value.split('/').length
}

function compare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

export function resolveRepositoryContext(value) {
  const config = parseConfig(value)
  const contexts = config.contexts
    .map(context => {
      const conditions = [...(context.conditions || [])].toSorted(compare)
      return {
        path: context.path,
        profile: context.profile,
        conditions,
        layers: [...PROFILE_LAYERS[context.profile], ...conditions],
      }
    })
    .toSorted(
      (left, right) =>
        pathDepth(left.path) - pathDepth(right.path) ||
        compare(left.path, right.path),
    )

  return {
    schemaVersion: 1,
    universal: 'universal',
    snippets: select(config.snippets).map(entry => entry.id),
    contexts,
  }
}
