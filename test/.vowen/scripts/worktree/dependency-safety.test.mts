import assert from 'node:assert/strict'
import {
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
  inspectWorktreeDependencies,
  WORKTREE_DEPENDENCY_INSPECTION_LIMIT,
} from '../../../../.vowen/scripts/worktree/dependency-safety.mts'
import type { WorktreeSafetyConfig } from '../../../../.vowen/scripts/worktree/safety.mts'

function createTempDir(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-dep-safety-')),
  )
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function makeConfig(
  overrides: Partial<WorktreeSafetyConfig> & {
    candidatePath: string
    retainedPaths: readonly string[]
  },
): WorktreeSafetyConfig {
  return {
    deadline: Date.now() + 60_000,
    now: Date.now(),
    run: async () => ({ code: 0, stderr: '', stdout: '' }),
    ...overrides,
  }
}

function withSetLimitSentinel(sentinel: string, fn: () => Promise<void>) {
  const OriginalSet = globalThis.Set
  class LimitSet<T> extends OriginalSet<T> {
    override get size(): number {
      return this.has(sentinel as unknown as T)
        ? WORKTREE_DEPENDENCY_INSPECTION_LIMIT
        : super.size
    }
  }
  globalThis.Set = LimitSet as typeof Set
  return fn().finally(() => {
    globalThis.Set = OriginalSet
  })
}

test('WORKTREE_DEPENDENCY_INSPECTION_LIMIT is exported as 400_000', () => {
  assert.equal(WORKTREE_DEPENDENCY_INSPECTION_LIMIT, 400_000)
})

test('returns undefined when retained paths are empty, match candidate, or have no links', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  const retained = path.join(dir, 'retained')
  const pkgRoot = path.join(retained, 'packages', 'app')
  mkdirSync(path.join(candidate, 'node_modules'), { recursive: true })
  mkdirSync(path.join(retained, 'node_modules', 'dep-a'), { recursive: true })
  mkdirSync(path.join(retained, 'node_modules', '@scope', 'pkg'), {
    recursive: true,
  })
  mkdirSync(
    path.join(
      retained,
      'node_modules',
      '.pnpm',
      'dep-a@1.0.0',
      'node_modules',
      'dep-a',
    ),
    { recursive: true },
  )
  mkdirSync(path.join(retained, 'node_modules', '.pnpm', 'node_modules'), {
    recursive: true,
  })
  mkdirSync(path.join(pkgRoot, 'node_modules', 'nested'), { recursive: true })
  writeFileSync(path.join(retained, 'node_modules', 'plain-file'), 'x')
  writeFileSync(path.join(retained, 'node_modules', '.pnpm', 'plain-file'), 'x')

  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({ candidatePath: candidate, retainedPaths: [] }),
    ),
    undefined,
  )

  const result = await inspectWorktreeDependencies(
    makeConfig({
      candidatePath: candidate,
      retainedPaths: [candidate, path.join(dir, 'nonexistent-wt'), retained],
      run: async args => {
        if (args[0] === 'ls-files') {
          return {
            code: 0,
            stderr: '',
            stdout: 'package.json\0packages/app/package.json\0',
          }
        }
        return { code: 1, stderr: '', stdout: '' }
      },
    }),
  )
  assert.equal(result, undefined)
})

