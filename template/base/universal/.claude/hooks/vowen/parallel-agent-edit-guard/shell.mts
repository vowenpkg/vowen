import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { extractBashWriteDestinations } from '../_shared/vowen-fork.mts'
import { splitGitSubcommand } from '../_shared/git-subcommand.mts'
import {
  parseCommands,
  shellCommandHasNestedCwdChange,
} from '../_shared/shell-command.mts'
import type { Command } from '../_shared/shell-command.mts'

export interface WorktreeShellChecks {
  readonly directory: (directory: string, readOnlyPrimary: boolean) => boolean
  readonly file: (target: string, cwd: string) => boolean
}

const GIT_READS = new Set([
  'cat-file',
  'check-ref-format',
  'count-objects',
  'describe',
  'diff',
  'diff-files',
  'diff-index',
  'diff-tree',
  'for-each-ref',
  'log',
  'ls-files',
  'ls-tree',
  'merge-base',
  'name-rev',
  'rev-parse',
  'show',
  'show-ref',
  'status',
])
const FILE_MUTATORS = new Set([
  'chgrp',
  'chmod',
  'chown',
  'mkdir',
  'mv',
  'rm',
  'rmdir',
  'touch',
  'truncate',
  'unlink',
])
const SHELLS = new Set(['bash', 'dash', 'ksh', 'sh', 'zsh'])
const WRAPPERS = new Set([
  'command',
  'env',
  'ionice',
  'nice',
  'nohup',
  'stdbuf',
  'timeout',
])

function hasOpaqueShellRouting(invocation: Command, binary: string): boolean {
  if (
    (WRAPPERS.has(binary) && binary !== invocation.binary) ||
    ['doas', 'exec', 'popd', 'sudo', 'su'].includes(binary)
  ) {
    return true
  }
  if (
    binary === 'env' &&
    invocation.args.some(
      argument => argument.startsWith('--chdir') || argument.startsWith('-C'),
    )
  ) {
    return true
  }
  const values = ['declare', 'env', 'export', 'typeset'].includes(binary)
    ? [...invocation.assignments, ...invocation.args]
    : invocation.assignments
  return values.some(value =>
    /^(?:GIT_COMMON_DIR|GIT_DIR|GIT_WORK_TREE)=/.test(value),
  )
}

function nestedShellCommand(
  binary: string,
  args: readonly string[],
): string | false | undefined {
  if (binary === 'eval') {
    const command = args.join(' ')
    if (
      parseCommands(command).some(entry =>
        ['cd', 'popd', 'pushd'].includes(
          path.posix.basename(normalizePath(entry.binary)),
        ),
      )
    ) {
      return false
    }
    return command || false
  }
  if (!SHELLS.has(binary)) {
    return undefined
  }
  const commandFlag = args.findIndex(argument =>
    /^-[a-zA-Z]*c[a-zA-Z]*$/.test(argument),
  )
  if (commandFlag === -1) {
    return undefined
  }
  let index = commandFlag + 1
  while (index < args.length && args[index]!.startsWith('-')) {
    const option = args[index++]!
    if (option === '--') {
      break
    }
    if (['-o', '-O', '--rcfile', '--init-file'].includes(option)) {
      index += 1
    }
  }
  return args[index] || false
}

function gitDirectoryFromPrefix(
  prefix: readonly string[],
  cwd: string,
): string | undefined {
  if (
    prefix.some(
      argument =>
        argument.startsWith('--git-dir') ||
        argument.startsWith('--work-tree') ||
        argument.startsWith('core.worktree='),
    )
  ) {
    return undefined
  }
  let directory = cwd
  for (let index = 0; index < prefix.length; index += 1) {
    const argument = prefix[index]!
    if (argument.startsWith('-C')) {
      const target = argument === '-C' ? prefix[++index] : argument.slice(2)
      if (target === undefined) {
        return undefined
      }
      directory = path.resolve(directory, normalizePath(target))
    }
  }
  return directory
}

