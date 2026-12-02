/**
 * @file Dependency-free TLS trust and shell startup paths.
 */

import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import {
  getPersistentTlsTrustDirectoryPath,
  getTlsTrustBundlePath,
  getTlsTrustDisabledCaDirectoryPath,
  getTlsTrustStatePath,
} from '../../../paths/tls-trust.mts'

export function getTlsTrustPaths(options: { homeDir?: string } = {}): {
  bundlePath: string
  emptyDirectoryPath: string
  rcPath: string | undefined
  statePath: string
  trustDirectory: string
} {
  const { homeDir = os.homedir() } = options
  const trustDirectory = getPersistentTlsTrustDirectoryPath(homeDir)
  return {
    bundlePath: getTlsTrustBundlePath(trustDirectory, 'SSL_CERT_FILE'),
    emptyDirectoryPath: getTlsTrustDisabledCaDirectoryPath(trustDirectory),
    rcPath: pickShellRc(homeDir, process.env['SHELL']),
    statePath: getTlsTrustStatePath(trustDirectory),
    trustDirectory,
  }
}

function pickShellRc(
  homeDir: string,
  shell: string | undefined,
): string | undefined {
  if (shell?.endsWith('zsh')) {
    return path.join(homeDir, '.zshenv')
  }
  if (shell?.endsWith('bash')) {
    return path.join(homeDir, '.bashrc')
  }
  return undefined
}
