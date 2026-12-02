import { readFileSync } from 'node:fs'

import {
  vowenBeginMarker,
  vowenEndMarker,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/markers.mts'
import { sharedConfigVowenOxlintrcJsonPath } from '../paths/util.mts'

export function readDistributedTestIgnores(repoRoot: string): string[] {
  try {
    const config: unknown = JSON.parse(
      readFileSync(sharedConfigVowenOxlintrcJsonPath(repoRoot), 'utf8'),
    )
    const patterns: unknown =
      typeof config === 'object' && config !== null
        ? Reflect.get(config, 'ignorePatterns')
        : undefined
    if (!Array.isArray(patterns)) {
      return []
    }
    const start = patterns.indexOf(vowenBeginMarker('json'))
    const end = patterns.indexOf(vowenEndMarker('json'))
    if (start < 0 || end <= start) {
      return []
    }
    return patterns
      .slice(start + 1, end)
      .filter(
        (pattern): pattern is string =>
          typeof pattern === 'string' && pattern.startsWith('**/test/'),
      )
  } catch {
    return []
  }
}
