import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DRY_PACK_STRATEGIES,
  DRY_PACK_TMP_PREFIX,
  dryPackArgs,
  expectsArtifact,
  makeDryPackDir,
  needsStagedCopy,
  planDryPack,
  runChannelDryRun,
  type DryPackStrategy,
} from '../../../../.vowen/scripts/registry/dry-pack.mts'

test('planDryPack filters unknown channels, deduplicates, and preserves canonical order', () => {
  assert.deepEqual(planDryPack([]), [])
  assert.deepEqual(planDryPack(['unknown-channel', 'docker-hub']), [])

  const planned = planDryPack([
    'go-registry',
    'brew-tap',
    'unknown',
    'github-release',
    'crates-registry',
    'npm-registry',
    'npm-registry',
  ])

  assert.deepEqual(
    planned.map(s => s.channel),
    [
      'npm-registry',
      'crates-registry',
      'github-release',
      'brew-tap',
      'go-registry',
    ],
  )
  assert.equal(planned[0], DRY_PACK_STRATEGIES['npm-registry'])
})

test('dryPackArgs appends destinationFlag when defined and leaves original command immutable', () => {
  const npmStrategy = DRY_PACK_STRATEGIES['npm-registry']
  const npmCmd = npmStrategy.commands[0]!
  const npmArgs = dryPackArgs(npmCmd, npmStrategy, '/tmp/out')
  assert.deepEqual(npmArgs, [
    'pack',
    '--config.ignore-scripts=true',
    '--pack-destination',
    '/tmp/out',
  ])
  assert.deepEqual(npmCmd.args, ['pack', '--config.ignore-scripts=true'])

  const goStrategy = DRY_PACK_STRATEGIES['go-registry']
  const goCmd = goStrategy.commands[0]!
  const goArgs = dryPackArgs(goCmd, goStrategy, '/tmp/out')
  assert.deepEqual(goArgs, ['mod', 'verify'])
  assert.notEqual(goArgs, goCmd.args)
})

test('needsStagedCopy and expectsArtifact classify pack, build, and attest strategies', () => {
  assert.equal(needsStagedCopy(DRY_PACK_STRATEGIES['npm-registry']), false)
  assert.equal(needsStagedCopy(DRY_PACK_STRATEGIES['go-registry']), false)
  assert.equal(needsStagedCopy(DRY_PACK_STRATEGIES['brew-tap']), false)

  const unredirectedPack: DryPackStrategy = {
    channel: 'npm-registry',
    commands: [{ args: ['pack'], cmd: 'npm' }],
    dependsOn: undefined,
    destinationFlag: undefined,
    kind: 'pack',
    why: 'test unredirected pack',
  }
  assert.equal(needsStagedCopy(unredirectedPack), true)

  assert.equal(expectsArtifact(DRY_PACK_STRATEGIES['npm-registry']), true)
  assert.equal(expectsArtifact(DRY_PACK_STRATEGIES['crates-registry']), true)
  assert.equal(expectsArtifact(DRY_PACK_STRATEGIES['github-release']), true)
  assert.equal(expectsArtifact(DRY_PACK_STRATEGIES['go-registry']), false)
  assert.equal(expectsArtifact(DRY_PACK_STRATEGIES['brew-tap']), false)
})

test('makeDryPackDir creates a tmpdir with DRY_PACK_TMP_PREFIX', t => {
  const dir = makeDryPackDir()
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(existsSync(dir), true)
  assert.equal(path.dirname(dir), os.tmpdir())
  assert.equal(path.basename(dir).startsWith(DRY_PACK_TMP_PREFIX), true)
})

