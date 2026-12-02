/*
 * @file Parse force-push invocations shared by the force-push and
 *   repository-target guards. Keeping this parser independent of hook modules
 *   prevents importing one hook from another and accidentally running its
 *   standalone entrypoint.
 */

import { gitSubcommandReadings } from './git/subcommand.mts'
import { commandsFor } from './shell/command.mts'

export interface ForcePushMatch {
  // True for a form missing the safest spelling — a bare `--force`/`-f`, a
  // bare `--force-with-lease` with no pinned `=<ref>:<expected>` value, or a
  // standalone `--force-if-includes`. False only when `--force-with-lease`
  // already carries its expected-ref value.
  readonly bare: boolean
  // Whether the command includes `--force-with-lease`.
  readonly usesLease: boolean
  // The matched substring, for the block message.
  readonly matchedSubstring: string
}

/**
 * Detect a force-shaped `git push`, including shell chains and substitutions.
 */
export function matchForcePush(command: string): ForcePushMatch | undefined {
  for (const c of commandsFor(command, 'git')) {
    for (const { rest, sub } of gitSubcommandReadings(c.args)) {
      if (sub !== 'push') {
        continue
      }
      const lease = rest.find(a => a.startsWith('--force-with-lease'))
      if (lease) {
        return {
          bare: lease === '--force-with-lease',
          usesLease: true,
          matchedSubstring: 'git push --force-with-lease',
        }
      }
      if (rest.includes('--force')) {
        return {
          bare: true,
          usesLease: false,
          matchedSubstring: 'git push --force',
        }
      }
      if (rest.includes('-f')) {
        return {
          bare: true,
          usesLease: false,
          matchedSubstring: 'git push -f',
        }
      }
      if (rest.includes('--force-if-includes')) {
        return {
          bare: true,
          usesLease: false,
          matchedSubstring: 'git push --force-if-includes',
        }
      }
    }
  }
  return undefined
}
