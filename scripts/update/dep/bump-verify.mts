/**
 * @file Verification command resolver for `scripts/update/dep/bump.mts`:
 *   inspects root `package.json`, `.config/repository-commands.json`, and
 *   workspace member packages so monorepos without a root `test/` directory
 *   (such as `frakt`) resolve to a runnable verification command.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { resolveWorkspacePackageJsonPaths } from '../../vowen/workspace-packages.mts'

interface RepositoryCommandsConfig {
  readonly tasks?: Readonly<Record<string, readonly (readonly string[])[]>>
  readonly testPatterns?: readonly string[]
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function hasMatchingTestPatternRoot(
  repoDir: string,
  patterns: readonly string[] | undefined,
): boolean {
  const effective =
    patterns && patterns.length > 0 ? patterns : ['test/**/*.test.mts']
  for (const pattern of effective) {
    const prefix = pattern.split(/[*?[{]/u)[0]?.replace(/\/+$/u, '') ?? ''
    if (!prefix || prefix === '.') {
      return true
    }
    if (existsSync(path.join(repoDir, prefix))) {
      return true
    }
  }
  return false
}

const NON_RUNNABLE_TEST_PLACEHOLDER_RE = /\bno test specified\b/iu

function isNonEmptyScript(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isRunnableRootTestScript(
  repoDir: string,
  testScript: unknown,
  repoCommands: RepositoryCommandsConfig | undefined,
): boolean {
  if (
    !isNonEmptyScript(testScript) ||
    NON_RUNNABLE_TEST_PLACEHOLDER_RE.test(testScript)
  ) {
    return false
  }
  if (/repository\/commands\.mts\s+test\b/u.test(testScript)) {
    const explicitTask = repoCommands?.tasks?.['test']
    if (Array.isArray(explicitTask) && explicitTask.length > 0) {
      return true
    }
    return hasMatchingTestPatternRoot(repoDir, repoCommands?.testPatterns)
  }
  return true
}

function selectWorkspaceMemberVerifyCommand(
  repoDir: string,
): readonly [string, string[]] | undefined {
  const wsPath = path.join(repoDir, 'pnpm-workspace.yaml')
  if (!existsSync(wsPath)) {
    return undefined
  }
  let rawWs: string
  try {
    rawWs = readFileSync(wsPath, 'utf8')
  } catch {
    return undefined
  }
  const memberRelPaths = resolveWorkspacePackageJsonPaths(repoDir, rawWs)
  for (const scriptName of [
    'test:fast',
    'typecheck',
    'check:fast',
    'test',
  ] as const) {
    for (const rel of memberRelPaths) {
      const pkg = readJsonObject(path.join(repoDir, rel))
      const name = typeof pkg?.['name'] === 'string' ? pkg['name'] : undefined
      const scripts =
        pkg?.['scripts'] && typeof pkg['scripts'] === 'object'
          ? (pkg['scripts'] as Record<string, unknown>)
          : undefined
      const candidate = scripts?.[scriptName]
      if (
        name &&
        isNonEmptyScript(candidate) &&
        !(
          scriptName === 'test' &&
          NON_RUNNABLE_TEST_PLACEHOLDER_RE.test(candidate)
        )
      ) {
        return ['pnpm', ['--filter', name, 'run', scriptName]]
      }
    }
  }
  return undefined
}

export function selectVerifyCommand(
  repoDir: string,
): readonly [string, string[]] | undefined {
  const pkg = readJsonObject(path.join(repoDir, 'package.json'))
  const scripts =
    pkg?.['scripts'] && typeof pkg['scripts'] === 'object'
      ? (pkg['scripts'] as Record<string, unknown>)
      : {}
  const repoCommands = readJsonObject(
    path.join(repoDir, '.config/repository-commands.json'),
  ) as RepositoryCommandsConfig | undefined

  for (const [name, args] of [
    ['check:codify', ['run', 'check:codify']],
    ['typecheck', ['run', 'typecheck']],
    ['test:fast', ['run', 'test:fast']],
    ['check:fast', ['run', 'check:fast']],
  ] as const) {
    if (isNonEmptyScript(scripts[name])) {
      return ['pnpm', [...args]]
    }
  }

  if (isRunnableRootTestScript(repoDir, scripts['test'], repoCommands)) {
    return ['pnpm', ['test']]
  }

  const wsMemberCmd = selectWorkspaceMemberVerifyCommand(repoDir)
  if (wsMemberCmd) {
    return wsMemberCmd
  }

  if (isNonEmptyScript(scripts['check:code-is-law'])) {
    return ['pnpm', ['run', 'check:code-is-law']]
  }

  for (const taskName of ['typecheck', 'test', 'lint'] as const) {
    const taskCmd = repoCommands?.tasks?.[taskName]?.[0]
    if (
      Array.isArray(taskCmd) &&
      taskCmd.length > 0 &&
      typeof taskCmd[0] === 'string'
    ) {
      return [taskCmd[0], taskCmd.slice(1).map(String)]
    }
  }

  return undefined
}
