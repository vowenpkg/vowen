import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { workflowNameDiagnostics } from './workflow-names.mts'
import {
  sharedKeelOxlintrcJsonPath,
  sharedRepoOxlintrcJsonPath,
} from '../paths/util.mts'
/**
 * @file The oxlint + oxfmt + markdownlint + plugin-load runner functions behind
 *   the keel lint runner (scripts/vowen/lint.mts). Extracted to keep lint.mts
 *   under the file-size cap. `createLintRunners(context)` closes the runners
 *   over the CLI-derived context (fix / quiet / stdio / useShell / log) and
 *   returns `runAll` (whole-workspace) + `runFiles` (a scoped, already-filtered
 *   file set). Both keep oxfmt BEFORE oxlint — the formatter owns final line
 *   wrapping, so a line-counting oxlint rule (e.g.
 *   keel/max-comment-block-lines) must see already-formatted text, not text
 *   the formatter is about to rewrite. See
 *   docs/vowen/agents.md/format-before-lint.md for the measured incident this
 *   fixes. Type-aware linting (--type-aware, via the built-in tsrs-lint backend)
 *   runs on the whole-tree gate only — the pre-commit budget and template/
 *   (no tsconfig project) keep runFiles/runDogfood non-type-aware.
 */

// prefer-async-spawn: sync-required — the lint runner is a top-level CLI whose
// entire flow is sync, sequential gates, exit-code aggregation.
import { spawnSync as spawnChildSync } from '@fleet/lib-stable/process/spawn/child'
import type { SpawnSyncOptions } from 'node:child_process'
import { withAuthoredBuildExceptions } from '../constants/generated-globs.mts'

