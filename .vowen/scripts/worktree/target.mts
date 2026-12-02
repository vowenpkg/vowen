import { createWorktreeCommand } from './command.mts'

import type { WorktreeCommand } from './safety.mts'

export interface LocalWorktreeTarget {
  readonly branch: string
  readonly ref: string
  readonly sha: string
}

export async function resolveLocalTargetRef(
  repoRoot: string,
  target?: string | undefined,
  options?: { run?: WorktreeCommand | undefined } | undefined,
): Promise<LocalWorktreeTarget | undefined> {
  const run = options?.run ?? createWorktreeCommand(Date.now() + 15_000)
  let branch = target?.trim()
  if (branch?.startsWith('refs/heads/')) {
    branch = branch.slice('refs/heads/'.length)
  }
  if (!branch) {
    const symbolic = await run(
      ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
      repoRoot,
    )
    const upstream =
      symbolic.code === 0
        ? symbolic.stdout.trim().replace(/^origin\//u, '')
        : ''
    const candidates = [
      ...new Set([...(upstream ? [upstream] : []), 'main', 'master']),
    ]
    for (let index = 0; index < candidates.length; index += 1) {
      const candidateRef = `refs/heads/${candidates[index]!}`
      const found = await run(
        ['rev-parse', '--verify', '--quiet', `${candidateRef}^{commit}`],
        repoRoot,
      )
      if (found.code === 0 && found.stdout.trim()) {
        branch = candidates[index]!
        break
      }
    }
  }
  if (!branch || branch.startsWith('refs/')) {
    return undefined
  }
  const ref = `refs/heads/${branch}`
  const formatted = await run(
    ['check-ref-format', '--branch', branch],
    repoRoot,
  )
  if (formatted.code !== 0 || formatted.stdout.trim() !== branch) {
    return undefined
  }
  const resolved = await run(
    ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
    repoRoot,
  )
  const sha = resolved.stdout.trim()
  if (resolved.code !== 0 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(sha)) {
    return undefined
  }
  return { branch, ref, sha }
}
