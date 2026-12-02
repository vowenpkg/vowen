import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkDevcontainer,
  checkDevcontainerText,
  runCheckDevcontainerCli,
} from '../../../../packages/check/code-is-law/check-devcontainer.mts'

test('checkDevcontainerText catches invalid JSON, --privileged, :latest, and hardcoded secrets', () => {
  assert.deepEqual(
    checkDevcontainerText('{bad').map(v => v.rule),
    ['devcontainer-invalid-json'],
  )
  assert.deepEqual(
    checkDevcontainerText('[]').map(v => v.rule),
    ['devcontainer-invalid-json'],
  )
  assert.deepEqual(
    checkDevcontainerText(
      JSON.stringify({
        image: 'mcr.microsoft.com/devcontainers/base:ubuntu-24.04',
        runArgs: ['--init'],
        containerEnv: { API_TOKEN: '${localEnv:API_TOKEN}', MODE: 'dev' },
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkDevcontainerText(
      JSON.stringify({
        image: 'ubuntu:latest',
        runArgs: ['--privileged'],
        remoteEnv: { GITHUB_TOKEN: 'ghp_hardcoded' },
      }),
    ).map(v => v.rule),
    [
      'devcontainer-latest-image',
      'devcontainer-privileged',
      'devcontainer-hardcoded-secret',
    ],
  )
})

test('checkDevcontainer runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-devc-'))
  try {
    assert.equal(checkDevcontainer(root).present, false)
    assert.equal(runCheckDevcontainerCli([], root), 0)

    mkdirSync(path.join(root, '.devcontainer'), { recursive: true })
    writeFileSync(
      path.join(root, '.devcontainer/devcontainer.json'),
      JSON.stringify({ image: 'node:26-slim' }),
    )
    assert.equal(runCheckDevcontainerCli([], root), 0)
    assert.equal(runCheckDevcontainerCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.devcontainer/devcontainer.json'),
      JSON.stringify({ runArgs: ['--privileged'] }),
    )
    assert.equal(runCheckDevcontainerCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-devcontainer.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkDevcontainer().ok, true)
})