import { existsSync, readFileSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import process from 'node:process'
import { isAgent } from '@fleet/lib-stable/env/agents'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import {
  cascadeMirrorOxfmtExcludeArgs,
  cascadeMirrorOxlintIgnoreArgs,
} from '../fs/cascade-mirror-scope.mts'
import { buildOxfmtArgs, NEVER_GATED_SEGMENTS } from './format-scope.mts'
import { nodeModulesBinPath } from '../paths.mts'
import {
  isTemplatePayloadPath,
  templatePayloadIgnoreArgs,
  templatePayloadLintPaths,
  toIgnorePatternArgs,
} from '../pack/template-payload-scope.mts'

const logger = getDefaultLogger()

// oxlint runs several times per lint (a fix→verify loop, the template-payload
// leg, the dogfood leg), so the binary is resolved once. Every spawn in this
// file targets a `node_modules/.bin` shim rather than `pnpm exec <tool>`: the
// exec wrapper costs the package manager's startup plus a Keel Firewall
// interception on each call, which is most of the pre-commit budget for a
// staged scope whose real work is milliseconds.
const OXLINT_BIN = nodeModulesBinPath('oxlint')

// oxlint's default report is a pretty-printed code frame per diagnostic —
// expensive to read back through an agent's context window. `unix` is one
// line per diagnostic (path:line:col: message), same information, a fraction
// of the tokens. Only switches when `isAgent()` (std-env: CLAUDECODE/CURSOR_/
// …) is true, so a human running the same command locally still gets the
// readable default — mirrors the reporter selection vitest already applies
// via the same std-env signal (see .config/repo/vitest.config.mts).
const OXLINT_REPORT_ARGS = isAgent() ? ['--format', 'unix'] : []

// Max oxfmt format→check passes before declaring oscillation. oxfmt is
// non-idempotent on some content (comment / backtick / arrow reflow), so a
// single --fix pass can leave a residual the later --check RED's on.
const FORMAT_MAX_PASSES = 3

// Max oxlint --fix→verify passes before giving up. oxlint applies only
// non-overlapping fixes per pass, so adjacent/nested rewrites (e.g. the
// prefer-cached-for-loop rule on nested loops) need another pass — a single
// --fix leaves a residual a member's `fix --all` can't clear, stranding the
// full-tree gate RED. Same shape as FORMAT_MAX_PASSES above.
const OXLINT_MAX_PASSES = 4

// Hard cap so a hung markdownlint run fails loud instead of hanging the
// aggregate lint forever (whole-tree runs in the largest keel repos finish in
// seconds; a multi-minute run is a defect, not a big repo).
const MARKDOWN_TIMEOUT_MS = 300_000

// Keel-self dogfood path: `template/` ONLY — the canonical SOURCE of
// every keel-canonical file (`template/.claude/hooks/`, `template/.config/
// keel/oxlint-plugin/`, `template/scripts/vowen/`, …) that ships byte-identical
// to every keel repo via the commit-cascade cascade. `template/**` is in the
// canonical ignorePatterns, downstream repos consume it as opaque tooling, so
// it's passed explicitly + re-included by the dogfood config so oxlint walks it
// with the full keel/* rule set. The keel must lint here, BEFORE the
// code propagates — downstream repos can't fix drift in a cascaded file.
//
// The LIVE cascaded copies in their NON-template locations (`<root>/.config/
// keel/oxlint-plugin/`, `<root>/.claude/`, `<root>/scripts/vowen/`, …) are NOT
// dogfood-linted: they're byte-identical mirrors of `template/`, fixing-at-
// source (template) + cascade is the flow, and linting a mirror double-flags
// every issue. (Keep in lock-step with DOGFOOD_PATHS in
// scripts/repo/check/dogfood-lint-has-no-new-violations.mts.)
const DOGFOOD_LINT_PATHS = ['template']

// The dogfood oxlint config is keel-only — it re-includes `template/`
// the keel source, a path that exists only in the keel — so it lives
// in `.config/repo/`, never the cascaded `.config/vowen/` tier. Generated +
// gitignored: runDogfood regenerates it via the keel generator below.
// In member repos the generator is absent and the dogfood pass is skipped.
export const DOGFOOD_CONFIG = '.config/repo/oxlintrc.dogfood.json'
const DOGFOOD_CONFIG_GENERATOR = 'scripts/repo/gen/dogfood-oxlint-config.mts'

/**
 * The CLI-derived context the runners close over. Built once in lint.mts from
 * the parsed argv and handed to `createLintRunners`.
 */
export interface LintRunnerContext {
  /**
   * `--fix` — auto-fix issues, loop to a fixpoint, vs a single verify pass.
   */
  fix: boolean
  /**
   * `--quiet`/`--silent` — suppress progress output, pipe child stdio.
   */
  quiet: boolean
  /**
   * Child-process stdio mode derived from `quiet`.
   */
  stdio: SpawnSyncOptions['stdio']
  /**
   * True on Windows, where a `node_modules/.bin` entry is a `.cmd` shim
   * spawnSync can't exec directly, so the child runs through a shell wrapper.
   */
  useShell: boolean
  /**
   * Progress logger honoring `--quiet`, no-op when quiet.
   */
  log: (message: string) => void
}

export interface LintRunners {
  /**
   * Lint + format the whole workspace (+ dogfood + markdown gates). 0 on pass.
   */
  runAll: () => number
  runFiles: (
    files: string[],
    options?:
      | {
          nameFiles?: readonly string[] | undefined
          formatFiles?: readonly string[] | undefined
          markdownFiles?: readonly string[] | undefined
        }
      | undefined,
  ) => number
}

// oxlint config picker. Prefers the composable `oxlint.config.mts` factory
// (a repo's `.config/repo/oxlint.config.mts` imports the keel factory and
// augments it in JS — see `.config/vowen/oxlint.config.mts`). oxlint's own
// `extends` can't compose keel + repo cleanly (it drops plugins/categories/
// ignorePatterns and mis-roots relative globs), so the keel uses a JS factory
// instead. Falls back to `oxlintrc.json` for repos that haven't adopted the
// factory yet. Order at each tier: repo `.mts` → keel `.mts` → repo `.json`
// → keel `.json`.
/**
 * The operator-facing hint for oxlint output, or undefined when the output is
 * ordinary rule violations.
 *
 * An activation naming a rule the plugin does not carry makes oxlint reject the
 * WHOLE config, so the repo cannot lint at all — and `Rule 'x' not found in
 * plugin 'socket'` reads like a missing rule to go write. It is drift: the
 * member's cascaded plugin is behind the activations its config carries, and a
 * cascade already detects and repairs it. Measured on keel-lib, where three
 * such rules put every push behind `--no-verify` while the repair was one
 * command away. Pure.
 */
export function absentRuleActivationHint(
  oxlintOutput: string,
): string | undefined {
  if (!oxlintOutput.includes("not found in plugin 'socket'")) {
    return undefined
  }
  return (
    'oxlint refused the CONFIG, not your code: an activation names a rule ' +
    "this repo's cascaded plugin does not carry.\n" +
    'Fix: run the keel cascade against this repo — ' +
    '`node scripts/repo/commit-cascade/run.mts --target <repo> --fix`.'
  )
}

export function pickOxlintConfig(): string {
  const candidates = [
    path.join('.config', 'repo', 'oxlint.config.mts'),
    path.join('.config', 'keel', 'oxlint.config.mts'),
    sharedRepoOxlintrcJsonPath('.config'),
    sharedKeelOxlintrcJsonPath('.config'),
  ]
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    if (existsSync(candidates[i]!)) {
      return candidates[i]!
    }
  }
  return sharedKeelOxlintrcJsonPath('.config')
}

