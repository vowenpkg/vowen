import path from 'node:path'

import { REPO_ROOT } from '../../../../../../../.vowen/scripts/paths.mts'

import {
  findRepositoryRoot,
  repositoryContainsTarget,
  repositoryRealPath,
  resolveRepositoryPath,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/repo-containment.mts'

export function assertSkillRepositoryPath(
  root: string,
  target: string,
): string {
  const resolved = resolveRepositoryPath(root, target)
  if (!repositoryContainsTarget(root, resolved)) {
    throw new TypeError(
      `Repository boundary check failed. Where: ${resolved}. Saw an external or unresolved target, wanted a path inside ${root}. Fix: use repository-contained source or explicit evidence.`,
    )
  }
  return resolved
}

export function resolveSkillRepositoryRoot(
  requested: string,
  options: { cwd?: string | undefined } = {},
): string {
  const cwd = options.cwd ?? REPO_ROOT
  const root = findRepositoryRoot(path.join(cwd, 'package.json'))
  const target = resolveRepositoryPath(cwd, requested)
  if (
    !root ||
    !repositoryContainsTarget(root, target) ||
    repositoryRealPath(root) !== repositoryRealPath(target)
  ) {
    throw new TypeError(
      `Repository selection failed. Where: ${target}. Saw a different checkout or subdirectory, wanted the active repository root. Fix: run the target repository's own command from its root.`,
    )
  }
  return root
}
