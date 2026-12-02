import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkDockerCompose,
  checkDockerComposeText,
  runCheckDockerComposeCli,
} from '../../../../packages/check/code-is-law/check-docker-compose.mts'

test('checkDockerComposeText catches privileged mode, host namespaces, root mounts, :latest, and secrets', () => {
  const clean = [
    '# compose',
    'services:',
    '  app:',
    '    image: node:26-slim',
    '    environment:',
    '      API_TOKEN: ${API_TOKEN}',
  ].join('\n')
  assert.deepEqual(checkDockerComposeText('compose.yml', clean), [])

  const bad = [
    'services:',
    '  app:',
    '    image: alpine:latest',
    '    privileged: true',
    '    network_mode: host',
    '    volumes:',
    '      - /:/host',
    '    environment:',
    '      - DB_PASSWORD=hardcodedpass',
  ].join('\n')
  assert.deepEqual(
    checkDockerComposeText('compose.yml', bad).map(v => v.rule),
    [
      'compose-latest-image',
      'compose-privileged-mode',
      'compose-host-namespace',
      'compose-root-bind-mount',
      'compose-hardcoded-secret',
    ],
  )
})

test('checkDockerCompose runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-compose-'))
  try {
    assert.equal(runCheckDockerComposeCli([], root), 0)

    writeFileSync(
      path.join(root, 'compose.yml'),
      'services:\n  app:\n    image: node:26-slim\n',
    )
    assert.equal(checkDockerCompose(root).checkedFiles, 1)
    assert.equal(runCheckDockerComposeCli([], root), 0)
    assert.equal(runCheckDockerComposeCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'docker-compose.yml'),
      'services:\n  bad:\n    privileged: true\n',
    )
    assert.equal(runCheckDockerComposeCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-docker-compose.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkDockerCompose().ok, true)
})
