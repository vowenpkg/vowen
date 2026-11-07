import { isWin32 } from '@fleet/lib-stable/constants/platform'
import {
  accessSync,
  closeSync,
  constants,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import path from 'node:path'

import { whichSync } from '@fleet/lib-stable/exe/path/which'

const NATIVE_MAGICS = new Set([
  '4d5a',
  '7f454c46',
  'cafebabe',
  'cffaedfe',
  'feedfacf',
])

function isNativeExecutable(pathname: string): boolean {
  const bytes = Buffer.alloc(4)
  let descriptor: number | undefined
  try {
    const info = statSync(pathname)
    if (!info.isFile()) {
      return false
    }
    if (!isWin32()) {
      accessSync(pathname, constants.X_OK)
    }
    descriptor = openSync(pathname, 'r')
    const length = readSync(descriptor, bytes, 0, bytes.length, 0)
    if (length < 2) {
      return false
    }
    const magic = bytes.subarray(0, length).toString('hex')
    return [...NATIVE_MAGICS].some(candidate => magic.startsWith(candidate))
  } catch {
    return false
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor)
    }
  }
}

export function resolveClaudeNativeExecutable(
  options: { readonly candidate?: string | undefined } = {},
): string | undefined {
  const discovered = options.candidate ?? whichSync('claude', { nothrow: true })
  const candidate = Array.isArray(discovered) ? discovered[0] : discovered
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) {
    return undefined
  }
  try {
    const resolved = realpathSync(candidate)
    return isNativeExecutable(resolved) ? resolved : undefined
  } catch {
    return undefined
  }
}
