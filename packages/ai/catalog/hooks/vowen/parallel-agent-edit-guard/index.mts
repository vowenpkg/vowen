import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

import { normalizePath } from '../_shared/normalize-path.mts'

import {
  agentWorktreeActorId,
  agentWorktreeAdmission,
  readAgentWorktreeCheckout,
} from '../../../../../../.vowen/scripts/worktree/ownership.mts'
import type { AgentWorktreeCheckout } from '../../../../../../.vowen/scripts/worktree/ownership.mts'
import { resolveScopedRepoPath } from '../../../../../../.vowen/scripts/worktree/agent/scope.mts'
import { collectCommandText } from '../../../../../../.vowen/scripts/cross-cli/vowen-fork-detect.mts'
import { findGitRoot } from '../../../../../../.vowen/scripts/fs/path-to-repo.mts'
import { extractApplyPatchTargets } from '../_shared/apply-patch.mts'
import { block, defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { readCommand } from '../_shared/payload.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { parseCommands } from '../_shared/shell/command.mts'
import {
  readHumanUserText,
  stripAllCodeSpans,
  stripQuotedSpans,
} from '../_shared/transcript.mts'
import { shellWorktreeAllowed } from './shell.mts'

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'NotebookEdit', 'Write'])
const EXTERNAL_DELETE_PREFIX = 'Allow external-file-delete bypass: '

