#!/usr/bin/env node
/*
 * @file Reject test cases in distributed tooling trees excluded from test
 *   discovery. Tests belong under test/vowen or test/repo by subject ownership.
 *   The distribution manifest separately selects shipped test assets.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const CASCADED_TREES: readonly string[] = [
  '.claude/hooks/vowen',
  '.config/vowen/oxlint-plugin',
  '.git-hooks',
]
const ROOTS: readonly string[] = ['template/base/universal', '.']

// A `*.test.*` file (test.mts/ts/js/mjs/cjs/tsx/jsx). Path normalized to `/`.
const TEST_FILE_RE = /\.test\.[a-z]+$/

// Directory names the walk never descends into: an installed dependency tree or
// a nested git working tree holds files this gate does not own — a dependency's
// own `*.test.js` under node_modules is not a cascaded keel test.
const SKIP_DIRS: ReadonlySet<string> = new Set(['.git', 'node_modules'])

function walkForTests(dir: string, found: string[]): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const full = path.join(dir, entry)
    let isDir = false
    try {
      isDir = statSync(full).isDirectory()
    } catch {
      continue
    }
    if (isDir) {
      if (SKIP_DIRS.has(entry)) {
        continue
      }
      walkForTests(full, found)
    } else if (TEST_FILE_RE.test(entry)) {
      found.push(full)
    }
  }
}

/**
 * Every `*.test.*` file living under a cascaded co-located tree, relative to
 * the repo root. Empty array = the gate passes.
 */
export function findCascadedTreeTests(repoRoot: string): string[] {
  const found: string[] = []
  for (let i = 0, { length } = ROOTS; i < length; i += 1) {
    const root = ROOTS[i]!
    for (let j = 0, { length: len } = CASCADED_TREES; j < len; j += 1) {
      const tree = CASCADED_TREES[j]!
      const abs = path.join(repoRoot, root, tree)
      if (existsSync(abs)) {
        walkForTests(abs, found)
      }
    }
  }
  return found
    .map(f => normalizePath(path.relative(repoRoot, f)))
    .toSorted((a, b) => a.localeCompare(b))
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const offenders = findCascadedTreeTests(REPO_ROOT)
  if (!offenders.length) {
    if (!quiet) {
      logger.log(
        'cascaded-keel-trees-have-no-tests: OK (no co-located tests).',
      )
    }
    return
  }
  logger.error(
    [
      `cascaded-keel-trees-have-no-tests: ${offenders.length} test file(s) ` +
        'co-located in a cascaded tree:',
      ...offenders.map(f => `    ${f}`),
      '  Saw vs wanted: `*.test.*` under .claude/hooks/vowen, .config/vowen/oxlint-plugin,',
      '  or .git-hooks ships to members but no member can run it.',
      '  Fix: move the file to test/<keel|repo>/<unit|integration>/<area>/<name>.test.mts,',
      '  rewriting its imports to reach the template/base/universal source.',
    ].join('\n'),
  )
  process.exitCode = 2
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks that the cascaded co-located trees ship no test files',
  help: `Usage: node scripts/vowen/check/cascaded-vowen-trees-have-no-tests.mts [--quiet]

  --quiet  suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