// The JSON that holds the canonical `ignorePatterns` for a picked oxlint config.
// A `.json` config IS the source. A `.mts` factory (oxlint.config.mts) is built
// from a sibling `oxlintrc.json` (see the factory's `import base from
// './oxlintrc.json'`); a repo-tier factory falls back to the keel base it
// imports (`.config/vowen/oxlintrc.json`), which every factory ultimately wraps.
function ignorePatternSource(configPath: string): string | undefined {
  if (configPath.endsWith('.json')) {
    return existsSync(configPath) ? configPath : undefined
  }
  const sibling = path.join(path.dirname(configPath), 'oxlintrc.json')
  if (existsSync(sibling)) {
    return sibling
  }
  const keelBase = sharedKeelOxlintrcJsonPath('.config')
  return existsSync(keelBase) ? keelBase : undefined
}

// oxlint 1.75 roots a config's `ignorePatterns` at the DIRECTORY CONTAINING THE
// CONFIG (e.g. `.config/vowen/`) and refuses to match files outside it, so the
// keel configs — which live under `.config/` but must ignore repo-root paths
// like `scripts/vowen/**` and `.claude/**` — silently lint every "ignored" file
// (1.73 rooted patterns at the project root). CLI `--ignore-pattern` flags stay
// rooted at the cwd, repo root, so re-emit the config's ignorePatterns as CLI
// args to restore the intended scope. The config's canonical `oxlintrc.json`
// stays the single source of truth (a `.mts` factory wraps it); the
// `#…`-prefixed keel-canonical markers are gitignore comments and are dropped.
export function oxlintIgnoreArgs(configPath: string): string[] {
  const source = ignorePatternSource(configPath)
  if (source === undefined) {
    return []
  }
  let patterns: unknown
  try {
    const parsed: unknown = JSON.parse(readFileSync(source, 'utf8'))
    patterns = isPlainObject(parsed) ? parsed['ignorePatterns'] : undefined
  } catch {
    return []
  }
  if (!Array.isArray(patterns)) {
    return []
  }
  // The pattern→args re-emission (with `/**` recursion twins) lives in
  // template-payload-scope.mts and is shared with the payload pass's floor.
  // The never-gated segment globs ride along so whole-workspace oxlint
  // enumeration honors the same generated/vendored floor the scoped
  // file-set path applies via `isNeverGated` — without them, `--all` linted
  // re-tracked build payloads (packages/npm/*/package/build) that every
  // other scope skipped.
  const segmentGlobs = [...NEVER_GATED_SEGMENTS].map(
    segment => `**/${segment}/**`,
  )
  const merged = [
    ...new Set([
      ...patterns.filter(pattern => typeof pattern === 'string'),
      ...segmentGlobs,
    ]),
  ]
  return toIgnorePatternArgs(withAuthoredBuildExceptions(merged))
}

