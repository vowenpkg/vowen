#!/usr/bin/env node
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { block, defineHook, runHook } from '../_shared/guard.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { readSessionTouchedPaths } from '../_shared/peer-paths.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'

import type { ToolCallPayload } from '../_shared/payload.mts'

export function sessionChangedBrowserBridge(
  paths: readonly string[],
  repoRoot: string,
): boolean {
  const root = path.resolve(repoRoot)
  return paths.some(file => {
    const relative = normalizePath(
      path.relative(root, path.resolve(root, file)),
    )
    return (
      relative.startsWith(
        'template/base/universal/scripts/vowen/ai/browser/bridge/',
      ) ||
      relative ===
        'template/base/universal/scripts/vowen/setup/browser/install.mts'
    )
  })
}

export const check = (payload?: ToolCallPayload | undefined) => {
  const repoRoot = resolveProjectPath()
  if (
    !repoRoot ||
    !sessionChangedBrowserBridge(
      [...readSessionTouchedPaths(payload?.transcript_path)],
      repoRoot,
    )
  ) {
    return undefined
  }
  const checkScript = path.join(
    repoRoot,
    'scripts/vowen/check/browser-extension-build-current.mts',
  )
  const result = spawnSync(process.execPath, [checkScript], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: spawnTimeoutMs(8000),
  })
  if (result.status === 0) {
    return undefined
  }
  const diagnostic = String(
    result.stderr || result.error?.message || `exit ${result.status}`,
  )
    .trim()
    .replace(/\s+/gu, ' ')
    .slice(0, 700)
  return block(
    `browser-extension-build-current-guard: browser build verification failed.\nSaw: ${diagnostic}\nFix: run \`pnpm run ai:drive:check\` in this checkout and resolve its diagnostic.`,
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'guard',
})

void runHook(hook, import.meta.url)
