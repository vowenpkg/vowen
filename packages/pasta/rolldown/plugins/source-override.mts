import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
// A narrowly scoped alternative to regex-rewriting changing upstream source.
export function sourceOverride(overrides) {
  const entries = new Map(Object.entries(overrides))
  for (const [id, entry] of entries) {
    if (
      !path.isAbsolute(id) ||
      !/^[a-f\d]{64}$/.test(entry.sha256) ||
      typeof entry.code !== 'string' ||
      !entry.reason
    )
      throw new Error(
        'Overrides need an absolute file, SHA-256, code, and reason',
      )
  }
  return {
    name: 'vowen-source-override',
    load(id) {
      const entry = entries.get(id)
      if (!entry) return null
      const digest = createHash('sha256').update(readFileSync(id)).digest('hex')
      if (digest !== entry.sha256)
        this.error(`Source override needs review after upstream change: ${id}`)
      return { code: entry.code, moduleSideEffects: entry.sideEffects ?? true }
    },
  }
}
