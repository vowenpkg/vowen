import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { resolveDeps } from '../../../../../.vowen/scripts/release/pipeline/deps.mts'
import type { RunnerDeps } from '../../../../../.vowen/scripts/release/pipeline/deps.mts'
import {
  headIsOnOrigin,
  parsePorcelainStatus,
  preflightCheckStep,
  preflightSteps,
  runCiGate,
  runCoverGate,
  runExportsGate,
  runFilesGate,
  runPreflight,
} from '../../../../../.vowen/scripts/release/pipeline/gate-runners.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gate-runners-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

const VALID_CI_WORKFLOW = `
jobs:
  check:
    name: check
  test:
    name: test (\${{ matrix.os }})
    strategy:
      matrix:
        os: [ubuntu-latest]
`

const SHA_A = 'a'.repeat(40)

test('preflightSteps and preflightCheckStep locate the check step dynamically', () => {
  const steps = preflightSteps()
  assert.equal(steps.length, 6)
  assert.deepEqual(steps[0], ['pnpm', ['run', 'update']])
  assert.deepEqual(steps[1], ['pnpm', ['install']])
  assert.deepEqual(steps[2], ['node', ['.vowen/scripts/build/hook-bundle.mts']])
  assert.equal(steps[3]?.[0], 'mise')
  assert.match(steps[3]?.[1]?.[1] ?? '', /^node@.+/)
  assert.deepEqual(steps[4], ['pnpm', ['run', 'check', '--all']])
  assert.deepEqual(steps[5], [
    'node',
    ['.vowen/scripts/npm/publish/run-cli.mts', '--dry-run'],
  ])
  assert.equal(preflightCheckStep(steps), 4)
})

test('runPreflight handles dry-run and full pass/fail paths', async t => {
  const cwd = makeTempRepo(t)
  const calls: Array<{ args: string[]; cmd: string; cwd: string }> = []
  const deps: RunnerDeps = {
    runInherit: async (cmd, args, dir) => {
      calls.push({ args, cmd, cwd: dir })
      return 0
    },
  }

  const dryPass = await runPreflight({ cwd, deps, dryRun: true })
  assert.equal(dryPass.status, 'passed')
  assert.match(dryPass.detail, /dry-run skipped/)
  assert.deepEqual(calls, [
    { args: ['run', 'check', '--all'], cmd: 'pnpm', cwd },
  ])

  const dryFail = await runPreflight({
    cwd,
    deps: {
      runInherit: async () => 2,
    },
    dryRun: true,
  })
  assert.equal(dryFail.status, 'failed')
  assert.match(dryFail.detail, /`pnpm run check --all` \(exit 2\)/)
  assert.match(dryFail.detail, /step 5\/6/)

  calls.length = 0
  const fullPass = await runPreflight({ cwd, deps, dryRun: false })
  assert.equal(fullPass.status, 'passed')
  assert.match(fullPass.detail, /update, install, and check --all green/)
  assert.equal(calls.length, 6)

  calls.length = 0
  const stepFail = await runPreflight({
    cwd,
    deps: {
      runInherit: async (cmd, args, dir) => {
        calls.push({ args, cmd, cwd: dir })
        return calls.length === 2 ? 7 : 0
      },
    },
    dryRun: false,
  })
  assert.equal(stepFail.status, 'failed')
  assert.match(stepFail.detail, /`pnpm install` \(exit 7\)/)
  assert.match(stepFail.detail, /step 2\/6/)
  assert.equal(calls.length, 2)
})

