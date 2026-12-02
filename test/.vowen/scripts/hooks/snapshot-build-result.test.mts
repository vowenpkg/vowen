import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SNAPSHOT_UNSUPPORTED_EXIT_CODE,
  isUnsupportedSnapshotBuild,
  snapshotFailureExitCode,
} from '../../../../.vowen/scripts/hooks/snapshot-build-result.mts'

const SUPPORTED_STDERR = [
  'FATAL ERROR: node::Environment::Serialize(SnapshotCreator *)',
  'Assertion failed: (contexts_.size()) == (1)',
].join('\n')

test('SNAPSHOT_UNSUPPORTED_EXIT_CODE equals 78', () => {
  assert.equal(SNAPSHOT_UNSUPPORTED_EXIT_CODE, 78)
})

test('isUnsupportedSnapshotBuild returns true for Windows SIGABRT/134 snapshot assertion', () => {
  assert.equal(
    isUnsupportedSnapshotBuild({
      windows: true,
      status: 134,
      signal: null,
      stderr: SUPPORTED_STDERR,
    }),
    true,
  )

  assert.equal(
    isUnsupportedSnapshotBuild({
      error: undefined,
      windows: true,
      status: null,
      signal: 'SIGABRT',
      stderr: SUPPORTED_STDERR,
    }),
    true,
  )
})

test('isUnsupportedSnapshotBuild returns false when any condition fails', () => {
  assert.equal(
    isUnsupportedSnapshotBuild({
      error: new Error('spawn failed'),
      windows: true,
      status: 134,
      signal: 'SIGABRT',
      stderr: SUPPORTED_STDERR,
    }),
    false,
  )

  assert.equal(
    isUnsupportedSnapshotBuild({
      windows: false,
      status: 134,
      signal: 'SIGABRT',
      stderr: SUPPORTED_STDERR,
    }),
    false,
  )

  assert.equal(
    isUnsupportedSnapshotBuild({
      windows: true,
      status: 1,
      signal: 'SIGTERM',
      stderr: SUPPORTED_STDERR,
    }),
    false,
  )

  assert.equal(
    isUnsupportedSnapshotBuild({
      windows: true,
      status: 134,
      stderr: 'Assertion failed: (contexts_.size()) == (1)',
    }),
    false,
  )

  assert.equal(
    isUnsupportedSnapshotBuild({
      windows: true,
      status: 134,
      stderr: 'node::Environment::Serialize(SnapshotCreator *)',
    }),
    false,
  )
})

test('snapshotFailureExitCode maps unsupported, falsy, and non-zero statuses', () => {
  assert.equal(snapshotFailureExitCode(SNAPSHOT_UNSUPPORTED_EXIT_CODE), 1)
  assert.equal(snapshotFailureExitCode(0), 1)
  assert.equal(snapshotFailureExitCode(null), 1)
  assert.equal(snapshotFailureExitCode(2), 2)
  assert.equal(snapshotFailureExitCode(133), 133)
})
