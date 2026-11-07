import crypto from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { BROWSER_MAINTENANCE_NATIVE_HOST } from '../../../ai/browser/bridge/maintenance/protocol.mts'
import { BROWSER_BRIDGE_EXTENSION_ID } from '../../../ai/browser/bridge/policy.mts'
import {
  BROWSER_MAINTENANCE_LOCAL_LAUNCHER,
  BROWSER_MAINTENANCE_LOCAL_MANIFEST,
  BROWSER_MAINTENANCE_LOCAL_ROOT,
  BROWSER_MAINTENANCE_RUNTIME_DIR,
} from '../../../paths/setup/browser/maintenance.mts'
import {
  browserMaintenanceArtifactPaths,
  browserMaintenanceSourceFingerprint,
  buildBrowserMaintenanceHostArtifact,
  verifyBrowserMaintenanceHostArtifact,
} from './artifact.mts'
import type { BrowserMaintenanceHostArtifact } from './artifact.mts'

export { verifyBrowserMaintenanceHostArtifact } from './artifact.mts'
export type { BrowserMaintenanceHostArtifact } from './artifact.mts'

async function assertSafeRuntimeRoot(): Promise<void> {
  await mkdir(BROWSER_MAINTENANCE_RUNTIME_DIR, { mode: 0o700, recursive: true })
  const info = await lstat(BROWSER_MAINTENANCE_RUNTIME_DIR)
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0
  ) {
    throw new Error('Browser maintenance runtime root is unsafe')
  }
}

async function rootExists(): Promise<boolean> {
  try {
    const info = await lstat(BROWSER_MAINTENANCE_LOCAL_ROOT)
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o077) !== 0
    ) {
      throw new Error('Browser maintenance installation root is unsafe')
    }
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

async function cleanBrowserMaintenanceHostBackups(): Promise<void> {
  const entries = await readdir(BROWSER_MAINTENANCE_RUNTIME_DIR)
  const backups = entries.filter(name => name.startsWith('host.backup-'))
  for (let index = 0, { length } = backups; index < length; index += 1) {
    await safeDelete(
      path.join(BROWSER_MAINTENANCE_RUNTIME_DIR, backups[index]!),
    )
  }
}

async function probeMaintenanceKeel(
  endpoint: string,
): Promise<boolean | undefined> {
  return new Promise(resolve => {
    const socket = net.createConnection(endpoint)
    const timer = setTimeout(() => {
      socket.destroy()
      resolve(undefined)
    }, 300)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(true)
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve(
        error.code === 'ECONNREFUSED' || error.code === 'ENOENT'
          ? false
          : undefined,
      )
    })
  })
}

async function inspectMaintenanceKeelDirectory(
  entry: string,
): Promise<boolean | undefined> {
  const directory = path.join(os.tmpdir(), entry)
  const directoryInfo = await lstat(directory).catch(() => undefined)
  if (!directoryInfo) {
    return false
  }
  if (
    !directoryInfo.isDirectory() ||
    directoryInfo.isSymbolicLink() ||
    directoryInfo.uid !== process.getuid?.() ||
    (directoryInfo.mode & 0o777) !== 0o700
  ) {
    throw new Error('Browser maintenance socket directory has unknown state')
  }
  const endpoint = path.join(directory, 'e.sock')
  const endpointInfo = await lstat(endpoint).catch(() => undefined)
  if (!endpointInfo) {
    return false
  }
  if (
    !endpointInfo.isKeel() ||
    endpointInfo.isSymbolicLink() ||
    endpointInfo.uid !== process.getuid?.() ||
    (endpointInfo.mode & 0o777) !== 0o600
  ) {
    throw new Error('Browser maintenance socket has unknown state')
  }
  return probeMaintenanceKeel(endpoint)
}

async function browserMaintenanceHostIsLive(): Promise<boolean | undefined> {
  const prefix = `bmw-${process.getuid?.() ?? 0}-`
  const entries = (await readdir(os.tmpdir())).filter(name =>
    name.startsWith(prefix),
  )
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const live = await inspectMaintenanceKeelDirectory(entries[index]!)
    if (live === undefined) {
      return undefined
    }
    if (live) {
      return true
    }
  }
  return false
}

