import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  npmReleaseArtifactWorkflow,
  readNpmReleaseArtifactWorkflow,
} from '../../../../../../.vowen/scripts/npm/publish/artifact/config.mts'

test('npmReleaseArtifactWorkflow returns undefined for missing optional fields', () => {
  assert.equal(npmReleaseArtifactWorkflow(undefined), undefined)
  assert.equal(npmReleaseArtifactWorkflow({}), undefined)
  assert.equal(npmReleaseArtifactWorkflow({ release: {} }), undefined)
})

test('npmReleaseArtifactWorkflow returns valid workflow paths', () => {
  assert.equal(
    npmReleaseArtifactWorkflow({
      release: { artifactWorkflow: '.github/workflows/publish-npm.yml' },
    }),
    '.github/workflows/publish-npm.yml',
  )
})

test('npmReleaseArtifactWorkflow rejects invalid config shapes and workflow paths', () => {
  for (const invalidConfig of [null, [], 'str', 42]) {
    assert.throws(
      () => npmReleaseArtifactWorkflow(invalidConfig),
      /npm release artifact workflow configuration is invalid/u,
    )
  }

  for (const invalidRelease of [null, [], 'str', 42]) {
    assert.throws(
      () => npmReleaseArtifactWorkflow({ release: invalidRelease }),
      /npm release configuration is invalid/u,
    )
  }

  for (const invalidWorkflow of [
    123,
    '',
    'publish.yml',
    '.github/workflows/.yml',
    '.github/workflows/publish.yaml',
    '.github/workflows/sub/publish.yml',
    '.github/workflows/publish.yml\n',
  ]) {
    assert.throws(
      () =>
        npmReleaseArtifactWorkflow({
          release: { artifactWorkflow: invalidWorkflow },
        }),
      /npm release artifact workflow path is invalid/u,
    )
  }
})

test('readNpmReleaseArtifactWorkflow reads from repo config and validates root object', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-artifact-config-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.equal(readNpmReleaseArtifactWorkflow(dir), undefined)

  const configDir = path.join(dir, '.config', 'repo')
  const configPath = path.join(configDir, 'vowen.json')
  mkdirSync(configDir, { recursive: true })

  writeFileSync(configPath, JSON.stringify(['not', 'an', 'object']))
  assert.throws(
    () => readNpmReleaseArtifactWorkflow(dir),
    /npm release artifact workflow configuration is invalid/u,
  )

  writeFileSync(
    configPath,
    JSON.stringify({
      release: { artifactWorkflow: '.github/workflows/release.yml' },
    }),
  )
  assert.equal(
    readNpmReleaseArtifactWorkflow(dir),
    '.github/workflows/release.yml',
  )
})
