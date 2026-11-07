import { parseArgs } from 'node:util'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getGhToken } from '@fleet/lib-stable/env/github'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import {
  getEnvValue,
  safeProcessEnv,
} from '@fleet/lib-stable/env/rewire'
import { gitSpawn } from '../git/exec.mts'
import { commitViaGithubApi } from '../lib/commit-via-github-api.mts'
import type { CommitTreeEntry } from '../lib/commit-via-github-api.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { getScriptArgs } from '../process/script-output.mts'
import type { ScriptResult } from '../process/script-result.mts'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

interface StagedChange {
  mode: '100644' | '100755' | '120000' | '160000'
  path: string
  sha: string | null
}

export interface VerifiedGitHubCommitEntry {
  readonly hash?: string | undefined
  readonly mode?: string | undefined
  readonly path: string
}

const DELETED_GIT_OBJECT: null = null

export function parseStagedGithubChanges(raw: string): StagedChange[] {
  if (!raw) {
    return []
  }
  const fields = raw.split('\0')
  if (fields.pop() !== '' || fields.length % 2 !== 0) {
    throw new Error(
      'Staged Git changes are malformed. Refresh the index before creating the commit.',
    )
  }
  const changes: StagedChange[] = []
  for (let index = 0; index < fields.length; index += 2) {
    // Raw Git diff: old/new modes, full object IDs, and the single-file status.
    const match = /^:(\d{6}) (\d{6}) [a-f\d]{40} ([a-f\d]{40}) [ADMT]$/u.exec(
      fields[index]!,
    )
    const file = fields[index + 1]!
    if (!match || !file) {
      throw new Error(
        'Unsupported staged Git entry. Resolve index conflicts before committing.',
      )
    }
    const deleted = match[2] === '000000'
    const mode = deleted ? match[1] : match[2]
    if (
      mode !== '100644' &&
      mode !== '100755' &&
      mode !== '120000' &&
      mode !== '160000'
    ) {
      throw new Error(
        'Unsupported staged Git file mode. Review the changed entry before committing.',
      )
    }
    changes.push({
      mode,
      path: file,
      sha: deleted ? DELETED_GIT_OBJECT : match[3]!,
    })
  }
  return changes
}

