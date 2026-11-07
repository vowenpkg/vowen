import crypto from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import {
  browserBridgeExtensionFiles,
  browserBridgePackagedFingerprint,
  validateBrowserBridgeInstallationReceipt,
} from '../../ai/browser/bridge/installation.mts'

export function browserBridgeArchiveReceipt(value: unknown): {
  files: Record<string, string>
  extensionFiles: Record<string, string>
  extensionFingerprint: string
} {
  if (
    !isPlainObject(value) ||
    Object.keys(value).toSorted().join(',') !==
      'compatibility,extensionFiles,extensionFingerprint,extensionId,files,host,sourceFingerprint,version' ||
    validateBrowserBridgeInstallationReceipt({ ...value, nodeVersion: '0.0.0' })
      .length > 0
  ) {
    throw new Error('Browser archive receipt schema is invalid.')
  }
  return value as ReturnType<typeof browserBridgeArchiveReceipt>
}

async function readBrowserArchiveFile(target: string): Promise<Buffer> {
  const info = await lstat(target)
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o022) !== 0
  )
    throw new Error('Browser archive file is unsafe.')
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const current = await handle.stat()
    if (
      current.ino !== info.ino ||
      current.dev !== info.dev ||
      current.mode !== info.mode ||
      current.uid !== info.uid
    )
      throw new Error('Browser archive file changed.')
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

export async function verifyBrowserBridgeArchiveArtifact(
  root: string,
  digest: string,
): Promise<void> {
  const bytes = await readBrowserArchiveFile(
    path.join(root, 'bridge-build.json'),
  )
  if (crypto.hash('sha256', bytes, 'hex') !== digest)
    throw new Error('Browser archive receipt digest differs from the journal.')
  const receipt = browserBridgeArchiveReceipt(
    JSON.parse(bytes.toString('utf8')),
  )
  const app = path.join(root, 'Keel Browser Bridge.app')
  const extension = path.join(root, 'extension')
  for (const directory of [
    root,
    app,
    path.join(app, 'Contents'),
    path.join(app, 'Contents/MacOS'),
    path.join(app, 'Contents/Resources'),
  ]) {
    const info = await lstat(directory)
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o022) !== 0
    )
      throw new Error('Browser archive directory is unsafe.')
  }
  if (
    (await browserBridgeExtensionFiles(extension)).join(',') !==
      Object.keys(receipt.extensionFiles).toSorted().join(',') ||
    (await browserBridgePackagedFingerprint(extension)) !==
      receipt.extensionFingerprint
  )
    throw new Error('Browser archive extension identity is invalid.')
  for (const [base, files] of [
    [app, receipt.files],
    [extension, receipt.extensionFiles],
  ] as const) {
    for (const [relative, expected] of Object.entries(files)) {
      if (
        crypto.hash(
          'sha256',
          await readBrowserArchiveFile(path.join(base, relative)),
          'hex',
        ) !== expected
      )
        throw new Error('Browser archive file digest is invalid.')
    }
  }
  const signature = await spawn(
    '/usr/bin/codesign',
    ['--verify', '--deep', '--strict', app],
    { stdioString: true, throws: false, timeout: 10_000 },
  )
  if (signature.code !== 0)
    throw new Error('Browser archive signature is invalid.')
}
