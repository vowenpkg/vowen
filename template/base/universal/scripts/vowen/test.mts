import { getScriptArgs } from './process/script-output.mts'
import {
  CapacitySession,
  configuredCapacityWorkers,
} from './test/runtime/session.mts'
/*
 * @file Canonical minimal test runner for socket-* repos. Delegates the
 *   scope-to-tests mapping to vitest itself rather than rolling a basename-
 *   based mapper that would inevitably drift from the actual module graph.
 *   Scope modes:
 *
 *   - `(default)` — local-dev scope. Runs `vitest --changed`, vitest's
 *     compare-vs-HEAD-with-uncommitted mode. Walks the actual import graph so a
 *     change to a util shared by many tests runs every affected test file, not
 *     the union of two guesses.
 *   - `--staged` — pre-commit hook scope. NARROW by design: runs (a) staged test
 *     files directly, plus (b) for each staged SOURCE file, the test files that
 *     mirror it via the MIRROR resolver — never `vitest related` (that broad
 *     walk blew the pre-commit budget on a widely-imported util). The mirror
 *     resolver finds: bare basename tests, shard tests that import the source
 *     basename-hyphen prefix, check-by-name tests for check scripts, and any
 *     test file whose first-party imports include the staged source (direct
 *     importers, the accurate catch for not-yet-renamed tests). Untracked paths
 *     are dropped so a foreign, mid-write test another live actor hasn't
 *     committed can't gate a commit. The staged lane stays tight to what is
 *     being committed; the full suite at pre-push + CI covers cross-cutting
 *     impact. A staged source file with no committed mirror test simply runs
 *     nothing at commit time, its impact is caught at the gate.
 *   - `--all` — run the full suite (`vitest run`). Used in CI and on explicit
 *     opt-in. `--shard=<index>/<count>` partitions that full suite across CI
 *     jobs. The `--quiet` flag suppresses progress output. Config /
 *     infrastructure changes (`vitest.config*`, `tsconfig*`, `.oxlintrc.json`,
 *     `.oxfmtrc.json`, `pnpm-lock.yaml`, `package.json`, the vitest setup
 *     files, and the test runner itself) still escalate to `all` — module-graph
 *     traversal doesn't capture config-derived discovery + alias changes. An
 *     ordinary source file under `scripts/` or `.config/` does NOT escalate;
 *     its tests are reachable via `vitest related`. See
 *     https://vitest.dev/guide/cli.html#vitest-related.
 */

// prefer-async-spawn: sync-required — top-level CLI runner; entire
// flow is sync (test runner invocation + exit-code aggregation).
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { globSync } from '@fleet/lib-stable/globs/match'
import { getScriptLogger } from './process/script-output.mts'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import type { SpawnSyncOptions } from '@fleet/lib-stable/process/spawn/types'

import { hasLivePeerActiveRun } from './process/active-run-marker.mts'
import { hasHeavyJobAdmission } from './process/job/heavy/admission.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { assertWorkspaceDependenciesInstalled } from './lib/workspace-installation.mts'
import { isScopeFlag, resolveScopeMode } from './lint/scope-flags.mts'
import { GENERATED_GLOBS } from './constants/generated-globs.mts'
import {
  isGeneratedTestPath,
  resolveGeneratedTestExcludes,
} from './test-runner/discovery.mts'
import { ensurePinnedNode } from './lib/ensure-node.mts'
import { extractLane, parseTestRunnerArgs } from './test-runner/cli-args.mts'
import {
  getModifiedFiles,
  getStagedFiles,
  getUntrackedFiles,
  gitText,
  resolveCiBaseRef,
} from './test-runner/git-files.mts'
import {
  buildStagedTestFiles,
  findMirrorTests,
  isTestFile,
  TEST_EXTENSIONS,
} from './test-runner/mirror-resolver.mts'
import { createVitestRunner } from './test-runner/run-and-report.mts'
import {
  bunTestFilesForCi,
  readBunTestFiles,
  resolveBunTestFiles,
  runConfiguredBunTests,
  selectBunTestFiles,
  selectBunTestsForFullSuite,
  shardBunTestFiles,
} from './test-runner/bun-tests.mts'
import { missingTestFilesNotice } from './test-runner/summary-decision.mts'
import {
  decideCiScope,
  shouldDelegateWorkspace,
  shouldEscalate,
} from './test-runner/scope-decisions.mts'

