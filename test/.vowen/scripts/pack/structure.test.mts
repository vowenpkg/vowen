import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  PackedManifest,
  PackListingEntry,
} from '../../../../.vowen/scripts/pack/inspect.mts'
import {
  classifyPackStructure,
  describePackEntryType,
  findNonExecutablePackBins,
  findPackBinTargets,
  formatNonExecutablePackBinReport,
  formatPackStructureReport,
  packModeIsExecutable,
} from '../../../../.vowen/scripts/pack/structure.mts'

function makeEntry(mode: string, entryPath: string): PackListingEntry {
  return {
    mode,
    path: entryPath,
    rawPath: `package/${entryPath}`,
  }
}

test('describePackEntryType maps every special tar mode prefix and unknown fallback', () => {
  assert.equal(describePackEntryType('brw-r--r--'), 'block device')
  assert.equal(describePackEntryType('crw-r--r--'), 'character device')
  assert.equal(describePackEntryType('hrw-r--r--'), 'hard link')
  assert.equal(describePackEntryType('lrwxr-xr-x'), 'symbolic link')
  assert.equal(describePackEntryType('prw-r--r--'), 'FIFO (named pipe)')
  assert.equal(describePackEntryType('srwxr-xr-x'), 'socket')
  assert.equal(describePackEntryType('?rw-r--r--'), 'unknown entry type "?"')
  assert.equal(describePackEntryType(''), 'unknown entry type ""')
})

test('classifyPackStructure accepts clean regular files and directories', () => {
  const findings = classifyPackStructure([
    makeEntry('drwxr-xr-x', 'lib'),
    makeEntry('-rw-r--r--', 'package.json'),
    makeEntry('-rwxr-xr-x', 'lib/cli.js'),
    makeEntry('-rw-r--r--', 'lib/foo..bar/index.js'),
  ])

  assert.deepEqual(findings, [])
})

test('classifyPackStructure flags non-regular entries, duplicates, traversal, and backslashes', () => {
  const findings = classifyPackStructure([
    makeEntry('lrwxr-xr-x', 'lib/link.js'),
    makeEntry('hrw-r--r--', 'lib/hard.js'),
    makeEntry('-rw-r--r--', 'lib/dup.js'),
    makeEntry('-rw-r--r--', 'lib/dup.js'),
    makeEntry('-rw-r--r--', 'lib/../../escape.js'),
    makeEntry('-rw-r--r--', '..'),
    makeEntry('-rw-r--r--', 'lib\\win.js'),
    makeEntry('prw-r--r--', 'lib\\..\\dup.js'),
    makeEntry('prw-r--r--', 'lib\\..\\dup.js'),
  ])

  assert.deepEqual(
    findings.map(f => ({ kind: f.kind, path: f.path })),
    [
      { kind: 'non-regular-entry', path: 'lib/link.js' },
      { kind: 'non-regular-entry', path: 'lib/hard.js' },
      { kind: 'duplicate-path', path: 'lib/dup.js' },
      { kind: 'path-traversal', path: 'lib/../../escape.js' },
      { kind: 'path-traversal', path: '..' },
      { kind: 'backslash-path', path: 'lib\\win.js' },
      { kind: 'non-regular-entry', path: 'lib\\..\\dup.js' },
      { kind: 'backslash-path', path: 'lib\\..\\dup.js' },
      { kind: 'non-regular-entry', path: 'lib\\..\\dup.js' },
      { kind: 'duplicate-path', path: 'lib\\..\\dup.js' },
      { kind: 'backslash-path', path: 'lib\\..\\dup.js' },
    ],
  )
  assert.match(
    findings[0]!.detail,
    /mode "lrwxr-xr-x" — a symbolic link, not a regular file or directory/,
  )
  assert.match(findings[2]!.detail, /listed more than once/)
  assert.match(findings[3]!.detail, /carries a "\.\." path segment/)
  assert.match(findings[5]!.detail, /carries a backslash/)
})

