/**
 * @file Vowen-canonical coverage defaults — the shape every socket-* repo
 *   shares. Repos layer their own include/exclude/threshold deltas on top via
 *   the `coverage` section of the ONE per-repo settings file,
 *   `.config/repo/vowen.json`, resolved by
 *   `resolveCoverageConfig()`. Do NOT add repo-specific paths here; anything in
 *   this file syncs to every vowen repo.
 */

import { isGeneratedPath } from '../.vowen/scripts/constants/generated-globs.mts'

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { globSync as nodeGlobSync, statSync } from 'node:fs'
import { normalizePath } from '../.vowen/scripts/paths/normalize.mts'
import type { CoverageOptions } from 'vitest/node'

import {
  COVERAGE_SCRATCH_VITEST_DIR,
  REPO_ROOT,
} from '../.vowen/scripts/paths.mts'

function globSync(
  patterns: string | readonly string[],
  options: {
    cwd: string
    ignore?: readonly string[]
    dot?: boolean
    onlyFiles?: boolean
  },
): string[] {
  const found = new Set<string>()
  for (const pattern of Array.isArray(patterns) ? patterns : [patterns]) {
    for (const match of nodeGlobSync(pattern, {
      cwd: options.cwd,
      exclude: entry =>
        (options.ignore ?? []).some(ignore => path.matchesGlob(entry, ignore)),
    })) {
      const name = String(match)
      if (
        options.onlyFiles &&
        !statSync(path.join(options.cwd, name)).isFile()
      ) {
        continue
      }
      found.add(name)
    }
  }
  return [...found]
}

/**
 * Vowen-shared coverage base. Excludes cover the dirs every vowen repo has
 * (node_modules, dist, test, scripts, perf, external bundles). Repo-specific
 * deltas live in the `coverage` section of the repo's settings file
 * (.config/repo/vowen.json).
 */
export const baseVowenCoverageConfig: CoverageOptions = {
  clean: true,
  exclude: [
    '**/*.config.*',
    '**/node_modules/**',
    '**/[.]**',
    '**/*.d.{ts,mts,cts}',
    '**/virtual:*',
    'coverage/**',
    'test/**',
    // A workspace package's own test dir, which `test/**` (repo-rooted) misses.
    '**/test/**',
    'perf/**',
    'dist/**',
    '**/dist/**',
    '**/{dist,build,out}/**',
    'src/external/**',
    'dist/external/**',
    '**/external/**',
    'src/types.ts',
    'scripts/**',
  ],
  excludeAfterRemap: true,
  ignoreClassMethods: ['constructor'],
  include: ['src/**/*.{ts,mts,cts}'],
  provider: 'v8',
  // MONOREPO NOTE: `packages/**` is NOT excluded here. In a workspace repo it
  // is source, not an artifact, and excluding it alongside dist/ and
  // node_modules/ made a passing threshold describe a fraction of the tree.
  // `resolveCoverageConfig()` widens `include` to the packages when the repo
  // declares `repo.type: "mono"`. See MONO_PACKAGE_INCLUDE.
  // Reporters are CI-gated. `json` is always kept — the aggregate merge reads
  // coverage-final.json — as is the cheap `json-summary` (badge/threshold) and
  // the `text` console table. The EXPENSIVE artifact reporters (`html` writes
  // ~one page per source file, `lcov`, `clover`) only earn their keep in CI
  // (uploaded/inspected there); locally they dominate the coverage run's tail
  // for output nobody opens. Any non-empty CI value enables CI reporters.
  reporter: process.env['CI']
    ? ['text', 'json', 'json-summary', 'html', 'lcov', 'clover']
    : ['text', 'json', 'json-summary'],
  // Emit the coverage report even when tests FAIL. Vitest defaults this to
  // false, so a single failing, or flaky, test suppresses the ENTIRE
  // coverage-final.json — the cover runner then reads no in-process tier and
  // reports the aggregate as unavailable / undercounted (built from the
  // subprocess children tier alone). That turns any transient test failure
  // into a coverage-measurement failure, a second source of gate
  // nondeterminism. The run still fails on the test failure itself (non-zero
  // exit); this only keeps the measurement honest and stable.
  reportOnFailure: true,
  // Vitest tiers report into a THROWAWAY scratch dir (in os.tmpdir), not the
  // coverage home: `clean: true` wipes the whole reportsDirectory and the
  // reporter emits a fixed `coverage-final.json`, so the runner renames each
  // tier's result out to its flat `coverage-final.<tier>.json` in COVERAGE_DIR.
  // Using the scratch means the top-level `coverage/` never appears.
  reportsDirectory: COVERAGE_SCRATCH_VITEST_DIR,
  skipFull: false,
}