import type { ParsedTestRunnerArgs } from './test-runner/cli-args.mts'
import type { ScriptMeta } from './process/main/run.mts'
import { coverBudgetMs } from './constants/test-budget.mts'

const logger = getScriptLogger()

// Anchor on the script's own location, not process.cwd() (unstable in scripts/
// per `no-process-cwd-in-scripts-hooks`): the canonical runner lives at
// <repo>/scripts/vowen/test.mts, so the repo root is two directories up.
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
)

// Runs vitest via test-runner/run-vitest.mts's Node API bridge rather than
// the `node_modules/.bin/vitest` binary — see that file's header for why.
const RUN_VITEST_SCRIPT = path.join(
  repoRoot,
  'scripts',
  'keel',
  'test-runner',
  'run-vitest.mts',
)

// Root package.json marks a monorepo workspace. When the full suite runs in a
// workspace that has no root vitest config, a bare root `vitest run` discovers
// every package's config — including build artifacts + templates — and runs
// them without the per-package env wrappers (e.g. INLINED_* injection), which
// fails or hangs. Delegate to the per-package `test:unit` scripts instead.
const ROOT_WORKSPACE_MANIFEST = 'pnpm-workspace.yaml'

// The keel-canonical vitest config lives at .config/repo/vitest.config.mts in
// single-package repos. A monorepo may have no root config — its configs live
// per package (packages/<pkg>/vitest.config.mts). Only pass `--config` when the
// root config actually exists; otherwise let vitest discover (per-package
// configs in a monorepo, or its own default). Hard-coding the flag broke
// `pnpm test` in monorepos with no root config (UNRESOLVED_ENTRY).
const ROOT_VITEST_CONFIG = '.config/repo/vitest.config.mts'

const { lane: laneFlag, rest: args } = extractLane(getScriptArgs())
const mode = resolveScopeMode(args)
const quiet = args.includes('--quiet')
const stdio: SpawnSyncOptions['stdio'] = quiet ? 'pipe' : 'inherit'
// On Windows, `pnpm` is a .cmd shim that Node refuses to exec directly via
// spawnSync (CVE-2024-27980 hardening). Wrap through the shell on Windows
// only; POSIX keeps direct invocation.
const useShell = isWin32()

// The literal invocation, for the all-skipped notice's rerun hint.
const rerunArgvTail = getScriptArgs().join(' ')
const rerunHint = rerunArgvTail ? `pnpm test ${rerunArgvTail}` : 'pnpm test'

export function log(msg: string): void {
  if (!quiet) {
    logger.log(msg)
  }
}

// Spawns vitest + interprets pass/fail/skipped-all/matched-nothing — see
// test-runner/run-and-report.mts for why that logic lives there, not here.
const vitestPassthroughArgs: string[] = []
const capacitySession = new CapacitySession({
  workers: () =>
    configuredCapacityWorkers({
      root: repoRoot,
      args: [
        ...vitestPassthroughArgs,
        ...(mode === 'staged' ? ['--no-file-parallelism'] : []),
      ],
    }),
})
const runVitest = createVitestRunner({
  capacityBudget: baseMs => capacitySession.budget(baseMs),
  passthroughArgs: vitestPassthroughArgs,
  log,
  rerunHint,
  rootVitestConfig: ROOT_VITEST_CONFIG,
  runVitestScript: RUN_VITEST_SCRIPT,
  stdio,
  useShell,
  warn: msg => logger.warn(msg),
})

