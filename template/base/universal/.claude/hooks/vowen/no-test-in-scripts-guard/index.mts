#!/usr/bin/env node
// Claude Code PreToolUse hook — no-test-in-scripts-guard.
//
// Blocks Edit/Write that create a `*.test.*` file anywhere under `scripts/`.
// Tests live under `test/` (test/unit/, test/isolated/, …). `scripts/` is for
// scripts. A test under `scripts/**` is INVISIBLE to the vitest runner — the
// keel `.config/repo/vitest.config.mts` excludes `scripts/**/test/**`, and no
// other runner picks it up — so it silently never runs (false confidence:
// written, green-looking, never executed).
//
// The same invisibility applies to the cascaded co-located trees — the oxlint
// plugin's per-rule `.config/vowen/oxlint-plugin/vowen/<id>/test/`,
// `.claude/hooks/**/test/`, `.git-hooks/**/test/`: the cascaded vitest config
// excludes those too, and they ship to members + the release as dead weight no
// member can run. So keel-only hook/lint-rule/git-hook tests live under
// `test/repo/{unit,integration,e2e}/` (vitest), NOT co-located. That is gated
// by the `cascaded-keel-trees-have-no-tests` check; this guard covers the
// `scripts/` case. See docs/vowen/agents.md/test-layout.md.
//
// Incident: 2026-06-04 the keel had 11 scripts/vowen/test/*.test.mts +
// 22 scripts/repo/commit-cascade/test/*.test.mts suites that imported
// node:test and never ran in CI — the cascade engine's own tests were dead.
// Moving them to test/unit/ (vitest) surfaced a real regression (a
// lock-step-refs-resolve regex that had gone all-non-capturing). This guard
// stops the pattern recurring at edit time.
//
// Reusable test helpers belong in `test/vowen/_shared/lib/`, not a
// `scripts/**/test/helpers.mts`.
//
// Exit codes: 0 — pass; 2 — block. Fails open on any throw.

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'

// A `*.test.*` file (test.mts/ts/js/mjs/cjs/tsx/jsx) sitting under a `scripts/`
// dir at any depth. Path normalized to `/` first so the regex stays
// single-separator.
const TEST_IN_SCRIPTS_RE = /(?:^|\/)scripts\/.*\.test\.[a-z]+$/

// A `scripts/` SUBFOLDER of a test tree (test/scripts/vowen/…) is
// runner-visible and exempt — the guard targets tests co-located under a
// top-level scripts/ tree, not test suites organized by subject.
const TEST_TREE_SCRIPTS_RE = /(?:^|\/)test\/(?:.*\/)?scripts\//

export function isTestInScripts(filePath: string): boolean {
  const norm = normalizePath(filePath)
  return TEST_IN_SCRIPTS_RE.test(norm) && !TEST_TREE_SCRIPTS_RE.test(norm)
}

export const check = editGuard((filePath, _content, _payload) => {
  if (!isTestInScripts(filePath)) {
    return undefined
  }
  return block(
    [
      'no-test-in-scripts-guard: test file created under scripts/ - vitest excludes scripts/** so it silently never runs.',
      `where: ${normalizePath(filePath)}`,
      'fix: move it to test/unit/<name>.test.mts (hook/lint-rule tests go under test/repo/{unit,integration,e2e}/).',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['test-in-scripts'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
