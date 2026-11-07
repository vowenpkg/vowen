import crypto from 'node:crypto'
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import type { LockstepVerification } from './schema.mts'

export function lockstepInputPath(root: string, relative: string): string {
  const normalized = normalizePath(relative)
  if (
    path.isAbsolute(relative) ||
    normalized.split('/').some(part => part === '..') ||
    normalized.includes('\0')
  ) {
    throw new Error(`Invalid verification input path: ${relative}`)
  }
  const resolved = path.resolve(root, relative)
  const actual = realpathSync(resolved)
  const within = path.relative(realpathSync(root), actual)
  if (
    path.isAbsolute(within) ||
    within === '..' ||
    within.startsWith(`..${path.sep}`)
  ) {
    throw new Error(`Verification input escapes the repository: ${relative}`)
  }
  if (lstatSync(resolved).isSymbolicLink()) {
    throw new Error(`Verification inputs cannot be symbolic links: ${relative}`)
  }
  return resolved
}

export function hashLockstepInputs(
  root: string,
  verification: LockstepVerification,
  context: unknown,
): string {
  const hash = crypto.createHash('sha256')
  hash.update(JSON.stringify(['lockstep-inputs-v1', context, process.version]))
  const pending = [
    ...new Set([
      verification.script,
      ...verification.inputs,
      ...['package.json', 'pnpm-lock.yaml'].filter(file =>
        existsSync(path.join(root, file)),
      ),
    ]),
  ].toSorted()
  const visited = new Set<string>()
  const records: string[] = []
  let totalBytes = 0
  while (pending.length > 0) {
    if (pending.length + visited.size > 100_000) {
      throw new Error('Verification input exceeds the entry count limit.')
    }
    const relative = pending.pop()!
    const filename = lockstepInputPath(root, relative)
    if (visited.has(filename)) {
      continue
    }
    visited.add(filename)
    const stat = lstatSync(filename)
    const normalized = normalizePath(path.relative(root, filename))
    if (stat.isDirectory()) {
      records.push(JSON.stringify(['directory', normalized, stat.mode]))
      const children = readdirSync(filename)
      if (children.length + pending.length + visited.size > 100_000) {
        throw new Error('Verification input exceeds the entry count limit.')
      }
      pending.push(
        ...children.toSorted().map(name => path.join(relative, name)),
      )
    } else if (stat.isFile()) {
      totalBytes += stat.size
      if (stat.size > 64 * 1024 * 1024 || totalBytes > 256 * 1024 * 1024) {
        throw new Error('Verification input exceeds the byte size limits.')
      }
      const content = readFileSync(filename)
      const digest = crypto.createHash('sha256').update(content).digest('hex')
      records.push(
        JSON.stringify(['file', normalized, stat.mode, content.length, digest]),
      )
    } else {
      throw new Error(`Unsupported verification input: ${relative}`)
    }
  }
  const ordered = records.toSorted()
  for (let index = 0, { length } = ordered; index < length; index += 1) {
    hash.update(ordered[index]!)
  }
  return hash.digest('hex')
}
