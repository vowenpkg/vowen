import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { RunnerDeps } from '../../../../../../.vowen/scripts/release/pipeline/deps.mts'
import {
  runBumpStage,
  runStagePublish,
} from '../../../../../../.vowen/scripts/release/pipeline/release-runners/staging.mts'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

function makeTempRepo(
  t: test.TestContext,
  pkg: Record<string, unknown> = { name: '@vowen/sample', version: '1.0.0' },
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-staging-runner-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg))
  return dir
}

function makeMultiWorkspaceRepo(t: test.TestContext): string {
  const dir = makeTempRepo(t, {
    name: '@vowen/workspace-root',
    private: true,
  })
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
  )
  const coreDir = path.join(dir, 'packages', 'core')
  mkdirSync(coreDir, { recursive: true })
  writeFileSync(
    path.join(coreDir, 'package.json'),
    JSON.stringify({ name: '@vowen/core', version: '1.2.3' }),
  )
  return dir
}

function makeOriginDeps(overrides: Partial<RunnerDeps> = {}): RunnerDeps {
  return {
    listStaged: async () => [],
    registryLive: async () => false,
    runCapture: async (cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse') {
        return { code: 0, stdout: `${SHA_A}\n` }
      }
      if (cmd === 'git' && args[0] === 'symbolic-ref') {
        return { code: 0, stdout: 'refs/remotes/origin/main\n' }
      }
      if (cmd === 'git' && args[0] === 'merge-base') {
        return { code: 0, stdout: '' }
      }
      return { code: 0, stdout: '' }
    },
    runInherit: async () => 0,
    sleep: async () => {},
    ...overrides,
  }
}

test('runBumpStage passes immediately when package.json already reads targetVersion', async t => {
  const cwd = makeTempRepo(t, { name: '@vowen/sample', version: '1.2.0' })
  let called = false
  const outcome = await runBumpStage({
    cwd,
    deps: {
      runInherit: async () => {
        called = true
        return 0
      },
    },
    dryRun: false,
    targetVersion: '1.2.0',
  })
  assert.equal(called, false)
  assert.deepEqual(outcome, {
    detail: 'package.json already reads 1.2.0 — bump previously applied',
    status: 'passed',
  })
})

test('runBumpStage uses prerelease hint without --release-as and respects dry-run', async t => {
  const cwd = makeTempRepo(t, {
    name: '@vowen/sample',
    version: '2.0.0-beta.1',
  })
  const calls: Array<{ args: string[]; cmd: string; cwd: string }> = []
  const outcome = await runBumpStage({
    cwd,
    deps: {
      runInherit: async (cmd, args, dir) => {
        calls.push({ args, cmd, cwd: dir })
        return 0
      },
    },
    dryRun: true,
    targetVersion: '2.0.0',
  })
  assert.equal(outcome.status, 'passed')
  assert.match(
    outcome.detail,
    /\[dry-run\] bump\.mts preview for 2\.0\.0 \(the committed 2\.0\.0-beta\.1 hint\)/,
  )
  assert.deepEqual(calls, [
    {
      args: [
        path.join(cwd, 'scripts', 'vowen', 'release', 'bump', 'run.mts'),
        '--dry-run',
      ],
      cmd: 'node',
      cwd,
    },
  ])
})

