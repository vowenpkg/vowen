#!/usr/bin/env node
/*
 * @file `check --all` gate: no tracked script or hook hardcodes
 *   `/Applications/Xcode.app/.../git`. Every git invocation resolves through
 *   `PATH`, so it follows `xcode-select` to whichever toolchain is active
 *   instead of forcing full Xcode.app's copy (its license gate and
 *   background source-control indexer).
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'

import { normalizePath } from './_shared/paths.mts'

import { walkSimple } from '../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
import { gitSync } from '../git/exec.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { AcornNode } from '../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const HARDCODED_XCODE_GIT = 'Applications/Xcode.app'

// Walks parsed `Literal` nodes, so a comment mention never counts.
export function hasHardcodedXcodeGit(source: string): boolean {
  let found = false
  try {
    walkSimple(source, {
      Literal(node: AcornNode) {
        const value = node['value']
        if (typeof value === 'string' && value.includes(HARDCODED_XCODE_GIT)) {
          found = true
        }
      },
    })
  } catch {
    return false
  }
  return found
}

// This check and its test name the literal path on purpose, as detection
// subject and fixtures - exempt both from their own gate.
const SELF_EXEMPT_RE = /git-path-is-not-hardcoded(?:\.test)?\.mts$/

function trackedSourceFiles(): string[] {
  const result = gitSync(['ls-files', '-z'], {
    cwd: REPO_ROOT,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) {
    return []
  }
  const { stdout } = result
  const listed = typeof stdout === 'string' ? stdout : String(stdout)
  return listed
    .split('\0')
    .filter(p => /\.(?:cjs|cts|js|mjs|mts|sh|ts)$/.test(p))
    .filter(p => !SELF_EXEMPT_RE.test(p))
    .map(normalizePath)
}

async function main(): Promise<number> {
  const argv = getScriptArgs()
  const quiet = argv.includes('--quiet')
  const scoped = argv.filter(a => !a.startsWith('-'))
  const files =
    scoped.length > 0 ? scoped.map(normalizePath) : trackedSourceFiles()
  const { readFileSync } = await import('node:fs')
  const faults: string[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    let source: string
    try {
      source = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (hasHardcodedXcodeGit(source)) {
      faults.push(`  ${file}`)
    }
  }
  if (faults.length > 0) {
    logger.fail(
      `git path hardcoding (${faults.length}): a script hardcodes full Xcode.app's git.`,
    )
    for (let i = 0, { length } = faults; i < length; i += 1) {
      logger.error(faults[i]!)
    }
    logger.info('')
    logger.info(
      'Wanted: resolve `git` through PATH, so it follows xcode-select instead of forcing Xcode.app.',
    )
    logger.info('Fix: remove the hardcoded path, spawn `git` by name.')
    return 1
  }
  if (!quiet) {
    logger.info(
      '[git-path-is-not-hardcoded] no hardcoded Xcode.app git path found.',
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: "check that no tracked script hardcodes full Xcode.app's git path",
  help: `Usage: node .vowen/scripts/check/git-path-is-not-hardcoded.mts [paths...] [flags]
  [paths...]   scope the scan to these files
  --quiet      suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
