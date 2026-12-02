import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getNodeFs } from '../../../packages/pasta/src/node/fs.mts'
import {
  findGitRoot,
  getCachedRealpath,
  getCwd,
  gitRootCache,
  realpathCache,
  resolveGitRelativePath,
} from '../../../packages/pasta/src/git/repo.mts'
import { safeDelete } from './fixture-cleanup.mts'

let root: string
beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'vowen-git-contract-')),
  )
  gitRootCache.clear()
  realpathCache.clear()
})
afterEach(async () => {
  vi.restoreAllMocks()
  gitRootCache.clear()
  realpathCache.clear()
  await safeDelete(root)
})

it('finds the nearest Git marker and invalidates a cached root when that marker disappears', () => {
  fs.mkdirSync(path.join(root, '.git'))
  const nested = path.join(root, 'nested', 'src')
  fs.mkdirSync(nested, { recursive: true })
  expect(findGitRoot(nested)).toBe(root)
  expect(findGitRoot(nested)).toBe(root)
  fs.rmdirSync(path.join(root, '.git'))
  expect(findGitRoot(nested)).toBe(nested)
  expect(gitRootCache.has(nested)).toBe(false)
})

it('keeps walking after one marker inspection throws', () => {
  fs.mkdirSync(path.join(root, '.git'))
  const nested = path.join(root, 'nested')
  fs.mkdirSync(nested)
  const builtin = getNodeFs()
  const exists = builtin.existsSync
  vi.spyOn(builtin, 'existsSync').mockImplementation(filename => {
    if (filename === path.join(nested, '.git')) {
      throw new Error('directory changed permissions')
    }
    return exists(filename)
  })
  expect(findGitRoot(nested)).toBe(root)
})

it('uses cached realpaths while their targets exist and resolves a replacement symlink after deletion', () => {
  const first = path.join(root, 'first')
  const second = path.join(root, 'second')
  const alias = path.join(root, 'alias')
  fs.mkdirSync(first)
  fs.mkdirSync(second)
  fs.symlinkSync(first, alias)
  expect(getCachedRealpath(alias)).toBe(first)
  expect(getCachedRealpath(alias)).toBe(first)
  fs.rmdirSync(first)
  fs.unlinkSync(alias)
  fs.symlinkSync(second, alias)
  expect(getCachedRealpath(alias)).toBe(second)
  expect(realpathCache.get(alias)).toBe(second)
})

it.each(['ENOENT', 'ENOTDIR'])(
  'propagates an expected-path resolution failure %s by identity',
  code => {
    const failure = Object.assign(new Error(code), { code })
    vi.spyOn(getNodeFs(), 'realpathSync').mockImplementation(() => {
      throw failure
    })
    try {
      getCachedRealpath(root)
      throw new Error('resolution should fail')
    } catch (error) {
      expect(error).toBe(failure)
    }
    expect(realpathCache.has(root)).toBe(false)
  },
)

it('falls back to an existing input directory when realpath access is restricted', () => {
  const failure = Object.assign(new Error('access denied'), { code: 'EACCES' })
  const resolve = vi
    .spyOn(getNodeFs(), 'realpathSync')
    .mockImplementation(() => {
      throw failure
    })
  expect(getCachedRealpath(root)).toBe(root)
  expect(getCachedRealpath(root)).toBe(root)
  expect(resolve).toHaveBeenCalledTimes(1)
})

it('resolves Git-relative paths against an explicit cwd or the real current directory', () => {
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(
    path.join(root, 'src', 'module.mts'),
    'export const value = 1\n',
  )
  expect(resolveGitRelativePath('src/module.mts', { cwd: root })).toBe(
    'src/module.mts',
  )
  expect(getCwd()).toBe(fs.realpathSync(process.cwd()))
  expect(resolveGitRelativePath('packages/pasta/src/git/repo.mts')).toBe(
    'packages/pasta/src/git/repo.mts',
  )
})
