import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { parseConfig } from '../../src/vowen/config.mjs'
import { resolveRepositoryContext } from '../../src/vowen/context.mjs'
import { apply, plan } from '../../src/vowen/plan.mjs'

test('resolves universal, path-scoped profile layers, optional conditions, and snippet dependencies deterministically', () => {
  const resolved = resolveRepositoryContext({
    $schema: './config.schema.json',
    schemaVersion: 2,
    snippets: ['settings/editorconfig'],
    contexts: [
      {
        path: 'packages/ui',
        profile: 'javascript',
        conditions: ['test', 'napi'],
      },
      {
        path: 'crates/core',
        profile: 'rust',
        conditions: ['codeql'],
      },
      { path: '.', profile: 'cpp' },
    ],
  })

  assert.deepEqual(resolved, {
    schemaVersion: 1,
    universal: 'universal',
    snippets: ['settings/editorconfig'],
    contexts: [
      {
        path: '.',
        profile: 'cpp',
        conditions: [],
        layers: ['cpp'],
      },
      {
        path: 'crates/core',
        profile: 'rust',
        conditions: ['codeql'],
        layers: ['rust', 'cargo', 'codeql'],
      },
      {
        path: 'packages/ui',
        profile: 'javascript',
        conditions: ['napi', 'test'],
        layers: ['napi', 'test'],
      },
    ],
  })
})

test('rejects invalid and colliding context paths', () => {
  for (const contextPath of [
    '../escape',
    '/absolute',
    'packages\\ui',
    'packages//ui',
    'packages/./ui',
    'packages/../ui',
  ]) {
    assert.throws(
      () =>
        parseConfig({
          schemaVersion: 2,
          snippets: [],
          contexts: [{ path: contextPath, profile: 'rust' }],
        }),
      /Invalid Vowen config/,
      contextPath,
    )
  }

  assert.throws(
    () =>
      parseConfig({
        schemaVersion: 2,
        snippets: [],
        contexts: [
          { path: 'packages/App', profile: 'rust' },
          { path: 'packages/app', profile: 'cpp' },
        ],
      }),
    /case-insensitive duplicates/,
  )
})

test('validates profile and condition identifiers with the ATA schema', () => {
  for (const context of [
    { path: '.', profile: 'python' },
    { path: '.', profile: 'rust', conditions: ['unlisted'] },
  ]) {
    assert.throws(
      () =>
        parseConfig({
          schemaVersion: 2,
          snippets: [],
          contexts: [context],
        }),
      /Invalid Vowen config/,
    )
  }
})

test('validates migrated project policy in the canonical v2 config', () => {
  const config = {
    schemaVersion: 2,
    snippets: [],
    contexts: [{ path: '.', profile: 'javascript', conditions: ['npm'] }],
    project: {
      repository: { name: 'sample-repo', shape: 'mono' },
      build: {
        source: 'npm-registry',
        artifact: 'js',
        coverageArtifacts: ['coverage/v8'],
      },
      release: {
        targets: [{ source: 'npm-registry', artifact: 'js' }],
        line: { tagPattern: 'v*' },
        versionSource: 'package.json',
        changelog: true,
        github: false,
        publishedPackages: ['@sample/repo'],
      },
      capabilities: { cargo: ['crates/core/Cargo.toml'] },
      assistance: { local: true, localWorkflow: false },
      documentation: {
        surfaces: [
          {
            kind: 'api',
            hub: 'docs/api',
            sources: ['src/index.mts'],
            generate: 'pnpm docs:api',
            check: 'pnpm docs:api:check',
          },
        ],
      },
      workspace: { catalogDriftIgnore: ['packages/legacy'] },
      quality: {
        testLanes: { fast: ['test/unit'] },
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
    },
  }

  assert.equal(parseConfig(config), config)
  assert.throws(
    () =>
      parseConfig({
        ...config,
        project: {
          ...config.project,
          quality: {
            ...config.project.quality,
            untestedEntryScripts: { grandfathered: ['../outside.mts'] },
          },
        },
      }),
    /Invalid Vowen config/,
  )
  assert.throws(
    () =>
      parseConfig({
        ...config,
        project: { ...config.project, codexSkills: { default: true } },
      }),
    /Invalid Vowen config/,
  )
})

test('rejects the superseded snippet-only config schema', () => {
  assert.throws(
    () => parseConfig({ schemaVersion: 1, snippets: [] }),
    /Invalid Vowen config/,
  )
})

test('snippet plans accept schema v2 and preserve context selections', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-context-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const config = {
    $schema: './config.schema.json',
    schemaVersion: 2,
    snippets: ['settings/editorconfig'],
    contexts: [{ path: 'packages/core', profile: 'rust' }],
  }
  mkdirSync(path.join(root, '.vowen'), { recursive: true })
  writeFileSync(path.join(root, '.vowen/config.json'), JSON.stringify(config))

  const proposal = plan(root, ['settings/rustfmt'])
  const nextConfig = JSON.parse(
    proposal.changes.find(change => change.file === '.vowen/config.json').after,
  )
  const generatedContext = JSON.parse(
    proposal.changes.find(change => change.file === '.vowen/context.json')
      .after,
  )

  assert.deepEqual(nextConfig.contexts, config.contexts)
  assert.deepEqual(nextConfig.snippets, [
    'settings/editorconfig',
    'settings/rustfmt',
  ])
  assert.deepEqual(generatedContext.repository.contexts, [
    {
      path: 'packages/core',
      profile: 'rust',
      conditions: [],
      layers: ['rust', 'cargo'],
    },
  ])
  for (const file of [
    '.editorconfig',
    '.vowen/config.schema.json',
    'packages/core/rustfmt.toml',
    'packages/core/clippy.toml',
  ]) {
    assert.equal(
      proposal.changes.find(change => change.file === file)?.status,
      'create',
      file,
    )
  }

  apply(proposal)
  const generated = path.join(root, '.editorconfig')
  const lock = path.join(root, '.vowen/snippets.lock.json')
  assert.equal(statSync(generated).mode & 0o222, 0)
  for (const file of [
    '.vowen/config.schema.json',
    'packages/core/rustfmt.toml',
    'packages/core/clippy.toml',
  ]) {
    assert.equal(statSync(path.join(root, file)).mode & 0o222, 0, file)
  }
  assert.equal(statSync(lock).mode & 0o222, 0)
  assert.equal(
    JSON.parse(
      readFileSync(path.join(root, '.vowen/config.schema.json'), 'utf8'),
    ).properties.schemaVersion.const,
    2,
  )
  assert.notEqual(
    statSync(path.join(root, '.vowen/config.json')).mode & 0o200,
    0,
  )

  chmodSync(generated, 0o644)
  const permissionPlan = plan(root)
  assert.equal(
    permissionPlan.changes.find(change => change.file === '.editorconfig')
      .status,
    'update',
  )
  apply(permissionPlan)
  assert.equal(statSync(generated).mode & 0o222, 0)
})
