import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  idealSeedEnv,
  modelPickerRows,
  repoSettingsLocalPath,
} from '../../../../packages/ai/catalog/hooks/vowen/model-fallback/index.mts'
import { SETTINGS_LOCAL_RELATIVE_PATH } from '../../../../.vowen/scripts/paths.mts'
import {
  WORKTREE_DEPENDENCY_INSPECTION_LIMIT,
  containsWorktreePath,
  inspectIgnoredWorktreeContent,
  inspectWorktreeDependencies,
  inspectWorktreeEdits,
  inspectWorktreeLandingSafety,
  inspectWorktreeProcesses,
  inspectWorktreeSafety,
  inspectWorktreeSubmodules,
} from '../../../../.vowen/scripts/worktree/safety.mts'

import type {
  WorktreeCommand,
  WorktreeSafetyConfig,
} from '../../../../.vowen/scripts/worktree/safety.mts'

const SHA_SUB = '4444444444444444444444444444444444444444'
const SHA_OTHER = '5555555555555555555555555555555555555555'

function createTempDir(t: test.TestContext): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'vowen-safety-')))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function makeConfig(
  candidatePath: string,
  run: WorktreeCommand,
  overrides?: Partial<WorktreeSafetyConfig>,
): WorktreeSafetyConfig {
  return {
    candidatePath,
    deadline: Date.now() + 60_000,
    now: Date.now(),
    retainedPaths: [],
    run,
    uid: 1000,
    ...overrides,
  }
}

test('re-exports dependency safety helpers and checks path containment', t => {
  assert.equal(typeof WORKTREE_DEPENDENCY_INSPECTION_LIMIT, 'number')
  assert.equal(typeof inspectWorktreeDependencies, 'function')

  const dir = createTempDir(t)
  const parent = path.join(dir, 'worktree')
  const child = path.join(parent, 'packages', 'app')
  const sibling = path.join(dir, 'other')
  mkdirSync(child, { recursive: true })
  mkdirSync(sibling, { recursive: true })

  assert.equal(containsWorktreePath(parent, parent), true)
  assert.equal(containsWorktreePath(parent, child), true)
  assert.equal(containsWorktreePath(parent, sibling), false)
  assert.equal(containsWorktreePath(parent, dir), false)
})

test('inspectWorktreeProcesses detects active processes, clean exit, and failures', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  const outside = path.join(dir, 'outside')
  mkdirSync(candidate, { recursive: true })
  mkdirSync(outside, { recursive: true })

  // 1. Missing uid when process.getuid returns undefined -> unverified
  {
    const restore = t.mock.method(process, 'getuid', () => undefined)
    const result = await inspectWorktreeProcesses(
      makeConfig(candidate, async () => ({ code: 1, stderr: '', stdout: '' }), {
        uid: undefined,
      }),
    )
    restore.mock.restore()
    assert.equal(result, 'unverified')
  }

  // 2. Fallback to process.getuid when uid is omitted and lsof exits 1 with empty stdout -> undefined
  {
    let seenUid: string | undefined
    const restore = t.mock.method(process, 'getuid', () => 4242)
    const result = await inspectWorktreeProcesses(
      makeConfig(
        candidate,
        async args => {
          seenUid = args[3]
          return { code: 1, stderr: '', stdout: '' }
        },
        { uid: undefined },
      ),
    )
    restore.mock.restore()
    assert.equal(seenUid, '4242')
    assert.equal(result, undefined)
  }

  // 3. lsof error code or empty stdout on code 0 -> unverified
  assert.equal(
    await inspectWorktreeProcesses(
      makeConfig(candidate, async () => ({
        code: 2,
        stderr: 'err',
        stdout: '',
      })),
    ),
    'unverified',
  )
  assert.equal(
    await inspectWorktreeProcesses(
      makeConfig(candidate, async () => ({ code: 0, stderr: '', stdout: '' })),
    ),
    'unverified',
  )

  // 4. lsof lists only outside paths -> undefined
  assert.equal(
    await inspectWorktreeProcesses(
      makeConfig(candidate, async () => ({
        code: 0,
        stderr: '',
        stdout: `p101\0\nn${path.join(outside, 'file.txt')}\0`,
      })),
    ),
    undefined,
  )

  // 5. lsof lists a path inside candidate -> active
  assert.equal(
    await inspectWorktreeProcesses(
      makeConfig(candidate, async () => ({
        code: 0,
        stderr: '',
        stdout: `p102\0\nn${path.join(outside, 'a')}\0\nn${path.join(candidate, 'sub', 'file.txt')}\0`,
      })),
    ),
    'active',
  )
})

