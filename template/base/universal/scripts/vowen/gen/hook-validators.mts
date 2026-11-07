#!/usr/bin/env node

import { existsSync } from 'node:fs'
import path from 'node:path'

import { renderAtaHookValidator } from './ata-validators.mts'
import { writeGeneratedOutput } from './generated-output.mts'
import { hasKeelHookSource } from '../member/vowen-source-present.mts'
import { HOOK_VALIDATORS_PATH, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export function renderHookValidators(): string {
  return renderAtaHookValidator()
}

export function writeHookValidators(): void {
  if (!hasKeelHookSource(REPO_ROOT)) {
    return
  }
  const source = renderHookValidators()
  writeGeneratedOutput(HOOK_VALIDATORS_PATH, source)
  const templateDir = path.join(
    REPO_ROOT,
    'template/base/universal/.claude/hooks/vowen/_shared',
  )
  if (existsSync(templateDir)) {
    writeGeneratedOutput(
      path.join(templateDir, path.basename(HOOK_VALIDATORS_PATH)),
      source,
    )
  }
}

export function main(): void {
  if (!hasKeelHookSource(REPO_ROOT)) {
    logger.log(
      '[gen/hook-validators] no keel hook source (bundle-only) — validators ship via the release bundle.',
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
    'generates the ahead-of-time ATA validator the keel hook graph uses',
  help: 'Usage: node scripts/vowen/gen/hook-validators.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
