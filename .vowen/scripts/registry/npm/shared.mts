import { parseStageAnnouncements } from '../../npm/publish/stage/followup/identity.mts'
/**
 * @file Npm-specific shared helpers for the npm-publish modes: the staged-entry
 *   shape, package.json + staged-shasum readers, the `npm stage list` fetch,
 *   prior-provenance lookup, and the staging-expected trust check consumed by
 *   both staging and direct publishing.
 */

import os from 'node:os'

import {
  extractFirstJson,
  logApproveHandoff,
  rootPath,
  runCapture,
} from '../shared.mts'
import { fetchVersionTrustInfo } from './registry.mts'
import { resolveNpmStageCommand } from './stage-command.mts'
import { resolveNpmWorkspaceLayout } from './workspace.mts'

// The approve leg an operator runs after staging. `publish:npm` is
// channel-enforced on every npm-registry member (RELEASE_SCRIPTS_BY_CHANNEL),
// so this resolves in exactly the repos that reach the staged message, and it
// routes through the fixed approval entry that verify-before-publish-guard
// sanctions. This string is printed as the operator's next step.
export const NPM_APPROVE_COMMAND = 'pnpm run npm:approve'

// Who owns the promotion, stated once so nobody reads approve.mts to find out.
// It runs `npm stage approve` against the registry itself (approve.mts's
// runApprove), so the operator's only manual step is the 2FA challenge.
export const NPM_APPROVE_OWNERSHIP =
  'That command verifies and scans the staged artifact, then runs `npm stage ' +
  'approve` from your machine. The release pipeline reserves the version and ' +
  'git tag before staging. Your only manual step is the 2FA challenge.'

/**
 * Print the staged-to-approve handoff for the npm registry. Called ONCE at the
 * end of a staging run — single subject or multi-package workspace — so the
 * actionable command is the last thing on screen rather than a tail repeated
 * per package.
 */
export function logNpmApproveHandoff(): void {
  logApproveHandoff(NPM_APPROVE_COMMAND, NPM_APPROVE_OWNERSHIP)
}

/**
 * The working directory for bare `npm` invocations (whoami/login/logout). Two
 * constraints pin it to the OS temp dir and nowhere else: it must sit outside
 * the repo, whose devEngines pins pnpm and vetoes bare `npm`, and it must sit
 * outside the OS home dir, because lib's spawn treats the child cwd as the
 * UNTRUSTED ROOT and drops every PATH entry under it — with a home-dir cwd
 * that is fnm/nvm/`~/Library/pnpm`/the sfw shims, i.e. every npm a
 * version-manager user has, and the bare-name fallback then ENOENTs.
 */
export function npmScratchCwd(): string {
  return os.tmpdir()
}

/**
 * Raised when the staged-entry listing could not be AUTHENTICATED. The stage
 * endpoints 401 without npm auth and `npm stage list`'s failure output
 * parses as an EMPTY list — the 6.2.1 run recorded that as verify=failed
 * "0 staged entries", a false negative that stranded the pipeline. Callers
 * must treat this error as "auth unavailable", never as an empty stage list.
 */
export class StageListAuthError extends Error {}

export interface StageListEntry {
  name?: string | undefined
  version?: string | undefined
  stageId?: string | undefined
  // sha1 hex npm recorded for the staged tarball. `npm stage list --json` is
  // the ONLY pre-approve source of the server-side digest — a staged version is
  // not in the public packument, so fetchVersionTrustInfo can't see it. Live
  // npm emits it top-level as `shasum`, verified against a real staged run;
  // readStagedShasum keeps the `dist.shasum` probe as a fallback and the gate
  // fails LOUD, never silently skips, when none resolve.
  shasum?: string | undefined
}

export interface NpmStageUploadEvidence {
  distTag: string
  name: string
  stageId: string
  stageSha1: string
  stageSha512: string
  version: string
}

export type NpmStageEvidenceRecorder = (
  stage: NpmStageUploadEvidence,
) => void | Promise<void>

export function matchNpmStageUploadEvidence(config: {
  distTag: string
  output: string
  name: string
  sha1: string
  sha512: string
  version: string
}): NpmStageUploadEvidence {
  const matches = parseStageAnnouncements(config.output).filter(
    entry => entry.name === config.name && entry.version === config.version,
  )
  const stageId = matches[0]?.stageId
  if (
    matches.length !== 1 ||
    typeof stageId !== 'string' ||
    !/^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(
      stageId,
    )
  ) {
    throw new Error(
      `Expected one valid npm stage for ${config.name}@${config.version} in the successful upload response; saw ${matches.length}. Continue the recorded upload without uploading this version again.`,
    )
  }
  return {
    distTag: config.distTag,
    name: config.name,
    stageId,
    stageSha1: config.sha1,
    stageSha512: config.sha512,
    version: config.version,
  }
}