test('runChannelDryRun succeeds for pack strategy when artifacts are produced', async () => {
  const calls: Array<{ args: readonly string[]; cmd: string; cwd: string }> = []
  const listedDirs: string[] = []

  const result = await runChannelDryRun(DRY_PACK_STRATEGIES['npm-registry'], {
    destDir: '/tmp/dest',
    exec: async (cmd, args, cwd) => {
      calls.push({ args, cmd, cwd })
      return { code: 0, stdout: 'vowen-1.0.0.tgz\n' }
    },
    listArtifacts: dir => {
      listedDirs.push(dir)
      return ['vowen-1.0.0.tgz']
    },
    repoDir: '/tmp/repo',
  })

  assert.deepEqual(calls, [
    {
      args: [
        'pack',
        '--config.ignore-scripts=true',
        '--pack-destination',
        '/tmp/dest',
      ],
      cmd: 'pnpm',
      cwd: '/tmp/repo',
    },
  ])
  assert.deepEqual(listedDirs, ['/tmp/dest'])
  assert.deepEqual(result, {
    channel: 'npm-registry',
    detail: 'packed vowen-1.0.0.tgz',
    kind: 'pack',
    ok: true,
  })
})

test('runChannelDryRun fails for pack strategy when command exits 0 without artifacts', async () => {
  const result = await runChannelDryRun(
    DRY_PACK_STRATEGIES['crates-registry'],
    {
      destDir: '/tmp/empty-dest',
      exec: async () => ({ code: 0, stdout: '' }),
      listArtifacts: () => [],
      repoDir: '/tmp/repo',
    },
  )

  assert.deepEqual(result, {
    channel: 'crates-registry',
    detail: 'commands exited 0 but produced no artifact in /tmp/empty-dest',
    kind: 'pack',
    ok: false,
  })
})

test('runChannelDryRun stops at first non-zero command and skips later commands and artifact listing', async () => {
  const calls: string[] = []
  let listed = false

  const firstFail = await runChannelDryRun(DRY_PACK_STRATEGIES['go-registry'], {
    destDir: '/tmp/dest',
    exec: async (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`)
      return { code: 2, stdout: '' }
    },
    listArtifacts: () => {
      listed = true
      return []
    },
    repoDir: '/tmp/repo',
  })

  assert.deepEqual(calls, ['go mod verify'])
  assert.equal(listed, false)
  assert.deepEqual(firstFail, {
    channel: 'go-registry',
    detail: '`go mod verify` exited 2',
    kind: 'build',
    ok: false,
  })

  const secondCalls: string[] = []
  const secondFail = await runChannelDryRun(DRY_PACK_STRATEGIES['brew-tap'], {
    destDir: '/tmp/dest',
    exec: async (cmd, args) => {
      secondCalls.push(`${cmd} ${args.join(' ')}`)
      return { code: secondCalls.length === 2 ? 1 : 0, stdout: '' }
    },
    listArtifacts: () => [],
    repoDir: '/tmp/repo',
  })

  assert.deepEqual(secondCalls, ['brew audit --cask', 'brew fetch --cask'])
  assert.deepEqual(secondFail, {
    channel: 'brew-tap',
    detail: '`brew fetch --cask` exited 1',
    kind: 'attest',
    ok: false,
  })
})

test('runChannelDryRun succeeds for build and attest strategies without listing artifacts', async () => {
  let listed = false

  const buildResult = await runChannelDryRun(
    DRY_PACK_STRATEGIES['go-registry'],
    {
      destDir: '/tmp/dest',
      exec: async () => ({ code: 0, stdout: '' }),
      listArtifacts: () => {
        listed = true
        return []
      },
      repoDir: '/tmp/repo',
    },
  )

  assert.equal(listed, false)
  assert.deepEqual(buildResult, {
    channel: 'go-registry',
    detail: 'build proof passed',
    kind: 'build',
    ok: true,
  })

  const attestResult = await runChannelDryRun(DRY_PACK_STRATEGIES['brew-tap'], {
    destDir: '/tmp/dest',
    exec: async () => ({ code: 0, stdout: '' }),
    listArtifacts: () => {
      listed = true
      return []
    },
    repoDir: '/tmp/repo',
  })

  assert.equal(listed, false)
  assert.deepEqual(attestResult, {
    channel: 'brew-tap',
    detail: 'attest proof passed',
    kind: 'attest',
    ok: true,
  })
})
