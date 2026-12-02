import os from 'node:os'
import path from 'node:path'
import { normalizePath } from '../_shared/normalize-path.mts'
import { analyzeCrossRepositoryPaths } from '../../../../../../template/base/universal/.git-hooks/_shared/cross-repo.mts'
import {
  containsRepositoryPath,
  repositoryRealPath,
  resolveRepositoryPath,
} from '../../../../../../template/base/universal/.git-hooks/_shared/repo-containment.mts'
import { findGitRoot } from '../../../../../../.vowen/scripts/fs/path-to-repo.mts'
import { parseCommands } from '../_shared/shell/command.mts'
import {
  agentWorktreeActorId,
  agentWorktreeAdmission,
  readAgentWorktreeCheckout,
} from '../../../../../../.vowen/scripts/worktree/ownership.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

function isRuntimeStorage(target: string): boolean {
  return [
    os.tmpdir(),
    path.join(os.homedir(), '.cache'),
    path.join(os.homedir(), '.vowen'),
  ].some(base => containsRepositoryPath(base, target))
}

export function admittedRepositoryRoot(
  root: string,
  target: string,
  actorId: string | undefined,
): string | undefined {
  const origin = readAgentWorktreeCheckout(root)
  const resolvedTarget = repositoryRealPath(target)
  const targetRoot = resolvedTarget ? findGitRoot(resolvedTarget) : undefined
  const checkout = targetRoot
    ? readAgentWorktreeCheckout(targetRoot)
    : undefined
  return origin &&
    checkout &&
    agentWorktreeAdmission(origin, actorId, { readOnlyPrimary: true }) ===
      undefined &&
    agentWorktreeAdmission(checkout, actorId, { context: origin }) === undefined
    ? checkout.root
    : undefined
}

function isRepositoryAccessAllowed(
  root: string,
  target: string,
  directory = false,
  actorId?: string | undefined,
): boolean {
  if (containsRepositoryPath(path.join(root, 'node_modules'), target)) {
    return true
  }
  if (admittedRepositoryRoot(root, target, actorId)) {
    return true
  }
  const resolvedTarget = repositoryRealPath(target) ?? target
  const targetRoot = findGitRoot(resolvedTarget)
  if (targetRoot !== undefined) {
    return false
  }
  if (isRuntimeStorage(target)) {
    return true
  }
  if (directory) {
    return false
  }
  // Match JS/TS module variants and executable or compiled source extensions.
  return !/\.(?:[cm]?[jt]sx?|py|rs|go|sh|bash|zsh|c|cpp|h|hpp)$/iu.test(target)
}

