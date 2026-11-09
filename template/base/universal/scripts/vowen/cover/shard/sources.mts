import { existsSync } from 'node:fs'
import { statSync } from 'node:fs'
import path from 'node:path'

import { globSync } from 'node:fs'

import { resolveCoverageConfig } from '../../../../.config/vowen/vitest.coverage.vowen.config.mts'

const COVERAGE_SETTINGS_FILES = [
  '.config/repo/keel.json',
  '.vowen.json',
] as const

export function resolveShardCoverageSources(root: string): string[] {
  const settingsFile = COVERAGE_SETTINGS_FILES.find(file =>
    existsSync(path.join(root, file)),
  )
  const settingsPath = settingsFile ? path.join(root, settingsFile) : undefined
  const coverage = resolveCoverageConfig({
    repoRoot: root,
    ...(settingsPath ? { settingsPath } : {}),
  })
  const include = coverage.include ?? []
  const exclude = coverage.exclude ?? []
  const sources = globSync(include, {
    cwd: root,
    exclude: file => exclude.some(pattern => path.matchesGlob(file, pattern)),
  }).filter(file => {
    try {
      return statSync(path.join(root, file)).isFile()
    } catch {
      return false
    }
  })
  if (sources.length === 0) {
    const settingsLabel = settingsFile ?? COVERAGE_SETTINGS_FILES[0]
    throw new Error(
      `Coverage source inventory is empty. Where: ${settingsLabel} and template/base/universal/.config/vowen/vitest.coverage.vowen.config.mts. Saw: include ${JSON.stringify(include)} matched no files after excludes ${JSON.stringify(exclude)}. Fix: set coverage.include to existing source files and adjust coverage.exclude.`,
    )
  }
  return sources
}
