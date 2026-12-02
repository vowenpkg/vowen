import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildsAsGithubAction,
  bundlesVendoredDeps,
  configFlagHolds,
  hasCodeql,
  hasLocalAssistWorkflow,
  hasNapiPlatforms,
  hasNonEmptyPrebake,
  markerCompilesRust,
  publishesCrates,
  publishesNpm,
  publishesToGhcr,
} from '../../../../.vowen/scripts/lib/conditional-config.mts'

import type { ConfigFlag } from '../../../../.vowen/scripts/lib/conditional-config.mts'

test('hasCodeql handles plain objects, null-prototype objects, and non-boolean values', () => {
  const nullProto = Object.assign(
    Object.create(null) as Record<string, unknown>,
    {
      codeql: true,
    },
  )
  class CustomGithub {
    codeql = true
  }

  assert.equal(hasCodeql({ github: { codeql: true } }), true)
  assert.equal(hasCodeql({ github: nullProto }), true)
  assert.equal(hasCodeql({ github: { codeql: false } }), false)
  assert.equal(hasCodeql({ github: { codeql: 'true' } }), false)
  assert.equal(hasCodeql({ github: null }), false)
  assert.equal(hasCodeql({ github: [] }), false)
  assert.equal(hasCodeql({ github: new CustomGithub() }), false)
  assert.equal(hasCodeql({}), false)
})

test('hasLocalAssistWorkflow requires ai.localAssist === true unless localAssistWorkflow === false', () => {
  assert.equal(hasLocalAssistWorkflow({ ai: { localAssist: true } }), true)
  assert.equal(
    hasLocalAssistWorkflow({
      ai: { localAssist: true, localAssistWorkflow: true },
    }),
    true,
  )
  assert.equal(
    hasLocalAssistWorkflow({
      ai: { localAssist: true, localAssistWorkflow: false },
    }),
    false,
  )
  assert.equal(hasLocalAssistWorkflow({ ai: { localAssist: false } }), false)
  assert.equal(hasLocalAssistWorkflow({ ai: null }), false)
  assert.equal(hasLocalAssistWorkflow({}), false)
})

test('markerCompilesRust checks build.type === rust and capabilities.cargo', () => {
  assert.equal(markerCompilesRust({ build: { type: 'rust' } }), true)
  assert.equal(
    markerCompilesRust({
      build: { type: 'js' },
      capabilities: { cargo: ['Cargo.toml'] },
    }),
    true,
  )
  assert.equal(
    markerCompilesRust({
      build: null,
      capabilities: { cargo: [] },
    }),
    false,
  )
  assert.equal(
    markerCompilesRust({
      build: ['rust'],
      capabilities: { cargo: 'Cargo.toml' },
    }),
    false,
  )
  assert.equal(
    markerCompilesRust({
      build: {},
      capabilities: {},
    }),
    false,
  )
  assert.equal(markerCompilesRust({ capabilities: null }), false)
  assert.equal(markerCompilesRust({ capabilities: [] }), false)
  assert.equal(markerCompilesRust({ capabilities: 'rust' }), false)
})

test('hasNonEmptyPrebake checks docker.prebake.prebake non-empty array', () => {
  assert.equal(
    hasNonEmptyPrebake({ docker: { prebake: { prebake: ['base'] } } }),
    true,
  )
  assert.equal(
    hasNonEmptyPrebake({ docker: { prebake: { prebake: [] } } }),
    false,
  )
  assert.equal(
    hasNonEmptyPrebake({ docker: { prebake: { prebake: 'base' } } }),
    false,
  )
  assert.equal(hasNonEmptyPrebake({ docker: { prebake: null } }), false)
  assert.equal(hasNonEmptyPrebake({ docker: null }), false)
  assert.equal(hasNonEmptyPrebake({}), false)
})

test('hasNapiPlatforms checks napi.platforms non-empty array', () => {
  assert.equal(
    hasNapiPlatforms({ napi: { platforms: ['darwin-arm64'] } }),
    true,
  )
  assert.equal(hasNapiPlatforms({ napi: { platforms: [] } }), false)
  assert.equal(hasNapiPlatforms({ napi: { platforms: 'all' } }), false)
  assert.equal(hasNapiPlatforms({ napi: [] }), false)
  assert.equal(hasNapiPlatforms({}), false)
})

