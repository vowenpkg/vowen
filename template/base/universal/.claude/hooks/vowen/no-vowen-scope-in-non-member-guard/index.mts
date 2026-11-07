#!/usr/bin/env node
// Claude Code PreToolUse hook — no-keel-scope-in-non-member-guard.
//
// Blocks `git commit` when the subject carries the conventional scope
// `keel` — `chore(keel): …`, `fix(keel)!: …` — and the target repo's
// origin remote is NOT in the keel roster. The incident this codifies:
// a keel sweep treated a non-member clone under ~/projects as keel
// surface and landed a keel-convention commit there. A keel-scoped
// subject asserts "this is keel work", so a non-member origin means
// the tooling is aimed at the wrong repo — the commit-message shape is
// the clean, deterministic signal (the commit-message-format-guard
// precedent).
//
// Scoped, not absolute: only the exact scope `keel` fires; any other
// scope, an unscoped subject, or a non-conventional subject is out of
// scope. Fails OPEN when the origin remote is unresolvable — an
// unclassifiable repo must not block unrelated commits.
//
// Detection model mirrors no-non-keel-push-guard: resolve the TARGET
// directory (`git -C <dir>`, a leading `cd <dir> && …`, else the hook's
// cwd), read its origin remote, and block when the slug is outside the
// roster (.claude/skills/vowen/cascading-commits/lib/vowen-repos.json).
//
// Bypass: `Allow keel-scope-commit bypass` — the scoped form
// `Allow keel-scope-commit bypass: <repo>` is preferred; it authorizes
// exactly one repo.

import path from 'node:path'

import {
  extractCommitMessage,
  isGitCommit,
} from '../_shared/commit-command.mts'
import {
  acceptedScopedBypassPhrases,
  isKeelRepo,
  originOwnerRepo,
  originSlug,
} from '../_shared/vowen-repos.mts'
import { extractGitCwd } from '../_shared/git-cwd.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'

// Pre-flight triggers: the guard can only block a `git commit`, and that
// detection requires the literal `commit` token — safe to gate on.
export const triggers: readonly string[] = ['commit']

const BYPASS_PHRASE = 'Allow keel-scope-commit bypass'
const BYPASS_PHRASE_PREFIX = 'Allow keel-scope-commit bypass:'

// Conventional subject whose scope is exactly `keel`:
// `<type>(keel): …` or `<type>(keel)!: …`.
const KEEL_SCOPE_RE = /^[a-z]+\(keel\)!?:/

/**
 * True when the commit subject's conventional scope is exactly `keel`.
 * Pure; exported for tests.
 */
export function hasKeelScope(subject: string): boolean {
  return KEEL_SCOPE_RE.test(subject)
}

export const check = bashGuard((command, payload) => {
  if (!isGitCommit(command)) {
    return undefined
  }
  const message = extractCommitMessage(command)
  if (!message) {
    return undefined
  }
  const subject = message.split(/\r?\n/, 1)[0] ?? ''
  if (!hasKeelScope(subject)) {
    return undefined
  }

  const dir = extractGitCwd(command, { subcommand: 'commit' })
  const slug = originSlug(dir)
  // Fail open: no resolvable origin slug → can't classify, allow.
  if (!slug) {
    return undefined
  }
  if (isKeelRepo(slug)) {
    return undefined
  }

  const targets = [slug, originOwnerRepo(dir), path.basename(dir)]
  if (
    payload.transcript_path &&
    bypassPhrasePresent(
      payload.transcript_path,
      acceptedScopedBypassPhrases(BYPASS_PHRASE, targets),
    )
  ) {
    return undefined
  }

  return block(
    [
      `no-keel-scope-in-non-member-guard: keel-scoped commit in a non-member repository - \`${slug}\` is not in the keel roster (keel-repos.json).`,
      `where: ${dir} - subject: "${subject}"`,
      `fix: verify you're in the right repo (\`git -C ${dir} remote get-url origin\`), or type \`${BYPASS_PHRASE_PREFIX} ${slug}\` (bare "${BYPASS_PHRASE}" also accepted).`,
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['keel-scope-commit'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  global: true,
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
