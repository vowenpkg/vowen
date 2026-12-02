import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  formatMissingMarkers,
  parseReleaseView,
  probeReleaseMarkers,
} from '../../../../../.vowen/scripts/release/pipeline/release-runners/release-markers.mts'
import {
  runApproveStep,
  runReleaseStage,
} from '../../../../../.vowen/scripts/release/pipeline/release-runners/promote.mts'
import {
  runBumpStage,
  runStagePublish,
} from '../../../../../.vowen/scripts/release/pipeline/release-runners/staging.mts'
import {
  runVerifyStage,
  verifyAgainstRegistry,
} from '../../../../../.vowen/scripts/release/pipeline/release-runners/verify.mts'

function makeTempPkg(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-runners-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: '@vowen/sample', version: '1.0.0' }),
  )
  return dir
}

test('release-runners barrel exposes working release marker helpers', async () => {
  assert.equal(
    formatMissingMarkers({
      markers: { hasRelease: false, hasTag: false, isDraft: false },
      version: '1.0.0',
    }),
    'no v1.0.0 tag on origin and no published GitHub release for v1.0.0',
  )
  assert.deepEqual(
    parseReleaseView(JSON.stringify({ isDraft: false, tagName: 'v1.0.0' })),
    { isDraft: false, tagName: 'v1.0.0' },
  )
  const probe = await probeReleaseMarkers({
    cwd: os.tmpdir(),
    runCapture: async cmd => ({
      code: 0,
      stdout:
        cmd === 'git'
          ? 'sha\trefs/tags/v1.0.0\n'
          : JSON.stringify({ isDraft: false, tagName: 'v1.0.0' }),
    }),
    version: '1.0.0',
  })
  assert.equal(probe.ok, true)
})

test('release-runners barrel exposes staging, verify, and promote stage runners', async t => {
  const cwd = makeTempPkg(t)

  const bump = await runBumpStage({
    cwd,
    dryRun: true,
    targetVersion: '1.0.0',
  })
  assert.equal(bump.status, 'passed')

  const stagePublish = await runStagePublish({
    cwd,
    distTag: 'latest',
    dryRun: true,
  })
  assert.equal(stagePublish.status, 'passed')

  const verify = await runVerifyStage({
    cwd,
    dryRun: true,
    targetVersion: '1.0.0',
  })
  assert.equal(verify.status, 'deferred')

  const truth = await verifyAgainstRegistry({
    cwd,
    deps: { fetchRegistryDist: async () => ({}) },
    targetVersion: '1.0.0',
  })
  assert.equal(truth.status, 'not-live')

  const approve = await runApproveStep({
    cwd,
    deps: { runInherit: async () => 0 },
    dryRun: true,
    isTty: true,
  })
  assert.equal(approve.status, 'passed')

  const release = await runReleaseStage({
    approveReceipt: undefined,
    cwd,
    dryRun: true,
    githubReleaseEnabled: true,
    targetVersion: '1.0.0',
  })
  assert.equal(release.status, 'deferred')
})
