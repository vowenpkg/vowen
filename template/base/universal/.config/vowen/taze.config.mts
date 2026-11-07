import { defineConfig } from 'taze'

// NOTE: taze never auto-discovers this file — its config lookup only finds a
// root-level `taze.config.<ext>` walking up from cwd, not `.config/vowen/`.
// This config documents the update policy for humans and for ad-hoc runs that
// symlink or copy it to the root; the ENFORCED policy is the CLI flag lists in
// scripts/vowen/constants/taze-passes.mts, which `pnpm run update` spawns.
// Keep the two aligned. Do not move this file to the repo root: a discovered
// config `exclude` overrides the CLI `--include`, which would turn update.mts
// pass 2 into a no-op.
//
// keel-owned scopes bypass the 7-day maturity cooldown — the cooldown
// catches compromised upstreams before adoption, while keel-published
// packages go through our own provenance + publish pipeline. EXCLUDED from
// pass 1, the cooldown pass, and INCLUDED in pass 2, the immediate-bump pass.
// KEEL_PACKAGE_PATTERNS is the single shared constant — the taze-passes flag lists
// import the same one, so they can't drift.
import { SOAK_DAYS } from '../../scripts/vowen/constants/soak.mts'
import {
  KEEL_PACKAGE_PATTERNS,
  UPDATE_PINNED_TOOLCHAIN,
} from '../../scripts/vowen/constants/vowen-scopes.mts'

// Taze loads its config via default export per the documented API.
// oxlint-disable-next-line keel/no-default-export -- taze loads its config
export default defineConfig({
  // Interactive mode disabled for automation.
  interactive: false,
  // Minimal logging.
  loglevel: 'warn',
  // Keel scopes are excluded here (pass 1) and re-included in pass 2 with
  // maturityPeriod 0. The categorized dev toolchain is excluded from this
  // ordinary pass and updated in its own pass at the category's configured age.
  exclude: [...KEEL_PACKAGE_PATTERNS, ...UPDATE_PINNED_TOOLCHAIN],
  // Cooldown on third-party deps, derived from the canonical SOAK_DAYS so it
  // can't drift from `.npmrc` min-release-age / pnpm-workspace minimumReleaseAge.
  maturityPeriod: SOAK_DAYS,
  // Bump to latest across major boundaries.
  mode: 'latest',
  // Per-package registry request timeout. Large full packuments (sharp,
  // typescript) can exceed taze's 5s default cold — and every lookup goes
  // through the direct-registry client (the single-registry patch in
  // patches/taze@*.patch), which fetches full packuments. Config-wired since
  // taze 19.16.0, this replaced the timeout half of that patch.
  requestTimeout: 30_000,
  // Edit package.json in place.
  write: true,
})