test('inspectWorktreeEdits checks git state, markers, mtimes, deadlines, and errors', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  const gitDir = path.join(candidate, '.git')
  mkdirSync(path.join(gitDir, 'logs'), { recursive: true })

  const trackedFile = path.join(candidate, 'tracked.txt')
  const untrackedFile = path.join(candidate, 'untracked.txt')
  writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(gitDir, 'logs', 'HEAD'), '')
  writeFileSync(trackedFile, 'tracked\n')
  writeFileSync(untrackedFile, 'untracked\n')

  const baseNow = 1_700_000_000_000
  const oldDate = new Date(baseNow - 10 * 60_000)
  for (const target of [
    path.join(gitDir, 'HEAD'),
    path.join(gitDir, 'logs', 'HEAD'),
    trackedFile,
    untrackedFile,
  ]) {
    utimesSync(target, oldDate, oldDate)
  }

  const baseRun: WorktreeCommand = async args => {
    if (args[0] === 'rev-parse') {
      return { code: 0, stderr: '', stdout: `${gitDir}\n` }
    }
    if (args[0] === 'ls-files') {
      return { code: 0, stderr: '', stdout: 'tracked.txt\0missing.txt\0' }
    }
    return { code: 1, stderr: '', stdout: '' }
  }

  // 1. Command failures -> unverified
  assert.equal(
    await inspectWorktreeEdits(
      makeConfig(candidate, async () => ({ code: 1, stderr: '', stdout: '' })),
    ),
    'unverified',
  )
  assert.equal(
    await inspectWorktreeEdits(
      makeConfig(candidate, async args =>
        args[0] === 'rev-parse'
          ? { code: 0, stderr: '', stdout: '   \n' }
          : { code: 0, stderr: '', stdout: '' },
      ),
    ),
    'unverified',
  )
  assert.equal(
    await inspectWorktreeEdits(
      makeConfig(candidate, async args =>
        args[0] === 'rev-parse'
          ? { code: 0, stderr: '', stdout: `${gitDir}\n` }
          : { code: 1, stderr: '', stdout: '' },
      ),
    ),
    'unverified',
  )

  // 2. Old mtimes & no markers -> undefined
  assert.equal(
    await inspectWorktreeEdits(
      makeConfig(candidate, baseRun, {
        now: baseNow,
        pendingUntrackedPaths: ['untracked.txt'],
      }),
    ),
    undefined,
  )

  // 3. Recent mtime -> recently-edited
  const recentDate = new Date(baseNow - 60_000)
  utimesSync(trackedFile, recentDate, recentDate)
  assert.equal(
    await inspectWorktreeEdits(
      makeConfig(candidate, baseRun, { now: baseNow }),
    ),
    'recently-edited',
  )
  utimesSync(trackedFile, oldDate, oldDate)

  // 4. Deadline expired before path check -> unverified
  {
    const restore = t.mock.method(Date, 'now', () => baseNow + 120_000)
    const result = await inspectWorktreeEdits(
      makeConfig(candidate, baseRun, {
        deadline: baseNow + 60_000,
        now: baseNow,
      }),
    )
    restore.mock.restore()
    assert.equal(result, 'unverified')
  }

  // 5. Git lock marker present -> active
  const lockFile = path.join(gitDir, 'index.lock')
  writeFileSync(lockFile, '')
  assert.equal(
    await inspectWorktreeEdits(
      makeConfig(candidate, baseRun, { now: baseNow }),
    ),
    'active',
  )
  rmSync(lockFile)

  // 6. Non-ENOENT error on marker lstat -> unverified
  {
    const restore = t.mock.method(fs, 'lstat', async () => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    })
    const result = await inspectWorktreeEdits(
      makeConfig(candidate, baseRun, { now: baseNow }),
    )
    restore.mock.restore()
    assert.equal(result, 'unverified')
  }

  // 7. Non-ENOENT error on path lstat -> unverified
  {
    const realLstat = fs.lstat.bind(fs)
    const restore = t.mock.method(fs, 'lstat', async (target: string) => {
      if (target === trackedFile) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      return realLstat(target)
    })
    const result = await inspectWorktreeEdits(
      makeConfig(candidate, baseRun, { now: baseNow }),
    )
    restore.mock.restore()
    assert.equal(result, 'unverified')
  }
})

