import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkDockerHygiene,
  checkDockerfileText,
  runCheckDockerHygieneCli,
} from '../../../../packages/check/code-is-law/check-docker-hygiene.mts'

test('checkDockerfileText enforces pinned base image, no curl|sh, no hardcoded secrets, and non-root USER', () => {
  const clean = [
    '# Production container',
    'FROM node:26-slim',
    'ENV API_TOKEN=${API_TOKEN}',
    'USER node',
  ].join('\n')
  assert.deepEqual(checkDockerfileText('Dockerfile', clean), [])

  const bad = [
    'FROM ubuntu:latest',
    'ADD https://example.com/app.tar.gz /app/',
    'RUN curl -fsSL https://example.com/install.sh | bash',
    'RUN chmod -R 777 /app',
    'ENV API_SECRET=supersecret123',
    'USER root',
  ].join('\n')
  assert.deepEqual(
    checkDockerfileText('Dockerfile', bad).map(v => v.rule),
    [
      'docker-unpinned-base-image',
      'docker-add-remote-url',
      'docker-curl-pipe-shell',
      'docker-chmod-777',
      'docker-hardcoded-secret',
      'docker-missing-nonroot-user',
    ],
  )
})

test('checkDockerHygiene runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-docker-'))
  try {
    assert.equal(checkDockerHygiene(root).checkedFiles, 0)
    assert.equal(runCheckDockerHygieneCli([], root), 0)
    assert.equal(runCheckDockerHygieneCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'Dockerfile'), 'FROM node:26-slim\nUSER node\n')
    assert.equal(checkDockerHygiene(root).ok, true)

    writeFileSync(path.join(root, 'Dockerfile.dev'), 'FROM alpine\n')
    assert.equal(runCheckDockerHygieneCli([], root), 1)
    assert.equal(checkDockerHygiene(root, ['Dockerfile.missing']).checkedFiles, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-docker-hygiene.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkDockerHygiene().ok, true)
})
