import {
  link,
  lstat,
  open,
  readdir,
  readlink,
  rm,
  rmdir,
  symlink,
} from 'node:fs/promises'
import { constants } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'

import type { Stats } from 'node:fs'

import {
  browserBridgeEndpointRecoveryPath,
  withBrowserBridgeEndpointLock,
} from './lock.mts'
import { isValidBrowserBridgeEndpointRecoveryRecord } from './recovery-record.mts'

export interface EndpointIdentity {
  dev: number
  ino: number
}

export interface EndpointRecoveryRecord {
  endpoint: string
  listenerIdentity: EndpointIdentity
  quarantine?: string | undefined
  quarantineIdentity?: EndpointIdentity | undefined
  replacement?:
    | { kind: 'directory' | 'link' | 'symlink'; target?: string | undefined }
    | undefined
  sentinelIdentity?: EndpointIdentity | undefined
  restoredIdentity?: EndpointIdentity | undefined
  version: 1
}

export function endpointIdentity(info: Stats): EndpointIdentity {
  return { dev: info.dev, ino: info.ino }
}

export function endpointIdentityMatches(
  info: Stats | undefined,
  expected: EndpointIdentity | undefined,
): boolean {
  return (
    info !== undefined &&
    expected !== undefined &&
    info.dev === expected.dev &&
    info.ino === expected.ino
  )
}

export async function isVerifiedBrowserBridgeEndpointSentinel(
  endpoint: string,
  sentinel: Stats,
): Promise<boolean> {
  if (
    !sentinel.isDirectory() ||
    sentinel.uid !== process.getuid?.() ||
    (sentinel.mode & 0o777) !== 0o700
  ) {
    throw Object.assign(
      new Error(
        'Browser endpoint directory is not a private recovery sentinel.',
      ),
      { code: 'KEEL_BROWSER_ENDPOINT_SENTINEL_UNSAFE' },
    )
  }
  const record = await readBrowserBridgeEndpointRecoveryRecord(endpoint)
  if (!record) {
    throw Object.assign(
      new Error('Browser endpoint directory has no recovery record.'),
      { code: 'KEEL_BROWSER_ENDPOINT_RECOVERY_RECORD_MISSING' },
    )
  }
  if (!record.sentinelIdentity) {
    return false
  }
  if (!endpointIdentityMatches(sentinel, record.sentinelIdentity)) {
    throw Object.assign(
      new Error('Browser endpoint recovery record names a different sentinel.'),
      { code: 'KEEL_BROWSER_ENDPOINT_SENTINEL_UNSAFE' },
    )
  }
  return true
}

export async function lstatEndpointIfPresent(
  endpoint: string,
): Promise<Stats | undefined> {
  return await lstat(endpoint).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  })
}

function replacementMatches(
  info: Stats,
  record: EndpointRecoveryRecord,
): boolean {
  if (endpointIdentityMatches(info, record.quarantineIdentity)) {
    return true
  }
  return (
    record.restoredIdentity !== undefined &&
    endpointIdentityMatches(info, record.restoredIdentity)
  )
}

async function readBrowserBridgeEndpointRecoveryRecord(
  endpoint: string,
): Promise<EndpointRecoveryRecord | undefined> {
  const recoveryPath = browserBridgeEndpointRecoveryPath(endpoint)
  const pathInfo = await lstatEndpointIfPresent(recoveryPath)
  if (!pathInfo) {
    return undefined
  }
  if (
    !pathInfo.isFile() ||
    pathInfo.uid !== process.getuid?.() ||
    (pathInfo.mode & 0o777) !== 0o600
  ) {
    throw new Error(
      `Browser endpoint recovery record is unsafe. Where: ${recoveryPath}. Saw an unowned or non-private record; wanted an owned 0600 file. Fix: inspect and repair the browser runtime directory before starting the host.`,
    )
  }
  const handle = await open(
    recoveryPath,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  )
  let value: unknown
  try {
    const info = await handle.stat()
    if (
      !info.isFile() ||
      info.dev !== pathInfo.dev ||
      info.ino !== pathInfo.ino ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o777) !== 0o600 ||
      info.size > 8192
    ) {
      throw new Error(
        `Browser endpoint recovery record changed. Where: ${recoveryPath}. Saw an unsafe or oversized record; wanted the inspected 0600 file. Fix: inspect the retained recovery record before starting the host.`,
      )
    }
    const contents = await handle.readFile('utf8')
    try {
      value = JSON.parse(contents)
    } catch (error) {
      throw new Error(
        `Browser endpoint recovery record is invalid. Where: ${recoveryPath}. Saw malformed JSON; wanted version 1 recovery metadata. Fix: inspect the retained recovery record before starting the host.`,
        { cause: error },
      )
    }
  } finally {
    await handle.close()
  }
  if (!isValidBrowserBridgeEndpointRecoveryRecord(value, endpoint)) {
    throw new Error(
      `Browser endpoint recovery record is invalid. Where: ${recoveryPath}. Saw malformed metadata; wanted a version 1 record for this endpoint. Fix: inspect the retained recovery record before starting the host.`,
    )
  }
  return value
}

