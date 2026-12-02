#!/usr/bin/env node
/**
 * `check --all` gate: every `.gitmodules` entry has an immutable commit SHA,
 * a `# <name>-v<version>` label, and its SHA-256 archive stamp.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { getScriptLogger } from '../process/script-output.mts'
import { parseGitmodules } from '../git/modules.mts'
import { PIN_LABEL_RE } from '../git/modules-pin-contract.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

export interface PinViolation {
  readonly line: number
  readonly name: string
  readonly path: string | undefined
  readonly problems: readonly string[]
}

export function findPinViolations(text: string): PinViolation[] {
  const violations: PinViolation[] = []
  for (const entry of parseGitmodules(text)) {
    const problems: string[] = []
    if (!entry.ref || !/^[0-9a-f]{40}$/u.test(entry.ref)) {
      problems.push('missing full 40-character commit SHA in `ref =`')
    }
    if (!entry.headerPrefix || !PIN_LABEL_RE.test(entry.headerPrefix)) {
      problems.push('missing `# <slug>-v<version>` comment immediately above')
    }
    if (!entry.headerSha || !/^[0-9a-f]{64}$/u.test(entry.headerSha)) {
      problems.push('missing 64-character `sha256:` archive stamp')
    }
    if (problems.length) {
      violations.push({
        line: entry.line,
        name: entry.name,
        path: entry.path,
        problems,
      })
    }
  }
  return violations
}

function main(): void {
  const logger = getScriptLogger()
  const file = path.join(REPO_ROOT, '.gitmodules')
  if (!existsSync(file)) {
    logger.log(
      'gitmodules-are-version-sha-pinned: no .gitmodules; nothing to check.',
    )
    return
  }
  const violations = findPinViolations(readFileSync(file, 'utf8'))
  if (violations.length === 0) {
    logger.log(
      'gitmodules-are-version-sha-pinned: every submodule is SHA-pinned and version-labeled.',
    )
    return
  }
  for (const violation of violations) {
    logger.error(
      `.gitmodules:${violation.line} [submodule "${violation.name}"]${violation.path ? ` (${violation.path})` : ''}: ${violation.problems.join('; ')}.`,
    )
  }
  logger.error(
    `gitmodules-are-version-sha-pinned: ${violations.length} submodule entry(ies) violate the pin contract. Use gitmodules/hash.mts --set <path> <full-sha> --label <name>-v<version>.`,
  )
  process.exitCode = 1
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every submodule has a full commit SHA and # name-v<version> label',
  help: 'Usage: node .vowen/scripts/check/gitmodules-are-version-sha-pinned.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
