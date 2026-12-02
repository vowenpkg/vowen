import { safeProcessEnv } from '../../../process/safe-env.mts'
import { gitSpawn, gitSync } from '../../../git/exec.mts'
import { normalizePath } from '../../../paths/normalize.mts'
import { commitAdminPushTrackingRef } from './tracking/transaction.mts'
import { scanFilesAtCommit } from '../../../../../template/base/universal/.git-hooks/_shared/push/file-scan.mts'

export interface AdminPushDestination {
  host: string
  owner: string
  pushUrl: string
  repo: string
}

export interface AdminPushGitOptions {
  runGit?: ((args: readonly string[], cwd: string) => GitResult) | undefined
  runGitAsync?:
    | ((args: readonly string[], cwd: string) => Promise<GitResult>)
    | undefined
  scanCommitTree?: ((commitSha: string, repoRoot: string) => number) | undefined
  commitTrackingRef?: typeof commitAdminPushTrackingRef | undefined
}

export interface GitResult {
  code: number
  stderr: string
  stdout: string
}

const ADMIN_PUSH_TRANSFER_TIMEOUT_MS = 300_000

function defaultRunGit(
  args: readonly string[],
  cwd: string,
  options?: { timeout?: number | undefined } | undefined,
): GitResult {
  const opts = { __proto__: null, ...options }
  const environment = safeProcessEnv()
  const result = gitSync([...args], {
    cwd,
    env: {
      ...environment,
      GH_PROMPT_DISABLED: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
    timeout: opts.timeout ?? 60_000,
  })
  return {
    code: result.status ?? 1,
    stderr: String(result.stderr ?? ''),
    stdout: String(result.stdout ?? ''),
  }
}
function destinationFromParts(
  host: string,
  path: string,
): AdminPushDestination | undefined {
  const cleanPath = path.replace(/\.git$/u, '').replace(/^\//u, '')
  const parts = normalizePath(cleanPath).split('/')
  if (
    host.toLowerCase() !== 'github.com' ||
    !/^[a-z0-9.-]+$/iu.test(host) ||
    parts.length !== 2 ||
    !/^[a-z0-9_.-]+$/iu.test(parts[0] ?? '') ||
    !/^[a-z0-9_.-]+$/iu.test(parts[1] ?? '') ||
    /[?#\\]/u.test(cleanPath)
  ) {
    return undefined
  }
  return {
    host: host.toLowerCase(),
    owner: parts[0]!,
    pushUrl: `https://${host.toLowerCase()}/${parts[0]}/${parts[1]}.git`,
    repo: parts[1]!,
  }
}

function isCommitSha(value: string): boolean {
  // Accept a full SHA-1 or SHA-256 object id, and reject abbreviated ids.
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(value)
}

export function parseAdminPushDestination(
  remoteUrl: string,
): AdminPushDestination | undefined {
  const value = remoteUrl.trim()
  // Parse optional user@host:path syntax; reject slash paths and empty tails.
  const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/u.exec(value)
  if (scp && !value.includes('://')) {
    return destinationFromParts(scp[1]!, scp[2]!)
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return undefined
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'ssh:') ||
    (parsed.protocol === 'https:' &&
      (parsed.username.length > 0 || parsed.password.length > 0)) ||
    (parsed.protocol === 'ssh:' &&
      (parsed.password.length > 0 ||
        (parsed.username.length > 0 && parsed.username !== 'git'))) ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    return undefined
  }
  return destinationFromParts(parsed.hostname, parsed.pathname)
}

export function readAdminPushDestination(
  repoRoot: string,
  options?: AdminPushGitOptions | undefined,
): AdminPushDestination {
  const opts = { __proto__: null, ...options } as typeof options
  const runGit = opts?.runGit ?? defaultRunGit
  const result = runGit(['remote', 'get-url', '--push', 'origin'], repoRoot)
  if (result.code !== 0) {
    throw new Error(
      `Could not read origin's push destination. Where: ${repoRoot}. Saw: ${result.stderr.trim() || `git exit ${result.code}`}. Fix: configure one origin push URL for a GitHub repository.`,
    )
  }
  const destination = parseAdminPushDestination(result.stdout)
  if (!destination) {
    throw new Error(
      `Origin's push destination is unsupported. Where: ${repoRoot}. Saw: a non-GitHub URL or a URL with embedded credentials. Fix: use one GitHub origin push URL without credentials in the URL.`,
    )
  }
  return destination
}

export function readAdminPushHead(
  repoRoot: string,
  options?: AdminPushGitOptions | undefined,
): string {
  const opts = { __proto__: null, ...options } as typeof options
  const runGit = opts?.runGit ?? defaultRunGit
  const result = runGit(['rev-parse', '--verify', 'HEAD^{commit}'], repoRoot)
  const sha = result.stdout.trim()
  if (result.code !== 0 || !isCommitSha(sha)) {
    throw new Error(
      `Could not resolve the exact HEAD commit. Where: ${repoRoot}. Saw: ${result.stderr.trim() || sha || `git exit ${result.code}`}. Fix: check out a commit before pushing.`,
    )
  }
  return sha
}

function isPushableBranchName(branch: string, validationExit: number): boolean {
  return (
    branch.length > 0 &&
    validationExit === 0 &&
    !branch.startsWith('-') &&
    !branch.includes('..') &&
    !branch.includes('@{') &&
    !branch.endsWith('/') &&
    !branch.endsWith('.') &&
    !branch.includes('//')
  )
}

export function readAdminPushBranch(
  repoRoot: string,
  options?: AdminPushGitOptions | undefined,
): string {
  const opts = { __proto__: null, ...options } as typeof options
  const runGit = opts?.runGit ?? defaultRunGit
  const result = runGit(['symbolic-ref', '--quiet', 'HEAD'], repoRoot)
  const ref = result.stdout.trim()
  const branch = ref.startsWith('refs/heads/')
    ? ref.slice('refs/heads/'.length)
    : ''
  const validation = branch
    ? runGit(['check-ref-format', '--branch', branch], repoRoot)
    : undefined
  if (
    result.code !== 0 ||
    !isPushableBranchName(branch, validation?.code ?? 1)
  ) {
    throw new Error(
      `Could not resolve a pushable checked-out branch. Where: ${repoRoot}. Saw: ${result.stderr.trim() || branch || 'detached HEAD'}; wanted a local branch name. Fix: check out the branch to push.`,
    )
  }
  return branch
}

export function readAdminPushRemoteSha(
  destination: AdminPushDestination,
  branch: string,
  repoRoot: string,
  options?: AdminPushGitOptions | undefined,
): string | undefined {
  const opts = { __proto__: null, ...options } as typeof options
  const runGit = opts?.runGit ?? defaultRunGit
  const result = runGit(
    gitCredentialArgs([
      'ls-remote',
      '--refs',
      destination.pushUrl,
      `refs/heads/${branch}`,
    ]),
    repoRoot,
  )
  return parseAdminPushRemoteSha(destination, branch, result)
}

export async function readAdminPushRemoteShaAsync(
  destination: AdminPushDestination,
  branch: string,
  repoRoot: string,
  options?: AdminPushGitOptions | undefined,
): Promise<string | undefined> {
  const opts = { __proto__: null, ...options } as typeof options
  const args = gitCredentialArgs([
    'ls-remote',
    '--refs',
    destination.pushUrl,
    `refs/heads/${branch}`,
  ])
  const result = opts?.runGitAsync
    ? await opts.runGitAsync(args, repoRoot)
    : await defaultRunGitAsync(args, repoRoot)
  return parseAdminPushRemoteSha(destination, branch, result)
}

function parseAdminPushRemoteSha(
  destination: AdminPushDestination,
  branch: string,
  result: GitResult,
): string | undefined {
  if (result.code !== 0) {
    throw new Error(
      `Could not read the current default-branch commit. Where: ${destination.owner}/${destination.repo}. Saw: ${result.stderr.trim() || `git exit ${result.code}`}. Fix: confirm GitHub CLI authentication and repository access.`,
    )
  }
  const line = result.stdout.trim()
  if (!line) {
    return undefined
  }
  const [sha, ref, ...extra] = line.split(/\s+/u)
  if (
    !sha ||
    ref !== `refs/heads/${branch}` ||
    extra.length > 0 ||
    !isCommitSha(sha)
  ) {
    throw new Error(
      `Remote ref response is malformed. Where: ${destination.owner}/${destination.repo}. Saw: ${line.slice(0, 120)}. Fix: inspect the remote branch before retrying.`,
    )
  }
  return sha
}

async function defaultRunGitAsync(
  args: readonly string[],
  cwd: string,
): Promise<GitResult> {
  try {
    const result = await gitSpawn([...args], {
      cwd,
      env: {
        ...safeProcessEnv(),
        GH_PROMPT_DISABLED: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
      timeout: 60_000,
    })
    return {
      code: result.code ?? 1,
      stderr: String(result.stderr ?? ''),
      stdout: String(result.stdout ?? ''),
    }
  } catch (error) {
    const failure = error as {
      code?: number | undefined
      stderr?: unknown | undefined
      stdout?: unknown | undefined
    }
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stderr: String(failure.stderr ?? error),
      stdout: String(failure.stdout ?? ''),
    }
  }
}

function gitCredentialArgs(args: readonly string[]): string[] {
  return [
    '-c',
    'credential.helper=',
    '-c',
    'credential.helper=!gh auth git-credential',
    ...args,
  ]
}

export function verifyAdminPushHead(
  repoRoot: string,
  sourceSha: string,
  options?: AdminPushGitOptions | undefined,
): void {
  const opts = { __proto__: null, ...options } as typeof options
  const runGit = opts?.runGit ?? defaultRunGit
  if (!isCommitSha(sourceSha)) {
    throw new Error(
      `The push source is not a full commit SHA. Where: ${repoRoot}. Saw: ${sourceSha}. Fix: capture the checked-out HEAD before pushing.`,
    )
  }
  const signature = runGit(['verify-commit', sourceSha], repoRoot)
  if (signature.code !== 0) {
    throw new Error(
      `The pushed HEAD commit is unsigned or has an invalid signature. Where: ${sourceSha}. Saw: ${signature.stderr.trim() || `git exit ${signature.code}`}. Fix: sign the current commit before pushing.`,
    )
  }
  const scan = opts?.scanCommitTree ?? scanFilesAtCommit
  const findings = scan(sourceSha, repoRoot)
  if (findings > 0) {
    throw new Error(
      `Admin push snapshot scan found ${findings} finding(s). Where: ${repoRoot}. Saw: the delivered tree failed a safety scan; wanted zero findings. Fix: resolve the reported content before pushing.`,
    )
  }
}

export function pushAdminBranch(
  config: {
    branch: string
    destination: AdminPushDestination
    expectedRemoteSha: string
    forceWithLease: boolean
    repoRoot: string
    sourceSha: string
  },
  options?: AdminPushGitOptions | undefined,
): GitResult {
  const opts = { __proto__: null, ...options } as typeof options
  const runGit =
    opts?.runGit ??
    ((args: readonly string[], cwd: string) =>
      defaultRunGit(args, cwd, { timeout: ADMIN_PUSH_TRANSFER_TIMEOUT_MS }))
  const pushArgs = (url: string) =>
    gitCredentialArgs([
      'push',
      '--no-verify',
      '--no-follow-tags',
      ...(config.forceWithLease
        ? [
            `--force-with-lease=refs/heads/${config.branch}:${config.expectedRemoteSha}`,
          ]
        : []),
      url,
      `${config.sourceSha}:refs/heads/${config.branch}`,
    ])
  const sshUrl = `git@${config.destination.host}:${config.destination.owner}/${config.destination.repo}.git`
  const sshResult = runGit(pushArgs(sshUrl), config.repoRoot)
  if (sshResult.code === 0) {
    return sshResult
  }
  const httpsResult = runGit(
    pushArgs(config.destination.pushUrl),
    config.repoRoot,
  )
  if (httpsResult.code === 0) {
    return httpsResult
  }
  return {
    ...httpsResult,
    stderr: [
      'SSH push failed:',
      sshResult.stderr.trim() || `git exit ${sshResult.code}`,
      'HTTPS fallback failed:',
      httpsResult.stderr.trim() || `git exit ${httpsResult.code}`,
    ].join('\n'),
  }
}

export function pushRegularBranch(
  config: {
    branch: string
    destination: AdminPushDestination
    expectedRemoteSha: string | undefined
    forceWithLease: boolean
    repoRoot: string
    sourceSha: string
  },
  options?: AdminPushGitOptions | undefined,
): GitResult {
  const opts = { __proto__: null, ...options } as typeof options
  const runGit =
    opts?.runGit ??
    ((args: readonly string[], cwd: string) =>
      defaultRunGit(args, cwd, { timeout: ADMIN_PUSH_TRANSFER_TIMEOUT_MS }))
  const result = runGit(
    [
      'push',
      '--no-follow-tags',
      ...(config.forceWithLease && config.expectedRemoteSha !== undefined
        ? [
            `--force-with-lease=refs/heads/${config.branch}:${config.expectedRemoteSha}`,
          ]
        : []),
      config.destination.pushUrl,
      `${config.sourceSha}:refs/heads/${config.branch}`,
    ],
    config.repoRoot,
  )
  return result
}

export interface AdminPushTrackingRefresh {
  status: 'current' | 'failed' | 'preserved' | 'skipped' | 'updated'
  ref?: string | undefined
  reason?: string | undefined
}

export interface AdminPushTrackingConfig {
  branch: string
  destination: AdminPushDestination
  repoRoot: string
  sourceSha: string
}

function trackingOriginMatches(
  config: AdminPushTrackingConfig,
  trackingRef: string,
  runGit: NonNullable<AdminPushGitOptions['runGit']>,
): boolean {
  for (const args of [
    ['remote', 'get-url', '--all', 'origin'],
    ['remote', 'get-url', '--push', '--all', 'origin'],
  ]) {
    const result = runGit(args, config.repoRoot)
    const destination = parseAdminPushDestination(result.stdout)
    if (
      result.code !== 0 ||
      !destination ||
      destination.host.toLowerCase() !==
        config.destination.host.toLowerCase() ||
      destination.owner.toLowerCase() !==
        config.destination.owner.toLowerCase() ||
      destination.repo.toLowerCase() !== config.destination.repo.toLowerCase()
    ) {
      return false
    }
  }
  const mapping = runGit(
    ['config', '--get-all', 'remote.origin.fetch'],
    config.repoRoot,
  )
  const allowed = new Set([
    'refs/heads/*:refs/remotes/origin/*',
    `refs/heads/${config.branch}:${trackingRef}`,
  ])
  return (
    mapping.code === 0 &&
    mapping.stdout
      .trim()
      .split(/\r?\n/u)
      .every(refspec => allowed.has(refspec.replace(/^\+/u, '')))
  )
}

function readTrackingSnapshot(
  config: AdminPushTrackingConfig,
  ref: string,
  runGit: NonNullable<AdminPushGitOptions['runGit']>,
): { sha: string } | AdminPushTrackingRefresh {
  const symbolic = runGit(['symbolic-ref', '--quiet', ref], config.repoRoot)
  if (symbolic.code === 0) {
    return { status: 'skipped', ref, reason: 'symbolic-ref' }
  }
  if (symbolic.code !== 1) {
    return { status: 'failed', ref, reason: 'git-error' }
  }
  const snapshot = runGit(
    ['rev-parse', '--verify', '--quiet', ref],
    config.repoRoot,
  )
  if (snapshot.code === 1) {
    return { status: 'skipped', ref, reason: 'missing-ref' }
  }
  const sha = snapshot.stdout.trim()
  return snapshot.code !== 0 || !isCommitSha(sha)
    ? { status: 'failed', ref, reason: 'git-error' }
    : { sha }
}

export async function refreshAdminPushTrackingRef(
  config: AdminPushTrackingConfig,
  options?: AdminPushGitOptions | undefined,
): Promise<AdminPushTrackingRefresh> {
  const opts = { __proto__: null, ...options } as typeof options
  const runGit =
    opts?.runGit ?? ((args, cwd) => defaultRunGit(args, cwd, { timeout: 1000 }))
  const ref = `refs/remotes/origin/${config.branch}`
  try {
    if (
      !isCommitSha(config.sourceSha) ||
      runGit(['check-ref-format', ref], config.repoRoot).code !== 0
    ) {
      return { status: 'skipped', ref, reason: 'invalid-ref' }
    }
    if (!trackingOriginMatches(config, ref, runGit)) {
      return { status: 'skipped', ref, reason: 'origin-mismatch' }
    }
    const snapshot = readTrackingSnapshot(config, ref, runGit)
    if ('status' in snapshot) {
      return snapshot
    }
    const previousSha = snapshot.sha
    if (previousSha === config.sourceSha) {
      return { status: 'current', ref }
    }
    const ancestor = runGit(
      ['merge-base', '--is-ancestor', previousSha, config.sourceSha],
      config.repoRoot,
    )
    if (ancestor.code === 1) {
      return { status: 'preserved', ref, reason: 'not-ancestor' }
    }
    if (ancestor.code !== 0) {
      return { status: 'failed', ref, reason: 'git-error' }
    }
    const commitTrackingRef =
      opts?.commitTrackingRef ?? commitAdminPushTrackingRef
    const updated = await commitTrackingRef({
      repoRoot: config.repoRoot,
      ref,
      sourceSha: config.sourceSha,
      previousSha,
      inspectPrepared() {
        return (
          runGit(['symbolic-ref', '--quiet', ref], config.repoRoot).code ===
            1 && trackingOriginMatches(config, ref, runGit)
        )
      },
    })
    return updated === 'updated'
      ? { status: 'updated', ref }
      : {
          status: updated,
          ref,
          reason: updated === 'failed' ? 'git-error' : 'compare-failed',
        }
  } catch {
    return { status: 'failed', ref, reason: 'git-error' }
  }
}
