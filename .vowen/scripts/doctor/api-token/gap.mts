/**
 * @file Doctor gap — Vowen scripts cannot resolve an API token. The probe is the
 *   SHARED token lib (`findApiToken`): env, then keychain, then 1Password by
 *   the vowen tag convention. Report-only; the repairs are human TTY steps.
 */

import type { DoctorFinding } from '../catalog/gap.mts'

export interface ApiTokenProbeResult {
  readonly envPresent: boolean
  readonly keychainResolved: boolean
  readonly onePasswordResolved?: boolean | undefined
}

// All sanctioned credential sources empty = authenticated Vowen API calls
// cannot run. The repair is an attended token setup or rotation.
export function diagnoseApiTokenGap(
  probe: ApiTokenProbeResult,
): DoctorFinding[] {
  if (probe.envPresent || probe.keychainResolved || probe.onePasswordResolved) {
    return []
  }
  return [
    {
      fix: 'the token resolves from 1Password by the `socket-api-token` tag and a token field — approve the `op` CLI prompt once; or rotate: `node .claude/hooks/vowen/setup-security-tools/install.mts --rotate` in a foreground terminal, then re-run the doctor directly',
      fixable: false,
      saw: 'no token in the SOCKET_API_TOKEN/SOCKET_API_KEY env aliases, the OS keychain, or the 1Password vault by tag',
      wanted: 'a resolvable Vowen API token',
      what: 'Vowen API calls cannot authenticate without a token',
      where: 'Vowen token resolver',
    },
  ]
}
