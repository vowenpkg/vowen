import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { loadManifestTree, resolveManifestRoot } from '../manifest.mts'
import { physicalPath } from './paths.mts'

export function loadSelectionManifest(repo: string) {
  const root = resolveManifestRoot(repo)
  physicalPath(repo, path.relative(repo, root).split(path.sep).join('/'))
  if (statSync(root).size > 2_000_000) {
    throw new Error('The lockstep manifest exceeds the 2MB input limit.')
  }
  const value: unknown = JSON.parse(readFileSync(root, 'utf8'))
  if (
    typeof value === 'object' &&
    value !== null &&
    'includes' in value &&
    Array.isArray(value.includes)
  ) {
    for (let i = 0, { length } = value.includes; i < length; i += 1) {
      const included: unknown = value.includes[i]
      if (typeof included !== 'string') {
        throw new Error(
          'Manifest includes must name files inside the repository.',
        )
      }
      const absolute = path.resolve(path.dirname(root), included)
      physicalPath(
        repo,
        path.relative(repo, absolute).split(path.sep).join('/'),
      )
      if (statSync(absolute).size > 2_000_000) {
        throw new Error(
          'An included lockstep manifest exceeds the 2MB input limit.',
        )
      }
    }
  }
  return loadManifestTree(root, repo).merged
}
