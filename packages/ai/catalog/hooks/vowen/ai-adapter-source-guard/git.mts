import { lstatSync } from 'node:fs'
import path from 'node:path'
import { processEnv } from '../_shared/runtime-util.mts'
import { MILLISECONDS_PER_SECOND } from '../_shared/runtime-util.mts'
import { gitSync } from '../_shared/runtime-util.mts'
import { isGeneratedAiAdapterPath } from '../../../../../../.vowen/scripts/ai/adapters/paths.mts'
import { findGitRoot } from '../../../../../../.vowen/scripts/fs/path-to-repo.mts'
import { GIT_VALUE_FLAGS } from '../_shared/positional-args.mts'

import { splitGitSubcommand } from '../_shared/git/subcommand.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import { parseDryRunPaths } from '../no-self-referential-symlink-guard/index.mts'
import type { Command } from '../_shared/shell/command.mts'

const GIT_PROBE_TIMEOUT_MS = 30 * MILLISECONDS_PER_SECOND
const VALUE_FLAGS = new Set([
  ...GIT_VALUE_FLAGS,
  '--author',
  '--date',
  '--file',
  '--fixup',
  '--reedit-message',
  '--reuse-message',
  '--squash',
  '--template',
  '--trailer',
  '-F',
  '-t',
])

export function unsafeGitProbeFlags(
  args: readonly string[],
  sub: string,
): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === '--') {
      break
    }
    if (VALUE_FLAGS.has(arg)) {
      index += 1
      continue
    }
    if (arg.startsWith('--')) {
      const name = arg.split('=')[0]!
      if (
        [
          '--no-dry-run',
          '--interactive',
          '--patch',
          '--edit',
          '--pathspec-from-file',
        ].includes(name)
      ) {
        return true
      }
    } else if (arg.startsWith('-')) {
      for (let offset = 1; offset < arg.length; offset += 1) {
        const flag = `-${arg.slice(offset, offset + 1)}`
        if (VALUE_FLAGS.has(flag)) {
          if (offset === arg.length - 1) {
            index += 1
          }
          break
        }
        if (
          flag === '-p' ||
          flag === '-e' ||
          (sub === 'add' && flag === '-i')
        ) {
          return true
        }
      }
    }
  }
  return false
}

export function committedAdapterCandidates(output: string): string[] {
  const paths: string[] = []
  const rows = output.split('\0')
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    const state = row.charCodeAt(0)
    if ('ACMRTU'.includes(row.slice(0, 1)) && row.length > 3) {
      paths.push(row.slice(3))
    }
    if (state === 82 /* 'R' */ || state === 67 /* 'C' */) {
      index += 1
    }
  }
  return paths
}

function gitProbeEnvironment(command: Command): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    ...processEnv(),
    GIT_OPTIONAL_LOCKS: '0',
  }
  for (const assignment of command.assignments) {
    const separator = assignment.indexOf('=')
    const name = assignment.slice(0, separator)
    if (['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE'].includes(name)) {
      environment[name] = assignment.slice(separator + 1)
    }
  }
  return environment
}

function literalPathspec(selected: string): boolean {
  return (
    selected.length > 0 &&
    !selected.startsWith(':') &&
    !selected.includes('?') &&
    !selected.includes('*') &&
    !selected.includes('[')
  )
}

function explicitPathOperands(
  sub: string,
  rest: readonly string[],
): readonly string[] | undefined {
  if (sub === 'commit') {
    return explicitCommitOperands(rest)
  }
  const separator = rest.indexOf('--')
  if (separator < 0) {
    return undefined
  }
  const flags = rest.slice(0, separator)
  const operands = rest.slice(separator + 1)
  if (operands.length === 0 || unsafeGitProbeFlags(flags, sub)) {
    return undefined
  }

  for (let index = 0, { length } = operands; index < length; index += 1) {
    if (!literalPathspec(operands[index]!)) {
      return undefined
    }
  }
  return operands
}

function explicitCommitOperands(
  rest: readonly string[],
): readonly string[] | undefined {
  const paths: string[] = []
  let only = false
  for (let index = 0, { length } = rest; index < length; index += 1) {
    const arg = rest[index]!
    if (arg === '--') {
      paths.push(...rest.slice(index + 1))
      break
    }
    if (arg === '--only' || arg === '-o') {
      only = true
      continue
    }
    if (VALUE_FLAGS.has(arg)) {
      index += 1
      if (index >= length) {
        return undefined
      }
      continue
    }
    if (arg.startsWith('-')) {
      return undefined
    }
    paths.push(arg)
  }
  if (!only || paths.length === 0) {
    return undefined
  }
  for (let index = 0, { length } = paths; index < length; index += 1) {
    if (!literalPathspec(paths[index]!)) {
      return undefined
    }
  }
  return paths
}

function candidateIsDirectory(relative: string, absolute: string): boolean {
  try {
    return (
      lstatSync(absolute).isDirectory() && !isGeneratedAiAdapterPath(relative)
    )
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code !== 'ENOENT'
  }
}

