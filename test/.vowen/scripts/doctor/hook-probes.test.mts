import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DISPATCHER_REL,
  HOOK_DISPATCH_TIMEOUT_MS,
} from '../../../../.vowen/scripts/cross-cli/run.mts'
import { runDoctorHookProbes } from '../../../../.vowen/scripts/doctor/hook-probes.mts'

import type { AuthorizationRecord } from '../../../../packages/ai/catalog/hooks/vowen/_shared/authorization/source.mts'

function makeTempRepo(
  t: test.TestContext,
  options: { withBundle?: boolean } = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-probes-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  if (options.withBundle) {
    const dispatcherPath = path.join(dir, DISPATCHER_REL)
    mkdirSync(path.dirname(dispatcherPath), { recursive: true })
    writeFileSync(dispatcherPath, 'module.exports = {}\n', 'utf8')
  }
  return dir
}

test('runDoctorHookProbes reports bundle-missing when dispatcher is absent and defaults work', t => {
  const repoRoot = makeTempRepo(t)
  const report = runDoctorHookProbes({ repoRoot })

  assert.equal(report.bundlePresent, false)
  assert.equal(report.configuredAdapterTimeoutMs, HOOK_DISPATCH_TIMEOUT_MS)
  assert.equal(report.event, 'PreToolUse')
  assert.equal(report.outcome, 'bundle-missing')
  assert.ok(report.parserElapsedMs >= 0)
})

test('runDoctorHookProbes reports identity-missing when session ID is absent', t => {
  const repoRoot = makeTempRepo(t, { withBundle: true })
  const report = runDoctorHookProbes({
    environment: {},
    repoRoot,
  })

  assert.deepEqual(
    {
      bundlePresent: report.bundlePresent,
      configuredAdapterTimeoutMs: report.configuredAdapterTimeoutMs,
      event: report.event,
      identityPresent: report.identityPresent,
      outcome: report.outcome,
      recordCount: report.recordCount,
      rolloutBytes: report.rolloutBytes,
    },
    {
      bundlePresent: true,
      configuredAdapterTimeoutMs: HOOK_DISPATCH_TIMEOUT_MS,
      event: 'PreToolUse',
      identityPresent: false,
      outcome: 'identity-missing',
      recordCount: 0,
      rolloutBytes: undefined,
    },
  )
})

test('runDoctorHookProbes reads records from VOWEN_AUTHORIZATION_PATH and measures file bytes', t => {
  const repoRoot = makeTempRepo(t, { withBundle: true })
  const rolloutPath = path.join(repoRoot, 'rollout.jsonl')
  writeFileSync(rolloutPath, '{"type":"event"}\n', 'utf8')

  const calls: Array<{
    harness: string | undefined
    rolloutPath: string | undefined
    sessionId: string | undefined
  }> = []
  const timestamps = [100, 142]
  const fakeRecord: AuthorizationRecord = {
    harness: 'codex',
    order: 0,
    provenance: {
      harness: 'codex',
      kind: 'codex-rollout',
      path: rolloutPath,
    },
    role: 'user',
    sessionId: 'sess-123',
    text: 'authorized',
  }

  const report = runDoctorHookProbes({
    environment: {
      VOWEN_AUTHORIZATION_PATH: rolloutPath,
      VOWEN_AUTHORIZATION_SESSION_ID: 'sess-123',
    },
    now: () => timestamps.shift() ?? 142,
    readRecords: input => {
      assert.equal(typeof input, 'object')
      assert.ok(input && 'rolloutPath' in input)
      calls.push({
        harness: input.harness,
        rolloutPath: input.rolloutPath,
        sessionId: input.sessionId,
      })
      return [fakeRecord]
    },
    repoRoot,
  })

  assert.deepEqual(calls, [
    {
      harness: 'codex',
      rolloutPath,
      sessionId: 'sess-123',
    },
  ])
  assert.deepEqual(report, {
    bundlePresent: true,
    configuredAdapterTimeoutMs: HOOK_DISPATCH_TIMEOUT_MS,
    event: 'PreToolUse',
    identityPresent: true,
    outcome: 'records-read',
    parserElapsedMs: 42,
    recordCount: 1,
    rolloutBytes: Buffer.byteLength('{"type":"event"}\n', 'utf8'),
  })
})

test('runDoctorHookProbes handles CODEX_ROLLOUT_PATH, directory rolloutPath, missing file, and empty records', t => {
  const repoRoot = makeTempRepo(t, { withBundle: true })
  const dirPath = path.join(repoRoot, 'not-a-file')
  mkdirSync(dirPath)

  const dirReport = runDoctorHookProbes({
    environment: {
      CODEX_ROLLOUT_PATH: dirPath,
      CODEX_THREAD_ID: 'thread-abc',
    },
    now: (() => {
      let i = 0
      return () => {
        i += 1
        return i === 1 ? 500 : 450
      }
    })(),
    readRecords: () => [],
    repoRoot,
  })

  assert.equal(dirReport.outcome, 'empty-or-unverified')
  assert.equal(dirReport.rolloutBytes, undefined)
  assert.equal(dirReport.parserElapsedMs, 0)
  assert.equal(dirReport.recordCount, 0)

  const missingPath = path.join(repoRoot, 'missing.jsonl')
  const missingReport = runDoctorHookProbes({
    environment: {
      CODEX_ROLLOUT_PATH: missingPath,
      CODEX_THREAD_ID: 'thread-abc',
    },
    readRecords: () => [],
    repoRoot,
  })

  assert.equal(missingReport.outcome, 'empty-or-unverified')
  assert.equal(missingReport.rolloutBytes, undefined)
})

test('runDoctorHookProbes resolves Codex rollout path from CODEX_HOME when explicit path is unset', t => {
  const repoRoot = makeTempRepo(t, { withBundle: true })
  const codexHome = path.join(repoRoot, 'codex-home')
  const sessionsDir = path.join(codexHome, 'sessions', '2026', '11', '29')
  mkdirSync(sessionsDir, { recursive: true })
  const sessionId = 'thread-xyz-999'
  const rolloutFile = path.join(
    sessionsDir,
    `rollout-2026-11-29T00-00-00-${sessionId}.jsonl`,
  )
  writeFileSync(rolloutFile, '', 'utf8')

  const report = runDoctorHookProbes({
    environment: {
      CODEX_HOME: codexHome,
      CODEX_THREAD_ID: sessionId,
    },
    repoRoot,
  })

  assert.equal(report.identityPresent, true)
  assert.equal(report.rolloutBytes, 0)
  assert.equal(report.recordCount, 0)
  assert.equal(report.outcome, 'empty-or-unverified')
})
