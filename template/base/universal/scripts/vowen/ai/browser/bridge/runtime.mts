import { constants } from 'node:fs'
import { lstat, mkdir, open } from 'node:fs/promises'
import crypto from 'node:crypto'
import path from 'node:path'
import process from 'node:process'

import { BROWSER_BRIDGE_RUNTIME_DIR } from '../../../paths/ai/browser/bridge/runtime.mts'

export interface BrowserBridgeRuntimePaths {
  root: string
  socket: string
}

const BROWSER_BRIDGE_KEEL_PATH_MAX_BYTES = 103
const BROWSER_BRIDGE_INSTANCE_ID_PATTERN = /^[a-f\d]{16}$/u

export function browserBridgeRuntimeGenerationPrefix(
  sourceFingerprint: string,
): string {
  if (!/^[a-f\d]{64}$/u.test(sourceFingerprint)) {
    throw new Error(
      'Browser bridge runtime generation is invalid. Where: installed source fingerprint. Saw: a missing or malformed digest; wanted 64 lowercase hexadecimal characters. Fix: verify the installed browser bridge before resolving its runtime endpoint.',
    )
  }
  return crypto
    .createHash('sha256')
    .update(sourceFingerprint)
    .digest()
    .subarray(0, 8)
    .toString('hex')
}

export function browserBridgeRuntimePaths(
  sourceFingerprint: string,
  options: { root?: string | undefined; instanceId?: string | undefined } = {},
): BrowserBridgeRuntimePaths {
  const generation = browserBridgeRuntimeGenerationPrefix(sourceFingerprint)
  const instanceId = options.instanceId ?? crypto.randomBytes(8).toString('hex')
  if (!BROWSER_BRIDGE_INSTANCE_ID_PATTERN.test(instanceId)) {
    throw new Error(
      'Browser bridge runtime instance is invalid. Where: endpoint identity. Saw: a missing or malformed identifier; wanted 16 lowercase hexadecimal characters. Fix: use a generated browser bridge instance identifier.',
    )
  }
  const root = options.root ?? BROWSER_BRIDGE_RUNTIME_DIR
  const socket = path.join(root, `bridge-${generation}-${instanceId}.sock`)
  if (Buffer.byteLength(socket) > BROWSER_BRIDGE_KEEL_PATH_MAX_BYTES) {
    throw new Error(
      `Browser bridge runtime endpoint is too long. Where: ${socket}. Saw: ${Buffer.byteLength(socket)} bytes; wanted at most ${BROWSER_BRIDGE_KEEL_PATH_MAX_BYTES}. Fix: use a shorter home directory path for the current user.`,
    )
  }
  return {
    root,
    socket,
  }
}

export async function ensureBrowserBridgeRuntime(
  paths: BrowserBridgeRuntimePaths,
): Promise<void> {
  await ensureBrowserBridgeDirectory(paths.root, {
    repairPermissions: false,
  })
}

export async function prepareBrowserBridgeRuntime(): Promise<void> {
  await ensureBrowserBridgeDirectory(BROWSER_BRIDGE_RUNTIME_DIR, {
    repairPermissions: true,
  })
}

async function ensureBrowserBridgeDirectory(
  root: string,
  options?: { repairPermissions?: boolean | undefined } | undefined,
): Promise<void> {
  const config = { __proto__: null, ...options }
  await mkdir(root, { mode: 0o700, recursive: true })
  const info = await lstat(root)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(
      `Browser bridge runtime is unsafe. Where: ${root}. Saw: a linked or non-directory root; wanted a real directory. Fix: remove the invalid runtime root, then rerun ai:drive:setup.`,
    )
  }
  const handle = await open(
    root,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  )
  try {
    const details = await handle.stat()
    if (
      !details.isDirectory() ||
      details.dev !== info.dev ||
      details.ino !== info.ino ||
      details.uid !== process.getuid?.() ||
      (!config.repairPermissions && (details.mode & 0o077) !== 0)
    ) {
      throw new Error(
        `Browser bridge runtime is unsafe. Where: ${root}. Saw: owner ${details.uid} mode ${(details.mode & 0o777).toString(8)} or changed directory identity; wanted the current user and mode 700 on the original directory. Fix: repair this Keel-owned directory, then rerun ai:drive:setup.`,
      )
    }
    if (config.repairPermissions && (details.mode & 0o777) !== 0o700) {
      await handle.chmod(0o700)
    }
    const current = await lstat(root)
    if (
      !current.isDirectory() ||
      current.dev !== details.dev ||
      current.ino !== details.ino
    ) {
      throw new Error(
        `Browser bridge runtime changed. Where: ${root}. Saw: a different directory after validation; wanted the original directory. Fix: stop changes to the runtime root, then rerun ai:drive:setup.`,
      )
    }
  } finally {
    await handle.close()
  }
}
