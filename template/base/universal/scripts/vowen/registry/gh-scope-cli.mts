/*
 * @file The `gh scope:add` / `scope:drop` subcommands.
 *
 *   Split from the router so the operator-facing grant and the publish
 *   pipeline's automatic lease run the SAME gh calls: one device flow, one
 *   read-back verification, one hosts-file wipe guard. Two grant paths would
 *   mean the hand-run one gets the fixes and the scripted one quietly does
 *   not — which is the arrangement that shipped a scope grant reporting
 *   success over a token that never received it.
 *
 *   Both subcommands take a LIST. gh's `auth refresh` appends the whole `-s`
 *   set in one approval, so granting three scopes one at a time only buys
 *   three device codes to approve and three chances for one to expire.
 */

import process from 'node:process'

import { joinAnd } from '@fleet/lib-stable/arrays/join'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { formatScopeGrantMismatch } from './gh-auth.mts'
import { defaultGhScopeIo, scopesToAcquire } from './gh-scope-lease.mts'
import type { GhScopeIo } from './gh-scope-lease.mts'

const logger = getDefaultLogger()

/**
 * Flatten the raw argv tail into a scope list, accepting both the
 * comma-joined shape gh takes and the space-separated shape a shell gives.
 * Pure, and de-duplicating: asking for the same scope twice is a typo, not a
 * second grant.
 */
export function parseScopeList(raw: readonly string[]): string[] {
  const seen = new Set<string>()
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const parts = String(raw[i] ?? '').split(/[,\s]+/u)
    for (let j = 0, plen = parts.length; j < plen; j += 1) {
      const scope = parts[j]!.trim()
      if (scope) {
        seen.add(scope)
      }
    }
  }
  return [...seen]
}

/**
 * The "you forgot the argument" refusal, naming the subcommand. Pure.
 */
export function formatMissingScopeArgument(subcommand: string): string {
  return `gh:auth: ${subcommand} needs a scope, e.g. \`pnpm gh ${subcommand} write:packages\`.`
}

/**
 * Grant scopes the standing login does not carry, for a flow with a named
 * need (gh-token-hygiene: scopes are per named need, never a standing broad
 * grant). A no-op when every scope is already there — a repeated flow must not
 * pay a browser round trip it does not need.
 *
 * Does NOT drop them afterward: this subcommand is the operator's explicit,
 * open-ended grant. A flow that wants the scope only for its own duration uses
 * `withGhScopes` instead, which gives it back by itself.
 */
export async function runScopeAdd(
  requested: readonly string[],
  options?: { readonly io?: GhScopeIo | undefined } | undefined,
): Promise<number> {
  const { io = defaultGhScopeIo() } = {
    __proto__: null,
    ...options,
  } as { io?: GhScopeIo | undefined }
  if (!requested.length) {
    logger.error(formatMissingScopeArgument('scope:add'))
    process.exitCode = 1
    return 1
  }
  const held = io.readScopes()
  const wanted = scopesToAcquire(held, requested)
  if (!wanted.length) {
    logger.success(`gh:auth: already carrying ${joinAnd(requested)}.`)
    return 0
  }
  logger.info(
    `gh:auth: granting ${joinAnd(wanted)} — gh prints a one-time code and the approval happens in your browser.`,
  )
  await io.grant(wanted)
  // The read-back, not gh's exit code and not the request. This is the whole
  // bug: `login --force` announced the scopes it had ASKED for while the token
  // came back with an unrelated set, and nothing in the flow ever compared the
  // two.
  const granted = io.readScopes()
  const short = scopesToAcquire(granted, requested)
  if (short.length) {
    logger.fail(`gh:auth: ${formatScopeGrantMismatch({ granted, requested })}`)
    process.exitCode = 1
    return 1
  }
  logger.success(
    `gh:auth: granted ${joinAnd(wanted)}; the token now carries ${joinAnd(granted)}. ` +
      `Drop them once the named need is done: \`pnpm gh scope:drop ${wanted.join(' ')}\`.`,
  )
  return 0
}

/**
 * Drop scopes by name — the twin of {@link runScopeAdd}. A no-op for any
 * scope the token does not carry, and verified by read-back the same way.
 */
export async function runScopeDrop(
  requested: readonly string[],
  options?: { readonly io?: GhScopeIo | undefined } | undefined,
): Promise<number> {
  const { io = defaultGhScopeIo() } = {
    __proto__: null,
    ...options,
  } as { io?: GhScopeIo | undefined }
  if (!requested.length) {
    logger.error(formatMissingScopeArgument('scope:drop'))
    process.exitCode = 1
    return 1
  }
  const held = io.readScopes()
  const present = requested.filter(scope => held.includes(scope))
  if (!present.length) {
    logger.success(`gh:auth: already not carrying ${joinAnd(requested)}.`)
    return 0
  }
  io.revoke(present)
  const after = io.readScopes()
  const stubborn = present.filter(scope => after.includes(scope))
  if (stubborn.length) {
    logger.fail(
      [
        `gh:auth: the token still carries ${joinAnd(stubborn)} after the drop.`,
        '  Where: `gh auth status`, re-read after the refresh.',
        `  Saw vs. wanted: the token carries ${joinAnd(after)}; wanted ${joinAnd(stubborn)} gone.`,
        `  Fix: re-run \`pnpm gh scope:drop ${stubborn.join(' ')}\` and finish the approval in the browser.`,
      ].join('\n'),
    )
    process.exitCode = 1
    return 1
  }
  logger.success(
    `gh:auth: dropped ${joinAnd(present)}; the token now carries ${after.length ? joinAnd(after) : 'no scopes'}.`,
  )
  return 0
}
