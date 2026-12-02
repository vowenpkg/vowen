import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { parseConfig } from '../../src/vowen/config.mts'
import {
  discoverRepositoryContexts,
  resolveRepositoryContext,
} from '../../src/vowen/context.mts'
import { apply, plan } from '../../src/vowen/plan.mts'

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
        layers: ['universal', 'cpp'],
      },
      {
        path: 'crates/core',
        profile: 'rust',
        conditions: ['codeql'],
        layers: ['universal', 'rust', 'cargo', 'codeql'],
      },
      {
        path: 'packages/ui',
        profile: 'javascript',
        conditions: ['napi', 'test'],
        layers: ['universal', 'napi', 'test'],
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
          { path: 'packages/app', profile: 'rust' },
        ],
      }),
    /case-insensitive duplicates/,
  )

  assert.deepEqual(
    resolveRepositoryContext({
      schemaVersion: 2,
      snippets: [],
      contexts: [
        { path: '.', profile: 'rust' },
        { path: '.', profile: 'javascript' },
      ],
    }).contexts.map(({ path: contextPath, profile }) => ({
      path: contextPath,
      profile,
    })),
    [
      { path: '.', profile: 'javascript' },
      { path: '.', profile: 'rust' },
    ],
  )

  const workspace = mkdtempSync(path.join(os.tmpdir(), 'vowen-workspace-'))
  try {
    writeFileSync(path.join(workspace, 'pnpm-workspace.yaml'), 'packages: []\n')
    assert.equal(discoverRepositoryContexts(workspace).topology.shape, 'mono')
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('same-path mixed profiles retain separate deterministic layers', () => {
  const resolved = resolveRepositoryContext({
    schemaVersion: 2,
    snippets: [],
    contexts: [
      { path: '.', profile: 'rust' },
      { path: '.', profile: 'javascript', conditions: ['npm'] },
    ],
  })

  assert.deepEqual(
    resolved.contexts.map(({ profile, layers }) => ({ profile, layers })),
    [
      {
        profile: 'javascript',
        layers: ['universal', 'npm'],
      },
      {
        profile: 'rust',
        layers: ['universal', 'rust', 'cargo'],
      },
    ],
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

test('discovers npm, Rust, Go, and C++ contexts without scanning generated trees', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-discovery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      packageManager: 'npm@11.0.0',
      workspaces: ['packages/*'],
    }),
  )
  writeFileSync(
    path.join(root, 'Cargo.toml'),
    '[workspace]\nmembers = ["crates/*"]\n',
  )
  mkdirSync(path.join(root, 'crates/core'), { recursive: true })
  writeFileSync(
    path.join(root, 'crates/core/Cargo.toml'),
    '[package]\nname = "core"\n',
  )
  mkdirSync(path.join(root, 'packages/api'), { recursive: true })
  writeFileSync(
    path.join(root, 'packages/api/go.mod'),
    'module example.test/api\n',
  )
  mkdirSync(path.join(root, 'packages/native'), { recursive: true })
  writeFileSync(
    path.join(root, 'packages/native/CMakeLists.txt'),
    'project(native)\n',
  )
  mkdirSync(path.join(root, 'node_modules/ignored'), { recursive: true })
  writeFileSync(
    path.join(root, 'node_modules/ignored/package.json'),
    JSON.stringify({}),
  )
  mkdirSync(path.join(root, 'target/ignored'), { recursive: true })
  writeFileSync(
    path.join(root, 'target/ignored/Cargo.toml'),
    '[package]\nname = "ignored"\n',
  )
  mkdirSync(path.join(root, 'vendor/nested'), { recursive: true })
  writeFileSync(
    path.join(root, 'vendor/nested/go.mod'),
    'module example.test/vendor\n',
  )

  assert.deepEqual(discoverRepositoryContexts(root), {
    schemaVersion: 1,
    contexts: [
      { path: '.', profile: 'javascript', conditions: ['npm'] },
      { path: '.', profile: 'rust', conditions: [] },
      { path: 'crates/core', profile: 'rust', conditions: [] },
      { path: 'packages/api', profile: 'go', conditions: [] },
      { path: 'packages/native', profile: 'cpp', conditions: [] },
    ],
    topology: {
      shape: 'mono',
      workspaceRoots: ['.'],
      nestedRepositories: [],
      multiRepository: 'not-inferred',
    },
  })
})