/**
 * Vowen-default cumulative threshold. A repo can override these in its own
 * coverage overlay when its bar is materially different — the vowen
 * default is the conservative starting point.
 */
export const baseVowenAggregateThresholds = {
  branches: 99,
  functions: 99,
  lines: 99,
  statements: 99,
}

/**
 * Repo-owned coverage overlay, read from the `coverage` section of the ONE
 * per-repo settings file, `.config/repo/vowen.json` (config
 * segregation — the same surface `vitest`, `cover`, and every other tunable
 * live in). A repo whose instrumentable code lives outside the vowen-default
 * `src/**` shape (the vowen: `template/**` + `scripts/repo/**`; a
 * monorepo: `packages/<name>/src/**`) declares its own set here instead of
 * forking the synced config.
 */
export interface RepoCoverageOverlay {
  readonly exclude?:
    | {
        readonly add?: string[] | undefined
        readonly remove?: string[] | undefined
      }
    | undefined
  readonly include?: string[] | undefined
}

// The settings file, canonical location first and the repo-root dotfile as the
// one fallback a member may ship — mirrors readVitestSettings in the sibling
// vitest.config.mts so the two configs read the same file family.
const SETTINGS_FILES = ['.config/repo/vowen.json', '.vowen.json'] as const

/**
 * The `coverage` section of the settings file. `settingsPath` overrides the
 * lookup for a unit test; production reads the SETTINGS_FILES in order and
 * stops at the first present. A torn or absent file, or an absent/ malformed
 * `coverage` key, degrades to the empty overlay (vowen base) — the same
 * fail-soft posture as readVitestSettings.
 */
export function readRepoCoverageOverlay(
  options?: { readonly settingsPath?: string | undefined } | undefined,
): RepoCoverageOverlay {
  const opts = { __proto__: null, ...options }
  const files = opts.settingsPath ? [opts.settingsPath] : SETTINGS_FILES
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    if (!existsSync(file)) {
      continue
    }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
        coverage?: RepoCoverageOverlay | undefined
      }
      const section = parsed?.coverage
      return section !== null &&
        typeof section === 'object' &&
        !Array.isArray(section)
        ? section
        : {}
    } catch {
      // A torn settings file must not kill the test run — fall back to the
      // vowen base (the same fail-soft posture as readVitestSettings).
      return {}
    }
  }
  return {}
}

/**
 * Vowen base + repo overlay (the settings file's `coverage` section), merged.
 * Overlay semantics: `include` REPLACES the
 * base include set when present (a repo with a different source shape needs a
 * different candidate set, not a union); `exclude.remove` filters entries out
 * of the base excludes (exact string match — vitest applies exclude over
 * include, so a base exclude like `scripts/**` must be removable); and
 * `exclude.add` appends repo-specific excludes.
 */
// The source dirs a workspace package keeps its implementation in. Scoped to
// `src`/`lib` rather than `packages/**` so a package's own scripts, fixtures,
// and generated output do not silently join the denominator.
export const MONO_PACKAGE_INCLUDE: readonly string[] = [
  'packages/*/src/**/*.{ts,mts,cts}',
  'packages/*/lib/**/*.{ts,mts,cts}',
]

/**
 * The repo layout declared in the same settings file the coverage overlay
 * comes from. `mono` means the tree keeps most of its source under
 * `packages/*`, so measuring only `src/**` would report a number about a
 * fraction of the repo.
 *
 * Derived rather than hand-listed: the declaration already exists for other
 * tooling, and a second place to say "this is a monorepo" is a second place to
 * forget.
 */
