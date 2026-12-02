import { sharedConfigRepoVowenJsonPath } from '../paths/util.mts'
/**
 * @file Shared model of "which runner does this repo declare, and which test
 *   files does that runner actually collect". Two gates read it:
 *   `test-files-are-vitest-run` (a file vitest COLLECTS must register through
 *   vitest's API) and `test-files-are-runner-collected` (a declared command
 *   must reach files, and a file on disk must be reachable by a command).
 *   Both failures are SILENT at runtime — a runner that collects nothing, or
 *   collects a file written for another runner, exits 0 with a zero count —
 *   so the model lives here once instead of drifting between two scanners.
 *   Resolution is static: package.json scripts name the runner, the vitest
 *   config module supplies include/exclude, and fast-glob answers which files
 *   match. The one dynamic step is importing the vitest config module, which
 *   is how a config with conditional includes (lanes, env-gated tiers) is read
 *   accurately rather than guessed from its source text.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  parseGitIndexDirc,
  REPO_SNAPSHOT_KEY,
} from '../checks/repo-snapshot.mts'
import { globSync } from '../globs/match.mts'
import { normalizePath } from '../paths/normalize.mts'

import { toUnixPath } from '../fs/unix-path.mts'
import { collectTrackedFiles } from '../fs/tracked-globs.mts'
import { errorMessage } from '../errors/message.mts'

/**
 * Test runners the vowen knows how to reason about.
 */
export type RunnerId = 'bun' | 'jest' | 'node' | 'vitest'

/**
 * Every runner id, in the order runner detection probes them.
 */
export const RUNNER_IDS: readonly RunnerId[] = ['bun', 'jest', 'node', 'vitest']

/**
 * True when `value` names a runner this model knows. The narrowing guard for a
 * runner id that came out of a config file rather than out of the code.
 */
export function isKnownRunnerId(value: unknown): value is RunnerId {
  return (
    typeof value === 'string' &&
    (RUNNER_IDS as readonly string[]).includes(value)
  )
}

/**
 * Human-readable runner name for error messages.
 */
export const RUNNER_LABELS: Readonly<Record<RunnerId, string>> = {
  bun: 'bun:test',
  jest: 'jest',
  node: 'node:test',
  vitest: 'vitest',
}

/**
 * The module specifier each runner's registration API is imported from. A test
 * file registers its cases through exactly one of these; which one it imports
 * IS its runner choice.
 */
export const RUNNER_SPECIFIERS: Readonly<Record<RunnerId, readonly string[]>> =
  {
    bun: ['bun:test'],
    jest: ['@jest/globals'],
    node: ['node:test'],
    vitest: ['vitest'],
  }

/**
 * Shapes that read as a test file on disk, independent of any config. Broader
 * than any single runner's default so an orphaned suite is visible even when
 * no config reaches it.
 */
export const TEST_FILE_GLOBS: readonly string[] = [
  '**/*.{test,spec}.{js,jsx,ts,tsx,mjs,mts,cjs,cts}',
]

/**
 * Trees that never hold runnable tests: dependencies, build output, fixture
 * corpora, and the vowen's sync-canonical `template/` sources (whose
 * LIVE copies are what a member actually runs).
 */
export const NON_RUNNABLE_GLOBS: readonly string[] = [
  '**/node_modules/**',
  '**/{dist,build,out,coverage}/**',
  '**/upstream/**',
  '**/fixtures/**',
  '**/.{git,cache,idea,output,temp}/**',
  '**/.claude/worktrees/**',
  'template/**',
]

/**
 * Vitest's own default include when a repo ships no config.
 */
export const VITEST_DEFAULT_INCLUDE: readonly string[] = [
  '**/*.{test,spec}.?(c|m)[jt]s?(x)',
]

/**
 * Vitest's own default exclude when a repo ships no config.
 */
export const VITEST_DEFAULT_EXCLUDE: readonly string[] = [
  '**/node_modules/**',
  '**/dist/**',
  '**/cypress/**',
  '**/.{idea,git,cache,output,temp}/**',
]

/**
 * `bun test` discovery when bunfig.toml declares no roots.
 */
