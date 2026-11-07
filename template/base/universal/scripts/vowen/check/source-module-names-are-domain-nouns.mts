#!/usr/bin/env node
import { existsSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { gitSync } from '../git/exec.mts'
import { classifyModulePath } from '../naming/module.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

export interface ModuleNameFault {
  path: string
  message: string
  suggestion: string
}

export function collectModuleNameFaults(
  files: readonly string[],
): ModuleNameFault[] {
  const faults: ModuleNameFault[] = []
  for (let index = 0, { length } = files; index < length; index += 1) {
    const file = normalizePath(files[index]!)
    const verdict = classifyModulePath(file)
    if (!verdict.ok) {
      faults.push({
        path: file,
        message: verdict.message!,
        suggestion: verdict.suggestion!,
      })
    }
  }
  return faults
}

export function inspectModuleNames(
  root: string,
  options: { paths?: readonly string[] | undefined } = {},
): ModuleNameFault[] {
  const { paths = [] } = options
  const result = gitSync(
    ['ls-files', '--cached', '--deduplicate', '-z', '--', ...paths],
    {
      cwd: root,
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  if (result.status !== 0) {
    throw new Error(
      'Cannot check source module names. Where: Git file inventory. Saw: failed inventory; wanted tracked paths. Fix: restore readable Git metadata and retry.',
    )
  }
  const files = String(result.stdout)
    .split('\0')
    .filter(file => file && existsSync(path.resolve(root, file)))
  return collectModuleNameFaults(files)
}

export function main(): ScriptResult {
  const args = getScriptArgs()
  const paths = args.filter(arg => !arg.startsWith('-'))
  const findings = inspectModuleNames(REPO_ROOT, { paths })
  if (findings.length && !isJsonRequested(args)) {
    const logger = getScriptLogger()
    logger.fail(
      `source-module-names-are-domain-nouns: ${findings.length} invalid filename(s).`,
    )
    for (let index = 0, { length } = findings; index < length; index += 1) {
      const finding = findings[index]!
      logger.error(
        `Where: ${finding.path}. Saw: ${finding.message}; wanted a domain name. Fix: ${finding.suggestion}; move imports and matching tests together.`,
      )
    }
  }
  return { exitCode: findings.length ? 1 : 0, data: { findings } }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks tracked source modules for domain names using the edit guard classifier',
  help: 'Usage: node scripts/vowen/check/source-module-names-are-domain-nouns.mts [paths...] [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