test('inspectIgnoredWorktreeContent validates status, reproducible globs, settings, and overrides', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  mkdirSync(candidate, { recursive: true })

  // 1. status command fails -> unverified
  assert.equal(
    await inspectIgnoredWorktreeContent(
      makeConfig(candidate, async () => ({ code: 1, stderr: '', stdout: '' })),
    ),
    'unverified',
  )

  // 2. Unexpected untracked file -> unverified
  assert.equal(
    await inspectIgnoredWorktreeContent(
      makeConfig(candidate, async () => ({
        code: 0,
        stderr: '',
        stdout: '?? extra.txt\0',
      })),
    ),
    'unverified',
  )

  // 3. Tracked modification -> unverified
  assert.equal(
    await inspectIgnoredWorktreeContent(
      makeConfig(candidate, async () => ({
        code: 0,
        stderr: '',
        stdout: ' M modified.txt\0',
      })),
    ),
    'unverified',
  )

  // 4. Missing expected pendingUntrackedPaths -> unverified
  assert.equal(
    await inspectIgnoredWorktreeContent(
      makeConfig(
        candidate,
        async () => ({
          code: 0,
          stderr: '',
          stdout: '?? a.txt\0',
        }),
        { pendingUntrackedPaths: ['a.txt', 'b.txt'] },
      ),
    ),
    'unverified',
  )

  // 5. Only reproducible ignored paths + matching pendingUntracked -> undefined (no ls-files call)
  {
    let lsFilesCalled = false
    const result = await inspectIgnoredWorktreeContent(
      makeConfig(
        candidate,
        async args => {
          if (args[0] === 'ls-files') {
            lsFilesCalled = true
          }
          return {
            code: 0,
            stderr: '',
            stdout:
              '?? a.txt\0!! node_modules/pkg/\0!! .cache/tmp/\0!! AGENTS.md/\0!! .agents/skill.md\0!! dist/out.js\0',
          }
        },
        { pendingUntrackedPaths: ['a.txt'] },
      ),
    )
    assert.equal(result, undefined)
    assert.equal(lsFilesCalled, false)
  }

  // 6. Non-reproducible status entry triggers ls-files; ls-files failure -> unverified
  assert.equal(
    await inspectIgnoredWorktreeContent(
      makeConfig(candidate, async args =>
        args[0] === 'status'
          ? { code: 0, stderr: '', stdout: '!! ignored-dir/\0' }
          : { code: 1, stderr: 'err', stdout: '' },
      ),
    ),
    'unverified',
  )

  // 7. ls-files reveals unclassified file -> ignored-content
  assert.equal(
    await inspectIgnoredWorktreeContent(
      makeConfig(candidate, async args =>
        args[0] === 'status'
          ? { code: 0, stderr: '', stdout: '!! ignored-dir/\0' }
          : { code: 0, stderr: '', stdout: '!! ignored-dir/secret.env\0' },
      ),
    ),
    'ignored-content',
  )

  // 8. allowUnclassifiedIgnoredContent allows unclassified ignored files -> undefined
  assert.equal(
    await inspectIgnoredWorktreeContent(
      makeConfig(
        candidate,
        async args =>
          args[0] === 'status'
            ? { code: 0, stderr: '', stdout: '!! ignored-dir/\0' }
            : { code: 0, stderr: '', stdout: 'ignored-dir/secret.env\0' },
        { allowUnclassifiedIgnoredContent: true },
      ),
    ),
    undefined,
  )

  // 9. Generated settings.local.json checks: missing, deadline expired, mismatched, and exact match
  const settingsPath = repoSettingsLocalPath(candidate)
  mkdirSync(path.dirname(settingsPath), { recursive: true })
  const runSettings: WorktreeCommand = async args =>
    args[0] === 'status'
      ? { code: 0, stderr: '', stdout: `!! ${SETTINGS_LOCAL_RELATIVE_PATH}\0` }
      : { code: 0, stderr: '', stdout: `${SETTINGS_LOCAL_RELATIVE_PATH}\0` }

  // 9a. Missing settings file -> ignored-content
  assert.equal(
    await inspectIgnoredWorktreeContent(makeConfig(candidate, runSettings)),
    'ignored-content',
  )

  // 9b. Valid generated settings file -> undefined
  const expectedSettings = `${JSON.stringify(
    { modelPicker: { options: modelPickerRows() }, env: idealSeedEnv() },
    null,
    2,
  )}\n`
  writeFileSync(settingsPath, expectedSettings)
  assert.equal(
    await inspectIgnoredWorktreeContent(makeConfig(candidate, runSettings)),
    undefined,
  )

  // 9c. Expired deadline rejects generated settings check -> ignored-content
  {
    const baseNow = Date.now()
    const restore = t.mock.method(Date, 'now', () => baseNow + 120_000)
    const result = await inspectIgnoredWorktreeContent(
      makeConfig(candidate, runSettings, { deadline: baseNow + 60_000 }),
    )
    restore.mock.restore()
    assert.equal(result, 'ignored-content')
  }

  // 9d. Modified settings file -> ignored-content
  writeFileSync(settingsPath, '{"custom":true}\n')
  assert.equal(
    await inspectIgnoredWorktreeContent(makeConfig(candidate, runSettings)),
    'ignored-content',
  )
})

