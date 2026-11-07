/**
 * Repair the installed Companion plugin's SessionEnd budget for Codex.
 * Codex caps shutdown hooks at three seconds. The upstream Claude plugin
 * declares five; keep its commands and other hooks intact in the Codex cache.
 * Re-run after installs so a refreshed plugin receives the same repair.
 */
import crypto from 'node:crypto'
import {
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

const logger = getDefaultLogger()

function capSessionEndTimeouts(value: unknown): boolean {
  if (!isPlainObject(value) || !isPlainObject(value['hooks'])) {
    return false
  }
  const groups = value['hooks']['SessionEnd']
  if (!Array.isArray(groups)) {
    return false
  }
  let changed = false
  for (const group of groups) {
    if (!isPlainObject(group) || !Array.isArray(group['hooks'])) {
      continue
    }
    for (const hook of group['hooks']) {
      if (
        isPlainObject(hook) &&
        hook['type'] === 'command' &&
        typeof hook['timeout'] === 'number' &&
        hook['timeout'] > 3
      ) {
        hook['timeout'] = 3
        changed = true
      }
    }
  }
  return changed
}

/**
 * Return the number of repaired hook files, confined to the known plugin.
 */
export function healCodexPluginHooks(codexHome: string): number {
  let pluginRoot = codexHome
  // lstat each level: a linked cache must never redirect this repair elsewhere.
  for (const part of ['', 'plugins', 'cache', 'keel', 'codex']) {
    pluginRoot = path.join(pluginRoot, part)
    const stats = lstatSync(pluginRoot, { throwIfNoEntry: false })
    if (!stats?.isDirectory() || stats.isSymbolicLink()) {
      return 0
    }
  }
  let repaired = 0
  for (const version of readdirSync(pluginRoot, { withFileTypes: true })) {
    if (!version.isDirectory() || version.isSymbolicLink()) {
      continue
    }
    repaired += healHookFile(path.join(pluginRoot, version.name, 'hooks'))
  }
  return repaired
}

function healHookFile(hooksDir: string): number {
  const hooksFile = path.join(hooksDir, 'hooks.json')
  let temporary: string | undefined
  try {
    const dirStats = lstatSync(hooksDir, { throwIfNoEntry: false })
    const fileStats = dirStats?.isDirectory()
      ? lstatSync(hooksFile, { throwIfNoEntry: false })
      : undefined
    if (!fileStats?.isFile() || fileStats.isSymbolicLink()) {
      return 0
    }
    const value: unknown = JSON.parse(readFileSync(hooksFile, 'utf8'))
    if (!capSessionEndTimeouts(value)) {
      return 0
    }
    temporary = path.join(hooksDir, `.hooks-${crypto.randomUUID()}.tmp`)
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      flag: 'wx',
      mode: fileStats.mode & 0o777,
    })
    renameSync(temporary, hooksFile)
    temporary = undefined
    return 1
  } catch (error) {
    logger.warn(
      `prepare: Codex plugin hooks skipped at ${hooksFile}: ${errorMessage(error)}`,
    )
  } finally {
    if (temporary) {
      try {
        safeDeleteSync(temporary, { allowedDirs: [hooksDir] })
      } catch {
        // A failed cleanup must not prevent repairs of other versions.
      }
    }
  }
  return 0
}