test('does not infer npm from non-npm package managers or cross nested repositories', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-discovery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ packageManager: 'pnpm@10.0.0' }),
  )
  mkdirSync(path.join(root, 'other/.git'), { recursive: true })
  writeFileSync(path.join(root, 'other/go.mod'), 'module example.test/other\n')

  assert.deepEqual(discoverRepositoryContexts(root), {
    schemaVersion: 1,
    contexts: [{ path: '.', profile: 'javascript', conditions: [] }],
    topology: {
      shape: 'unknown',
      workspaceRoots: [],
      nestedRepositories: ['other'],
      multiRepository: 'nested-repositories-detected',
    },
  })
})

test('discovers npm conditions only from npm markers and keeps npm settings unsupported', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-npm-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'packages/npm-app'), { recursive: true })
  writeFileSync(path.join(root, 'packages/npm-app/package.json'), '{}')
  writeFileSync(path.join(root, 'packages/npm-app/package-lock.json'), '{}')
  mkdirSync(path.join(root, 'packages/unknown-app'), { recursive: true })
  writeFileSync(path.join(root, 'packages/unknown-app/package.json'), '{}')

  assert.deepEqual(discoverRepositoryContexts(root).contexts, [
    { path: 'packages/npm-app', profile: 'javascript', conditions: ['npm'] },
    { path: 'packages/unknown-app', profile: 'javascript', conditions: [] },
  ])
})

test('nested Git roots are not scanned as workspace contexts and make topology unknown', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-topology-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'pnpm-workspace.yaml'), 'packages: []\n')
  mkdirSync(path.join(root, 'packages/rust/.git'), { recursive: true })
  writeFileSync(
    path.join(root, 'packages/rust/Cargo.toml'),
    '[package]\nname = "nested"\n',
  )
  mkdirSync(path.join(root, 'packages/service'), { recursive: true })
  writeFileSync(
    path.join(root, 'packages/service/go.mod'),
    'module example.test/service\n',
  )

  const discovered = discoverRepositoryContexts(root)
  assert.deepEqual(discovered.contexts, [
    { path: 'packages/service', profile: 'go', conditions: [] },
  ])
  assert.deepEqual(discovered.topology, {
    shape: 'unknown',
    workspaceRoots: ['.'],
    nestedRepositories: ['packages/rust'],
    multiRepository: 'nested-repositories-detected',
  })
})

test('reports invalid package metadata instead of guessing', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-discovery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'package.json'), '{')
  assert.throws(
    () => discoverRepositoryContexts(root),
    /Cannot inspect .*package\.json/,
  )
})

test(
  'context discovery surfaces malformed filesystem marker loops',
  {
    skip: process.platform === 'win32',
  },
  t => {
    const packageRoot = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-marker-loop-'),
    )
    t.after(() => rmSync(packageRoot, { recursive: true, force: true }))
    symlinkSync('package.json', path.join(packageRoot, 'package.json'))
    assert.throws(
      () => discoverRepositoryContexts(packageRoot),
      error => error.code === 'ELOOP',
    )

    rmSync(path.join(packageRoot, 'package.json'))
    const gitRoot = path.join(packageRoot, 'nested')
    mkdirSync(gitRoot)
    symlinkSync('.git', path.join(gitRoot, '.git'))
    assert.throws(
      () => discoverRepositoryContexts(packageRoot),
      error => error.code === 'ELOOP',
    )
  },
)

test('context discovery treats a manifest read race as non-npm', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-discovery-race-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'package.json'), '{"name":"fixture"}')
  const contextModule = new URL('../../src/vowen/context.mts', import.meta.url)
    .href
  const code = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const original = fs.readFileSync; let failOnce = true; fs.readFileSync = function(file, ...args) { if (failOnce && String(file).endsWith('package.json')) { failOnce = false; const error = new Error('manifest disappeared'); error.code = 'ENOENT'; throw error; } return original.call(this, file, ...args); }; syncBuiltinESMExports(); const { discoverRepositoryContexts } = await import(${JSON.stringify(contextModule)}); process.stdout.write(JSON.stringify(discoverRepositoryContexts(${JSON.stringify(root)})));`
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', code],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).contexts, [
    { path: '.', profile: 'javascript', conditions: [] },
  ])
})

test('context discovery is read-only', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-read-only-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'go.mod'), 'module example.test/read-only\n')
  const before = readdirSync(root).toSorted()

  discoverRepositoryContexts(root)

  assert.deepEqual(readdirSync(root).toSorted(), before)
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
      layers: ['universal', 'rust', 'cargo'],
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
