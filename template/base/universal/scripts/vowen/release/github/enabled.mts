#!/usr/bin/env node
/**
 * @file Whether THIS repo cuts GitHub Releases, read from its own settings. A
 *   GitHub Release is one distribution channel, not the only one. The
 *   keel ships its keel pack as an OCI artifact on GHCR — members pull
 *   it anonymously through `ghcr-fetch.mts`, and `pack-reads-are-registry-only`
 *   gates that path — so a parallel set of GitHub Releases carried the same
 *   bytes under a second name nobody fetched from. Deleting them left the
 *   workflow that recreates one on the next `v*` tag. Not deleted keel-wide,
 *   deliberately. Members that publish to npm or crates.io use the release as
 *   the immutable marker their consumers and provenance checks read, so
 *   removing the workflow from `template/base/universal` would take a channel
 *   those repos depend on. Opting out is per repo, and defaults to ON so a
 *   member that says nothing keeps what it has. Opt out in
 *   `.config/repo/keel.json`: { "release": { "github": false } }
 *   Usage: node scripts/vowen/release/github/enabled.mts Prints `true`
 *   / `false`, and writes `enabled=<value>` to GITHUB_OUTPUT when the workflow
 *   runs it.
 */

import { appendFileSync } from 'node:fs'
import { getScriptLogger } from '../../process/script-output.mts'

import { githubReleaseAssetWorkflow, githubReleaseEnabled } from './config.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { loadKeelConfig, REPO_ROOT } from '../../paths.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const logger = getScriptLogger()

/**
 * Read the `release.github` flag out of an already-parsed settings object.
 *
 * Defaults to TRUE for every shape that is not an explicit `false`: absent
 * config, absent section, a non-boolean value. A repo that never mentions the
 * flag keeps cutting releases, so adding this switch cannot silently retire a
 * member's release channel — only an explicit `false` does.
 */
export { githubReleaseAssetWorkflow, githubReleaseEnabled } from './config.mts'

function main(): void {
  const loaded = loadKeelConfig(REPO_ROOT)
  const enabled = githubReleaseEnabled(loaded?.value)
  const assetWorkflow = githubReleaseAssetWorkflow(loaded?.value)
  const value = enabled ? 'true' : 'false'
  logger.log(value)
  const out = getEnvValue('GITHUB_OUTPUT')
  if (out) {
    appendFileSync(out, `enabled=${value}\n`)
    appendFileSync(out, `asset_workflow=${assetWorkflow ?? ''}\n`)
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'prints whether this repo cuts GitHub Releases',
  help: `Usage: node scripts/vowen/release/github/enabled.mts

Reads release.github from .config/repo/keel.json. Defaults to
true, so only an explicit false opts a repo out.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
