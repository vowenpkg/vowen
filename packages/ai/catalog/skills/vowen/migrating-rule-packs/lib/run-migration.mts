#!/usr/bin/env node
/*
 * @file Rule-pack migration runner — the operational engine SKILL.md describes.
 *   Streams a set of target files through a worktree-isolated transform →
 *   build/fix/check/test loop, one PR per file, capped concurrency. The
 *   per-file TRANSFORM that needs intelligence runs through `spawnAiAgent` +
 *   an `AI_PROFILE` tier (locked down — four flags, permissionMode acceptEdits,
 *   no raw `claude` CLI). Everything deterministic (worktree create, survey,
 *   the build/check/test gate verdict, the `git add`/commit/push/PR, cleanup) is
 *   plain code so the AI's only job is "apply the rule pack to this one file".
 *
 *   Pipeline (mirrors sync/template.mts's per-target worktree shape, with
 *   the inner loop swapped for a rule-pack transform):
 *
 *   1. Resolve target set, no agents: load the rule-pack markdown, survey the
 *      before-pattern across the migration scope, resolve the default branch.
 *   2. Per file, bounded-concurrency: a fresh worktree off origin/<base> on a
 *      `migration/<name>-<slug>` branch; spawn the locked-down agent to apply
 *      the rules + iterate the build/check/test gate up to N attempts; on a
 *      green gate, deterministically commit + push + open the PR; on failure,
 *      record an `exception` and leave the worktree for the human.
 *   3. Barrier → report `{ landed, exceptions, prUrls }`.
 *
 *   Usage: node .claude/skills/vowen/migrating-rule-packs/lib/run-migration.mts \
 *     --name zod-to-typebox \
 *     --rules <repo>/.claude/migrations/zod-to-typebox/rules \
 *     --survey 'z\.(object|union|literal|enum|tuple|array)' \
 *     --scope packages \
 *     [--target <repo-root>] [--repo example-org/<repo>] \
 *     [--concurrency 5] [--attempts 3] [--model claude-haiku-4-5] \
 *     [--effort low] [--dry-run]
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { errorMessage } from '../../../../../../../.vowen/scripts/errors/message.mts'
import { AI_TIER } from '../../../../../../../.vowen/scripts/ai/tier.mts'
import {
  FLOOR_EFFORT,
  FLOOR_MODEL,
} from '../../../../../../../.vowen/scripts/lib/known-models.mts'
import { getDefaultLogger } from '../../shared/scripts/runtime.mts'

import {
  discoverMigrationAiAgents,
  spawnMigrationAiAgent,
} from '../../shared/scripts/ai-runtime.mts'
import {
  releaseWorktreeReservation,
  worktreePathFor,
} from '../../../../../../../.vowen/scripts/git/worktree.mts'

import type { MigrationAiEffort } from '../../shared/scripts/ai-runtime.mts'
import {
  gitSilent,
  landMigratedFile,
  prepareWorktree,
  run,
  runGate,
} from './run-migration-worktree.mts'

const logger = getDefaultLogger()

// Start attempt 1 at the fastest floor (haiku/low) and escalate to
// sonnet/medium on gate retry when attempt 1 fails. Explicit --model /
// --effort flags pin all attempts.
const DEFAULT_MODEL = FLOOR_MODEL
const DEFAULT_EFFORT: MigrationAiEffort = FLOOR_EFFORT
// Default 5 in-flight worktree agents — higher risks lock-stepped pnpm runs
// hammering shared caches; lower under-utilizes. Tune per migration.
const DEFAULT_CONCURRENCY = 5
// The build/check/test gate retries the agent this many times, appending the
// failing stderr to its context each round (the gate is ground truth — if
// `check` doesn't catch the regression, the rule needs a tighter assertion).
const DEFAULT_ATTEMPTS = 3
// One agent attempt's wall-clock ceiling.
const ATTEMPT_TIMEOUT_MS = 10 * 60 * 1000

export interface MigrationArgs {
  attempts: number
  concurrency: number
  dryRun: boolean
  effort: MigrationAiEffort
  explicitTierPin?: boolean | undefined
  model: string
  name: string
  repo: string | undefined
  rulesDir: string
  scope: string
  survey: string
  target: string
}

/**
 * Pick the model and effort for a migration attempt.
 * Attempt 1 starts at the fastest floor (Claude Haiku/low); gate retries
 * escalate to Sonnet/medium unless the caller explicitly pinned `--model` or
 * `--effort`.
 */
export function migrationAttemptTier(
  attempt: number,
  args: Pick<MigrationArgs, 'effort' | 'explicitTierPin' | 'model'>,
): {
  effort: MigrationAiEffort
  model: string
} {
  if (args.explicitTierPin || attempt <= 1) {
    return {
      effort: args.effort,
      model: args.model,
    }
  }
  return {
    effort: AI_TIER.sonnet.effort,
    model: AI_TIER.sonnet.model,
  }
}

