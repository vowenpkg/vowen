#!/usr/bin/env node
/*
 * @file Read a package's per-version lifecycle state off the VERSIONS tab in
 *   one signed-in session.
 *
 *   The staged views answer "what is queued in this scope right now". This
 *   answers "what state is every version of this package in", which is a
 *   broader question and a cheaper read: one page instead of a queue walk.
 *
 *   TWO READS, on purpose. The `x-spiferack: 1` fetch returns the page's
 *   payload, which is rich but whose keys are INFERRED (see
 *   `versions-context-schema.mts`). The plain HTML fetch returns the rendered
 *   page, whose staged link contract is OBSERVED. The markup answer wins on
 *   conflict, so a wrong guess about a payload key degrades this reader to
 *   "confirmed rows only" rather than to a wrong answer.
 *
 *   Every piece of session machinery is borrowed. The profile, the launch, the
 *   sign-in wait, and the Cloudflare PAUSE come from the browser bridge;
 *   the challenge classifier comes from `staged-browser-parse.mts`. This file
 *   adds no launch logic, no second profile, and no second challenge handler.
 */

import process from 'node:process'

import { isMainModule } from '../../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../../process/main/run.mts'
import { logger } from '../shared.mts'
import { withBrowserTask } from '../../ai/browser/bridge.mts'
import { unwrapContext } from './access-context-schema.mts'
import {
  pendingVersions,
  VERSIONS_CONTEXT_OBSERVATION,
  versionsTabUrl,
} from './versions-context-schema.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type {
  VersionsContext,
  VersionStatusRow,
} from './versions-context-schema.mts'

/**
 * A versions-tab read: the merged rows plus what each half contributed.
 *
 * `payloadModelled` is false when the spiferack read produced no rows, which
 * is the expected outcome if the inferred keys are wrong. It is reported
 * rather than hidden so a consumer can tell a package with no history from a
 * schema that missed.
 */
export interface VersionsRead {
  readonly markupRowCount: number
  readonly packageName: string
  readonly payloadModelled: boolean
  readonly payloadRowCount: number
  readonly rows: readonly VersionStatusRow[]
  readonly stagedCopyPresent: boolean
}

/**
 * Parse a spiferack body into the versions context.
 *
 * Returns an empty context on a non-JSON body rather than throwing: the HTML
 * half of the read is the confirmed one, and a payload that cannot be parsed
 * must not take the whole read down with it.
 */
export function parseVersionsPayload(body: string): VersionsContext {
  if (!body) {
    return {}
  }
  try {
    return unwrapContext(JSON.parse(body)) as VersionsContext
  } catch {
    return {}
  }
}

// One challenge-aware fetch of the versions tab. The classifier and the PAUSE
// are the sanctioned ones, so a Cloudflare interstitial pauses for the
// operator exactly as it does on the staged read, never a retry ladder.
function parseVersionsReadResult(
  packageName: string,
  result: Record<string, unknown>,
): VersionsRead {
  if (
    result['state'] !== 'ok' ||
    !Array.isArray(result['rows']) ||
    typeof result['markupRowCount'] !== 'number' ||
    typeof result['payloadRowCount'] !== 'number' ||
    typeof result['stagedCopyPresent'] !== 'boolean'
  ) {
    throw new Error(
      `Versions read failed. Where: npm browser bridge. Saw: ${String(result['state'])}; wanted ok. Fix: complete sign-in and retry.`,
    )
  }
  return {
    __proto__: null,
    markupRowCount: result['markupRowCount'],
    packageName,
    payloadModelled: result['payloadRowCount'] > 0,
    payloadRowCount: result['payloadRowCount'],
    rows: result['rows'] as VersionStatusRow[],
    stagedCopyPresent: result['stagedCopyPresent'],
  } as VersionsRead
}

/**
 * Open a signed-in npm session, read one package's versions tab, and close.
 *
 * The session is closed in a `finally`, so a throw mid-read never leaves a
 * attended browser task open.
 */
export async function readVersionStatuses(
  packageName: string,
): Promise<VersionsRead> {
  return await withBrowserTask(
    { targetUrl: versionsTabUrl(packageName), taskName: 'npm-versions-read' },
    async task => {
      let result = await task.action('npm.versions.read', { packageName })
      if (result['state'] === 'challenge') {
        const { outcome } = await task.help(
          `Complete npm human verification for ${packageName}, then choose Completed.`,
        )
        if (outcome !== 'completed') {
          throw new Error(`npm versions read challenge ${outcome}`)
        }
        result = await task.action('npm.versions.read', { packageName })
      }
      return parseVersionsReadResult(packageName, result)
    },
  )
}

/**
 * The read as operator-facing lines, status first so a scan down the left
 * edge finds every held version.
 */
export function formatVersionsRead(read: VersionsRead): string[] {
  const lines: string[] = []
  lines.push(`package: ${read.packageName}`)
  if (!read.payloadModelled) {
    lines.push(
      'payload: no rows. The versions-tab payload keys are unobserved; rows below are the confirmed markup ones.',
    )
  }
  for (const row of read.rows) {
    const status = row.status ?? row.statusText ?? 'unknown'
    lines.push(`${status.padEnd(12)} ${row.version} (${row.source})`)
  }
  if (!read.rows.length) {
    lines.push('no version rows found.')
  }
  const pending = pendingVersions(read.rows)
  if (pending.length) {
    lines.push(`pending: ${pending.map(row => row.version).join(', ')}`)
  }
  return lines
}

function usage(): string {
  return [
    'Usage: versions-browser-read --package <name> [--json]',
    '',
    "Reads a package's per-version lifecycle state off the npm versions tab",
    '(https://www.npmjs.com/package/<name>?activeTab=versions) in one',
    'signed-in browser session, and reports which versions are staged.',
    '',
    '  --package <name>  the package to read (required)',
    '  --json            emit the read as JSON instead of lines',
    '',
    'The versions-tab payload shape is UNOBSERVED and its keys are inferred.',
    'The staged link contract it falls back to is observed. The JSON output',
    'carries an `observation` field saying so.',
  ].join('\n')
}

/**
 * Read the flags this script takes. Pure, so the argv contract is testable
 * without opening a browser.
 */
export function parseVersionsReadArgs(argv: readonly string[]): {
  json: boolean
  packageName?: string | undefined
} {
  const index = argv.indexOf('--package')
  const inline = argv.find(arg => arg.startsWith('--package='))
  const packageName =
    inline?.slice('--package='.length) ??
    (index === -1 ? undefined : argv[index + 1])
  return { json: isJsonRequested(argv), packageName }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const flags = parseVersionsReadArgs(argv)
  if (!flags.packageName) {
    logger.fail(
      'What: the versions-tab read has no package to read.\n' +
        '  Where: the --package flag\n' +
        '  Saw vs wanted: missing; a package name.\n' +
        '  Fix: re-run as `versions-browser-read --package <name>`.',
    )
    return 2
  }
  const read = await readVersionStatuses(flags.packageName)
  if (flags.json) {
    logger.log(
      JSON.stringify(
        { ...read, observation: VERSIONS_CONTEXT_OBSERVATION },
        null,
        2,
      ),
    )
    return 0
  }
  for (const line of formatVersionsRead(read)) {
    logger.log(line)
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "reads a package's per-version lifecycle state (staged, published, blocked) off the npm versions tab in one signed-in session",
  help: usage(),
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