test('runCoverGate covers skip, dry-run, failure, build rebuild, and badge refresh paths', async t => {
  // 1. No coverage script declared -> skipped.
  const noScriptDir = makeTempRepo(t)
  assert.deepEqual(await runCoverGate({ cwd: noScriptDir, dryRun: false }), {
    detail:
      'no coverage script (cover/coverage/test:cover) declared — coverage + badge refresh skipped',
    status: 'passed',
  })

  // 2. Dry-run skips cover + badge refresh.
  const dryDir = makeTempRepo(t)
  writeFileSync(
    path.join(dryDir, 'package.json'),
    JSON.stringify({ scripts: { cover: 'node cover.mjs' } }),
  )
  const dryRes = await runCoverGate({ cwd: dryDir, dryRun: true })
  assert.equal(dryRes.status, 'passed')
  assert.match(dryRes.detail, /\[dry-run\] skipped `pnpm run cover`/)

  // 3. Cover command fails.
  const coverFail = await runCoverGate({
    cwd: dryDir,
    deps: { runInherit: async () => 3 },
    dryRun: false,
  })
  assert.equal(coverFail.status, 'failed')
  assert.match(coverFail.detail, /`pnpm run cover` exited 3/)

  // 4. Cover passes, no build script, no README -> badge refresh skipped.
  const noBuildNoReadme = await runCoverGate({
    cwd: dryDir,
    deps: { runInherit: async () => 0 },
    dryRun: false,
  })
  assert.equal(noBuildNoReadme.status, 'passed')
  assert.match(noBuildNoReadme.detail, /badge refresh skipped/)

  // 5. Build script present -> rebuild failure fails stage.
  const buildDir = makeTempRepo(t)
  writeFileSync(
    path.join(buildDir, 'package.json'),
    JSON.stringify({
      scripts: { build: 'node build.mjs', coverage: 'node cov.mjs' },
    }),
  )
  const buildFail = await runCoverGate({
    cwd: buildDir,
    deps: {
      runInherit: async (_cmd, args) => (args[1] === 'build' ? 4 : 0),
    },
    dryRun: false,
  })
  assert.equal(buildFail.status, 'failed')
  assert.match(buildFail.detail, /plain rebuild after coverage exited 4/)

  // 6. README present without coverage badge -> skipped.
  writeFileSync(path.join(buildDir, 'README.md'), '# Hello\n')
  const noBadgeRes = await runCoverGate({
    cwd: buildDir,
    deps: { runInherit: async () => 0 },
    dryRun: false,
  })
  assert.equal(noBadgeRes.status, 'passed')
  assert.match(noBadgeRes.detail, /README carries no coverage badge/)

  // 7. README carries badge, badge refresh fails -> failed.
  writeFileSync(
    path.join(buildDir, 'README.md'),
    '# Hello\n![Coverage](assets/coverage.svg)\n',
  )
  const badgeFail = await runCoverGate({
    cwd: buildDir,
    deps: {
      runInherit: async cmd => (cmd === 'node' ? 5 : 0),
    },
    dryRun: false,
  })
  assert.equal(badgeFail.status, 'failed')
  assert.match(badgeFail.detail, /gen\/coverage-badge\.mts exited 5/)

  // 8. README carries badge, cover + build + badge all pass.
  const calls: Array<{ args: string[]; cmd: string }> = []
  const allPass = await runCoverGate({
    cwd: buildDir,
    deps: {
      runInherit: async (cmd, args) => {
        calls.push({ args, cmd })
        return 0
      },
    },
    dryRun: false,
  })
  assert.equal(allPass.status, 'passed')
  assert.match(allPass.detail, /coverage badge refreshed/)
  assert.deepEqual(calls, [
    { args: ['run', 'coverage'], cmd: 'pnpm' },
    { args: ['run', 'build'], cmd: 'pnpm' },
    { args: ['.vowen/scripts/gen/coverage-badge.mts'], cmd: 'node' },
  ])

  // 9. hasBuildScript defensive paths: package.json deleted or corrupted during cover.
  const deletedPkgDir = makeTempRepo(t)
  writeFileSync(
    path.join(deletedPkgDir, 'package.json'),
    JSON.stringify({ scripts: { cover: 'node c.mjs' } }),
  )
  const deletedPkgRes = await runCoverGate({
    cwd: deletedPkgDir,
    deps: {
      runInherit: async () => {
        rmSync(path.join(deletedPkgDir, 'package.json'))
        return 0
      },
    },
    dryRun: false,
  })
  assert.equal(deletedPkgRes.status, 'passed')

  const invalidPkgDir = makeTempRepo(t)
  writeFileSync(
    path.join(invalidPkgDir, 'package.json'),
    JSON.stringify({ scripts: { cover: 'node c.mjs' } }),
  )
  const invalidPkgRes = await runCoverGate({
    cwd: invalidPkgDir,
    deps: {
      runInherit: async () => {
        writeFileSync(path.join(invalidPkgDir, 'package.json'), '{bad json')
        return 0
      },
    },
    dryRun: false,
  })
  assert.equal(invalidPkgRes.status, 'passed')
})

