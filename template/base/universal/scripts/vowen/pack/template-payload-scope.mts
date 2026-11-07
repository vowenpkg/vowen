/**
 * @file Template code-payload lint scope — the `template/base/universal/`
 *   sources of the keel-canonical cascade payload, and the ignore floor their
 *   dedicated oxlint pass runs with. The canonical `ignorePatterns` exclude the
 *   LIVE cascaded mirrors with `**∕`-anchored globs (`**∕scripts/vowen/**`,
 *   `**∕.claude`, `**∕.config/vowen/**`, …) because downstream repos consume
 *   them as opaque tooling — but those any-depth globs ALSO match the template
 *   SOURCE paths, so the one place the code CAN be fixed was silently skipped
 *   by every default lint gate (oxlint's CLI `--ignore-pattern` has no working
 *   `!` re-include, so the exclusion can't be negated in place). The runners in
 *   `lint-runners.mts` give these dirs a dedicated oxlint pass with the same
 *   canonical config so their files lint exactly as their live equivalents:
 *   every keel override glob and per-rule filename matcher is `**∕`-anchored,
 *   so `template/base/universal/scripts/vowen/x.mts` scopes identically to
 *   `scripts/vowen/x.mts`. Member repos have no `template/base/universal/`, so
 *   everything here resolves to a no-op there.
 */

import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  GENERATED_GLOBS,
  withAuthoredBuildExceptions,
} from '../constants/generated-globs.mts'

// Each entry is a subtree the canonical ignores fully shadow — keep in
// lock-step with the `#keel-canonical-begin` ignore block in
// `.config/vowen/oxlintrc.json` so nothing is linted twice. Fixtures/docs/
// static template assets are NOT listed; they stay unlinted. One rule is
// carved out for these dirs in the canonical config's overrides block:
// `keel/max-file-lines` is off at the template payload tier, matching the
// dogfood config's standing scripts-and-infra exemption (the payload is
// single-file-per-hook by design and predates the cap; splitting load-bearing
// hooks is a refactor campaign, not lint debt) — the carve-out globs there
// mirror this list.
export const TEMPLATE_PAYLOAD_DIRS: readonly string[] = [
  'template/base/universal/.claude',
  'template/base/universal/.config/vowen',
  'template/base/universal/.git-hooks',
  'template/base/universal/scripts/vowen',
  'template/base/universal/test/vowen/_shared',
  'template/base/universal/test/vowen/scripts',
]

// Ignore floor for the template-payload pass. The canonical ignore list can't
// be reused wholesale (its keel-canonical mirror globs are exactly what
// swallowed the payload), so this is the generated/vendored floor that must
// still hold INSIDE the payload dirs: the shared generated-tree globs, deps +
// declaration junk, and the built hook-dispatch bundles (same set the dogfood
// config excludes — they're rolldown output, not source).
export const TEMPLATE_PAYLOAD_IGNORES: readonly string[] = [
  ...withAuthoredBuildExceptions(GENERATED_GLOBS),
  '**/node_modules',
  '**/test/fixtures',
  '**/*.d.ts',
  '**/.claude/hooks/vowen/_dist/**',
  '**/.claude/hooks/vowen/index.cjs',
  '**/.claude/hooks/vowen/_dist/keel-pack.excluded.generated.cjs',
  '**/.claude/hooks/vowen/_dist/keel-pack.snapshot.generated.cjs',
  '**/wasm_exec.js',
]

/**
 * True when `file` (repo-relative) lives inside a template code-payload dir —
 * i.e. it is the SOURCE of a keel-canonical cascaded file and must lint in
 * the default gates even though the canonical ignores shadow its path.
 */
export function isTemplatePayloadPath(file: string): boolean {
  const normalized = normalizePath(file)
  for (let i = 0, { length } = TEMPLATE_PAYLOAD_DIRS; i < length; i += 1) {
    const dir = TEMPLATE_PAYLOAD_DIRS[i]!
    if (normalized === dir || normalized.startsWith(`${dir}/`)) {
      return true
    }
  }
  return false
}

/**
 * The template code-payload dirs that exist in this repo (keel: all of
 * them; member repos: none — the pass is skipped).
 */
export function templatePayloadLintPaths(): string[] {
  return TEMPLATE_PAYLOAD_DIRS.filter(dir => existsSync(dir))
}

const orderedIgnorePaths = new Map<string, string>()

/**
 * Re-emit `patterns` as CLI `--ignore-pattern` args. A CLI glob matches by
 * full path, so a bare directory pattern (`**∕test/repo`) matches the dir
 * entry but NOT the files under it — unlike a config `ignorePatterns` entry,
 * which prunes the whole subtree. Emit both the bare pattern (dir entry + file
 * patterns like `**∕*.d.ts`) and a `/**` recursion variant, subtree contents
 * unless it already recurses. The extra `/**` on a file pattern matches
 * nothing — harmless. `#…`-prefixed keel-canonical markers are gitignore
 * comments and are dropped.
 */
export function toIgnorePatternArgs(patterns: readonly unknown[]): string[] {
  if (
    patterns.some(
      pattern => typeof pattern === 'string' && pattern.startsWith('!'),
    )
  ) {
    const body = patterns
      .filter((pattern): pattern is string => typeof pattern === 'string')
      .join('\n')
    let filename = orderedIgnorePaths.get(body)
    if (!filename) {
      const directory = mkdtempSync(
        path.join(os.tmpdir(), 'keel-oxlint-ignore-'),
      )
      filename = path.join(directory, '.eslintignore')
      writeFileSync(filename, `${body}\n`)
      orderedIgnorePaths.set(body, filename)
    }
    return ['--ignore-path', filename]
  }
  const args: string[] = []
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const pattern = patterns[i]
    if (typeof pattern !== 'string' || !pattern || pattern.startsWith('#')) {
      continue
    }
    args.push('--ignore-pattern', pattern)
    if (!pattern.endsWith('/**') && !pattern.endsWith('/*')) {
      args.push('--ignore-pattern', `${pattern}/**`)
    }
  }
  return args
}

/**
 * CLI ignore args for the template-payload pass: the payload ignore FLOOR
 * only, never the canonical mirror globs (which are exactly what shadowed the
 * payload source).
 */
export function templatePayloadIgnoreArgs(): string[] {
  return toIgnorePatternArgs(TEMPLATE_PAYLOAD_IGNORES)
}
