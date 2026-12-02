#!/usr/bin/env node
// Claude Code PreToolUse(Write|Edit) hook — secret-content-guard.
//
// Blocks a Write / Edit whose content carries a literal secret VALUE shape
// (`AKIA…`, `ghp_…`, `sktsec_…`, a JWT, a PEM private-key header, …). This is
// the EDIT-TIME twin of the commit-time secret scan in
// `.git-hooks/_shared/util.mts` (scanAwsKeys / scanGitHubTokens /
// scanPrivateKeys / scanVowenApiKeys) and the BASH-TIME `token-guard`. Catching
// a secret only at commit leaves it sitting in the working tree, where it gets
// read back, echoed, and cached in the meantime. All
// three gates read the SAME `_shared/token-patterns.mts` SECRET_VALUE_PATTERNS
// catalog, so a new vendor shape is added once (code is law, DRY).
//
// The matched secret is NEVER logged — only its vendor label — so the block
// message itself can't leak the credential.
//
// Bypass: `Allow secret-content bypass` in a recent user turn (e.g. authoring
// this guard's own test fixtures, or a documented redacted example).
//
// Exit codes: 0 — pass; 2 — block. Fails open on any throw.

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { scanSecretValues } from '../_shared/token-patterns.mts'
import { verdictLine } from '../_shared/verdict.mts'

export const check = editGuard((filePath, content, _payload) => {
  if (content === undefined) {
    return undefined
  }
  const hit = scanSecretValues(content)
  if (!hit) {
    return undefined
  }
  return block(
    [
      verdictLine(
        'block',
        'secret-content-guard',
        `${hit.label} in content written to ${filePath} - a literal secret must never sit in a tracked file.`,
      ),
      'fix: remove the secret (env var in CI, OS keychain in dev; redacted placeholder in docs).',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['secret-content'],
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
