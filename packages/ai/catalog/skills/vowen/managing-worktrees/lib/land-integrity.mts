import { isGitObjectId } from '../../../../../../../.vowen/scripts/git/object-id.mts'
import { git, gitOk } from '../../tidying-worktrees/lib/tidy-worktrees.mts'

export async function canFastForwardLand(
  repoDir: string,
  baseSha: string,
  commits: readonly string[],
): Promise<boolean> {
  const tip = commits.at(-1)
  if (!tip || !isGitObjectId(baseSha)) {
    return false
  }
  const verifiedCommits = await readLinearChain(repoDir, baseSha, tip)
  if (!verifiedCommits || verifiedCommits.join('\n') !== commits.join('\n')) {
    return false
  }
  return verifyLandSignatures(repoDir, verifiedCommits)
}

async function readLinearChain(
  repoDir: string,
  baseSha: string,
  tip: string,
): Promise<string[] | undefined> {
  const output = await git(repoDir, [
    'rev-list',
    '--parents',
    '--reverse',
    `${baseSha}..${tip}`,
  ])
  // Git emits one commit and its parent IDs per LF or CRLF line.
  const rows = output.split(/\r?\n/u).filter(Boolean)
  if (!rows.length) {
    return undefined
  }
  let parent = baseSha
  const commits: string[] = []
  for (let index = 0, { length } = rows; index < length; index += 1) {
    const row = rows[index]!
    const fields = row.split(' ')
    const { 0: sha, 1: actualParent } = fields
    if (
      fields.length !== 2 ||
      !isGitObjectId(sha) ||
      !isGitObjectId(actualParent) ||
      actualParent !== parent
    ) {
      return undefined
    }
    commits.push(sha)
    parent = sha
  }
  return commits.at(-1) === tip ? commits : undefined
}

async function verifyLandSignatures(
  repoDir: string,
  commits: readonly string[],
): Promise<boolean> {
  for (const sha of commits) {
    if (!(await gitOk(repoDir, ['verify-commit', sha]))) {
      return false
    }
  }
  return true
}

export async function verifyDeferredLandCandidate(
  repoDir: string,
  baseSha: string,
  tip: string,
): Promise<void> {
  const resolved = await Promise.all([
    git(repoDir, ['rev-parse', '--verify', `${baseSha}^{commit}`]),
    git(repoDir, ['rev-parse', '--verify', `${tip}^{commit}`]),
  ])
  const { 0: resolvedBase, 1: resolvedTip } = resolved
  if (
    !isGitObjectId(baseSha) ||
    !isGitObjectId(tip) ||
    resolvedBase !== baseSha ||
    resolvedTip !== tip
  ) {
    throw new Error(
      'Deferred landing objects are unresolved. Where: local candidate. Saw: missing base or tip commit; wanted verified commit objects. Fix: resolve the commits before landing.',
    )
  }
  const commits = await readLinearChain(repoDir, baseSha, tip)
  if (!commits || !(await verifyLandSignatures(repoDir, commits))) {
    throw new Error(
      'Deferred landing chain is not verified. Where: local candidate. Saw: missing ancestry or commit signature; wanted a signed linear chain from the local base to the tip. Fix: prepare a verified candidate.',
    )
  }
}

export function resolveLandQuality(config: {
  readonly local: boolean
  readonly quality: 'required' | 'deferred' | undefined
}): 'required' | 'deferred' {
  const { local, quality } = config
  const resolved = quality ?? 'required'
  if (resolved === 'deferred' && !local) {
    throw new Error(
      'Deferred landing quality is only valid for a local fast-forward. Fix: use required quality for remote lands.',
    )
  }
  return resolved
}