/**
 * The PUBLISH SUBJECT's name/version/repository — the root package.json for a
 * plain repo, the `publishConfig.directory` manifest for a redirected monorepo
 * like vowen-registry, and the MAIN package (+ lockstep version source) for
 * a multi-package workspace like decmpfs/stuie. Every guard that keys on
 * "this repo's package" (already-published refusal, cross-repo pack refusal,
 * approve's local-entry match) must see the subject, never a private root.
 * `root` is injectable for tests.
 */
export function readPackageJson(root: string = rootPath): {
  name: string
  version: string
  repository?: string | { url?: string | undefined } | undefined
} {
  const layout = resolveNpmWorkspaceLayout(root)
  return {
    name: layout.versionSource.name,
    repository: layout.repository,
    version: layout.versionSource.version,
  }
}

/**
 * Extract the staged tarball's sha1 from an `npm stage list --json` entry.
 * Live npm emits top-level `shasum`, verified against a real staged run;
 * `dist.shasum` stays as a fallback probe. Returns undefined when none
 * resolve; the pre-approve gate then fails LOUD, never silently skips, so a
 * field-name drift surfaces as a hard stop, not a false-green. (`integrity` is
 * sha512 — a different axis — so it is not reduced to sha1 here.)
 */
export function readStagedShasum(entry: {
  dist?: { shasum?: unknown | undefined } | undefined
  shasum?: unknown | undefined
}): string | undefined {
  if (typeof entry.shasum === 'string' && entry.shasum) {
    return entry.shasum
  }
  if (typeof entry.dist?.shasum === 'string' && entry.dist.shasum) {
    return entry.dist.shasum
  }
  return undefined
}

// A raw `npm stage list --json` entry across the shapes we've seen: live npm
// emits `{ id, packageName, version, shasum, … }`; the older keyed-map
// shape used `{ stageId, name, … }`.
interface RawStageEntry {
  dist?: { shasum?: unknown | undefined } | undefined
  id?: unknown | undefined
  name?: unknown | undefined
  packageName?: unknown | undefined
  shasum?: unknown | undefined
  stageId?: unknown | undefined
  version?: unknown | undefined
}

function normalizeStageEntry(raw: RawStageEntry): StageListEntry | undefined {
  const stageId =
    typeof raw.id === 'string' && raw.id
      ? raw.id
      : typeof raw.stageId === 'string' && raw.stageId
        ? raw.stageId
        : undefined
  if (!stageId) {
    return undefined
  }
  const name =
    typeof raw.packageName === 'string' && raw.packageName
      ? raw.packageName
      : typeof raw.name === 'string' && raw.name
        ? raw.name
        : undefined
  return {
    name,
    shasum: readStagedShasum(raw),
    stageId,
    version: typeof raw.version === 'string' ? raw.version : undefined,
  }
}

function stageEntryIsComplete(entry: StageListEntry | undefined): boolean {
  return Boolean(entry?.stageId && entry.name && entry.version)
}

function readStageListValue(
  stdout: string,
  options?: { strict?: boolean | undefined } | undefined,
): unknown {
  const { strict = false } = { __proto__: null, ...options } as NonNullable<
    typeof options
  >
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout.trim())
  } catch {
    const json = extractFirstJson(stdout)
    if (!json) {
      if (strict) {
        throw new Error(
          'Cannot read staged packages.\n  Where: staging response.\n  Saw: invalid JSON; wanted a complete listing.\n  Fix: retry the staging request.',
        )
      }
      return []
    }
    try {
      parsed = JSON.parse(json)
    } catch {
      if (strict) {
        throw new Error(
          'Cannot read staged packages.\n  Where: staging response.\n  Saw: invalid JSON; wanted a complete listing.\n  Fix: retry the staging request.',
        )
      }
      return []
    }
  }
  return parsed
}

/**
 * Parse `npm stage list --json` output into normalized entries. Live npm
 * verified against a real staged run, emits an ARRAY of
 * `{ id, packageName, version, shasum, … }`; the older keyed-map shape
 * (`{ '<name>@<version>': { stageId, name, … } }`) is kept as a fallback.
 * Strict mode rejects invalid collections and incomplete identities. The
 * default parser drops entries without a stage ID. Pure — exported for tests.
 */
