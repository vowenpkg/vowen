#!/usr/bin/env node
/*
 * @file CLI for the path-claim tools. The same calls the vowen MCP server
 *   exposes, reachable from a session that does not have that server wired.
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'

import {
  claimPaths,
  handoffPaths,
  listClaims,
  releasePaths,
  whoOwns,
} from './claim-tools.mts'
import { REPO_ROOT } from '../paths.mts'
import { runLegacyClaimRecovery } from './claim-adoption.mts'
import {
  parseExplicitCoordinationSession,
  readCoordinationIdentity,
} from './identity.mts'

import type { CoordinationHarness } from './identity.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ClaimContext } from './claim-tools.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { ScriptResult } from '../process/script-result.mts'

const logger = getScriptLogger()

/**
 * Derive identity from the same stable harness session source as the MCP API.
 */
export function claimContext(
  explicit: {
    harness?: CoordinationHarness | undefined
    sessionId?: string | undefined
  } = {},
): ClaimContext {
  const identity = readCoordinationIdentity(explicit)
  return {
    actorId: identity?.actorId,
    harness: identity?.harness,
    label: identity?.label,
    projectDir: REPO_ROOT,
  }
}

function noteFrom(argv: readonly string[]): string {
  const at = argv.indexOf('--note')
  return at === -1 ? '' : (argv[at + 1] ?? '')
}

function pathsFrom(argv: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--harness' || arg === '--note' || arg === '--session') {
      i += 1
      continue
    }
    if (!arg.startsWith('-')) {
      out.push(arg)
    }
  }
  return out
}

export function resolveExplicitClaimSession(argv: readonly string[]):
  | {
      identity: {
        harness: CoordinationHarness
        sessionId: string
      }
    }
  | { error: string }
  | { identity?: undefined } {
  const parsed = parseExplicitCoordinationSession(argv)
  if ('error' in parsed) {
    return { error: parsed.error }
  }
  return 'harness' in parsed.identity && 'sessionId' in parsed.identity
    ? {
        identity: {
          harness: parsed.identity.harness as CoordinationHarness,
          sessionId: parsed.identity.sessionId!,
        },
      }
    : {}
}

export async function main(): Promise<number | ScriptResult> {
  const argv = getScriptArgs()
  const verb = argv[0]
  const rest = argv.slice(1)
  const explicit = resolveExplicitClaimSession(rest)
  if ('error' in explicit) {
    logger.error(explicit.error)
    return 2
  }
  const context = claimContext(explicit.identity)

  const recovery = runLegacyClaimRecovery(context, verb, rest)
  if (recovery) {
    logger.log(JSON.stringify(recovery))
    return { exitCode: 0, data: recovery }
  }

  if (
    (verb === 'claim' || verb === 'handoff' || verb === 'release') &&
    !context.actorId
  ) {
    logger.error(
      'Cannot change path claims without a session identity.\n' +
        '  Where: coordination claim context.\n' +
        '  Saw: no harness and session ID; wanted one stable caller identity.\n' +
        '  Fix: pass --harness <name> --session <id>, or expose a native session ID.',
    )
    return 2
  }

  if (verb === 'claim') {
    logger.log(claimPaths(context, pathsFrom(rest), noteFrom(rest)))
    return 0
  }
  if (verb === 'release') {
    logger.log(releasePaths(context, pathsFrom(rest)))
    return 0
  }
  if (verb === 'handoff') {
    const to = rest[0]
    if (!to) {
      logger.error(
        'claim: handoff needs a target actor.\n' +
          '  Where: the first argument after `handoff`.\n' +
          '  Saw: no actor id; wanted the id `list` prints for that session.\n' +
          '  Fix: claim.mts handoff <actor-id> <path…> [--note "<why>"]',
      )
      return 2
    }
    const result = handoffPaths(
      context,
      to,
      pathsFrom(rest.slice(1)),
      noteFrom(rest),
    )
    logger.log(result.message)
    return { exitCode: Number(!result.ok), data: result }
  }
  if (verb === 'who') {
    const target = rest[0]
    if (!target) {
      logger.error(
        'claim: who needs a path.\n' +
          '  Where: the first argument after `who`.\n' +
          '  Saw: no path; wanted the path to look up.\n' +
          '  Fix: claim.mts who <path>',
      )
      return 2
    }
    logger.log(whoOwns(context, target))
    return 0
  }
  if (verb === 'list' || verb === undefined) {
    logger.log(listClaims(context))
    return 0
  }
  logger.error(
    `claim: unknown verb "${verb}".\n` +
      '  Where: the first argument.\n' +
      '  Saw: an unrecognized verb; wanted claim, release, handoff, who, or list.\n' +
      '  Fix: claim.mts list',
  )
  return 2
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'claim, release, hand off and inspect path reservations shared with other agents',
  help: `Usage: node .vowen/scripts/coordination/claim.mts <verb> [args]

  list                                  what every actor holds (default)
  who <path>                            who holds a path
  claim <path…> [--note "<why>"]        reserve paths for this session
  release <path…>                       give paths back
  handoff <actor-id> <path…> [--note]   pass paths you hold to another actor
  adopt-legacy <actor-id> <exact-path…> --proof <reference>  preview legacy adoption
  reconcile-legacy <actor-id…> --proof <reference>  preview changed legacy records
  --apply --writers-quiesced --expected-fingerprint <preview-token>  apply recovery
  --harness claude|codex|opencode --session <id>  explicit caller identity

  Identity matches the vowen MCP server, so claims made either way agree.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
