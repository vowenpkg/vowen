import assert from 'node:assert/strict'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  isPathWithinRoot,
  mapArchiveRecords,
  resolveMemberPath,
  type ArchiveRecord,
} from '../../../../../.vowen/scripts/cache/archive/paths.mts'

function withPlatform(
  t: { after(callback: () => void): void },
  platform: NodeJS.Platform,
): void {
  const original = process.platform
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  })
  t.after(() => {
    Object.defineProperty(process, 'platform', {
      value: original,
      configurable: true,
    })
  })
}

test('isPathWithinRoot checks equality, descendants, and traversal', () => {
  const root = path.resolve('/tmp/workspace/cache')
  assert.equal(isPathWithinRoot(root, root), true)
  assert.equal(isPathWithinRoot(root, path.join(root, 'a', 'b.txt')), true)
  assert.equal(isPathWithinRoot(root, path.dirname(root)), false)
  assert.equal(
    isPathWithinRoot(root, path.resolve('/tmp/workspace/other/file.txt')),
    false,
  )
})

test('resolveMemberPath rejects empty, NUL, and absolute paths', () => {
  const workDir = path.resolve('/tmp/workspace')
  const roots = [path.join(workDir, 'dist')]

  for (const bad of [
    '',
    'a\0b',
    '/etc/passwd',
    '\\Windows\\win.ini',
    'C:foo',
    'C:\\foo',
  ]) {
    assert.throws(
      () => resolveMemberPath(bad, workDir, roots),
      /Unsafe absolute or empty cache archive member path/,
    )
  }

  assert.throws(
    () => resolveMemberPath('/abs', workDir, roots, 'symlink target'),
    /Unsafe absolute or empty cache archive symlink target path/,
  )
})

test('resolveMemberPath picks the most specific matching root and rejects outside paths', () => {
  const workDir = path.resolve('/tmp/workspace')
  const outer = path.join(workDir, 'cache')
  const inner = path.join(workDir, 'cache', 'sub')
  const roots = [outer, inner]

  const exactOuter = resolveMemberPath('cache', workDir, roots)
  assert.equal(exactOuter.destination, outer)
  assert.equal(exactOuter.relative, '')
  assert.equal(exactOuter.root, outer)
  assert.equal(exactOuter.rootIndex, 0)

  const nestedInner = resolveMemberPath('cache\\sub/file.txt', workDir, roots)
  assert.equal(nestedInner.destination, path.join(inner, 'file.txt'))
  assert.equal(nestedInner.relative, 'file.txt')
  assert.equal(nestedInner.root, inner)
  assert.equal(nestedInner.rootIndex, 1)

  assert.throws(
    () => resolveMemberPath('other/file.txt', workDir, roots),
    /Cache archive path is outside the requested paths/,
  )
  assert.throws(
    () => resolveMemberPath('../outside/file.txt', workDir, roots),
    /Cache archive path is outside the requested paths/,
  )
})

test('mapArchiveRecords requires at least one requested path', () => {
  assert.throws(
    () => mapArchiveRecords([], path.resolve('/tmp/workspace'), []),
    /Cache restore requires at least one requested path/,
  )
})

test('mapArchiveRecords maps files, directories, symlinks, and hardlinks', () => {
  const workDir = path.resolve('/tmp/workspace')
  const externalStore = path.resolve('/tmp/external-store')
  const paths = ['dist', '../external-store']

  const records: ArchiveRecord[] = [
    { name: 'dist', type: 'directory', mode: 0o755, size: 0 },
    { name: 'dist/app.js', type: 'file', mode: 0o644, size: 10, blob: 'b0' },
    {
      name: 'dist/link-in-workspace',
      type: 'symlink',
      mode: 0o777,
      size: 0,
      linkPath: './app.js',
    },
    {
      name: 'dist/link-to-external-root',
      type: 'symlink',
      mode: 0o777,
      size: 0,
      linkPath: '../../external-store/pkg.tgz',
    },
    {
      name: 'dist/app-hardlink.js',
      type: 'hardlink',
      mode: 0o644,
      size: 0,
      linkPath: 'dist/app.js',
    },
  ]

  const mapped = mapArchiveRecords(records, workDir, paths)
  assert.equal(mapped.length, 5)
  assert.equal(mapped[2]?.linkDestination, path.join(workDir, 'dist', 'app.js'))
  assert.equal(mapped[3]?.linkDestination, path.join(externalStore, 'pkg.tgz'))
  assert.equal(mapped[4]?.linkDestination, path.join(workDir, 'dist', 'app.js'))
})