export const BUN_DEFAULT_INCLUDE: readonly string[] = [
  '**/*.{test,spec}.{js,jsx,ts,tsx,mjs,mts,cjs,cts}',
  '**/*_{test,spec}.{js,jsx,ts,tsx,mjs,mts,cjs,cts}',
]

/**
 * `node --test` discovery when the command names no positional path.
 */
export const NODE_TEST_DEFAULT_INCLUDE: readonly string[] = [
  '**/*.test.{js,mjs,cjs,ts,mts,cts}',
  '**/test/**/*.{js,mjs,cjs,ts,mts,cts}',
]

/**
 * Package.json script names that are a repo's TEST GATE — what pre-push and CI
 * run. A file no gate command collects is dark in the gate even when some
 * opt-in lane script can reach it.
 */
export const GATE_SCRIPT_NAMES: readonly string[] = ['test', 'cover']

/**
 * Vitest config locations, in the vowen's repo-first resolution order.
 */
export const VITEST_CONFIG_CANDIDATES: readonly string[] = [
  '.config/repo/vitest.config.mts',
  '.config/vitest.config.mts',
  'vitest.config.mts',
  'vitest.config.ts',
  'vitest.config.js',
]

/**
 * A package.json script that drives a test runner.
 */
export interface TestCommand {
  /**
   * Path of the config the runner loads, relative to `packageDir`.
   */
  configPath: string | undefined
  /**
   * Whether this script is part of the repo's test GATE.
   */
  isGate: boolean
  /**
   * The raw command string.
   */
  command: string
  /**
   * Repo-relative directory the script is declared in. `.` for the root
   * manifest; a workspace package's own directory otherwise.
   */
  packageDir: string
  /**
   * The runner the command drives.
   */
  runner: RunnerId
  /**
   * The package.json script name.
   */
  script: string
}

/**
 * Workspace manifest whose `packages:` globs name the sub-packages the root
 * test script delegates to.
 */
export const WORKSPACE_MANIFEST = 'pnpm-workspace.yaml'

/**
 * The root vitest config whose presence keeps a workspace run single-suite.
 * Same constant the vowen test runner resolves `--config` against.
 */
export const ROOT_VITEST_CONFIG = '.config/repo/vitest.config.mts'

/**
 * The second suite the vowen coverage runner drives when a repo ships it —
 * forks + full isolation for tests that mock globals or mutate process.env.
 * The shared config EXCLUDES `test/isolated/**` whenever this file exists, so
 * without modeling it those suites read as collected by nothing.
 */
export const ISOLATED_VITEST_CONFIG = '.config/repo/vitest.config.isolated.mts'

/**
 * The `packages:` entries of a `pnpm workspace` manifest. Read with a targeted
 * line scan rather than a YAML parser: the section is a flat list of scalars,
 * and a dependency-free read keeps this model loadable from a check script
 * that runs before install in a fresh clone.
 */
