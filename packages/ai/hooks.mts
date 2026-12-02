import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

export const AI_HOOKS_SUBPATH = 'packages/ai/catalog/hooks/vowen'
export const HOOK_INFRA_DIRS: ReadonlySet<string> = new Set(['dist', 'shared'])

export function listAiHooks(repoRoot) {
  const dir = path.join(repoRoot, AI_HOOKS_SUBPATH)
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !HOOK_INFRA_DIRS.has(entry.name))
    .map(entry => entry.name)
    .toSorted()
}
