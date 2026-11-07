import crypto from 'node:crypto'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { BROWSER_BRIDGE_LOCAL_ROOT } from '../../paths/ai/browser/bridge/runtime.mts'
import { acquireBrowserBridgeSetupLock } from './lock.mts'
import { safeDelete } from '@fleet/lib-stable/fs/safe'

const LEASE_DIRECTORY = 'active-tasks'

function leaseDirectory(root: string): string {
  return path.join(root, LEASE_DIRECTORY)
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export async function assertNoActiveBrowserBridgeTasks({
  root = BROWSER_BRIDGE_LOCAL_ROOT,
}: { root?: string | undefined } = {}): Promise<void> {
  const directory = leaseDirectory(root)
  const entries = await readdir(directory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return []
      }
      throw error
    },
  )
  for (const entry of entries) {
    const match = /^(\d+)-[a-f\d-]{36}\.lease$/u.exec(entry)
    if (!match) {
      throw new Error(
        'Browser bridge replacement is deferred. Where: active task leases. Saw an unknown lease entry; wanted only process-owned leases. Fix: inspect the private bridge runtime before retrying setup.',
      )
    }
    if (processIsAlive(Number(match[1]))) {
      throw new Error(
        'Browser bridge replacement is deferred. Where: active browser task. Saw a live task; wanted no active sign-in or approval. Fix: finish the open browser task, then retry ai:drive:setup.',
      )
    }
    await removeBrowserBridgeTaskLease(path.join(directory, entry))
  }
}

export async function registerBrowserBridgeTask({
  root = BROWSER_BRIDGE_LOCAL_ROOT,
}: { root?: string | undefined } = {}): Promise<() => Promise<void>> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const details = await lstat(root)
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    details.uid !== process.getuid?.() ||
    (details.mode & 0o077) !== 0
  ) {
    throw new Error(
      'Browser task runtime is unsafe. Where: shared bridge root. Saw a linked, foreign, or shared directory; wanted a current-user private directory. Fix: repair the bridge runtime before starting a browser task.',
    )
  }
  const directory = leaseDirectory(root)
  const file = path.join(
    directory,
    `${process.pid}-${crypto.randomUUID()}.lease`,
  )
  const releaseSetupLock = await acquireBrowserBridgeSetupLock(root)
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(file, '', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    releaseSetupLock()
    throw error
  }
  let released = false
  return async () => {
    if (released) {
      return
    }
    released = true
    try {
      await removeBrowserBridgeTaskLease(file)
    } finally {
      releaseSetupLock()
    }
  }
}

async function removeBrowserBridgeTaskLease(file: string): Promise<void> {
  await safeDelete(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
  })
}