test('runExportsGate covers opt-in, dry-run, gen failure, check failure, and pass', async t => {
  const plainDir = makeTempRepo(t)
  const plainCalls: string[][] = []
  const plainPass = await runExportsGate({
    cwd: plainDir,
    deps: {
      runInherit: async (_cmd, args) => {
        plainCalls.push(args)
        return 0
      },
    },
    dryRun: false,
  })
  assert.deepEqual(plainPass, {
    detail: 'exports map ↔ public files agree',
    status: 'passed',
  })
  assert.deepEqual(plainCalls, [
    ['.vowen/scripts/check/public-files-are-exported.mts', '--quiet'],
  ])

  const checkFail = await runExportsGate({
    cwd: plainDir,
    deps: { runInherit: async () => 2 },
    dryRun: true,
  })
  assert.equal(checkFail.status, 'failed')
  assert.match(
    checkFail.detail,
    /public-files-are-exported check failed \(exit 2\)/,
  )

  const optedDir = makeTempRepo(t)
  mkdirSync(path.join(optedDir, 'scripts/repo'), { recursive: true })
  writeFileSync(
    path.join(optedDir, 'scripts/repo/package-exports.config.mts'),
    'export default {}\n',
  )

  const dryOptedCalls: string[][] = []
  const dryOptedPass = await runExportsGate({
    cwd: optedDir,
    deps: {
      runInherit: async (_cmd, args) => {
        dryOptedCalls.push(args)
        return 0
      },
    },
    dryRun: true,
  })
  assert.equal(dryOptedPass.detail, 'exports map ↔ public files agree')
  assert.equal(dryOptedCalls.length, 1)

  const genFail = await runExportsGate({
    cwd: optedDir,
    deps: { runInherit: async () => 3 },
    dryRun: false,
  })
  assert.equal(genFail.status, 'failed')
  assert.match(genFail.detail, /gen\/package-exports\.mts exited 3/)

  const fullOptedCalls: string[][] = []
  const fullOptedPass = await runExportsGate({
    cwd: optedDir,
    deps: {
      runInherit: async (_cmd, args) => {
        fullOptedCalls.push(args)
        return 0
      },
    },
    dryRun: false,
  })
  assert.deepEqual(fullOptedPass, {
    detail: 'exports regenerated + map ↔ public files agree',
    status: 'passed',
  })
  assert.deepEqual(fullOptedCalls, [
    ['.vowen/scripts/gen/package-exports.mts'],
    ['.vowen/scripts/check/public-files-are-exported.mts', '--quiet'],
  ])
})

test('runFilesGate handles pass and failure', async t => {
  const cwd = makeTempRepo(t)
  assert.deepEqual(
    await runFilesGate({
      cwd,
      deps: { runInherit: async () => 0 },
      dryRun: true,
    }),
    {
      detail: 'pnpm pack tarball inspected — entries clean',
      status: 'passed',
    },
  )

  const failed = await runFilesGate({
    cwd,
    deps: { runInherit: async () => 9 },
    dryRun: false,
  })
  assert.equal(failed.status, 'failed')
  assert.match(failed.detail, /pack-contents-are-clean failed \(exit 9\)/)
})

test('parsePorcelainStatus separates modified, renamed, unmerged, untracked, and ignored paths', () => {
  const stdout = [
    '',
    'ab',
    '?? untracked.txt',
    '!! ignored.log',
    ' M src/mod.mts',
    'M  src/staged.mts',
    'R  old/name.mts -> new/name.mts',
    'UU conflict-u.mts',
    'AA conflict-a.mts',
    'DD conflict-d.mts',
    'DU conflict-du.mts',
  ].join('\r\n')

  assert.deepEqual(parsePorcelainStatus(stdout), {
    modified: ['src/mod.mts', 'src/staged.mts', 'new/name.mts'],
    unmerged: [
      'conflict-u.mts',
      'conflict-a.mts',
      'conflict-d.mts',
      'conflict-du.mts',
    ],
  })
})

test('headIsOnOrigin checks symbolic-ref first and falls back to main/master', async () => {
  const symrefTrue = await headIsOnOrigin(
    SHA_A,
    '/repo',
    resolveDeps({
      runCapture: async (_cmd, args) => {
        if (args[0] === 'symbolic-ref') {
          return { code: 0, stdout: 'refs/remotes/origin/trunk\n' }
        }
        assert.deepEqual(args, [
          'merge-base',
          '--is-ancestor',
          SHA_A,
          'origin/trunk',
        ])
        return { code: 0, stdout: '' }
      },
    }),
  )
  assert.equal(symrefTrue, true)

  const fallbackMaster = await headIsOnOrigin(
    SHA_A,
    '/repo',
    resolveDeps({
      runCapture: async (_cmd, args) => {
        if (args[0] === 'symbolic-ref') {
          return { code: 1, stdout: '' }
        }
        return { code: args[3] === 'origin/master' ? 0 : 1, stdout: '' }
      },
    }),
  )
  assert.equal(fallbackMaster, true)

  const notOnOrigin = await headIsOnOrigin(
    SHA_A,
    '/repo',
    resolveDeps({
      runCapture: async () => ({ code: 1, stdout: '' }),
    }),
  )
  assert.equal(notOnOrigin, false)
})

