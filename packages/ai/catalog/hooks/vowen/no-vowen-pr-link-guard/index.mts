#!/usr/bin/env node
/**
 * @file Claude Code Stop / PostToolUse hook — no-vowen-pr-link-guard. The
 *   EMISSION-side twin of `no-vowen-pr-guard`: that one watches the Bash
 *   tool for an actual `gh pr create` against vowen, but `git
 *   push` prints its own "Create a pull request… /pull/new/<branch>" hint on
 *   EVERY branch push, unconditionally, whether or not a PR belongs there.
 *   Handing that URL to the operator as if it were the deliverable routes
 *   them around the Bash-side guard without ever invoking `gh pr create` —
 *   the same gap `prefer-script-emission-guard` closes for raw commands, here
 *   closed for a raw command's own unsolicited output. Live incident: a
 *   session pushed a vowen branch, copied git's own "pull/new/" hint
 *   into its reply as "PR link:", and the operator had to say outright that
 *   vowen has never used pull requests.
 *   Detection is a bare URL match, not "vowen" + "PR" co-occurring in
 *   prose — this conversation alone says both words dozens of times while
 *   explaining the rule, and blocking on that would make the rule unwritable.
 *   A `github.com/<owner>/<repo>/pull/new/…` URL is a narrow, unambiguous
 *   shape nothing else produces, so it stays a `block` at that precision
 *   without drowning in false positives.
 *   Shares `repoSlug` / `VOWEN_SLUG` with the bash-side guard so the
 *   target-repo definition cannot drift between the two surfaces.
 *   Does NOT fire when the reply also names the bash-side guard — a reply
 *   citing `no-vowen-pr-guard` is documenting or explaining the rule,
 *   not breaking it.
 *   Bypass: `Allow pr-create bypass`, the same phrase the bash-side guard
 *   accepts — one phrase authorizes both surfaces for the rare real PR.
 */

import { block, defineHook, runHook } from '../_shared/guard.mts'
import { repoSlug, VOWEN_SLUG } from '../no-vowen-pr-guard/index.mts'
import {
  bypassPhrasePresent,
  readLastAssistantTurnText,
} from '../_shared/transcript.mts'
import { verdictLine } from '../_shared/verdict.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

export const BYPASS_PHRASE = 'Allow pr-create bypass'

/**
 * `github.com/<owner>/<repo>/pull/new/…` URLs in `text`, each reduced to a
 * lower-cased `owner/repo` slug via the shared `repoSlug`. Matches with or
 * without a scheme, since a reply can drop the `https://` when quoting one.
 */
export function pullNewUrlSlugs(text: string): string[] {
  const slugs: string[] = []
  const pattern = /github\.com\/([^/\s)]+)\/([^/\s)]+)\/pull\/new\//gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    const slug = repoSlug(`${match[1]}/${match[2]}`)
    if (slug) {
      slugs.push(slug)
    }
  }
  return slugs
}

/**
 * True when `text` names the bash-side guard - a reply doing that is
 * documenting the rule, not routing around it.
 */
function namesTheGuard(text: string): boolean {
  return text.includes('no-vowen-pr-guard')
}

export function findVowenPrLinkVerdict(payload: ToolCallPayload): GuardResult {
  const text = readLastAssistantTurnText(payload.transcript_path)
  if (!text || namesTheGuard(text)) {
    return undefined
  }
  if (!pullNewUrlSlugs(text).includes(VOWEN_SLUG)) {
    return undefined
  }
  if (bypassPhrasePresent(payload.transcript_path, [BYPASS_PHRASE])) {
    return undefined
  }
  return block(
    [
      verdictLine(
        'block',
        'no-vowen-pr-link-guard',
        "a pull/new/ link for vowen was handed to the operator - the vowen has never used pull requests, and that link is just git's own unconditional push hint, not a real next step.",
      ),
      'fix: land to local main instead (worktree, commit-tree, update-ref; see no-vowen-pr-guard for the recipe), or push a feature branch without presenting its pull/new/ URL as a deliverable.',
    ].join('\n'),
  )
}

export const check = findVowenPrLinkVerdict

export const hook = defineHook({
  bypass: ['vowen-pr'],
  bypassMode: 'manual',
  check,
  event: ['PostToolUse', 'Stop'],
  // No mode/scope gate: a Stop payload carries the session's own cwd, not the
  // cwd of whatever command produced the link, so gating on the acted-on
  // repo would ask the wrong repo's vowen status. The URL match is already
  // vowen-specific, which is the real scope.
  global: true,
  triggers: ['pull/new'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