// One file's terminal outcome. `landed` files opened a PR; `exception` files
// failed the gate, or had no agent, and are left for the human — those are the
// rule pack's tells about coverage gaps, per SKILL.md "What NOT to do".
export interface MigrationResult {
  attempts: number
  failureMode: string | undefined
  file: string
  prUrl: string | undefined
  status: 'exception' | 'landed'
}

export interface MigrationReport {
  exceptions: readonly MigrationResult[]
  landed: readonly MigrationResult[]
  prUrls: readonly string[]
}

function usage(): never {
  logger.error(
    [
      'usage: run-migration.mts --name <migration> --rules <dir> --survey <regex> --scope <subpath>',
      '  [--target <repo-root>] [--repo <owner/repo>] [--concurrency N] [--attempts N]',
      '  [--model <id>] [--effort <level>] [--dry-run]',
    ].join('\n'),
  )
  process.exit(2)
}

// Every flag that consumes the argv slot after it. `--dry-run` is absent on
// purpose: it stands alone and swallows nothing.
const MIGRATION_VALUE_FLAGS = new Set([
  '--attempts',
  '--concurrency',
  '--effort',
  '--model',
  '--name',
  '--repo',
  '--rules',
  '--scope',
  '--survey',
  '--target',
])

/**
 * Fold `--flag value` pairs into a lookup so the field readers never walk argv.
 *
 * A value flag consumes the next slot whatever it holds, so `--name --repo`
 * takes `--repo` as the name exactly as a hand-rolled loop would. A repeated
 * flag wins last, and `--dry-run` lands keyed with an empty value because only
 * its presence matters.
 */
function collectMigrationFlagValues(
  argv: readonly string[],
): Map<string, string | undefined> {
  const values = new Map<string, string | undefined>()
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--dry-run') {
      values.set(arg, '')
    } else if (MIGRATION_VALUE_FLAGS.has(arg)) {
      values.set(arg, argv[++i])
    }
  }
  return values
}

/**
 * A count flag as a positive integer, falling back on anything unparseable.
 *
 * A missing, zero, or garbage value takes `fallback`, and a negative one is
 * lifted to the floor of 1 — a run with zero attempts or zero workers would
 * report success having done nothing.
 */
function clampMigrationFlagCount(
  raw: string | undefined,
  fallback: number,
): number {
  return Math.max(1, Number.parseInt(raw ?? '', 10) || fallback)
}

export function parseArgs(argv: readonly string[]): MigrationArgs {
  const values = collectMigrationFlagValues(argv)
  const name = values.get('--name')
  const rulesDir = values.get('--rules')
  const survey = values.get('--survey')
  if (!name || !rulesDir || !survey) {
    usage()
  }
  if (!existsSync(rulesDir)) {
    logger.fail(`--rules dir does not exist: ${rulesDir}`)
    process.exit(2)
  }
  const explicitModel = values.get('--model')
  const explicitEffort = values.get('--effort')
  return {
    attempts: clampMigrationFlagCount(
      values.get('--attempts'),
      DEFAULT_ATTEMPTS,
    ),
    concurrency: clampMigrationFlagCount(
      values.get('--concurrency'),
      DEFAULT_CONCURRENCY,
    ),
    dryRun: values.has('--dry-run'),
    effort: (explicitEffort ?? DEFAULT_EFFORT) as MigrationAiEffort,
    explicitTierPin:
      explicitModel !== undefined || explicitEffort !== undefined,
    model: explicitModel ?? DEFAULT_MODEL,
    name,
    repo: values.get('--repo'),
    rulesDir,
    scope: values.get('--scope') ?? '.',
    survey,
    target: path.resolve(values.get('--target') ?? process.cwd()),
  }
}