test('runCiGate handles git errors, unmerged paths, dry-run commits, commit failure, and unpushed HEAD', async t => {
  const cwd = makeTempRepo(t)

  const statusErr = await runCiGate({
    ciTimeoutMs: 1000,
    cwd,
    deps: {
      runCapture: async () => ({ code: 128, stdout: '' }),
    },
    dryRun: false,
  })
  assert.deepEqual(statusErr, {
    detail: 'git status exited 128',
    status: 'failed',
  })

  const unmergedRes = await runCiGate({
    ciTimeoutMs: 1000,
    cwd,
    deps: {
      runCapture: async () => ({ code: 0, stdout: 'UU conflict.ts\n' }),
    },
    dryRun: false,
  })
  assert.equal(unmergedRes.status, 'failed')
  assert.match(unmergedRes.detail, /unmerged paths present \(conflict\.ts\)/)

  const dryModified = await runCiGate({
    ciTimeoutMs: 1000,
    cwd,
    deps: {
      runCapture: async (_cmd, args) => {
        if (args[0] === 'status') {
          return { code: 0, stdout: ' M assets/coverage.svg\n' }
        }
        if (args[0] === 'rev-parse') {
          return { code: 0, stdout: `${SHA_A}\n` }
        }
        if (args[0] === 'add' || args[0] === 'commit') {
          assert.fail('dry-run must not add or commit')
        }
        return { code: 1, stdout: '' }
      },
    },
    dryRun: true,
  })
  assert.equal(dryModified.status, 'blocked')
  assert.match(
    dryModified.detail,
    /\[dry-run\] would commit 1 fixed file\(s\): assets\/coverage\.svg; HEAD aaaaaaaaaaaa is not on the origin default branch/,
  )

  const commitFail = await runCiGate({
    ciTimeoutMs: 1000,
    cwd,
    deps: {
      runCapture: async (_cmd, args) => {
        if (args[0] === 'status') {
          return { code: 0, stdout: ' M a.ts\n' }
        }
        if (args[0] === 'add') {
          return { code: 0, stdout: '' }
        }
        if (args[0] === 'commit') {
          return { code: 1, stdout: 'hook rejected\n' }
        }
        return { code: 0, stdout: '' }
      },
    },
    dryRun: false,
  })
  assert.equal(commitFail.status, 'failed')
  assert.match(
    commitFail.detail,
    /surgical commit of release fixes failed \(exit 1\)/,
  )
  assert.match(commitFail.detail, /Saw: hook rejected/)
})

