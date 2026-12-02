#!/usr/bin/env node
import { getScriptArgs, scriptStdio } from './process/script-output.mts'
import { sharedVowenTsconfigCheckJsonPath } from './paths/util.mts'
/*
 * @file Run the pre-push gate's CHEAP checks locally, in one pass, so the whole
 *   cheap blocker set is known before a push instead of after it.
 *
 *   The waste this exists to stop, measured in a real session: a push was used
 *   as the error-discovery loop. Push, read one stage's errors, fix, push again.
 *   Each cycle paid a full gate run (lint over 2,591 files, a whole-project
 *   tsc, a sync-drift scan) plus a network round trip, and it took five
 *   attempts to land what one local pass would have listed up front.
 *
 *   Two behaviours, and the split is the whole design:
 *
 *   - Required checks ACCUMULATE. Type and drift are independent, so all run
 *     and every required failure is reported together. Quality reports run in
 *     their own scheduled workflows.
 *   - The suite FAILS FAST. It runs only under `--tests`, and only when the
 *     required set is clean. A suite verdict gathered beside a required
 *     failure is thrown away when it is fixed, and every run
 *     being a full run is not workable.
 *
 *   Cheap by default for the same reason: a preflight that runs the whole suite
 *   every time is one nobody runs.
 *
 *   The git pre-push hook is a separate surface and already accumulates
 *   (`totalErrors +=` in `.git-hooks/vowen/pre-push.mts`), so a blocked push has
 *   its whole set on screen too. `.vowen/scripts/pre-push-gate.mts`, the skill's
 *   front door, stops at the first red, which is what makes this pass worth
 *   running before it.
 *
 *   THE TEMPLATE TRAP, and the reason this is a script rather than a note: in
 *   the vowen, `pnpm run type` and `pnpm test` read the LIVE tree, while a
 *   vowen-canonical edit lands in `template/base/universal/`. Until the sync copies it
 *   across, every result about that edit describes the OLD code — a green that
 *   means nothing and a red that sends you fixing a file you already fixed.
 *   The live mirrors are `chmod 0o444`, so the sync is the only way to move
 *   them, and the sync refuses while `template/` is dirty. That ordering is
 *   not discoverable from an error message, so this script enforces it: dirty
 *   template sources are reported FIRST, and the verdict says the run is stale
 *   rather than pretending the numbers mean something.
 *
 *   Exit: 0 every stage it ran is clean and the tree is not stale; 1 any stage
 *   failed, or the run was stale.
 *
 *   Usage: node .vowen/scripts/preflight.mts [--tests]
 */

import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from './process/script-output.mts'

import { spawnSync } from './process/child-process.mts'

import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { setupRosterDb } from './github/repo-visibility.mts'
import { VOWEN_TYPE_SCRIPT, vowenCheckScript, REPO_ROOT } from './paths.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

/**
 * One check to run, in the order the pre-push gate runs them.
 */
export interface Stage {
  /**
   * Argv after the node binary.
   */
  argv: readonly string[]
  /**
   * What to do when it fails, in the operator's words.
   */
  fix: string
  /**
   * Display name.
   */
  name: string
  /**
   * Skip silently when this path is absent — a non-vowen member has no
   * `template/base/universal`, and a repo without a tsconfig has nothing to
   * type-check.
   */
  requires?: string | undefined
}

const TYPE_CHECK_TSCONFIG = sharedVowenTsconfigCheckJsonPath('.config')

/**
 * Required preflight stages, kept in the delivery gate's order so a reader can
 * line the two up; adding a gate stage means adding a row here.
 */
