import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export interface ShardTestIdentity {
  lane: string
  suite: string
  project: string
  pool: string
  file: string
}

export function shardRelativePath(root: string, file: string): string {
  const normalizedRoot = normalizePath(root).replace(/\/$/u, '')
  const normalized = normalizePath(file)
  const relative = normalized.startsWith(`${normalizedRoot}/`)
    ? normalized.slice(normalizedRoot.length + 1)
    : normalized
  if (
    !relative ||
    relative.includes('\0') ||
    path.posix.isAbsolute(relative) ||
    /^[a-z]:/iu.test(relative) ||
    relative
      .split('/')
      .some(segment => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(
      `Invalid coverage shard path: ${file}. Expected a file inside ${root}. Fix the shard inventory.`,
    )
  }
  return relative
}

export function shardTestIdentity(
  config: ShardTestIdentity & { root: string },
): ShardTestIdentity {
  return {
    lane: config.lane,
    suite: config.suite,
    project: config.project,
    pool: config.pool,
    file: shardRelativePath(config.root, config.file),
  }
}

export function shardTestKey(identity: ShardTestIdentity): string {
  return JSON.stringify([
    identity.lane,
    identity.suite,
    identity.project,
    identity.pool,
    identity.file,
  ])
}
