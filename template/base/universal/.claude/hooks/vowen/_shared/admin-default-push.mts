import { extractGitCwd } from './git-cwd.mts'
import { currentBranch, gitOut, resolveDefaultBranch } from './git-branch.mts'
import { viewerHasPushAdmin } from './push-admin.mts'
import { parseCommands } from './shell-command.mts'

export function adminDefaultPushShape(
  command: string,
  branch: string,
): boolean {
  if (/[$`]/.test(command)) {
    return false
  }
  const commands = parseCommands(command)
  const invocation = commands[0]
  if (
    commands.length !== 1 ||
    !invocation ||
    invocation.binary !== 'git' ||
    invocation.assignments.length > 0 ||
    invocation.viaEval ||
    invocation.viaVariable
  ) {
    return false
  }
  const args = [...invocation.args]
  if (args[0] === '-C') {
    if (!args[1]) {
      return false
    }
    args.splice(0, 2)
  }
  if (args.shift() !== 'push') {
    return false
  }
  const positional = args.filter(
    arg => arg !== '--no-follow-tags' && arg !== '--no-verify',
  )
  if (positional.length !== 2 || positional[0] !== 'origin') {
    return false
  }
  const refspec = positional[1]!
  const colon = refspec.indexOf(':')
  if (colon > 0 && /^[a-f0-9]{40}$/.test(refspec.slice(0, colon))) {
    return [branch, `refs/heads/${branch}`].includes(refspec.slice(colon + 1))
  }
  return [
    branch,
    `refs/heads/${branch}`,
    `HEAD:${branch}`,
    `HEAD:refs/heads/${branch}`,
    `${branch}:${branch}`,
    `${branch}:refs/heads/${branch}`,
  ].includes(positional[1]!)
}

/**
 * True for a single ordinary `git push` that leaves Git to select the
 * configured destination. The caller must prove that configuration resolves
 * to origin's default branch before treating this shape as privileged.
 */
export function configuredDefaultPushShape(command: string): boolean {
  if (/[$`]/.test(command)) {
    return false
  }
  const commands = parseCommands(command)
  const invocation = commands[0]
  if (
    commands.length !== 1 ||
    !invocation ||
    invocation.binary !== 'git' ||
    invocation.assignments.length > 0 ||
    invocation.viaEval ||
    invocation.viaVariable
  ) {
    return false
  }
  const args = [...invocation.args]
  if (args[0] === '-C') {
    if (!args[1]) {
      return false
    }
    args.splice(0, 2)
  }
  if (args.shift() !== 'push') {
    return false
  }
  const positional = args.filter(
    arg => arg !== '--no-follow-tags' && arg !== '--no-verify',
  )
  return (
    positional.length === 0 ||
    (positional.length === 1 && positional[0] === 'origin')
  )
}

/**
 * Whether Git's configured push target is proven to be `origin/<branch>`.
 *
 * `matching` can update more than one branch and `nothing` performs no push,
 * so neither qualifies. All accepted modes send only the checked-out branch;
 * requiring the same-name origin tracking branch keeps `simple` and
 * `upstream` exact too.
 */
export function configuredDefaultPushTargetsOrigin(
  repoDir: string,
  branch: string,
): boolean {
  const remote = gitOut(repoDir, ['config', '--get', `branch.${branch}.remote`])
  const merge = gitOut(repoDir, ['config', '--get', `branch.${branch}.merge`])
  const pushDefault = gitOut(repoDir, ['config', '--get', 'push.default'])
  if (
    remote !== 'origin' ||
    merge !== `refs/heads/${branch}` ||
    (pushDefault !== undefined &&
      !['current', 'simple', 'upstream'].includes(pushDefault))
  ) {
    return false
  }
  return true
}

export function adminDefaultPushAllowed(
  command: string,
  cwd?: string | undefined,
): boolean {
  const invocations = parseCommands(command)
  if (invocations.length !== 1) {
    return false
  }
  const repoDir = extractGitCwd(command, { cwd, subcommand: 'push' })
  const branch = resolveDefaultBranch(repoDir)
  return (
    (adminDefaultPushShape(command, branch) ||
      (configuredDefaultPushShape(command) &&
        configuredDefaultPushTargetsOrigin(repoDir, branch))) &&
    currentBranch(repoDir) === branch &&
    viewerHasPushAdmin(repoDir)
  )
}
