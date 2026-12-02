#!/usr/bin/env node
import { getScriptLogger } from '../process/script-output.mts'
import { sharedScriptsVowenCheckPath } from '../paths/util.mts'
/*
 * @file Vowen check - no check sits inert.
 *
 *   A check script that nothing runs is worse than no check at all. It reads
 *   as coverage, it passes review, it costs maintenance, and it catches
 *   nothing. The same is true of a limit recorded as a constant that no check
 *   measures against: `CODEX_PROJECT_DOC_MAX_BYTES` sat in
 *   `_shared/client-limits.mts` describing the byte cap Codex truncates a
 *   project doc at, read from nowhere, while CLAUDE.md grew to within 3% of
 *   it. The doctrine says code is law; a law nobody enforces is a comment.
 *
 *   So this is the check that checks the checks. Every `check/*.mts` must be
 *   reachable from a runner - preflight, the release steps, or another check
 *   that composes it. An unreferenced one fails here, naming itself, and the
 *   fix is always the same: wire it or delete it.
 *
 *   EXEMPTIONS ARE NAMED, NOT INFERRED. A check invoked only by a hook, a
 *   workflow, or an operator on demand is legitimate, but it has to say so
 *   here rather than be silently tolerated by a loose heuristic - the loose
 *   heuristic is how the inert ones hid in the first place.
 *
 *   Usage: node .vowen/scripts/check/checks-are-wired.mts [--quiet]
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Which checkout to scan. Omitted means this repo.
 */
export interface RepoRootOptions {
  repoRoot?: string | undefined
}

/**
 * Files that reference a check by name when they run it. A check named in any
 * of these is wired.
 */
export const RUNNER_RELATIVE_PATHS: readonly string[] = [
  // A check exposed as a pnpm script is wired: `pnpm run doctor:auth` is a
  // runner the same way preflight is. Missing this read `setup-is-prompt-less`
  // as inert on the first run, which it is not.
  'package.json',
  path.join('scripts', 'vowen', 'preflight.mts'),
  path.join('scripts', 'vowen', 'check.mts'),
  path.join('scripts', 'vowen', 'checks', 'categories.mts'),
  path.join('scripts', 'vowen', 'checks', 'steps.mts'),
  path.join('scripts', 'vowen', 'checks', 'steps-release.mts'),
  path.join('scripts', 'vowen', 'checks', 'steps-paths.mts'),
  path.join('scripts', 'vowen', 'checks', 'steps-hooks.mts'),
]

/**
 * Checks run somewhere this scanner cannot see, each with the reason.
 *
 * Every entry is a claim that something else invokes it. Adding a name here to
 * silence the gate, rather than because a runner really calls it, is the one
 * way to defeat this check - so the reason is required reading at review.
 */
export const OFF_RUNNER_CHECKS: Readonly<Record<string, string>> = {
  'sync-additions-are-justified.mts':
    'Vowen-only. It reads bundle.json, which no member carries, so in a member it self-skips and reports that the sync source lives in the vowen. Wiring it into a member runner would be a gate that passes by measuring nothing.',
  'declared-flags-have-callers.mts':
    'Unwired pending matcher repair. Its doc exemption only matches a bare `--flag`, so a documented escape hatch spelled `--branch <branch>` reads as unused, and buildInvocationNames matches a bare basename, so `run` marks unused flags as called. Both directions of the 687-finding count are unreliable, and wiring it would red-gate the vowen on a burn-down list. Rewire once the matchers are fixed and the count is re-measured.',
  'actions-secrets-are-declared.mts':
    'operator-run audit of this repository settings; Vowen CI is repository-specific',
  'classic-branch-protections-are-absent.mts':
    'operator-run audit of this repository settings; Vowen CI is repository-specific',
  'publish-environments-are-branch-restricted.mts':
    'operator-run audit of this repository settings; Vowen CI is repository-specific',
  'main-branch-rules-are-enforced.mts':
    'operator-run main-branch protection audit; CI checks repository source without administrative settings access',
  'release-tags-are-immutable.mts':
    'operator-run tag-protection audit; managed-ruleset-identity also imports its policy for administrative pushes',
  'security-posture-matches-law.mts':
    'operator-run audit of this repository settings; Vowen CI is repository-specific',
  'webhooks-are-allowlisted.mts':
    'operator-run audit of this repository settings; Vowen CI is repository-specific',
  'workflow-token-is-read-only.mts':
    'operator-run audit of this repository settings; Vowen CI is repository-specific',
  'filename-prefixes-are-grouped.mts':
    'history-based audit is operator-run because rewritten history has no stable comparison base',
}

/**
 * Where the check scripts live.
 */
export function checkDir(options?: RepoRootOptions | undefined): string {
  const repoRoot =
    (options as RepoRootOptions | undefined)?.repoRoot ?? REPO_ROOT
  return sharedScriptsVowenCheckPath(repoRoot)
}

/**
 * Every check script filename in the repo.
 */
