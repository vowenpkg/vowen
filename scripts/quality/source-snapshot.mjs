import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { sha256 } from '../../catalog/utilities/sha256.mjs'

export function utilitySources(root) {
  function walk(relative) {
    return readdirSync(path.join(root, relative), {
      withFileTypes: true,
    }).flatMap(entry => {
      const file = relative + '/' + entry.name
      if (entry.isDirectory()) {
        return walk(file)
      }
      return entry.isFile() && ['.mjs', '.cjs'].includes(path.extname(file))
        ? [file]
        : []
    })
  }
  return walk('catalog/utilities').toSorted()
}

export function sourceSnapshot(root, files) {
  return Object.fromEntries(
    files
      .toSorted()
      .map(file => [file, sha256(readFileSync(path.join(root, file)))]),
  )
}

export function assertSourceSnapshot(
  root,
  expected,
  files = Object.keys(expected),
) {
  const current = sourceSnapshot(root, files)
  if (
    Object.keys(current).length !== Object.keys(expected).length ||
    Object.entries(current).some(([file, hash]) => expected[file] !== hash)
  ) {
    throw new Error(
      'Coverage source snapshot is stale; rerun the measured suites',
    )
  }
}
