#!/usr/bin/env node
// Claude Code PreToolUse hook — non-vowen-pr-issue-ask-guard.
//
// Blocks `gh issue create` / `gh release create` calls that target a
// repository NOT in the vowen roster. The canonical vowen rule: never
// auto-submit publicly-visible artifacts — issues, releases — to
// upstream / third-party repos without explicit user confirmation.
// Captured plan text + batched "do all N tasks" directives are NOT
// standing authorization to post under the user's gh identity.
//
// `gh pr create` is NOT covered here — `no-unasked-non-vowen-pr-guard`
// owns PR creation exclusively (direct subcommand + REST + GraphQL).
// Before this split, BOTH guards fired on one `gh pr create`, forcing
// the user through two differently-worded bypass phrases for the
// same action (2026-08-24 incident).
//
// 2026-05-28 incident: a captured-plan task said "file an oxfmt
// upstream issue" as one bullet. Working through the deferred list,
// I ran `gh issue create --repo oxc-project/oxc ...` without re-
// confirming. The user said "don't create an issue" but the bg `gh`
// call had already completed; the issue was live until closed
// post-hoc with an "opened in error" comment. This hook prevents
// the repeat.
//
// Detection:
//   - Fires on Bash commands containing `gh issue create` or
//     `gh release create` (direct subcommands). `gh pr create` is
//     `no-unasked-non-vowen-pr-guard`'s job.
//   - Also fires on REST POSTs: `gh api repos/{o}/{r}/issues` and
//     `gh api repos/{o}/{r}/releases` with an explicit `-X POST` or
//     with `-f`/`-F` fields (which make gh POST implicitly). An
//     explicit `-X GET` stays read-only. The endpoint path names the
//     target repo, so detection and target resolution come from the
//     same argument.
//   - Also fires on GraphQL `createIssue` / `createRelease` mutations
//     via `gh api graphql` — the mutation takes a repository node id,
//     not a slug, so the target falls back to the origin of the
//     directory the command runs in (and, unresolvable, fails OPEN
//     like the base case).
//   - Resolves the target repo via `--repo <owner>/<name>` flag
//     when present, otherwise via the REST endpoint path, otherwise
//     via `git remote get-url origin` from the resolved git cwd (same
//     priority order as `no-non-vowen-push-guard`: -C <dir>, then
//     `cd <dir> &&`, then process.cwd()).
//   - Blocks when the slug is not in VOWEN_REPO_NAMES.
//
// Bypass: `Allow non-vowen-publish bypass` typed verbatim in a
// recent user turn.
//
// Fails OPEN on resolution ambiguity (can't find the command, the
// dir, or the remote): better to under-block than to block a
// legitimate vowen issue/release when the shape is unfamiliar.

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import {
  acceptedScopedBypassPhrases,
  isVowenRepo,
  originSlug,
} from '../_shared/vowen/repos.mts'
import { extractGitCwd } from '../_shared/git/cwd.mts'
import { commandsFor, flagValue } from '../_shared/shell/command.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'

import type { Command } from '../_shared/shell/command.mts'

// Bare, session-wide form, kept as a fallback. The scoped form is
// preferred — it names the exact repo so authorization can't leak to an
// unrelated non-vowen publish later in the session.
const BYPASS_PHRASE = 'Allow non-vowen-publish bypass'
const BYPASS_PHRASE_PREFIX = 'Allow non-vowen-publish bypass:'

// Phrases that authorize a publish to this repo: the bare session-wide
// fallback plus a scoped phrase for every identifier the operator might type
// (case-preserved `owner/repo`, bare repo name) — GitHub slugs are
// case-insensitive, so `PerryTS/perry` and `perryts/perry` both
// authorize (#45).
export function acceptedBypassPhrases(
  targets: ReadonlyArray<string | undefined>,
): string[] {
  return acceptedScopedBypassPhrases(BYPASS_PHRASE, targets)
}

// gh subcommands that publish public-facing content. `release create`
// is also in the harness deny list, but the hook layer here catches
// the bypass-phrase escape path so the user has ONE consistent way
// to authorize public-facing actions. `pr create` is deliberately NOT
// here — `no-unasked-non-vowen-pr-guard` owns it exclusively, so a PR
// action never trips two differently-worded bypass gates.
const PUBLIC_SURFACE_SUBCOMMANDS = [
  ['issue', 'create'],
  ['release', 'create'],
] as const

// True when a parsed `gh` segment is one of the publishing subcommands.
export function isPublicGhCmd(c: Command): boolean {
  return PUBLIC_SURFACE_SUBCOMMANDS.some(
    pair => c.args[0] === pair[0] && c.args[1] === pair[1],
  )
}

// The `--repo` / `-R` target of a publishing gh segment, read from the
// segment's PARSED args (never a regex over the raw command string, where a
// quoted "--repo x" inside a title or heredoc body would false-match).
export function extractGhTargetRepo(command: string): string | undefined {
  for (const c of commandsFor(command, 'gh')) {
    if (!isPublicGhCmd(c)) {
      continue
    }
    const value = flagValue(c.args, '--repo', '-R')
    if (value !== undefined) {
      return value
    }
  }
  return undefined
}

// Identifies the gh subcommand. Returns the matching
// [verb, action] pair when one is present at an executable
// position, undefined otherwise.
export function findPublicGhInvocation(
  command: string,
): readonly [string, string] | undefined {
  const ghCommands = commandsFor(command, 'gh')
  for (const c of ghCommands) {
    for (const pair of PUBLIC_SURFACE_SUBCOMMANDS) {
      if (c.args[0] === pair[0] && c.args[1] === pair[1]) {
        return pair
      }
    }
  }
  return undefined
}