export function runWorkspaceTests(): number {
  // `pnpm -r run` (recursive run, not the banned `pnpm exec`) invokes each
  // package's own test script, so every package runs under its configured env
  // wrapper / vitest config. `--if-present` skips packages lacking the script
  // (without it, ZERO matches is a hard `ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT`, not
  // the intended skip). Repos split unit from integration under `test:unit`;
  // most define only `test`. Try `test:unit`, then `test`, and FAIL LOUD if
  // neither script exists in any package — a delegated workspace that runs zero
  // tests is a silent green that proves nothing, worse than an error.
  for (const script of ['test:unit', 'test']) {
    // `verify-deps-before-run=false` for the same reason the commit gate's own
    // wrapper sets it (.git-hooks/_shared/run-step.sh): without it pnpm checks
    // dependency freshness first, decides the workspace is stale, and runs the
    // root `prepare` — which reconciles all 978 projects. Under the
    // pre-commit step budget that install is KILLED mid-flight, leaving
    // node_modules empty, and the commit-msg hook then cannot resolve
    // @fleet/lib-stable. Every commit staging a source file failed
    // that way. The delegated tests are the job here; dependency freshness
    // belongs to the install and CI gates.
    //
    // Not `--ignore-scripts`: that would skip the packages' own test scripts,
    // which are the point of this spawn.
    const probe = spawnSync(
      'pnpm',
      [
        '--config.verify-deps-before-run=false',
        '-r',
        '--workspace-concurrency=1',
        'run',
        '--if-present',
        script,
      ],
      { shell: useShell, stdio },
    )
    if (probe.status !== 0) {
      log('Tests failed')
      return 1
    }
    if (workspaceHasScript(script)) {
      log(`All tests passed (workspace per-package \`${script}\`)`)
      return 0
    }
  }
  log(
    'Tests failed: no workspace package defines a `test:unit` or `test` script — the delegated test path would run nothing. Add a `test` script to the package(s) under test.',
  )
  return 1
}

// True when at least one workspace package declares the given npm script.
// `pnpm -r run --if-present <s>` exits 0 even when zero packages match, so a
// green exit alone can't tell "all passed" from "nothing ran"; this scans the
// package manifests to disambiguate. Globs the manifests directly rather than
// parsing `pnpm -r list --json` (whose stdout the Keel Firewall wrapper
// prefixes with a banner, breaking JSON.parse and silently defeating the scan).
export function workspaceHasScript(script: string): boolean {
  const manifests = globSync(['**/package.json'], {
    cwd: repoRoot,
    absolute: true,
    ignore: ['**/node_modules/**'],
  })
  for (let i = 0, { length } = manifests; i < length; i += 1) {
    try {
      const manifest = JSON.parse(readFileSync(manifests[i]!, 'utf8')) as {
        scripts?: Record<string, unknown> | undefined
      }
      if (manifest.scripts && script in manifest.scripts) {
        return true
      }
    } catch {
      // Unreadable / non-JSON manifest — skip it.
    }
  }
  return false
}

// A workspace with no root vitest config keeps its config + env wrappers (e.g.
// INLINED_* injection) per package. Root-level `vitest run` / `vitest related`
// / `vitest --changed` all bypass those wrappers, so any scoped run there fails
// or hangs. In that layout every scope delegates to per-package `test:unit`;
// the per-file related/changed filtering vitest would do at the root is the
// optimization that breaks, and a per-package full run is the safe trade.
export function isDelegatedWorkspace(): boolean {
  return shouldDelegateWorkspace(mode, {
    rootVitestConfigExists: existsSync(ROOT_VITEST_CONFIG),
    workspaceManifestExists: existsSync(ROOT_WORKSPACE_MANIFEST),
  })
}

// Filesystem-only test-file count, no vitest subprocess, matching the SAME
// `**/`-anchored shape as the root vitest config's `include`. Lets `runAll()`
// fail loud BEFORE spawning vitest, rather than trusting vitest's own
// `passWithNoTests: true` to silently report "0 tests, all passed" — the
// zero-package delegation failure mode `runWorkspaceTests()` already guards
// for the no-root-config layout, extended to the root-config-present one.
// Counts co-located `src/**` specs too, keel-webext's layout, so a repo
// whose config includes them isn't misread as test-less.
export function totalTestFileCount(
  options: { rootPath?: string | undefined } = {},
): number {
  const { rootPath = repoRoot } = options
  const include = [
    `**/src/**/*.test.${TEST_EXTENSIONS}`,
    `**/test/**/*.test.${TEST_EXTENSIONS}`,
  ]
  return globSync(include, {
    cwd: rootPath,
    absolute: false,
    ignore: resolveGeneratedTestExcludes({
      repoRoot: rootPath,
      include,
      exclude: [
        '**/node_modules/**',
        '**/.claude/**',
        ...GENERATED_GLOBS,
        '.git-hooks/**',
        '.config/vowen/oxlint-plugin/**',
        'scripts/**/test/**',
        'template/**',
      ],
    }),
  }).length
}