export function readWorkspacePackageGlobs(root: string): string[] {
  const manifestPath = path.join(root, WORKSPACE_MANIFEST)
  if (!existsSync(manifestPath)) {
    return []
  }
  const globs: string[] = []
  let inPackages = false
  const lines = readFileSync(manifestPath, 'utf8').split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (/^packages:\s*$/.test(line)) {
      inPackages = true
      continue
    }
    if (!inPackages) {
      continue
    }
    // A non-indented, non-comment, non-empty line ends the block.
    if (/^\S/.test(line)) {
      break
    }
    // `  - <glob>` with the glob optionally quoted.
    const entry = /^\s+-\s+(['"]?)([^'"#]+)\1\s*(?:#.*)?$/.exec(line)
    if (entry?.[2]) {
      globs.push(entry[2].trim())
    }
  }
  return globs
}

/**
 * Repo-relative directories of every workspace package that ships a manifest.
 * A root `pnpm test` in a workspace delegates to these packages' own test
 * scripts, so their suites are reachable even though no root config names them.
 */
export function listWorkspacePackageDirs(root: string): string[] {
  const globs = readWorkspacePackageGlobs(root)
  if (!globs.length) {
    return []
  }
  return globSync(
    globs.map(g => `${g.replace(/\/+$/, '')}/package.json`),
    { cwd: root, ignore: ['**/node_modules/**'] },
  )
    .map(rel => path.posix.dirname(normalizePath(rel)))
    .toSorted()
}

/**
 * Resolved collection globs for one runner invocation.
 */
export interface RunnerCollection {
  /**
   * Repo-relative directory the globs are anchored at.
   */
  base: string
  /**
   * Repo-relative paths the invocation collects.
   */
  collected: readonly string[]
  exclude: readonly string[]
  include: readonly string[]
}

/**
 * Thrown when a declared runner's config cannot be resolved. The gates let it
 * escape: an unreadable config is the exact state that produces a false green,
 * so it must fail loud rather than degrade to a permissive default.
 */
export class TestConfigResolutionError extends Error {
  readonly configPath: string
  readonly script: string
  constructor(message: string, configPath: string, script: string) {
    super(message)
    this.name = 'TestConfigResolutionError'
    this.configPath = configPath
    this.script = script
  }
}

interface CompiledRunnerMatcher {
  readonly runner: RunnerId
  readonly specifier: string
  readonly importRe: RegExp
  readonly requireRe: RegExp
}

const COMPILED_RUNNER_MATCHERS: readonly CompiledRunnerMatcher[] =
  RUNNER_IDS.flatMap(runner =>
    RUNNER_SPECIFIERS[runner].map(specifier => {
      const quoted = specifier.replace('/', '\\/')
      return {
        runner,
        specifier,
        // oxlint-disable-next-line vowen/require-regex-comment -- anchored ESM import of runner registration module.
        importRe: new RegExp(
          `^\\s*(?:import\\s[^\\n]*from\\s+|import\\s+)['"]${quoted}['"]`,
          'm',
        ),
        // oxlint-disable-next-line vowen/require-regex-comment -- anchored CJS require of runner registration module.
        requireRe: new RegExp(
          `^\\s*(?:const|let|var)\\s[^\\n]*=\\s*require\\(\\s*['"]${quoted}['"]\\s*\\)`,
          'm',
        ),
      }
    }),
  )

/**
 * The runner a test file registers through, from its imports. `undefined`
 * means no registration import is visible — a file using vitest's `globals`
 * mode, or a helper that only exports. Absence of evidence is never a finding.
 */
export function detectTestFileRunner(text: string): RunnerId | undefined {
  for (let i = 0, { length } = COMPILED_RUNNER_MATCHERS; i < length; i += 1) {
    const matcher = COMPILED_RUNNER_MATCHERS[i]!
    if (!text.includes(matcher.specifier)) {
      continue
    }
    if (matcher.importRe.test(text) || matcher.requireRe.test(text)) {
      return matcher.runner
    }
  }
  return undefined
}

/**
 * The runner a package.json command drives. Vowen scripts defer to
 * `.vowen/scripts/{test,cover}.mts`, which drive whatever runner the repo
 * DECLARES — `cover.runner` in vowen.json — defaulting to vitest.
 * A bare binary invocation names its runner directly. `undefined` means the
 * command drives no test runner this model knows (a type-check pass, a fuzz
 * harness) — it is skipped rather than guessed at.
 *
 * `declaredRunner` is what keeps a bun repo honest: it runs the canonical
 * `node .vowen/scripts/cover/run.mts` body like everyone else, so reading that
 * command as vitest would make its suites look barren to
 * `test-files-are-runner-collected` — a false red on a working repo.
 */
export function detectTestCommandRunner(
  command: string,
  declaredRunner?: string | undefined,
): RunnerId | undefined {
  if (/\bscripts\/(?:vowen|repo)\/(?:cover|test)\.mts\b/.test(command)) {
    return isKnownRunnerId(declaredRunner) ? declaredRunner : 'vitest'
  }
  // `(?:^|[\s&|;])` — start of string or a shell separator before the token
  // `bun` — the literal binary name
  // `\s+test\b` — whitespace then the `test` subcommand, whole-word
  if (/(?:^|[\s&|;])bun\s+test\b/.test(command)) {
    return 'bun'
  }
  // `(?:^|[\s&|;/])` — start of string or a shell separator / path separator before the token
  // `vitest\b` — the literal binary name, whole-word (won't match `run-vitest` etc.)
  if (/(?:^|[\s&|;/])vitest\b/.test(command)) {
    return 'vitest'
  }
  if (/\bnode\s[^&|;]*--test\b/.test(command)) {
    return 'node'
  }
  // `(?:^|[\s&|;/])` — start of string or a shell separator / path separator before the token
  // `jest\b` — the literal binary name, whole-word (won't match `jest-circus` etc.)
  if (/(?:^|[\s&|;/])jest\b/.test(command)) {
    return 'jest'
  }
  return undefined
}

/**
 * The `--config <path>` a command names, when it names one.
 */
export function extractConfigFlagPath(command: string): string | undefined {
  const match = /--config[= ]\s*(['"]?)([^\s'"]+)\1/.exec(command)
  return match?.[2]
}

/**
 * The vitest config a command loads, repo-first, or `undefined` for none.
 */
export function resolveVitestConfigPath(
  root: string,
  command: string,
): string | undefined {
  const flagged = extractConfigFlagPath(command)
  if (flagged) {
    return flagged
  }
  for (let i = 0, { length } = VITEST_CONFIG_CANDIDATES; i < length; i += 1) {
    const candidate = VITEST_CONFIG_CANDIDATES[i]!
    if (existsSync(path.join(root, candidate))) {
      return candidate
    }
  }
  return undefined
}

/**
 * The runner a repo DECLARES in vowen.json (`cover.runner`), or
 * undefined when it declares none. Read here rather than imported from
 * `cover/discovery.mts` so this module stays a leaf — the collection model is
 * imported by hooks and check scripts that must not pull in the coverage
 * runner's module graph.
 */
export function readDeclaredRunner(root: string): string | undefined {
  const configPath = path.join(root, '.config/repo/vowen.json')
  if (!existsSync(configPath)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
      cover?: { runner?: unknown | undefined } | undefined
    }
    const runner = parsed?.cover?.runner
    return typeof runner === 'string' ? runner : undefined
  } catch {
    return undefined
  }
}

function resolveNamedE2eConfig(
  packageRoot: string,
  script: string,
  runner: RunnerId | undefined,
): string | undefined {
  if (runner || script !== 'test:e2e') {
    return undefined
  }
  const candidates = globSync(
    ['.config/repo/**/vitest.e2e.config.{js,ts,mjs,mts,cjs}'],
    { cwd: packageRoot },
  )
  return candidates.length === 1 ? candidates[0] : undefined
}

/**
 * Every package.json script that drives a test runner, in declaration order.
 * Scripts whose runner is unknown are dropped — a `test:tsc` type pass is not
 * a collection surface.
 */
export function readManifestTestCommands(
  root: string,
  packageDir: string,
): TestCommand[] {
  const declaredRunner = readDeclaredRunner(root)
  const packageRoot = path.join(root, packageDir)
  const manifestPath = path.join(packageRoot, 'package.json')
  if (!existsSync(manifestPath)) {
    return []
  }
  let scripts: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      scripts?: Record<string, unknown> | undefined
    }
    scripts = parsed?.scripts ?? {}
  } catch {
    return []
  }
  const commands: TestCommand[] = []
  for (const [script, raw] of Object.entries(scripts)) {
    if (typeof raw !== 'string') {
      continue
    }
    // `^` — must match from the start of the script name
    // `(?:test|cover|coverage)` — one of the three recognized top-level script prefixes
    // `(?::|$)` — immediately followed by `:` (namespaced, e.g. `test:unit`) or end of name
    if (!/^(?:test|cover|coverage)(?::|$)/.test(script)) {
      continue
    }
    let runner = detectTestCommandRunner(raw, declaredRunner)
    const namedConfig = resolveNamedE2eConfig(packageRoot, script, runner)
    runner ??= namedConfig ? 'vitest' : undefined
    if (!runner) {
      continue
    }
    const isGate = GATE_SCRIPT_NAMES.includes(script)
    commands.push({
      command: raw,
      configPath:
        runner === 'vitest'
          ? (namedConfig ?? resolveVitestConfigPath(packageRoot, raw))
          : undefined,
      isGate,
      packageDir,
      runner,
      script,
    })
    // The coverage runner drives a SECOND suite from the isolated config when
    // the repo ships one. It is one command running two configs, so the
    // isolated suite gets its own entry rather than being invisible.
    if (
      /\bscripts\/vowen\/cover\.mts\b/.test(raw) &&
      existsSync(path.join(packageRoot, ISOLATED_VITEST_CONFIG))
    ) {
      commands.push({
        command: raw,
        configPath: ISOLATED_VITEST_CONFIG,
        isGate,
        packageDir,
        runner: 'vitest',
        script: `${script}:isolated`,
      })
    }
  }
  return commands
}