test('inspectWorktreeSubmodules handles missing, malformed, uninitialized, dirty, and valid submodules', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  mkdirSync(candidate, { recursive: true })

  // 1. No .gitmodules (code 1, empty stdout) -> undefined
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async () => ({ code: 1, stderr: '', stdout: '' })),
    ),
    undefined,
  )

  // 2. git config error -> unverified
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async () => ({
        code: 2,
        stderr: 'err',
        stdout: '',
      })),
    ),
    'unverified',
  )

  // 3. Malformed submodule declaration records -> unverified
  for (const badStdout of [
    'submodule.a.path\0',
    'other.a.path\nsub/a\0',
    'submodule.a.path\n\0',
    'submodule..path\nsub/a\0',
  ]) {
    assert.equal(
      await inspectWorktreeSubmodules(
        makeConfig(candidate, async () => ({
          code: 0,
          stderr: '',
          stdout: badStdout,
        })),
      ),
      'unverified',
    )
  }

  // 4. Deadline expired before inspecting declaration -> unverified
  {
    const baseNow = Date.now()
    const restore = t.mock.method(Date, 'now', () => baseNow + 120_000)
    const result = await inspectWorktreeSubmodules(
      makeConfig(
        candidate,
        async () => ({
          code: 0,
          stderr: '',
          stdout: 'submodule.a.path\nsub/a\0',
        }),
        { deadline: baseNow + 60_000 },
      ),
    )
    restore.mock.restore()
    assert.equal(result, 'unverified')
  }

  // 5. Submodule path escapes candidatePath -> unverified
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async () => ({
        code: 0,
        stderr: '',
        stdout: 'submodule.escape.path\n../escape\0',
      })),
    ),
    'unverified',
  )

  // 6. Uninitialized submodule (.git missing) -> undefined
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async () => ({
        code: 0,
        stderr: '',
        stdout: 'submodule.a.path\nsub/a\0',
      })),
    ),
    undefined,
  )

  // 7. Submodule .git lstat throws non-ENOENT -> unverified
  {
    const subGit = path.join(candidate, 'sub', 'a', '.git')
    const restore = t.mock.method(fs, 'lstat', async (target: string) => {
      if (target === subGit) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    })
    const result = await inspectWorktreeSubmodules(
      makeConfig(candidate, async () => ({
        code: 0,
        stderr: '',
        stdout: 'submodule.a.path\nsub/a\0',
      })),
    )
    restore.mock.restore()
    assert.equal(result, 'unverified')
  }

  // 8. Submodule .git is a symlink -> unverified
  const subDir = path.join(candidate, 'sub', 'a')
  mkdirSync(subDir, { recursive: true })
  const subGitPath = path.join(subDir, '.git')
  symlinkSync(path.join(candidate, 'target-git'), subGitPath)
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async () => ({
        code: 0,
        stderr: '',
        stdout: 'submodule.a.path\nsub/a\0',
      })),
    ),
    'unverified',
  )
  rmSync(subGitPath)

  // 9. Submodule .git is a file; missing/empty ref config -> unverified
  writeFileSync(subGitPath, 'gitdir: ../../.git/modules/a\n')
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async args => {
        if (args.includes('--get-regexp')) {
          return { code: 0, stderr: '', stdout: 'submodule.a.path\nsub/a\0' }
        }
        return { code: 1, stderr: '', stdout: '' }
      }),
    ),
    'unverified',
  )

  // 10. Submodule ref mismatches pinned commit -> unverified
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async args => {
        if (args.includes('--get-regexp')) {
          return { code: 0, stderr: '', stdout: 'submodule.a.path\nsub/a\0' }
        }
        if (args.includes('--get')) {
          return { code: 0, stderr: '', stdout: 'refs/heads/main\n' }
        }
        if (args[0] === 'rev-parse') {
          return {
            code: 0,
            stderr: '',
            stdout: args[2] === 'HEAD' ? `${SHA_SUB}\n` : `${SHA_OTHER}\n`,
          }
        }
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        return { code: 1, stderr: '', stdout: '' }
      }),
    ),
    'unverified',
  )

  // 11. Submodule has dirty status -> ignored-content
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async args => {
        if (args.includes('--get-regexp')) {
          return { code: 0, stderr: '', stdout: 'submodule.a.path\nsub/a\0' }
        }
        if (args.includes('--get')) {
          return { code: 0, stderr: '', stdout: 'refs/heads/main\n' }
        }
        if (args[0] === 'rev-parse') {
          return { code: 0, stderr: '', stdout: `${SHA_SUB}\n` }
        }
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: ' M dirty.txt\0' }
        }
        return { code: 1, stderr: '', stdout: '' }
      }),
    ),
    'ignored-content',
  )

  // 12. Clean pinned submodule -> undefined
  assert.equal(
    await inspectWorktreeSubmodules(
      makeConfig(candidate, async args => {
        if (args.includes('--get-regexp')) {
          return { code: 0, stderr: '', stdout: 'submodule.a.path\nsub/a\0' }
        }
        if (args.includes('--get')) {
          return { code: 0, stderr: '', stdout: 'refs/heads/main\n' }
        }
        if (args[0] === 'rev-parse') {
          return { code: 0, stderr: '', stdout: `${SHA_SUB}\n` }
        }
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        return { code: 1, stderr: '', stdout: '' }
      }),
    ),
    undefined,
  )
})