function runAll(shard?: string | undefined): number {
  if (isDelegatedWorkspace()) {
    return runWorkspaceTests()
  }
  // A root-config-present monorepo (`packages:` in pnpm-workspace.yaml) that
  // discovers zero test files anywhere is always a misconfiguration — never a
  // legitimate "no tests yet" state, since establishing a `packages:` split
  // implies the repo is past scaffolding. A single-package repo keeps the
  // documented scaffolding-only allowance (vitest's own `passWithNoTests`).
  if (existsSync(ROOT_WORKSPACE_MANIFEST) && totalTestFileCount() === 0) {
    log(
      [
        'Tests failed: this is a monorepo workspace (pnpm-workspace.yaml declares `packages:`), but zero test files resolve under any `test/` or `src/` tree.',
        `Where: ${ROOT_VITEST_CONFIG} \`include\` (\`**/{test,src}/**/*.test.{...}\`) against ${repoRoot}.`,
        'Saw: 0 matching test files; wanted: at least 1 — a full-suite run over a monorepo that discovers nothing proves nothing and would silently mask every package losing its tests.',
        'Fix: confirm each package under packages/*/test/ still ships its test files, and that no exclude glob (GENERATED_GLOBS, template/**, …) newly swallows them.',
      ].join('\n'),
    )
    return 1
  }
  return runVitest(
    ['run', ...(shard ? ['--shard', shard] : [])],
    shard ? `all (shard ${shard})` : 'all',
  )
}

async function runBunTests(files: readonly string[]): Promise<number> {
  if (files.length === 0) {
    return 0
  }
  if (vitestPassthroughArgs.length > 0) {
    logger.error(
      'Vitest diagnostic options cannot be applied to the Bun test lane. Run without --reporter, --outputFile, --maxWorkers, --execArgv, or --sequence options.',
    )
    return 1
  }
  const budgetMs = capacitySession.budget(coverBudgetMs()).effectiveMs
  const result = await runConfiguredBunTests(
    files,
    repoRoot,
    budgetMs,
    stdio,
    useShell ? 'shell' : 'direct',
  )
  if (!result.available) {
    logger.error(
      `Bun test lane unavailable: ${result.error ?? 'Bun unavailable.'}`,
    )
  } else {
    if (result.error) {
      logger.error(result.error)
    }
    if (result.stderr) {
      logger.error(result.stderr)
    }
  }
  if (result.status !== 0) {
    logger.error(`Bun tests failed or exceeded their ${budgetMs}ms budget.`)
  }
  return result.status
}

let bunTestFilesCache: string[] | undefined

function configuredBunTests(): string[] {
  if (bunTestFilesCache !== undefined) {
    return bunTestFilesCache
  }
  bunTestFilesCache = resolveBunTestFiles(
    readBunTestFiles(repoRoot),
    repoRoot,
    file => existsSync(file) && statSync(file).isFile(),
  )
  return bunTestFilesCache
}

async function runVitestAndBun(
  vitestRun: () => number,
  bunFiles: readonly string[],
): Promise<number> {
  const vitestResult = vitestRun()
  const bunResult = await runBunTests(bunFiles)
  return vitestResult === 0 && bunResult === 0 ? 0 : 1
}

// --passWithNoTests: a scoped run where the changed files don't resolve
// to any test file should succeed rather than error with "No test files
// found". Keeps pre-commit hooks passing when an edit touches only
// non-testable code.
function runChanged(): number {
  return runVitest(['run', '--changed', '--passWithNoTests'], 'changed')
}

