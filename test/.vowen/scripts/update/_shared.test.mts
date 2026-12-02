import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DRY_RUN_FLAG,
  SKIP_DIRS,
  assertKnownFlags,
  findOwnFiles,
  isDryRun,
  isSkippedDir,
  requireSoakDays,
} from '../../../../.vowen/scripts/update/_shared.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-update-shared-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('DRY_RUN_FLAG and SKIP_DIRS expose the expected constants', () => {
  assert.equal(DRY_RUN_FLAG, '--dry-run')
  for (const name of [
    '.git',
    '.pnpm',
    '.venv',
    'build',
    'coverage',
    'deps',
    'external',
    'fixtures',
    'node_modules',
    'target',
    'third_party',
    'upstream',
    'vendor',
  ]) {
    assert.equal(SKIP_DIRS.has(name), true)
  }
})

test('isDryRun returns true only when --dry-run is present', () => {
  assert.equal(isDryRun([]), false)
  assert.equal(isDryRun(['--soak-days', '7']), false)
  assert.equal(isDryRun(['--dry-run=true']), false)
  assert.equal(isDryRun(['--soak-days', '7', '--dry-run']), true)
})

test('assertKnownFlags accepts valid boolean, value, and positional args', () => {
  assert.doesNotThrow(() => {
    assertKnownFlags(['positional', '--dry-run'], {})
  })

  assert.doesNotThrow(() => {
    assertKnownFlags(
      ['target', '--dry-run', '--verbose', '--soak-days', '-1', '--mode=fast'],
      {
        boolean: ['--verbose'],
        value: ['--soak-days', '--mode'],
      },
    )
  })
})

test('assertKnownFlags throws descriptive errors on unrecognized flags or boolean flags with values', () => {
  assert.throws(
    () => {
      assertKnownFlags(['--unknown=1'], {
        boolean: ['--verbose'],
        value: ['--soak-days'],
      })
    },
    error => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /What: unrecognized flag --unknown\./)
      assert.match(
        error.message,
        /Saw: --unknown=1; wanted one of --dry-run, --soak-days, --verbose\./,
      )
      return true
    },
  )

  assert.throws(
    () => {
      assertKnownFlags(['--bogus'], {})
    },
    error => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /What: unrecognized flag --bogus\./)
      return true
    },
  )

  assert.throws(
    () => {
      assertKnownFlags(['--dry-run=true'], {})
    },
    error => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /What: --dry-run takes no value\./)
      assert.match(
        error.message,
        /Saw: --dry-run=true; wanted a bare --dry-run\./,
      )
      return true
    },
  )

  assert.throws(
    () => {
      assertKnownFlags(['--verbose=yes'], { boolean: ['--verbose'] })
    },
    error => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /What: --verbose takes no value\./)
      return true
    },
  )
})

test('isSkippedDir matches SKIP_DIRS and *-bundled / *-vendored suffixes', () => {
  assert.equal(isSkippedDir('node_modules'), true)
  assert.equal(isSkippedDir('fixtures'), true)
  assert.equal(isSkippedDir('foo-bundled'), true)
  assert.equal(isSkippedDir('bar-vendored'), true)
  assert.equal(isSkippedDir('src'), false)
  assert.equal(isSkippedDir('bundled-foo'), false)
  assert.equal(isSkippedDir('vendored-bar'), false)
})

test('findOwnFiles returns sorted normalized files and skips excluded dirs, symlinks, and unreadable entries', t => {
  const missing = path.join(
    os.tmpdir(),
    `vowen-missing-${process.pid}-${Date.now()}`,
  )
  assert.deepEqual(
    findOwnFiles(missing, () => true),
    [],
  )

  const root = createTempDir(t)
  mkdirSync(path.join(root, 'b', 'nested'), { recursive: true })
  mkdirSync(path.join(root, 'a'), { recursive: true })
  mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  mkdirSync(path.join(root, 'lib-bundled'), { recursive: true })
  mkdirSync(path.join(root, 'lib-vendored'), { recursive: true })

  writeFileSync(path.join(root, 'z.mts'), '')
  writeFileSync(path.join(root, 'ignore.txt'), '')
  writeFileSync(path.join(root, 'a', 'first.mts'), '')
  writeFileSync(path.join(root, 'b', 'nested', 'deep.mts'), '')
  writeFileSync(path.join(root, 'node_modules', 'pkg', 'skip.mts'), '')
  writeFileSync(path.join(root, 'lib-bundled', 'skip.mts'), '')
  writeFileSync(path.join(root, 'lib-vendored', 'skip.mts'), '')

  symlinkSync(path.join(root, 'z.mts'), path.join(root, 'link-file.mts'))
  symlinkSync(path.join(root, 'a'), path.join(root, 'link-dir'))

  const unreadableDir = path.join(root, 'unreadable')
  mkdirSync(unreadableDir)
  writeFileSync(path.join(unreadableDir, 'hidden.mts'), '')
  chmodSync(unreadableDir, 0o000)

  const noExecDir = path.join(root, 'no-exec')
  mkdirSync(noExecDir)
  writeFileSync(path.join(noExecDir, 'unstatable.mts'), '')
  chmodSync(noExecDir, 0o444)

  let found: string[]
  try {
    found = findOwnFiles(root, name => name.endsWith('.mts'))
  } finally {
    chmodSync(unreadableDir, 0o755)
    chmodSync(noExecDir, 0o755)
  }
  assert.deepEqual(
    found.map(file => path.relative(root, file).replaceAll('\\', '/')),
    ['a/first.mts', 'b/nested/deep.mts', 'z.mts'],
  )
  for (const file of found) {
    assert.equal(path.isAbsolute(file), true)
    assert.equal(file.includes('\\'), false)
  }
})

test('requireSoakDays parses valid positive integers and rejects missing or invalid values', () => {
  assert.equal(requireSoakDays(['--soak-days', '7'], 'node'), 7)
  assert.equal(requireSoakDays(['--dry-run', '--soak-days=14'], 'cargo'), 14)

  for (const argv of [
    [],
    ['--soak-days'],
    ['--soak-days='],
    ['--soak-days', '0'],
    ['--soak-days=0'],
    ['--soak-days', '-3'],
    ['--soak-days', '1.5'],
    ['--soak-days', 'abc'],
  ]) {
    assert.throws(
      () => requireSoakDays(argv, 'go'),
      error => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /Missing or invalid --soak-days\./)
        assert.match(error.message, /Where: go CLI args/)
        return true
      },
    )
  }
})
