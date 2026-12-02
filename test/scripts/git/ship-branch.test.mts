import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  SHIP_BRANCH_STATES,
  main,
  parseShipBranchArgs,
  runShipBranch,
  scriptMeta,
} from '../../../scripts/git/ship-branch.mts'
import type { ShipBranchDeps } from '../../../scripts/git/ship-branch.mts'

function makeFakeDeps(config: {
  dirty?: boolean
  commitCount?: number
  rootSha?: string
  branch?: string
  headSha?: string
  localOriginSha?: string | null
  remoteOriginSha?: string | null
  failStep?: string
}): { deps: ShipBranchDeps; executed: string[] } {
  const executed: string[] = []
  const head = config.headSha ?? 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const root = config.rootSha ?? '1111111111111111111111111111111111111111'
  const branch = config.branch ?? 'main'
  const deps: ShipBranchDeps = {
    capture: (_cmd, args) => {
      const joined = args.join(' ')
      if (joined === 'status --porcelain') {
        return {
          status: 0,
          stdout: config.dirty ? ' M src/index.ts\n' : '',
          stderr: '',
        }
      }
      if (joined === 'rev-list --count HEAD') {
        return {
          status: 0,
          stdout: `${config.commitCount ?? 1}\n`,
          stderr: '',
        }
      }
      if (joined === 'rev-list --max-parents=0 HEAD') {
        return { status: 0, stdout: `${root}\n`, stderr: '' }
      }
      if (joined === 'rev-parse --abbrev-ref HEAD') {
        return { status: 0, stdout: `${branch}\n`, stderr: '' }
      }
      if (joined === 'rev-parse HEAD') {
        return { status: 0, stdout: `${head}\n`, stderr: '' }
      }
      if (joined === `rev-parse --verify refs/remotes/origin/${branch}`) {
        return config.localOriginSha
          ? { status: 0, stdout: `${config.localOriginSha}\n`, stderr: '' }
          : { status: 128, stdout: '', stderr: 'not found' }
      }
      if (joined === `ls-remote --heads origin refs/heads/${branch}`) {
        return config.remoteOriginSha
          ? {
              status: 0,
              stdout: `${config.remoteOriginSha}\trefs/heads/${branch}\n`,
              stderr: '',
            }
          : { status: 0, stdout: '', stderr: '' }
      }
      return { status: 0, stdout: '', stderr: '' }
    },
    exec: (cmd, args) => {
      const full = `${cmd} ${args.join(' ')}`
      executed.push(full)
      return config.failStep && full.includes(config.failStep) ? 1 : 0
    },
  }
  return { deps, executed }
}

test('ship-branch scriptMeta has describe, help, json, and intents', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, true)
  assert.ok(Array.isArray(scriptMeta.intents) && scriptMeta.intents.length > 0)
})

test('ship-branch --dry-run --json outputs planned steps without mutating', () => {
  const res = spawnSync(
    'node',
    [
      'scripts/git/ship-branch.mts',
      '--message',
      'test: dry run',
      '--no-push',
      '--dry-run',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout.trim()) as {
    ok: boolean
    dryRun: boolean
    squash: boolean
    pushed: boolean
    noop: boolean
    steps: string[]
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.dryRun, true)
  assert.equal(parsed.squash, false)
  assert.equal(parsed.pushed, false)
  if (!parsed.noop) {
    assert.ok(parsed.steps.some(s => s.includes('git commit -m test: dry run')))
  }
})

test('ship-branch main() returns 0 in --dry-run mode', () => {
  const code = main(['--dry-run', '--no-push'])
  assert.equal(code, 0)
})

test('clean tree + 1 commit transitions to noop', () => {
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const { deps, executed } = makeFakeDeps({
    dirty: false,
    commitCount: 1,
    headSha: head,
    localOriginSha: head,
    remoteOriginSha: head,
  })
  const result = runShipBranch(
    parseShipBranchArgs(['--squash', '--root']),
    deps,
  )
  assert.equal(result.ok, true)
  assert.equal(result.state, SHIP_BRANCH_STATES.NOOP)
  assert.equal(result.noop, true)
  assert.deepEqual(result.steps, [])
  assert.deepEqual(executed, [])
})

test('clean tree + >1 commits + --squash --root goes straight to reset --soft + commit --amend', () => {
  const root = '1111111111111111111111111111111111111111'
  const { deps, executed } = makeFakeDeps({
    dirty: false,
    commitCount: 4,
    rootSha: root,
    localOriginSha: root,
    remoteOriginSha: root,
  })
  const result = runShipBranch(
    parseShipBranchArgs(['--squash', '--root', '--message', 'feat: squashed']),
    deps,
  )
  assert.equal(result.ok, true)
  assert.equal(result.state, SHIP_BRANCH_STATES.DONE)
  assert.deepEqual(executed, [
    `git reset --soft ${root}`,
    'git commit --amend -m feat: squashed',
    'git push --force-with-lease',
  ])
})

test('dirty tree + 1 commit + --squash --root runs lint:fix, add -A, commit --amend directly', () => {
  const root = '1111111111111111111111111111111111111111'
  const { deps, executed } = makeFakeDeps({
    dirty: true,
    commitCount: 1,
    rootSha: root,
    localOriginSha: root,
    remoteOriginSha: root,
  })
  const result = runShipBranch(
    parseShipBranchArgs(['--squash', '--root', '--no-edit', '--no-push']),
    deps,
  )
  assert.equal(result.ok, true)
  assert.equal(result.state, SHIP_BRANCH_STATES.DONE)
  assert.deepEqual(executed, [
    'pnpm run lint:fix',
    'git add -A',
    'git commit --amend --no-edit',
  ])
})

test('pre-flight origin drift check blocks force-with-lease push', () => {
  const { deps, executed } = makeFakeDeps({
    dirty: true,
    commitCount: 2,
    localOriginSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    remoteOriginSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  })
  const result = runShipBranch(
    parseShipBranchArgs(['--squash', '--root', '--no-edit']),
    deps,
  )
  assert.equal(result.ok, false)
  assert.equal(result.state, SHIP_BRANCH_STATES.PREFLIGHT_FAILED)
  assert.match(result.error ?? '', /drifted/u)
  assert.deepEqual(executed, [])
})

test('clean tree + >1 commits + --squash --no-edit reuses ORIG_HEAD after reset --soft origin/main', () => {
  const { deps, executed } = makeFakeDeps({
    dirty: false,
    commitCount: 3,
  })
  const result = runShipBranch(
    parseShipBranchArgs(['--squash', '--no-edit', '--no-push']),
    deps,
  )
  assert.equal(result.ok, true)
  assert.equal(result.state, SHIP_BRANCH_STATES.DONE)
  assert.deepEqual(executed, [
    'git reset --soft origin/main',
    'git commit --reuse-message=ORIG_HEAD',
  ])
})

test('step failure transitions state machine to failed', () => {
  const { deps } = makeFakeDeps({
    dirty: true,
    commitCount: 1,
    failStep: 'pnpm run lint:fix',
  })
  const result = runShipBranch(
    parseShipBranchArgs(['--no-push', '--message', 'chore: fail']),
    deps,
  )
  assert.equal(result.ok, false)
  assert.equal(result.state, SHIP_BRANCH_STATES.FAILED)
  assert.equal(result.failed, 'pnpm run lint:fix')
})
