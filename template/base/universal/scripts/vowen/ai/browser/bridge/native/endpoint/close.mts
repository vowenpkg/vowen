import crypto from 'node:crypto'
import { lstat, mkdir, open, readlink, rename } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import type { Stats } from 'node:fs'

import {
  browserBridgeEndpointRecoveryPath,
  withBrowserBridgeEndpointLock,
} from './lock.mts'
import {
  endpointIdentity,
  endpointIdentityMatches,
  lstatEndpointIfPresent,
  recoverLockedBrowserBridgeEndpoint,
  writeBrowserBridgeEndpointRecoveryRecord,
} from './recovery.mts'
import type { EndpointIdentity, EndpointRecoveryRecord } from './recovery.mts'

function ownedListenerMatches(
  info: Stats,
  expected: EndpointIdentity,
): boolean {
  return (
    endpointIdentityMatches(info, expected) &&
    info.isKeel() &&
    info.uid === process.getuid?.() &&
    (info.mode & 0o777) === 0o600
  )
}

export async function closeBrowserBridgeEndpoint(
  endpoint: string,
  listenerIdentity: EndpointIdentity,
  closeListener: () => Promise<void>,
): Promise<void> {
  await withBrowserBridgeEndpointLock(endpoint, async () => {
    const recoveryPath = browserBridgeEndpointRecoveryPath(endpoint)
    await recoverPreviousBrowserBridgeEndpoint(endpoint, recoveryPath)
    const before = await lstatEndpointIfPresent(endpoint)
    const { record, quarantinePath } =
      await createBrowserBridgeEndpointRecoveryRecord(
        endpoint,
        listenerIdentity,
        before,
      )
    const handle = await open(recoveryPath, 'wx', 0o600)
    let recoveryInfo: Stats | undefined
    try {
      recoveryInfo = await lstatEndpointIfPresent(recoveryPath)
      if (!recoveryInfo) {
        throw new Error(
          'Browser endpoint recovery record disappeared after creation.',
        )
      }
      await writeBrowserBridgeEndpointRecoveryRecord(handle, record)
      await quarantineBrowserBridgeEndpoint(
        endpoint,
        quarantinePath,
        listenerIdentity,
        handle,
        record,
      )
      await writeBrowserBridgeEndpointRecoveryRecord(handle, record)
      await createEndpointSentinel(endpoint, before, handle, record)
      await closeListener()
    } catch (error) {
      await handle.close().catch(() => undefined)
      if (
        !(await recoverLockedBrowserBridgeEndpoint(endpoint, { recoveryInfo }))
      ) {
        throw new Error(
          `Browser endpoint teardown needs recovery. Where: ${recoveryPath}. Saw an interrupted or unsafe restore; wanted verified recovery. Fix: run ai:drive:doctor --fix before restarting the host.`,
          { cause: error },
        )
      }
      throw error
    }
    await handle.close()
    if (
      !(await recoverLockedBrowserBridgeEndpoint(endpoint, { recoveryInfo }))
    ) {
      throw new Error(
        `Browser endpoint teardown needs recovery. Where: ${recoveryPath}. Saw a replacement at the socket path or a failed restore; wanted no-clobber recovery. Fix: run ai:drive:doctor --fix before restarting the host.`,
      )
    }
  })
}

async function recoverPreviousBrowserBridgeEndpoint(
  endpoint: string,
  recoveryPath: string,
): Promise<void> {
  const previousInfo = await lstatEndpointIfPresent(recoveryPath)
  if (
    !(await recoverLockedBrowserBridgeEndpoint(endpoint, {
      recoveryInfo: previousInfo,
    }))
  ) {
    throw new Error(
      `Browser endpoint recovery is pending. Where: ${recoveryPath}. Saw an unresolved prior teardown; wanted recovery to complete before closing. Fix: run ai:drive:doctor --fix and retry host shutdown.`,
    )
  }
}

async function createBrowserBridgeEndpointRecoveryRecord(
  endpoint: string,
  listenerIdentity: EndpointIdentity,
  before: Stats | undefined,
): Promise<{
  quarantinePath: string | undefined
  record: EndpointRecoveryRecord
}> {
  const quarantine =
    before && !before.isDirectory()
      ? `q-${crypto.randomBytes(8).toString('hex')}`
      : undefined
  const quarantinePath = quarantine
    ? path.join(path.dirname(endpoint), quarantine)
    : undefined
  if (quarantinePath && Buffer.byteLength(quarantinePath) > 103) {
    throw Object.assign(
      new Error(
        `Browser endpoint quarantine path is too long. Where: ${quarantinePath}. Saw ${Buffer.byteLength(quarantinePath)} bytes; wanted at most 103. Fix: use a shorter browser runtime directory.`,
      ),
      { code: 'KEEL_BROWSER_ENDPOINT_QUARANTINE_PATH_TOO_LONG' },
    )
  }
  const record: EndpointRecoveryRecord = {
    endpoint: path.basename(endpoint),
    listenerIdentity,
    version: 1,
    ...(before?.isDirectory()
      ? {
          quarantineIdentity: endpointIdentity(before),
          replacement: { kind: 'directory' as const },
        }
      : before && quarantine
        ? {
            quarantine,
            quarantineIdentity: endpointIdentity(before),
            ...(!ownedListenerMatches(before, listenerIdentity)
              ? {
                  replacement: before.isSymbolicLink()
                    ? {
                        kind: 'symlink' as const,
                        target: await readlink(endpoint),
                      }
                    : { kind: 'link' as const },
                }
              : {}),
          }
        : {}),
  }
  return { quarantinePath, record }
}

async function quarantineBrowserBridgeEndpoint(
  endpoint: string,
  quarantinePath: string | undefined,
  listenerIdentity: EndpointIdentity,
  handle: Awaited<ReturnType<typeof open>>,
  record: EndpointRecoveryRecord,
): Promise<void> {
  if (!quarantinePath) {
    return
  }
  await rename(endpoint, quarantinePath)
  const moved = await lstat(quarantinePath)
  record.quarantineIdentity = endpointIdentity(moved)
  if (moved.isDirectory()) {
    record.replacement = { kind: 'directory' }
    await writeBrowserBridgeEndpointRecoveryRecord(handle, record)
    throw new Error(
      'Browser endpoint changed to a directory during teardown. Where: native endpoint recovery. Saw a directory moved into quarantine; wanted the original path preserved. Fix: inspect the retained recovery record and quarantine directory before restarting the host.',
    )
  }
  if (!ownedListenerMatches(moved, listenerIdentity)) {
    record.replacement = moved.isSymbolicLink()
      ? { kind: 'symlink', target: await readlink(quarantinePath) }
      : { kind: 'link' }
  }
}

async function createEndpointSentinel(
  endpoint: string,
  before: Stats | undefined,
  handle: Awaited<ReturnType<typeof open>>,
  record: EndpointRecoveryRecord,
): Promise<void> {
  if (before?.isDirectory()) {
    return
  }
  await mkdir(endpoint, { mode: 0o700 })
  record.sentinelIdentity = endpointIdentity(await lstat(endpoint))
  await writeBrowserBridgeEndpointRecoveryRecord(handle, record)
}