// Resolve the remote's default branch — prefer main, fall back to master.
// Never hard-code one (CLAUDE.md default-branch rule).
export async function resolveBase(cwd: string): Promise<string> {
  const sym = await run('git', ['symbolic-ref', 'refs/remotes/origin/HEAD'], {
    cwd,
  })
  if (sym.code === 0 && sym.stdout.trim()) {
    return sym.stdout.trim().replace(/^refs\/remotes\/origin\//, '')
  }
  for (const candidate of ['main', 'master']) {
    const probe = await run(
      'git',
      ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${candidate}`],
      { cwd },
    )
    if (probe.code === 0) {
      return candidate
    }
  }
  return 'main'
}

// Load every `*.md` rule file in the pack, concatenated as the agent's context.
export function loadRulePack(rulesDir: string): string {
  const files = readdirSync(rulesDir)
    .filter(name => name.endsWith('.md'))
    .toSorted()
  if (files.length === 0) {
    logger.fail(`Rule pack is empty (no *.md files): ${rulesDir}`)
    process.exit(2)
  }
  return files
    .map(name => {
      const body = readFileSync(path.join(rulesDir, name), 'utf8').trim()
      return `===== RULE FILE: ${name} =====\n${body}`
    })
    .join('\n\n')
}

// Survey the target set: rg the before-pattern across the migration scope,
// return repo-relative file paths, deterministic, no agent. Falls back to a
// quiet empty set when rg finds nothing (its exit 1).
export async function surveyTargets(args: MigrationArgs): Promise<string[]> {
  const scopeDir = path.join(args.target, args.scope)
  const result = await run(
    'rg',
    ['--files-with-matches', '--no-messages', args.survey, scopeDir],
    { cwd: args.target },
  )
  const lines = result.stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(abs => path.relative(args.target, abs))
    .filter(rel => rel && !rel.startsWith('..'))
    .toSorted()
  return [...new Set(lines)]
}

// A filesystem-safe per-file branch/worktree slug.
export function slugForFile(file: string): string {
  // Non-alphanumeric runs → hyphen; trim leading/trailing hyphens.
  return file.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

export function buildPrompt(config: {
  readonly attemptFeedback: string | undefined
  readonly file: string
  readonly rulePack: string
}): string {
  const cfg = { __proto__: null, ...config } as {
    attemptFeedback: string | undefined
    file: string
    rulePack: string
  }
  return [
    'You are applying a rule-pack migration to ONE target file. The RULE PACK below is your source of truth — it lists each before→after transformation, when it applies, when it does NOT, and a reference implementation.',
    '',
    `TARGET FILE (relative to the repo root, which is your cwd): ${cfg.file}`,
    '',
    'Do exactly this:',
    `1. Read ${cfg.file}.`,
    '2. Apply EVERY rule in the pack that matches, producing the after-shape. Where a rule explicitly says it does NOT apply (or defers to a hand-edit), leave that construct unchanged.',
    '3. After editing, run the validation gate yourself: `pnpm run build`, then `pnpm run check`, then `pnpm run test`. If any fails, read the error, fix YOUR edit (never weaken a config or a test to pass), and re-run the gate. Keep the build green.',
    '4. Edit ONLY the target file (and, if a rule explicitly requires it, the one import site the rule names). Do not touch unrelated files, do not commit, do not push — the runner lands the change.',
    '',
    cfg.attemptFeedback
      ? `PREVIOUS ATTEMPT FAILED THE GATE. The failing output was:\n${cfg.attemptFeedback}\nFix the cause in the target file and re-run the gate.`
      : '',
    '',
    '===== RULE PACK =====',
    cfg.rulePack,
    '===== END RULE PACK =====',
    '',
    'When the gate is green, stop. Report which rules you applied and any construct you left for a hand-edit.',
  ]
    .filter(line => line !== '')
    .join('\n')
}

// Migrate one file end-to-end in its own worktree. The AI transform + gate loop
// is the intelligent core; the commit/push/PR is deterministic.
export async function migrateFile(config: {
  readonly args: MigrationArgs
  readonly base: string
  readonly file: string
  readonly rulePack: string
}): Promise<MigrationResult> {
  const cfg = { __proto__: null, ...config } as {
    args: MigrationArgs
    base: string
    file: string
    rulePack: string
  }
  const { args, base, file, rulePack } = cfg
  const slug = slugForFile(file)
  const wt = worktreePathFor(`migration-${args.name}-${slug}`)
  try {
    const branch = `migration/${path.basename(wt)}`

    const setupFailure = await prepareWorktree({
      base,
      branch,
      file,
      target: args.target,
      wt,
    })
    if (setupFailure) {
      return setupFailure
    }

    let attemptFeedback: string | undefined
    let gateFailure: string | undefined
    let usedAttempts = 0
    for (let attempt = 1; attempt <= args.attempts; attempt += 1) {
      usedAttempts = attempt
      const prompt = buildPrompt({ attemptFeedback, file, rulePack })
      const attemptTier = migrationAttemptTier(attempt, args)
      // AI_PROFILE.verify: Edit + Write + a READ-ONLY Bash allowlist (node / pnpm
      // run·test / `git status`·diff·log). The agent can author the change AND run
      // its own build/check/test, but CANNOT land — no `git add`/commit/push. The
      // runner lands deterministically. Four-flag lockdown, permissionMode
      // acceptEdits — never the raw `claude` CLI. Attempt 1 runs on haiku/low;
      // gate retries escalate to sonnet/medium.
      const spawned = await spawnMigrationAiAgent({
        cwd: wt,
        effort: attemptTier.effort,
        model: attemptTier.model,
        prompt,
        timeoutMs: ATTEMPT_TIMEOUT_MS,
      })
      if (spawned.exitCode !== 0) {
        attemptFeedback = `agent exited ${spawned.exitCode}: ${spawned.stderr.slice(-2000)}`
        gateFailure = attemptFeedback
        continue
      }
      // Re-assert the gate in plain code — the agent's self-report is a lead, not
      // the verdict.
      gateFailure = await runGate(wt)
      if (!gateFailure) {
        break
      }
      attemptFeedback = gateFailure
    }

    if (gateFailure) {
      // Leave the worktree in place — it's a coverage-gap tell for the human.
      return {
        attempts: usedAttempts,
        failureMode: gateFailure.slice(0, 400),
        file,
        prUrl: undefined,
        status: 'exception',
      }
    }

    if (args.dryRun) {
      await gitSilent(args.target, ['worktree', 'remove', '--force', wt])
      await gitSilent(args.target, ['branch', '-D', branch])
      return {
        attempts: usedAttempts,
        failureMode: undefined,
        file,
        prUrl: '(dry-run: gate green, not landed)',
        status: 'landed',
      }
    }

    return await landMigratedFile({
      base,
      branch,
      file,
      name: args.name,
      repo: args.repo,
      usedAttempts,
      wt,
    })
  } finally {
    releaseWorktreeReservation(wt)
  }
}

// Bounded-concurrency map — the pipeline cap. A simple worker pool over the
// target files; each worker pulls the next index and migrates it.
export async function runPool<I, O>(
  items: readonly I[],
  concurrency: number,
  worker: (item: I, index: number) => Promise<O>,
): Promise<O[]> {
  const results: O[] = Array.from({ length: items.length })
  let next = 0
  const lanes = Math.min(Math.max(1, concurrency), items.length || 1)
  async function lane(): Promise<void> {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) {
        return
      }
      results[index] = await worker(items[index]!, index)
    }
  }
  const runners: Array<Promise<void>> = []
  for (let i = 0; i < lanes; i += 1) {
    runners.push(lane())
  }
  await Promise.all(runners)
  return results
}

export async function runMigration(
  args: MigrationArgs,
): Promise<MigrationReport> {
  const rulePack = loadRulePack(args.rulesDir)
  const base = await resolveBase(args.target)
  const targets = await surveyTargets(args)

  logger.log(
    `migrating-rule-packs: ${args.name} — ${targets.length} target file(s), base=${base}, concurrency=${args.concurrency}${args.dryRun ? ' (DRY RUN)' : ''}`,
  )
  logger.group()
  for (let i = 0, { length } = targets; i < length; i += 1) {
    logger.log(targets[i]!)
  }
  logger.groupEnd()
  if (targets.length === 0) {
    return { exceptions: [], landed: [], prUrls: [] }
  }

  const results = await runPool(targets, args.concurrency, async file =>
    migrateFile({ args, base, file, rulePack }),
  )

  const landed = results.filter(r => r.status === 'landed')
  const exceptions = results.filter(r => r.status === 'exception')
  const prUrls = landed.map(r => r.prUrl).filter((u): u is string => Boolean(u))

  logger.log('MIGRATION RESULTS')
  logger.success(`landed: ${landed.length}`)
  logger.group()
  for (let i = 0, { length } = landed; i < length; i += 1) {
    const r = landed[i]!
    logger.log(`${r.file}${r.prUrl ? ` -> ${r.prUrl}` : ''}`)
  }
  logger.groupEnd()
  if (exceptions.length > 0) {
    logger.warn(`exceptions (human handles): ${exceptions.length}`)
    logger.group()
    for (let i = 0, { length } = exceptions; i < length; i += 1) {
      const r = exceptions[i]!
      logger.log(`${r.file} — ${r.failureMode ?? 'unknown'}`)
    }
    logger.groupEnd()
  }

  return { exceptions, landed, prUrls }
}

export async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))

  if (!args.dryRun) {
    const discovered = await discoverMigrationAiAgents(args.target)
    if (Object.keys(discovered).length === 0) {
      logger.fail(
        'No AI agent CLI (opencode, codex, or claude) on PATH — the per-file transform needs one. Install one or run --dry-run.',
      )
      process.exitCode = 1
      return
    }
  }

  const report = await runMigration(args)
  if (report.exceptions.length > 0) {
    // Per SKILL.md: a migration is not "done" while any file is in exception
    // status — exit non-zero so the operator handles the coverage gaps.
    process.exitCode = 1
  }
}

// pathToFileURL, never a hand-built `file://` template: on Windows
// process.argv[1] is a backslashed drive-letter path while import.meta.url
// is file:///D:/..., so the string form never matches and the entry
// silently no-ops with exit 0.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((e: unknown) => {
    logger.error(errorMessage(e))
    process.exitCode = 1
  })
}