/**
 * CI scope: test what the diff can reach, and prove what it decided.
 *
 * Every line this prints is the receipt. A narrowed run states the file count
 * it narrowed to and a skipped run states why, so a green CI line can never
 * mean "ran nothing without saying so" — the failure this whole path exists to
 * avoid, and the one `ci-fix.yml` hard-codes `--all` to sidestep.
 */
async function runCi(shard: string | undefined): Promise<number> {
  const baseRef = resolveCiBaseRef()
  // `...` (three dots) is deliberate: diff against the merge base of the two,
  // not the tip of the target branch, so unrelated commits landing on the
  // target while a PR is open do not widen this PR's scope.
  const range = baseRef ? `${baseRef}...HEAD` : ''
  const rawFiles = range
    ? gitText(['diff', '--name-only', '--diff-filter=ACMR', range])
    : undefined
  const diffFailed = Boolean(range) && rawFiles === undefined
  const changedFiles = (rawFiles ?? '')
    .split(/\r?\n/)
    .map(f => f.trim())
    .filter(f => f.length > 0 && !isGeneratedTestPath(f, repoRoot))
  // -U0: no context lines, so the comment check only ever sees lines the diff
  // actually changed. With context it would read untouched neighbours and call
  // a real code change comment-only.
  const diffText = range ? (gitText(['diff', '-U0', range]) ?? '') : ''

  const decision = decideCiScope(baseRef, changedFiles, {
    diffFailed,
    diffText,
  })
  log(`CI scope: ${decision.mode} — ${decision.reason}`)

  if (decision.mode === 'all') {
    const bunFiles = shardBunTestFiles(
      selectBunTestsForFullSuite(configuredBunTests(), [], repoRoot),
      shard,
    )
    return runVitestAndBun(() => runAll(shard), bunFiles)
  }
  // A narrowed or skipped decision is whole-suite work that does not divide.
  // Running it on every shard would repeat it N times; letting the other shards
  // pass silently would be a green matrix that tested nothing. They exit 0 and
  // say which shard owns the run.
  if (shard && !shard.startsWith('1/')) {
    log(`Shard ${shard}: Vitest narrowed scope runs on shard 1.`)
    return runBunTests(
      shardBunTestFiles(
        bunTestFilesForCi(configuredBunTests(), decision.files, repoRoot),
        shard,
      ),
    )
  }
  if (decision.mode === 'skip') {
    return 0
  }
  log(`Running tests related to ${decision.files.length} changed file(s).`)
  // --passWithNoTests: a changed source file with no test of its own resolves
  // to an empty set, and that is a legitimate pass rather than an error. The
  // count logged above is what makes it auditable — `scripts-have-unit-tests`
  // is the gate for whether a file SHOULD have had one.
  const bunFiles = shardBunTestFiles(
    bunTestFilesForCi(configuredBunTests(), decision.files, repoRoot),
    shard,
  )
  return runVitestAndBun(
    () =>
      runVitest(
        ['run', 'related', ...decision.files, '--passWithNoTests'],
        `related (${decision.files.length} file(s))`,
      ),
    bunFiles,
  )
}

function runStaged(files: string[]): number {
  // NARROW staged lane: run the staged test files + each staged source file's
  // mirror tests via the MIRROR resolver, never vitest related. `vitest run
  // <files>` runs exactly the resolved test files (no watch).
  //
  // `--no-file-parallelism` forces a single worker for the staged run only —
  // the root config's local default is a 16-thread pool, which is both the
  // worker-pool-deadlock surface (a hung worker the parent waits on forever,
  // seen as workers frozen at 0% CPU holding .git/index.lock) and a CPU bomb
  // when several Claude sessions share one checkout. CI and `--all` keep full
  // parallelism; the staged set is small, so one worker is fine.
  const bunFiles = new Set(configuredBunTests())
  const testFiles = buildStagedTestFiles(
    files,
    getUntrackedFiles(),
    sourcePath => findMirrorTests(sourcePath, repoRoot),
  ).filter(
    file =>
      !bunFiles.has(
        path
          .relative(repoRoot, path.resolve(repoRoot, file))
          .split(path.sep)
          .join('/'),
      ),
  )
  if (testFiles.length === 0) {
    log('No staged test files or mirror tests; skipping the staged test run.')
    return 0
  }
  return runVitest(
    [
      'run',
      ...testFiles,
      '--passWithNoTests',
      '--no-file-parallelism',
      // Sequential suites still need fresh module state. Otherwise a cached
      // dependency can retain another suite's mock or its real side effects.
      '--isolate',
    ],
    `staged (${testFiles.length} test file(s))`,
  )
}

