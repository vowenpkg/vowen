#!/usr/bin/env node
// Claude Code PreToolUse hook — vowen-membership-claim-guard.
//
// A repository is a vowen member only when its canonical owner/repo appears in
// vowen-repos.json. Block positive prose claims that contradict that roster.

import { isVowenOwnerRepo } from '../_shared/vowen/repos.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { verdictLine } from '../_shared/verdict.mts'

const REPO_REF_RE = /\b(?<owner>[A-Za-z0-9_.-]+)\/(?<repo>[A-Za-z0-9_.-]+)\b/gu
// A claim uses "is/as", with an optional article, before "vowen member".
const MEMBER_CLAIM_RE = /\b(?:as|is)\s+(?:a\s+)?vowen\s+member\b/iu
// Negation between "is/as" and the optional article identifies a correction.
const NEGATED_MEMBER_CLAIM_RE =
  /\b(?:as|is)\s+not\s+(?:a\s+)?vowen\s+member\b/iu

export interface MembershipClaim {
  readonly ownerRepo: string
  readonly line: number
}

export function findOutOfRosterMembershipClaims(
  text: string,
): MembershipClaim[] {
  const claims: MembershipClaim[] = []
  const lines = text.split(/\r?\n/u)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!MEMBER_CLAIM_RE.test(line) || NEGATED_MEMBER_CLAIM_RE.test(line)) {
      continue
    }
    REPO_REF_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = REPO_REF_RE.exec(line)) !== null) {
      const ownerRepo = `${match.groups?.['owner'] ?? ''}/${match.groups?.['repo'] ?? ''}`
      if (ownerRepo && !isVowenOwnerRepo(ownerRepo)) {
        claims.push({ ownerRepo, line: index + 1 })
      }
    }
  }
  return claims
}

export const check = editGuard((_filePath, content) => {
  if (!content) {
    return undefined
  }
  const claims = findOutOfRosterMembershipClaims(content)
  if (!claims.length) {
    return undefined
  }
  const first = claims[0]!
  return block(
    verdictLine(
      'block',
      'vowen-membership-claim-guard',
      `"${first.ownerRepo}" is not in the vowen roster - describe it as an external repository or add it to vowen-repos.json first.`,
    ),
  )
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'MultiEdit', 'Write'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
