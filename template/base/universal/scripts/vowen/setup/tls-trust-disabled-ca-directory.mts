import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { hasPrivateTlsPermissions } from './tls-trust-permissions.mts'

const README_NAME = 'README.md'
const README_CONTENTS = [
  '# Disabled CA directory',
  '',
  'Set `SSL_CERT_DIR` and `GIT_SSL_CAPATH` to this directory to disable',
  'CA-directory lookup. TLS clients use filtered bundles from file-based settings.',
  '',
  'Keep this README as the only file in the directory. Setup checks its contents.',
  '',
].join('\n')

export async function ensureTlsTrustDisabledCaDirectory(
  directory: string,
): Promise<void> {
  await ensureRealDirectory(directory)
  await chmod(directory, 0o700)
  const entries = await readdir(directory)
  if (entries.some(entry => entry !== README_NAME)) {
    throw new Error(
      'Managed disabled CA directory contains unexpected files; inspect it before retrying.',
    )
  }
  const readmePath = path.join(directory, README_NAME)
  try {
    const readmeInfo = await lstat(readmePath)
    if (
      !readmeInfo.isFile() ||
      readmeInfo.isSymbolicLink() ||
      !hasPrivateTlsPermissions(readmeInfo.mode) ||
      (await readFile(readmePath, 'utf8')) !== README_CONTENTS
    ) {
      throw new Error(
        'Managed disabled CA directory README is unsafe or modified; inspect it before retrying.',
      )
    }
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      throw error
    }
    await writeFile(readmePath, README_CONTENTS, {
      flag: 'wx',
      mode: 0o600,
    })
  }
}

async function ensureRealDirectory(directory: string): Promise<void> {
  try {
    const info = await lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(
        'Managed disabled CA path is not a directory; inspect it before retrying.',
      )
    }
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      throw error
    }
    await mkdir(directory, { recursive: true, mode: 0o700 })
  }
  const directoryInfo = await lstat(directory)
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new Error(
      'Managed disabled CA path is not a directory; inspect it before retrying.',
    )
  }
}

export async function isTlsTrustDisabledCaDirectorySafe(
  directory: string,
): Promise<boolean> {
  try {
    const directoryInfo = await lstat(directory)
    if (
      !directoryInfo.isDirectory() ||
      directoryInfo.isSymbolicLink() ||
      !hasPrivateTlsPermissions(directoryInfo.mode)
    ) {
      return false
    }
    const entries = await readdir(directory)
    if (entries.length !== 1 || entries[0] !== README_NAME) {
      return false
    }
    const readmePath = path.join(directory, README_NAME)
    const readmeInfo = await lstat(readmePath)
    return (
      readmeInfo.isFile() &&
      !readmeInfo.isSymbolicLink() &&
      hasPrivateTlsPermissions(readmeInfo.mode) &&
      (await readFile(readmePath, 'utf8')) === README_CONTENTS
    )
  } catch {
    return false
  }
}
