import { isWin32 } from '../../constants/platform.mts'
/*
 * @file The `npm stage` CLI surface, and the digest it can be made to report.
 *
 *   THE FINDING THIS MODULE EXISTS FOR. `npm stage download <id>` prints a
 *   SHASUM, and it is tempting to read that as npm telling you what the
 *   registry holds. It is not. npm's `lib/commands/stage/download.js` fetches
 *   `/-/stage/<id>/tarball`, then `lib/utils/tar.js` runs
 *   `ssri.fromData(bytes, { algorithms: ['sha1', 'sha512'] })` over what came
 *   back and reports `integrity.sha1[0].hexDigest()`. The digest is COMPUTED
 *   OVER BYTES, locally, by the CLI. It is not a field read off a row.
 *
 *   That changes what it is worth. A reported `shasum` is a stored value and
 *   proves only that a row says so. This is a hash of real content, which is
 *   evidence, over bytes fetched on the token-auth registry channel. What it
 *   cannot be is a substitute for hashing bytes yourself, because the bytes it
 *   describes are not in your hands. `staged-cross-check.mts` ranks it exactly
 *   there.
 *
 *   Two side effects the caller must not inherit. `download` WRITES the
 *   tarball into `process.cwd()`, and the human-readable digest goes to
 *   STDERR. Both are handled here: the run is confined to a scratch directory
 *   and `--json` is used so the digest arrives as data.
 */

import { promises as fs } from 'node:fs'
import { execFile as execFileCallback } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { safeDelete } from '../../fs/safe.mts'

const execFile = promisify(execFileCallback)

/**
 * One `npm stage` subcommand, as npm's own command classes declare it.
 *
 * Read from the installed CLI's `lib/commands/stage/*.js` (`static name`,
 * `static usage`, `static params`) and cross-checked against
 * `npm stage <sub> --help`, so the flags below are npm's, not a guess.
 */
export interface StageSubcommand {
  readonly aliases?: readonly string[] | undefined
  readonly description: string
  readonly name: string
  readonly params: readonly string[]
  readonly usage: string
}

/**
 * The complete `npm stage` subcommand surface.
 *
 * Note which subcommands accept `--json`: `list`, `view`, and `download` do,
 * so every READ is machine-readable. `approve` and `reject` do not, because
 * they are writes gated on `--otp`. That split is why this module only ever
 * drives the reads.
 */
export const STAGE_SUBCOMMANDS: readonly StageSubcommand[] = [
  {
    description:
      'Approve a staged package, publishing it to the npm registry. A WRITE, gated on proof-of-presence.',
    name: 'approve',
    params: ['otp', 'registry'],
    usage: 'npm stage approve <stage-id>',
  },
  {
    description:
      'Download the tarball of a staged package for inspection. Writes the tarball into the CWD and reports a locally computed shasum.',
    name: 'download',
    params: ['json', 'registry'],
    usage: 'npm stage download <stage-id>',
  },
  {
    description: 'List all staged package versions, paged 100 at a time.',
    name: 'list',
    params: ['json', 'registry'],
    usage: 'npm stage list [<package-spec>]',
  },
  {
    description:
      'Stage a package for publishing, deferring proof-of-presence (2FA) to a later point in time.',
    name: 'publish',
    params: [
      'tag',
      'access',
      'dry-run',
      'otp',
      'workspace',
      'workspaces',
      'include-workspace-root',
      'provenance',
      'provenance-file',
    ],
    usage: 'npm stage publish <package-spec>',
  },
  {
    description:
      'Reject a staged package, removing it from the registry. A WRITE, gated on proof-of-presence.',
    name: 'reject',
    params: ['otp', 'registry'],
    usage: 'npm stage reject <stage-id>',
  },
  {
    aliases: ['info', 'show', 'v'],
    description: 'View details of a specific staged package.',
    name: 'view',
    params: ['json', 'registry'],
    usage: 'npm stage view <stage-id>',
  },
]

/**
 * The subcommands that only READ, so a caller can drive them without risking
 * a publish, an approve, or a reject.
 */
export const STAGE_READ_SUBCOMMANDS: readonly string[] = [
  'download',
  'list',
  'view',
]

/**
 * Whether a subcommand name is one of the read-only ones.
 */
export function isStageReadSubcommand(name: string): boolean {
  return STAGE_READ_SUBCOMMANDS.includes(name)
}

// npm validates a stage id as a UUID (`lib/utils/validate-uuid.js`) and refuses
// anything else. Validating here too keeps a caller-supplied string from ever
// reaching a spawn argv.
const STAGE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Whether `value` is the UUID shape npm accepts as a stage id.
 */
export function isStageId(value: string | undefined): boolean {
  return !!value && STAGE_ID_PATTERN.test(value)
}