export function checkScripts(
  options?: RepoRootOptions | undefined,
): readonly string[] {
  const repoRoot =
    (options as RepoRootOptions | undefined)?.repoRoot ?? REPO_ROOT
  const dir = checkDir({ repoRoot })
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir)
    .filter(name => name.endsWith('.mts'))
    .toSorted()
}

/**
 * The concatenated text of every runner, plus every check (a check that
 * composes another counts as wiring it).
 */
export function runnerText(options?: RepoRootOptions | undefined): string {
  const repoRoot =
    (options as RepoRootOptions | undefined)?.repoRoot ?? REPO_ROOT
  const parts: string[] = []
  const missing: string[] = []
  for (let i = 0, { length } = RUNNER_RELATIVE_PATHS; i < length; i += 1) {
    const rel = RUNNER_RELATIVE_PATHS[i]!
    const abs = path.join(repoRoot, rel)
    if (existsSync(abs)) {
      parts.push(readFileSync(abs, 'utf8'))
    } else {
      missing.push(rel)
    }
  }
  // A runner this list names but cannot find is a rename nobody updated here.
  // Reading past it leaves every check that runner wires looking inert, so the
  // gate reports hundreds of false positives and buries the one real cause.
  if (missing.length) {
    throw new Error(
      `checks-are-wired: runner file(s) missing: ${missing.join(', ')}. ` +
        'Update RUNNER_RELATIVE_PATHS to where the runner moved.',
    )
  }
  const dir = checkDir({ repoRoot })
  const scripts = checkScripts({ repoRoot })
  for (let i = 0, { length } = scripts; i < length; i += 1) {
    parts.push(readFileSync(path.join(dir, scripts[i]!), 'utf8'))
  }
  return parts.join('\n')
}

/**
 * The checks nothing runs.
 */
export function inertChecks(
  options?: RepoRootOptions | undefined,
): readonly string[] {
  const repoRoot =
    (options as RepoRootOptions | undefined)?.repoRoot ?? REPO_ROOT
  const text = runnerText({ repoRoot })
  const out: string[] = []
  const scripts = checkScripts({ repoRoot })
  for (let i = 0, { length } = scripts; i < length; i += 1) {
    const name = scripts[i]!
    if (OFF_RUNNER_CHECKS[name] !== undefined) {
      continue
    }
    // A runner names the file. Its own source mentions itself in the @file
    // header and SCRIPT_META, so those are excluded above by reading runners
    // and OTHER checks - a self-mention cannot wire anything.
    const others = text.split(readSelf(repoRoot, name)).join('')
    if (!others.includes(name)) {
      out.push(name)
    }
  }
  return out
}

function readSelf(repoRoot: string, name: string): string {
  const abs = path.join(checkDir({ repoRoot }), name)
  return existsSync(abs) ? readFileSync(abs, 'utf8') : '\u0000'
}

export interface CheckResult {
  readonly message: string
  readonly name: string
  readonly passed: boolean
}

export function checksAreWired(options?: RepoRootOptions | undefined): {
  passed: boolean
  results: CheckResult[]
} {
  const repoRoot =
    (options as RepoRootOptions | undefined)?.repoRoot ?? REPO_ROOT
  const scripts = checkScripts({ repoRoot })
  if (scripts.length === 0) {
    return {
      passed: true,
      results: [
        {
          message: 'no .vowen/scripts/check/ in this repo, so nothing to wire.',
          name: 'check directory is present',
          passed: true,
        },
      ],
    }
  }
  const inert = inertChecks({ repoRoot })
  if (inert.length > 0) {
    return {
      passed: false,
      results: [
        {
          message:
            `${inert.length} check(s) that no runner invokes: ${inert.join(', ')}. ` +
            'Saw: a script that reads as coverage and catches nothing; wanted every check reachable from preflight or the release steps. ' +
            'Fix: add it to preflight.mts or check-steps-release.mts, or delete it. If something outside this repo runs it, name it in OFF_RUNNER_CHECKS with the reason.',
          name: 'every check is reachable from a runner',
          passed: false,
        },
      ],
    }
  }
  return {
    passed: true,
    results: [
      {
        message: `${scripts.length} checks, all reachable from a runner.`,
        name: 'every check is reachable from a runner',
        passed: true,
      },
    ],
  }
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const { passed, results } = checksAreWired()
  if (!quiet) {
    for (let i = 0, { length } = results; i < length; i += 1) {
      const result = results[i]!
      logger.info(`  ${result.passed ? '✓' : '✗'} ${result.message}`)
    }
  }
  if (!passed) {
    if (quiet) {
      logger.error('checks-are-wired: inert checks found')
    }
    return 1
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies every vowen check is reachable from a runner, so none sits inert',
  help: `Usage: node .vowen/scripts/check/checks-are-wired.mts [--quiet]

  --quiet  print only a failure summary

A check nothing runs reads as coverage, passes review, costs maintenance and
catches nothing. This scans .vowen/scripts/check/ and fails on any script that
no runner names.

Fix an inert check by wiring it into preflight.mts or check-steps-release.mts,
or by deleting it. A check invoked only by a hook or a workflow is legitimate
but must say so in OFF_RUNNER_CHECKS, with the reason, rather than being
tolerated silently.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
