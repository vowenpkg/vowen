#!/usr/bin/env node
/**
 * @file `check --all` gate: every configured credential helper still exists on
 *   disk. A git credential helper written as `!<abs path> …` pins one absolute
 *   location. Package managers move binaries — Homebrew to `/opt/homebrew/bin`,
 *   a user install to `~/.local/bin` — and git does not notice. The failure is
 *   silent until a push, and then it reads as an AUTH problem rather than a
 *   PATH one: /opt/homebrew/bin/gh auth git-credential get: No such file or
 *   directory fatal: could not read Username for 'https://github.com': Device
 *   not configured Measured: that exact pair blocked every HTTPS push on this
 *   machine while `gh` sat at `/Users/<user>/.local/bin/gh`. The operator reads
 *   "could not read Username" and re-authenticates, which cannot help, because
 *   the helper that would answer was never executed. Scope is the helper's
 *   REACHABILITY, not where the secret lives. `git-credentials-are-not-ambient`
 *   owns the second question and this one deliberately reads no credential
 *   value. `--fix` repoints a dead absolute path when the same basename
 *   resolves on PATH. That is the only safe rewrite: it keeps the operator's
 *   chosen helper program and corrects only where it lives. A helper naming a
 *   program that is absent everywhere is reported, never guessed at. Usage:
 *   node .vowen/scripts/check/credential-helpers-resolve.mts [--fix] [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'
import { normalizePath } from './_shared/paths.mts'
// prefer-async-spawn: sync-required -- this check requires synchronous results
import { spawnSync } from '../process/child-process.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { getEnvValue } from './_shared/utils.mts'

const logger = getScriptLogger()

export interface HelperEntry {
  /**
   * The full config key, e.g. `credential.https://github.com.helper`.
   */
  readonly key: string
  /**
   * The configured value, e.g. `!/opt/homebrew/bin/gh auth git-credential`.
   */
  readonly value: string
}

export interface HelperFinding {
  readonly key: string
  readonly value: string
  /**
   * The absolute path that does not exist.
   */
  readonly missingPath: string
  /**
   * Where the same basename resolves now, when it resolves at all.
   */
  readonly replacement: string | undefined
}

/**
 * Read every configured credential helper, across all scopes git consults.
 *
 * `--get-regexp` is used rather than a fixed key because a helper can be
 * scoped per URL (`credential.https://github.com.helper`), and a per-URL entry
 * is exactly the one an operator forgets they set.
 */
export function readHelperEntries(): HelperEntry[] {
  const result = spawnSync(
    'git',
    ['config', '--get-regexp', String.raw`^credential\..*helper$`],
    { encoding: 'utf8' },
  )
  const stdout = typeof result.stdout === 'string' ? result.stdout : ''
  const entries: HelperEntry[] = []
  const lines = stdout.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!.trim()
    if (!line) {
      continue
    }
    const split = line.indexOf(' ')
    if (split === -1) {
      // A key with an empty value is git's documented "reset the list" idiom,
      // which carries no program to resolve.
      continue
    }
    entries.push({
      key: line.slice(0, split),
      value: line.slice(split + 1),
    })
  }
  return entries
}

/**
 * The absolute program path a `!command` helper pins, or undefined.
 *
 * A helper that is a bare name (`osxkeychain`, `manager`) resolves through
 * git's own `git-credential-<name>` lookup, and a `!command` naming a bare
 * program resolves through PATH. Neither can rot the way an absolute path
 * does, so neither is this check's business.
 */
export function pinnedHelperPath(value: string): string | undefined {
  if (!value.startsWith('!')) {
    return undefined
  }
  const command = value.slice(1).trim()
  const program = command.split(/\s+/)[0]
  if (!program || !path.isAbsolute(program)) {
    return undefined
  }
  return normalizePath(program)
}

