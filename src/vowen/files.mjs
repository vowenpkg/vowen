import {
  lstatSync,
  readFileSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import path from 'node:path'
import { safeDeleteSync } from '../../catalog/utilities/safe-delete.mjs'
import { randomUUID } from 'node:crypto'
export { sha256 } from '../../catalog/utilities/sha256.mjs'
export { readJson } from '../../catalog/utilities/read-json.mjs'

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
export function atomicWrite(root, relative, content, mode = 0o644) {
  const file = safePath(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, content, { flag: 'wx', mode: stat(file)?.mode ?? mode })
    renameSync(temp, file)
  } finally {
    safeDeleteSync(path.basename(temp), { root: path.dirname(temp) })
  }
}
export const json = value => JSON.stringify(value, null, 2) + '\n'