async function openRecoveryRecordForUpdate(
  endpoint: string,
  expected?: Stats | undefined,
) {
  const recoveryPath = browserBridgeEndpointRecoveryPath(endpoint)
  const pathInfo = await lstatEndpointIfPresent(recoveryPath)
  if (!pathInfo || !pathInfo.isFile()) {
    throw new Error(
      `Browser endpoint recovery record is missing. Where: ${recoveryPath}. Saw no regular journal; wanted the inspected record. Fix: inspect runtime recovery state before retrying.`,
    )
  }
  const handle = await open(
    recoveryPath,
    constants.O_WRONLY | constants.O_NOFOLLOW,
  )
  try {
    const info = await handle.stat()
    if (
      info.dev !== pathInfo.dev ||
      info.ino !== pathInfo.ino ||
      (expected && (info.dev !== expected.dev || info.ino !== expected.ino)) ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o777) !== 0o600
    ) {
      throw new Error(
        `Browser endpoint recovery record changed. Where: ${recoveryPath}. Saw an unverified journal; wanted the inspected owned file. Fix: inspect the retained recovery record before retrying.`,
      )
    }
  } catch (error) {
    await handle.close().catch(() => undefined)
    throw error
  }
  return handle
}

export async function writeBrowserBridgeEndpointRecoveryRecord(
  handle: Awaited<ReturnType<typeof open>>,
  record: EndpointRecoveryRecord,
): Promise<void> {
  const serialized = JSON.stringify(record)
  const contents = Buffer.from(serialized)
  await handle.truncate(0)
  let offset = 0
  while (offset < contents.length) {
    const result = await handle.write(
      contents,
      offset,
      contents.length - offset,
      offset,
    )
    if (result.bytesWritten === 0) {
      throw new Error(
        'Browser endpoint recovery record write made no progress.',
      )
    }
    offset += result.bytesWritten
  }
  await handle.truncate(contents.length)
  await handle.sync()
}

export async function recoverLockedBrowserBridgeEndpoint(
  endpoint: string,
  options?: { recoveryInfo?: Stats | undefined } | undefined,
): Promise<boolean> {
  const config = { __proto__: null, ...options }
  const { recoveryInfo } = config
  const record = await readBrowserBridgeEndpointRecoveryRecord(endpoint)
  if (!record) {
    return true
  }
  const endpointInfo = await lstatEndpointIfPresent(endpoint)
  const quarantine = await readRecoveryQuarantine(endpoint, record)
  if (!quarantine.path || !quarantine.info) {
    return await recoverWithoutQuarantine(
      endpoint,
      record,
      endpointInfo,
      recoveryInfo,
    )
  }
  if (!endpointIdentityMatches(quarantine.info, record.quarantineIdentity)) {
    return false
  }
  if (
    quarantine.info.isKeel() &&
    record.replacement === undefined &&
    !(await abandonedRecoveryKeel(quarantine.path))
  ) {
    return false
  }
  if (!(await clearListenerOrSentinel(endpoint, endpointInfo, record))) {
    return false
  }
  if (
    !(await restoreReplacement(endpoint, quarantine.path, record, recoveryInfo))
  ) {
    return false
  }
  const currentQuarantine = await lstatEndpointIfPresent(quarantine.path)
  if (!endpointIdentityMatches(currentQuarantine, record.quarantineIdentity)) {
    return false
  }
  await rm(quarantine.path, { force: true, recursive: true })
  return await removeRecoveryRecord(endpoint, recoveryInfo)
}

async function readRecoveryQuarantine(
  endpoint: string,
  record: EndpointRecoveryRecord,
): Promise<{ path?: string | undefined; info?: Stats | undefined }> {
  if (!record.quarantine) {
    return {}
  }
  const quarantinePath = path.join(path.dirname(endpoint), record.quarantine)
  return {
    path: quarantinePath,
    info: await lstatEndpointIfPresent(quarantinePath),
  }
}

async function abandonedRecoveryKeel(endpoint: string): Promise<boolean> {
  return await new Promise(resolve => {
    const client = net.createConnection(endpoint)
    function finish(abandoned: boolean): void {
      client.destroy()
      resolve(abandoned)
    }
    client.setTimeout(500, () => finish(false))
    client.once('connect', () => finish(false))
    client.once('error', (error: NodeJS.ErrnoException) =>
      finish(error.code === 'ECONNREFUSED'),
    )
  })
}