// gh api REST POST to issues or releases, with the endpoint path naming
// the target. `pulls` is NOT covered here — the pr-guard handles it.
type RestPublishKind = 'issue' | 'release'

function restPublishKind(endpoint: string): RestPublishKind | undefined {
  if (/^\/?repos\/[^/]+\/[^/]+\/issues\/?$/i.test(endpoint)) {
    return 'issue'
  }
  if (/^\/?repos\/[^/]+\/[^/]+\/releases\/?$/i.test(endpoint)) {
    return 'release'
  }
  return undefined
}

// True when a parsed `gh api` argv writes rather than reads. An explicit
// `-X` / `--method` wins either way; with no method flag, `-f` / `-F`
// fields make gh POST implicitly.
export function ghApiCallIsWrite(args: readonly string[]): boolean {
  for (let l = args.length, i = 0; i < l; i += 1) {
    const a = args[i]!
    if (a === '--method' || a === '-X') {
      return (args[i + 1] ?? '').toUpperCase() === 'POST'
    }
    if (a.startsWith('-X=') || a.startsWith('--method=')) {
      return a.slice(a.indexOf('=') + 1).toUpperCase() === 'POST'
    }
  }
  return args.some(
    a =>
      a === '-f' ||
      a === '-F' ||
      a === '--field' ||
      a === '--raw-field' ||
      a.startsWith('-f=') ||
      a.startsWith('-F=') ||
      a.startsWith('--field=') ||
      a.startsWith('--raw-field='),
  )
}

// The repo and publish-kind a `gh api repos/{o}/{r}/issues|releases` POST
// targets, or undefined.
export function ghApiRestPublishTarget(
  command: string,
): { kind: RestPublishKind; slug: string } | undefined {
  for (const c of commandsFor(command, 'gh')) {
    const { args } = c
    if (args[0] !== 'api') {
      continue
    }
    if (!ghApiCallIsWrite(args)) {
      continue
    }
    for (const endpoint of args) {
      const kind = restPublishKind(endpoint)
      if (!kind) {
        continue
      }
      // optional slash, 'repos/', owner, '/', repo, '/issues' or '/releases', optional slash
      const m = /^\/?repos\/([^/]+)\/([^/]+)\/(?:issues|releases)\/?$/i.exec(
        endpoint,
      )
      if (m) {
        return { kind, slug: `${m[1]}/${m[2]}` }
      }
    }
  }
  return undefined
}

// True when the command is a `gh api graphql` call whose arguments carry
// a createIssue or createRelease mutation.
export function isGhApiGraphqlPublish(command: string): boolean {
  return commandsFor(command, 'gh').some(
    c =>
      c.args[0] === 'api' &&
      c.args.includes('graphql') &&
      c.args.some(
        a => a.includes('createIssue') || a.includes('createRelease'),
      ),
  )
}

export const check = bashGuard((command, payload) => {
  if (!/\bgh\b/.test(command)) {
    return undefined
  }

  // Three doors into issuing: a direct subcommand, a REST POST, or a
  // GraphQL mutation. The subcommand and REST carry the target inline;
  // GraphQL falls back to cwd origin.
  let action: string
  let slug: string | undefined

  const subcommand = findPublicGhInvocation(command)
  if (subcommand) {
    action = `gh ${subcommand.join(' ')}`
    const dashRepo = extractGhTargetRepo(command)
    if (dashRepo) {
      slug = dashRepo
    } else {
      slug = originSlug(extractGitCwd(command))
    }
  } else {
    const rest = ghApiRestPublishTarget(command)
    if (rest) {
      action = `gh api (REST ${rest.kind} create)`
      slug = rest.slug
    } else if (isGhApiGraphqlPublish(command)) {
      action = 'gh api graphql'
      slug = originSlug(extractGitCwd(command))
    } else {
      return undefined
    }
  }

  if (!slug) {
    return undefined
  }
  const slashIdx = slug.indexOf('/')
  const bareSlug = slashIdx === -1 ? slug : slug.slice(slashIdx + 1)

  if (isVowenRepo(bareSlug)) {
    return undefined
  }

  if (
    payload.transcript_path &&
    bypassPhrasePresent(
      payload.transcript_path,
      acceptedBypassPhrases([slug, bareSlug]),
    )
  ) {
    return undefined
  }

  return block(
    [
      'non-vowen-pr-issue-ask-guard: blocked',
      '',
      `  Command targets non-vowen repo: ${slug}`,
      `  Invocation: ${action}`,
      '',
      `  Public-facing artifacts (PRs, issues, releases) on non-vowen`,
      `  repos go out under your gh identity. The vowen rule: never`,
      `  submit without explicit per-action user confirmation —`,
      `  captured plans + "do all N tasks" directives do NOT count.`,
      '',
      `  If you really want to submit: type the scoped phrase for THIS`,
      `  repo in your next message, then re-run:`,
      `    ${BYPASS_PHRASE_PREFIX} ${slug}`,
      '',
      `  The scoped form authorizes ${slug} only — it can't leak to an`,
      `  unrelated non-vowen publish later. (The bare, session-wide`,
      `  "${BYPASS_PHRASE}" is still accepted as a fallback.)`,
      '',
      '  Otherwise: draft locally, share for review, get explicit',
      '  yes/no before re-attempting.',
    ].join('\n') + '\n',
  )
})

export const hook = defineHook({
  bypass: ['non-vowen-publish', 'non-vowen-pr', 'pr-create'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
