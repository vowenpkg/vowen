/**
 * @file Doctor gap — sfw cannot resolve a Keel API token. The probe is the
 *   SHARED token lib (`findApiToken`): env, then keychain, then 1Password by
 *   the keel tag convention. Report-only; the repairs are human TTY steps.
 */

import type { DoctorFinding } from '../catalog/gap.mts'

export interface ApiTokenProbeResult {
  readonly envPresent: boolean
  readonly keychainResolved: boolean
  readonly onePasswordResolved?: boolean | undefined
}

// All three sanctioned sources empty = every pnpm invocation dies in the
// sfw supply-chain gate. The rotator is the only correct repair.
export function diagnoseApiTokenGap(
  probe: ApiTokenProbeResult,
): DoctorFinding[] {
  if (probe.envPresent || probe.keychainResolved || probe.onePasswordResolved) {
    return []
  }
  return [
    {
      fix: 'the token resolves from 1Password by the `keel-api-token` tag and a token field — approve the `op` CLI prompt once; or rotate: `node .claude/hooks/vowen/setup-security-tools/install.mts --rotate` in a foreground terminal, then re-run the doctor directly',
      fixable: false,
      saw: 'no token in the KEEL_API_TOKEN/KEEL_API_KEY env aliases, the OS keychain, or the 1Password vault by tag',
      wanted: 'a resolvable Keel API token behind the sfw firewall',
      what: 'sfw cannot authenticate — every pnpm invocation fails the supply-chain gate',
      where: 'sfw → pnpm wrapper (`~/.vowen/_keel/bin/pnpm`)',
    },
  ]
}