function makeCiRunCapture(overrides: {
  runList?: () => { code: number; stdout: string }
  runView?: () => { code: number; stdout: string }
  show?: () => { code: number; stdout: string }
  status?: string
}): NonNullable<RunnerDeps['runCapture']> {
  return async (_cmd, args) => {
    if (args[0] === 'status') {
      return { code: 0, stdout: overrides.status ?? '' }
    }
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${SHA_A}\n` }
    }
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stdout: 'refs/remotes/origin/main\n' }
    }
    if (args[0] === 'merge-base') {
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'show') {
      return overrides.show
        ? overrides.show()
        : { code: 0, stdout: VALID_CI_WORKFLOW }
    }
    if (args[0] === 'run' && args[1] === 'list') {
      return overrides.runList ? overrides.runList() : { code: 0, stdout: '[]' }
    }
    if (args[0] === 'run' && args[1] === 'view') {
      return overrides.runView
        ? overrides.runView()
        : { code: 0, stdout: '{"jobs":[]}' }
    }
    return { code: 0, stdout: '' }
  }
}

test('runCiGate covers CI workflow parsing, polling loop, verdicts, and timeouts', async t => {
  const cwd = makeTempRepo(t)

  // 1. Missing/invalid ci-gates.yml
  const missingWorkflow = await runCiGate({
    ciTimeoutMs: 1000,
    cwd,
    deps: {
      runCapture: makeCiRunCapture({
        show: () => ({ code: 128, stdout: '' }),
      }),
    },
    dryRun: false,
  })
  assert.equal(missingWorkflow.status, 'failed')
  assert.match(
    missingWorkflow.detail,
    /CI workflow correctness job mapping is unavailable/,
  )

  // 2. gh run list failure
  const ghListFail = await runCiGate({
    ciTimeoutMs: 1000,
    cwd,
    deps: {
      runCapture: makeCiRunCapture({
        runList: () => ({ code: 1, stdout: '' }),
      }),
    },
    dryRun: false,
  })
  assert.equal(ghListFail.status, 'failed')
  assert.match(ghListFail.detail, /gh run list exited 1/)

  // 3. Invalid JSON from gh run list -> timeout with 'absent'
  const absentTimeout = await runCiGate({
    ciTimeoutMs: -1,
    cwd,
    deps: {
      runCapture: makeCiRunCapture({
        runList: () => ({ code: 0, stdout: '{not-json' }),
      }),
    },
    dryRun: false,
  })
  assert.equal(absentTimeout.status, 'failed')
  assert.match(absentTimeout.detail, /CI still absent/)

  // 4. Empty stdout + pending run -> timeout with 'pending'
  const emptyListTimeout = await runCiGate({
    ciTimeoutMs: -1,
    cwd,
    deps: {
      runCapture: makeCiRunCapture({
        runList: () => ({ code: 0, stdout: '' }),
      }),
    },
    dryRun: false,
  })
  assert.equal(emptyListTimeout.status, 'failed')
  assert.match(emptyListTimeout.detail, /CI still absent/)

  const pendingTimeout = await runCiGate({
    ciTimeoutMs: -1,
    cwd,
    deps: {
      runCapture: makeCiRunCapture({
        runList: () => ({
          code: 0,
          stdout: JSON.stringify([
            {
              attempt: 1,
              databaseId: 42,
              event: 'push',
              headSha: SHA_A,
              status: 'in_progress',
              workflowName: 'ci: gates',
            },
          ]),
        }),
      }),
    },
    dryRun: false,
  })
  assert.equal(pendingTimeout.status, 'failed')
  assert.match(pendingTimeout.detail, /CI still pending/)

  // 5. Invalid run evidence (attempt < 1 or view code != 0)
  const badEvidence = await runCiGate({
    ciTimeoutMs: 5000,
    cwd,
    deps: {
      runCapture: makeCiRunCapture({
        runList: () => ({
          code: 0,
          stdout: JSON.stringify([
            {
              attempt: 0,
              databaseId: 42,
              event: 'push',
              headSha: SHA_A,
              status: 'completed',
              workflowName: 'ci: gates',
            },
          ]),
        }),
      }),
    },
    dryRun: false,
  })
  assert.equal(badEvidence.status, 'failed')
  assert.match(badEvidence.detail, /Required CI job evidence could not be read/)

  // 6. Red verdict
  const redVerdict = await runCiGate({
    ciTimeoutMs: 5000,
    cwd,
    deps: {
      runCapture: makeCiRunCapture({
        runList: () => ({
          code: 0,
          stdout: JSON.stringify([
            {
              attempt: 1,
              databaseId: 42,
              event: 'push',
              headSha: SHA_A,
              status: 'completed',
              workflowName: 'ci: gates',
            },
          ]),
        }),
        runView: () => ({
          code: 0,
          stdout: JSON.stringify({
            jobs: [
              { conclusion: 'failure', name: 'check', status: 'completed' },
              {
                conclusion: 'success',
                name: 'test (ubuntu-latest)',
                status: 'completed',
              },
            ],
          }),
        }),
      }),
    },
    dryRun: false,
  })
  assert.equal(redVerdict.status, 'failed')
  assert.match(redVerdict.detail, /CI red on aaaaaaaaaaaa/)

  // 7. Surgical commit + poll once (pending jobs) -> sleep -> poll twice (green)
  let pollCount = 0
  let sleptMs: number | undefined
  const commitAndGreen = await runCiGate({
    ciTimeoutMs: 60_000,
    cwd,
    deps: {
      runCapture: makeCiRunCapture({
        runList: () => {
          pollCount += 1
          return {
            code: 0,
            stdout: JSON.stringify([
              {
                attempt: 1,
                databaseId: 99,
                event: 'push',
                headSha: SHA_A,
                status: 'completed',
                workflowName: 'ci: gates',
              },
            ]),
          }
        },
        runView: () => ({
          code: 0,
          stdout: JSON.stringify({
            jobs: [
              {
                conclusion: pollCount === 1 ? null : 'success',
                name: 'check',
                status: pollCount === 1 ? 'in_progress' : 'completed',
              },
              {
                conclusion: 'success',
                name: 'test (ubuntu-latest)',
                status: 'completed',
              },
            ],
          }),
        }),
        status: ' M fix.ts\n',
      }),
      sleep: async ms => {
        sleptMs = ms
      },
    },
    dryRun: false,
  })
  assert.equal(sleptMs, 15_000)
  assert.equal(pollCount, 2)
  assert.deepEqual(commitAndGreen, {
    detail: 'committed 1 fixed file(s); CI green on aaaaaaaaaaaa (1 run(s))',
    headSha: SHA_A,
    status: 'passed',
  })
})
