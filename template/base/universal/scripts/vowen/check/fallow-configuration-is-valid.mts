import { readFileSync } from 'node:fs'
import path from 'node:path'

import { FALLOW_CHECK_SCRIPTS } from '../analysis/constants.mts'
import { fallowProjectConfig } from '../analysis/util.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

export function fallowConfigurationFindings(
  manifest: {
    scripts?: Record<string, unknown> | undefined
    devDependencies?: Record<string, unknown> | undefined
  },
  config: { includeEntryExports: boolean; publicPackages: string[] },
) {
  const findings: string[] = []
  for (const [name, body] of Object.entries(FALLOW_CHECK_SCRIPTS)) {
    if (manifest.scripts?.[name] !== body) {
      findings.push(`${name} must use the canonical Fallow analysis runner`)
    }
  }
  if (!manifest.devDependencies?.['fallow']) {
    findings.push('fallow must be a declared development dependency')
  }
  if (config.includeEntryExports || config.publicPackages.includes('*')) {
    findings.push(
      'Fallow must preserve externally consumed package entry exports',
    )
  }
  return findings
}

export function checkFallowConfiguration() {
  const manifest = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
  ) as Parameters<typeof fallowConfigurationFindings>[0]
  const findings = fallowConfigurationFindings(
    manifest,
    fallowProjectConfig(REPO_ROOT),
  )
  return {
    __proto__: null,
    exitCode: findings.length ? 1 : 0,
    data: { findings },
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'verifies deterministic Fallow commands and public API protection',
  help: 'Usage: node scripts/vowen/check/fallow-configuration-is-valid.mts [--json]\nRepair command drift through the canonical package-script cascade.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(checkFallowConfiguration, SCRIPT_META)
}
