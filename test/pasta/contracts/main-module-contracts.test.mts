import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { isMainModule } from '../../../packages/pasta/src/cli/is-main-module.mts'
import { safeDelete } from './fixture-cleanup.mts'
let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vowen-main-module-'))
})
afterEach(async () => {
  await safeDelete(root)
})

it('compares the real module path with an explicit entry path, including symlink aliases', () => {
  const main = path.join(root, 'main.mjs')
  const other = path.join(root, 'other.mjs')
  const alias = path.join(root, 'alias.mjs')
  fs.writeFileSync(main, 'export const value = 1\n')
  fs.writeFileSync(other, 'export const value = 2\n')
  fs.symlinkSync(main, alias)
  expect(isMainModule(pathToFileURL(main).href, main)).toBe(true)
  expect(isMainModule(pathToFileURL(main).href, alias)).toBe(true)
  expect(isMainModule(pathToFileURL(main).href, other)).toBe(false)
  expect(isMainModule('not a file URL', main)).toBe(false)
  expect(
    isMainModule(pathToFileURL(main).href, path.join(root, 'missing.mjs')),
  ).toBe(false)
  expect(isMainModule(pathToFileURL(main).href, '')).toBe(false)
})

it('uses the process entry argument by default and falls through when it is absent', () => {
  expect(isMainModule(pathToFileURL(process.argv[1]).href)).toBe(true)
  const saved = process.argv
  let result
  try {
    process.argv = [process.execPath]
    result = isMainModule(import.meta.url)
  } finally {
    process.argv = saved
  }
  expect(result).toBe(false)
})
