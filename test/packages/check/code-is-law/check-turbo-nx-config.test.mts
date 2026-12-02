import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTurboNxConfig,
  checkTurboNxText,
  runCheckTurboNxConfigCli,
} from '../../../../packages/check/code-is-law/check-turbo-nx-config.mts'

test('checkTurboNxText catches invalid JSON, unsigned Turbo cache, disabled PM check, wildcard env, and unsafe Nx Cloud config', () => {
  assert.deepEqual(
    checkTurboNxText(
      'turbo.json',
      JSON.stringify({
        remoteCache: { signature: true },
        globalEnv: ['CI'],
        tasks: { build: { env: ['NODE_ENV'] } },
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkTurboNxText('turbo.json', '{bad').map(v => v.rule),
    ['invalid-monorepo-runner-json'],
  )
  assert.deepEqual(
    checkTurboNxText('nx.json', '[]').map(v => v.rule),
    ['invalid-monorepo-runner-json'],
  )
  assert.deepEqual(
    checkTurboNxText(
      'turbo.json',
      JSON.stringify({
        remoteCache: { signature: false },
        dangerouslyDisablePackageManagerCheck: true,
        globalPassThroughEnv: ['*'],
        pipeline: { test: { passThroughEnv: ['*'] } },
      }),
    ).map(v => v.rule),
    [
      'turbo-remote-cache-unsigned',
      'turbo-pm-check-disabled',
      'turbo-wildcard-env',
      'turbo-wildcard-env',
    ],
  )
  assert.deepEqual(
    checkTurboNxText(
      'nx.json',
      JSON.stringify({
        nxCloudAccessToken: 'secret-token',
        nxCloudUrl: 'http://nx.example.com',
      }),
    ).map(v => v.rule),
    ['nx-hardcoded-cloud-token', 'nx-plaintext-cloud-url'],
  )
})

test('checkTurboNxConfig scans turbo.json and nx.json and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-turbonx-'))
  try {
    assert.equal(checkTurboNxConfig(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'turbo.json'), JSON.stringify({ tasks: {} }))
    writeFileSync(
      path.join(root, 'nx.json'),
      JSON.stringify({ nxCloudUrl: 'https://cloud.nx.app' }),
    )
    assert.equal(runCheckTurboNxConfigCli([], root), 0)
    assert.equal(runCheckTurboNxConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'nx.json'),
      JSON.stringify({ nxCloudAccessToken: 'leak' }),
    )
    assert.equal(runCheckTurboNxConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkTurboNxConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-turbo-nx-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
