import assert from 'node:assert/strict'
import test from 'node:test'

import { parseConfig } from '../../src/vowen/config.mts'
import { mapLegacySettings } from '../../src/vowen/legacy-settings.mts'

test('legacy settings with absent or empty sections produce no project policy', () => {
  const empty = mapLegacySettings({})
  assert.deepEqual(empty.config.project, undefined)
  assert.deepEqual(empty.config.contexts, [])
  assert.deepEqual(empty.unresolved, [])

  const sections = mapLegacySettings({
    repo: {},
    build: {},
    release: {},
    capabilities: {},
    ai: {},
    docs: {},
    workspace: {},
    vitest: {},
    bornTested: {},
    typedVerdicts: {},
    gitAuthors: {},
  })
  assert.deepEqual(sections.config.project, undefined)
  assert.deepEqual(sections.config.contexts, [])
  assert.deepEqual(sections.unresolved, [])
})

test('legacy assistance maps either supported field independently', () => {
  assert.deepEqual(
    mapLegacySettings({ ai: { localAssist: true } }).config.project?.assistance,
    { local: true },
  )
  assert.deepEqual(
    mapLegacySettings({ ai: { localAssistWorkflow: false } }).config.project
      ?.assistance,
    { localWorkflow: false },
  )
})

test('legacy identity mapping retains empty aliases for diagnostics', () => {
  assert.deepEqual(
    mapLegacySettings({ gitAuthors: { aliases: [{}] } }).config.project?.git
      ?.identity?.aliases,
    [{}],
  )
})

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
  const repeated = mapLegacySettings({
    capabilities: { cargo: ['packages/native', 'packages/native'] },
  })
  assert.deepEqual(repeated.config.contexts, [
    { path: 'packages/native', profile: 'rust' },
  ])
  assert.deepEqual(repeated.config.project?.capabilities, {
    cargo: ['packages/native'],
  })
  assert.deepEqual(repeated.unresolved, [])
})

test('legacy context mapping reports unsupported Swift and Rust paths and sorts Cargo contexts', () => {
  const unsupported = mapLegacySettings({
    build: { from: 'crates-registry', type: 'rust' },
    capabilities: { swift: ['Sources'] },
  })
  assert.deepEqual(unsupported.unresolved, [
    'build.type context (no Cargo package path)',
    'capabilities.swift context (no supported profile)',
  ])

  const sorted = mapLegacySettings({
    capabilities: { cargo: ['zeta', 'alpha'] },
  })
  assert.deepEqual(sorted.config.contexts, [
    { path: 'alpha', profile: 'rust' },
    { path: 'zeta', profile: 'rust' },
  ])
})

test('rejects malformed legacy sections before translating partial policy', () => {
  const invalid: Array<[unknown, RegExp]> = [
    [null, /must be a JSON object/],
    [[], /must be a JSON object/],
    [{ repoName: 7 }, /repoName must be a string/],
    [{ repo: 'mono' }, /repo must be an object/],
    [{ build: [] }, /build must be an object/],
    [{ release: false }, /release must be an object/],
    [{ secondaries: {} }, /secondaries must be an array/],
    [{ secondaries: [null] }, /secondaries\[0\] must be an object/],
    [{ capabilities: [] }, /capabilities must be an object/],
    [
      { capabilities: { cargo: 'crates/core' } },
      /capabilities\.cargo must be an array/,
    ],
    [{ capabilities: { cargo: [1] } }, /repository-relative paths/],
    [
      { capabilities: { swift: 'Sources' } },
      /capabilities\.swift must be an array/,
    ],
    [{ ai: [] }, /ai must be an object/],
    [{ docs: null }, /docs must be an object/],
    [{ workspace: 1 }, /workspace must be an object/],
    [{ vitest: { lanes: [] } }, /vitest\.lanes must be an object/],
    [{ bornTested: [] }, /bornTested must be an object/],
    [
      { gitAuthors: { canonical: [] } },
      /gitAuthors\.canonical must be an object/,
    ],
    [{ gitAuthors: { aliases: {} } }, /gitAuthors\.aliases must be an array/],
    [
      { gitAuthors: { aliases: [false] } },
      /gitAuthors\.aliases\[0\] must be an object/,
    ],
  ]
  for (const [value, expected] of invalid) {
    assert.throws(() => mapLegacySettings(value), expected)
  }
})