test('runBumpStage forwards --release-as, prefers repo bump overlay, and checks resulting version', async t => {
  const cwd = makeTempRepo(t, { name: '@vowen/sample', version: '1.0.0' })
  mkdirSync(path.join(cwd, 'scripts', 'repo'), { recursive: true })
  const overlayBump = path.join(cwd, 'scripts', 'repo', 'bump.mts')
  writeFileSync(overlayBump, '// overlay\n')

  const calls: string[][] = []
  const failedSpawn = await runBumpStage({
    cwd,
    deps: {
      runInherit: async (_cmd, args) => {
        calls.push(args)
        return 3
      },
    },
    dryRun: false,
    targetVersion: '1.1.0',
  })
  assert.equal(failedSpawn.status, 'failed')
  assert.match(failedSpawn.detail, /bump\.mts exited 3/)
  assert.deepEqual(calls, [[overlayBump, '--release-as', '1.1.0']])

  const wrongVersion = await runBumpStage({
    cwd,
    deps: {
      runInherit: async () => {
        writeFileSync(
          path.join(cwd, 'package.json'),
          JSON.stringify({ name: '@vowen/sample', version: '1.0.1' }),
        )
        return 0
      },
    },
    dryRun: false,
    targetVersion: '1.1.0',
  })
  assert.equal(wrongVersion.status, 'failed')
  assert.match(wrongVersion.detail, /bump landed on the wrong version/)
  assert.match(wrongVersion.detail, /Saw 1\.0\.1, wanted 1\.1\.0/)

  const passed = await runBumpStage({
    cwd,
    deps: {
      runInherit: async () => {
        writeFileSync(
          path.join(cwd, 'package.json'),
          JSON.stringify({ name: '@vowen/sample', version: '1.1.0' }),
        )
        return 0
      },
    },
    dryRun: false,
    targetVersion: '1.1.0',
  })
  assert.equal(passed.status, 'passed')
  assert.equal(
    passed.detail,
    'bump.mts committed chore: bump version to 1.1.0 (--release-as 1.1.0)',
  )
})

