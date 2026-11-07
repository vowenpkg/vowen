#!/usr/bin/env node
// Claude Code PreToolUse hook — prefer-async-spawn-guard.
//
// Blocks Edit/Write tool calls that import from `node:child_process`
// (or bare `child_process`). The keel routes every subprocess through
// `@fleet/lib-stable/process/spawn/child`:
//
//   - async `spawn` over `spawnSync`, sync freezes the runner,
//   - a typed `SpawnError` + `isSpawnError` guard,
//   - an array-of-args contract that avoids `execSync`'s shell-injection
//     surface.
//
// Mirrors the commit-time `keel/prefer-async-spawn` +
// `keel/prefer-spawn-over-execsync` oxlint rules, catching the import at
// edit time so the agent never writes the wrong shape (the original
// incident: a script imported `{ spawnSync } from 'node:child_process'`,
// which the lint rule would only have caught at commit).
//
// Reads a Claude Code PreToolUse JSON payload:
//   { "tool_name": "Edit"|"Write",
//     "tool_input": { "file_path": "...", "content"|"new_string": "..." } }
//
// Fails open on malformed payloads.
//
// Bypass, per call: user types `Allow async-spawn bypass`.

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'
import { isRepoTestHome } from '../_shared/repo-test-home.mts'
import { verdictLine } from '../_shared/verdict.mts'

interface Finding {
  readonly line: number
  readonly text: string
}

const BYPASS_PHRASE = 'Allow async-spawn bypass'

// `import ... from 'node:child_process'` / `'child_process'` (static import
// or re-export), and `require('node:child_process')`. Quote style and the
// `node:` prefix both tolerated. Matched per-line.
const CHILD_PROCESS_IMPORT_RE =
  /\b(?:export|import)\b[^\n]*\bfrom\s*['"](?:node:)?child_process['"]/
const CHILD_PROCESS_REQUIRE_RE =
  /\brequire\s*\(\s*['"](?:node:)?child_process['"]\s*\)/

/**
 * Files where importing `node:child_process` is legitimate: this hook's own
 * files, the oxlint rules that match the banned shapes, the markdownlint
 * self-skip shim (a `.mjs` rule loaded by markdownlint-cli2, which can't await
 * the async lib wrapper, so its documented fallback is the sync builtin), and
 * the pre-pnpm bootstrap `.mjs` provisioners under `scripts/vowen/setup/`.
 * Those install pnpm itself on a bare machine BEFORE node_modules exists, so
 * `@fleet/lib`'s async `spawn` wrapper isn't on disk to import — the
 * sync builtin is the only option, same constraint as the markdownlint shim;
 * each carries an `oxlint-disable keel/prefer-async-spawn` documenting it.
 */
export function isExemptPath(filePath: string): boolean {
  const normalizedFilePath = normalizePath(filePath)
  return (
    normalizedFilePath.includes('/_internal/') ||
    normalizedFilePath.includes('/dist/') ||
    normalizedFilePath.includes('/build/') ||
    normalizedFilePath.includes('/node_modules/') ||
    normalizedFilePath.includes(
      '/.claude/hooks/vowen/prefer-async-spawn-guard/',
    ) ||
    // The two spawn rules live at .config/vowen/oxlint-plugin/vowen/<id>/ (index.mts +
    // test/), embedding the banned execSync/spawnSync shape as rule data; the
    // per-rule dir prefix exempts both files at once.
    normalizedFilePath.includes(
      '/.config/vowen/oxlint-plugin/vowen/prefer-async-spawn/',
    ) ||
    normalizedFilePath.includes(
      '/.config/vowen/oxlint-plugin/vowen/prefer-spawn-over-execsync/',
    ) ||
    normalizedFilePath.includes(
      '/.config/vowen/markdownlint-rules/_shared/keel-self-skip.',
    ) ||
    // Pre-pnpm bootstrap .mjs provisioners (scripts/vowen/setup/{lib/,*}.mjs):
    // run before node_modules exists, so the lib spawn wrapper isn't importable
    // yet. Scoped to `.mjs` so the dir's `.mts` steps stay guarded.
    (normalizedFilePath.includes('/scripts/vowen/setup/') &&
      normalizedFilePath.endsWith('.mjs')) ||
    // The dep-0 bootstrap (bootstrap/vowen.mjs, bootstrap/prepare.mts) is the
    // fetcher that runs before any dependency exists — same constraint as the
    // setup provisioners above, so the sync builtin is its only spawn option.
    /(?:^|\/)bootstrap\//.test(normalizedFilePath) ||
    isRepoTestHome(filePath)
  )
}

// An oxlint suppression for the rules this hook fronts, in either spelling:
// `oxlint-disable-next-line keel/prefer-async-spawn` on the line above, or a
// file-wide `oxlint-disable keel/prefer-async-spawn`. Both rule ids count,
// because the hook stands in for both.
const SUPPRESSION_RE =
  /oxlint-disable(?:-next-line)?\s+socket\/prefer-(?:async-spawn|spawn-over-execsync)\b/

export function findChildProcessImports(text: string): Finding[] {
  const findings: Finding[] = []
  const lines = text.split(/\r?\n/)
  // A file-wide disable suppresses every line, the same as oxlint's own.
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (
      /oxlint-disable\s+socket\/prefer-(?:async-spawn|spawn-over-execsync)\b/.test(
        line,
      )
    ) {
      return findings
    }
  }
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (
      CHILD_PROCESS_IMPORT_RE.test(line) ||
      CHILD_PROCESS_REQUIRE_RE.test(line)
    ) {
      // Honor a preceding disable-next-line. Without this the hook blocks a
      // write oxlint would pass, so the two enforcers disagree and the file
      // becomes uneditable by the tool while staying green in the gate.
      const previous = i > 0 ? lines[i - 1]! : ''
      if (SUPPRESSION_RE.test(previous)) {
        continue
      }
      findings.push({ line: i + 1, text: line.trim() })
    }
  }
  return findings
}

export const check = editGuard(
  (filePath, content, payload) => {
    if (isExemptPath(filePath)) {
      return undefined
    }
    // Only police JS/TS source.
    if (!/\.(?:c|m)?[jt]sx?$/.test(filePath)) {
      return undefined
    }

    const text = content ?? ''
    if (!text) {
      return undefined
    }

    const findings = findChildProcessImports(text)
    if (findings.length === 0) {
      return undefined
    }

    // Low-risk convention guard, oxlint rules backstop it — `bypass` optional.
    if (
      bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE, {
        optionalSuffix: true,
      })
    ) {
      return undefined
    }

    const lines = findings
      .map(f => `  ${filePath}:${f.line}  ${f.text}`)
      .join('\n')
    return block(
      verdictLine(
        'block',
        'prefer-async-spawn-guard',
        `refusing to import from 'node:child_process' - use the keel wrapper.\n`,
      ) +
        `${lines}\n` +
        `fix: import { spawn } from '@fleet/lib-stable/process/spawn/child' (async \`spawn\`; the lib \`spawnSync\` only when sync semantics are genuinely required).\n` +
        `${BYPASS_PHRASE}\n`,
    )
  },
  { keelOnly: true },
)

export const hook = defineHook({
  bypass: ['async-spawn'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})
void runHook(hook, import.meta.url)
