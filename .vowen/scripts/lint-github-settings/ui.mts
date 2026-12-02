import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { nodeModulesBinPath } from '../paths.mts'

export type CommandRunner = (
  file: string,
  args: readonly string[],
  options?: { cwd?: string; timeout?: number },
) => string

export interface UiSettingsOptions {
  cdp?: string | undefined
  disableCommitComments?: boolean | undefined
  dryRun?: boolean | undefined
  maxPrs?: number | undefined
  profile?: string | undefined
  root?: string | undefined
  run?: CommandRunner | undefined
}

export interface RepoUiResult {
  commitComments: 'already-disabled' | 'disabled' | 'not-found' | 'skipped'
  maxPrs: 'not-found' | 'skipped' | 'updated'
  repository: string
  status: 'applied' | 'auth-required' | 'dry-run' | 'manual'
  url: string
}

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)

function defaultRun(
  file: string,
  args: readonly string[],
  options?: { cwd?: string; timeout?: number },
): string {
  return execFileSync(file, args, {
    cwd: options?.cwd,
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'pipe'],
    timeout: options?.timeout ?? 30_000,
  }).trim()
}

export function repoSettingsUrl(repository: string): string {
  const [owner, name, ...extra] = repository.split('/')
  if (
    extra.length ||
    !owner ||
    !name ||
    owner === '.' ||
    owner === '..' ||
    name === '.' ||
    name === '..' ||
    !/^[\w.-]+$/u.test(owner) ||
    !/^[\w.-]+$/u.test(name)
  ) {
    throw new Error(`Invalid GitHub repository slug: ${repository}`)
  }
  return `https://github.com/${owner}/${name}/settings`
}

export function findSnapshotRef(
  snapshot: string,
  pattern: RegExp,
): { line: string; ref: string } | undefined {
  for (const line of snapshot.split('\n')) {
    if (!pattern.test(line)) {
      continue
    }
    const match = /\[ref=(@?e\d+)\]/iu.exec(line)
    if (match?.[1]) {
      const ref = match[1].startsWith('@') ? match[1] : `@${match[1]}`
      return { line: line.trim(), ref }
    }
  }
  return undefined
}

export function findNearbySaveRef(
  snapshot: string,
  anchorRef: string,
): string | undefined {
  const lines = snapshot.split('\n')
  const bareRef = anchorRef.replace(/^@/u, '')
  const anchorIndex = lines.findIndex(line => line.includes(bareRef))
  if (anchorIndex === -1) {
    return undefined
  }
  const end = Math.min(lines.length, anchorIndex + 10)
  for (let i = anchorIndex; i < end; i++) {
    const match = /button\s+"Save".*\[ref=(@?e\d+)\]/iu.exec(lines[i] ?? '')
    if (match?.[1]) {
      return match[1].startsWith('@') ? match[1] : `@${match[1]}`
    }
  }
  return undefined
}

export function connectionArgs(options: {
  cdp?: string | undefined
  profile?: string | undefined
}): string[] {
  if (options.cdp) {
    return ['--cdp', options.cdp]
  }
  if (options.profile) {
    return ['--profile', options.profile, '--headed']
  }
  return ['--auto-connect']
}

function applyCommitCommentsToggle(
  snap: string,
  dryRun: boolean,
  abRun: (args: readonly string[]) => string,
): RepoUiResult['commitComments'] {
  const target = findSnapshotRef(snap, /checkbox.*commit comments?/iu)
  if (!target) {
    return 'not-found'
  }
  if (!/\[checked\]/iu.test(target.line)) {
    return 'already-disabled'
  }
  if (!dryRun) {
    abRun(['uncheck', target.ref])
  }
  return 'disabled'
}

function applyMaxPrsInput(
  snap: string,
  maxPrs: number,
  dryRun: boolean,
  abRun: (args: readonly string[]) => string,
): RepoUiResult['maxPrs'] {
  const input = findSnapshotRef(
    snap,
    /(?:spinbutton|textbox).*maximum open pull requests/iu,
  )
  if (!input) {
    return 'not-found'
  }
  if (!dryRun) {
    abRun(['fill', input.ref, String(maxPrs)])
    const saveRef = findNearbySaveRef(snap, input.ref)
    abRun(saveRef ? ['click', saveRef] : ['press', 'Enter'])
  }
  return 'updated'
}

export function applyGithubUiSettings(
  repository: string,
  options: UiSettingsOptions = {},
): RepoUiResult {
  const url = repoSettingsUrl(repository)
  const disableCommitComments = options.disableCommitComments ?? true
  const maxPrs = options.maxPrs ?? 5
  const dryRun = options.dryRun ?? false
  if (!Number.isInteger(maxPrs) || maxPrs < 1 || maxPrs > 1000) {
    throw new Error(`maxPrs must be an integer between 1 and 1000: ${maxPrs}`)
  }

  const run = options.run ?? defaultRun
  const root = options.root ?? DEFAULT_ROOT
  const ab = nodeModulesBinPath(root, 'agent-browser')
  const conn = connectionArgs(options)
  const abRun = (args: readonly string[]) =>
    run(ab, [...conn, ...args], { cwd: root })

  try {
    abRun(['open', url])
    const initialSnap = abRun(['snapshot', '-i'])
    if (/sign in|confirm access|two-factor|passkey|sudo/iu.test(initialSnap)) {
      return {
        commitComments: 'skipped',
        maxPrs: 'skipped',
        repository,
        status: 'auth-required',
        url,
      }
    }

    const commitComments = disableCommitComments
      ? applyCommitCommentsToggle(initialSnap, dryRun, abRun)
      : 'skipped'
    const nextSnap = abRun(['snapshot', '-i'])
    const maxPrsState = applyMaxPrsInput(nextSnap, maxPrs, dryRun, abRun)

    return {
      commitComments,
      maxPrs: maxPrsState,
      repository,
      status: dryRun ? 'dry-run' : 'applied',
      url,
    }
  } catch (error) {
    console.error(
      `Finish applying GitHub UI settings in the browser: ${url}\n${error instanceof Error ? error.message : String(error)}`,
    )
    return {
      commitComments: 'skipped',
      maxPrs: 'skipped',
      repository,
      status: 'manual',
      url,
    }
  }
}
