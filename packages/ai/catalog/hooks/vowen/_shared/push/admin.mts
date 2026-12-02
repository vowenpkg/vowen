import { spawnSync } from '../child-process.mts'

import { PUSH_PERMISSION_TTL_MS } from '../../../../../../../.vowen/scripts/state/db.mts'
import { readRepositoryAdminAccess } from '../../../../../../../.vowen/scripts/github/admin/access.mts'

// A probe must never hang a push. `gh` is a local binary talking to a warm API;
// anything past this is a network problem, and the answer is "not established".
const PROBE_TIMEOUT_MS = 5000
/**
 * The `owner/name` slug the checkout at `cwd` tracks as origin, or ''.
 */
export function originRepoSlug(cwd: string | undefined): string {
  const origin = spawnSync(
    'git',
    ['remote', 'get-url', '--push', '--all', 'origin'],
    {
      ...(cwd ? { cwd } : {}),
      stdio: 'pipe',
      timeout: PROBE_TIMEOUT_MS,
    },
  )
  if (origin.error || origin.status !== 0) {
    return ''
  }
  const repo = githubPushRepoSlug(String(origin.stdout))
  const fetched = spawnSync('git', ['remote', 'get-url', 'origin'], {
    ...(cwd ? { cwd } : {}),
    stdio: 'pipe',
    timeout: PROBE_TIMEOUT_MS,
  })
  if (
    fetched.error ||
    fetched.status !== 0 ||
    githubPushRepoSlug(String(fetched.stdout)) !== repo
  ) {
    return ''
  }
  return repo
}

export function githubPushRepoSlug(output: string): string {
  const urls = output.trim().split(/\r?\n/)
  if (urls.length !== 1) {
    return ''
  }
  // One GitHub transport prefix, followed by exactly owner/repo.
  const match =
    /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(
      urls[0] ?? '',
    )
  if (
    !match ||
    match[1] === '.' ||
    match[1] === '..' ||
    match[2] === '.' ||
    match[2] === '..'
  ) {
    return ''
  }
  return `${match[1]}/${match[2]}`
}

/**
 * The `gh` account this machine is authenticated as, or ''.
 */
export function ghLogin(): string {
  const result = spawnSync(
    'gh',
    ['api', '--hostname', 'github.com', 'user', '--jq', '.login'],
    {
      stdio: 'pipe',
      timeout: PROBE_TIMEOUT_MS,
    },
  )
  if (result.error || result.status !== 0) {
    return ''
  }
  return String(result.stdout).trim()
}

/**
 * What `gh` reports about the viewer's permissions on `repo`.
 *
 * Parsed from the two booleans that decide this, rather than the coarse
 * `permission` string, because `maintain` and `admin` are separate grants and
 * only one of them implies the ability to manage protection.
 */
export function probePushPermission(
  repo: string,
): { admin: boolean; maintain: boolean } | undefined {
  const result = spawnSync(
    'gh',
    [
      'api',
      '--hostname',
      'github.com',
      `repos/${repo}`,
      '--jq',
      '[.permissions.admin, .permissions.maintain] | @tsv',
    ],
    { stdio: 'pipe', timeout: PROBE_TIMEOUT_MS },
  )
  if (result.error || result.status !== 0) {
    return undefined
  }
  return parsePermissionTsv(String(result.stdout))
}

/**
 * Parse the two-field TSV the probe asks for. Pure, so the parsing is testable
 * without `gh`.
 *
 * Anything that is not an explicit `true`/`false` pair is unusable: a repo the
 * token cannot see returns nulls, and reading a null as `false` would be right
 * by accident while reading it as `true` would hand out an entitlement nobody
 * granted.
 */
export function parsePermissionTsv(
  stdout: string,
): { admin: boolean; maintain: boolean } | undefined {
  const fields = stdout.trim().split('\t')
  if (fields.length !== 2) {
    return undefined
  }
  const { 0: admin, 1: maintain } = fields
  if (
    (admin !== 'false' && admin !== 'true') ||
    (maintain !== 'false' && maintain !== 'true')
  ) {
    return undefined
  }
  return { admin: admin === 'true', maintain: maintain === 'true' }
}

/**
 * Whether a cached answer is still inside the TTL.
 */
export function permissionIsFresh(checkedAt: number, now: number): boolean {
  return checkedAt <= now && now - checkedAt < PUSH_PERMISSION_TTL_MS
}

/**
 * Whether this operator holds admin on the repo the checkout at `cwd` pushes
 * to.
 *
 * Reads the cache first, probes on a miss or an expiry, and records whatever it
 * learns. Returns false for every uncertainty.
 */
export function viewerHasPushAdmin(
  cwd: string | undefined,
  now: number = Date.now(),
): boolean {
  const slug = originRepoSlug(cwd)
  const { 0: owner, 1: repo } = slug.split('/')
  if (!owner || !repo) {
    return false
  }
  return (
    readRepositoryAdminAccess({ host: 'github.com', owner, repo, now })
      ?.admin === true
  )
}
