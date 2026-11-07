import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { ensureTool } from '../external-tools/manager.mts'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import type { SpawnSyncOptions } from '@fleet/lib-stable/process/spawn/types'

// Keep these paths exact, portable, and free of traversal or glob syntax.
const BUN_TEST_PATH_RE =
  /^(?!.*\.fuzz\.test\.)(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.test\.(?:cjs|cts|js|jsx|mjs|mts|ts|tsx)$/u

export function readBunTestFiles(repoRoot: string): string[] {
  const settingFiles = [
    '.config/repo/keel.json',
    '.vowen.json',
  ]
  for (let i = 0, { length } = settingFiles; i < length; i += 1) {
    const settingFile = settingFiles[i]!
    const absolutePath = path.resolve(repoRoot, settingFile)
    if (!existsSync(absolutePath)) {
      continue
    }
    let config: unknown
    try {
      config = JSON.parse(readFileSync(absolutePath, 'utf8'))
    } catch {
      return []
    }
    if (
      config === null ||
      typeof config !== 'object' ||
      Array.isArray(config)
    ) {
      return []
    }
    const vitest = 'vitest' in config ? config.vitest : undefined
    if (
      vitest === null ||
      typeof vitest !== 'object' ||
      Array.isArray(vitest)
    ) {
      return []
    }
    const bunTests = 'bunTests' in vitest ? vitest.bunTests : undefined
    return parseBunTestFiles(bunTests)
  }
  return []
}

export function parseBunTestFiles(value: unknown): string[] {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    throw new Error('vitest.bunTests must be an array of exact test paths.')
  }
  const files: string[] = []
  const seen = new Set<string>()
  for (const file of value) {
    if (
      typeof file !== 'string' ||
      !BUN_TEST_PATH_RE.test(file) ||
      seen.has(file)
    ) {
      throw new Error(
        `Invalid vitest.bunTests entry ${JSON.stringify(file)}. Use unique, repo-relative test file paths without globs or traversal segments.`,
      )
    }
    seen.add(file)
    files.push(file)
  }
  return files.toSorted()
}

export function resolveBunTestFiles(
  value: unknown,
  repoRoot: string,
  exists: (file: string) => boolean,
): string[] {
  const files = parseBunTestFiles(value)
  const missing = files.filter(file => !exists(path.resolve(repoRoot, file)))
  if (missing.length > 0) {
    throw new Error(
      `Configured vitest.bunTests files are missing: ${missing.join(', ')}. Restore the files or remove them from the setting.`,
    )
  }
  return files
}

export function selectBunTestFiles(
  configured: readonly string[],
  requested: readonly string[],
  repoRoot: string,
): string[] {
  if (requested.length === 0) {
    return []
  }
  const configuredFiles = new Set(configured)
  const selected = new Set<string>()
  let sourceScope = false
  for (const requestedFile of requested) {
    const relative = path
      .relative(repoRoot, path.resolve(repoRoot, requestedFile))
      .split(path.sep)
      .join('/')
    if (configuredFiles.has(relative)) {
      selected.add(relative)
    } else if (/\.test\.(?:cjs|cts|js|jsx|mjs|mts|ts|tsx)$/u.test(relative)) {
      continue
    } else {
      sourceScope = true
    }
  }
  return sourceScope ? [...configured] : [...selected].toSorted()
}

export function selectBunTestsForFullSuite(
  configured: readonly string[],
  requested: readonly string[],
  repoRoot: string,
): string[] {
  if (requested.length === 0) {
    return [...configured].toSorted()
  }
  return selectBunTestFiles(configured, requested, repoRoot)
}

export function bunTestFilesForCi(
  configured: readonly string[],
  changedFiles: readonly string[],
  repoRoot: string,
): string[] {
  if (changedFiles.length === 0) {
    return []
  }
  return selectBunTestFiles(configured, changedFiles, repoRoot)
}

export function shardBunTestFiles(
  files: readonly string[],
  shard: string | undefined,
): string[] {
  const sorted = [...files].toSorted()
  if (shard === undefined) {
    return sorted
  }
  const { 0: indexText, 1: countText } = shard.split('/')
  const index = Number(indexText)
  const count = Number(countText)
  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(count) ||
    index < 1 ||
    count < index
  ) {
    throw new Error(`Invalid Bun test shard ${JSON.stringify(shard)}.`)
  }
  return sorted.filter((_, fileIndex) => fileIndex % count === index - 1)
}

export async function runConfiguredBunTests(
  files: readonly string[],
  repoRoot: string,
  timeoutMs: number,
  stdio: SpawnSyncOptions['stdio'],
  shellMode: 'direct' | 'shell',
): Promise<{
  readonly available: boolean
  readonly status: number
  readonly error?: string | undefined
  readonly stderr?: string | undefined
}> {
  if (files.length === 0) {
    return { available: true, status: 0 }
  }
  const tool = await ensureTool('bun', { repoRoot })
  if (!tool.available || !tool.binPath) {
    return {
      available: false,
      status: 1,
      error: tool.error ?? 'Bun is not configured.',
    }
  }
  const result = spawnSync(
    tool.binPath,
    ['test', ...files.map(file => `./${file}`)],
    {
      cwd: repoRoot,
      shell: shellMode === 'shell',
      stdio,
      timeout: timeoutMs,
      encoding: 'utf8',
    },
  )
  return {
    available: true,
    status: result.status === 0 ? 0 : 1,
    ...(result.error ? { error: result.error.message } : {}),
    ...(result.stderr ? { stderr: result.stderr } : {}),
  }
}
