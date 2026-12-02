import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  STATE_DIR_NAME,
  STATE_FILE_NAME,
  loadState,
  newState,
  parseState,
  recordReceipt,
  resetState,
  saveState,
  statePath,
  withReleaseChecksums,
  withTargetVersion,
} from '../../../../../.vowen/scripts/release/pipeline/state.mts'
import type {
  ReleaseChecksums,
  StageReceipt,
} from '../../../../../.vowen/scripts/release/pipeline/state.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pipeline-state-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

test('statePath, newState, recordReceipt, withTargetVersion, and withReleaseChecksums', () => {
  const repoRoot = path.join(os.tmpdir(), 'sample-repo')
  assert.equal(
    statePath(repoRoot),
    path.join(repoRoot, '.cache', 'vowen', STATE_DIR_NAME, STATE_FILE_NAME),
  )

  const initial = newState('vowen', '2026-11-29T00:00:00.000Z')
  assert.deepEqual(initial, {
    packageName: 'vowen',
    releaseChecksums: undefined,
    stages: {},
    startedAt: '2026-11-29T00:00:00.000Z',
    targetVersion: undefined,
    version: 1,
  })

  const receipt: StageReceipt = {
    at: '2026-11-29T00:01:00.000Z',
    detail: 'preflight ok',
    dryRun: false,
    key: 'a'.repeat(40),
    ms: 120,
    status: 'passed',
  }
  const withReceipt = recordReceipt(initial, 'preflight', receipt)
  assert.equal(initial.stages.preflight, undefined)
  assert.deepEqual(withReceipt.stages.preflight, receipt)

  const withVersion = withTargetVersion(withReceipt, '1.2.3')
  assert.equal(withReceipt.targetVersion, undefined)
  assert.equal(withVersion.targetVersion, '1.2.3')

  const checksums: ReleaseChecksums = {
    sha1: 'c'.repeat(40),
    sha512: 'deadbeef==',
    tarballName: 'vowen-1.2.3.tgz',
    version: '1.2.3',
  }
  const withChecksums = withReleaseChecksums(withVersion, checksums)
  assert.equal(withVersion.releaseChecksums, undefined)
  assert.deepEqual(withChecksums.releaseChecksums, checksums)
})

test('parseState rejects malformed JSON and invalid state shapes', () => {
  assert.equal(parseState('{not valid json'), undefined)
  assert.equal(parseState('null'), undefined)
  assert.equal(parseState('"string"'), undefined)
  assert.equal(parseState('42'), undefined)

  assert.equal(
    parseState(
      JSON.stringify({
        packageName: 'vowen',
        stages: {},
        startedAt: '2026-11-29T00:00:00.000Z',
        version: 2,
      }),
    ),
    undefined,
  )
  assert.equal(
    parseState(
      JSON.stringify({
        packageName: 123,
        stages: {},
        startedAt: '2026-11-29T00:00:00.000Z',
        version: 1,
      }),
    ),
    undefined,
  )
  assert.equal(
    parseState(
      JSON.stringify({
        packageName: 'vowen',
        stages: {},
        startedAt: null,
        version: 1,
      }),
    ),
    undefined,
  )
  assert.equal(
    parseState(
      JSON.stringify({
        packageName: 'vowen',
        stages: null,
        startedAt: '2026-11-29T00:00:00.000Z',
        version: 1,
      }),
    ),
    undefined,
  )
  assert.equal(
    parseState(
      JSON.stringify({
        packageName: 'vowen',
        stages: 'bad',
        startedAt: '2026-11-29T00:00:00.000Z',
        version: 1,
      }),
    ),
    undefined,
  )
})

test('parseState validates optional targetVersion and releaseChecksums', () => {
  const base = {
    packageName: 'vowen',
    stages: {
      preflight: {
        at: '2026-11-29T00:00:00.000Z',
        detail: 'ok',
        dryRun: false,
        key: 'a'.repeat(40),
        status: 'passed',
      },
    },
    startedAt: '2026-11-29T00:00:00.000Z',
    version: 1,
  }

  // Non-string targetVersion and invalid/missing releaseChecksums drop to undefined.
  const stripped = parseState(
    JSON.stringify({
      ...base,
      releaseChecksums: 'not-an-object',
      targetVersion: 99,
    }),
  )
  assert.equal(stripped?.targetVersion, undefined)
  assert.equal(stripped?.releaseChecksums, undefined)

  const partialChecksums = parseState(
    JSON.stringify({
      ...base,
      releaseChecksums: {
        sha1: 'a'.repeat(40),
        sha512: 'abc',
        tarballName: 123,
        version: '1.0.0',
      },
    }),
  )
  assert.equal(partialChecksums?.releaseChecksums, undefined)

  const valid = parseState(
    JSON.stringify({
      ...base,
      releaseChecksums: {
        extra: 'ignored',
        sha1: 'a'.repeat(40),
        sha512: 'abc==',
        tarballName: 'vowen-1.0.0.tgz',
        version: '1.0.0',
      },
      targetVersion: '1.0.0',
    }),
  )
  assert.deepEqual(valid, {
    ...base,
    releaseChecksums: {
      sha1: 'a'.repeat(40),
      sha512: 'abc==',
      tarballName: 'vowen-1.0.0.tgz',
      version: '1.0.0',
    },
    targetVersion: '1.0.0',
  })
})

test('loadState, saveState, and resetState round-trip against a temp dir', t => {
  const dir = makeTempDir(t)
  const filePath = statePath(dir)

  assert.equal(loadState(filePath), undefined)
  // resetState tolerates missing files.
  resetState(filePath)

  const state = withTargetVersion(
    newState('@vowen/core', '2026-11-29T00:00:00.000Z'),
    '3.1.4',
  )
  saveState(filePath, state)
  assert.equal(existsSync(filePath), true)
  assert.deepEqual(loadState(filePath), state)

  // saveState lifts read-only lock and preserves functionality.
  chmodSync(filePath, 0o444)
  const updated = withReleaseChecksums(state, {
    sha1: 'f'.repeat(40),
    sha512: 'xyz==',
    tarballName: 'vowen-core-3.1.4.tgz',
    version: '3.1.4',
  })
  saveState(filePath, updated)
  assert.deepEqual(loadState(filePath), updated)
  chmodSync(filePath, 0o644)

  // resetState deletes the existing state file.
  resetState(filePath)
  assert.equal(existsSync(filePath), false)
  assert.equal(loadState(filePath), undefined)

  // loadState returns undefined when file contains invalid JSON.
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, '{corrupt', 'utf8')
  assert.equal(loadState(filePath), undefined)
})
