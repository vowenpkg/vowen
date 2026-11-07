#!/usr/bin/env node
/*
 * @file `check --all` gate: a directory's shared module is named `util` or
 *   `utils`, one spelling per repo, and never repeats its own directory name.
 *
 *   Three faults, all mechanical:
 *
 *   1. A file named after its directory. `tarball/tarball-helpers.mts` says
 *      tarball twice, and the import reads `from './tarball-helpers.mjs'`
 *      inside `tarball/`, where the path already established the context.
 *   2. A `-helpers` / `-helper` suffix. That names the SHAPE of the contents
 *      rather than their subject, the same fault as a `constants/` directory
 *      holding modules from six unrelated subjects.
 *   3. Both spellings in one repo. `util` and `utils` side by side means every
 *      author guesses, and a grep for one misses the other half.
 *
 *   Fault 3 is a whole-repo verdict, so it always reads the full tracked tree
 *   even when the run is scoped: a partial scope that sees one spelling would
 *   report a clean repo while the other half sits outside the scope.
 *
 *   There is deliberately no `--fix`. A rename moves every import site, and
 *   picking the replacement is a judgment call: `util.mts` is right only when
 *   the contents share no subject, and two functions about parsing belong in
 *   `parse.mts` instead.
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import path from 'node:path'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { gitSync } from '../git/exec.mts'
import { sourceStem } from '../naming/source.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The two sanctioned names for a directory's no-shared-subject module.
 */
export const SHARED_MODULE_NAMES: readonly string[] = ['util', 'utils']

/**
 * Why `filePath` is a badly-named shared module, or undefined when it is fine.
 *
 * Pure, so the verdict table is directly testable.
 */
export function sharedModuleNameFault(filePath: string): string | undefined {
  const normalized = normalizePath(filePath)
  const stem = sourceStem(normalized)
  if (!stem) {
    return undefined
  }
  // Match bare helper(s) and the same token after a hyphen.
  if (/(?:^|-)helpers?$/.test(stem)) {
    return `\`${stem}\` names the shape of its contents, not their subject - use \`util\`, or a name that says what the module is about`
  }
  // A stem that IS its directory, exactly. `tarball/tarball.mts` says tarball
  // twice and the path already said it once.
  //
  // Deliberately not `startsWith(dir + '-')`. A TEST names the subject it
  // covers, so `unit/cache/cache-cli.test.mts` covers `cache/cli.mts` and
  // reads correctly; banning the prefix outright flagged 4 such files here,
  // every one of them right. The `-helpers` rule above already catches the
  // duplication that matters, `tarball/tarball-helpers.mts`.
  const dir = path.posix.basename(path.posix.dirname(normalized))
  const isTest = /\.(?:spec|test)$/.test(stem)
  if (!isTest && dir && dir !== '.' && stem === dir) {
    return `\`${stem}\` repeats its directory \`${dir}/\` - the path already said it`
  }
  return undefined
}

/**
 * The spelling this repo uses, and whether it uses both.
 *
 * Both present IS the fault; one is the answer a new file must match.
 */
export function repoSharedSpelling(files: readonly string[]): {
  mixed: boolean
  spelling: string | undefined
} {
  const seen = new Set<string>()
  for (let i = 0, { length } = files; i < length; i += 1) {
    const stem = sourceStem(files[i]!)
    if (stem && SHARED_MODULE_NAMES.includes(stem)) {
      seen.add(stem)
    }
  }
  return {
    mixed: seen.size > 1,
    spelling: seen.size === 1 ? [...seen][0] : undefined,
  }
}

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
  const out: string[] = []
  const parts = listed.split('\0')
  for (let i = 0, { length } = parts; i < length; i += 1) {
    const p = parts[i]!
    if (p && sourceStem(p) !== undefined) {
      out.push(normalizePath(p))
    }
  }
  return out
}

async function main(): Promise<number> {
  const argv = getScriptArgs()
  const quiet = argv.includes('--quiet')
  const scoped = argv.filter(a => !a.startsWith('-'))
  const all = trackedSourceFiles()
  const files = scoped.length > 0 ? scoped.map(normalizePath) : all
  const faults: string[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    const fault = sharedModuleNameFault(file)
    if (!fault) {
      continue
    }
    faults.push(`  ${file}\n    ${fault}`)
  }
  // Mixed spelling WARNS rather than fails. It is a pre-existing rename
  // decision the owner makes once per repo, not something a new file can
  // introduce accidentally, and failing on it would gate every unrelated
  // change behind that rename.
  const { mixed, spelling } = repoSharedSpelling(all)
  if (mixed) {
    logger.warn(
      'this repo uses BOTH `util` and `utils` - pick one spelling and rename the other.',
    )
  }
  if (faults.length > 0) {
    logger.fail(
      `shared-module naming (${faults.length}): a shared module carries the wrong name.`,
    )
    for (let i = 0, { length } = faults; i < length; i += 1) {
      logger.error(faults[i]!)
    }
    logger.info('')
    logger.info(
      'Wanted: one spelling per repo (`util` or `utils`), and a name that never repeats its directory.',
    )
    logger.info(
      'Fix: rename the file and its import sites. No --fix: the replacement name is a judgment call.',
    )
    return 1
  }
  if (!quiet) {
    debugNs(
      'keel:check',
      spelling
        ? `[shared-modules-are-named-util] shared modules are named \`${spelling}\`.`
        : '[shared-modules-are-named-util] no shared module needs a name yet.',
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that a shared module is named util/utils and never repeats its directory',
  help: `Usage: node scripts/vowen/check/shared-modules-are-named-util.mts [paths...] [flags]
  [paths...]   scope the per-file scan (the one-spelling check always reads the whole tree)
  --quiet      suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