async function installHostRoot(): Promise<BrowserMaintenanceHostArtifact> {
  if (!(await rootExists())) {
    await mkdir(BROWSER_MAINTENANCE_LOCAL_ROOT, { mode: 0o700 })
    return buildBrowserMaintenanceHostArtifact(
      BROWSER_MAINTENANCE_LOCAL_ROOT,
      BROWSER_MAINTENANCE_LOCAL_LAUNCHER,
    )
  }
  const running = await browserMaintenanceHostIsLive()
  if (running === undefined) {
    throw new Error(
      'Browser maintenance host state is unknown; installation is deferred',
    )
  }
  if (!running) {
    await cleanBrowserMaintenanceHostBackups()
  }
  const installed = await verifyBrowserMaintenanceHostArtifact(
    BROWSER_MAINTENANCE_LOCAL_ROOT,
  )
  if (installed.valid) {
    return browserMaintenanceArtifactPaths(BROWSER_MAINTENANCE_LOCAL_ROOT)
  }
  return replaceHostRoot(running)
}

async function replaceHostRoot(
  maintenanceHostLive: boolean,
): Promise<BrowserMaintenanceHostArtifact> {
  const stage = path.join(
    BROWSER_MAINTENANCE_RUNTIME_DIR,
    `host.stage-${crypto.randomBytes(8).toString('hex')}`,
  )
  const backup = path.join(
    BROWSER_MAINTENANCE_RUNTIME_DIR,
    `host.backup-${crypto.randomBytes(8).toString('hex')}`,
  )
  try {
    await mkdir(stage, { mode: 0o700 })
    await buildBrowserMaintenanceHostArtifact(
      stage,
      BROWSER_MAINTENANCE_LOCAL_LAUNCHER,
      { sourceFingerprint: await browserMaintenanceSourceFingerprint() },
    )
    const staged = await verifyBrowserMaintenanceHostArtifact(stage)
    if (!staged.valid) {
      throw new Error(
        `Staged browser maintenance host failed verification: ${staged.errors.join('; ')}`,
      )
    }
    await rename(BROWSER_MAINTENANCE_LOCAL_ROOT, backup)
    try {
      await rename(stage, BROWSER_MAINTENANCE_LOCAL_ROOT)
    } catch (error) {
      await rename(backup, BROWSER_MAINTENANCE_LOCAL_ROOT)
      throw error
    }
    const promoted = await verifyBrowserMaintenanceHostArtifact(
      BROWSER_MAINTENANCE_LOCAL_ROOT,
    )
    if (!promoted.valid) {
      await rename(BROWSER_MAINTENANCE_LOCAL_ROOT, stage)
      await rename(backup, BROWSER_MAINTENANCE_LOCAL_ROOT)
      throw new Error(
        `Promoted browser maintenance host failed verification: ${promoted.errors.join('; ')}`,
      )
    }
    if (!maintenanceHostLive) {
      await safeDelete(backup).catch(() => undefined)
    }
    return browserMaintenanceArtifactPaths(BROWSER_MAINTENANCE_LOCAL_ROOT)
  } finally {
    await safeDelete(stage).catch(() => undefined)
  }
}

async function verifyManifestDirectory(parent: string): Promise<void> {
  await mkdir(parent, { mode: 0o700, recursive: true })
  const info = await lstat(parent)
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o022) !== 0
  ) {
    throw new Error('Browser maintenance manifest directory is unsafe')
  }
}