function isLiteralOperand(value: string): boolean {
  return Boolean(value) && !value.startsWith('-') && !/[$`*?]/u.test(value)
}

function pythonLiteralEscape(
  content: string,
  root: string,
  cwd: string,
  actorId?: string | undefined,
): string | undefined {
  // (['"]) captures the quote; ([^'"\n]+) captures content; \1 closes the same quote.
  const strings = content.matchAll(/(['"])([^'"\n]+)\1/gu)
  for (const match of strings) {
    const value = match[2]!
    if (
      isLiteralOperand(value) &&
      (value.includes('/') || value.startsWith('.')) &&
      !isRepositoryAccessAllowed(
        root,
        resolveRepositoryPath(cwd, value),
        false,
        actorId,
      )
    ) {
      return value
    }
  }
  return undefined
}

function redirectEscape(
  redirects: readonly string[] | undefined,
  root: string,
  cwd: string,
  actorId?: string | undefined,
): string | undefined {
  for (const redirect of redirects ?? []) {
    if (
      isLiteralOperand(redirect) &&
      !isRepositoryAccessAllowed(
        root,
        resolveRepositoryPath(cwd, redirect),
        false,
        actorId,
      )
    ) {
      return redirect
    }
  }
  return undefined
}

function shellArgumentEscape(
  binary: string,
  args: readonly string[],
  root: string,
  cwd: string,
  depth: number,
  actorId?: string | undefined,
): string | undefined {
  const readers = [
    'cat',
    'head',
    'tail',
    'sed',
    'grep',
    'rg',
    'node',
    'python',
    'python3',
    'bash',
    'sh',
    'zsh',
    'cp',
    'mv',
    'rm',
  ]
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index]!
    const joinedDirectory = ['--cwd=', '--dir=', '--directory='].find(prefix =>
      value.startsWith(prefix),
    )
    if (joinedDirectory) {
      const target = value.slice(joinedDirectory.length)
      if (
        isLiteralOperand(target) &&
        !isRepositoryAccessAllowed(
          root,
          resolveRepositoryPath(cwd, target),
          true,
          actorId,
        )
      ) {
        return target
      }
    }
    if (['-C', '--cwd', '--dir', '--directory'].includes(value)) {
      const target = args[index + 1]
      if (
        target &&
        isLiteralOperand(target) &&
        !isRepositoryAccessAllowed(
          root,
          resolveRepositoryPath(cwd, target),
          true,
          actorId,
        )
      ) {
        return target
      }
    }
    const nested = shellNestedEscape(
      binary,
      value,
      args[index + 1] ?? '',
      root,
      cwd,
      depth,
      actorId,
    )
    if (nested) {
      return nested
    }
    if (
      readers.includes(binary) &&
      isLiteralOperand(value) &&
      !isRepositoryAccessAllowed(
        root,
        resolveRepositoryPath(cwd, value),
        false,
        actorId,
      )
    ) {
      return value
    }
  }
  return undefined
}

function shellNestedEscape(
  binary: string,
  flag: string,
  content: string,
  root: string,
  cwd: string,
  depth: number,
  actorId?: string | undefined,
): string | undefined {
  if (['bash', 'sh', 'zsh'].includes(binary) && ['-c', '-lc'].includes(flag)) {
    return shellRepositoryEscape(content, root, cwd, depth + 1, actorId)
  }
  if (binary === 'node' && ['-e', '--eval'].includes(flag)) {
    return analyzeCrossRepositoryPaths(
      content,
      path.join(cwd, 'runtime-entry.mts'),
      { root: admittedRepositoryRoot(root, cwd, actorId) ?? root },
    ).hits[0]?.matched
  }
  if (['python', 'python3'].includes(binary) && flag === '-c') {
    return pythonLiteralEscape(content, root, cwd, actorId)
  }
  return undefined
}

export function shellRepositoryEscape(
  command: string,
  root: string,
  initialCwd: string,
  depth = 0,
  actorId?: string | undefined,
): string | undefined {
  if (depth > 3) {
    return 'shell nesting exceeds 3 wrappers; flatten the command so repository access can be checked'
  }
  let cwd = initialCwd
  for (const segment of parseCommands(command)) {
    const binary = path.posix.basename(normalizePath(segment.binary))
    const args = segment.args
    const redirect = redirectEscape(segment.redirects, root, cwd, actorId)
    if (redirect) {
      return redirect
    }
    if (binary === 'cd' && args[0] && isLiteralOperand(args[0])) {
      const target = resolveRepositoryPath(cwd, args[0])
      if (!isRepositoryAccessAllowed(root, target, true, actorId)) {
        return args[0]
      }
      cwd = target
      continue
    }
    const escaped = shellArgumentEscape(binary, args, root, cwd, depth, actorId)
    if (escaped) {
      return escaped
    }
    if (
      normalizePath(segment.binary).includes('/') &&
      isLiteralOperand(segment.binary) &&
      !isRepositoryAccessAllowed(
        root,
        resolveRepositoryPath(cwd, segment.binary),
        false,
        actorId,
      )
    ) {
      return segment.binary
    }
  }
  return undefined
}

function runtimeOriginEscape(
  root: string,
  cwd: string,
  actorId: string | undefined,
): string | undefined {
  const origin = readAgentWorktreeCheckout(root)
  if (
    !origin ||
    agentWorktreeAdmission(origin, actorId, { readOnlyPrimary: true })
  ) {
    return root
  }
  return cwd !== root && !isRepositoryAccessAllowed(root, cwd, true, actorId)
    ? cwd
    : undefined
}

export function runtimeRepositoryEscape(
  payload: ToolCallPayload & {
    tool_input?:
      | (ToolCallPayload['tool_input'] & {
          cwd?: unknown | undefined
          workdir?: unknown | undefined
        })
      | undefined
  },
  root: string,
  cwd: string,
): string | undefined {
  const actorId = agentWorktreeActorId(payload)
  const escapedOrigin = runtimeOriginEscape(root, cwd, actorId)
  if (escapedOrigin) {
    return escapedOrigin
  }
  const input = payload.tool_input
  if (!input) {
    return undefined
  }
  let toolCwd = cwd
  for (const key of ['cwd', 'workdir'] as const) {
    const value = input[key]
    if (typeof value === 'string') {
      const target = resolveRepositoryPath(cwd, value)
      if (!isRepositoryAccessAllowed(root, target, true, actorId)) {
        return value
      }
      toolCwd = target
    }
  }
  if (payload.tool_name === 'Bash') {
    const command = input.command
    return typeof command === 'string'
      ? shellRepositoryEscape(command, root, toolCwd, 0, actorId)
      : undefined
  }
  if (['Read', 'Grep', 'Glob'].includes(payload.tool_name ?? '')) {
    const value = input.file_path ?? input.path
    if (
      typeof value === 'string' &&
      !isRepositoryAccessAllowed(
        root,
        resolveRepositoryPath(toolCwd, value),
        payload.tool_name !== 'Read',
        actorId,
      )
    ) {
      return value
    }
  }
  return undefined
}