function reportSilentLintFailure(
  executable: Parameters<typeof spawnChildSync>[0],
  args: Parameters<typeof spawnChildSync>[1],
  result: ReturnType<typeof spawnChildSync>,
): void {
  const command = [String(executable), ...(args ?? [])].join(' ')
  logger.error(
    `Lint subprocess failed silently: ${command}. ` +
      `Saw: status ${result.status ?? 'none'}, signal ${result.signal ?? 'none'}, ` +
      `spawn error ${result.error?.message ?? 'none'}; wanted: status 0. ` +
      'Fix: run `pnpm lint --all --verbose` to expose tool diagnostics.',
  )
}

function lintOutputText(output: string | Buffer): string {
  return Buffer.isBuffer(output) ? output.toString() : output
}

function forwardQuietLintResult(
  executable: Parameters<typeof spawnChildSync>[0],
  args: Parameters<typeof spawnChildSync>[1],
  result: ReturnType<typeof spawnChildSync>,
): void {
  const hasStderr = Boolean(result.stderr?.length)
  const hasStdout = Boolean(result.stdout?.length)
  if (hasStderr) {
    logger.error(lintOutputText(result.stderr!).replace(/\r?\n$/u, ''))
  }
  if (hasStdout && (result.status !== 0 || executable === OXLINT_BIN)) {
    logger.write(lintOutputText(result.stdout!))
  }
  if (result.error) {
    logger.error(result.error)
  }
  if (result.status !== 0 && !hasStderr && !hasStdout) {
    reportSilentLintFailure(executable, args, result)
  }
}

/**
 * Build `runAll` + `runFiles`, closed over the CLI-derived `context`.
 */