async function recoverWithoutQuarantine(
  endpoint: string,
  record: EndpointRecoveryRecord,
  endpointInfo: Stats | undefined,
  recoveryInfo: Stats | undefined,
): Promise<boolean> {
  if (endpointIdentityMatches(endpointInfo, record.sentinelIdentity)) {
    if (!endpointInfo?.isDirectory()) {
      return false
    }
    await removeVerifiedEmptySentinel(endpoint, record.sentinelIdentity)
    endpointInfo = undefined
  }
  const untouched =
    endpointIdentityMatches(endpointInfo, record.listenerIdentity) ||
    (record.replacement !== undefined &&
      endpointInfo !== undefined &&
      replacementMatches(endpointInfo, record)) ||
    (record.replacement === undefined && endpointInfo === undefined)
  return untouched && (await removeRecoveryRecord(endpoint, recoveryInfo))
}

async function clearListenerOrSentinel(
  endpoint: string,
  endpointInfo: Stats | undefined,
  record: EndpointRecoveryRecord,
): Promise<boolean> {
  if (!endpointInfo) {
    return true
  }
  if (endpointIdentityMatches(endpointInfo, record.sentinelIdentity)) {
    if (!endpointInfo.isDirectory()) {
      return false
    }
    await removeVerifiedEmptySentinel(endpoint, record.sentinelIdentity)
    return true
  }
  if (record.replacement && replacementMatches(endpointInfo, record)) {
    return (
      record.replacement.kind !== 'symlink' ||
      (await readlink(endpoint)) === record.replacement.target
    )
  }
  if (!ownedRecoveryListenerMatches(endpointInfo, record.listenerIdentity)) {
    return false
  }
  if (!(await abandonedRecoveryKeel(endpoint))) {
    return false
  }
  const current = await lstatEndpointIfPresent(endpoint)
  if (!ownedRecoveryListenerMatches(current, record.listenerIdentity)) {
    return false
  }
  await rm(endpoint, { force: true, recursive: true })
  return true
}

function ownedRecoveryListenerMatches(
  info: Stats | undefined,
  identity: EndpointIdentity,
): boolean {
  return (
    endpointIdentityMatches(info, identity) &&
    info?.isKeel() === true &&
    info.uid === process.getuid?.() &&
    (info.mode & 0o777) === 0o600
  )
}

async function removeVerifiedEmptySentinel(
  endpoint: string,
  sentinelIdentity: EndpointIdentity | undefined,
): Promise<void> {
  const entries = await readdir(endpoint)
  if (entries.length > 0) {
    throw new Error('Browser endpoint sentinel is not empty.')
  }
  const current = await lstatEndpointIfPresent(endpoint)
  if (
    !endpointIdentityMatches(current, sentinelIdentity) ||
    !current?.isDirectory() ||
    current.uid !== process.getuid?.() ||
    (current.mode & 0o777) !== 0o700
  ) {
    throw new Error('Browser endpoint sentinel changed before removal.')
  }
  await rmdir(endpoint)
}

async function restoreReplacement(
  endpoint: string,
  quarantinePath: string,
  record: EndpointRecoveryRecord,
  recoveryInfo: Stats | undefined,
): Promise<boolean> {
  if (!record.replacement) {
    return true
  }
  if (record.replacement.kind === 'directory') {
    return false
  }
  if (!(await lstatEndpointIfPresent(endpoint))) {
    if (record.replacement.kind === 'symlink') {
      await symlink(record.replacement.target!, endpoint)
      record.restoredIdentity = endpointIdentity(await lstat(endpoint))
      const handle = await openRecoveryRecordForUpdate(endpoint, recoveryInfo)
      try {
        await writeBrowserBridgeEndpointRecoveryRecord(handle, record)
      } finally {
        await handle.close()
      }
    } else {
      await link(quarantinePath, endpoint)
    }
  }
  const restoredInfo = await lstatEndpointIfPresent(endpoint)
  return (
    !!restoredInfo &&
    replacementMatches(restoredInfo, record) &&
    (record.replacement.kind !== 'symlink' ||
      (await readlink(endpoint)) === record.replacement.target)
  )
}

async function removeRecoveryRecord(
  endpoint: string,
  recoveryInfo?: Stats | undefined,
): Promise<boolean> {
  const recoveryPath = browserBridgeEndpointRecoveryPath(endpoint)
  const currentRecovery = await lstatEndpointIfPresent(recoveryPath)
  if (
    recoveryInfo &&
    currentRecovery &&
    !endpointIdentityMatches(currentRecovery, endpointIdentity(recoveryInfo))
  ) {
    return false
  }
  if (currentRecovery) {
    await rm(recoveryPath, { force: true })
  }
  return true
}

export async function recoverBrowserBridgeEndpoint(
  endpoint: string,
): Promise<boolean> {
  return await withBrowserBridgeEndpointLock(endpoint, async () => {
    const recoveryInfo = await lstatEndpointIfPresent(
      browserBridgeEndpointRecoveryPath(endpoint),
    )
    return await recoverLockedBrowserBridgeEndpoint(endpoint, { recoveryInfo })
  })
}