export function readRepoLayout(
  options?: { readonly settingsPath?: string | undefined } | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options }
  const files = opts.settingsPath ? [opts.settingsPath] : SETTINGS_FILES
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    if (!existsSync(file)) {
      continue
    }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
        repo?: { type?: string | undefined } | undefined
      }
      return parsed?.repo?.type
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * The include globs for a repo, widened to the workspace packages when the
 * repo declares itself a monorepo. An explicit overlay `include` still wins —
 * a repo that states its own scope means it.
 */
export function resolveCoverageInclude(
  overlayInclude: readonly string[] | undefined,
  layout: string | undefined,
): string[] | undefined {
  if (overlayInclude && overlayInclude.length > 0) {
    return [...overlayInclude]
  }
  const base = baseVowenCoverageConfig.include
  if (!base) {
    return undefined
  }
  return layout === 'mono' ? [...base, ...MONO_PACKAGE_INCLUDE] : [...base]
}

export function resolveCoverageTemplateAliases(config: {
  readonly exclude: readonly string[]
  readonly include: readonly string[]
  readonly repoRoot: string
}): string[] {
  const opts = { __proto__: null, ...config } as typeof config
  const prefix = 'template/base/universal/'
  const include = opts.include.map(entry => normalizePath(entry))
  const patterns = include.filter(entry => entry.startsWith(prefix))
  if (patterns.length === 0) {
    return [...opts.include]
  }
  const aliases = new Set(opts.include)
  const ignore = include
    .filter(entry => entry.startsWith('!'))
    .map(entry => entry.slice(1))
  for (const match of globSync(patterns, {
    cwd: opts.repoRoot,
    ignore: [...opts.exclude, ...ignore],
  })) {
    const canonical = normalizePath(match)
    const relative = canonical.slice(prefix.length)
    const canonicalFile = path.join(opts.repoRoot, canonical)
    const liveFile = path.join(opts.repoRoot, relative)
    try {
      if (readFileSync(canonicalFile).equals(readFileSync(liveFile))) {
        aliases.add(relative)
      }
    } catch {
      continue
    }
  }
  return [...aliases]
}

export function resolveCoverageConfig(
  options?:
    | {
        readonly repoRoot?: string | undefined
        readonly settingsPath?: string | undefined
      }
    | undefined,
): CoverageOptions {
  const opts = { __proto__: null, ...options } as typeof options
  const overlay = readRepoCoverageOverlay(options)
  const removals = new Set(overlay.exclude?.remove ?? [])
  const exclude = [
    ...(baseVowenCoverageConfig.exclude ?? []).filter(
      (g: string) => !removals.has(g),
    ),
    ...(overlay.exclude?.add ?? []),
  ]
  // `include` spreads conditionally: exactOptionalPropertyTypes forbids an
  // explicit `include: undefined` on CoverageOptions.
  const include = resolveCoverageInclude(
    overlay.include,
    readRepoLayout(options),
  )
  const buildGlob = '**/{dist,build,out}/**'
  if (exclude.includes(buildGlob)) {
    const candidateExcludes = exclude.map(pattern =>
      pattern === buildGlob ? '**/{dist,out}/**' : pattern,
    )
    const candidates = globSync(include ?? [], {
      cwd: opts?.repoRoot ?? REPO_ROOT,
      ignore: candidateExcludes,
      dot: true,
      onlyFiles: true,
    }).map(filename => normalizePath(filename))
    if (
      candidates.some(
        filename => filename.includes('/build/') && !isGeneratedPath(filename),
      )
    ) {
      exclude.splice(
        0,
        exclude.length,
        ...candidateExcludes,
        ...candidates.filter(isGeneratedPath),
      )
    }
  }

  return {
    ...baseVowenCoverageConfig,
    exclude,
    ...(include
      ? {
          include: resolveCoverageTemplateAliases({
            exclude,
            include,
            repoRoot: opts?.repoRoot ?? REPO_ROOT,
          }),
        }
      : {}),
  }
}
