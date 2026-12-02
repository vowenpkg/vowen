import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  discoverWorkspacePackages,
  expandWorkspaceGlob,
  findWorkspacePackageByName,
  readManifest,
  readNpmWorkspaceConfig,
  resolveNpmWorkspaceLayout,
  workspacePublishableNames,
} from '../../../../../.vowen/scripts/registry/npm/workspace.mts'

const rootPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
)

test('npm workspace resolves the configured scanner core and publishable adapters', async () => {
  const config = readNpmWorkspaceConfig(rootPath)
  const layout = resolveNpmWorkspaceLayout(rootPath)
  assert.equal(config?.mainPackage, '@vowen/core-security-scanner')
  assert.equal(layout.kind, 'multi')
  assert.equal(layout.main?.name, '@vowen/core-security-scanner')
  assert.deepEqual(
    layout.packages.map(pkg => pkg.name),
    [
      '@vowen/ai',
      '@vowen/aube-security-scanner',
      '@vowen/bom',
      '@vowen/bun-security-scanner',
      '@vowen/check',
      '@vowen/claude-security-plugin',
      '@vowen/cli',
      '@vowen/core-security-scanner',
      '@vowen/fmt',
      '@vowen/guard',
      '@vowen/lint',
      '@vowen/mcp',
      '@vowen/opencode-security-plugin',
      '@vowen/pasta',
      '@vowen/prim',
      '@vowen/purl',
      '@vowen/sec',
      '@vowen/security-patches',
      '@vowen/ship',
    ],
  )
  assert.equal(layout.versionSource.version, '0.1.0')
  const bunManifest = JSON.parse(
    await readFile(
      path.join(rootPath, 'packages/bun-security-scanner/package.json'),
      'utf8',
    ),
  ) as { engines?: { bun?: string; node?: string } }
  assert.equal(bunManifest.engines?.bun, '>=1.4.4')
  assert.equal(bunManifest.engines?.node, '^22.23.4 || ^24.22.1 || >=26.12.1')

  for (const packageName of [
    'aube-security-scanner',
    'core-security-scanner',
  ]) {
    const manifest = JSON.parse(
      await readFile(
        path.join(rootPath, `packages/${packageName}/package.json`),
        'utf8',
      ),
    ) as { engines?: { node?: string } }
    assert.equal(manifest.engines?.node, '^22.23.4 || ^24.22.1 || >=26.12.1')
  }

  const aubeReadme = await readFile(
    path.join(rootPath, 'packages/aube-security-scanner/README.md'),
    'utf8',
  )
  assert.match(aubeReadme, /"aube": ">=2\.9\.0"/)
  assert.match(aubeReadme, /engineStrict: true/)
})

