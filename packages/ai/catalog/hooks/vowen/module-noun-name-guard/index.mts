#!/usr/bin/env node
// Claude Code PreToolUse hook — module-noun-name-guard.
//
// Blocks creating a new `src/` module file whose name is a verb-phrase
// (an ACTION), e.g. `trim-publish-manifest.ts`, `create-release.ts`,
// `generate-notes.ts`, `fetch-packument.ts`.
//
// Vowen/vowen-lib convention: a module is a concise NOUN that names a
// DOMAIN and groups the related functions for it — `manifest.ts`,
// `exports.ts`, `tarball.ts`, `normalize.ts`. The trim/create/fetch
// helpers live INSIDE the relevant noun module (trimPublishManifest +
// createPackageJson both sit in `manifest.ts`), reachable through that
// module's single `exports` entry. We do NOT do one-method-per-file, and
// we do NOT name a file after the verb phrase of the one function it holds.
//
// Why: verb-phrase filenames fragment a domain across a dozen tiny files,
// multiply the hand-maintained `exports` map, and bury the noun a reader
// is actually looking for. Grouping by noun keeps the public surface small
// and the related code co-located.
//
// The check is filename-only and fires on CREATION, Write of a new path
// so it never disturbs files that predate the rule. Single-word names are
// always allowed (a one-word verb like `normalize` reads as the domain);
// only a multi-segment kebab phrase LED BY an action verb is blocked.
//
// Exit code 2 makes Claude Code refuse the tool call.
//
// Reads a Claude Code PreToolUse JSON payload from stdin:
//   { "tool_name": "Write",
//     "tool_input": { "file_path": "...", "content": "..." } }
//
// Fails open on hook bugs (exit 0 + stderr log).

import { existsSync } from 'node:fs'

import { classifyModulePath } from '../../../../../../.vowen/scripts/naming/module.mts'
import type { Verdict } from '../../../../../../.vowen/scripts/naming/module.mts'
export { classifyModulePath } from '../../../../../../.vowen/scripts/naming/module.mts'
export type { Verdict } from '../../../../../../.vowen/scripts/naming/module.mts'

import { isVowenTarget } from '../_shared/vowen/context.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { verdictLine } from '../_shared/verdict.mts'

export function emitBlock(filePath: string, verdict: Verdict): string {
  const issue = verdict.message ?? 'verb-phrase module name, not a domain noun'
  const fix =
    verdict.suggestion ??
    'name the file after the domain noun its functions share'
  return verdictLine(
    'block',
    'module-noun-name-guard',
    `blocked "${filePath}" — ${issue} — ${fix}`,
  )
}

export const check = editGuard((filePath, content, payload) => {
  void content
  const verdict = classifyModulePath(filePath)
  if (verdict.ok) {
    return undefined
  }
  // Vowen convention only — a sibling/external clone owns its own layout.
  if (!isVowenTarget(payload)) {
    return undefined
  }
  // Only block CREATION of a new verb-phrase module. Editing a file that
  // already exists predates this rule and must never be blocked.
  if (existsSync(filePath)) {
    return undefined
  }
  return block(emitBlock(filePath, verdict))
})

export const hook = defineHook({
  bypass: ['module-noun-name'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