/**
 * Whether a root test run fans out to the workspace packages' own scripts.
 * Mirrors `shouldDelegateWorkspace` in the vowen test runner: delegation is a
 * FALLBACK for a workspace with no root vitest config. A repo that ships the
 * root config runs one suite from it, and its workspace members — in a vowen
 * repo, every hook directory — are packaging units, not test surfaces.
 */
export function workspaceRunIsDelegated(root: string): boolean {
  return (
    !existsSync(path.join(root, ROOT_VITEST_CONFIG)) &&
    existsSync(path.join(root, WORKSPACE_MANIFEST))
  )
}

/**
 * Every test-driving script the repo declares — the root manifest's, plus each
 * workspace package's own when the root run delegates to them. Without the
 * delegated tier, every sub-package suite in such a workspace reads as an
 * orphan; with it applied unconditionally, a vowen repo's few hundred hook
 * packages each read as a test surface.
 */
export function readDeclaredTestCommands(root: string): TestCommand[] {
  const commands = readManifestTestCommands(root, '.')
  if (!workspaceRunIsDelegated(root)) {
    return commands
  }
  const packageDirs = listWorkspacePackageDirs(root)
  for (let i = 0, { length } = packageDirs; i < length; i += 1) {
    commands.push(...readManifestTestCommands(root, packageDirs[i]!))
  }
  return commands
}

