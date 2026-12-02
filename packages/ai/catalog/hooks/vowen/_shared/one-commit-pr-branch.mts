import { gitOut, resolveDefaultBranch } from './git/branch.mts'

export function isOneCommitPrBranch(
  repoDir: string,
  branch: string | undefined,
  base = resolveDefaultBranch(repoDir),
): boolean {
  if (!branch || branch === base || branch === 'main' || branch === 'master') {
    return false
  }
  const head = gitOut(repoDir, [
    'rev-parse',
    '--verify',
    '--quiet',
    `refs/heads/${branch}`,
  ])
  const baseRef = gitOut(repoDir, [
    'rev-parse',
    '--verify',
    '--quiet',
    `refs/remotes/origin/${base}`,
  ])
  return Boolean(
    head &&
    baseRef &&
    gitOut(repoDir, ['rev-list', '--count', `${baseRef}..${head}`]) === '1',
  )
}