function gitWorktreeAllowed(
  args: readonly string[],
  cwd: string,
  checks: WorktreeShellChecks,
): boolean {
  const split = splitGitSubcommand(args)
  const prefixLength = args.length - split.rest.length - (split.sub ? 1 : 0)
  const directory = gitDirectoryFromPrefix(args.slice(0, prefixLength), cwd)
  const readOnly =
    GIT_READS.has(split.sub ?? '') ||
    (split.sub === 'branch' &&
      split.rest.length === 1 &&
      split.rest[0] === '--show-current')
  if (directory === undefined || !checks.directory(directory, readOnly)) {
    return false
  }
  if (
    split.sub !== 'worktree' ||
    !['lock', 'move', 'remove', 'repair', 'unlock'].includes(
      split.rest[0] ?? '',
    )
  ) {
    return true
  }
  const targets = split.rest
    .slice(1)
    .filter(argument => !argument.startsWith('-'))
  return targets.every(target =>
    checks.directory(path.resolve(directory, normalizePath(target)), false),
  )
}

function shellMutationTargets(
  binary: string,
  args: readonly string[],
): string[] {
  const operands = args.filter(argument => !argument.startsWith('-'))
  const targets = FILE_MUTATORS.has(binary)
    ? operands
    : ['cp', 'install', 'ln'].includes(binary)
      ? operands.slice(-1)
      : []
  if (!['cp', 'install', 'ln', 'mv'].includes(binary)) {
    return targets
  }
  const targetFlag = args.findIndex(
    argument => argument === '--target-directory' || argument === '-t',
  )
  const directory =
    targetFlag === -1
      ? args
          .find(argument => argument.startsWith('--target-directory='))
          ?.slice('--target-directory='.length)
      : args[targetFlag + 1]
  if (directory) {
    targets.push(directory)
  }
  return targets
}

function shellInvocationDirectory(
  invocation: Command,
  cwd: string,
  checks: WorktreeShellChecks,
  depth: number,
): string | undefined {
  const binary = path.posix.basename(normalizePath(invocation.binary))
  if (hasOpaqueShellRouting(invocation, binary)) {
    return undefined
  }
  const nested = nestedShellCommand(binary, invocation.args)
  if (
    nested === false ||
    (nested !== undefined &&
      !shellWorktreeAllowed(nested, cwd, checks, depth + 1))
  ) {
    return undefined
  }
  let directory = cwd
  if (binary === 'cd' || binary === 'pushd') {
    const target = invocation.args[0]
    if (!target || target.startsWith('-')) {
      return undefined
    }
    directory = path.resolve(cwd, normalizePath(target))
    if (!checks.directory(directory, true)) {
      return undefined
    }
  }
  if (
    binary === 'git' &&
    !gitWorktreeAllowed(invocation.args, directory, checks)
  ) {
    return undefined
  }
  return shellMutationTargets(binary, invocation.args).every(target =>
    checks.file(target, directory),
  )
    ? directory
    : undefined
}

export function shellWorktreeAllowed(
  command: string,
  cwd: string,
  checks: WorktreeShellChecks,
  depth = 0,
): boolean {
  if (depth > 8 || shellCommandHasNestedCwdChange(command)) {
    return false
  }
  const commands = parseCommands(command)
  let directory = cwd
  for (const invocation of commands) {
    const next = shellInvocationDirectory(invocation, directory, checks, depth)
    if (next === undefined) {
      return false
    }
    directory = next
  }
  const destinations = extractBashWriteDestinations(command).filter(
    target => target !== '/dev/null' && target.toUpperCase() !== 'NUL',
  )
  if (
    destinations.length > 0 &&
    commands.some(entry => ['cd', 'pushd'].includes(entry.binary))
  ) {
    return false
  }
  return destinations.every(target => checks.file(target, directory))
}
