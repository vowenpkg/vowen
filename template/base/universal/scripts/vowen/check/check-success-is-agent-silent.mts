import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { globSync } from '@fleet/lib-stable/globs/match'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { isGeneratedPath } from '../constants/generated-globs.mts'
import { REPO_ROOT } from '../paths.mts'
import { scanSuccessOutput } from '../checks/success-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function checkSuccessFiles(root: string): string[] {
  const patterns = existsSync(path.join(root, 'template'))
    ? ['template/**/scripts/**/check/**/*.mts', 'scripts/repo/check/**/*.mts']
    : ['scripts/vowen/check/**/*.mts', 'scripts/repo/check/**/*.mts']
  return globSync(patterns, { cwd: root, onlyFiles: true })
    .map(normalizePath)
    .filter(file => !isGeneratedPath(file))
    .toSorted()
}

export function main(): number {
  let failed = false
  for (const file of checkSuccessFiles(REPO_ROOT)) {
    for (const finding of scanSuccessOutput(
      readFileSync(path.join(REPO_ROOT, file), 'utf8'),
    )) {
      failed = true
      logger.error(
        `${file}:${finding.line}: ${finding.kind}. Expected silent agent success. Fix: use debugNs for status or guard success with !isAgent().`,
      )
    }
  }
  return failed ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'Require check success status to stay silent for agents',
  help: 'Usage: node scripts/vowen/check/check-success-is-agent-silent.mts\nChecks explicit logger.success calls; data, help, and errors remain visible.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
