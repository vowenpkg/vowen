import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type {
  Analysis,
  Contract,
  WorkItem,
} from '../../../../../.vowen/scripts/lockstep/assist/contract.mts'
import { prepare } from '../../../../../.vowen/scripts/lockstep/assist/prepare.mts'
import {
  trustedChecks,
  verify,
} from '../../../../../.vowen/scripts/lockstep/assist/verify.mts'

function runGit(cwd: string, args: string[]): string {
  const result = nodeSpawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function initGitRepo(dir: string): void {
  runGit(dir, ['init', '--quiet'])
  runGit(dir, ['config', 'user.email', 'test@example.com'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])
}

function setupVerifyRepo(t: test.TestContext): {
  contract: Contract
  input: WorkItem
  repo: string
} {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-verify-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const repo = path.join(root, 'repo')
  const upstream = path.join(repo, 'upstream', 'dep')
  mkdirSync(path.join(repo, 'src'), { recursive: true })
  mkdirSync(path.join(repo, 'test'), { recursive: true })
  mkdirSync(upstream, { recursive: true })

  initGitRepo(upstream)
  writeFileSync(path.join(upstream, 'mod.js'), 'export const v = 1\n')
  runGit(upstream, ['add', '.'])
  runGit(upstream, ['commit', '--quiet', '-m', 'base'])
  const baseSha = runGit(upstream, ['rev-parse', 'HEAD'])

  writeFileSync(path.join(upstream, 'mod.js'), 'export const v = 2\n')
  runGit(upstream, ['add', '.'])
  runGit(upstream, ['commit', '--quiet', '-m', 'target'])
  const targetSha = runGit(upstream, ['rev-parse', 'HEAD'])

  initGitRepo(repo)
  writeFileSync(path.join(repo, 'src', 'impl.mts'), 'export const v = 1\n')
  writeFileSync(path.join(repo, 'test', 'impl.test.mts'), 'const ok = true\n')
  writeFileSync(
    path.join(repo, 'lockstep.json'),
    JSON.stringify({
      upstreams: {
        dep: { submodule: 'upstream/dep', repo: 'https://example.com/dep.git' },
      },
      rows: [
        {
          kind: 'version-pin',
          id: 'pin-dep',
          upstream: 'dep',
          pinned_sha: targetSha,
          materialization: 'sparse',
          sparse_cone: ['mod.js'],
          upgrade_policy: 'track-latest',
        },
        {
          kind: 'file-fork',
          id: 'fork-row',
          upstream: 'dep',
          local: 'src/impl.mts',
          upstream_path: 'mod.js',
          forked_at_sha: baseSha,
          conformance_test: 'test/impl.test.mts',
          deviations: ['esm'],
        },
      ],
    }),
    'utf8',
  )
  runGit(repo, ['add', 'src/impl.mts', 'test/impl.test.mts', 'lockstep.json'])
  runGit(repo, ['commit', '--quiet', '-m', 'init repo'])

  const input = prepare({ repo, row: 'fork-row' })
  const contract: Contract = {
    parseLockstepInput: value => value as WorkItem,
    validateLockstepAnalysis: (_in, value) => value as Analysis,
  }
  return { contract, input, repo }
}

test('trustedChecks validates count and nonempty null-free string arrays', () => {
  assert.throws(
    () => trustedChecks('not-array'),
    /Provide 1–16 trusted command arrays/,
  )
  assert.throws(() => trustedChecks([]), /Provide 1–16 trusted command arrays/)
  assert.throws(
    () => trustedChecks(Array.from({ length: 17 }, () => ['echo'])),
    /Provide 1–16 trusted command arrays/,
  )
  assert.throws(
    () => trustedChecks(['echo']),
    /Each trusted check must be a nonempty/,
  )
  assert.throws(
    () => trustedChecks([[]]),
    /Each trusted check must be a nonempty/,
  )
  assert.throws(
    () => trustedChecks([[123]]),
    /Each trusted check must be a nonempty/,
  )
  assert.throws(
    () => trustedChecks([['']]),
    /Each trusted check must be a nonempty/,
  )
  assert.throws(
    () => trustedChecks([['echo\0bad']]),
    /Each trusted check must be a nonempty/,
  )

  assert.deepEqual(trustedChecks([['node', '-v']]), [['node', '-v']])
})

test('verify returns early when verdict is not port and validates patch safety rules', async t => {
  const { contract, input, repo } = setupVerifyRepo(t)

  const noChange = await verify(
    {
      repo,
      input,
      result: { verdict: 'no-change', facts: [], patches: [], questions: [] },
      checks: [['node', '-v']],
      timeoutMs: 5000,
    },
    contract,
  )
  assert.equal(noChange.verified, false)
  assert.equal(noChange.verdict, 'no-change')
  assert.deepEqual(noChange.checks, [])

  await assert.rejects(
    verify(
      {
        repo,
        input,
        result: {
          verdict: 'port',
          facts: [],
          patches: [{ path: 'src/impl.mts', patch: 'bad patch' }],
          questions: [],
        },
        checks: [['node', '-v']],
        timeoutMs: 5000,
      },
      contract,
    ),
    /Each patch must update or add exactly one ordinary file/,
  )

  await assert.rejects(
    verify(
      {
        repo,
        input,
        result: {
          verdict: 'port',
          facts: [],
          patches: [
            {
              path: 'src/impl.mts',
              patch: [
                '--- a/src/impl.mts',
                '+++ b/src/impl.mts',
                'new mode 100755',
                '@@ -1 +1 @@',
                '-export const v = 1',
                '+export const v = 2',
              ].join('\n'),
            },
          ],
          questions: [],
        },
        checks: [['node', '-v']],
        timeoutMs: 5000,
      },
      contract,
    ),
    /Renames, modes, deletions, and binary patches require manual review/,
  )

  await assert.rejects(
    verify(
      {
        repo,
        input,
        result: {
          verdict: 'port',
          facts: [],
          patches: [
            {
              path: 'test/impl.test.mts',
              patch: [
                '--- a/test/impl.test.mts',
                '+++ b/test/impl.test.mts',
                '@@ -1 +1 @@',
                '-const ok = true',
                '+const ok = false',
              ].join('\n'),
            },
          ],
          questions: [],
        },
        checks: [['node', '-v']],
        timeoutMs: 5000,
      },
      contract,
    ),
    /Automated test patches must be additive/,
  )

  await assert.rejects(
    verify(
      {
        repo,
        input: { ...input, truncated: true },
        result: {
          verdict: 'port',
          facts: [],
          patches: [
            {
              path: 'src/impl.mts',
              patch: [
                '--- a/src/impl.mts',
                '+++ b/src/impl.mts',
                '@@ -1 +1 @@',
                '-export const v = 1',
                '+export const v = 2',
                '',
              ].join('\n'),
            },
          ],
          questions: [],
        },
        checks: [['node', '-v']],
        timeoutMs: 5000,
      },
      contract,
    ),
    /Evidence is stale/,
  )
})

test('verify applies patches in isolated workspace and reports passing, failing, and errored checks', async t => {
  const { contract, input, repo } = setupVerifyRepo(t)

  const validPatches = [
    {
      path: 'src/impl.mts',
      patch: [
        '--- a/src/impl.mts',
        '+++ b/src/impl.mts',
        '@@ -1 +1 @@',
        '-export const v = 1',
        '+export const v = 2',
        '',
      ].join('\n'),
    },
    {
      path: 'test/impl.test.mts',
      patch: [
        '--- a/test/impl.test.mts',
        '+++ b/test/impl.test.mts',
        '@@ -1 +1,2 @@',
        ' const ok = true',
        '+const added = 2',
        '',
      ].join('\n'),
    },
  ]

  const passed = await verify(
    {
      repo,
      input,
      result: {
        verdict: 'port',
        facts: [],
        patches: validPatches,
        questions: [],
      },
      checks: [
        [
          process.execPath,
          '-e',
          'const fs=require("fs"); if(!fs.readFileSync("src/impl.mts","utf8").includes("v = 2")) process.exit(1); console.log("verified")',
        ],
      ],
      timeoutMs: 10_000,
    },
    contract,
  )
  assert.equal(passed.verified, true)
  assert.equal(passed.verdict, 'port')
  assert.equal(passed.checks.length, 1)
  assert.equal(passed.checks[0]?.exitCode, 0)
  assert.match(passed.checks[0]?.stdout ?? '', /verified/)

  const failed = await verify(
    {
      repo,
      input,
      result: {
        verdict: 'port',
        facts: [],
        patches: validPatches,
        questions: [],
      },
      checks: [
        [process.execPath, '-e', 'console.error("bad"); process.exit(2)'],
        ['nonexistent-lockstep-check-bin-xyz'],
      ],
      timeoutMs: 10_000,
    },
    contract,
  )
  assert.equal(failed.verified, false)
  assert.equal(failed.checks[0]?.exitCode, 2)
  assert.match(failed.checks[0]?.stderr ?? '', /bad/)
  assert.equal(failed.checks[1]?.exitCode, null)
  assert.ok(failed.checks[1]?.error)
})
