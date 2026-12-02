#!/usr/bin/env node
import { validateBrowseAllowedOrigins } from '../browser/browse/task.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function npmBrowseBoundaryViolations(): string[] {
  const violations: string[] = []
  try {
    const origins = validateBrowseAllowedOrigins(['https://www.npmjs.com'])
    if (origins.length !== 1 || origins[0] !== 'https://www.npmjs.com') {
      violations.push('npm-origin-not-exact')
    }
  } catch {
    violations.push('npm-origin-rejected')
  }
  for (const origin of [
    'https://www.npmjs.com/',
    'https://www.npmjs.com.evil.example',
    'http://www.npmjs.com',
  ]) {
    try {
      validateBrowseAllowedOrigins([origin])
      violations.push(`unsafe-origin-accepted:${origin}`)
    } catch {
      // Invalid, widened, or insecure origins must remain rejected.
    }
  }
  try {
    validateBrowseAllowedOrigins([])
    violations.push('empty-origin-list-accepted')
  } catch {
    // An unattended Browse task cannot exist without an explicit origin.
  }
  return violations
}

export async function checkNpmContextContract() {
  const violations = npmBrowseBoundaryViolations()
  if (violations.length) {
    throw new Error(
      `npm Browse boundary failed. Where: ${violations.join(', ')}. Saw an unbounded or invalid browser origin; wanted exact HTTPS npmjs.com scope. Fix: restore the Browse origin validation before running npm browser tasks.`,
    )
  }
  return { __proto__: null, valid: true }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks exact origin boundaries for npm Browse tasks',
  help: 'Usage: node .vowen/scripts/check/npm-context-boundaries-are-enforced.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(
    async () => ({
      __proto__: null,
      data: await checkNpmContextContract(),
      exitCode: 0,
    }),
    SCRIPT_META,
  )
}