test('detects dependency-linked when symlink in node_modules or subdirectory points into candidate', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  const candPkg = path.join(candidate, 'packages', 'lib')
  const retained = path.join(dir, 'retained')
  const retainedNm = path.join(retained, 'node_modules')
  mkdirSync(candPkg, { recursive: true })
  mkdirSync(retainedNm, { recursive: true })

  // Direct symlink to candidate package
  symlinkSync(candPkg, path.join(retainedNm, 'my-lib'))

  const direct = await inspectWorktreeDependencies(
    makeConfig({ candidatePath: candidate, retainedPaths: [retained] }),
  )
  assert.equal(direct, 'dependency-linked')

  // Nested symlink through a real package directory's node_modules and cached destination
  const retained2 = path.join(dir, 'retained-2')
  const nestedNm = path.join(
    retained2,
    'node_modules',
    'wrapper',
    'node_modules',
  )
  const outsideTarget = path.join(dir, 'outside-target')
  mkdirSync(nestedNm, { recursive: true })
  mkdirSync(path.join(outsideTarget, 'node_modules'), { recursive: true })
  symlinkSync(outsideTarget, path.join(retained2, 'node_modules', 'ext-1'))
  symlinkSync(outsideTarget, path.join(retained2, 'node_modules', 'ext-2'))
  symlinkSync(candidate, path.join(nestedNm, 'linked-cand'))

  const nested = await inspectWorktreeDependencies(
    makeConfig({ candidatePath: candidate, retainedPaths: [retained2] }),
  )
  assert.equal(nested, 'dependency-linked')

  // Symlinked node_modules root itself pointing inside candidate
  const retained3 = path.join(dir, 'retained-3')
  mkdirSync(retained3, { recursive: true })
  symlinkSync(candPkg, path.join(retained3, 'node_modules'))

  const rootSymlink = await inspectWorktreeDependencies(
    makeConfig({ candidatePath: candidate, retainedPaths: [retained3] }),
  )
  assert.equal(rootSymlink, 'dependency-linked')

  // Retained path is nested inside candidatePath -> directory itself is inside candidatePath
  const nestedRetained = path.join(candidate, 'sub-retained')
  mkdirSync(path.join(nestedRetained, 'node_modules'), { recursive: true })
  const insideCandidate = await inspectWorktreeDependencies(
    makeConfig({
      candidatePath: candidate,
      retainedPaths: [nestedRetained],
    }),
  )
  assert.equal(insideCandidate, 'dependency-linked')
})

test('handles retained root states: regular file, missing parent, non-ENOENT lstat, and concurrent creation', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  mkdirSync(candidate, { recursive: true })

  // Retained path is a regular file -> unverified
  const fileRetained = path.join(dir, 'file-retained')
  writeFileSync(fileRetained, 'not a dir')
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({ candidatePath: candidate, retainedPaths: [fileRetained] }),
    ),
    'unverified',
  )

  // Missing parent directory -> realpath fails -> unverified
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [path.join(dir, 'no-such-parent', 'child')],
      }),
    ),
    'unverified',
  )

  // Non-ENOENT error from lstat
  const lstatMock = t.mock.method(fs, 'lstat', async () => {
    throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
  })
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [path.join(dir, 'eacces-retained')],
      }),
    ),
    'unverified',
  )
  lstatMock.mock.restore()

  // Absent root becomes present during inspection -> unverified
  const racingRetained = path.join(dir, 'racing-retained')
  let calls = 0
  const origLstat = fs.lstat.bind(fs)
  t.mock.method(fs, 'lstat', async (target: Parameters<typeof fs.lstat>[0]) => {
    if (String(target) === racingRetained) {
      calls += 1
      if (calls === 1) {
        throw Object.assign(new Error('not found'), { code: 'ENOENT' })
      }
      return {
        dev: 1,
        ino: 100,
        isDirectory: () => true,
        isSymbolicLink: () => false,
      } as Awaited<ReturnType<typeof fs.lstat>>
    }
    return origLstat(target)
  })
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({ candidatePath: candidate, retainedPaths: [racingRetained] }),
    ),
    'unverified',
  )
})

