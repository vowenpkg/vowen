import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  HEALABLE_REGISTRY_CHANNEL,
  readDeclaredPublishChannels,
  unhealableRegistryChannels,
} from '../../../../.vowen/scripts/release/channels.mts'

function writeVowenConfig(root: string, content: string): void {
  const dir = path.join(root, '.config', 'repo')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'vowen.json'), content)
}

test('readDeclaredPublishChannels returns [] for missing, malformed, or non-object config', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-channels-invalid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(readDeclaredPublishChannels(dir), [])

  writeVowenConfig(dir, '{bad json')
  assert.deepEqual(readDeclaredPublishChannels(dir), [])

  writeVowenConfig(dir, 'null')
  assert.deepEqual(readDeclaredPublishChannels(dir), [])

  writeVowenConfig(dir, '["npm-registry"]')
  assert.deepEqual(readDeclaredPublishChannels(dir), [])

  writeVowenConfig(dir, '"npm-registry"')
  assert.deepEqual(readDeclaredPublishChannels(dir), [])
})

test('readDeclaredPublishChannels collects primary then unique secondaries in order', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-channels-valid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeVowenConfig(
    dir,
    JSON.stringify({
      build: { from: 'crates-registry' },
      secondaries: [
        null,
        { from: '' },
        { from: 123 },
        { from: 'crates-registry' },
        { from: 'npm-registry' },
        { from: 'github-release' },
        { from: 'npm-registry' },
      ],
    }),
  )
  assert.deepEqual(readDeclaredPublishChannels(dir), [
    'crates-registry',
    'npm-registry',
    'github-release',
  ])

  writeVowenConfig(
    dir,
    JSON.stringify({
      build: null,
      secondaries: 'not-an-array',
    }),
  )
  assert.deepEqual(readDeclaredPublishChannels(dir), [])
})

test('unhealableRegistryChannels filters -registry channels other than npm-registry', () => {
  assert.equal(HEALABLE_REGISTRY_CHANNEL, 'npm-registry')
  assert.deepEqual(
    unhealableRegistryChannels([
      'npm-registry',
      'crates-registry',
      'github-release',
      'go-registry',
    ]),
    ['crates-registry', 'go-registry'],
  )
  assert.deepEqual(
    unhealableRegistryChannels(['npm-registry', 'github-release']),
    [],
  )
})
