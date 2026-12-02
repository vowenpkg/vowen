import {
  lstatSync,
  readFileSync,
  realpathSync,
  mkdirSync,
  chmodSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import path from 'node:path'
import { safeDeleteSync } from '../../packages/pasta/src/safe-delete.mts'
import { randomUUID } from 'node:crypto'
export { sha256 } from '../../packages/pasta/src/sha256.mts'
export { readJson } from '../../packages/pasta/src/read-json.mts'

export function stat(file) {
  try {
    return lstatSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}
export function safePath(root, relative) {
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative.includes('\\') ||
    relative.split('/').some(p => !p || p === '.' || p === '..') ||
    relative.split('/').includes('.git')
  ) {
    throw new Error(`Unsafe path: ${relative}`)
  }
  let current = realpathSync(root)
  for (const [index, part] of relative.split('/').entries()) {
    current = path.join(current, part)
    const info = stat(current)
    if (
      info &&
      (info.isSymbolicLink() ||
        (index < relative.split('/').length - 1
          ? !info.isDirectory()
          : !info.isFile()))
    ) {
      throw new Error(`Refusing symlink or unexpected file type: ${current}`)
    }
  }
  return current
}
export function contents(root, relative) {
  const file = safePath(root, relative)
  return stat(file) ? readFileSync(file, 'utf8') : null
}
export function atomicWrite(root, relative, content, mode) {
  const file = safePath(root, relative)
  const existing = stat(file)
  const targetMode = (mode ?? (existing ? existing.mode : 0o644)) & 0o777
  const temporaryMode = targetMode | 0o200
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  let madeWritable = false
  try {
    if (existing && !(existing.mode & 0o200)) {
      chmodSync(file, (existing.mode & 0o777) | 0o200)
      madeWritable = true
    }
    writeFileSync(temp, content, { flag: 'wx', mode: temporaryMode })
    renameSync(temp, file)
    chmodSync(file, targetMode)
  } catch (error) {
    if (madeWritable && stat(file)) {
      chmodSync(file, existing.mode & 0o777)
    }
    throw error
  } finally {
    safeDeleteSync(path.basename(temp), { root: path.dirname(temp) })
  }
}
export const json = value => JSON.stringify(value, null, 2) + '\n'