test('findPackBinTargets resolves string bin, map bin, and directories.bin with normalization and dedup', () => {
  assert.deepEqual(findPackBinTargets(undefined, ['bin/a.js']), [])
  assert.deepEqual(findPackBinTargets({}, ['bin/a.js']), [])
  assert.deepEqual(
    findPackBinTargets({ bin: null } as unknown as PackedManifest, [
      'bin/a.js',
    ]),
    [],
  )
  assert.deepEqual(findPackBinTargets({ bin: '' }, ['bin/a.js']), [])

  assert.deepEqual(
    findPackBinTargets({ bin: './bin/cli.js' }, [
      './bin//cli.js',
      'lib/index.js',
    ]),
    ['bin/cli.js'],
  )

  assert.deepEqual(
    findPackBinTargets(
      {
        bin: {
          alpha: './bin/z.js',
          beta: 'bin/a.js',
          duplicate: 'bin/a.js',
          empty: '',
          invalid: 42,
          missing: 'bin/missing.js',
        },
        directories: {
          bin: './scripts/bin///',
        },
      },
      [
        'bin/a.js',
        'bin/z.js',
        'scripts/bin/one.mjs',
        'scripts/bin/nested/two.mjs',
        'scripts/other/three.mjs',
      ],
    ),
    [
      'bin/a.js',
      'bin/z.js',
      'scripts/bin/nested/two.mjs',
      'scripts/bin/one.mjs',
    ],
  )

  assert.deepEqual(
    findPackBinTargets(
      {
        directories: {
          bin: '',
        },
      },
      ['bin/a.js'],
    ),
    [],
  )
  assert.deepEqual(
    findPackBinTargets(
      {
        directories: {
          bin: 123,
        },
      },
      ['bin/a.js'],
    ),
    [],
  )
})

test('packModeIsExecutable requires user, group, and other x bits without s/t', () => {
  assert.equal(packModeIsExecutable('-rwxr-xr-x'), true)
  assert.equal(packModeIsExecutable('-rwxrwxrwx'), true)
  assert.equal(packModeIsExecutable('-rw-r--r--'), false)
  assert.equal(packModeIsExecutable('-rwxr--r--'), false)
  assert.equal(packModeIsExecutable('-rwxr-xr--'), false)
  assert.equal(packModeIsExecutable('-rwsr-xr-x'), false)
  assert.equal(packModeIsExecutable('-rwxr-sr-x'), false)
  assert.equal(packModeIsExecutable('-rwxr-xr-t'), false)
  assert.equal(packModeIsExecutable('-rwx'), false)
})

test('findNonExecutablePackBins returns only declared bin targets lacking execute bits', () => {
  const listing: PackListingEntry[] = [
    makeEntry('-rw-r--r--', 'package.json'),
    makeEntry('-rwxr-xr-x', 'bin/good.js'),
    makeEntry('-rw-r--r--', 'bin/bad.js'),
    makeEntry('-rwxr--r--', 'bin/partial.js'),
  ]

  assert.deepEqual(
    findNonExecutablePackBins(listing, [
      'bin/good.js',
      'bin/bad.js',
      'bin/partial.js',
    ]).map(b => ({ mode: b.mode, path: b.path })),
    [
      { mode: '-rw-r--r--', path: 'bin/bad.js' },
      { mode: '-rwxr--r--', path: 'bin/partial.js' },
    ],
  )
})

test('formatPackStructureReport formats singular and plural findings', () => {
  const single = formatPackStructureReport('@vowen/example', [
    {
      detail:
        'mode "lrwxr-xr-x" — a symbolic link, not a regular file or directory',
      kind: 'non-regular-entry',
      path: 'lib/link.js',
    },
  ])
  assert.match(single, /@vowen\/example tarball has 1 structural defect —/)
  assert.match(single, / {2}lib\/link\.js\n {4}saw: mode "lrwxr-xr-x"/)
  assert.match(single, /wanted: every entry a regular file or directory/)
  assert.match(single, /Fix: remove the offending path/)

  const plural = formatPackStructureReport('@vowen/example', [
    {
      detail: 'listed more than once',
      kind: 'duplicate-path',
      path: 'a.js',
    },
    {
      detail: 'carries a backslash',
      kind: 'backslash-path',
      path: 'b\\c.js',
    },
  ])
  assert.match(plural, /@vowen\/example tarball has 2 structural defects —/)
  assert.match(plural, / {2}a\.js\n {4}saw: listed more than once/)
  assert.match(plural, / {2}b\\c\.js\n {4}saw: carries a backslash/)
})

test('formatNonExecutablePackBinReport formats singular and plural non-executable bins', () => {
  const single = formatNonExecutablePackBinReport('@vowen/cli', [
    { mode: '-rw-r--r--', path: 'bin/cli.js' },
  ])
  assert.match(single, /@vowen\/cli tarball ships 1 declared bin without/)
  assert.match(single, / {2}bin\/cli\.js\n {4}saw mode: -rw-r--r--/)
  assert.match(
    single,
    /wanted: mode with the user, group, and other execute bits/,
  )
  assert.match(single, /Fix: `chmod \+x <bin>`/)

  const plural = formatNonExecutablePackBinReport('@vowen/cli', [
    { mode: '-rw-r--r--', path: 'bin/one.js' },
    { mode: '-rwxr--r--', path: 'bin/two.js' },
  ])
  assert.match(plural, /@vowen\/cli tarball ships 2 declared bins without/)
  assert.match(plural, / {2}bin\/one\.js\n {4}saw mode: -rw-r--r--/)
  assert.match(plural, / {2}bin\/two\.js\n {4}saw mode: -rwxr--r--/)
})
