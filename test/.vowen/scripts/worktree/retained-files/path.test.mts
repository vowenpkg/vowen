import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  readRetainedDirectoryIdentity,
  retainedDirectoryIdentityMatches,
  retainedFileIdentityMatches,
  validateRetainedPaths,
  verifyRetainedPathComponents,
} from '../../../../../.vowen/scripts/worktree/retained-files/path.mts'
import type { RetainedFileIdentity } from '../../../../../.vowen/scripts/worktree/retained-files/path.mts'

function createTempDir(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-retained-path-')),
  )
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

test('validateRetainedPaths accepts unique normalized relative paths', () => {
  assert.equal(validateRetainedPaths([]), undefined)
  assert.equal(
    validateRetainedPaths(['file.txt', 'nested/dir/other.mjs', '.hidden']),
    undefined,
  )
})

test('validateRetainedPaths rejects invalid and duplicate paths', () => {
  const invalidPaths = [
    '',
    'a\\b',
    'a\0b',
    '/abs/path',
    'glob*name',
    'glob?name',
    'glob[0]',
    ':colon',
    'C:drive',
    'C:/drive',
    '.',
    '..',
    'a/./b',
    'a/../b',
    'a//b',
    'a/',
  ]
  for (const invalidPath of invalidPaths) {
    assert.equal(
      validateRetainedPaths([invalidPath]),
      `invalid retained-file path: ${invalidPath}`,
    )
  }

  assert.equal(
    validateRetainedPaths(['a/b.txt', 'a/b.txt']),
    'duplicate retained-file path: a/b.txt',
  )
})

test('retainedFileIdentityMatches compares all identity fields', () => {
  const base: RetainedFileIdentity = {
    device: 1n,
    inode: 2n,
    mode: 0o644,
    modified: 100n,
    size: 10n,
  }
  assert.equal(retainedFileIdentityMatches(base, { ...base }), true)
  assert.equal(
    retainedFileIdentityMatches(base, { ...base, device: 9n }),
    false,
  )
  assert.equal(retainedFileIdentityMatches(base, { ...base, inode: 9n }), false)
  assert.equal(
    retainedFileIdentityMatches(base, { ...base, mode: 0o755 }),
    false,
  )
  assert.equal(retainedFileIdentityMatches(base, { ...base, size: 99n }), false)
  assert.equal(
    retainedFileIdentityMatches(base, { ...base, modified: 999n }),
    false,
  )
})

test('retainedDirectoryIdentityMatches compares device, inode, and mode', () => {
  const base: RetainedFileIdentity = {
    device: 1n,
    inode: 2n,
    mode: 0o755,
    modified: 100n,
    size: 10n,
  }
  assert.equal(
    retainedDirectoryIdentityMatches(base, {
      ...base,
      modified: 999n,
      size: 999n,
    }),
    true,
  )
  assert.equal(
    retainedDirectoryIdentityMatches(base, { ...base, device: 2n }),
    false,
  )
  assert.equal(
    retainedDirectoryIdentityMatches(base, { ...base, inode: 3n }),
    false,
  )
  assert.equal(
    retainedDirectoryIdentityMatches(base, { ...base, mode: 0o700 }),
    false,
  )
})

test('readRetainedDirectoryIdentity handles valid, missing, non-dir, symlink, and special-mode dirs', async t => {
  const root = createTempDir(t)
  const subDir = path.join(root, 'sub')
  const filePath = path.join(root, 'file.txt')
  const linkPath = path.join(root, 'link-sub')
  const stickyDir = path.join(root, 'sticky')
  mkdirSync(subDir)
  mkdirSync(stickyDir)
  chmodSync(stickyDir, 0o1755)
  writeFileSync(filePath, 'hello')
  symlinkSync(subDir, linkPath)

  const dirIdentity = await readRetainedDirectoryIdentity(subDir)
  assert.ok(dirIdentity)
  assert.equal(dirIdentity.mode, 0o755)

  assert.equal(
    await readRetainedDirectoryIdentity(path.join(root, 'missing')),
    undefined,
  )
  assert.equal(await readRetainedDirectoryIdentity(filePath), undefined)
  assert.equal(await readRetainedDirectoryIdentity(linkPath), undefined)
  assert.equal(await readRetainedDirectoryIdentity(stickyDir), undefined)
})

