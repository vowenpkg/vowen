/*
 * @file Single source of truth for GENERATED / VENDORED paths — trees that are
 *   build output or someone else's source, never hand-written repo source.
 *
 *   One list, consumed by every ignore surface so they can't drift apart:
 *     - lint  — `.config/vowen/oxlint.config.mts` spreads GENERATED_GLOBS into
 *               ignorePatterns.
 *     - test  — `.config/repo/vitest.config.mts` spreads them into `exclude`
 *               (discovery), and `scripts/vowen/test.mts` filters the staged
 *               set through `isGeneratedPath()` before `vitest related` so a
 *               tracked multi-MB generated blob (e.g. a base64-embedded wasm)
 *               can't hang the pre-commit run by being transformed as a graph
 *               input.
 *     - format / git — `.config/vowen/.prettierignore` and `.gitignore` are
 *               static formats; `scripts/vowen/check/generated-globs-are-consistent.mts`
 *               asserts they cover every entry here rather than re-listing it.
 *
 *   Repo-specific generated dirs (e.g. a parser's `pkg-node/`) are added via the
 *   existing per-repo overlays (oxlint `opts.ignorePatterns`, the repo
 *   `.gitignore`), not here — this list is the keel-general floor.
 */

/**
 * `**`/``-anchored globs for the config consumers (oxlint ignorePatterns,
 * vitest exclude). Anchored at any depth so they match in a monorepo's
 * sub-packages.
 */
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export const GENERATED_GLOBS: readonly string[] = [
  '**/build/**',
  '**/dist/**',
  '**/out/**',
  '**/target/**',
  '**/test/fixtures/**',
  '**/upstream/**',
]

export const AUTHORED_BUILD_IGNORE_EXCEPTIONS: readonly string[] = [
  '!**/scripts/vowen/build/**/',
  '!**/scripts/vowen/build/**/*.mts',
  '!**/scripts/repo/build/**/',
  '!**/scripts/repo/build/**/*.mts',
]

export const NEVER_GATED_SEGMENTS: ReadonlySet<string> = new Set([
  // `.cache/` holds per-checkout runtime state the keel writes and reaps
  // (reaped hook trees, snapshot blobs, tool downloads). Gating it reports
  // findings in bytes no author wrote and the next reap deletes.
  '.cache',
  'build',
  'coverage',
  'dist',
  'external',
  'fixtures',
  'out',
  'target',
  'third_party',
  'upstream',
  'vendor',
])

export const GENERATED_HOOK_SHARED_BASENAMES: ReadonlySet<string> = new Set([
  'dispatch-launcher',
  'dispatch-launcher.exe',
  'dispatch-manifest.generated.json',
  'dispatch-table.excluded.generated.mts',
  'dispatch-table.generated.mts',
  'dispatch-table.snapshot.generated.mts',
  'index.cjs',
  'node.path',
  'snapshot-blob.path',
  'validators.generated.mts',
])

export const GENERATED_SOURCE_GLOBS: readonly string[] = [
  '**/*.generated.cjs',
  '**/*.generated.cts',
  '**/*.generated.js',
  '**/*.generated.json',
  '**/*.generated.mjs',
  '**/*.generated.mts',
  '**/*.generated.ts',
  '**/template/generated/**',
]

const GENERATED_ARTIFACT_SUFFIXES = GENERATED_SOURCE_GLOBS.filter(pattern =>
  pattern.startsWith('**/*.generated.'),
).map(pattern => pattern.slice(4))

export function isGeneratedArtifactName(filePath: string): boolean {
  const basename = path.posix.basename(normalizePath(filePath))
  return GENERATED_ARTIFACT_SUFFIXES.some(suffix => basename.endsWith(suffix))
}

export function isGeneratedSourcePath(filePath: string): boolean {
  const normalized = normalizePath(filePath)
  return (
    isGeneratedArtifactName(normalized) ||
    normalized === 'template/generated' ||
    normalized.startsWith('template/generated/') ||
    normalized.includes('/template/generated/')
  )
}

export function withAuthoredBuildExceptions(
  patterns: readonly string[],
): string[] {
  if (!patterns.includes('**/build/**')) {
    return [...patterns]
  }
  const floor = [
    ...GENERATED_SOURCE_GLOBS,
    ...[...GENERATED_HOOK_SHARED_BASENAMES].map(
      basename => `**/.claude/hooks/vowen/_shared/${basename}`,
    ),
    ...[...NEVER_GATED_SEGMENTS]
      .filter(segment => segment !== 'build')
      .map(segment => `**/${segment}/**`),
    '**/node_modules/**',
    '**/*.d.ts',
    '**/*.d.mts',
    '**/*.d.cts',
  ]
  const floorSet = new Set(floor)
  return [
    ...patterns.filter(
      pattern => pattern !== '**/build/**' && !floorSet.has(pattern),
    ),
    '**/build/**',
    ...AUTHORED_BUILD_IGNORE_EXCEPTIONS,
    '**/build/**/build/**',
    '**/build/**/*.d.mts',
    ...floor,
  ]
}

export function isAuthoredBuildSegment(
  segments: readonly string[],
  index: number,
): boolean {
  const filename = segments.at(-1) ?? ''
  return (
    segments[index] === 'build' &&
    segments[index - 2] === 'scripts' &&
    (segments[index - 1] === 'keel' || segments[index - 1] === 'repo') &&
    filename.endsWith('.mts') &&
    !filename.endsWith('.d.mts')
  )
}

/**
 * Path segments that mark a generated/vendored tree. Used by the segment-wise
 * matcher below (dependency-free — no glob library on the hot pre-commit path).
 */
const GENERATED_SEGMENTS: ReadonlySet<string> = new Set([
  'build',
  'dist',
  'out',
  'target',
  'upstream',
])

/**
 * True when `filePath` lives inside a generated/vendored tree. Normalizes
 * backslashes first (Windows-safe), then checks path segments — so
 * `a/dist/b.js`, `dist/b.js`, and `pkg/upstream/x` all match, but a source file
 * merely NAMED `dist.ts` does not. Also matches the `test/fixtures/` pair and a
 * couple of always-generated file kinds.
 */
export function isGeneratedPath(filePath: string): boolean {
  const normalized = normalizePath(filePath)
  if (isGeneratedSourcePath(normalized)) {
    return true
  }
  if (
    normalized.includes('/test/fixtures/') ||
    normalized.startsWith('test/fixtures/')
  ) {
    return true
  }
  if (normalized.endsWith('.wasm') || normalized.endsWith('.tsbuildinfo')) {
    return true
  }
  const segments = normalized.split('/')
  for (let i = 0, { length } = segments; i < length; i += 1) {
    if (
      GENERATED_SEGMENTS.has(segments[i]!) &&
      !isAuthoredBuildSegment(segments, i)
    ) {
      return true
    }
  }
  return false
}
