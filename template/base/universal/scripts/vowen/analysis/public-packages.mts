import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { globSync } from '@fleet/lib-stable/globs/match'

import { parseListBlock } from '../lib/workspace-yaml.mts'

export function fallowPublicPackages(root: string): string[] {
  const workspace = path.join(root, 'pnpm-workspace.yaml')
  if (!existsSync(workspace)) {
    return []
  }
  const patterns = parseListBlock(readFileSync(workspace, 'utf8'), {
    blockKey: 'packages',
  })
  const includes = patterns.filter(pattern => !pattern.startsWith('!'))
  if (!includes.length) {
    return []
  }
  const directories = globSync(includes, {
    cwd: root,
    dot: true,
    onlyDirectories: true,
    ignore: [
      '**/node_modules/**',
      ...patterns
        .filter(pattern => pattern.startsWith('!'))
        .map(pattern => pattern.slice(1)),
    ],
  })
  const names: string[] = []
  for (const directory of directories) {
    const file = path.join(root, directory, 'package.json')
    if (!existsSync(file)) {
      continue
    }
    const manifest: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (
      manifest !== null &&
      typeof manifest === 'object' &&
      'name' in manifest &&
      typeof manifest.name === 'string' &&
      !('private' in manifest && manifest.private === true)
    ) {
      names.push(manifest.name)
    }
  }
  return [...new Set(names)].toSorted()
}