/**
 * What `npm stage download --json` reported for one stage id.
 *
 * `shasum` is SHA-1 and `integrity` is the SRI sha512 of the same bytes.
 * `reachable: false` means the CLI could not be asked at all, which is a
 * different fact from a run that answered without a digest and must never be
 * reported as "no digest exists".
 */
export interface StageCliDigest {
  readonly integrity?: string | undefined
  readonly packageName?: string | undefined
  readonly reachable: boolean
  readonly shasum?: string | undefined
  readonly version?: string | undefined
}

/**
 * The shape `logTar` emits under `--json`: the tarball summary keyed by the
 * package name, which is why the reader takes the first value rather than
 * looking a name up.
 */
interface StageDownloadJson {
  readonly integrity?: unknown | undefined
  readonly name?: unknown | undefined
  readonly shasum?: unknown | undefined
  readonly version?: unknown | undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/**
 * Pull the tarball summary out of `npm stage download --json` stdout.
 *
 * Pure, so the parse is testable without spawning npm. npm wraps the summary
 * in a single-key object whose key is the package name, and the key is not
 * known ahead of time for a scoped package, so the FIRST value is taken. A
 * bare summary is accepted too, in case npm ever drops the wrapper.
 */
export function parseStageDownloadJson(stdout: string): StageCliDigest {
  const text = (stdout ?? '').trim()
  if (!text) {
    return { reachable: true }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { reachable: true }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { reachable: true }
  }
  const direct = parsed as StageDownloadJson
  const summary = asString(direct.shasum)
    ? direct
    : ((Object.values(parsed as Record<string, unknown>).find(
        value => !!value && typeof value === 'object',
      ) ?? {}) as StageDownloadJson)
  return {
    integrity: asString(summary.integrity),
    packageName: asString(summary.name),
    reachable: true,
    shasum: asString(summary.shasum),
    version: asString(summary.version),
  }
}

// The human-readable digest line `logTar` writes to STDERR when --json is not
// in play. Read only as a fallback, because an npm that drops the JSON wrapper
// still prints this.
const STDERR_SHASUM_PATTERN = /^\s*shasum:\s*([0-9a-f]{40})\s*$/im

/**
 * The SHA-1 from npm's stderr digest line, or undefined when it is not there.
 */
export function parseStageDownloadStderr(stderr: string): string | undefined {
  const match = STDERR_SHASUM_PATTERN.exec(stderr ?? '')
  return match?.[1]?.toLowerCase()
}

/**
 * The injectable npm runner, so tests exercise the whole reader with no npm,
 * no network, and no token.
 */
export interface StageCliRunner {
  (
    args: readonly string[],
    cwd: string,
  ): Promise<{ stderr?: string | undefined; stdout?: string | undefined }>
}

async function runNpm(
  args: readonly string[],
  cwd: string,
): Promise<{ stderr?: string | undefined; stdout?: string | undefined }> {
  const result = await execFile('npm', [...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: isWin32(),
  })
  return {
    stderr: String(result.stderr ?? ''),
    stdout: String(result.stdout ?? ''),
  }
}

/**
 * The runner dependency. Production spawns npm; a unit test assigns a script.
 */
export const stageCliDeps: { run: StageCliRunner } = { run: runNpm }

/**
 * The digest npm's own CLI computes for one staged tarball.
 *
 * Confined to a scratch directory because `npm stage download` writes the
 * tarball into the CWD, and the vowen does not litter a checkout with release
 * artifacts. The directory is removed even when the run throws.
 *
 * No token is passed, read, or logged here: npm resolves its own credential
 * from the environment's `npm config`, exactly as an operator's shell would.
 */
export async function readStageCliDigest(
  stageId: string,
): Promise<StageCliDigest> {
  if (!isStageId(stageId)) {
    return { reachable: false }
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-stage-cli-'))
  try {
    const result = await stageCliDeps.run(
      ['stage', 'download', stageId, '--json'],
      dir,
    )
    const parsed = parseStageDownloadJson(result.stdout ?? '')
    if (parsed.shasum) {
      return parsed
    }
    const fromStderr = parseStageDownloadStderr(result.stderr ?? '')
    return fromStderr ? { ...parsed, shasum: fromStderr } : parsed
  } catch {
    return { reachable: false }
  } finally {
    await safeDelete(dir)
  }
}

/**
 * The subcommand surface as operator-facing lines, aliases and flags included.
 */
export function formatStageSurface(): string[] {
  const lines: string[] = []
  for (let i = 0, { length } = STAGE_SUBCOMMANDS; i < length; i += 1) {
    const sub = STAGE_SUBCOMMANDS[i]!
    const kind = isStageReadSubcommand(sub.name) ? 'read ' : 'WRITE'
    const alias = sub.aliases?.length
      ? ` (aliases: ${sub.aliases.join(', ')})`
      : ''
    lines.push(`${kind}  ${sub.usage}${alias}`)
    lines.push(`       flags: ${sub.params.map(p => `--${p}`).join(' ')}`)
  }
  return lines
}