test('mapArchiveRecords rejects duplicates, unsafe links, non-dir ancestors, and bad hardlinks', () => {
  const workDir = path.resolve('/tmp/workspace')

  assert.throws(
    () =>
      mapArchiveRecords(
        [
          { name: 'dist/a.txt', type: 'file', mode: 0o644, size: 1 },
          { name: 'dist/a.txt', type: 'file', mode: 0o644, size: 1 },
        ],
        workDir,
        ['dist'],
      ),
    /Duplicate cache archive path/,
  )

  for (const badLink of [undefined, '', '/abs/target', 'C:rel', 'C:\\abs']) {
    assert.throws(
      () =>
        mapArchiveRecords(
          [
            {
              name: 'dist/sym',
              type: 'symlink',
              mode: 0o777,
              size: 0,
              linkPath: badLink,
            },
          ],
          workDir,
          ['dist'],
        ),
      /Unsafe cache symlink target/,
    )
  }

  assert.throws(
    () =>
      mapArchiveRecords(
        [
          {
            name: 'dist/sym',
            type: 'symlink',
            mode: 0o777,
            size: 0,
            linkPath: '../../outside-root/secret',
          },
        ],
        workDir,
        ['dist'],
      ),
    /Cache archive path is outside the requested paths/,
  )

  assert.throws(
    () =>
      mapArchiveRecords(
        [{ name: 'dist/hard', type: 'hardlink', mode: 0o644, size: 0 }],
        workDir,
        ['dist'],
      ),
    /Cache hardlink has no target/,
  )

  assert.throws(
    () =>
      mapArchiveRecords(
        [
          { name: 'dist/file', type: 'file', mode: 0o644, size: 1 },
          { name: 'dist/file/child', type: 'file', mode: 0o644, size: 1 },
        ],
        workDir,
        ['dist'],
      ),
    /Cache archive entry is nested under a non-directory/,
  )

  assert.throws(
    () =>
      mapArchiveRecords(
        [
          { name: 'dist/dir', type: 'directory', mode: 0o755, size: 0 },
          {
            name: 'dist/hard',
            type: 'hardlink',
            mode: 0o644,
            size: 0,
            linkPath: 'dist/dir',
          },
        ],
        workDir,
        ['dist'],
      ),
    /Cache hardlink target is not a regular archive file/,
  )

  assert.throws(
    () =>
      mapArchiveRecords(
        [
          {
            name: 'dist/hard',
            type: 'hardlink',
            mode: 0o644,
            size: 0,
            linkPath: 'dist/missing',
          },
        ],
        workDir,
        ['dist'],
      ),
    /Cache hardlink target is not a regular archive file/,
  )
})

test('mapArchiveRecords normalizes case on win32', t => {
  withPlatform(t, 'win32')
  const workDir = path.resolve('/tmp/workspace')

  const mapped = mapArchiveRecords(
    [
      { name: 'dist/Dir', type: 'directory', mode: 0o755, size: 0 },
      { name: 'dist/Dir/File.txt', type: 'file', mode: 0o644, size: 5 },
      {
        name: 'dist/Dir/Link.txt',
        type: 'hardlink',
        mode: 0o644,
        size: 0,
        linkPath: 'dist/dir/file.txt',
      },
    ],
    workDir,
    ['dist'],
  )
  assert.equal(mapped.length, 3)

  assert.throws(
    () =>
      mapArchiveRecords(
        [
          { name: 'dist/Foo.txt', type: 'file', mode: 0o644, size: 1 },
          { name: 'dist/foo.txt', type: 'file', mode: 0o644, size: 1 },
        ],
        workDir,
        ['dist'],
      ),
    /Duplicate cache archive path/,
  )

  assert.throws(
    () =>
      mapArchiveRecords(
        [
          { name: 'dist/File', type: 'file', mode: 0o644, size: 1 },
          { name: 'dist/file/child', type: 'file', mode: 0o644, size: 1 },
        ],
        workDir,
        ['dist'],
      ),
    /Cache archive entry is nested under a non-directory/,
  )
})