test('runStagePublish dry-run handles both remote-first and --local paths', async t => {
  const cwd = makeTempRepo(t)
  const remoteDry = await runStagePublish({
    cwd,
    distTag: 'latest',
    dryRun: true,
  })
  assert.equal(remoteDry.status, 'passed')
  assert.match(
    remoteDry.detail,
    /\[dry-run\] would dispatch `gh workflow run publish-npm\.yml/,
  )

  const localCalls: Array<{ args: string[]; cmd: string }> = []
  const localDry = await runStagePublish({
    cwd,
    deps: {
      runInherit: async (cmd, args) => {
        localCalls.push({ args, cmd })
        return 0
      },
    },
    distTag: 'next',
    dryRun: true,
    local: true,
  })
  assert.equal(localDry.status, 'passed')
  assert.match(localDry.detail, /\[dry-run\] pnpm stage publish validated/)
  assert.deepEqual(localCalls, [
    {
      args: [
        '.vowen/scripts/npm/publish/run-cli.mts',
        '--tag',
        'next',
        '--dry-run',
      ],
      cmd: 'node',
    },
  ])
})

test('runStagePublish --local checks stage availability, handles failures, and records stagedSha', async t => {
  const singleCwd = makeTempRepo(t, {
    name: '@vowen/sample',
    version: '1.0.0',
  })

  // Blocked by existing stage for single layout.
  const blockedSingle = await runStagePublish({
    cwd: singleCwd,
    deps: {
      listStaged: async () => [
        { name: '@vowen/sample', stageId: 'stage-1', version: '1.0.0' },
      ],
      registryLive: async () => false,
    },
    distTag: 'latest',
    dryRun: false,
    local: true,
  })
  assert.equal(blockedSingle.status, 'blocked')
  assert.match(
    blockedSingle.detail,
    /Matching npm stage already exists: @vowen\/sample@1\.0\.0/,
  )

  // Multi layout targets all workspace packages during availability check.
  const multiCwd = makeMultiWorkspaceRepo(t)
  const checkedTargets: Array<{ name: string; version: string }> = []
  const localPassedMulti = await runStagePublish({
    cwd: multiCwd,
    deps: {
      listStaged: async () => [],
      registryLive: async (name, version) => {
        checkedTargets.push({ name, version })
        return false
      },
      runCapture: async () => ({ code: 0, stdout: `${SHA_A}\n` }),
      runInherit: async () => 0,
    },
    distTag: 'latest',
    dryRun: false,
    local: true,
  })
  assert.deepEqual(checkedTargets, [{ name: '@vowen/core', version: '1.2.3' }])
  assert.equal(localPassedMulti.status, 'passed')
  assert.equal(localPassedMulti.stagedSha, SHA_A)
  assert.match(
    localPassedMulti.detail,
    new RegExp(`staged from commit ${SHA_A.slice(0, 12)} \\(local HEAD\\)`),
  )

  // Local publish command exits non-zero.
  const localFailed = await runStagePublish({
    cwd: singleCwd,
    deps: {
      listStaged: async () => [],
      registryLive: async () => false,
      runInherit: async () => 4,
    },
    distTag: 'latest',
    dryRun: false,
    local: true,
  })
  assert.equal(localFailed.status, 'failed')
  assert.match(localFailed.detail, /npm-publish\.mts exited 4/)

  // Local publish succeeds when git rev-parse fails or returns non-SHA.
  const localUnknownSha = await runStagePublish({
    cwd: singleCwd,
    deps: {
      listStaged: async () => [],
      registryLive: async () => false,
      runCapture: async () => ({ code: 1, stdout: '' }),
      runInherit: async () => 0,
    },
    distTag: 'latest',
    dryRun: false,
    local: true,
  })
  assert.equal(localUnknownSha.status, 'passed')
  assert.equal(localUnknownSha.stagedSha, undefined)
  assert.match(localUnknownSha.detail, /staged commit UNKNOWN/)
})

test('runStagePublish remote path handles origin check, availability block, and dispatch failure', async t => {
  const cwd = makeTempRepo(t)

  const notOnOrigin = await runStagePublish({
    cwd,
    deps: makeOriginDeps({
      runCapture: async (cmd, args) => {
        if (cmd === 'git' && args[0] === 'rev-parse') {
          return { code: 0, stdout: `${SHA_A}\n` }
        }
        if (cmd === 'git' && args[0] === 'symbolic-ref') {
          return { code: 1, stdout: '' }
        }
        return { code: 1, stdout: '' }
      },
    }),
    distTag: 'latest',
    dryRun: false,
  })
  assert.equal(notOnOrigin.status, 'failed')
  assert.match(
    notOnOrigin.detail,
    new RegExp(
      `HEAD ${SHA_A.slice(0, 12)} \\(the bump commit\\) is not on origin`,
    ),
  )

  const blocked = await runStagePublish({
    cwd,
    deps: makeOriginDeps({
      listStaged: async () => {
        throw new Error('auth missing')
      },
    }),
    distTag: 'latest',
    dryRun: false,
  })
  assert.equal(blocked.status, 'blocked')
  assert.match(blocked.detail, /Cannot inspect staged uploads/)

  const dispatchFailed = await runStagePublish({
    cwd,
    deps: makeOriginDeps({
      runCapture: async (cmd, args) => {
        if (cmd === 'git' && args[0] === 'rev-parse') {
          return { code: 0, stdout: `${SHA_A}\n` }
        }
        if (cmd === 'git' && args[0] === 'symbolic-ref') {
          return { code: 0, stdout: 'refs/remotes/origin/main\n' }
        }
        if (cmd === 'git' && args[0] === 'merge-base') {
          return { code: 0, stdout: '' }
        }
        if (cmd === 'gh' && args[1] === 'list') {
          return { code: 1, stdout: '' }
        }
        return { code: 0, stdout: '' }
      },
      runInherit: async () => 5,
    }),
    distTag: 'latest',
    dryRun: false,
  })
  assert.equal(dispatchFailed.status, 'failed')
  assert.match(
    dispatchFailed.detail,
    /`gh workflow run publish-npm\.yml` exited 5/,
  )
})

test('runStagePublish remote path polls run appearance, handles timeout and watch failure, and resolves stagedSha', async t => {
  const cwd = makeTempRepo(t)

  // 1. Poll timeout after 24 attempts with mixed invalid/empty/same baseline outputs.
  let listCalls = 0
  const pollTimeout = await runStagePublish({
    cwd,
    deps: makeOriginDeps({
      runCapture: async (cmd, args) => {
        if (cmd === 'git' && args[0] === 'rev-parse') {
          return { code: 0, stdout: `${SHA_A}\n` }
        }
        if (cmd === 'git' && args[0] === 'symbolic-ref') {
          return { code: 0, stdout: 'refs/remotes/origin/main\n' }
        }
        if (cmd === 'git' && args[0] === 'merge-base') {
          return { code: 0, stdout: '' }
        }
        if (cmd === 'gh' && args[1] === 'list') {
          listCalls += 1
          if (listCalls === 1) {
            return { code: 0, stdout: JSON.stringify([{ databaseId: 100 }]) }
          }
          if (listCalls === 2) {
            return { code: 0, stdout: 'not-json' }
          }
          if (listCalls === 3) {
            return { code: 0, stdout: '' }
          }
          return { code: 0, stdout: JSON.stringify([{ databaseId: 100 }]) }
        }
        return { code: 0, stdout: '' }
      },
    }),
    distTag: 'latest',
    dryRun: false,
  })
  assert.equal(pollTimeout.status, 'failed')
  assert.match(pollTimeout.detail, /no new run appeared in `gh run list`/)
  assert.equal(listCalls, 25)

  // 2. New run appears, watch fails.
  let watchPoll = 0
  const watchFail = await runStagePublish({
    cwd,
    deps: makeOriginDeps({
      runCapture: async (cmd, args) => {
        if (cmd === 'git' && args[0] === 'rev-parse') {
          return { code: 0, stdout: `${SHA_A}\n` }
        }
        if (cmd === 'git' && args[0] === 'symbolic-ref') {
          return { code: 0, stdout: 'refs/remotes/origin/main\n' }
        }
        if (cmd === 'git' && args[0] === 'merge-base') {
          return { code: 0, stdout: '' }
        }
        if (cmd === 'gh' && args[1] === 'list') {
          watchPoll += 1
          return {
            code: 0,
            stdout: JSON.stringify([{ databaseId: watchPoll === 1 ? 10 : 20 }]),
          }
        }
        return { code: 0, stdout: '' }
      },
      runInherit: async (_cmd, args) => (args[0] === 'run' ? 9 : 0),
    }),
    distTag: 'latest',
    dryRun: false,
  })
  assert.equal(watchFail.status, 'failed')
  assert.match(watchFail.detail, /publish-npm\.yml run 20 FAILED.*exited 9/)

  // 3. New run appears, watch succeeds, headSha variants: valid sha, non-zero exit, invalid JSON, bad sha.
  for (const viewResult of [
    {
      expectSha: SHA_B,
      pattern: new RegExp(`staged from commit ${SHA_B.slice(0, 12)}`),
      response: { code: 0, stdout: JSON.stringify({ headSha: SHA_B }) },
    },
    {
      expectSha: undefined,
      pattern: /staged commit UNKNOWN/,
      response: { code: 1, stdout: '' },
    },
    {
      expectSha: undefined,
      pattern: /staged commit UNKNOWN/,
      response: { code: 0, stdout: '{bad-json' },
    },
    {
      expectSha: undefined,
      pattern: /staged commit UNKNOWN/,
      response: { code: 0, stdout: '' },
    },
  ]) {
    let poll = 0
    const passed = await runStagePublish({
      cwd,
      deps: makeOriginDeps({
        runCapture: async (cmd, args) => {
          if (cmd === 'git' && args[0] === 'rev-parse') {
            return { code: 0, stdout: `${SHA_A}\n` }
          }
          if (cmd === 'git' && args[0] === 'symbolic-ref') {
            return { code: 0, stdout: 'refs/remotes/origin/main\n' }
          }
          if (cmd === 'git' && args[0] === 'merge-base') {
            return { code: 0, stdout: '' }
          }
          if (cmd === 'gh' && args[1] === 'list') {
            poll += 1
            return {
              code: 0,
              stdout: JSON.stringify(poll === 1 ? [] : [{ databaseId: 55 }]),
            }
          }
          if (cmd === 'gh' && args[1] === 'view') {
            return viewResult.response
          }
          return { code: 0, stdout: '' }
        },
      }),
      distTag: 'next',
      dryRun: false,
    })
    assert.equal(passed.status, 'passed')
    assert.equal(passed.stagedSha, viewResult.expectSha)
    assert.match(passed.detail, viewResult.pattern)
  }
})