test('inspectWorktreeSafety and inspectWorktreeLandingSafety compose checks and respect allowReviewedDiscard', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  mkdirSync(candidate, { recursive: true })

  const cleanRun: WorktreeCommand = async (args, _cwd, cmd) => {
    if (cmd === 'lsof') {
      return { code: 1, stderr: '', stdout: '' }
    }
    if (args[0] === 'status') {
      return { code: 0, stderr: '', stdout: '' }
    }
    if (args[0] === 'config') {
      return { code: 1, stderr: '', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: '' }
  }

  // 1. Clean candidate -> undefined for both safety and landing safety
  assert.equal(
    await inspectWorktreeSafety(makeConfig(candidate, cleanRun)),
    undefined,
  )
  assert.equal(
    await inspectWorktreeLandingSafety(makeConfig(candidate, cleanRun)),
    undefined,
  )

  // 2. Failing status blocks standard safety, but allowReviewedDiscard skips ignored content & submodules
  const dirtyStatusRun: WorktreeCommand = async (args, _cwd, cmd) => {
    if (cmd === 'lsof') {
      return { code: 1, stderr: '', stdout: '' }
    }
    if (args[0] === 'status') {
      return { code: 0, stderr: '', stdout: ' M dirty.txt\0' }
    }
    if (args[0] === 'config') {
      return { code: 2, stderr: 'err', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: '' }
  }
  assert.equal(
    await inspectWorktreeSafety(makeConfig(candidate, dirtyStatusRun)),
    'unverified',
  )
  assert.equal(
    await inspectWorktreeSafety(
      makeConfig(candidate, dirtyStatusRun, { allowReviewedDiscard: true }),
    ),
    undefined,
  )

  // 3. Landing safety returns submodule reason before checking processes, or process reason when submodules pass
  assert.equal(
    await inspectWorktreeLandingSafety(makeConfig(candidate, dirtyStatusRun)),
    'unverified',
  )
  assert.equal(
    await inspectWorktreeLandingSafety(
      makeConfig(candidate, async (args, _cwd, cmd) => {
        if (cmd === 'lsof') {
          return {
            code: 0,
            stderr: '',
            stdout: `p100\0\nn${path.join(candidate, 'open.txt')}\0`,
          }
        }
        if (args[0] === 'config') {
          return { code: 1, stderr: '', stdout: '' }
        }
        return { code: 0, stderr: '', stdout: '' }
      }),
    ),
    'active',
  )
})

test('inspectIgnoredWorktreeContent accepts CoW-hydrated reproducible build dirs', async t => {
  const dir = createTempDir(t)
  const candidate = path.join(dir, 'candidate')
  mkdirSync(candidate, { recursive: true })

  const result = await inspectIgnoredWorktreeContent(
    makeConfig(candidate, async () => ({
      code: 0,
      stderr: '',
      stdout: [
        '!! target/',
        '!! dist/',
        '!! build/',
        '!! out/',
        '!! node_modules/',
        '',
      ].join('\0'),
    })),
  )
  assert.equal(result, undefined)
})
