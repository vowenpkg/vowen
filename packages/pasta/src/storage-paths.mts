// MIT licensed. Locations belong to the caller; this helper creates no files.
import path from 'node:path'

export function storagePaths({ root, cache, state, dlx, platform } = {}) {
  if (platform !== undefined && platform !== 'posix' && platform !== 'win32') {
    throw new TypeError('Storage platform must be posix or win32')
  }
  const paths = platform === undefined ? path : path[platform]
  function absolute(value, name) {
    if (
      typeof value !== 'string' ||
      value.includes('\0') ||
      !paths.isAbsolute(value) ||
      (paths === path.win32 && paths.parse(value).root === '\\')
    ) {
      throw new TypeError(name + ' must be an explicit absolute path')
    }
    return paths.normalize(value)
  }
  const base = absolute(root, 'root')
  return Object.freeze({
    root: base,
    cache:
      cache === undefined
        ? paths.join(base, 'cache')
        : absolute(cache, 'cache'),
    state:
      state === undefined
        ? paths.join(base, 'state')
        : absolute(state, 'state'),
    dlx: dlx === undefined ? paths.join(base, 'dlx') : absolute(dlx, 'dlx'),
  })
}