async function runFiles(files: string[]): Promise<number> {
  // `vitest run <files…>` executes exactly the named test files, no watch,
  // the fast path for "test this one file". --passWithNoTests keeps a path
  // that resolves to no test file from erroring: a source path is a legal
  // filter that matches nothing, so the run stays green and only warns.
  //
  // A named path that IS a test file on disk is the exception. Nothing about a
  // filter can explain zero collected files there, so the runner FAILS instead
  // of warning — that shape is a spec the config excludes, dark in every scope
  // rather than absent from this one. Measured: two hook specs sat under
  // .claude/hooks/**/test/, which the vitest exclude skips, so 13 cases never
  // ran and naming the file printed a warning beside exit 0.
  // A named path that looks like a spec but is absent is a TYPO, and it was
  // being dropped here and falling through to warn-and-pass. Fail loudly
  // instead: a scope that silently covers less than asked is worse than none.
  const missingTestFiles = files.filter(
    file => isTestFile(file) && !existsSync(file),
  )
  if (missingTestFiles.length > 0) {
    logger.error(missingTestFilesNotice(missingTestFiles))
    return 1
  }
  const configured = configuredBunTests()
  const bunFiles = selectBunTestFiles(configured, files, repoRoot)
  const namedTestFiles = files.filter(
    file =>
      isTestFile(file) &&
      existsSync(file) &&
      !bunFiles.includes(
        path
          .relative(repoRoot, path.resolve(repoRoot, file))
          .split(path.sep)
          .join('/'),
      ),
  )
  const vitestFiles = files.filter(
    file =>
      !bunFiles.includes(
        path
          .relative(repoRoot, path.resolve(repoRoot, file))
          .split(path.sep)
          .join('/'),
      ),
  )
  return runVitestAndBun(
    () =>
      vitestFiles.length === 0
        ? 0
        : runVitest(
            ['run', ...vitestFiles, '--passWithNoTests'],
            `files (${vitestFiles.length})`,
            { namedTestFiles },
          ),
    bunFiles,
  )
}

/**
 * The speed lane this invocation runs, or undefined when it runs every lane.
 *
 * `--lane` wins outright. Bare `pnpm test` — no scope flag, no explicit files
 * — defaults to `fast` for a quick local loop. `--all` / `--staged` /
 * `--changed` and explicit files deliberately run EVERY lane, so editing a
 * slow-lane test still runs it.
 */
function resolveTestLane(config: {
  readonly hasExplicitFiles: boolean
  readonly hasScopeFlag: boolean
  readonly laneFlag: string | undefined
}): string | undefined {
  const {
    hasExplicitFiles,
    hasScopeFlag,
    laneFlag: requestedLane,
  } = {
    __proto__: null,
    ...config,
  } as typeof config
  if (requestedLane !== undefined) {
    return requestedLane
  }
  return !hasScopeFlag && !hasExplicitFiles ? 'fast' : undefined
}

/**
 * The scope lanes that resolve their own file list: staged and changed. Reached
 * only after the flag lanes (`--ci`, an explicit lane, explicit files, `--all`)
 * have all declined. Returns the process exit code.
 */