test('falls back to filesystem dependency root discovery when git ls-files fails', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  const retained = path.join(dir, 'retained')
  const outsideDir = path.join(dir, 'outside-dir')
  const outsideFile = path.join(dir, 'outside-file')
  mkdirSync(candidate, { recursive: true })
  mkdirSync(path.join(retained, 'apps', 'web', 'node_modules', 'pkg'), {
    recursive: true,
  })
  mkdirSync(path.join(outsideDir, 'node_modules'), { recursive: true })
  writeFileSync(path.join(retained, 'README.md'), 'hi')
  writeFileSync(outsideFile, 'file')
  symlinkSync(outsideDir, path.join(retained, 'link-dir'))
  symlinkSync(outsideDir, path.join(retained, 'link-dir-dup'))
  symlinkSync(outsideFile, path.join(retained, 'link-file'))
  symlinkSync(
    path.join(candidate, 'nm-target'),
    path.join(retained, 'apps', 'link-to-cand'),
  )
  symlinkSync(
    path.join(outsideDir, 'node_modules'),
    path.join(retained, 'apps', 'node_modules'),
  )

  const failRun = async () => ({ code: 1, stderr: 'git error', stdout: '' })

  // Linked to candidate inside filesystem fallback
  mkdirSync(path.join(candidate, 'nm-target'), { recursive: true })
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
        run: failRun,
      }),
    ),
    'dependency-linked',
  )

  // Clean filesystem fallback (no link into candidate)
  rmSync(path.join(retained, 'apps', 'link-to-cand'))
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
        run: failRun,
      }),
    ),
    undefined,
  )
})

test('handles filesystem discovery error branches (lstat, readlink, readdir, unknown leaf, duplicate dir identity)', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  const retained = path.join(dir, 'retained')
  mkdirSync(candidate, { recursive: true })
  mkdirSync(retained, { recursive: true })
  const failRun = async () => ({ code: 1, stderr: '', stdout: '' })

  // readlink failure on symlink in filesystem discovery
  const brokenLink = path.join(retained, 'broken-link')
  symlinkSync(path.join(dir, 'missing-target'), brokenLink)
  const origReadlink = fs.readlink.bind(fs)
  const readlinkMock = t.mock.method(
    fs,
    'readlink',
    async (target: Parameters<typeof fs.readlink>[0]) => {
      if (String(target) === brokenLink) {
        throw new Error('readlink failed')
      }
      return origReadlink(target)
    },
  )
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
        run: failRun,
      }),
    ),
    'unverified',
  )
  readlinkMock.mock.restore()
  rmSync(brokenLink)

  // readdir failure in filesystem discovery
  const origReaddir = fs.readdir.bind(fs)
  const readdirMock = t.mock.method(
    fs,
    'readdir',
    async (
      target: Parameters<typeof fs.readdir>[0],
      options?: Parameters<typeof fs.readdir>[1],
    ) => {
      if (String(target) === retained) {
        throw new Error('readdir failed')
      }
      return origReaddir(target, options as never)
    },
  )
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
        run: failRun,
      }),
    ),
    'unverified',
  )
  readdirMock.mock.restore()

  // Unknown filesystem leaf (not file/block/char/FIFO/isVowen) -> unverified
  const leafMock = t.mock.method(fs, 'readdir', async () => [
    {
      isBlockDevice: () => false,
      isCharacterDevice: () => false,
      isDirectory: () => false,
      isFIFO: () => false,
      isFile: () => false,
      isSymbolicLink: () => false,
      isVowen: () => false,
      name: 'mystery',
    },
  ])
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
        run: failRun,
      }),
    ),
    'unverified',
  )
  leafMock.mock.restore()

  // Known filesystem leaf via isVowen() -> passes
  const vowenLeafMock = t.mock.method(fs, 'readdir', async () => [
    {
      isBlockDevice: () => false,
      isCharacterDevice: () => false,
      isDirectory: () => false,
      isFIFO: () => false,
      isFile: () => false,
      isSymbolicLink: () => false,
      isVowen: () => true,
      name: 'vowen-sock',
    },
  ])
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
        run: failRun,
      }),
    ),
    undefined,
  )
  vowenLeafMock.mock.restore()

  // lstat fails on queued child directory in filesystem discovery
  const sub = path.join(retained, 'sub')
  mkdirSync(sub, { recursive: true })
  const origLstat = fs.lstat.bind(fs)
  const lstatChildMock = t.mock.method(
    fs,
    'lstat',
    async (target: Parameters<typeof fs.lstat>[0]) => {
      if (String(target) === sub) {
        throw new Error('lstat failed')
      }
      return origLstat(target)
    },
  )
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
        run: failRun,
      }),
    ),
    'unverified',
  )
  lstatChildMock.mock.restore()

  // Duplicate directory inode encountered across discoveryDirectories (same dev/ino)
  const sub2 = path.join(retained, 'sub2')
  mkdirSync(sub2, { recursive: true })
  const dupInodeMock = t.mock.method(
    fs,
    'lstat',
    async (target: Parameters<typeof fs.lstat>[0]) => {
      if (String(target) === sub || String(target) === sub2) {
        return {
          dev: 42,
          ino: 4242,
          isDirectory: () => true,
          isSymbolicLink: () => false,
        } as Awaited<ReturnType<typeof fs.lstat>>
      }
      return origLstat(target)
    },
  )
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
        run: failRun,
      }),
    ),
    undefined,
  )
  dupInodeMock.mock.restore()

  // Deadline exceeded mid-filesystem discovery (line 164-166)
  let nowCalls = 0
  const baseNow = 1_000_000
  const midDiscoveryConfig = makeConfig({
    candidatePath: candidate,
    deadline: baseNow + 1000,
    retainedPaths: [retained],
    run: failRun,
  })
  const dateMock = t.mock.method(Date, 'now', () => {
    nowCalls += 1
    // 1: line 71 (ok), 2: line 164 (expired)
    return nowCalls >= 2 ? baseNow + 5000 : baseNow
  })
  assert.equal(
    await inspectWorktreeDependencies(midDiscoveryConfig),
    'unverified',
  )
  dateMock.mock.restore()

  // Deadline exceeded at end of collectFilesystemDependencyRoots (line 176)
  const emptyRetained = path.join(dir, 'empty-retained')
  mkdirSync(emptyRetained, { recursive: true })
  let endCalls = 0
  const endDiscoveryConfig = makeConfig({
    candidatePath: candidate,
    deadline: baseNow + 1000,
    retainedPaths: [emptyRetained],
    run: failRun,
  })
  const endDateMock = t.mock.method(Date, 'now', () => {
    endCalls += 1
    // 1: line 71, 2: line 164 (first iter), 3: line 176 (after loop)
    return endCalls >= 3 ? baseNow + 5000 : baseNow
  })
  assert.equal(
    await inspectWorktreeDependencies(endDiscoveryConfig),
    'unverified',
  )
  endDateMock.mock.restore()
})