export const STAGES: readonly Stage[] = [
  {
    argv: [vowenCheckScript('workspace-installation.mts')],
    fix: 'hydrate the vowen payload and run pnpm install --frozen-lockfile in this checkout',
    name: 'workspace dependency installation',
  },
  {
    argv: [vowenCheckScript('heavy-jobs-are-admitted.mts')],
    fix: 'route heavy execution through the shared admission gate',
    name: 'heavy job admission',
  },
  {
    argv: [vowenCheckScript('fallow-config-is-valid.mts')],
    fix: 'sync canonical Fallow commands and dependency configuration',
    name: 'Fallow analysis configuration',
  },
  {
    argv: [vowenCheckScript('account-inventory-is-wired.mts'), '--quiet'],
    fix: 'restore npm inventory shared collection and snapshot validation wiring',
    name: 'npm inventory wiring',
  },
  {
    argv: [vowenCheckScript('npm-context-boundaries-are-enforced.mts')],
    fix: 'restore exact npm capture scope, bounded session storage, and shared safe projections',
    name: 'npm context contract',
  },
  {
    argv: [vowenCheckScript('credential-bindings-are-scoped.mts')],
    fix: 'route credentials through scoped bindings',
    name: 'credential bindings',
  },
  {
    argv: [VOWEN_TYPE_SCRIPT],
    fix: 'resolve the type error(s), then re-run',
    name: 'type',
    requires: TYPE_CHECK_TSCONFIG,
  },
  {
    argv: [
      path.join('scripts', 'repo', 'check', 'scripts-have-unit-tests.mts'),
    ],
    fix: 'add a direct meaningful unit test for every discovered script',
    name: 'script test discovery',
    requires: path.join(
      'scripts',
      'repo',
      'check',
      'scripts-have-unit-tests.mts',
    ),
  },
  {
    argv: [vowenCheckScript('dispatch-table-is-current.mts'), '--quiet'],
    fix: 'node .vowen/scripts/build/hook-bundle.mts, then commit the regen',
    name: 'hook dispatch table',
    requires: 'template/base/universal',
  },
  {
    argv: [vowenCheckScript('generated-artifacts-are-current.mts'), '--quiet'],
    fix: 'run the generator the failure names, then commit the regen',
    name: 'generated artifact freshness',
  },
  {
    argv: [vowenCheckScript('paths-are-valid.mts'), '--quiet'],
    fix: 'export the path from the paths.mts the failure names, then have every call site read it',
    name: 'path hygiene gates',
  },
  {
    argv: [vowenCheckScript('worktrees-are-created-in-temp.mts')],
    fix: 'use worktree:create and private temporary worktree paths',
    name: 'worktree creation gate',
  },
  {
    argv: [vowenCheckScript('sync-additions-are-justified.mts'), '--quiet'],
    fix: 'name the reader in trackedReason, or drop tracked so the vowen-pack carries the file',
    name: 'sync addition gate',
  },
  {
    argv: [
      vowenCheckScript('training-models-respect-visibility.mts'),
      '--quiet',
    ],
    fix: 'pnpm run setup:roster-db, then verify training model configuration',
    name: 'training model gate',
  },
  {
    argv: [
      vowenCheckScript('balancer-routing-is-context-aware.mts'),
      '--quiet',
    ],
    fix: 'add the missing contextWindow to constants/model-pricing.json, or wire the context ranking back into the proxy',
    name: 'balancer context gate',
  },
  {
    argv: [vowenCheckScript('balancer-primary-rung-is-paid.mts'), '--quiet'],
    fix: 'unset AI_BALANCER_PRIMARY_PROVIDER or point it at a paid provider, or call primaryRungVerdict where the proxy resolves its primary; run .vowen/scripts/ai/balancer/active-rung.mts to see the active rung',
    name: 'balancer paid-rung gate',
  },
  {
    argv: [vowenCheckScript('reader-workloads-are-bounded.mts'), '--quiet'],
    fix: 'restore the bounded tool-less reader request and general privacy policy',
    name: 'bounded reader gate',
  },
  {
    argv: [vowenCheckScript('ai-balancer-starts-on-session.mts'), '--quiet'],
    fix: 'rebuild the dispatch table so SessionStart carries ai-balancer-proxy-start and UserPromptSubmit carries ai-balancer-watchdog',
    name: 'balancer startup gate',
  },
  {
    argv: [vowenCheckScript('model-fallback-persists-per-repo.mts'), '--quiet'],
    fix: 'route model-fallback persistence through repoSettingsLocalPath; leave homeSettingsPath to the migration strip',
    name: 'balancer per-repo persistence gate',
  },
  {
    argv: [
      vowenCheckScript('context-cost-is-under-the-ratchet.mts'),
      '--quiet',
    ],
    fix: 'trim the always-loaded context surface to its recorded ceiling',
    name: 'context cost gate',
  },
  {
    argv: [vowenCheckScript('publish-entrypoints-are-uniform.mts'), '--quiet'],
    fix: 'name it <registry>-publish.mts or publish-<artifact>.mts with no protocol suffix, and answer --describe, --json and --local',
    name: 'publish surface gate',
  },
  {
    argv: [
      vowenCheckScript('opencode-guard-bridge-is-loadable.mts'),
      '--quiet',
    ],
    fix: 'regenerate the adapters with .vowen/scripts/gen/harness-adapters.mts; the emitted .opencode/plugins/ file is generated-untracked, so do not commit it',
    name: 'opencode guard bridge',
  },
  {
    argv: [vowenCheckScript('ai-balancer-is-supervised.mts'), '--quiet'],
    fix: 'install the out-of-harness supervisor with `pnpm run ai-balancer:service install`; an in-harness watchdog cannot restart the proxy the harness depends on',
    name: 'ai balancer supervision',
  },
  {
    argv: [vowenCheckScript('typesafe-provider-is-wired.mts'), '--quiet'],
    fix: 'restore the canonical TypeSafe transport, model pin, key login, and credential slot',
    name: 'TypeSafe provider wiring',
  },
  {
    argv: [vowenCheckScript('classifier-registry-is-valid.mts'), '--quiet'],
    fix: 'restore classifier ownership, safe rollout modes, answer spaces, thresholds, and fallbacks',
    name: 'classifier registry',
  },
  {
    argv: [
      vowenCheckScript('ai-balancer-watchdog-is-supervised.mts'),
      '--quiet',
    ],
    fix: 'install the watchdog with `pnpm run ai-balancer:service install`; the proxy supervisor restarts a dead proxy, but only the watchdog heals a hung one',
    name: 'ai balancer watchdog supervision',
  },
  {
    argv: [vowenCheckScript('prose-policy-is-complete.mts'), '--quiet'],
    fix: 'complete the writing policy registry and its runtime contracts',
    name: 'prose policy completeness gate',
  },
  {
    argv: [vowenCheckScript('prose-enforcers-are-wired.mts'), '--quiet'],
    fix: 'wire every implemented prose rule to a loadable evaluator',
    name: 'prose enforcer wiring gate',
  },
  {
    argv: [vowenCheckScript('checks-are-wired.mts'), '--quiet'],
    fix: 'wire the named check into preflight.mts or check-steps-release.mts, or delete it',
    name: 'no inert checks gate',
  },
]