export function createLintRunners(context: LintRunnerContext): LintRunners {
  const { fix, log, quiet, stdio, useShell } = context

  // Quiet suppresses routine output, never diagnostics. Unix oxlint output
  // contains warnings even when the child succeeds, so preserve that stream.
  function spawnSync(...args: Parameters<typeof spawnChildSync>) {
    if (args[0] === OXLINT_BIN && args[1]?.includes('--type-aware')) {
      const options = args[2] ?? {}
      args[2] = {
        ...options,
        env: {
          ...process.env,
          ...options.env,
          OXLINT_TSGOLINT_PATH:
            getEnvValue('OXLINT_TSGOLINT_PATH') ??
            nodeModulesBinPath('tsrs-lint'),
          TSRS_FAST: getEnvValue('TSRS_FAST') ?? '1',
        },
      }
    }
    const result = spawnChildSync(...args)
    if (quiet && args[2]?.stdio === 'pipe') {
      forwardQuietLintResult(args[0], args[1], result)
    }
    return result
  }

  // Mutation guard for the live cascade-mirror payloads — scripts/vowen/**,
  // .git-hooks/**, bootstrap/**, the .claude/*/vowen/** tiers, … A fixer must
  // never rewrite them: they are gated at the template SOURCE and a member-side
  // edit is clobbered by the next cascade. Hit live: a `fix --all` wave edited
  // 200+ mirror files in keel-packageurl-js when a repo-tier config shadowed
  // the canonical ignore block, so the bar is re-asserted here on every
  // MUTATING spawn instead of trusting config plumbing. The globs are
  // root-anchored, so the keel's template/base/universal/** sources — which the
  // any-depth canonical globs also match — stay fixable via the dogfood +
  // template-payload passes.
  //
  // Reporting is barred too, not just mutation. A member cannot legally edit a
  // mirror (no-keel-fork-guard blocks the write), so a mirror finding in a
  // member is an instruction nobody can carry out: keel-lib red-lit 12
  // findings in `.config/repo/vitest.*.mts`, byte-identical to the template.
  // Mirror correctness is still enforced, by the cascade's own drift check and
  // by the keel's dogfood + template-payload legs, which gate the SOURCE
  // where a fix can actually land.
  const mirrorOxlintGuardArgs = cascadeMirrorOxlintIgnoreArgs()
  const mirrorOxfmtGuardArgs = cascadeMirrorOxfmtExcludeArgs()

  // Assert the keel/ oxlint plugin actually loaded. A dead plugin (a rule with
  // a missing dep / bad import) makes oxlint silently disable EVERY keel/ rule
  // and still exit 0 — so a green oxlint run is meaningless until the plugin is
  // confirmed loaded. Runs the existing oxlint-plugin-loads check as a sync
  // subprocess (keeps this sync flow sync; reuses the one assertion). No-op +
  // pass when the repo has no plugin. Returns 0 on ok / no-plugin, 1 on a dead
  // or mis-wired plugin. This is what closes the silent-disable window: the
  // pre-push runs lint.mts, not check --all, so without this a dead plugin sails
  // through commit + lint + pre-push.
  function assertPluginLoaded(): number {
    const checkPath = path.join(
      'scripts',
      'keel',
      'check',
      'oxlint-plugin-loads.mts',
    )
    if (!existsSync(checkPath)) {
      return 0
    }
    const res = spawnSync(process.execPath, [checkPath, '--quiet'], { stdio })
    return res.status === 0 ? 0 : 1
  }

  // Markdown lint pass. Operates over the markdownlint-cli2 config at
  // .config/vowen/.markdownlint-cli2.jsonc, which scopes globs + ignores and
  // registers the keel custom `socket-*` rules listed in that config's
  // `customRules` array.
  //
  // Scope: `mdFiles` empty means whole tree, the config's own `globs`. With
  // files it passes them plus `--no-globs`, which drops the config's POSITIVE
  // globs while keeping its rules, `customRules`, and `!` ignore patterns —
  // positional paths are otherwise APPENDED to the config globs, so a scoped
  // invocation without the flag silently lints the whole tree anyway.
  function runMarkdown(mdFiles: readonly string[] = []): number {
    if (!existsSync('.config/vowen/.markdownlint-cli2.jsonc')) {
      log(
        'Skipping markdownlint: .config/vowen/.markdownlint-cli2.jsonc absent.',
      )
      return 0
    }
    const scoped = mdFiles.length > 0
    log(
      scoped
        ? `Running markdownlint-cli2 on ${mdFiles.length} file(s)…`
        : 'Running markdownlint-cli2…',
    )
    const mdArgs = ['--config', '.config/vowen/.markdownlint-cli2.jsonc']
    if (fix) {
      mdArgs.push('--fix')
    }
    mdArgs.push('--no-globs', ...(scoped ? mdFiles : ['**/*.md', '**/*.mdx']))
    for (const segment of NEVER_GATED_SEGMENTS) {
      mdArgs.push(`!**/${segment}/**`)
    }
    const mdRes = spawnSync(nodeModulesBinPath('markdownlint-cli2'), mdArgs, {
      shell: useShell,
      stdio,
      timeout: MARKDOWN_TIMEOUT_MS,
    })
    if (mdRes.signal) {
      logger.error(
        `markdownlint-cli2 timed out after ${MARKDOWN_TIMEOUT_MS / 1000}s ` +
          `(killed with ${mdRes.signal}). ` +
          'Saw: no exit before the cap; wanted: a whole-tree pass in seconds. ' +
          'Fix: bisect with a per-file harness (config globs, custom-rule loading), ' +
          'then repair the canonical config or rule at the template source.',
      )
      return 1
    }
    if (mdRes.status !== 0) {
      return 1
    }
    return 0
  }

  // Format `files`, the whole scoped tree when omitted. In --check mode: one
  // verify pass. In --fix mode: loop format→check to a stable fixpoint (cap
  // FORMAT_MAX_PASSES), so a one-pass non-idempotency residual never reaches the
  // verify gate; fail LOUD on genuine oscillation (a real oxfmt bug, not a
  // silent re-run). Returns 0 on success, 1 on a format error or non-convergence.
  function runOxfmt(files?: readonly string[] | undefined): number {
    const fileArgs = files === undefined ? {} : { files: [...files] }
    if (!fix) {
      const res = spawnSync(
        nodeModulesBinPath('oxfmt'),
        buildOxfmtArgs({ check: true, ...fileArgs }),
        {
          shell: useShell,
          stdio,
        },
      )
      return res.status === 0 ? 0 : 1
    }
    // The mirror guard rides on BOTH the write pass and its convergence probe:
    // probing a scope the write pass may not touch would fail convergence
    // forever on any drifted mirror. Mirror drift still surfaces — the
    // read-only gate above keeps its full scope.
    for (let pass = 1; pass <= FORMAT_MAX_PASSES; pass += 1) {
      const fmtRes = spawnSync(
        nodeModulesBinPath('oxfmt'),
        [
          ...buildOxfmtArgs({ check: false, ...fileArgs }),
          ...mirrorOxfmtGuardArgs,
        ],
        { shell: useShell, stdio },
      )
      if (fmtRes.status !== 0) {
        return 1
      }
      const checkRes = spawnSync(
        nodeModulesBinPath('oxfmt'),
        [
          ...buildOxfmtArgs({ check: true, ...fileArgs }),
          ...mirrorOxfmtGuardArgs,
        ],
        { shell: useShell, stdio: 'ignore' },
      )
      if (checkRes.status === 0) {
        return 0
      }
    }
    logger.error(
      `oxfmt did not converge after ${FORMAT_MAX_PASSES} format passes — the ` +
        'formatter is oscillating on some file (a real oxfmt bug). Run ' +
        '`pnpm run format:check` to find it, then reword the offending content ' +
        '(usually a backtick / @-tag / arrow-in-comment reflow).',
    )
    return 1
  }

  // Run oxlint on `baseArgs` (WITHOUT --fix). In --check mode: one pass, gate on
  // its status. In --fix mode: loop `--fix`→verify to a fixpoint (cap
  // OXLINT_MAX_PASSES) so a one-pass residual on overlapping/nested rewrites
  // never reaches the gate — then a final no-fix pass reports any genuinely
  // unfixable violation LOUD and gates on it. Returns 0 on clean, 1 otherwise.
  function runOxlint(baseArgs: readonly string[]): number {
    if (fix) {
      for (let pass = 1; pass <= OXLINT_MAX_PASSES; pass += 1) {
        // Mirror guard on the MUTATING spawn only — the verify probe and the
        // final gate pass below keep the configured (report-capable) scope.
        spawnSync(
          OXLINT_BIN,
          [...baseArgs, ...mirrorOxlintGuardArgs, '--fix'],
          {
            shell: useShell,
            stdio,
          },
        )
        const verify = spawnSync(OXLINT_BIN, [...baseArgs], {
          shell: useShell,
          stdio: 'ignore',
        })
        if (verify.status === 0) {
          return 0
        }
      }
    }
    const res = spawnSync(OXLINT_BIN, [...baseArgs], { shell: useShell, stdio })
    if (res.status !== 0) {
      reportAbsentRuleActivation(baseArgs)
      return 1
    }
    return 0
  }

  /**
   * Point at the fix when oxlint refused the CONFIG rather than the code.
   *
   * An activation naming a rule the plugin does not carry makes oxlint reject
   * the whole config, so the repo cannot lint AT ALL — and the message it
   * prints, `Rule 'x' not found in plugin 'socket'`, reads like a missing rule
   * to go write. It is drift: the member's cascaded plugin is behind the
   * activations its config carries, and a cascade already detects and repairs
   * it. Measured on keel-lib, where the same three rules blocked every push
   * behind `--no-verify` while the repair was one command away.
   *
   * Re-run captured, and only after a failure, so the happy path pays nothing
   * and the normal inherited-stdio output is untouched.
   */
  function reportAbsentRuleActivation(baseArgs: readonly string[]): void {
    let stderr = ''
    try {
      const probe = spawnSync(OXLINT_BIN, [...baseArgs], {
        encoding: 'utf8',
        shell: useShell,
      })
      stderr = `${probe.stderr ?? ''}${probe.stdout ?? ''}`
    } catch {
      return
    }
    const hint = absentRuleActivationHint(stderr)
    if (hint) {
      logger.error(hint)
    }
  }

  // Template code-payload pass, keel-only by construction: lint the
  // `template/base/universal/` sources of the keel-canonical cascade with the SAME
  // canonical config the live tree uses — but with the payload ignore floor
  // instead of the canonical ignore list, whose `**/`-anchored mirror globs
  // are what shadowed these paths from every default gate. Runs unGATED (no
  // LINT_DOGFOOD) in --all, --staged, --modified, and explicit-file scopes so
  // template debt can no longer cascade downstream unlinted. `targets` is the
  // already-scoped payload file set in file mode, or the payload dirs for the
  // whole-tree pass; when it's empty (member repos, or a scope touching no
  // payload file) the pass is a no-op.
  function runTemplatePayload(targets: readonly string[]): number {
    if (targets.length === 0) {
      return 0
    }
    log(`Running oxlint on ${targets.length} template payload path(s)...`)
    const config = pickOxlintConfig()
    return runOxlint([
      '-c',
      config,
      ...templatePayloadIgnoreArgs(),
      '--no-error-on-unmatched-pattern',
      ...OXLINT_REPORT_ARGS,
      ...targets,
    ])
  }

  // Keel-self dogfood: lint the template/ tree with the dogfood config.
  // Runs by default in the keel (the dogfood generator exists only in the
  // keel; member repos have no dogfood surface, so the pass is a no-op
  // there). Returns 0 on pass / skip, 1 on any dogfood violation.
  function runDogfood(): number {
    // The dogfood config is generated + gitignored — regenerate it on a fresh
    // checkout. A repo without the generator, a member, has no dogfood
    // surface, so the pass is a no-op there. A failed generation fails LOUD:
    // silently skipping would false-green the dogfood gate.
    if (!existsSync(DOGFOOD_CONFIG)) {
      if (!existsSync(DOGFOOD_CONFIG_GENERATOR)) {
        return 0
      }
      const gen = spawnSync(process.execPath, [DOGFOOD_CONFIG_GENERATOR], {
        stdio,
      })
      if (gen.status !== 0 || !existsSync(DOGFOOD_CONFIG)) {
        logger.error(
          `Dogfood config regeneration failed: ${DOGFOOD_CONFIG} is absent ` +
            `and \`node ${DOGFOOD_CONFIG_GENERATOR}\` did not write it. ` +
            'Run the generator directly to see its error, then re-run the lint.',
        )
        return 1
      }
    }
    if (!quiet) {
      logger.log('Running oxlint on keel-self dogfood paths…')
    }
    let dogfoodFailed = false
    for (let i = 0, { length } = DOGFOOD_LINT_PATHS; i < length; i += 1) {
      const dogfoodPath = DOGFOOD_LINT_PATHS[i]!
      if (!existsSync(dogfoodPath)) {
        continue
      }
      const args = [
        '-c',
        DOGFOOD_CONFIG,
        ...oxlintIgnoreArgs(DOGFOOD_CONFIG),
        '--no-error-on-unmatched-pattern',
        ...OXLINT_REPORT_ARGS,
      ]
      if (fix) {
        args.push('--fix')
      }
      args.push(dogfoodPath)
      const r = spawnSync(OXLINT_BIN, args, { shell: useShell, stdio })
      if (r.status !== 0) {
        // Without --fix the gate only needs the first failure, so fail fast.
        // WITH --fix, oxlint exits non-zero whenever ANY unfixable violation
        // remains — returning here would abort the loop before --fix reaches
        // the later dogfood paths. Keep going so every path gets fixed, then
        // report the failure after the loop.
        if (!fix) {
          return 1
        }
        dogfoodFailed = true
      }
    }
    return dogfoodFailed ? 1 : 0
  }

  function runWorkflowNames(
    options: { files?: readonly string[] | undefined } = {},
  ): number {
    const diagnostics = workflowNameDiagnostics(options)
    for (const diagnostic of diagnostics) {
      logger.error(diagnostic)
    }
    return diagnostics.length ? 1 : 0
  }

  function runAll(): number {
    // oxfmt before oxlint — the formatter owns final line wrapping, so a
    // line-counting rule evaluates against the text oxlint will actually
    // ship, not text the formatter is about to rewrite.
    log('Formatting all files…')
    if (runOxfmt() !== 0) {
      return 1
    }
    if (runWorkflowNames() !== 0) {
      return 1
    }
    log('Running oxlint on all files…')
    const allConfig = pickOxlintConfig()
    if (
      runOxlint([
        '-c',
        allConfig,
        ...oxlintIgnoreArgs(allConfig),
        // Mirrors are skipped here for the same reason runFiles skips them: a
        // member cannot edit one, so the finding is unactionable there.
        // runDogfood below deliberately does NOT pass these — it gates the
        // template source, which is exactly where a mirror fix has to land.
        ...mirrorOxlintGuardArgs,
        // Type-aware rules run on the whole-tree gate only: runFiles() keeps
        // the pre-commit 10s budget, runDogfood() lints template/ which has no
        // tsconfig project. Uses the built-in tsrs-lint backend.
        '--type-aware',
        ...OXLINT_REPORT_ARGS,
      ]) !== 0
    ) {
      return 1
    }
    // Second oxlint leg, still after the format pass: the template
    // code-payload sources the canonical ignores shadow.
    if (runTemplatePayload(templatePayloadLintPaths()) !== 0) {
      return 1
    }
    // A green oxlint run is vacuous if the keel/ plugin failed to load (every
    // keel/ rule silently disabled). Fail-closed here so lint.mts — the gate
    // the pre-push runs — never passes on a dead plugin.
    if (assertPluginLoaded() !== 0) {
      return 1
    }
    if (runDogfood() !== 0) {
      return 1
    }
    return runMarkdown()
  }

  function runFiles(
    files: string[],
    options: {
      nameFiles?: readonly string[] | undefined
      formatFiles?: readonly string[] | undefined
      markdownFiles?: readonly string[] | undefined
    } = {},
  ): number {
    const { markdownFiles = [] } = options
    const formatFiles = options.formatFiles ?? [...files, ...markdownFiles]
    const nameFiles = options.nameFiles ?? formatFiles
    if (
      formatFiles.length +
        files.length +
        markdownFiles.length +
        nameFiles.length ===
      0
    ) {
      log('No lintable files; skipping.')
      return 0
    }
    if (formatFiles.length > 0) {
      log(`Formatting ${formatFiles.length} file(s)...`)
      if (runOxfmt(formatFiles) !== 0) {
        return 1
      }
    }
    if (runWorkflowNames({ files: nameFiles }) !== 0) {
      return 1
    }
    if (files.length === 0) {
      return markdownFiles.length ? runMarkdown(markdownFiles) : 0
    }
    log(`Running oxlint on ${files.length} file(s)...`)
    // --no-error-on-unmatched-pattern keeps the command exit-0 when every
    // listed file falls inside the config's ignorePatterns (e.g. touching just
    // .claude/ files, which the canonical config excludes). Without it oxlint
    // exits 1 with "No files found" — a lint failure for files never meant to
    // be linted.
    const filesConfig = pickOxlintConfig()
    const baseArgs = [
      '-c',
      filesConfig,
      ...oxlintIgnoreArgs(filesConfig),
      '--no-error-on-unmatched-pattern',
      ...OXLINT_REPORT_ARGS,
      ...files,
    ]
    if (runOxlint(baseArgs) !== 0) {
      return 1
    }
    // Template code-payload files in the scope are silently skipped by the
    // canonical ignore args above (their paths are shadowed by the mirror
    // globs), so give them the dedicated payload pass — same config, floor
    // ignores — after the format leg.
    if (runTemplatePayload(files.filter(isTemplatePayloadPath)) !== 0) {
      return 1
    }
    if (assertPluginLoaded() !== 0) {
      return 1
    }
    // Markdown lint over the scope's markdown subset. Reading it off `files`
    // instead never fired: the caller filters to LINTABLE_EXTS (js/ts only)
    // before this runs, so every `.md` is already gone by here.
    //
    // Empty means SKIP, never "fall through to the whole tree" — an empty
    // `mdFiles` is the whole-tree signal to runMarkdown, so passing it here
    // would make a js-only staged scope pay a full markdown scan.
    if (markdownFiles.length === 0) {
      return 0
    }
    return runMarkdown(markdownFiles)
  }

  return { runAll, runFiles }
}