function explicitFileCandidate(
  sub: string,
  rest: readonly string[],
  cwd: string,
): string[] | undefined {
  const operands = explicitPathOperands(sub, rest)
  if (operands === undefined) {
    return undefined
  }
  const root = findGitRoot(cwd) ?? cwd
  const candidates: string[] = []
  for (let index = 0, { length } = operands; index < length; index += 1) {
    const selected = operands[index]!
    const absolute = path.resolve(cwd, selected)
    const relative = path.relative(root, absolute)
    if (relative === '..' || relative.startsWith(`..${path.sep}`)) {
      return undefined
    }
    if (candidateIsDirectory(relative, absolute)) {
      return undefined
    }
    candidates.push(relative)
  }
  return candidates
}

export type GitAdapterCandidatesResult =
  | { candidates: string[] }
  | { error: string }

function probeStderr(stderr: unknown): string {
  const summary = String(stderr ?? '')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 180)
  return summary ? `: ${summary}` : ''
}

function probeException(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return `Git probe threw ${typeof error}`
  }
  const name = error instanceof Error ? error.name : 'unknown error'
  const code =
    'code' in error && typeof error.code === 'string' ? error.code : ''
  return `Git probe threw ${name}${code ? ` (${code})` : ''}`
}

function probeGitSelection(
  command: Command,
  cwd: string,
  sub: 'add' | 'commit',
  rest: readonly string[],
  verbIndex: number,
): GitAdapterCandidatesResult {
  const separator = rest.indexOf('--')
  const flags = separator < 0 ? rest : rest.slice(0, separator)
  if (unsafeGitProbeFlags(flags, sub)) {
    return {
      error:
        'selection uses interactive or file-based path arguments that the guard cannot inspect',
    }
  }
  const args = [
    ...command.args.slice(0, verbIndex),
    '-c',
    'core.quotePath=false',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.hooksPath=/dev/null',
    command.args[verbIndex]!,
    ...flags,
    '--dry-run',
    ...(sub === 'commit' ? ['--porcelain', '-z'] : []),
    ...(separator < 0 ? [] : rest.slice(separator)),
  ]
  let result
  try {
    result = gitSync(args, {
      cwd,
      env: gitProbeEnvironment(command),
      stdioString: true,
      timeout: spawnTimeoutMs(GIT_PROBE_TIMEOUT_MS),
    })
  } catch (error) {
    return { error: probeException(error) }
  }
  if (result.status !== 0 && !(sub === 'commit' && result.status === 1)) {
    return {
      error: `Git probe exited ${String(result.status)}${probeStderr(result.stderr)}`,
    }
  }
  return {
    candidates:
      sub === 'add'
        ? parseDryRunPaths(String(result.stdout ?? ''))
        : committedAdapterCandidates(String(result.stdout ?? '')),
  }
}

function readStagedPaths(
  command: Command,
  cwd: string,
): GitAdapterCandidatesResult {
  const { rest } = splitGitSubcommand(command.args)
  const verbIndex = command.args.length - rest.length - 1
  const args = [
    ...command.args.slice(0, verbIndex),
    '-c',
    'core.quotePath=false',
    '-c',
    'core.fsmonitor=false',
    'diff',
    '--cached',
    '--name-only',
    '-z',
  ]
  let result
  try {
    result = gitSync(args, {
      cwd,
      env: gitProbeEnvironment(command),
      stdioString: true,
      timeout: spawnTimeoutMs(GIT_PROBE_TIMEOUT_MS),
    })
  } catch (error) {
    return { error: probeException(error) }
  }
  if (result.status !== 0) {
    return {
      error: `staged-path probe exited ${String(result.status)}${probeStderr(result.stderr)}`,
    }
  }
  return {
    candidates: String(result.stdout ?? '')
      .split('\0')
      .filter(Boolean),
  }
}

function commitUsesOnlyMessageAndSignatureFlags(
  rest: readonly string[],
): boolean {
  let hasMessage = false
  for (let index = 0, { length } = rest; index < length; index += 1) {
    const arg = rest[index]!
    if (arg === '--message' || arg === '-m') {
      if (index + 1 >= length) {
        return false
      }
      index += 1
      hasMessage = true
      continue
    }
    if (
      arg === '-S' ||
      arg === '--gpg-sign' ||
      arg.startsWith('--gpg-sign=') ||
      arg === '--signoff' ||
      arg === '-s' ||
      arg === '--no-verify' ||
      arg === '--quiet' ||
      arg === '-q'
    ) {
      continue
    }
    return false
  }
  return hasMessage
}

export function readGitAdapterCandidates(
  command: Command,
  cwd: string,
  pendingAddPaths: readonly string[] = [],
): GitAdapterCandidatesResult {
  const { sub, rest } = splitGitSubcommand(command.args)
  if (sub !== 'add' && sub !== 'commit') {
    return { candidates: [] }
  }
  const verbIndex = command.args.length - rest.length - 1
  const explicitPaths =
    verbIndex === 0 ? explicitFileCandidate(sub, rest, cwd) : undefined
  if (explicitPaths !== undefined) {
    return { candidates: explicitPaths }
  }
  if (sub === 'commit' && commitUsesOnlyMessageAndSignatureFlags(rest)) {
    const staged = readStagedPaths(command, cwd)
    if ('error' in staged) {
      return staged
    }
    return {
      candidates: [...new Set([...pendingAddPaths, ...staged.candidates])],
    }
  }
  return probeGitSelection(command, cwd, sub, rest, verbIndex)
}
