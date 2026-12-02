import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

export const AI_SKILLS_SUBPATH = 'packages/ai/catalog/skills/vowen'
export const SKILL_INFRA_DIRS = new Set(['shared'])

export function listAiSkills(repoRoot) {
  const dir = path.join(repoRoot, AI_SKILLS_SUBPATH)
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !SKILL_INFRA_DIRS.has(entry.name))
    .map(entry => entry.name)
    .toSorted()
}