export async function commitStagedGithubChanges(config: {
  cwd: string
  parent: string
  branch: string
  repo: string
  message: string
  token: string
  apiUrl?: string | undefined
  serverUrl?: string | undefined
  verifiedEntries?: readonly VerifiedGitHubCommitEntry[] | undefined
}): Promise<{ sha: string; changed: boolean }> {
  const { cwd } = config
  await gitSpawn(['check-ref-format', `refs/heads/${config.branch}`], { cwd })
  if (!/^[\w.-]+\/[\w.-]+$/u.test(config.repo) || !config.token) {
    throw new Error(
      'GitHub commit requires an owner/repository and a GitHub App token. Set GH_TOKEN before retrying.',
    )
  }
  const parent = (
    await gitSpawn(
      [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${config.parent}^{commit}`,
      ],
      { cwd },
    )
  ).stdout
    .toString()
    .trim()
  const previousHead = (await gitSpawn(['rev-parse', 'HEAD'], { cwd })).stdout
    .toString()
    .trim()
  const baseTreeSha = (
    await gitSpawn(['rev-parse', `${parent}^{tree}`], { cwd })
  ).stdout
    .toString()
    .trim()
  const { expectedTreeSha, changes } = config.verifiedEntries
    ? await readVerifiedGitHubCommit(config.verifiedEntries, parent, cwd)
    : await readStagedGitHubCommit(parent, cwd)
  if (expectedTreeSha === baseTreeSha) {
    return { sha: parent, changed: false }
  }
  const entries = await readGithubCommitEntries(changes, cwd)
  const sha = await commitViaGithubApi({
    apiUrl: config.apiUrl,
    branch: config.branch,
    files: [],
    entries,
    expectedTreeSha,
    baseTreeSha,
    parentSha: parent,
    message: config.message,
    repo: config.repo,
    token: config.token,
    advanceBranch: false,
  })
  if (!/^[a-f\d]{40}$/u.test(sha)) {
    throw new Error(
      'GitHub returned an invalid commit ID. Inspect the API response before retrying.',
    )
  }
  const serverUrl = config.serverUrl ?? 'https://github.com'
  await gitSpawn(
    ['fetch', '--no-tags', `${serverUrl}/${config.repo}.git`, sha],
    {
      cwd,
      env: {
        ...safeProcessEnv(),
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: `http.${serverUrl}/.extraheader`,
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${config.token}`).toString('base64')}`,
      },
    },
  )
  const fetchedTree = (
    await gitSpawn(['rev-parse', `${sha}^{tree}`], { cwd })
  ).stdout
    .toString()
    .trim()
  const currentTree = config.verifiedEntries
    ? expectedTreeSha
    : (await gitSpawn(['write-tree'], { cwd })).stdout.toString().trim()
  if (fetchedTree !== expectedTreeSha || currentTree !== expectedTreeSha) {
    throw new Error(
      'Signed commit does not match the staged tree. Preserve the checkout and inspect changed bytes before pushing.',
    )
  }
  await gitSpawn(['update-ref', 'HEAD', sha, previousHead], { cwd })
  return { sha, changed: true }
}

async function readStagedGitHubCommit(
  parent: string,
  cwd: string,
): Promise<{
  readonly changes: StagedChange[]
  readonly expectedTreeSha: string
}> {
  const expectedTreeSha = (await gitSpawn(['write-tree'], { cwd })).stdout
    .toString()
    .trim()
  const raw = await gitSpawn(
    [
      'diff',
      '--cached',
      '--raw',
      '--no-abbrev',
      '--no-renames',
      '-z',
      parent,
      '--',
    ],
    { cwd },
  )
  return {
    changes: parseStagedGithubChanges(raw.stdout.toString()),
    expectedTreeSha,
  }
}

async function readVerifiedGitHubCommit(
  verifiedEntries: readonly VerifiedGitHubCommitEntry[],
  parent: string,
  cwd: string,
): Promise<{
  readonly changes: StagedChange[]
  readonly expectedTreeSha: string
}> {
  assertVerifiedGitHubCommitEntries(verifiedEntries)
  const directory = mkdtempSync(path.join(os.tmpdir(), 'github-commit-index-'))
  const env = {
    ...safeProcessEnv(),
    GIT_INDEX_FILE: path.join(directory, 'index'),
  }
  try {
    await gitSpawn(['read-tree', parent], { cwd, env })
    for (const entry of verifiedEntries) {
      if (entry.hash === undefined) {
        await gitSpawn(['update-index', '--force-remove', '--', entry.path], {
          cwd,
          env,
        })
      } else {
        await gitSpawn(
          [
            'update-index',
            '--add',
            '--cacheinfo',
            `${entry.mode},${entry.hash},${entry.path}`,
          ],
          { cwd, env },
        )
      }
    }
    const expectedTreeSha = (
      await gitSpawn(['write-tree'], { cwd, env })
    ).stdout
      .toString()
      .trim()
    const raw = await gitSpawn(
      [
        'diff-tree',
        '-r',
        '--raw',
        '--no-abbrev',
        '--no-renames',
        '-z',
        parent,
        expectedTreeSha,
        '--',
      ],
      { cwd },
    )
    return {
      changes: parseStagedGithubChanges(raw.stdout.toString()),
      expectedTreeSha,
    }
  } finally {
    safeDeleteSync(directory, { recursive: true })
  }
}

function assertVerifiedGitHubCommitEntries(
  entries: readonly VerifiedGitHubCommitEntry[],
): void {
  const paths = new Set<string>()
  for (const entry of entries) {
    const normalizedPath = normalizePath(entry.path)
    const hasHash = entry.hash !== undefined
    const hasMode = entry.mode !== undefined
    if (
      !entry.path ||
      normalizedPath !== entry.path ||
      normalizedPath.startsWith('/') ||
      entry.path.includes('\0') ||
      normalizedPath
        .split('/')
        .some(segment => segment === '.' || segment === '..') ||
      hasHash !== hasMode ||
      (hasHash && !/^[a-f\d]{40}$/u.test(entry.hash)) ||
      (hasMode && entry.mode !== '100644' && entry.mode !== '100755') ||
      paths.has(normalizedPath)
    ) {
      throw new Error(
        'Verified GitHub commit entries are invalid. Recreate the repair snapshot before committing.',
      )
    }
    paths.add(normalizedPath)
  }
}

async function readGithubCommitEntries(
  changes: readonly StagedChange[],
  cwd: string,
): Promise<CommitTreeEntry[]> {
  const entries: CommitTreeEntry[] = []
  for (const change of changes) {
    if (change.mode === '160000') {
      entries.push({ ...change, mode: change.mode, type: 'commit' })
      continue
    }
    const content =
      change.sha === null
        ? change.sha
        : (
            await gitSpawn(['cat-file', 'blob', change.sha], {
              cwd,
              stdioString: false,
            })
          ).stdout
    entries.push({
      path: change.path,
      mode: change.mode,
      type: 'blob',
      content: content === null ? content : Buffer.from(content),
    })
  }
  return entries
}

export async function main(argv: string[]): Promise<ScriptResult> {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      parent: { type: 'string' },
      branch: { type: 'string' },
      repo: { type: 'string' },
      message: { type: 'string' },
      json: { type: 'boolean' },
    },
  })
  const { parent, branch, repo, message } = values
  if (!parent || !branch || !repo || !message) {
    throw new Error(
      'GitHub commit requires --parent, --branch, --repo, and --message. Stage verified changes before retrying.',
    )
  }
  const data = await commitStagedGithubChanges({
    cwd: REPO_ROOT,
    parent,
    branch,
    repo,
    message,
    token: getGhToken() ?? '',
    apiUrl: getEnvValue('GITHUB_API_URL'),
    serverUrl: getEnvValue('GITHUB_SERVER_URL'),
  })
  return { exitCode: 0, data }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'create a GitHub-verified commit from staged files for an authenticated branch push',
  help: `Usage: node scripts/vowen/github/commit.mts --parent <ref> --branch <name> --repo <owner/name> --message <text>
Create a signed commit from the current index. The caller pushes the returned local commit.
  --json  emit the resulting commit ID and change status`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