async function runScopedLane(): Promise<number> {
  // Drop generated/vendored paths, build output, vendored trees, before they
  // reach the staged resolver: transforming a tracked multi-MB generated blob
  // (e.g. a base64-embedded wasm) to build the module graph can hang the
  // pre-commit run. They're excluded from discovery anyway (vitest config
  // `exclude`, same source), so a change to one has no owned test to re-run.
  // See constants/generated-globs.mts.
  const files = (
    mode === 'staged' ? getStagedFiles() : getModifiedFiles()
  ).filter(f => !isGeneratedTestPath(f, repoRoot))

  if (files.length === 0) {
    log(
      `No ${mode} source files (generated/vendored excluded); skipping tests.`,
    )
    return 0
  }

  // No-root-config workspace: root-level scoped vitest bypasses per-package
  // env wrappers, so delegate every scope to per-package test:unit.
  if (isDelegatedWorkspace()) {
    const vitestResult = runWorkspaceTests()
    const bunResult = await runBunTests(configuredBunTests())
    return vitestResult === 0 && bunResult === 0 ? 0 : 1
  }

  // `--staged` (pre-commit) NEVER escalates to the full suite: it is a fast,
  // bounded, non-blocking reminder, and escalating just burns the 60s budget
  // running a truncated full suite that proves nothing. Config-derived
  // discovery changes are validated by the full suite at pre-push + CI (the
  // real gates), not in the commit hook. Only the local-dev `changed` scope
  // escalates, where a thorough local run is worth the wait.
  if (mode !== 'staged' && shouldEscalate(files)) {
    log('Config files changed; escalating to full test suite.')
    const vitestResult = runAll()
    const bunResult = await runBunTests(configuredBunTests())
    return vitestResult === 0 && bunResult === 0 ? 0 : 1
  }

  if (mode === 'staged') {
    const configured = configuredBunTests()
    const bunFiles = selectBunTestFiles(configured, files, repoRoot)
    const vitestResult = runStaged(files)
    const bunResult = await runBunTests(bunFiles)
    return vitestResult === 0 && bunResult === 0 ? 0 : 1
  }

  // Working-tree changed → vitest's native --changed (it re-detects the
  // file list via git itself, including uncommitted edits).
  const configured = configuredBunTests()
  const bunFiles = selectBunTestFiles(configured, files, repoRoot)
  const vitestResult = runChanged()
  const bunResult = await runBunTests(bunFiles)
  return vitestResult === 0 && bunResult === 0 ? 0 : 1
}

function validateShardArgs(
  parsedArgs: ParsedTestRunnerArgs,
  scope: string,
): string | undefined {
  if (parsedArgs.shard && parsedArgs.files.length > 0) {
    return 'Test sharding cannot be combined with explicit file paths. Run without the named files or without --shard.'
  }
  if (parsedArgs.shard && scope !== 'all') {
    return (
      'Test sharding requires full-suite scope.\n' +
      'Where: scripts/vowen/test.mts CLI scope resolution.\n' +
      `Saw: --shard=${parsedArgs.shard} with ${scope} scope; wanted --all.\n` +
      `Fix: run pnpm test --all --shard=${parsedArgs.shard}.`
    )
  }
  return undefined
}

