import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { tryParse } from './core.mts'

import type { AcornNode } from './core.mts'

interface ExportAllNode extends AcornNode {
  readonly source?: { readonly value?: unknown | undefined } | undefined
}

export function pathsInheritanceTargets(
  filePath: string,
  source: string,
): readonly string[] | undefined {
  const program = tryParse(source)
  if (!program) {
    return undefined
  }
  const body = Array.isArray(program['body']) ? program['body'] : []
  const targets: string[] = []
  for (const value of body) {
    const node = value as ExportAllNode
    const specifier = node.source?.value
    if (node.type === 'ExportAllDeclaration' && typeof specifier === 'string') {
      const normalizedSpecifier = normalizePath(specifier)
      // Match the canonical module filename in either supported TypeScript extension.
      if (!/(?:^|\/)paths\.(?:cts|mts)$/.test(normalizedSpecifier)) {
        continue
      }
      const target = path.join(path.dirname(filePath), normalizedSpecifier)
      targets.push(
        normalizePath(
          path.isAbsolute(filePath)
            ? path.resolve(target)
            : path.normalize(target),
        ),
      )
    }
  }
  return targets
}