test('readNpmWorkspaceConfig accepts a missing optional file', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vowen-npm-workspace-'))
  try {
    assert.equal(readNpmWorkspaceConfig(root), undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('readNpmWorkspaceConfig rejects malformed and unsupported configuration', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vowen-npm-workspace-'))
  const configDirectory = path.join(root, '.vowen')
  const configPath = path.join(configDirectory, 'npm-workspace.json')
  await mkdir(configDirectory)
  try {
    await writeFile(configPath, '{')
    assert.throws(() => readNpmWorkspaceConfig(root), /expected JSON/)
    await writeFile(
      configPath,
      JSON.stringify({ schemaVersion: 2, mainPackage: 'pkg' }),
    )
    assert.throws(() => readNpmWorkspaceConfig(root), /schemaVersion 1/)
    await writeFile(
      configPath,
      JSON.stringify({ schemaVersion: 1, mainPackage: '' }),
    )
    assert.throws(() => readNpmWorkspaceConfig(root), /schemaVersion 1/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function makeTmpRoot(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-npm-ws-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(value, null, 2))
}

test('readNpmWorkspaceConfig rejects null and non-object values', t => {
  const root = makeTmpRoot(t)
  const configPath = path.join(root, '.vowen', 'npm-workspace.json')
  writeJson(configPath, null)
  assert.throws(() => readNpmWorkspaceConfig(root), /schemaVersion 1/)
  writeJson(configPath, 'not-an-object')
  assert.throws(() => readNpmWorkspaceConfig(root), /schemaVersion 1/)
  writeJson(configPath, { schemaVersion: 1, mainPackage: 123 })
  assert.throws(() => readNpmWorkspaceConfig(root), /schemaVersion 1/)
})

test('readManifest returns undefined for missing or malformed files and parses valid JSON', t => {
  const root = makeTmpRoot(t)
  const missing = path.join(root, 'missing.json')
  assert.equal(readManifest(missing), undefined)

  const malformed = path.join(root, 'bad.json')
  writeFileSync(malformed, '{bad json')
  assert.equal(readManifest(malformed), undefined)

  const valid = path.join(root, 'package.json')
  writeJson(valid, { name: 'demo', version: '1.0.0' })
  assert.deepEqual(readManifest(valid), { name: 'demo', version: '1.0.0' })
})

test('expandWorkspaceGlob expands literal, wildcard, and partial-wildcard segments safely', t => {
  const root = makeTmpRoot(t)
  mkdirSync(path.join(root, 'packages', 'alpha'), { recursive: true })
  mkdirSync(path.join(root, 'packages', 'beta'), { recursive: true })
  writeFileSync(path.join(root, 'packages', 'not-a-dir'), 'file')
  mkdirSync(path.join(root, 'scoped', '@org', 'pkg-one'), { recursive: true })
  mkdirSync(path.join(root, 'scoped', '@org', 'pkg-two'), { recursive: true })
  mkdirSync(path.join(root, 'scoped', 'other', 'pkg-three'), {
    recursive: true,
  })
  mkdirSync(path.join(root, 'overlap', 'a'), { recursive: true })
  mkdirSync(path.join(root, 'overlap', 'aa'), { recursive: true })
  mkdirSync(path.join(root, 'overlap', 'aba'), { recursive: true })

  assert.deepEqual(expandWorkspaceGlob(root, 'packages/alpha'), [
    path.join(root, 'packages', 'alpha'),
  ])
  assert.deepEqual(expandWorkspaceGlob(root, 'packages/missing'), [])
  assert.deepEqual(expandWorkspaceGlob(root, 'packages/*'), [
    path.join(root, 'packages', 'alpha'),
    path.join(root, 'packages', 'beta'),
  ])
  // Unreadable / non-directory parents for both `*` and partial-`*` segments.
  assert.deepEqual(expandWorkspaceGlob(root, 'packages/not-a-dir/*'), [])
  assert.deepEqual(expandWorkspaceGlob(root, 'packages/not-a-dir/pkg-*'), [])

  assert.deepEqual(expandWorkspaceGlob(root, 'scoped/@*/*'), [
    path.join(root, 'scoped', '@org', 'pkg-one'),
    path.join(root, 'scoped', '@org', 'pkg-two'),
  ])
  assert.deepEqual(expandWorkspaceGlob(root, 'overlap/a*a'), [
    path.join(root, 'overlap', 'aa'),
    path.join(root, 'overlap', 'aba'),
  ])
})

test('discoverWorkspacePackages handles missing yaml, negations, root exclusion, non-publishables, and platform dirs', t => {
  const root = makeTmpRoot(t)
  assert.deepEqual(discoverWorkspacePackages(root), [])

  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    [
      'packages:',
      "  - '.'",
      "  - 'packages/*'",
      "  - 'packages/core'",
      "  - 'packages/core/npm/*'",
      "  - '!packages/ignored'",
      '',
    ].join('\n'),
  )
  writeJson(path.join(root, 'package.json'), {
    name: 'root-pkg',
    private: true,
    version: '0.0.0',
  })
  writeJson(path.join(root, 'packages', 'ignored', 'package.json'), {
    name: '@org/ignored',
    version: '1.0.0',
  })
  writeJson(path.join(root, 'packages', 'private-pkg', 'package.json'), {
    name: '@org/private',
    private: true,
    version: '1.0.0',
  })
  writeJson(path.join(root, 'packages', 'no-version', 'package.json'), {
    name: '@org/no-version',
  })
  writeJson(path.join(root, 'packages', 'core', 'package.json'), {
    name: '@org/core',
    version: '1.2.3',
  })
  mkdirSync(path.join(root, 'packages', 'core', 'scripts'), {
    recursive: true,
  })
  writeFileSync(
    path.join(root, 'packages', 'core', 'scripts', 'make-npm-dirs.mts'),
    '// generator\n',
  )
  writeJson(
    path.join(root, 'packages', 'core', 'npm', 'darwin-arm64', 'package.json'),
    {
      name: '@org/core-darwin-arm64',
      version: '1.2.3',
    },
  )
  // Non-directory entry inside npm/ should be ignored by generatedPlatformDirs.
  writeFileSync(
    path.join(root, 'packages', 'core', 'npm', 'README.txt'),
    'ignore',
  )

  // Package with generator but no npm/ directory yet.
  writeJson(path.join(root, 'packages', 'addon', 'package.json'), {
    name: '@org/addon',
    version: '1.2.3',
  })
  mkdirSync(path.join(root, 'packages', 'addon', 'scripts'), {
    recursive: true,
  })
  writeFileSync(
    path.join(root, 'packages', 'addon', 'scripts', 'make-npm-dirs.mts'),
    '// generator\n',
  )

  // Auto-discovered generated platform package (not listed in pnpm-workspace.yaml).
  writeJson(path.join(root, 'packages', 'cli', 'package.json'), {
    name: '@org/cli',
    version: '1.2.3',
  })
  mkdirSync(path.join(root, 'packages', 'cli', 'scripts'), { recursive: true })
  writeFileSync(
    path.join(root, 'packages', 'cli', 'scripts', 'make-npm-dirs.mts'),
    '// generator\n',
  )
  writeJson(
    path.join(root, 'packages', 'cli', 'npm', 'linux-x64', 'package.json'),
    {
      name: '@org/cli-linux-x64',
      version: '1.2.3',
    },
  )

  const discovered = discoverWorkspacePackages(root)
  assert.deepEqual(
    discovered.map(p => ({
      name: p.name,
      platform: p.platform,
      platformOwner: p.platformOwner,
      relDir: p.relDir,
    })),
    [
      {
        name: '@org/addon',
        platform: false,
        platformOwner: undefined,
        relDir: 'packages/addon',
      },
      {
        name: '@org/cli',
        platform: false,
        platformOwner: undefined,
        relDir: 'packages/cli',
      },
      {
        name: '@org/cli-linux-x64',
        platform: true,
        platformOwner: '@org/cli',
        relDir: 'packages/cli/npm/linux-x64',
      },
      {
        name: '@org/core',
        platform: false,
        platformOwner: undefined,
        relDir: 'packages/core',
      },
      {
        name: '@org/core-darwin-arm64',
        platform: true,
        platformOwner: '@org/core',
        relDir: 'packages/core/npm/darwin-arm64',
      },
    ],
  )
})

test('resolveNpmWorkspaceLayout resolves single, redirected, and private-versioned root layouts', t => {
  // 1. Publishable root -> single layout
  const singleRoot = makeTmpRoot(t)
  writeJson(path.join(singleRoot, 'package.json'), {
    name: 'plain-pkg',
    repository: 'org/plain-pkg',
    version: '1.0.0',
  })
  const singleLayout = resolveNpmWorkspaceLayout(singleRoot)
  assert.equal(singleLayout.kind, 'single')
  assert.equal(singleLayout.main, undefined)
  assert.equal(singleLayout.versionSource.name, 'plain-pkg')
  assert.equal(singleLayout.versionSource.relManifestPath, 'package.json')
  assert.equal(singleLayout.versionSource.version, '1.0.0')
  assert.deepEqual(
    workspacePublishableNames(singleRoot),
    new Set(['plain-pkg']),
  )
  assert.equal(findWorkspacePackageByName(singleLayout, 'other'), undefined)
  const foundSingle = findWorkspacePackageByName(singleLayout, 'plain-pkg')
  assert.equal(foundSingle?.name, 'plain-pkg')
  assert.equal(foundSingle?.relManifestPath, 'package.json')

  // Simulate mutated/missing subject manifest after layout resolution
  rmSync(path.join(singleRoot, 'package.json'))
  assert.equal(findWorkspacePackageByName(singleLayout, 'plain-pkg'), undefined)

  // 2. Private root with publishConfig.directory redirect -> single layout
  const redirectedRoot = makeTmpRoot(t)
  writeJson(path.join(redirectedRoot, 'package.json'), {
    name: 'root-wrapper',
    private: true,
    publishConfig: { directory: 'dist-pkg' },
    version: '0.0.0',
  })
  writeJson(path.join(redirectedRoot, 'dist-pkg', 'package.json'), {
    name: 'published-sub',
    version: '2.1.0',
  })
  const redirectedLayout = resolveNpmWorkspaceLayout(redirectedRoot)
  assert.equal(redirectedLayout.kind, 'single')
  assert.equal(redirectedLayout.versionSource.name, 'published-sub')
  assert.equal(
    redirectedLayout.versionSource.relManifestPath,
    'dist-pkg/package.json',
  )

  // 3. Private versioned root with no publishable workspace packages -> bump-only single layout
  const bumpOnlyRoot = makeTmpRoot(t)
  writeJson(path.join(bumpOnlyRoot, 'package.json'), {
    name: 'vowen-bump-only',
    private: true,
    version: '3.4.5',
  })
  const bumpOnlyLayout = resolveNpmWorkspaceLayout(bumpOnlyRoot)
  assert.equal(bumpOnlyLayout.kind, 'single')
  assert.equal(bumpOnlyLayout.versionSource.relManifestPath, 'package.json')
  assert.equal(bumpOnlyLayout.versionSource.version, '3.4.5')

  // 4. Empty / versionless root with no workspace packages -> throws loud
  const emptyRoot = makeTmpRoot(t)
  writeJson(path.join(emptyRoot, 'package.json'), {
    name: 'empty-root',
    private: true,
  })
  assert.throws(
    () => resolveNpmWorkspaceLayout(emptyRoot),
    /No publishable npm package found in this repo/,
  )
})

test('resolveNpmWorkspaceLayout handles multi-package main selection, version sources, and lookup', t => {
  // 1. Single loader without config, root carries non-0.0.0 version & repository fallback
  const oneLoaderRoot = makeTmpRoot(t)
  writeJson(path.join(oneLoaderRoot, 'package.json'), {
    name: 'root-monorepo',
    private: true,
    version: '2.5.0',
  })
  writeFileSync(
    path.join(oneLoaderRoot, 'pnpm-workspace.yaml'),
    "packages:\n  - 'packages/*'\n",
  )
  writeJson(path.join(oneLoaderRoot, 'packages', 'main', 'package.json'), {
    name: '@org/main',
    repository: 'org/repo',
    version: '1.0.0',
  })
  const oneLoaderLayout = resolveNpmWorkspaceLayout(oneLoaderRoot)
  assert.equal(oneLoaderLayout.kind, 'multi')
  assert.equal(oneLoaderLayout.main?.name, '@org/main')
  assert.equal(oneLoaderLayout.repository, 'org/repo')
  assert.equal(oneLoaderLayout.versionSource.relManifestPath, 'package.json')
  assert.equal(oneLoaderLayout.versionSource.version, '2.5.0')
  assert.deepEqual(
    workspacePublishableNames(oneLoaderRoot),
    new Set(['@org/main']),
  )
  assert.equal(
    findWorkspacePackageByName(oneLoaderLayout, '@org/main')?.name,
    '@org/main',
  )
  assert.equal(findWorkspacePackageByName(oneLoaderLayout, 'absent'), undefined)

  // 2. Multiple loaders, one owns generator -> selects generator owner; 0.0.0 root defers version to main
  const genOwnerRoot = makeTmpRoot(t)
  writeJson(path.join(genOwnerRoot, 'package.json'), {
    name: 'root-monorepo',
    private: true,
    repository: 'org/root-repo',
    version: '0.0.0',
  })
  writeFileSync(
    path.join(genOwnerRoot, 'pnpm-workspace.yaml'),
    "packages:\n  - 'packages/*'\n",
  )
  writeJson(path.join(genOwnerRoot, 'packages', 'helper', 'package.json'), {
    name: '@org/helper',
    version: '0.9.0',
  })
  writeJson(path.join(genOwnerRoot, 'packages', 'native', 'package.json'), {
    name: '@org/native',
    version: '0.9.0',
  })
  mkdirSync(path.join(genOwnerRoot, 'packages', 'native', 'scripts'), {
    recursive: true,
  })
  writeFileSync(
    path.join(
      genOwnerRoot,
      'packages',
      'native',
      'scripts',
      'make-npm-dirs.mts',
    ),
    '// gen\n',
  )
  const genLayout = resolveNpmWorkspaceLayout(genOwnerRoot)
  assert.equal(genLayout.main?.name, '@org/native')
  assert.equal(genLayout.repository, 'org/root-repo')
  assert.equal(
    genLayout.versionSource.relManifestPath,
    'packages/native/package.json',
  )
  assert.equal(genLayout.versionSource.version, '0.9.0')

  // 3. Multiple loaders with 0 generator owners and no config -> throws loud
  rmSync(
    path.join(
      genOwnerRoot,
      'packages',
      'native',
      'scripts',
      'make-npm-dirs.mts',
    ),
  )
  assert.throws(
    () => resolveNpmWorkspaceLayout(genOwnerRoot),
    /Cannot determine the MAIN npm package/,
  )

  // 4. Configured mainPackage that does not exist among loaders -> throws loud
  writeJson(path.join(genOwnerRoot, '.vowen', 'npm-workspace.json'), {
    schemaVersion: 1,
    mainPackage: '@org/does-not-exist',
  })
  assert.throws(
    () => resolveNpmWorkspaceLayout(genOwnerRoot),
    /Cannot resolve npm workspace main package/,
  )
})