const TEST_STAGE: Stage = {
  argv: [path.join('scripts', 'vowen', 'test.mts')],
  fix: 'fix the failing test(s), then re-run',
  name: 'test',
}

/**
 * Template sources with uncommitted changes, repo-relative.
 *
 * These make every later stage stale: the checks read the live tree, so a
 * template edit that has not synced is invisible to them. Empty on any
 * porcelain failure — a preflight must never be the thing that breaks.
 */
export function dirtyTemplateSources(repoRoot: string): string[] {
  const result = spawnSync(
    'git',
    ['status', '--porcelain', '--', 'template/'],
    { cwd: repoRoot, stdio: 'pipe', stdioString: true },
  )
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    return []
  }
  const out: string[] = []
  const lines = result.stdout.replace(/\r\n/g, '\n').split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!line.trim()) {
      continue
    }
    // Porcelain pads the status to two columns and a space, but the spawn
    // wrapper trims stdout, so the FIRST line of an unstaged modification
    // arrives as `M path` with its leading blank column already gone. Slicing a
    // fixed 3 then ate the path's first character and printed `emplate/base/x`
    // at the operator. Match the status token instead of a fixed offset.
    const relPath = line.replace(/^.{0,2}\s+/, '').trim()
    if (relPath) {
      out.push(relPath)
    }
  }
  return out
}

/**
 * Run `stage`, or undefined when its `requires` path is absent.
 */
export function runStage(stage: Stage): boolean | undefined {
  if (stage.requires !== undefined && !existsSync(stage.requires)) {
    return undefined
  }
  logger.info(`[preflight] ${stage.name}…`)
  const r = spawnSync(process.execPath, [...stage.argv], {
    // lint.mts shells out to pnpm, which aborts in a non-TTY without this —
    // the same reason the pre-push gate sets it.
    env: {
      __proto__: null,
      ...process.env,
      CI: 'true',
    } as unknown as NodeJS.ProcessEnv,
    stdio: scriptStdio('inherit'),
  })
  return r.status === 0
}

/**
 * Prime the private repo roster and say what moved. The training model gate
 * needs it, and priming is cheap when the roster is fresh (TTL check only). A
 * refresh failure is a warning, never a stop: the gate that needs the roster
 * reports its own red.
 */
export async function reportRosterPriming(): Promise<void> {
  const rosterResult = await setupRosterDb()
  if (rosterResult.refreshed.length > 0) {
    logger.info(
      `[preflight] primed roster for: ${rosterResult.refreshed.join(', ')}`,
    )
  }
  if (rosterResult.failed.length > 0) {
    logger.warn(
      `[preflight] roster refresh failed for: ${rosterResult.failed.join(', ')} (gh auth?)`,
    )
  }
}

/**
 * Report uncommitted template sources FIRST, because they make every later
 * stage stale. The list is capped at ten paths — the point is that the run is
 * stale, and a hundred paths does not make that point better.
 */
export function reportStaleTemplateSources(stale: readonly string[]): void {
  if (!stale.length) {
    return
  }
  logger.warn(
    [
      `[preflight] ${stale.length} template source(s) are uncommitted, so every result below is STALE:`,
      ...stale.slice(0, 10).map(p => `    ${p}`),
      stale.length > 10 ? `    …and ${stale.length - 10} more` : '',
      '',
      '  The checks read the LIVE tree. A template edit is invisible to them',
      '  until the sync copies it across, and the live mirrors are read-only',
      '  so the sync is the only way to move them. Commit these, run',
      '  `pnpm run dogfood`, then re-run preflight — otherwise a red here may',
      '  name a file you already fixed.',
    ]
      .filter(Boolean)
      .join('\n'),
  )
}

