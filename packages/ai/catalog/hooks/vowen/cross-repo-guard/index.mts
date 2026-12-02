#!/usr/bin/env node
import { admittedRepositoryRoot, runtimeRepositoryEscape } from './runtime.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { GuardResult } from '../_shared/guard.mts'

import { fileURLToPath } from 'node:url'

import { normalizePath } from '../_shared/normalize-path.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { resolveEditedText } from '../_shared/payload.mts'
import { verdictContinuation, verdictLine } from '../_shared/verdict.mts'
import { analyzeCrossRepositoryPaths } from '../../../../../../template/base/universal/.git-hooks/_shared/cross-repo.mts'
import type { CrossRepositoryHit } from '../../../../../../template/base/universal/.git-hooks/_shared/cross-repo.mts'
import { agentWorktreeActorId } from '../../../../../../.vowen/scripts/worktree/ownership.mts'
import {
  findRepositoryRoot,
  resolveRepositoryPath,
} from '../../../../../../template/base/universal/.git-hooks/_shared/repo-containment.mts'

export function emitBlock(
  filePath: string,
  hits: CrossRepositoryHit[],
): string {
  const shown = hits.slice(0, 3)
  return shown
    .map((hit, index) =>
      index === 0
        ? verdictLine(
            'block',
            'cross-repo-guard',
            `path "${hit.matched}" escapes the active repository at ${filePath}:${hit.lineNumber}. Use an installed dependency or repository-contained source.`,
          )
        : verdictContinuation(
            `"${hit.matched}" at ${filePath}:${hit.lineNumber}${index === 2 && hits.length > 3 ? `; ${hits.length - 3} more` : ''}`,
          ),
    )
    .join('\n')
}

export function isInScope(filePath: string): boolean {
  if (!filePath) {
    return false
  }
  const normalized = normalizePath(filePath)
  return Boolean(normalized) && !/\.(?:md|mdx)$/iu.test(normalized)
}

export function scan(
  source: string,
  fileAbsPath: string,
): CrossRepositoryHit[] {
  return analyzeCrossRepositoryPaths(source, fileAbsPath).hits
}

const checkEdit = editGuard((filePath, content, payload) => {
  const cwd = payload.cwd ?? findRepositoryRoot(fileURLToPath(import.meta.url))
  if (!cwd) {
    return block(
      verdictLine(
        'block',
        'cross-repo-guard',
        'Active repository is unavailable. Supply the session working directory.',
      ),
    )
  }
  const originCwd = payload.origin_cwd ?? cwd
  const root =
    findRepositoryRoot(resolveRepositoryPath(originCwd, '.boundary-root')) ??
    originCwd
  const target = resolveRepositoryPath(cwd, filePath)
  const targetRoot = admittedRepositoryRoot(
    root,
    target,
    agentWorktreeActorId(payload),
  )
  if (!targetRoot) {
    return block(
      verdictLine(
        'block',
        'cross-repo-guard',
        `edit target "${filePath}" escapes the active repository "${root}". fix: create an owned checkout with pnpm run worktree:create.`,
      ),
    )
  }
  if (!isInScope(target)) {
    return undefined
  }
  const source =
    resolveEditedText({
      ...payload,
      tool_input: { ...payload.tool_input, file_path: target },
    }) ?? content
  if (!source) {
    return undefined
  }
  const hits = analyzeCrossRepositoryPaths(source, target, {
    root: targetRoot,
  }).hits
  return hits.length ? block(emitBlock(target, hits)) : undefined
})

export async function check(payload: ToolCallPayload): Promise<GuardResult> {
  const cwd = payload.cwd ?? findRepositoryRoot(fileURLToPath(import.meta.url))
  if (!cwd) {
    return block(
      verdictLine(
        'block',
        'cross-repo-guard',
        'Active repository is unavailable. Supply the session working directory.',
      ),
    )
  }
  const originCwd = payload.origin_cwd ?? cwd
  const root =
    findRepositoryRoot(resolveRepositoryPath(originCwd, '.boundary-root')) ??
    originCwd
  const escaped = runtimeRepositoryEscape(payload, root, cwd)
  if (escaped) {
    return block(
      verdictLine(
        'block',
        'cross-repo-guard',
        `source or working directory "${escaped}" escapes the active repository. fix: create an owned checkout with pnpm run worktree:create.`,
      ),
    )
  }
  return checkEdit(payload)
}

export const hook = defineHook({
  bypass: ['cross-repo-guard'],
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit', 'Read', 'Grep', 'Glob', 'Bash'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
