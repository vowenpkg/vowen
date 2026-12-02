import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  main,
  releaseReadiness,
} from '../../../../scripts/audit/automation/release-readiness.mts'

test('release readiness validates repo, requested services, and identifiers', async () => {
  await assert.rejects(releaseReadiness({}), /Use --repo/)
  await assert.rejects(
    releaseReadiness({ repo: 'bad repo', npm: 'pkg' }),
    /Use --repo/,
  )
  await assert.rejects(
    releaseReadiness({ repo: 'owner/repo', npm: '-oops' }),
    /Invalid npm package/,
  )
  await assert.rejects(
    releaseReadiness({
      repo: 'owner/repo',
      crate: 'bad crate',
      checkout: '/tmp',
    }),
    /Specify the crate/,
  )
  await assert.rejects(
    releaseReadiness({ repo: 'owner/repo', crate: 'ok' }),
    /Specify the crate/,
  )
  await assert.rejects(
    releaseReadiness({ repo: 'owner/repo', depot: 'bad/id' }),
    /Invalid Depot/,
  )
})

test('npm branch checks account, publisher match and staged approvals', async () => {
  const output: unknown[][] = []
  let listed = 0
  const result = await releaseReadiness(
    { repo: 'owner/repo', npm: '@scope/pkg' },
    {
      log: (...args: unknown[]) => output.push(args),
      tmpdir: '/tmp',
      resolveNpmStageCommand: () => ({
        command: 'npm-fixture',
        argsPrefix: ['--quiet'],
      }),
      spawnSync: (_cmd: string, args: string[]) => {
        listed++
        return args.at(-1) === 'whoami'
          ? { status: 0, stdout: 'user\n' }
          : { status: 0, stdout: '{}' }
      },
      desiredTrustedPublisher: () => ({ workflowFilename: 'release.yml' }),
      listOutputMatches: () => true,
      listStagedPackages: async () => [
        { name: '@scope/pkg', version: '1.2.3' },
        { name: 'other', version: '9' },
      ],
    },
  )
  assert.equal(result, 0)
  assert.equal(listed, 2)
  assert.ok(output.some(row => row.includes('verified')))
  assert.ok(output.some(row => JSON.stringify(row).includes('1.2.3')))
})

test('npm failures cover account, trust mismatch, and staged listing errors', async () => {
  const base = { repo: 'o/r', npm: 'pkg' }
  const failed = await releaseReadiness(base, {
    log: () => {},
    resolveNpmStageCommand: () => ({ command: 'npm', argsPrefix: [] }),
    spawnSync: () => ({ status: 1, stdout: '', error: { message: 'offline' } }),
  })
  assert.equal(failed, 1)
  const results = [
    { status: 0, stdout: 'user' },
    { status: 1, stdout: '' },
  ]
  const mismatch = await releaseReadiness(base, {
    log: () => {},
    resolveNpmStageCommand: () => ({ command: 'npm', argsPrefix: [] }),
    spawnSync: () => results.shift(),
    desiredTrustedPublisher: () => null,
    listStagedPackages: async () => {
      throw Error('no staged data')
    },
  })
  assert.equal(mismatch, 1)
})

test('crate branch handles missing token and matching or mismatching publisher rows', async () => {
  const base = { repo: 'o/r', crate: 'crate-name', checkout: '/checkout' }
  const noToken = await releaseReadiness(base, {
    log: () => {},
    resolveCratesToken: async () => null,
  })
  assert.equal(noToken, 1)
  const deps = {
    log: () => {},
    resolveCratesToken: async () => 'token',
    readCargoPublishSurface: async (p: string) => p,
    buildTrustedPublisherTarget: () => ({ repo: 'o/r' }),
    listGitHubConfigs: async () => [{ ok: true }],
    matchesTarget: (row: any) => row.ok,
  }
  assert.equal(await releaseReadiness(base, deps), 0)
  assert.equal(
    await releaseReadiness(base, { ...deps, matchesTarget: () => false }),
    1,
  )
})

test('Depot branch checks browser result and passes allowed origins', async () => {
  let options: any
  const deps = {
    log: () => {},
    withBrowseTask: async (opts: any, callback: any) => {
      options = opts
      await callback({ call: async () => true })
    },
  }
  assert.equal(await releaseReadiness({ repo: 'o/r', depot: 'org-1' }, deps), 0)
  assert.deepEqual(options.allowedOrigins, [
    'https://depot.dev',
    'https://signin.depot.dev',
  ])
  assert.equal(
    await releaseReadiness(
      { repo: 'o/r', depot: 'org-1' },
      {
        ...deps,
        withBrowseTask: async (_: any, cb: any) =>
          cb({ call: async () => false }),
      },
    ),
    1,
  )
})

test('release readiness CLI entry parses and applies failure status', async () => {
  const priorExitCode = process.exitCode
  try {
    const code = await main(['--repo', 'o/r', '--depot', 'org'], {
      log: () => {},
      withBrowseTask: async (
        _: unknown,
        callback: (task: unknown) => Promise<void>,
      ) => callback({ call: async () => false }),
    })
    assert.equal(code, 1)
    assert.equal(process.exitCode, 1)
  } finally {
    process.exitCode = priorExitCode
  }
})

test('release readiness executable rejects malformed CLI options', () => {
  const script = fileURLToPath(
    new URL(
      '../../../../scripts/audit/automation/release-readiness.mts',
      import.meta.url,
    ),
  )
  const result = spawnSync(process.execPath, [script, '--unknown-option'], {
    encoding: 'utf8',
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Unknown option/)
})