test('covers pEach concurrency, non-ENOENT errors, and symlink/ino=0 paths in root & dir inspection', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  mkdirSync(candidate, { recursive: true })

  // More than 8 retained paths exercises pEach worker loop
  const retainedPaths: string[] = []
  for (let i = 0; i < 10; i += 1) {
    const wt = path.join(dir, `wt-${i}`)
    mkdirSync(path.join(wt, 'node_modules'), { recursive: true })
    retainedPaths.push(wt)
  }

  // Duplicate ino=0 falls back to path: identity and deduplicates
  const origLstat = fs.lstat.bind(fs)
  const inoZeroMock = t.mock.method(
    fs,
    'lstat',
    async (target: Parameters<typeof fs.lstat>[0]) => {
      if (String(target).endsWith('node_modules')) {
        return {
          dev: 0,
          ino: 0,
          isDirectory: () => true,
          isSymbolicLink: () => false,
        } as Awaited<ReturnType<typeof fs.lstat>>
      }
      return origLstat(target)
    },
  )
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({ candidatePath: candidate, retainedPaths }),
    ),
    undefined,
  )
  inoZeroMock.mock.restore()

  // Non-ENOENT lstat error in collectExistingDependencyRoots -> unverified
  const wtErr = path.join(dir, 'wt-err')
  const wtErrNm = path.join(wtErr, 'node_modules')
  mkdirSync(wtErrNm, { recursive: true })
  const rootErrMock = t.mock.method(
    fs,
    'lstat',
    async (target: Parameters<typeof fs.lstat>[0]) => {
      if (String(target) === wtErrNm) {
        throw Object.assign(new Error('io error'), { code: 'EIO' })
      }
      return origLstat(target)
    },
  )
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({ candidatePath: candidate, retainedPaths: [wtErr] }),
    ),
    'unverified',
  )
  rootErrMock.mock.restore()

  // Non-ENOENT lstat error in inspectDependencyDirectory -> unverified
  const pkgDir = path.join(wtErrNm, 'broken-pkg')
  mkdirSync(pkgDir, { recursive: true })
  const dirErrMock = t.mock.method(
    fs,
    'lstat',
    async (target: Parameters<typeof fs.lstat>[0]) => {
      if (String(target) === pkgDir) {
        throw Object.assign(new Error('io error'), { code: 'EIO' })
      }
      return origLstat(target)
    },
  )
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({ candidatePath: candidate, retainedPaths: [wtErr] }),
    ),
    'unverified',
  )
  dirErrMock.mock.restore()
})

