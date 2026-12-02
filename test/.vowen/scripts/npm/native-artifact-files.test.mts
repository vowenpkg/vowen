import assert from 'node:assert/strict'
import test from 'node:test'

import { planNativeArtifactFiles } from '../../../../.vowen/scripts/npm/native-artifact-files.mts'

const TARGETS = [
  { platformId: 'darwin-arm64', target: 'darwin-arm64' },
  { platformId: 'linux-x64', target: 'linux-x64-gnu' },
]

test('planNativeArtifactFiles uses default artifact map when undefined', () => {
  const plan = planNativeArtifactFiles(undefined, TARGETS)
  assert.deepEqual(plan, [
    {
      destination: 'npm/darwin-arm64/opentui.node',
      platformId: 'darwin-arm64',
      source: 'opentui.node',
    },
    {
      destination: 'npm/darwin-arm64/stuie.node',
      platformId: 'darwin-arm64',
      source: 'stuie.node',
    },
    {
      destination: 'npm/linux-x64/opentui.node',
      platformId: 'linux-x64',
      source: 'opentui.node',
    },
    {
      destination: 'npm/linux-x64/stuie.node',
      platformId: 'linux-x64',
      source: 'stuie.node',
    },
  ])
})

test('planNativeArtifactFiles expands {target} and {platformId} templates', () => {
  const plan = planNativeArtifactFiles(
    {
      'addon.node': 'dist/{platformId}/{target}/addon.node',
    },
    TARGETS,
  )
  assert.deepEqual(plan, [
    {
      destination: 'dist/darwin-arm64/darwin-arm64/addon.node',
      platformId: 'darwin-arm64',
      source: 'addon.node',
    },
    {
      destination: 'dist/linux-x64/linux-x64-gnu/addon.node',
      platformId: 'linux-x64',
      source: 'addon.node',
    },
  ])
})

test('planNativeArtifactFiles rejects invalid artifact file configs', () => {
  assert.throws(
    () => planNativeArtifactFiles({}, TARGETS),
    /Native artifact file config is invalid/u,
  )
  assert.throws(
    () =>
      planNativeArtifactFiles(
        { '.hidden.node': 'npm/{platformId}/a.node' },
        TARGETS,
      ),
    /Native artifact file config is invalid/u,
  )
  assert.throws(
    () =>
      planNativeArtifactFiles(
        { 'addon.txt': 'npm/{platformId}/addon.txt' },
        TARGETS,
      ),
    /Native artifact file config is invalid/u,
  )
  assert.throws(
    () => planNativeArtifactFiles({ 'addon.node': '' }, TARGETS),
    /Native artifact file config is invalid/u,
  )
  assert.throws(
    () =>
      planNativeArtifactFiles(
        { 'addon.node': 123 as unknown as string },
        TARGETS,
      ),
    /Native artifact file config is invalid/u,
  )
})

test('planNativeArtifactFiles rejects unsafe destination templates', () => {
  const unsafeTemplates = [
    '/abs/{platformId}/addon.node',
    'npm\\{platformId}\\addon.node',
    'npm/{platformId}/addon.so',
    'npm/{unknown}/addon.node',
    'npm//addon.node',
    './{platformId}/addon.node',
    '../{platformId}/addon.node',
    'npm/{platformId}/bad$name.node',
  ]

  for (const template of unsafeTemplates) {
    assert.throws(
      () => planNativeArtifactFiles({ 'addon.node': template }, TARGETS),
      /Native artifact destination is unsafe/u,
    )
  }
})

test('planNativeArtifactFiles rejects colliding destinations', () => {
  assert.throws(
    () =>
      planNativeArtifactFiles(
        {
          'a.node': 'npm/{platformId}/same.node',
          'b.node': 'npm/{platformId}/same.node',
        },
        TARGETS,
      ),
    /Native artifact destinations collide/u,
  )
  assert.throws(
    () =>
      planNativeArtifactFiles(
        {
          'a.node': 'npm/fixed.node',
        },
        TARGETS,
      ),
    /Native artifact destinations collide/u,
  )
})
