#!/usr/bin/env node

import { accessSync, constants, lstatSync, statSync } from 'node:fs'
import path from 'node:path'

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { verdictLine } from '../_shared/verdict.mts'
import {
  sharedClaudeHooksKeelPath,
  sharedKeelHookBundlePath,
  sharedNodeModulesKeelsecurityLibStablePath,
} from '../../../../scripts/vowen/paths/util.mts'

export interface HookHealthPaths {
  readonly bundle: string
  readonly library: string
  readonly libraryManifest: string
  readonly loader: string
}

export interface HookHealthIssue {
  readonly expected: 'directory' | 'nonempty file'
  readonly path: string
  readonly reason:
    | 'missing'
    | 'dangling symlink'
    | 'unreadable'
    | 'empty'
    | 'wrong type'
  readonly repair: string
}

export function resolveHookHealthPaths(projectDir: string): HookHealthPaths {
  const keelDir = sharedClaudeHooksKeelPath(projectDir)
  const library = sharedNodeModulesKeelsecurityLibStablePath(projectDir)
  return {
    bundle: sharedKeelHookBundlePath(keelDir),
    library,
    libraryManifest: path.join(library, 'package.json'),
    loader: path.join(keelDir, 'index.cjs'),
  }
}

function hookPathFailure(
  target: string,
  directory = false,
): HookHealthIssue['reason'] | undefined {
  try {
    const stats = statSync(target)
    if (directory ? !stats.isDirectory() : !stats.isFile()) {
      return 'wrong type'
    }
    if (!directory && stats.size === 0) {
      return 'empty'
    }
    accessSync(target, constants.R_OK)
    return undefined
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    ) {
      return 'unreadable'
    }
    try {
      if (lstatSync(target).isSymbolicLink()) {
        return 'dangling symlink'
      }
    } catch {
      return 'missing'
    }
    return 'missing'
  }
}

export function inspectHookHealth(
  paths: HookHealthPaths,
): readonly HookHealthIssue[] {
  const issues: HookHealthIssue[] = []
  const libraryFailure = hookPathFailure(paths.library, true)
  const dependencyFailure =
    libraryFailure ?? hookPathFailure(paths.libraryManifest)
  if (dependencyFailure !== undefined) {
    issues.push({
      expected: libraryFailure === undefined ? 'nonempty file' : 'directory',
      path:
        libraryFailure === undefined ? paths.libraryManifest : paths.library,
      reason: dependencyFailure,
      repair:
        'After any active install finishes, run `pnpm install` from the repository root.',
    })
  }
  for (const artifact of [paths.loader, paths.bundle]) {
    const reason = hookPathFailure(artifact)
    if (reason !== undefined) {
      issues.push({
        expected: 'nonempty file',
        path: artifact,
        reason,
        repair:
          'Run `pnpm run prepare` to restore the keel payload; rebuild source checkouts with `pnpm run build:hook-bundle`.',
      })
    }
  }
  return issues
}

export function check(payload: ToolCallPayload): GuardResult {
  const projectDir = resolveProjectPath(
    typeof payload?.cwd === 'string' ? payload.cwd : undefined,
  )
  const issues = inspectHookHealth(resolveHookHealthPaths(projectDir))
  if (issues.length === 0) {
    return undefined
  }
  return notify(
    verdictLine(
      'warn',
      'broken-hook-detector',
      issues
        .map(
          issue =>
            `Hook health failed at ${issue.path}: ${issue.reason}; wanted a readable ${issue.expected}. ${issue.repair}`,
        )
        .join('\n'),
    ),
  )
}

export const hook = defineHook({
  check,
  event: 'SessionStart',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