/**
 * What one pass over the cheap stages found. Both lists carry stage names, in
 * the order {@link STAGES} runs them.
 */
export interface CheapStageOutcome {
  failed: string[]
  skipped: string[]
}

/**
 * Run every required stage and accumulate failures without stopping early.
 */
export function runCheapStages(): CheapStageOutcome {
  const failed: string[] = []
  const skipped: string[] = []
  for (let i = 0, { length } = STAGES; i < length; i += 1) {
    const stage = STAGES[i]!
    const ok = runStage(stage)
    if (ok === undefined) {
      skipped.push(stage.name)
    } else if (!ok) {
      failed.push(stage.name)
    }
  }
  return { failed, skipped }
}

/**
 * Print the verdict and answer the exit code: 0 when every stage that ran is
 * clean and the tree is not stale, 1 otherwise. Every failed stage is named
 * with its fix, in table order, so one read gives the whole blocker set.
 */
export function reportPreflightVerdict(config: {
  failed: readonly string[]
  skipped: readonly string[]
  stale: readonly string[]
  withTests: boolean
}): number {
  const { failed, skipped, stale, withTests } = config
  logger.error('')
  if (skipped.length) {
    logger.info(`[preflight] not applicable here: ${skipped.join(', ')}`)
  }
  if (!failed.length && !stale.length) {
    logger.success(
      withTests
        ? '[preflight] every stage is clean, suite included — safe to push.'
        : '[preflight] cheap stages clean. Run `pnpm run preflight --tests` once before pushing.',
    )
    return 0
  }
  if (failed.length) {
    logger.fail(`[preflight] ${failed.length} stage(s) failed:`)
    const all = [...STAGES, TEST_STAGE]
    for (let i = 0, { length } = all; i < length; i += 1) {
      const stage = all[i]!
      if (failed.includes(stage.name)) {
        logger.error(`    ${stage.name} — ${stage.fix}`)
      }
    }
    logger.info(
      '  Fix EVERY one above before pushing. They were all reported here on' +
        ' purpose: the push gate reports the same set, and discovering them' +
        ' one push at a time costs a full gate run each time.',
    )
  }
  if (stale.length && !failed.length) {
    logger.fail(
      '[preflight] stages passed, but against a stale tree — sync, then re-run.',
    )
  }
  return 1
}

export async function main(
  argv: readonly string[] = getScriptArgs(),
): Promise<number> {
  if (argv.includes('--full')) {
    logger.fail(
      '[preflight] Unsupported flag. Where: preflight argv. Saw: --full; wanted --tests. Fix: run `pnpm run preflight --tests`.',
    )
    return 2
  }
  await reportRosterPriming()

  // Tests are OPT-IN. A preflight that runs the whole suite every time is one
  // nobody runs, which defeats the point — the cheap set is what you want on
  // every iteration, and the suite once before the push.
  const withTests = argv.includes('--tests')
  const stale = dirtyTemplateSources(REPO_ROOT)
  reportStaleTemplateSources(stale)

  const { failed, skipped } = runCheapStages()
  // Fail fast before the suite: a cheap red will be fixed and everything
  // re-runs, so a suite verdict gathered now is thrown away.
  if (withTests && !failed.length) {
    if (!runStage(TEST_STAGE)) {
      failed.push(TEST_STAGE.name)
    }
  } else if (withTests) {
    logger.info(
      '[preflight] tests not run — fix the cheap reds above first, then re-run.',
    )
  }
  return reportPreflightVerdict({ failed, skipped, stale, withTests })
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs required local pre-push checks in one pass, so the whole blocker set is known before pushing',
  help: `Usage: node .vowen/scripts/preflight.mts [--tests]

  Runs required type, integrity, and hook-dispatch checks and reports EVERY
  failure together rather than stopping at the first. Lint and coverage run in
  separate quality workflows. Cheap by default on purpose: a preflight that runs the whole suite every
  time is one nobody runs.

  --tests adds the suite, and only when the cheap stages are clean: a cheap red
  gets fixed and everything re-runs, so a suite verdict gathered alongside it
  is wasted time.

  In the vowen it reports uncommitted template/ sources first: the checks
  read the live tree, so a template edit is invisible to them until the sync
  copies it across, and a result gathered before that is stale.

  --tests        also run the suite (only if the cheap stages pass).`,
  json: 'result',
  intents: [
    'run preflight checks before push',
    'run local preflight',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
