import assert from 'node:assert/strict'
import test from 'node:test'

import { parseConfig } from '../../src/vowen/config.mjs'
import { mapLegacySettings } from '../../src/vowen/legacy-settings.mjs'

test('maps verified repository policy into a valid v2 config and reports unsupported fields', () => {
  const { config, unresolved } = mapLegacySettings({
    repoName: 'sample-repo',
    repo: { type: 'mono' },
    build: {
      from: 'npm-registry',
      type: 'addon',
      runtime: 'node',
      bundlesVendoredDeps: true,
      coverageArtifacts: ['coverage/v8'],
    },
    secondaries: [{ from: 'github-release', type: 'binary' }],
    release: {
      changelog: true,
      github: false,
      publishedPackages: ['@sample/repo'],
      releaseLine: { tagPattern: 'v*' },
      versionSource: 'package.json',
    },
    capabilities: { cargo: ['crates/core'], cpp: [], go: [], swift: [] },
    ai: { localAssist: true, localAssistWorkflow: false },
    docs: {
      surfaces: [{ kind: 'api', hub: 'docs/api', sources: ['src/index.mts'] }],
    },
    workspace: {
      catalogDriftIgnore: ['packages/legacy'],
      trustPolicy: 'no-downgrade',
    },
    vitest: {
      lanes: { fast: ['test/unit'], mid: [], slow: [] },
      maxWorkers: 4,
    },
    bornTested: { grandfathered: ['scripts/legacy.mts'] },
    typedVerdicts: { grandfathered: ['.git-hooks/legacy.mts'] },
    gitAuthors: {
      canonical: { name: 'Sample Bot', email: 'ci@example.invalid' },
      aliases: [{ name: 'Sample CI' }],
      denylist: { emails: ['noreply@example.invalid'], names: [] },
      $comment: 'metadata is not policy',
    },
    codexSkills: { default: true },
    cover: { thresholds: { lines: 90 } },
  })

  assert.equal(parseConfig(config), config)
  assert.deepEqual(config.contexts, [{ path: 'crates/core', profile: 'rust' }])
  assert.deepEqual(config.project, {
    repository: { name: 'sample-repo', shape: 'mono' },
    build: {
      runtime: 'node',
      coverageArtifacts: ['coverage/v8'],
      source: 'npm-registry',
      artifact: 'addon',
      bundlesVendoredDependencies: true,
    },
    release: {
      changelog: true,
      github: false,
      publishedPackages: ['@sample/repo'],
      versionSource: 'package.json',
      line: { tagPattern: 'v*' },
      targets: [{ source: 'github-release', artifact: 'binary' }],
    },
    capabilities: { cargo: ['crates/core'], cpp: [], go: [], swift: [] },
    assistance: { local: true, localWorkflow: false },
    documentation: {
      surfaces: [{ kind: 'api', hub: 'docs/api', sources: ['src/index.mts'] }],
    },
    workspace: {
      catalogDriftIgnore: ['packages/legacy'],
      trustPolicy: 'no-downgrade',
    },
    quality: {
      testLanes: { fast: ['test/unit'], mid: [], slow: [] },
      untestedEntryScripts: { grandfathered: ['scripts/legacy.mts'] },
      untypedHookVerdicts: { grandfathered: ['.git-hooks/legacy.mts'] },
    },
    git: {
      identity: {
        canonical: { name: 'Sample Bot', email: 'ci@example.invalid' },
        aliases: [{ name: 'Sample CI' }],
        denylist: { emails: ['noreply@example.invalid'], names: [] },
      },
    },
  })
  assert.deepEqual(unresolved, [
    'codexSkills',
    'cover',
    'gitAuthors.$comment',
    'vitest.maxWorkers',
  ])
})

test('does not infer an unsafe or ambiguous context path', () => {
  assert.throws(
    () =>
      mapLegacySettings({
        capabilities: { cargo: ['../outside'], cpp: [], go: [], swift: [] },
      }),
    /Invalid Vowen config/,
  )
  const result = mapLegacySettings({
    capabilities: {
      cargo: ['packages/native'],
      cpp: ['packages/native'],
      go: [],
      swift: [],
    },
  })
  assert.deepEqual(result.config.contexts, [])
  assert.deepEqual(result.unresolved, ['capabilities.cpp context conflict'])
})
