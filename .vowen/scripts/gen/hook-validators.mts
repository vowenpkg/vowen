#!/usr/bin/env node

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { writeGeneratedOutput } from './generated-output.mts'
import { hasVowenHookSource } from '../member/vowen-source-present.mts'
import { HOOK_VALIDATORS_PATH, REPO_ROOT, VOWEN_HOOKS_DIR } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type * as AtaValidatorsModule from './ata-validators.mts'

const require = createRequire(import.meta.url)
const logger = getScriptLogger()

export function renderHookValidators(): string {
  const { renderAtaHookValidator } =
    require('./ata-validators.mts') as typeof AtaValidatorsModule
  return renderAtaHookValidator().replace(/^[\t ]+$/gm, '')
}

export function writeHookValidators(): void {
  if (!hasVowenHookSource(REPO_ROOT, VOWEN_HOOKS_DIR)) {
    return
  }
  const source = renderHookValidators()
  writeGeneratedOutput(HOOK_VALIDATORS_PATH, source)
  const templateDir = path.join(
    REPO_ROOT,
    'packages/ai/catalog/hooks/vowen/shared',
  )
  if (existsSync(templateDir)) {
    writeGeneratedOutput(
      path.join(templateDir, path.basename(HOOK_VALIDATORS_PATH)),
      source,
    )
  }
}

export function main(): void {
  if (!hasVowenHookSource(REPO_ROOT, VOWEN_HOOKS_DIR)) {
    logger.log(
      '[gen/hook-validators] no vowen hook source (bundle-only) — validators ship via the release bundle.',
    )
    return
  }
  writeHookValidators()
  logger.log(
    `Wrote ${path.relative(REPO_ROOT, HOOK_VALIDATORS_PATH)}: 1 ahead-of-time validator.`,
  )
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'generates the ahead-of-time ATA validator the vowen hook graph uses',
  help: 'Usage: node .vowen/scripts/gen/hook-validators.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
