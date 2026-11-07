import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { ALWAYS_TRACKED_PREFIXES } from '../github/tracked-surface.mts'

export function patchDirectoryForPackage(
  name: string,
): 'patches/vowen' | 'patches/repo' {
  const prefix = `patches/vowen/${name.replaceAll('/', '__')}@`
  return ALWAYS_TRACKED_PREFIXES.some(file => file.startsWith(prefix))
    ? 'patches/vowen'
    : 'patches/repo'
}

export function patchReferenceHasOwner(config: {
  patchPath: string
  spec: string
}): boolean {
  const { patchPath, spec } = config
  const normalized = normalizePath(patchPath)
  if (normalized !== path.posix.normalize(normalized)) {
    return false
  }
  const name = spec.slice(0, spec.lastIndexOf('@'))
  return patchDirectoryForPackage(name) === 'patches/vowen'
    ? normalized === `patches/vowen/${spec.replaceAll('/', '__')}.patch`
    : normalized.startsWith('patches/repo/')
}