/**
 * Every test-shaped file on disk, repo-relative, excluding non-runnable trees.
 */
export async function listRepoTestFiles(root: string): Promise<string[]> {
  return collectTrackedFiles(TEST_FILE_GLOBS, {
    cwd: root,
    ignore: [...NON_RUNNABLE_GLOBS, ...conformanceTierGlobs(root)],
  })
}

/**
 * The conformance tier's globs (`vitest.conformanceExclude`), which the default
 * and cover lanes deliberately exclude.
 *
 * These files are NOT orphans: `pnpm run test:conformance` owns them. The
 * collection check cannot see that, because that script is a node entrypoint
 * rather than a vitest invocation it can introspect — so without this they
 * report as "no declared command collects this file" the moment the lanes stop
 * running them. Empty when the repo declares no tier, which leaves every
 * existing repo's behavior unchanged.
 */
function conformanceTierGlobs(root: string): string[] {
  const file = sharedConfigRepoVowenJsonPath(root)
  if (!existsSync(file)) {
    return []
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      vitest?: { conformanceExclude?: string[] | undefined } | undefined
    }
    const globs = parsed?.vitest?.conformanceExclude
    return Array.isArray(globs)
      ? globs.filter((g): g is string => typeof g === 'string')
      : []
  } catch {
    return []
  }
}

/**
 * The `test` block of a vitest config module. Imported rather than parsed: a
 * vowen config resolves its include from lanes and its exclude from a shared
 * constants module, so only evaluation gives the real answer.
 */
