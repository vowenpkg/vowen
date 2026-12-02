import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkTelemetryLockdown,
  isTelemetrySdk,
  runCheckTelemetryLockdownCli,
} from '../../../../packages/check/code-is-law/check-telemetry-lockdown.mts'

test('isTelemetrySdk matches known telemetry/analytics SDKs and ignores normal packages', () => {
  assert.equal(isTelemetrySdk('posthog-node'), true)
  assert.equal(isTelemetrySdk('@sentry/node'), true)
  assert.equal(isTelemetrySdk('@segment/analytics-node'), true)
  assert.equal(isTelemetrySdk('mixpanel'), true)
  assert.equal(isTelemetrySdk('oxlint'), false)
  assert.equal(isTelemetrySdk('vitest'), false)
})

test('checkTelemetryLockdown flags unapproved SDKs and passes on clean/live Vowen manifests', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-telemetry-'))
  try {
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ dependencies: { semver: '7.8.6' } }),
    )
    mkdirSync(path.join(root, 'packages/app'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages/app/package.json'),
      JSON.stringify({ devDependencies: { vitest: '5.1.2' } }),
    )
    assert.equal(checkTelemetryLockdown(root).ok, true)
    assert.equal(runCheckTelemetryLockdownCli([], root), 0)
    assert.equal(runCheckTelemetryLockdownCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'packages/app/package.json'),
      JSON.stringify({
        dependencies: { 'posthog-js': '1.0.0', '@sentry/node': '8.0.0' },
      }),
    )
    const bad = checkTelemetryLockdown(root)
    assert.equal(bad.ok, false)
    assert.equal(bad.violations.length, 2)
    assert.equal(runCheckTelemetryLockdownCli([], root), 1)

    const allowed = checkTelemetryLockdown(
      root,
      new Set(['posthog-js', '@sentry/node']),
    )
    assert.equal(allowed.ok, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-telemetry-lockdown.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkTelemetryLockdown().ok, true)
})
