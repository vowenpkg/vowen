import process from 'node:process'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { sharedSystem32TarExePath } from '../paths/util.mts'

/**
 * Select Windows' native bsdtar; use the PATH-provided tar on POSIX.
 */
export function tarExecutable(
  platform: NodeJS.Platform = process.platform,
  systemRoot: string | undefined = getEnvValue('SystemRoot'),
): string {
  return platform === 'win32'
    ? sharedSystem32TarExePath(systemRoot ?? 'C:\\Windows')
    : 'tar'
}