export async function loadVitestConfigTestBlock(
  root: string,
  configPath: string,
  script: string,
): Promise<Record<string, unknown>> {
  const absolute = path.join(root, configPath)
  if (!existsSync(absolute)) {
    throw new TestConfigResolutionError(
      `Vitest config named by the \`${script}\` script does not exist.\n` +
        `  Where: ${configPath} (named by \`--config\`)\n` +
        `  Saw: no file at that path. Wanted: a readable vitest config.\n` +
        `  Fix: point the \`--config\` flag at an existing config, or drop the ` +
        `flag so the repo-first resolution order applies.`,
      configPath,
      script,
    )
  }
  let loaded: unknown
  try {
    const mod = (await import(pathToFileURL(absolute).href)) as {
      // vowen optional-explicit-undefined convention: the explicit | undefined on an optional is intentional, not redundant.
      default?: unknown | undefined // oxlint-disable-line typescript/no-redundant-type-constituents -- vowen
    }
    loaded = mod.default
  } catch (e) {
    throw new TestConfigResolutionError(
      `Vitest config for the \`${script}\` script could not be loaded.\n` +
        `  Where: ${configPath}\n` +
        `  Saw: ${errorMessage(e)}\n` +
        `  Wanted: a module whose default export resolves to a vitest config.\n` +
        `  Fix: run the config through \`node ${configPath}\` and repair the ` +
        `import it fails on. A config this gate cannot read is a config whose ` +
        `collected set nobody can verify.`,
      configPath,
      script,
    )
  }
  const resolved =
    typeof loaded === 'function'
      ? await (loaded as (env: Record<string, string>) => unknown)({
          command: 'serve',
          mode: 'test',
        })
      : await loaded
  const block = (resolved as { test?: unknown | undefined } | undefined)?.test
  if (!block || typeof block !== 'object') {
    throw new TestConfigResolutionError(
      `Vitest config for the \`${script}\` script exposes no \`test\` block.\n` +
        `  Where: ${configPath}\n` +
        `  Saw: default export without a \`test\` property.\n` +
        `  Wanted: \`export default defineConfig({ test: { include: [...] } })\`.\n` +
        `  Fix: give the config a \`test\` block, or remove the config so ` +
        `vitest's own defaults apply.`,
      configPath,
      script,
    )
  }
  return block as Record<string, unknown>
}

/**
 * String entries of a config value that may be a string array.
 */
export function readGlobList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

/**
 * Include/exclude for a vitest config, unioning any `projects` sub-configs —
 * a projects-based config carries its real include there, not at the top.
 */
export function mergeVitestProjectGlobs(block: Record<string, unknown>): {
  exclude: string[]
  include: string[]
} {
  const include = readGlobList(block['include'])
  const exclude = readGlobList(block['exclude'])
  const projects = block['projects']
  if (Array.isArray(projects)) {
    for (const project of projects) {
      const nested = (project as { test?: unknown | undefined } | undefined)
        ?.test
      if (nested !== null && typeof nested === 'object') {
        include.push(
          ...readGlobList((nested as Record<string, unknown>)['include']),
        )
      }
    }
  }
  return { exclude, include }
}

function cachedGlobCollection(
  root: string,
  base: string,
  include: readonly string[],
  exclude: readonly string[],
  cache?: Map<string, RunnerCollection> | undefined,
): RunnerCollection {
  if (!cache) {
    return globCollection(root, base, include, exclude)
  }
  const key = `${base}\0${include.join('\u0001')}\0${exclude.join('\u0001')}`
  const existing = cache.get(key)
  if (existing) {
    return existing
  }
  const result = globCollection(root, base, include, exclude)
  cache.set(key, result)
  return result
}

/**
 * What one declared command collects. `base` honors vitest's `test.root`, so a
 * config rooted at `tests/` reports repo-relative paths like the rest.
 */
export async function resolveCommandCollection(
  root: string,
  command: TestCommand,
  cache?: Map<string, RunnerCollection> | undefined,
): Promise<RunnerCollection> {
  const packageDir = command.packageDir || '.'
  if (command.runner === 'vitest') {
    if (!command.configPath) {
      return cachedGlobCollection(
        root,
        packageDir,
        VITEST_DEFAULT_INCLUDE,
        VITEST_DEFAULT_EXCLUDE,
        cache,
      )
    }
    const block = await loadVitestConfigTestBlock(
      path.join(root, packageDir),
      command.configPath,
      command.script,
    )
    const { exclude, include } = mergeVitestProjectGlobs(block)
    const configuredRoot = block['root']
    const base =
      typeof configuredRoot === 'string'
        ? path.posix.join(packageDir, configuredRoot)
        : packageDir
    return cachedGlobCollection(
      root,
      base,
      include.length ? include : VITEST_DEFAULT_INCLUDE,
      exclude.length ? exclude : VITEST_DEFAULT_EXCLUDE,
      cache,
    )
  }
  if (command.runner === 'bun') {
    return cachedGlobCollection(
      root,
      packageDir,
      BUN_DEFAULT_INCLUDE,
      ['**/node_modules/**'],
      cache,
    )
  }
  if (command.runner === 'node') {
    return cachedGlobCollection(
      root,
      packageDir,
      NODE_TEST_DEFAULT_INCLUDE,
      ['**/node_modules/**'],
      cache,
    )
  }
  return cachedGlobCollection(
    root,
    packageDir,
    VITEST_DEFAULT_INCLUDE,
    VITEST_DEFAULT_EXCLUDE,
    cache,
  )
}

