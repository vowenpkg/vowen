/*
 * @file The exact CLI argument lists for the four taze passes `pnpm run update`
 *   spawns — the single source both `scripts/vowen/update.mts` and the
 *   taze-behavior integration tests consume, so the tested invocation can never
 *   drift from the shipped one.
 *
 *   Every flag is load-bearing:
 *
 *   - `--include-locked` — taze treats an EXACT version as "locked" and skips
 *     it entirely without this flag. Every catalog pin in the keel is exact —
 *     including every Keel first-party pin — so omitting the flag turned the
 *     whole catalog into a silent no-op: taze printed "already up-to-date"
 *     while newer releases existed. The soak gate is unaffected because taze
 *     filters candidate versions by `maturityPeriod` BEFORE the locked check —
 *     a locked pin only ever sees soak-cleared versions, exactly like a range.
 *   - `--maturity-period` — must ride the CLI: taze's CLI default is 0 and CLI
 *     values override config, so leaving it off silently disables the cooldown.
 *   - `--exclude` — must also ride the CLI. taze discovers config only as a
 *     root-level `taze.config.<ext>` walking UP from cwd — unconfig never looks
 *     inside `.config/vowen/`, so the exclude list in
 *     `.config/vowen/taze.config.mts` never applies at runtime. Moving that
 *     config to the repo root would break pass 2 instead, because a config
 *     `exclude` overrides a CLI `--include`. The flags here are the enforced
 *     policy surface; the config file documents the same policy for humans.
 *   - `--no-github-actions` — workflow and composite-action pins are managed
 *     by the keel action-pin updater. The live workflow files are read-only
 *     cascade mirrors, so taze must not discover or rewrite them.
 *   - `--no-node-version` — the dedicated Node updater enforces same-major
 *     movement and the release-age policy. Taze's generic latest-version scan
 *     must not bypass that policy by rewriting `.node-version` first.
 *
 *   taze auto-detects `maturityPeriodExclude` from the workspace's
 *   `minimumReleaseAgeExclude` patterns, so the pnpm soak excludes and the taze
 *   cooldown excludes stay one list.
 */
import { SOAK_DAYS } from './soak.mts'
import {
  KEEL_PACKAGE_PATTERNS,
  UPDATE_PINNED_TOOLCHAIN,
} from './vowen-scopes.mts'
import { UPDATE_CATEGORIES } from '../update/categories.mts'

/**
 * Per-package registry request timeout, milliseconds. Large full packuments —
 * sharp, typescript — can exceed taze's 5s default cold, and every lookup goes
 * through the direct-registry client from the single-registry patch, which
 * fetches full packuments. Must ride the CLI for the same reason as the flags
 * above: the `requestTimeout` in the config file is never discovered.
 */
const TAZE_REQUEST_TIMEOUT_MS = 30_000

const MCP_TOOLING_CATEGORY = UPDATE_CATEGORIES.find(
  category => category.id === 'mcp-tooling',
)

if (!MCP_TOOLING_CATEGORY) {
  throw new Error('The MCP tooling update category is missing.')
}

/**
 * Pass 1 — ordinary third-party deps: soak-gated by `SOAK_DAYS`, with Keel
 * scopes deferred to pass 4 and build/MCP categories deferred to passes 2 and 3.
 */
export const TAZE_PASS_THIRD_PARTY_ARGS: readonly string[] = [
  '--maturity-period',
  String(SOAK_DAYS),
  '--include-locked',
  '--exclude',
  [
    ...KEEL_PACKAGE_PATTERNS,
    ...UPDATE_PINNED_TOOLCHAIN,
    ...MCP_TOOLING_CATEGORY.targets,
  ].join(','),
  '--request-timeout',
  String(TAZE_REQUEST_TIMEOUT_MS),
  '--no-github-actions',
  '--no-node-version',
  '--write',
]

const JAVASCRIPT_BUILD_CATEGORY = UPDATE_CATEGORIES.find(
  category => category.id === 'javascript-build',
)

if (!JAVASCRIPT_BUILD_CATEGORY) {
  throw new Error('The JavaScript build update category is missing.')
}

/**
 * Pass 2 — exact JavaScript build/lint targets use their category window.
 * `update.mts` records exact dated installer exceptions for the category
 * window before it reconciles the lockfile. Unrelated transitives retain
 * pnpm's seven-day gate.
 */
export const TAZE_PASS_JAVASCRIPT_BUILD_ARGS: readonly string[] = [
  '--maturity-period',
  String(JAVASCRIPT_BUILD_CATEGORY.soakDays),
  '--include',
  JAVASCRIPT_BUILD_CATEGORY.targets.join(','),
  '--exclude',
  KEEL_PACKAGE_PATTERNS.join(','),
  '--include-locked',
  '--request-timeout',
  String(TAZE_REQUEST_TIMEOUT_MS),
  '--no-github-actions',
  '--no-node-version',
  '--write',
]

/**
 * Pass 3 — MCP servers and tooling use their category soak window.
 */
export const TAZE_PASS_MCP_ARGS: readonly string[] = [
  '--maturity-period',
  String(MCP_TOOLING_CATEGORY.soakDays),
  '--include',
  MCP_TOOLING_CATEGORY.targets.join(','),
  '--exclude',
  KEEL_PACKAGE_PATTERNS.join(','),
  '--include-locked',
  '--request-timeout',
  String(TAZE_REQUEST_TIMEOUT_MS),
  '--no-github-actions',
  '--no-node-version',
  '--write',
]

/**
 * Pass 4 — Keel first-party deps only, no cooldown: keel-published
 * packages go through our own provenance pipeline, so they ship fresh.
 * `--include` is comma-separated and restricts the pass to these scopes.
 */
export const TAZE_PASS_KEEL_ARGS: readonly string[] = [
  '--include',
  KEEL_PACKAGE_PATTERNS.join(','),
  '--maturity-period',
  '0',
  '--include-locked',
  '--request-timeout',
  String(TAZE_REQUEST_TIMEOUT_MS),
  '--no-github-actions',
  '--no-node-version',
  '--write',
]