async function main(): Promise<void> {
  // Re-exec under the pinned node when a stale PATH node (e.g. a Homebrew node
  // in a non-interactive shell that never sourced fnm) is below the hook floor,
  // so the vitest + hooks this spawns run on the keel runtime.
  ensurePinnedNode()

  let parsedArgs: ParsedTestRunnerArgs
  try {
    parsedArgs = parseTestRunnerArgs(args)
    vitestPassthroughArgs.splice(
      0,
      vitestPassthroughArgs.length,
      ...parsedArgs.passthroughArgs,
    )
  } catch (e) {
    logger.error(errorMessage(e))
    process.exitCode = 1
    return
  }
  try {
    configuredBunTests()
  } catch (e) {
    logger.error(errorMessage(e))
    process.exitCode = 1
    return
  }
  const argumentError = validateShardArgs(parsedArgs, mode)
  if (argumentError) {
    logger.error(argumentError)
    process.exitCode = 1
    return
  }

  // A concurrent vitest run during a live coverage run cleans the shared
  // coverage/.tmp and ENOENTs the outer run's v8 reports (two live
  // incidents on 2026-07-11 killed 15-minute cover runs at the merge
  // step). cover/run.mts registers an active-run marker; refuse to start
  // while one is live instead of corrupting it.
  if (
    !hasHeavyJobAdmission() &&
    !args.includes('--force-during-active-run') &&
    hasLivePeerActiveRun()
  ) {
    // The staged pre-commit lane is non-blocking by design (its timeout
    // path already skips) — a hard refusal here would freeze ALL commits
    // for the length of any cover run. Skip like the timeout path; the
    // merge gate runs the full suite.
    if (mode === 'staged') {
      logger.log(
        'A long keel run (coverage/build) is live — skipping the staged test lane (non-blocking; the merge gate runs the full suite).',
      )
      return
    }
    logger.error(
      'A long keel run (coverage/build) is live — refusing to start vitest.\n' +
        '  Where: scripts/vowen/test.mts startup gate\n' +
        '  Saw vs wanted: a live active-run marker in ~/.claude/hooks/stale-process-sweeper/active-runs/; wanted none\n' +
        '  Fix: wait for the run to finish (or stop it), then re-run. Deliberate override: --force-during-active-run.',
    )
    process.exitCode = 1
    return
  }
  // Ahead of lane routing, which treats an invocation with no recognized scope
  // flag as a bare `pnpm test` and returns after running the fast lane — so a
  // `--ci` check placed further down is never reached. Kept out of the shared
  // scope resolver on purpose: lint.mts and check.mts consume that type, and
  // `--ci` is a test-runner concept.
  await capacitySession.refresh()
  if (process.argv.includes('--ci')) {
    process.exitCode = await runCi(parsedArgs.shard)
    return
  }

  // Lane routing (a SPEED category, orthogonal to scope). The lane reaches the
  // vitest config via KEEL_LANE, which shapes the config's include/exclude.
  const effectiveLane = resolveTestLane({
    hasExplicitFiles: parsedArgs.files.length > 0,
    hasScopeFlag: args.some(a => isScopeFlag(a)),
    laneFlag,
  })
  if (effectiveLane) {
    process.env['KEEL_LANE'] = effectiveLane
    process.exitCode = await runVitestAndBun(
      () => runVitest(['run'], `lane:${effectiveLane}`),
      selectBunTestFiles(configuredBunTests(), parsedArgs.files, repoRoot),
    )
    return
  }

  // Explicit positional file paths take the fast file-scoped path. The parser
  // removes scope/runner flags and consumes the separate `--shard 1/4` value.
  const explicitFiles = parsedArgs.files
  if (explicitFiles.length > 0) {
    process.exitCode = await runFiles(explicitFiles)
    return
  }

  if (mode === 'all') {
    const configured = configuredBunTests()
    const bunFiles = shardBunTestFiles(
      selectBunTestsForFullSuite(configured, [], repoRoot),
      parsedArgs.shard,
    )
    process.exitCode = await runVitestAndBun(
      () => runAll(parsedArgs.shard),
      bunFiles,
    )
    return
  }

  const code = await runScopedLane()
  if (code !== 0) {
    process.exitCode = code
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the vitest suite scoped to changed, staged, or all files via pnpm test',
  heavyJob: 'test',
  help: `Usage: pnpm test [files...] [flags]

  (no flags)             local-dev scope: vitest --changed vs HEAD
  --staged               pre-commit scope: staged tests + mirror tests only
  --all                  full suite; --shard=<index>/<count> partitions it
  --ci                   diff-scoped CI run; escalates to the full suite when
                         the diff is unknown, skips when nothing testable changed
  --lane fast|mid|slow   speed lane (default: fast)
  --quiet                suppress progress output
  --reporter <name>      select a reporter (repeatable; omitted uses auto selection)
  --outputFile <path>    write supported reporter output to this path
  --maxWorkers <count>  set a positive worker count without changing lane budgets
  --execArgv <flag>      pass --cpu-prof or --cpu-prof-dir=<path> (repeatable)
  --sequence.shuffle[=true|false]  shuffle test execution
  --sequence.seed <integer>       set the shuffle seed
  [files...]             run the named test files directly

  KEEL_DEBUG=1 DEBUG=keel:test enables scope and capacity details.`,
  json: 'result',
}

// Entrypoint-guarded so importing this module (e.g. a unit test of
// buildRelatedArgs) doesn't kick off a vitest run.
if (isMainModule(import.meta.url)) {
  runMain(() => {
    assertWorkspaceDependenciesInstalled(repoRoot)
    return main()
  }, SCRIPT_META)
}
