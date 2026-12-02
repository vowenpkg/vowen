#!/usr/bin/env node
/*
 * @file Sync the vowen inline-action port pins to their upstreams' latest
 *   releases. Each entry in COMPOSITE_ACTION_PORTS (action-port-map.mts)
 *   names the upstream + the tag the port was last reviewed against
 *   (`portedAt`). This script fetches each upstream's latest release tag via
 *   `gh api` + reports drift: which ports are behind their upstream, which are
 *   current, and which use a branch pin (no tag to compare). Run weekly via
 *   cron-weekly-update.yml; a port behind its upstream is a drift-watch defect.
 *
 *   Usage: node .vowen/scripts/sync/inline-action-pins.mts [--strict]
 *   --strict  exit 1 when a release pin is behind or its lookup is unavailable.
 */

import { scriptStdio } from '../process/script-output.mts'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'
import { spawnSync } from '../process/child-process.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import {
  COMPOSITE_ACTION_PORTS,
  splitSlug,
} from '../github/action-port-map.mts'

import type { CompositePort } from '../github/action-port-map.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Fetch the latest release tag for an `<owner>/<repo>` upstream via `gh api`.
 * Returns undefined only when the latest release endpoint returns HTTP 404.
 */
export function fetchLatestReleaseTag(upstream: string): string | undefined {
  const res = spawnSync(
    'gh',
    ['api', `repos/${upstream}/releases/latest`, '--jq', '.tag_name'],
    {
      stdio: scriptStdio(['ignore', 'pipe', 'pipe']),
      stdioString: true,
    },
  )
  if (res.status !== 0) {
    const diagnostic = typeof res.stderr === 'string' ? res.stderr : ''
    if (/\bHTTP 404\b/.test(diagnostic)) {
      return undefined
    }
    const category = /\bHTTP 401\b|gh auth login|GH_TOKEN/.test(diagnostic)
      ? 'authentication'
      : /\bHTTP 403\b/.test(diagnostic)
        ? 'authorization'
        : /\bHTTP 429\b/.test(diagnostic)
          ? 'rate limit'
          : /TLS|tls:|x509:|certificate/i.test(diagnostic)
            ? 'TLS'
            : 'transport'
    throw new Error(
      `Release lookup failed for ${upstream}: ${category} failure (exit ${res.status ?? 'unknown'}). Check GitHub credentials, permissions, and trusted CA configuration.`,
    )
  }
  const tag = typeof res.stdout === 'string' ? res.stdout.trim() : ''
  if (!tag || tag === 'null') {
    throw new Error(
      `Release lookup failed for ${upstream}: invalid tag response. Expected a nonempty release tag; check the upstream release endpoint.`,
    )
  }
  return tag
}

/**
 * Classify a port's pin against its upstream's latest release:
 *
 * - `branch` - the port uses a branch pin. portedSha is set, so there is no tag
 *   to compare; branch updates are not checked here.
 * - `current` - portedAt equals the latest release tag.
 * - `behind` - the upstream has a newer release than portedAt.
 * - `unknown` - the latest release endpoint returned HTTP 404.
 */
export function classifyPortPin(
  port: CompositePort,
  latest: string | undefined,
): 'branch' | 'current' | 'behind' | 'unknown' {
  if (port.portedSha !== undefined) {
    return 'branch'
  }
  if (latest === undefined) {
    return 'unknown'
  }
  if (port.portedAt === latest) {
    return 'current'
  }
  return 'behind'
}

export async function main(): Promise<number> {
  const strict = process.argv.includes('--strict')
  const entries = Object.entries(COMPOSITE_ACTION_PORTS)
  const behind: string[] = []
  let unknown = 0
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const { 0: composite, 1: ports } = entries[i]!
    for (let j = 0, portCount = ports.length; j < portCount; j += 1) {
      const port = ports[j]!
      const slug = splitSlug(port.upstream)
      if (!slug) {
        continue
      }
      const label = `${composite} -> ${port.upstream}`
      let latest: string | undefined
      if (port.portedSha === undefined) {
        try {
          latest = fetchLatestReleaseTag(port.upstream)
        } catch (error) {
          unknown += 1
          logger.warn(
            `${label}: ${error instanceof Error ? error.message : 'release lookup failed'}`,
          )
          continue
        }
      }
      const verdict = classifyPortPin(port, latest)
      if (verdict === 'branch') {
        logger.log(
          `${label}: branch pin (${port.portedAt} @ ${port.portedSha ?? 'unknown'}) - not checked for updates.`,
        )
      } else if (verdict === 'current') {
        logger.log(`${label}: current at ${port.portedAt}.`)
      } else if (verdict === 'behind') {
        logger.fail(
          `${label}: BEHIND - ported at ${port.portedAt}, upstream latest is ${latest}. Re-review the port against the upstream diff + advance portedAt.`,
        )
        behind.push(label)
      } else {
        unknown += 1
        logger.warn(
          `${label}: latest release unavailable (HTTP 404); no release comparison performed.`,
        )
      }
    }
  }
  if (behind.length > 0) {
    logger.error('')
    logger.error(`${behind.length} port(s) behind their upstream.`)
    if (strict) {
      return 1
    }
  }
  return strict && unknown > 0 ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reports which vowen inline-action port pins are behind their upstreams latest releases',
  help: `Usage: node .vowen/scripts/sync/inline-action-pins.mts [--strict]

  --strict  exit 1 when a release pin is behind or its lookup is unavailable

Reads COMPOSITE_ACTION_PORTS + fetches each upstream's latest release tag via
gh api. A port behind its upstream is a drift-watch defect; re-review the port
against the upstream diff + advance portedAt in action-port-map.mts.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
