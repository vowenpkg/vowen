#!/usr/bin/env node

import process from 'node:process'

import { classifierRegistryErrors } from '../ai/classifiers/validation.mts'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function main(): number {
  const errors = classifierRegistryErrors()
  if (errors.length === 0) {
    if (!process.argv.includes('--quiet')) {
      debugNs('keel:check', '[classifier-registry-is-valid] registry valid.')
    }
    return 0
  }
  for (const error of errors) {
    logger.fail(`[classifier-registry-is-valid] ${error}`)
  }
  return 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'checks classifier ownership, answer spaces, fallbacks, rollout modes, and the canonical model pin',
  help: `Usage: node scripts/vowen/check/classifier-registry-is-valid.mts [--quiet]

  --quiet  print nothing on success`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