test('enforces WORKTREE_DEPENDENCY_INSPECTION_LIMIT across all directory recording sites', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  const retained = path.join(dir, 'retained')
  mkdirSync(candidate, { recursive: true })
  mkdirSync(path.join(retained, 'sub'), { recursive: true })

  const origLstat = fs.lstat.bind(fs)

  // 1) Limit reached in inspectFilesystemDependencyDirectory
  const sentinel1 = 'inode:999001:1'
  await withSetLimitSentinel(sentinel1, async () => {
    const mock = t.mock.method(
      fs,
      'lstat',
      async (target: Parameters<typeof fs.lstat>[0]) => {
        if (String(target) === retained) {
          return {
            dev: 999_001,
            ino: 1,
            isDirectory: () => true,
            isSymbolicLink: () => false,
          } as Awaited<ReturnType<typeof fs.lstat>>
        }
        if (String(target) === path.join(retained, 'sub')) {
          return {
            dev: 999_001,
            ino: 2,
            isDirectory: () => true,
            isSymbolicLink: () => false,
          } as Awaited<ReturnType<typeof fs.lstat>>
        }
        return origLstat(target)
      },
    )
    try {
      assert.equal(
        await inspectWorktreeDependencies(
          makeConfig({
            candidatePath: candidate,
            retainedPaths: [retained],
            run: async () => ({ code: 1, stderr: '', stdout: '' }),
          }),
        ),
        'unverified',
      )
    } finally {
      mock.mock.restore()
    }
  })

  // 2) Limit reached in collectExistingDependencyRoots
  const nm1 = path.join(retained, 'node_modules')
  const nm2 = path.join(retained, 'sub', 'node_modules')
  mkdirSync(nm1, { recursive: true })
  mkdirSync(nm2, { recursive: true })
  const sentinel2 = 'inode:999002:1'
  await withSetLimitSentinel(sentinel2, async () => {
    let seenCount = 0
    const mock = t.mock.method(
      fs,
      'lstat',
      async (target: Parameters<typeof fs.lstat>[0]) => {
        if (String(target) === nm1 || String(target) === nm2) {
          seenCount += 1
          return {
            dev: 999_002,
            ino: seenCount,
            isDirectory: () => true,
            isSymbolicLink: () => false,
          } as Awaited<ReturnType<typeof fs.lstat>>
        }
        return origLstat(target)
      },
    )
    try {
      assert.equal(
        await inspectWorktreeDependencies(
          makeConfig({
            candidatePath: candidate,
            retainedPaths: [retained],
            run: async () => ({
              code: 0,
              stderr: '',
              stdout: 'package.json\0sub/package.json\0',
            }),
          }),
        ),
        'unverified',
      )
    } finally {
      mock.mock.restore()
    }
  })

  // 3) Limit reached in inspectDependencyDirectory
  const depDir = path.join(nm1, 'dep')
  mkdirSync(depDir, { recursive: true })
  const sentinel3 = 'inode:999003:1'
  await withSetLimitSentinel(sentinel3, async () => {
    const mock = t.mock.method(
      fs,
      'lstat',
      async (target: Parameters<typeof fs.lstat>[0]) => {
        if (String(target) === nm1) {
          return {
            dev: 999_003,
            ino: 1,
            isDirectory: () => true,
            isSymbolicLink: () => false,
          } as Awaited<ReturnType<typeof fs.lstat>>
        }
        if (String(target) === depDir) {
          return {
            dev: 999_003,
            ino: 2,
            isDirectory: () => true,
            isSymbolicLink: () => false,
          } as Awaited<ReturnType<typeof fs.lstat>>
        }
        return origLstat(target)
      },
    )
    try {
      assert.equal(
        await inspectWorktreeDependencies(
          makeConfig({
            candidatePath: candidate,
            retainedPaths: [retained],
          }),
        ),
        'unverified',
      )
    } finally {
      mock.mock.restore()
    }
  })
})