test('verifyRetainedPathComponents verifies files and detects missing or unsafe components', async t => {
  const root = createTempDir(t)
  const nestedDir = path.join(root, 'a', 'b')
  mkdirSync(nestedDir, { recursive: true })
  const nestedFile = path.join(nestedDir, 'c.txt')
  writeFileSync(nestedFile, 'content')

  const identity = await verifyRetainedPathComponents(root, 'a/b/c.txt')
  assert.ok(identity && identity !== 'missing')
  assert.equal(identity.size, 7n)

  assert.equal(
    await verifyRetainedPathComponents(root, 'a/b/missing.txt'),
    'missing',
  )
  assert.equal(
    await verifyRetainedPathComponents(root, 'no-such-dir/c.txt'),
    'missing',
  )

  // Path normalization mismatch / escaping.
  assert.equal(await verifyRetainedPathComponents(root, '.'), undefined)
  assert.equal(
    await verifyRetainedPathComponents(root, '/etc/passwd'),
    undefined,
  )

  // Invalid candidate root.
  assert.equal(
    await verifyRetainedPathComponents(
      path.join(root, 'missing-root'),
      'a.txt',
    ),
    undefined,
  )

  // Intermediate component is a regular file or symlink.
  const fileAsDir = path.join(root, 'not-dir')
  writeFileSync(fileAsDir, 'x')
  assert.equal(
    await verifyRetainedPathComponents(root, 'not-dir/file.txt'),
    undefined,
  )
  const symlinkDir = path.join(root, 'sym-dir')
  symlinkSync(nestedDir, symlinkDir)
  assert.equal(
    await verifyRetainedPathComponents(root, 'sym-dir/c.txt'),
    undefined,
  )

  // Target is directory, symlink, dangling symlink, or has sticky bit.
  assert.equal(await verifyRetainedPathComponents(root, 'a/b'), undefined)
  const symlinkFile = path.join(root, 'sym-file.txt')
  symlinkSync(nestedFile, symlinkFile)
  assert.equal(
    await verifyRetainedPathComponents(root, 'sym-file.txt'),
    undefined,
  )
  const danglingLink = path.join(root, 'dangling.txt')
  symlinkSync(path.join(root, 'does-not-exist'), danglingLink)
  assert.equal(
    await verifyRetainedPathComponents(root, 'dangling.txt'),
    undefined,
  )
  const stickyFile = path.join(root, 'sticky.txt')
  writeFileSync(stickyFile, 'sticky')
  chmodSync(stickyFile, 0o1644)
  assert.equal(
    await verifyRetainedPathComponents(root, 'sticky.txt'),
    undefined,
  )
})

test('verifyRetainedPathComponents returns undefined on non-ENOENT lstat errors', async t => {
  const root = createTempDir(t)
  const nestedDir = path.join(root, 'dir')
  mkdirSync(nestedDir)
  const targetFile = path.join(nestedDir, 'file.txt')
  writeFileSync(targetFile, 'data')

  const realLstat = fs.lstat.bind(fs)

  await t.test(
    'intermediate directory lstat error other than ENOENT',
    async t2 => {
      t2.mock.method(
        fs,
        'lstat',
        async (
          target: Parameters<typeof fs.lstat>[0],
          options?: Parameters<typeof fs.lstat>[1],
        ) => {
          if (String(target) === nestedDir) {
            const err = new Error('EACCES') as NodeJS.ErrnoException
            err.code = 'EACCES'
            throw err
          }
          return realLstat(target, options as never)
        },
      )
      assert.equal(
        await verifyRetainedPathComponents(root, 'dir/file.txt'),
        undefined,
      )
    },
  )

  await t.test('target file lstat error other than ENOENT', async t2 => {
    t2.mock.method(
      fs,
      'lstat',
      async (
        target: Parameters<typeof fs.lstat>[0],
        options?: Parameters<typeof fs.lstat>[1],
      ) => {
        if (String(target) === targetFile) {
          const err = new Error('EIO') as NodeJS.ErrnoException
          err.code = 'EIO'
          throw err
        }
        return realLstat(target, options as never)
      },
    )
    assert.equal(
      await verifyRetainedPathComponents(root, 'dir/file.txt'),
      undefined,
    )
  })
})