async function verifyExistingManifest(): Promise<void> {
  const current = await lstat(BROWSER_MAINTENANCE_LOCAL_MANIFEST).catch(
    (error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? undefined : Promise.reject(error),
  )
  if (!current) {
    return
  }
  if (
    !current.isFile() ||
    current.isSymbolicLink() ||
    current.uid !== process.getuid?.() ||
    (current.mode & 0o022) !== 0
  ) {
    throw new Error('Browser maintenance manifest is unsafe')
  }
  let value: unknown
  try {
    value = JSON.parse(
      await readFile(BROWSER_MAINTENANCE_LOCAL_MANIFEST, 'utf8'),
    )
  } catch {
    throw new Error('Browser maintenance manifest cannot be verified')
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('name' in value) ||
    value.name !== BROWSER_MAINTENANCE_NATIVE_HOST
  ) {
    throw new Error(
      'Browser maintenance manifest path is owned by another native host',
    )
  }
}

async function writeBrowserMaintenanceManifest(
  artifact: BrowserMaintenanceHostArtifact,
): Promise<void> {
  const parent = path.dirname(BROWSER_MAINTENANCE_LOCAL_MANIFEST)
  await verifyManifestDirectory(parent)
  await verifyExistingManifest()
  const manifest = {
    allowed_origins: [`chrome-extension://${BROWSER_BRIDGE_EXTENSION_ID}/`],
    description: 'Keel Browser Maintenance',
    name: BROWSER_MAINTENANCE_NATIVE_HOST,
    path: artifact.launcher,
    type: 'stdio',
  }
  const temporary = path.join(
    parent,
    `.${path.basename(BROWSER_MAINTENANCE_LOCAL_MANIFEST)}.${crypto.randomBytes(8).toString('hex')}.tmp`,
  )
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(manifest)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, BROWSER_MAINTENANCE_LOCAL_MANIFEST)
}

export async function installBrowserMaintenanceHost(): Promise<BrowserMaintenanceHostArtifact> {
  await assertSafeRuntimeRoot()
  const artifact = await installHostRoot()
  await writeBrowserMaintenanceManifest(artifact)
  return artifact
}

export async function ensureBrowserMaintenanceHost(): Promise<BrowserMaintenanceHostArtifact> {
  await assertSafeRuntimeRoot()
  const paths = browserMaintenanceArtifactPaths(BROWSER_MAINTENANCE_LOCAL_ROOT)
  const receiptPath = paths.receipt
  const receiptInfo = await lstat(receiptPath).catch(
    (error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? undefined : Promise.reject(error),
  )
  let receipt: unknown
  if (
    receiptInfo?.isFile() &&
    !receiptInfo.isSymbolicLink() &&
    receiptInfo.uid === process.getuid?.() &&
    (receiptInfo.mode & 0o077) === 0
  ) {
    try {
      receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
    } catch {
      receipt = undefined
    }
  }
  const fingerprint = maintenanceReceiptFingerprint(receipt)
  const installed = fingerprint
    ? await verifyBrowserMaintenanceHostArtifact(
        BROWSER_MAINTENANCE_LOCAL_ROOT,
        { expectedFingerprint: fingerprint },
      )
    : { valid: false }
  if (installed.valid) {
    const manifest = await readMaintenanceManifest().catch(() => undefined)
    const artifact = browserMaintenanceArtifactPaths(
      BROWSER_MAINTENANCE_LOCAL_ROOT,
    )
    if (manifest && maintenanceManifestMatches(manifest, artifact)) {
      return artifact
    }
  }
  return await installBrowserMaintenanceHost()
}

function maintenanceReceiptFingerprint(receipt: unknown): string | undefined {
  return typeof receipt === 'object' &&
    receipt !== null &&
    'fingerprint' in receipt &&
    typeof receipt.fingerprint === 'string' &&
    /^[a-f\d]{64}$/u.test(receipt.fingerprint)
    ? receipt.fingerprint
    : undefined
}

async function readMaintenanceManifest(): Promise<unknown> {
  const current = await lstat(BROWSER_MAINTENANCE_LOCAL_MANIFEST).catch(
    (error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? undefined : Promise.reject(error),
  )
  if (
    !current ||
    !current.isFile() ||
    current.isSymbolicLink() ||
    current.uid !== process.getuid?.() ||
    (current.mode & 0o022) !== 0
  ) {
    return undefined
  }
  return JSON.parse(await readFile(BROWSER_MAINTENANCE_LOCAL_MANIFEST, 'utf8'))
}

function maintenanceManifestMatches(
  value: unknown,
  artifact: BrowserMaintenanceHostArtifact,
): boolean {
  return Boolean(
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    value.name === BROWSER_MAINTENANCE_NATIVE_HOST &&
    'path' in value &&
    value.path === artifact.launcher &&
    'type' in value &&
    value.type === 'stdio' &&
    'allowed_origins' in value &&
    Array.isArray(value.allowed_origins) &&
    value.allowed_origins.length === 1 &&
    value.allowed_origins[0] ===
      `chrome-extension://${BROWSER_BRIDGE_EXTENSION_ID}/`,
  )
}
