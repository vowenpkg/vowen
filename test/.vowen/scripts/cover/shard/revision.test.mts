import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { reservedCoverageHead } from '../../../../../.vowen/scripts/cover/shard/revision.mts'

const ENV_KEYS = [
  'GITHUB_EVENT_NAME',
  'GITHUB_EVENT_PATH',
  'GITHUB_REF',
  'GITHUB_REPOSITORY',
  'GITHUB_SHA',
  'GITHUB_WORKFLOW_REF',
] as const

const VALID_SHA = 'a'.repeat(40)

function withEnv(
  t: test.TestContext,
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) {
    previous.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

function writeEventFile(t: test.TestContext, payload: unknown): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-shard-revision-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const eventPath = path.join(dir, 'event.json')
  writeFileSync(eventPath, JSON.stringify(payload))
  return eventPath
}

test('reservedCoverageHead returns undefined outside workflow_dispatch or without event path', t => {
  withEnv(t, {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_EVENT_PATH: '/tmp/unused.json',
  })
  assert.equal(reservedCoverageHead(), undefined)

  withEnv(t, {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: undefined,
  })
  assert.equal(reservedCoverageHead(), undefined)
})

test('reservedCoverageHead returns undefined when resume-publish is not true', t => {
  const withoutInput = writeEventFile(t, {})
  withEnv(t, {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: withoutInput,
  })
  assert.equal(reservedCoverageHead(), undefined)

  const falseString = writeEventFile(t, {
    inputs: { 'resume-publish': 'false' },
  })
  withEnv(t, {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: falseString,
  })
  assert.equal(reservedCoverageHead(), undefined)

  const falseBool = writeEventFile(t, { inputs: { 'resume-publish': false } })
  withEnv(t, {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: falseBool,
  })
  assert.equal(reservedCoverageHead(), undefined)
})

test('reservedCoverageHead returns GITHUB_SHA for valid string or boolean resume-publish dispatch', t => {
  const baseEvent = {
    inputs: { 'resume-publish': 'true' },
    repository: {
      default_branch: 'main',
      full_name: 'SocketDev/vowen',
    },
  }
  const stringEventPath = writeEventFile(t, baseEvent)
  withEnv(t, {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: stringEventPath,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'SocketDev/vowen',
    GITHUB_SHA: VALID_SHA,
    GITHUB_WORKFLOW_REF:
      'SocketDev/vowen/.github/workflows/publish-npm.yml@refs/heads/main',
  })
  assert.equal(reservedCoverageHead(), VALID_SHA)

  const boolEventPath = writeEventFile(t, {
    ...baseEvent,
    inputs: { 'resume-publish': true },
  })
  withEnv(t, {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: boolEventPath,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'SocketDev/vowen',
    GITHUB_SHA: VALID_SHA,
    GITHUB_WORKFLOW_REF:
      'SocketDev/vowen/.github/workflows/publish-npm.yml@refs/heads/main',
  })
  assert.equal(reservedCoverageHead(), VALID_SHA)
})

test('reservedCoverageHead rejects unverified dispatch metadata', t => {
  const validEventPath = writeEventFile(t, {
    inputs: { 'resume-publish': 'true' },
    repository: {
      default_branch: 'main',
      full_name: 'SocketDev/vowen',
    },
  })
  const baseEnv = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_EVENT_PATH: validEventPath,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'SocketDev/vowen',
    GITHUB_SHA: VALID_SHA,
    GITHUB_WORKFLOW_REF:
      'SocketDev/vowen/.github/workflows/publish-npm.yml@refs/heads/main',
  }

  for (const overrides of [
    { GITHUB_REPOSITORY: undefined },
    { GITHUB_REPOSITORY: 'SocketDev/other' },
    { GITHUB_REF: 'refs/heads/feature' },
    {
      GITHUB_WORKFLOW_REF:
        'SocketDev/vowen/.github/workflows/other.yml@refs/heads/main',
    },
    { GITHUB_SHA: undefined },
    { GITHUB_SHA: 'not-a-sha' },
    { GITHUB_SHA: 'a'.repeat(64) },
  ]) {
    withEnv(t, { ...baseEnv, ...overrides })
    assert.throws(
      () => reservedCoverageHead(),
      /Reserved coverage source is invalid/u,
    )
  }

  const missingBranchPath = writeEventFile(t, {
    inputs: { 'resume-publish': 'true' },
    repository: { full_name: 'SocketDev/vowen' },
  })
  withEnv(t, { ...baseEnv, GITHUB_EVENT_PATH: missingBranchPath })
  assert.throws(
    () => reservedCoverageHead(),
    /Reserved coverage source is invalid/u,
  )

  const missingRepoPath = writeEventFile(t, {
    inputs: { 'resume-publish': true },
  })
  withEnv(t, { ...baseEnv, GITHUB_EVENT_PATH: missingRepoPath })
  assert.throws(
    () => reservedCoverageHead(),
    /Reserved coverage source is invalid/u,
  )
})
