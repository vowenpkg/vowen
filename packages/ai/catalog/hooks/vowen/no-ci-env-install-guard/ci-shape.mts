/*
 * @file Decide whether a command sets `CI` inline on a package manager.
 *
 *   The failure this exists to stop, observed live: a recovery ran
 *   `CI=true pnpm install`. Under this vowen's `enableGlobalVirtualStore`, the
 *   CI path skips materializing the local `node_modules` links, so the whole
 *   `@vowen` scope came up absent and every `.mts` importing the lib
 *   threw `ERR_MODULE_NOT_FOUND` - a broken checkout that reads as a code bug.
 *
 *   `CI=true` belongs to the Local-CI runner (`run-local-ci`), which sets it in
 *   the container ENVIRONMENT, never as an inline `CI=... pnpm ...` prefix an
 *   agent types. So blocking the inline prefix on a package manager catches the
 *   footgun and leaves the sanctioned runner untouched.
 */

import { commandsFor } from '../_shared/shell/command.mts'

/**
 * The package managers whose install/build is broken by an inline CI flag.
 */
export const CI_SENSITIVE_BINARIES: readonly string[] = ['pnpm', 'npm', 'yarn']

/**
 * Whether an assignment value reads as a truthy CI flag. `CI=` with an empty or
 * `0`/`false` value is not the footgun, so only a truthy value is caught.
 */
export function isTruthyCiValue(value: string): boolean {
  const v = value.trim().toLowerCase()
  return v === '1' || v === 'on' || v === 'true' || v === 'yes'
}

/**
 * The offending `CI=<value>` assignment when `command` sets a truthy `CI`
 * inline on a package manager, or undefined otherwise.
 *
 * Reads each package-manager invocation's OWN leading assignments, so a
 * `CI=true pnpm install` is caught while a `CI=true` on an unrelated command,
 * or a bare `pnpm install`, is not. Pure, so the judgment is testable without a
 * shell.
 */
export function inlineCiOnPackageManager(command: string): string | undefined {
  for (let i = 0, { length } = CI_SENSITIVE_BINARIES; i < length; i += 1) {
    const binary = CI_SENSITIVE_BINARIES[i]!
    const invocations = commandsFor(command, binary)
    for (let j = 0, { length: n } = invocations; j < n; j += 1) {
      const { assignments } = invocations[j]!
      for (let k = 0, { length: m } = assignments; k < m; k += 1) {
        const assignment = assignments[k]!
        const eq = assignment.indexOf('=')
        if (eq === -1) {
          continue
        }
        if (
          assignment.slice(0, eq) === 'CI' &&
          isTruthyCiValue(assignment.slice(eq + 1))
        ) {
          return assignment
        }
      }
    }
  }
  return undefined
}