export function parseStageListJson(
  stdout: string,
  options?: { strict?: boolean | undefined } | undefined,
): StageListEntry[] {
  const { strict = false } = { __proto__: null, ...options } as NonNullable<
    typeof options
  >
  const parsed = readStageListValue(stdout, { strict })
  if (strict && (parsed === null || typeof parsed !== 'object')) {
    throw new Error(
      'Cannot read staged packages.\n  Where: staging response.\n  Saw: invalid collection; wanted a complete listing.\n  Fix: retry the staging request.',
    )
  }
  const rawEntries: Array<RawStageEntry | undefined> = Array.isArray(parsed)
    ? (parsed as Array<RawStageEntry | undefined>)
    : parsed !== null && typeof parsed === 'object'
      ? (Object.values(parsed) as Array<RawStageEntry | undefined>)
      : []
  const result: StageListEntry[] = []
  for (let i = 0, { length } = rawEntries; i < length; i += 1) {
    const raw = rawEntries[i]
    const entry = raw ? normalizeStageEntry(raw) : undefined
    if (strict && !stageEntryIsComplete(entry)) {
      throw new Error(
        'Cannot read staged packages.\n  Where: staging response entry.\n  Saw: incomplete identity; wanted package, version, and stage ID.\n  Fix: inspect npm staging and retry with complete records.',
      )
    }
    if (entry) {
      result.push(entry)
    }
  }
  return result
}

/**
 * Resolve all currently-staged packages by running `npm stage list --json` and
 * strictly validating the output (see parseStageListJson). An empty result
 * requires `npm whoami` to prove local npm auth. Non-zero exits and malformed
 * responses fail closed. An unauthenticated listing 401s and its output parses
 * as an EMPTY list, indistinguishable from "nothing staged". Without that proof
 * this throws StageListAuthError carrying the whoami evidence, so a missing
 * token can never masquerade as "0 staged entries".
 */
export async function listStagedPackages(
  options: {
    resolveStageCommand?: typeof resolveNpmStageCommand | undefined
  } = {},
): Promise<StageListEntry[]> {
  const stageCommand = (options.resolveStageCommand ?? resolveNpmStageCommand)()
  const { code, stdout } = await runCapture(
    stageCommand.command,
    [...stageCommand.argsPrefix, 'stage', 'list', '--json'],
    npmScratchCwd(),
  )
  const entries = parseStageListJson(stdout)
  if (code === 0 && entries.length > 0) {
    return parseStageListJson(stdout, { strict: true })
  }
  const whoami = await runCapture(
    stageCommand.command,
    [...stageCommand.argsPrefix, 'whoami'],
    npmScratchCwd(),
  )
  if (whoami.code !== 0) {
    throw new StageListAuthError(
      `\`npm whoami\` exited ${whoami.code} — no npm auth, so the staging ` +
        `endpoints 401 — and \`npm stage list --json\` exited ${code} with ` +
        `${entries.length} parseable entr${entries.length === 1 ? 'y' : 'ies'}. ` +
        `An unauthenticated stage list parses as EMPTY; refusing to report ` +
        `"0 staged entries" without auth.`,
    )
  }
  if (code !== 0) {
    throw new Error(
      `Cannot read staged packages.\n  Where: npm stage list --json.\n  Saw: exit ${code}; wanted a successful authenticated listing.\n  Fix: resolve the staging request failure and retry.`,
    )
  }
  return parseStageListJson(stdout, { strict: true })
}

/**
 * Detect whether this package has previously been published via the staged
 * path. Returns true when ANY published version of `pkg.name` carries the
 * registry packument's `_npmUser.approver` field — the signal pnpm uses for its
 * `stagedPublish` trust-evidence tier (see github.com/pnpm/pnpm pull 12056). A
 * package with an approver in its history has chosen the strongest trust path
 * available; downgrading to direct publishing for a new version would erase
 * that signal in the package's trust chain.
 *
 * Used by direct publishing to refuse running when the package's prior versions
 * used staging: we want that trade-off to be a deliberate choice, not an
 * accident. First-publish packages, no prior versions, get a pass — they have
 * no staged history to preserve.
 */
export async function isStagingExpected(pkgName: string): Promise<boolean> {
  try {
    const versions = await fetchVersionTrustInfo(pkgName, 'full')
    const versionList = Object.values(versions)
    for (let i = 0, { length } = versionList; i < length; i += 1) {
      if (versionList[i]!.approver !== undefined) {
        return true
      }
    }
  } catch {
    // Network failure / 404 / unparseable packument — treat as
    // "unknown" and don't block the direct publishing path on it.
  }
  return false
}