test('buildsAsGithubAction checks build.from === github-action', () => {
  assert.equal(buildsAsGithubAction({ build: { from: 'github-action' } }), true)
  assert.equal(buildsAsGithubAction({ build: { from: 'npm-registry' } }), false)
  assert.equal(buildsAsGithubAction({ build: null }), false)
  assert.equal(buildsAsGithubAction({}), false)
})

test('bundlesVendoredDeps checks build.bundlesVendoredDeps === true', () => {
  assert.equal(
    bundlesVendoredDeps({ build: { bundlesVendoredDeps: true } }),
    true,
  )
  assert.equal(
    bundlesVendoredDeps({ build: { bundlesVendoredDeps: false } }),
    false,
  )
  assert.equal(bundlesVendoredDeps({ build: 'yes' }), false)
  assert.equal(bundlesVendoredDeps({}), false)
})

test('publishesToGhcr respects ghcr.enabled overrides and build/secondaries fallback', () => {
  assert.equal(
    publishesToGhcr({
      build: { from: 'ghcr' },
      ghcr: { enabled: false },
    }),
    false,
  )
  assert.equal(
    publishesToGhcr({
      build: { from: 'npm-registry' },
      ghcr: { enabled: true },
    }),
    true,
  )
  assert.equal(publishesToGhcr({ build: { from: 'ghcr' }, ghcr: {} }), true)
  assert.equal(
    publishesToGhcr({
      build: { from: 'npm-registry' },
      ghcr: 'invalid',
      secondaries: [null, { from: 'ghcr' }],
    }),
    true,
  )
  assert.equal(
    publishesToGhcr({
      build: { from: 'npm-registry' },
      secondaries: [{ from: 'crates-registry' }],
    }),
    false,
  )
})

test('publishesCrates and publishesNpm handle channels and publishedPackages override', () => {
  assert.equal(publishesCrates({ build: { from: 'crates-registry' } }), true)
  assert.equal(
    publishesCrates({
      build: { from: 'npm-registry' },
      secondaries: [{ from: 'crates-registry' }],
    }),
    true,
  )
  assert.equal(publishesCrates({ build: { from: 'npm-registry' } }), false)

  assert.equal(publishesNpm({ build: { from: 'npm-registry' } }), true)
  assert.equal(
    publishesNpm({
      build: { from: 'npm-registry' },
      release: { publishedPackages: [] },
    }),
    false,
  )
  assert.equal(
    publishesNpm({
      build: { from: 'github-action' },
      release: { publishedPackages: ['@scope/pkg'] },
      secondaries: [{ from: 'npm-registry' }],
    }),
    true,
  )
  assert.equal(
    publishesNpm({
      build: { from: 'github-action' },
      release: null,
    }),
    false,
  )
})

test('configFlagHolds routes every ConfigFlag and returns false for unknown flags', () => {
  const enabledConfig: Record<string, unknown> = {
    ai: { localAssist: true },
    build: {
      bundlesVendoredDeps: true,
      from: 'github-action',
      type: 'rust',
    },
    docker: { prebake: { prebake: ['node'] } },
    ghcr: { enabled: true },
    github: { codeql: true },
    napi: { platforms: ['linux-x64'] },
    release: { github: true, publishedPackages: ['pkg'] },
    secondaries: [{ from: 'crates-registry' }, { from: 'npm-registry' }],
  }

  const allFlags: ConfigFlag[] = [
    'bundlesVendoredDeps',
    'hasCodeql',
    'hasCratesRegistry',
    'hasGhcr',
    'hasGithubRelease',
    'hasLocalAssistWorkflow',
    'hasNapi',
    'hasNpmRegistry',
    'hasPrebake',
    'hasRust',
    'isGithubAction',
  ]

  for (const flag of allFlags) {
    assert.equal(configFlagHolds(flag, enabledConfig), true, flag)
  }

  assert.equal(
    configFlagHolds('hasGithubRelease', { release: { github: false } }),
    false,
  )
  assert.equal(configFlagHolds('hasCodeql', {}), false)
  assert.equal(
    configFlagHolds('unknown-flag' as ConfigFlag, enabledConfig),
    false,
  )
})
