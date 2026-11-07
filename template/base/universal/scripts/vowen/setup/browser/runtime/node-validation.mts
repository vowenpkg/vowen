import crypto from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import process from 'node:process'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

export interface BrowserNodeRuntimeValidation {
  version: string
  sha256: string
}

export async function validateBrowserNodeRuntimeExecutable(
  executable: string,
  options: {
    expectedVersion?: string | undefined
    expectedSha256?: string | undefined
  } = {},
): Promise<BrowserNodeRuntimeValidation> {
  const info = await lstat(executable)
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    (info.uid !== process.getuid?.() && info.uid !== 0) ||
    (info.mode & 0o022) !== 0 ||
    (info.mode & 0o100) === 0
  ) {
    throw new Error('Browser Node runtime is not a safe executable file.')
  }
  const versionResult = await spawn(executable, ['--version'], {
    env: { PATH: '/usr/bin:/bin' },
    stdioString: true,
    throws: false,
    timeout: 5000,
  })
  const version = versionResult.stdout.trim()
  const normalizedVersion = version.replace(/^v/u, '')
  if (
    versionResult.code !== 0 ||
    !/^v\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(version) ||
    (options.expectedVersion &&
      normalizedVersion !== options.expectedVersion.replace(/^v/u, ''))
  ) {
    throw new Error(
      `Browser Node runtime version is invalid. Saw: ${version || 'no version'}; wanted ${options.expectedVersion ?? 'an exact Node version'}.`,
    )
  }
  const dependencyResult = await spawn('/usr/bin/otool', ['-L', executable], {
    stdioString: true,
    throws: false,
    timeout: 5000,
  })
  if (dependencyResult.code !== 0) {
    throw new Error('Browser Node runtime dependency inspection failed.')
  }
  const dependencies = dependencyResult.stdout
    .split(/\r?\n/u)
    .slice(1)
    .map(line => line.trim().split(/\s+/u)[0])
    .filter((value): value is string => Boolean(value))
  if (
    !dependencies.length ||
    dependencies.some(
      dependency =>
        !dependency.startsWith('/System/Library/') &&
        !dependency.startsWith('/usr/lib/'),
    )
  ) {
    throw new Error(
      'Browser Node runtime depends on libraries outside macOS system directories.',
    )
  }
  const sha256 = crypto.hash('sha256', await readFile(executable), 'hex')
  if (options.expectedSha256 && sha256 !== options.expectedSha256) {
    throw new Error(
      'Browser Node runtime digest does not match the selected runtime.',
    )
  }
  return { version: normalizedVersion, sha256 }
}
