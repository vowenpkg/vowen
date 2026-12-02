import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync, realpathSync, rmdirSync } from 'node:fs'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { VOWEN_CACHE_DIR, REPO_ROOT } from '../../paths.mts'

interface PackManifestLease {
  active: boolean
  directory: string
}

let packManifestContext:
  | AsyncLocalStorage<readonly PackManifestLease[]>
  | undefined
const LOCK_TIMEOUT_MS = 90_000

export async function withPackManifestLock<T>(
  subjectDir: string,
  fn: () => Promise<T>,
): Promise<T> {
  const context = (packManifestContext ??= new AsyncLocalStorage<
    readonly PackManifestLease[]
  >())
  const directory = realpathSync(subjectDir)
  const inherited = context.getStore() ?? []
  if (inherited.some(lease => lease.active && lease.directory === directory)) {
    return await fn()
  }
  const lockParent = path.join(
    directory,
    path.relative(REPO_ROOT, VOWEN_CACHE_DIR),
  )
  const lockPath = path.join(lockParent, 'pack-manifest.lock')
  mkdirSync(lockParent, { recursive: true })
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    try {
      mkdirSync(lockPath)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Pack manifest lock unavailable at ${lockPath}: waited ${LOCK_TIMEOUT_MS}ms for exclusive access. Check active pack processes and restore package.json before removing an abandoned lock.`,
        )
      }
      await setTimeout(25)
    }
  }
  const lease: PackManifestLease = { active: true, directory }
  try {
    return await context.run([...inherited, lease], fn)
  } finally {
    lease.active = false
    // Recursive retries could remove a subsequent owner.
    // oxlint-disable-next-line vowen/prefer-safe-delete -- lock release
    rmdirSync(lockPath)
  }
}
