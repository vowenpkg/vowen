export interface GitResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

export type PrimaryConvergenceStatus =
  | 'current'
  | 'ff'
  | 'ahead'
  | 'diverged'
  | 'dirty'
  | 'nondefault'
  | 'fetch-failed'
  | 'merge-failed'
  | 'probe-failed'

export interface PrimaryConvergenceResult {
  readonly status: PrimaryConvergenceStatus
  readonly detail?: string | undefined
}

export function reconcilePrimaryCheckout(
  source: string,
  base: string,
  git: (cwd: string, args: string[]) => GitResult,
): PrimaryConvergenceResult {
  const remote = `origin/${base}`
  const fetched = git(source, ['fetch', 'origin', base, '--quiet'])
  if (fetched.status !== 0) {
    return { status: 'fetch-failed', detail: fetched.stderr.trim() }
  }
  const branch = git(source, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (branch.status !== 0 || branch.stdout.trim() !== base) {
    return { status: 'nondefault', detail: branch.stdout.trim() }
  }
  const workingTree = git(source, ['status', '--porcelain'])
  if (workingTree.status !== 0) {
    return { status: 'dirty', detail: workingTree.stderr.trim() }
  }
  if (workingTree.stdout.trim()) {
    return { status: 'dirty' }
  }
  const same = git(source, ['rev-parse', 'HEAD', remote])
  if (same.status !== 0) {
    return { status: 'fetch-failed', detail: same.stderr.trim() }
  }
  const rows = same.stdout.trim().split(/\r?\n/u)
  const { 0: headSha, 1: remoteSha } = rows
  if (rows.length !== 2 || !headSha || !remoteSha) {
    return { status: 'probe-failed', detail: 'Expected two revision IDs.' }
  }
  if (headSha === remoteSha) {
    return { status: 'current' }
  }
  if (
    git(source, ['merge-base', '--is-ancestor', 'HEAD', remote]).status === 0
  ) {
    const merged = git(source, ['merge', '--ff-only', remote])
    return merged.status === 0
      ? { status: 'ff' }
      : { status: 'merge-failed', detail: merged.stderr.trim() }
  }
  if (
    git(source, ['merge-base', '--is-ancestor', remote, 'HEAD']).status === 0
  ) {
    return { status: 'ahead' }
  }
  return { status: 'diverged' }
}