test('handles deadline expiration at every check point during inspection', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  const retained = path.join(dir, 'retained')
  mkdirSync(candidate, { recursive: true })
  mkdirSync(path.join(retained, 'node_modules', 'dep'), { recursive: true })

  const baseNow = 2_000_000

  // Expired immediately in collectDependencyRoots
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        deadline: Date.now() - 1,
        retainedPaths: [retained],
      }),
    ),
    'unverified',
  )

  // Expire in collectExistingDependencyRoots
  let c1 = 0
  const cfg1 = makeConfig({
    candidatePath: candidate,
    deadline: baseNow + 1000,
    retainedPaths: [retained],
  })
  const m1 = t.mock.method(Date, 'now', () => {
    c1 += 1
    // 1: collectDependencyRoots (line 71) -> ok; 2: collectExistingDependencyRoots (line 284) -> expired
    return c1 >= 2 ? baseNow + 5000 : baseNow
  })
  assert.equal(await inspectWorktreeDependencies(cfg1), 'unverified')
  m1.mock.restore()

  // Expire in inspectWorktreeDependencies batch loop (line 452)
  let c2 = 0
  const cfg2 = makeConfig({
    candidatePath: candidate,
    deadline: baseNow + 1000,
    retainedPaths: [retained],
  })
  const m2 = t.mock.method(Date, 'now', () => {
    c2 += 1
    // 1: line 71, 2: line 284, 3: line 452 -> expired
    return c2 >= 3 ? baseNow + 5000 : baseNow
  })
  assert.equal(await inspectWorktreeDependencies(cfg2), 'unverified')
  m2.mock.restore()

  // Expire inside inspectDependencyDirectory (line 384-386)
  let c3 = 0
  const cfg3 = makeConfig({
    candidatePath: candidate,
    deadline: baseNow + 1000,
    retainedPaths: [retained],
  })
  const m3 = t.mock.method(Date, 'now', () => {
    c3 += 1
    // 1: line 71, 2: line 284, 3: line 452, 4: line 384 -> expired
    return c3 >= 4 ? baseNow + 5000 : baseNow
  })
  assert.equal(await inspectWorktreeDependencies(cfg3), 'unverified')
  m3.mock.restore()

  // Expire at final return of inspectWorktreeDependencies (line 488)
  const emptyRetained = path.join(dir, 'empty-r')
  mkdirSync(emptyRetained, { recursive: true })
  let c4 = 0
  const cfg4 = makeConfig({
    candidatePath: candidate,
    deadline: baseNow + 1000,
    retainedPaths: [emptyRetained],
  })
  const m4 = t.mock.method(Date, 'now', () => {
    c4 += 1
    // 1: line 71, 2: line 488 -> expired
    return c4 >= 2 ? baseNow + 5000 : baseNow
  })
  assert.equal(await inspectWorktreeDependencies(cfg4), 'unverified')
  m4.mock.restore()

  // Duplicate directory in queue skipped by seen.has (line 456)
  const nm = path.join(retained, 'node_modules')
  const sameLinkA = path.join(nm, 'link-a')
  const sameLinkB = path.join(nm, 'link-b')
  const sharedTarget = path.join(dir, 'shared-target')
  mkdirSync(sharedTarget, { recursive: true })
  symlinkSync(sharedTarget, sameLinkA)
  symlinkSync(sharedTarget, sameLinkB)
  assert.equal(
    await inspectWorktreeDependencies(
      makeConfig({
        candidatePath: candidate,
        retainedPaths: [retained],
      }),
    ),
    undefined,
  )
})