const rootTrackedCache = new Map<string, readonly string[] | null>()

function readTrackedFilesForRoot(root: string): readonly string[] | undefined {
  const absRoot = path.resolve(root)
  const snap = (globalThis as Record<PropertyKey, unknown>)[
    REPO_SNAPSHOT_KEY
  ] as { root: string; trackedFiles: readonly string[] } | undefined
  if (snap && snap.root === absRoot) {
    return snap.trackedFiles
  }
  if (rootTrackedCache.has(absRoot)) {
    return rootTrackedCache.get(absRoot) ?? undefined
  }
  const gitDir = path.join(absRoot, '.git')
  if (!existsSync(gitDir)) {
    rootTrackedCache.set(absRoot, null)
    return undefined
  }
  try {
    if (!statSync(gitDir).isDirectory()) {
      rootTrackedCache.set(absRoot, null)
      return undefined
    }
    const indexPath = path.join(gitDir, 'index')
    if (!existsSync(indexPath)) {
      rootTrackedCache.set(absRoot, null)
      return undefined
    }
    const parsed = parseGitIndexDirc(readFileSync(indexPath))
    const files = parsed ? parsed.trackedFiles : null
    rootTrackedCache.set(absRoot, files)
    return files ?? undefined
  } catch {
    rootTrackedCache.set(absRoot, null)
    return undefined
  }
}

function matchesAnyPattern(
  relPath: string,
  patterns: readonly string[],
): boolean {
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    if (path.posix.matchesGlob(relPath, patterns[i]!)) {
      return true
    }
  }
  return false
}

function globTrackedFiles(
  tracked: readonly string[],
  prefix: string,
  include: readonly string[],
  exclude: readonly string[],
): string[] {
  const collected: string[] = []
  for (let i = 0, { length } = tracked; i < length; i += 1) {
    const file = tracked[i]!
    if (prefix && !file.startsWith(prefix)) {
      continue
    }
    const local = prefix ? file.slice(prefix.length) : file
    if (
      matchesAnyPattern(local, include) &&
      !matchesAnyPattern(local, exclude)
    ) {
      collected.push(file)
    }
  }
  return collected.toSorted()
}

/**
 * Glob one include/exclude pair anchored at `base`, reported repo-relative.
 * A config may write its globs ABSOLUTE — resolved against its own directory,
 * the shape the vowen's isolated-suite config uses — and fast-glob then hands
 * back absolute matches. Both forms are folded to one repo-relative,
 * forward-slash key so a collected path compares against the on-disk list.
 */
export function globCollection(
  root: string,
  base: string,
  include: readonly string[],
  exclude: readonly string[],
): RunnerCollection {
  const cwd = path.join(root, base)
  const prefix =
    base === '' || base === '.'
      ? ''
      : `${toUnixPath(base).replace(/\/+$/, '')}/`
  if (!existsSync(cwd)) {
    return { base, collected: [], exclude, include }
  }
  const hasAbsoluteInclude = include.some(pattern => path.isAbsolute(pattern))
  const tracked = hasAbsoluteInclude ? undefined : readTrackedFilesForRoot(root)
  if (tracked) {
    return {
      base,
      collected: globTrackedFiles(tracked, prefix, include, exclude),
      exclude,
      include,
    }
  }
  const matched = globSync([...include], { cwd, ignore: [...exclude] })
  const collected: string[] = []
  for (let i = 0, { length } = matched; i < length; i += 1) {
    const hit = matched[i]!
    collected.push(
      path.isAbsolute(hit)
        ? toUnixPath(path.relative(root, hit))
        : `${prefix}${toUnixPath(hit)}`,
    )
  }
  return {
    base,
    collected: collected.toSorted(),
    exclude,
    include,
  }
}