function simpleDeleteInvocation(command: string) {
  if (/[\n\r;|&<>$`()#]/.test(command)) {
    return undefined
  }
  const [invocation, ...extra] = parseCommands(command)
  const invalidInvocation =
    extra.length > 0 ||
    !invocation ||
    !['rm', 'unlink'].includes(invocation.binary) ||
    invocation.assignments.length > 0 ||
    invocation.redirects?.length ||
    invocation.viaVariable ||
    invocation.viaEval
  if (invalidInvocation || !invocation) {
    return undefined
  }
  return invocation
}

function externalDeleteOperand(command: string): string | undefined {
  const invocation = simpleDeleteInvocation(command)
  if (!invocation) {
    return undefined
  }
  let operands = invocation.args
  if (invocation.binary === 'rm' && operands[0] === '--') {
    operands = operands.slice(1)
  }
  if (operands.length !== 1 || !path.isAbsolute(operands[0]!)) {
    return undefined
  }
  const target = path.normalize(operands[0]!)
  const normalizedTarget = normalizePath(target)
  if (
    target !== operands[0] ||
    target === path.parse(target).root ||
    normalizedTarget
      .split('/')
      .some(segment => segment.toLowerCase() === '.git')
  ) {
    return undefined
  }
  return target
}

function isMacVarAlias(target: string, resolved: string): boolean {
  const normalizedTarget = normalizePath(target)
  return normalizedTarget === '/var'
    ? resolved === '/private/var'
    : normalizedTarget.startsWith('/var/') &&
        resolved === `/private${normalizedTarget}`
}

function isExistingRegularFileWithoutSymlinks(target: string): boolean {
  try {
    let current = path.parse(target).root
    const normalizedTarget = normalizePath(target)
    const segments = normalizedTarget.slice(current.length).split('/')
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!
      current = path.join(current, segment)
      if (lstatSync(current).isSymbolicLink()) {
        const resolved = realpathSync(current)
        if (!isMacVarAlias(current, resolved)) {
          return false
        }
      }
    }
    const resolved = realpathSync(target)
    return (
      lstatSync(target).isFile() &&
      (resolved === target || isMacVarAlias(target, resolved))
    )
  } catch {
    return false
  }
}

export function externalDeleteTarget(command: string): string | undefined {
  const target = externalDeleteOperand(command)
  return target && isExistingRegularFileWithoutSymlinks(target)
    ? target
    : undefined
}

function externalDeleteRefusal(target: string): GuardResult {
  return block(
    'parallel-agent-edit-guard: this command deletes one file outside the active repository.\n' +
      `fix: type “${EXTERNAL_DELETE_PREFIX}${target}” to allow this exact rm/unlink once.`,
  )
}

function exactExternalDeleteGrant(
  payload: ToolCallPayload,
  target: string,
): boolean {
  const text = stripQuotedSpans(stripAllCodeSpans(readHumanUserText(payload)))
  const grant = `${EXTERNAL_DELETE_PREFIX}${target}`
  const grantCount = text
    .split(/\r?\n/)
    .filter(line => line.trim() === grant).length
  for (let occurrence = 1; occurrence <= grantCount; occurrence += 1) {
    const key = crypto
      .createHash('sha256')
      .update(
        `${payload.session_id ?? ''}\0${payload.transcript_path ?? payload.rollout_path ?? ''}\0${grant}\0${occurrence}`,
      )
      .digest('hex')
    const marker = path.join(os.tmpdir(), `vowen-external-delete-${key}`)
    try {
      const descriptor = openSync(marker, 'wx', 0o600)
      closeSync(descriptor)
      return true
    } catch {
      continue
    }
  }
  return false
}

interface WorktreeBoundary {
  readonly actorId: string | undefined
  readonly origin: AgentWorktreeCheckout
  readonly inspect: (root: string) => AgentWorktreeCheckout | undefined
}

function worktreeRefusal(): GuardResult {
  return block(
    'parallel-agent-edit-guard: the target checkout is not owned by this agent and is not a shared default branch.\n' +
      'fix: create an owned worktree with pnpm run worktree:create or use the shared default branch.',
  )
}

function siblingRepositoryNotice(roots: ReadonlySet<string>): GuardResult {
  return roots.size > 0
    ? notify(
        'parallel-agent-edit-guard: this operation targets a sibling repository; keep its scope intentional and land its changes there.',
      )
    : undefined
}

function worktreeDirectoryAllowed(
  directory: string,
  boundary: WorktreeBoundary,
  readOnlyPrimary = false,
  siblingRoots?: Set<string> | undefined,
): boolean {
  const root = findGitRoot(directory)
  const checkout = root ? boundary.inspect(root) : undefined
  if (!checkout) {
    return false
  }
  const admission = agentWorktreeAdmission(checkout, boundary.actorId, {
    readOnlyPrimary,
  })
  if (admission) {
    return false
  }
  if (checkout.commonDirectory !== boundary.origin.commonDirectory) {
    siblingRoots?.add(checkout.root)
  }
  return true
}

function editTargetPaths(payload: ToolCallPayload, cwd: string): string[] {
  if (payload.tool_name === 'apply_patch') {
    return extractApplyPatchTargets(collectCommandText(payload.tool_input), cwd)
  }
  const input = payload.tool_input as Record<string, unknown> | undefined
  const direct = input?.['file_path'] ?? input?.['notebook_path']
  if (typeof direct === 'string' && direct) {
    return [direct]
  }
  const edits = input?.['edits']
  return Array.isArray(edits)
    ? edits.flatMap(edit => {
        const target = (edit as { file_path?: unknown | undefined } | null)
          ?.file_path
        return typeof target === 'string' && target ? [target] : []
      })
    : []
}

function worktreeFileAllowed(
  target: string,
  cwd: string,
  boundary: WorktreeBoundary,
  siblingRoots?: Set<string> | undefined,
): boolean {
  const absolute = path.resolve(cwd, normalizePath(target))
  const root = findGitRoot(absolute)
  const relative = root ? resolveScopedRepoPath(root, absolute) : undefined
  if (
    !root ||
    !relative ||
    normalizePath(relative).split('/')[0]?.toLowerCase() === '.git'
  ) {
    return false
  }
  return worktreeDirectoryAllowed(root, boundary, false, siblingRoots)
}

function worktreeBoundary(
  payload: ToolCallPayload,
): WorktreeBoundary | undefined {
  const cache = new Map<string, AgentWorktreeCheckout | undefined>()
  const inspect = (root: string): AgentWorktreeCheckout | undefined => {
    if (!cache.has(root)) {
      cache.set(root, readAgentWorktreeCheckout(root))
    }
    return cache.get(root)
  }
  const originRoot = findGitRoot(
    resolveProjectPath(payload.origin_cwd ?? payload.cwd),
  )
  const origin = originRoot ? inspect(originRoot) : undefined
  const actorId = agentWorktreeActorId(payload)
  if (
    !origin ||
    agentWorktreeAdmission(origin, actorId, { readOnlyPrimary: true })
  ) {
    return undefined
  }
  return { actorId, inspect, origin }
}

function checkWorktreePayload(payload: ToolCallPayload): GuardResult {
  const cwd = resolveProjectPath(payload.cwd)
  const boundary = worktreeBoundary(payload)
  const siblingRoots = new Set<string>()
  if (
    !boundary ||
    !worktreeDirectoryAllowed(cwd, boundary, true, siblingRoots)
  ) {
    return worktreeRefusal()
  }
  if (payload.tool_name === 'Bash') {
    const command = readCommand(payload)
    const externalTarget = command ? externalDeleteTarget(command) : undefined
    if (externalTarget && !findGitRoot(externalTarget)) {
      return exactExternalDeleteGrant(payload, externalTarget)
        ? undefined
        : externalDeleteRefusal(externalTarget)
    }
    const allowed =
      command !== undefined &&
      shellWorktreeAllowed(command, cwd, {
        directory: (directory, readOnlyPrimary) =>
          worktreeDirectoryAllowed(
            directory,
            boundary,
            readOnlyPrimary,
            siblingRoots,
          ),
        file: (target, directory) =>
          worktreeFileAllowed(target, directory, boundary, siblingRoots),
      })
    if (!allowed) {
      return worktreeRefusal()
    }
    return siblingRepositoryNotice(siblingRoots)
  }
  const targets = editTargetPaths(payload, cwd)
  if (
    targets.length === 0 ||
    !targets.every(target =>
      worktreeFileAllowed(target, cwd, boundary, siblingRoots),
    )
  ) {
    return worktreeRefusal()
  }
  return siblingRepositoryNotice(siblingRoots)
}

export function check(payload: ToolCallPayload): GuardResult {
  if (
    payload.tool_name !== 'Bash' &&
    payload.tool_name !== 'apply_patch' &&
    !EDIT_TOOLS.has(payload.tool_name ?? '')
  ) {
    return undefined
  }
  try {
    return checkWorktreePayload(payload)
  } catch {
    return worktreeRefusal()
  }
}

export const hook = defineHook({
  check,
  bypass: ['external-file-delete', 'agent-worktree'],
  event: 'PreToolUse',
  matcher: [
    'Edit',
    'NotebookEdit',
    'Write',
    'MultiEdit',
    'apply_patch',
    'Bash',
  ],
  type: 'guard',
})

void runHook(hook, import.meta.url)