/**
 * Where a program name resolves on PATH now, or undefined.
 *
 * PATH is scanned directly rather than shelling out to `command -v`. A shell
 * spawn would take a program name straight from `git config` into a shell
 * string, which is the concatenation hazard node reports as DEP0190, and the
 * lookup is a handful of `existsSync` calls either way.
 */
export function resolveOnPath(program: string): string | undefined {
  const dirs = (getEnvValue('PATH') ?? '').split(path.delimiter)
  for (let i = 0, { length } = dirs; i < length; i += 1) {
    const dir = dirs[i]!
    if (!dir) {
      continue
    }
    const candidate = path.join(dir, program)
    if (existsSync(candidate)) {
      return normalizePath(candidate)
    }
  }
  return undefined
}

/**
 * Every helper whose pinned program is gone.
 */
export function findBrokenHelpers(
  entries: readonly HelperEntry[],
): HelperFinding[] {
  const findings: HelperFinding[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const pinned = pinnedHelperPath(entry.value)
    if (!pinned || existsSync(pinned)) {
      continue
    }
    findings.push({
      key: entry.key,
      value: entry.value,
      missingPath: pinned,
      replacement: resolveOnPath(path.basename(pinned)),
    })
  }
  return findings
}

/**
 * The corrected value for a finding, or undefined when nothing can replace it.
 */
export function repointedHelperValue(
  finding: HelperFinding,
): string | undefined {
  if (!finding.replacement) {
    return undefined
  }
  // A replacer function, never a replacement string: a path containing `$&`
  // or `$1` would otherwise be read as a backreference and corrupt the helper.
  const { replacement } = finding
  return finding.value.replace(finding.missingPath, () => replacement)
}

/**
 * Rewrite one helper to its resolved location.
 *
 * `--replace-all` because the per-URL form is conventionally written as an
 * empty reset followed by the helper itself, so the key holds two
 * entries and a plain set would refuse.
 */
export function repointHelper(finding: HelperFinding): boolean {
  const value = repointedHelperValue(finding)
  if (!value) {
    return false
  }
  const result = spawnSync(
    'git',
    ['config', '--global', '--replace-all', finding.key, value, '^!'],
    { encoding: 'utf8' },
  )
  return result.status === 0
}

export async function main(): Promise<number> {
  const fix = process.argv.includes('--fix')
  const quiet = process.argv.includes('--quiet')
  // A CI runner's helpers come from the job image, so a finding there measures
  // the image rather than anything a person can fix.
  if (getEnvValue('CI')) {
    return 0
  }
  const findings = findBrokenHelpers(readHelperEntries())
  if (findings.length === 0) {
    if (!quiet) {
      debugNs('vowen:check', 'Every configured credential helper resolves.')
    }
    return 0
  }
  let unfixed = 0
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const finding = findings[i]!
    if (fix && repointHelper(finding)) {
      debugNs(
        'vowen:check',
        `${finding.key}: repointed to ${finding.replacement}`,
      )
      continue
    }
    unfixed += 1
    const wanted = finding.replacement
      ? `Fix: re-run with --fix to repoint it at ${finding.replacement}.`
      : `Fix: install ${path.basename(finding.missingPath)}, or drop the helper with \`git config --global --unset-all ${finding.key}\`.`
    logger.fail(
      `What: the credential helper ${finding.key} names a program that does not exist, so git cannot authenticate.\n` +
        `Where: ${finding.missingPath}.\n` +
        `Saw: a pinned absolute path with nothing at it; wanted an executable. A push fails as "could not read Username", which reads like an auth problem and is not one.\n` +
        wanted,
    )
  }
  return unfixed > 0 ? 1 : 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'asserts every configured git credential helper names a program that exists',
  help: `Usage: node .vowen/scripts/check/credential-helpers-resolve.mts [--fix] [--quiet]

  --fix     repoint a dead absolute path when the same basename resolves on PATH
  --quiet   print nothing on success

Only a helper written as \`!<absolute path>\` can rot; a bare helper name
resolves through git's own lookup or through PATH and is left alone. No
credential value is read or printed. Skips under CI.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
