import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

export const AI_HOOKS_SUBPATH = 'packages/ai/catalog/hooks/vowen'

export function listAiHooks(repoRoot) {
  const dir = path.join(repoRoot, AI_HOOKS_SUBPATH)
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('_'))
    .map(entry => entry.name)
    .toSorted()
}
