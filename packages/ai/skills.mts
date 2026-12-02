import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

export const AI_SKILLS_SUBPATH = 'packages/ai/catalog/skills/vowen'

export function listAiSkills(repoRoot) {
  const dir = path.join(repoRoot, AI_SKILLS_SUBPATH)
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('_'))
    .map(entry => entry.name)
    .toSorted()
}
