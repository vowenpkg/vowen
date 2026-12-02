import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  areAllPathsInAllowedDirs,
  clearDefaultAllowedDirectories,
  getDefaultAllowedDirectories,
} from '../../../packages/pasta/src/fs/shared.mts'
import {
  resetPaths,
  setPath,
} from '../../../packages/pasta/src/paths/rewire.mts'
import { safeDelete } from './fixture-cleanup.mts'
import {
  invalidatePathCache,
  registerInvalidationCallback,
} from '../../../packages/pasta/src/fs/allowed-dirs-cache.mts'

let root: string
let temporary: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vowen-allowed-roots-'))
  temporary = path.join(root, 'temporary')
  fs.mkdirSync(temporary)
  setPath('tmpdir', temporary)
  setPath('socket-user-dir', path.join(root, 'user'))
  setPath('socket-cacache-dir', path.join(root, 'cache'))
  clearDefaultAllowedDirectories()
})
afterEach(async () => {
  resetPaths()
  clearDefaultAllowedDirectories()
  await safeDelete(root)
})

it('accepts the selected root and its descendants while rejecting empty inputs and sibling prefixes', () => {
  expect(areAllPathsInAllowedDirs([])).toBe(false)
  expect(areAllPathsInAllowedDirs([temporary])).toBe(true)
  expect(
    areAllPathsInAllowedDirs([path.join(temporary, 'nested', 'file')]),
  ).toBe(true)
  expect(areAllPathsInAllowedDirs([temporary + '-neighbor/file'])).toBe(false)
  expect(areAllPathsInAllowedDirs([path.join(root, 'outside')])).toBe(false)
})

it('applies additional roots to a single call and returns copies of its cached roots', () => {
  const outside = path.join(root, 'extra')
  const roots = getDefaultAllowedDirectories()
  expect(roots).toContain(path.resolve(temporary))
  roots.push(outside)
  expect(getDefaultAllowedDirectories()).not.toContain(outside)
  expect(
    areAllPathsInAllowedDirs(
      [path.join(outside, 'file')],
      ['', undefined, outside],
    ),
  ).toBe(true)
  expect(areAllPathsInAllowedDirs([path.join(outside, 'file')])).toBe(false)
})

it('rehydrates the roots after explicit invalidation', () => {
  const changed = path.join(root, 'changed')
  expect(getDefaultAllowedDirectories()).toContain(path.resolve(temporary))
  setPath('tmpdir', changed)
  clearDefaultAllowedDirectories()
  expect(getDefaultAllowedDirectories()).toContain(changed)
  expect(areAllPathsInAllowedDirs([path.join(changed, 'file')])).toBe(true)
})

it('flushes cached roots through the registered path-override callback', () => {
  registerInvalidationCallback()
  expect(getDefaultAllowedDirectories()).toContain(temporary)
  const changed = path.join(root, 'callback-root')
  setPath('tmpdir', changed)
  expect(getDefaultAllowedDirectories()).toContain(changed)
  expect(getDefaultAllowedDirectories()).not.toContain(temporary)
  invalidatePathCache()
  expect(getDefaultAllowedDirectories()).toContain(changed)
})
