import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type {
  NpmWorkspaceLayout,
  WorkspaceManifestShape,
  WorkspacePackage,
} from '../../../../../.vowen/scripts/registry/npm/workspace.mts'
import {
  checkVersionLockstep,
  computePublishOrder,
  findAbsentPlatformPackages,
  findHollowPackages,
  hasMachineBuiltPayload,
  isSourceExportTargetIncluded,
  planLockstepManifestWrites,
  replaceManifestVersion,
  requiredPayloadFiles,
  requiredPayloadPatterns,
} from '../../../../../.vowen/scripts/registry/npm/workspace-plan.mts'

function makePkg(
  overrides: Partial<WorkspacePackage> & {
    manifest?: WorkspaceManifestShape
    name: string
  },
): WorkspacePackage {
  const { manifest, name, ...rest } = overrides
  return {
    dir: `/tmp/fake/${name}`,
    generatorPath: undefined,
    manifest: manifest ?? { name, version: rest.version ?? '1.0.0' },
    manifestPath: `/tmp/fake/${name}/package.json`,
    name,
    platform: false,
    platformOwner: undefined,
    relDir: `packages/${name}`,
    relManifestPath: `packages/${name}/package.json`,
    version: '1.0.0',
    ...rest,
  }
}

function makeMultiLayout(
  packages: WorkspacePackage[],
  version = '1.0.0',
): NpmWorkspaceLayout {
  return {
    kind: 'multi',
    main: packages[0],
    packages,
    repository: undefined,
    rootPath: '/tmp/fake',
    subject: undefined,
    versionSource: {
      name: packages[0]?.name ?? 'root',
      relManifestPath: 'package.json',
      version,
    },
  }
}

test('checkVersionLockstep returns empty for single layouts and detects version & dependency drift in multi layouts', () => {
  const singleLayout: NpmWorkspaceLayout = {
    kind: 'single',
    main: undefined,
    packages: [],
    repository: undefined,
    rootPath: '/tmp/fake',
    subject: undefined,
    versionSource: {
      name: 'single-pkg',
      relManifestPath: 'package.json',
      version: '1.0.0',
    },
  }
  assert.deepEqual(checkVersionLockstep(singleLayout), [])

  const aligned = [
    makePkg({
      manifest: {
        dependencies: {
          '@scope/b': '1.0.0',
          external: '2.0.0',
        },
        name: '@scope/a',
        optionalDependencies: {
          '@scope/b': 'workspace:*',
        },
        peerDependencies: {
          '@scope/b': '^1.0.0',
        },
        version: '1.0.0',
      },
      name: '@scope/a',
      relManifestPath: 'packages/a/package.json',
      version: '1.0.0',
    }),
    makePkg({
      manifest: { name: '@scope/b', version: '1.0.0' },
      name: '@scope/b',
      relManifestPath: 'packages/b/package.json',
      version: '1.0.0',
    }),
  ]
  assert.deepEqual(checkVersionLockstep(makeMultiLayout(aligned, '1.0.0')), [])

  const drifted = [
    makePkg({
      manifest: {
        dependencies: { '@scope/b': '0.9.0' },
        name: '@scope/a',
        optionalDependencies: { '@scope/c': '0.8.0' },
        peerDependencies: { '@scope/c': '0.7.0' },
        version: '1.0.0',
      },
      name: '@scope/a',
      relManifestPath: 'packages/a/package.json',
      version: '1.0.0',
    }),
    makePkg({
      manifest: { name: '@scope/b', version: '0.9.0' },
      name: '@scope/b',
      relManifestPath: 'packages/b/package.json',
      version: '0.9.0',
    }),
    makePkg({
      manifest: { name: '@scope/c', version: '1.0.0' },
      name: '@scope/c',
      relManifestPath: 'packages/c/package.json',
      version: '1.0.0',
    }),
  ]
  assert.deepEqual(checkVersionLockstep(makeMultiLayout(drifted, '1.0.0')), [
    'packages/a/package.json: dependencies["@scope/b"] pins 0.9.0 != 1.0.0',
    'packages/a/package.json: optionalDependencies["@scope/c"] pins 0.8.0 != 1.0.0',
    'packages/a/package.json: peerDependencies["@scope/c"] pins 0.7.0 != 1.0.0',
    'packages/b/package.json: version 0.9.0 != 1.0.0 (the version source, package.json)',
  ])
})

test('computePublishOrder orders dependencies before dependents deterministically and detects cycles', () => {
  assert.deepEqual(computePublishOrder([]), { cycle: undefined, order: [] })

  const loader = makePkg({
    manifest: {
      dependencies: { '@scope/core': '1.0.0', external: '1.0.0' },
      name: '@scope/loader',
      optionalDependencies: {
        '@scope/loader-darwin-arm64': '1.0.0',
        '@scope/loader-linux-x64': '1.0.0',
      },
      peerDependencies: { '@scope/loader': '1.0.0' },
    },
    name: '@scope/loader',
  })
  const core = makePkg({ name: '@scope/core' })
  const darwin = makePkg({ name: '@scope/loader-darwin-arm64', platform: true })
  const linux = makePkg({ name: '@scope/loader-linux-x64', platform: true })

  const ordered = computePublishOrder([loader, linux, core, darwin])
  assert.equal(ordered.cycle, undefined)
  assert.deepEqual(
    ordered.order.map(pkg => pkg.name),
    [
      '@scope/core',
      '@scope/loader-darwin-arm64',
      '@scope/loader-linux-x64',
      '@scope/loader',
    ],
  )

  const leaf = makePkg({ name: 'alpha' })
  const cycleA = makePkg({
    manifest: {
      dependencies: { beta: '1.0.0', alpha: '1.0.0' },
      name: 'gamma',
    },
    name: 'gamma',
  })
  const cycleB = makePkg({
    manifest: { peerDependencies: { gamma: '1.0.0' }, name: 'beta' },
    name: 'beta',
  })

  const cyclic = computePublishOrder([cycleA, cycleB, leaf])
  assert.deepEqual(cyclic, {
    cycle: ['beta', 'gamma'],
    order: [],
  })
})

test('findAbsentPlatformPackages flags missing generated platform siblings only for generator owners', () => {
  const noGen = makePkg({
    generatorPath: undefined,
    manifest: {
      name: 'plain-pkg',
      optionalDependencies: { 'plain-pkg-linux-x64': '1.0.0' },
    },
    name: 'plain-pkg',
  })

  const unscopedLoader = makePkg({
    generatorPath: '/tmp/fake/decmpfs/scripts/make-npm-dirs.mts',
    manifest: {
      name: 'decmpfs',
      optionalDependencies: {
        '@decmpfs/darwin-arm64': '1.0.0',
        '@decmpfs/linux-x64': '1.0.0',
        '@decmpfs/win32-x64': 'workspace:*',
        fsevents: '2.3.3',
      },
    },
    name: 'decmpfs',
  })

  const scopedLoader = makePkg({
    generatorPath: '/tmp/fake/core/scripts/make-npm-dirs.mts',
    manifest: {
      name: '@stuie/core',
      optionalDependencies: {
        '@stuie/core-darwin-arm64': '1.0.0',
        '@stuie/core-linux-x64': '1.0.0',
        '@stuie/shared': '1.0.0',
        chalk: '5.0.0',
      },
    },
    name: '@stuie/core',
  })

  const emptyOptDeps = makePkg({
    generatorPath: '/tmp/fake/empty/scripts/make-npm-dirs.mts',
    manifest: { name: 'empty-gen' },
    name: 'empty-gen',
  })

  const presentUnscoped = makePkg({
    name: '@decmpfs/darwin-arm64',
    platform: true,
    platformOwner: 'decmpfs',
  })
  const presentScoped = makePkg({
    name: '@stuie/core-darwin-arm64',
    platform: true,
    platformOwner: '@stuie/core',
  })
  const presentScopedSibling = makePkg({
    name: '@stuie/shared',
  })

  const reports = findAbsentPlatformPackages([
    noGen,
    unscopedLoader,
    scopedLoader,
    emptyOptDeps,
    presentUnscoped,
    presentScoped,
    presentScopedSibling,
  ])

  assert.deepEqual(
    reports.map(r => ({ missing: r.missing, owner: r.owner.name })),
    [
      { missing: ['@decmpfs/linux-x64'], owner: 'decmpfs' },
      { missing: ['@stuie/core-linux-x64'], owner: '@stuie/core' },
    ],
  )
})

test('findHollowPackages inspects real filesystem payloads for platform packages only', t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-workspace-plan-'))
  t.after(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  const okDir = path.join(tmpDir, 'ok-plat')
  const missingDir = path.join(tmpDir, 'missing-plat')
  const emptyDir = path.join(tmpDir, 'empty-plat')
  mkdirSync(okDir, { recursive: true })
  mkdirSync(missingDir, { recursive: true })
  mkdirSync(emptyDir, { recursive: true })
  writeFileSync(path.join(okDir, 'index.node'), '')

  const nonPlatform = makePkg({
    dir: path.join(tmpDir, 'non-plat'),
    manifest: { main: 'missing.js', name: 'loader' },
    name: 'loader',
    platform: false,
  })
  const okPlatform = makePkg({
    dir: okDir,
    manifest: { files: ['index.node'], name: '@scope/ok' },
    name: '@scope/ok',
    platform: true,
  })
  const missingPlatform = makePkg({
    dir: missingDir,
    manifest: {
      files: ['binding.node', 'index.js'],
      main: 'index.js',
      name: '@scope/missing',
    },
    name: '@scope/missing',
    platform: true,
  })
  const emptyPlatform = makePkg({
    dir: emptyDir,
    manifest: { files: ['*.node'], name: '@scope/empty' },
    name: '@scope/empty',
    platform: true,
  })

  const reports = findHollowPackages([
    nonPlatform,
    okPlatform,
    missingPlatform,
    emptyPlatform,
  ])

  assert.deepEqual(
    reports.map(r => ({ missing: r.missing, pkg: r.pkg.name })),
    [
      { missing: ['binding.node', 'index.js'], pkg: '@scope/missing' },
      {
        missing: ['<no concrete payload declared in files/main>'],
        pkg: '@scope/empty',
      },
    ],
  )
})

test('hasMachineBuiltPayload detects .wasm and .node payloads', () => {
  assert.equal(hasMachineBuiltPayload({ files: ['dist/addon.node'] }), true)
  assert.equal(
    hasMachineBuiltPayload({ exports: { '.': './pkg/core.wasm' } }),
    true,
  )
  assert.equal(
    hasMachineBuiltPayload({ files: ['dist/index.js'], main: 'dist/index.js' }),
    false,
  )
  assert.equal(hasMachineBuiltPayload({}), false)
})

test('isSourceExportTargetIncluded checks relative targets against files field', () => {
  assert.equal(isSourceExportTargetIncluded('src/index.ts', ['dist']), true)
  assert.equal(isSourceExportTargetIncluded('./src/index.ts', undefined), true)
  assert.equal(isSourceExportTargetIncluded('./src/index.ts', ['dist']), false)
  assert.equal(
    isSourceExportTargetIncluded('./src/index.ts', ['src', 'dist']),
    true,
  )
  assert.equal(
    isSourceExportTargetIncluded('./src/index.ts', ['src/*.ts']),
    true,
  )
})

test('replaceManifestVersion and planLockstepManifestWrites preserve formatting and update exact sibling refs only', () => {
  const rawWithNestedVersion = `{
  "name": "@scope/pkg+1",
  "version": "1.2.3",
  "meta": {
    "version": "keep-me"
  }
}
`
  const replaced = replaceManifestVersion(rawWithNestedVersion, '2.0.0-$1')
  assert.equal(
    replaced,
    `{
  "name": "@scope/pkg+1",
  "version": "2.0.0-$1",
  "meta": {
    "version": "keep-me"
  }
}
`,
  )

  const loaderRaw = `{
  "name": "@scope/loader",
  "version": "1.0.0",
  "dependencies": {
    "@scope/core.js": "1.0.0-alpha.1",
    "@scope/util": "workspace:*",
    "@scope/catalog-dep": "catalog:",
    "@scope/npm-alias": "npm:other@1.0.0"
  },
  "optionalDependencies": {
    "@scope/loader-darwin": "1.0.0",
    "@scope/loader": "1.0.0"
  }
}
`
  const alreadyUpdatedRaw = `{
  "name": "@scope/core.js",
  "version": "2.0.0",
  "dependencies": {
    "@scope/loader": "^1.0.0"
  }
}
`
  const writes = planLockstepManifestWrites(
    [
      {
        name: '@scope/loader',
        raw: loaderRaw,
        relManifestPath: 'packages/loader/package.json',
        siblingNames: [
          '@scope/loader',
          '@scope/core.js',
          '@scope/util',
          '@scope/catalog-dep',
          '@scope/npm-alias',
          '@scope/loader-darwin',
        ],
      },
      {
        name: '@scope/core.js',
        raw: alreadyUpdatedRaw,
        relManifestPath: 'packages/core/package.json',
        siblingNames: ['@scope/loader', '@scope/core.js'],
      },
    ],
    '2.0.0',
  )

  assert.deepEqual(writes, [
    {
      relManifestPath: 'packages/loader/package.json',
      updated: `{
  "name": "@scope/loader",
  "version": "2.0.0",
  "dependencies": {
    "@scope/core.js": "2.0.0",
    "@scope/util": "workspace:*",
    "@scope/catalog-dep": "catalog:",
    "@scope/npm-alias": "npm:other@1.0.0"
  },
  "optionalDependencies": {
    "@scope/loader-darwin": "2.0.0",
    "@scope/loader": "1.0.0"
  }
}
`,
    },
  ])
})

test('requiredPayloadFiles and requiredPayloadPatterns extract sorted concrete files and positive globs', () => {
  const manifest: WorkspaceManifestShape = {
    bin: {
      cli: 'bin/cli.mjs',
      globbed: 'bin/*.mjs',
    },
    exports: {
      '.': [
        {
          default: './dist/index.mjs',
          source: './src/index.ts',
          types: './dist/index.d.ts',
        },
        './dist/fallback.cjs',
        './dist/*.js',
        'bare-specifier',
        null,
        42,
      ],
    },
    files: [
      'dist/extra.js',
      'dist/*.map',
      '!dist/ignored.*',
      'assets/{a,b}.bin',
      'native/[arch].node',
      'single-?.txt',
    ],
    main: 'dist/index.cjs',
    module: 'dist/index.mjs',
    types: 'dist/index.d.ts',
    typings: 'dist/legacy.d.ts',
  }

  assert.deepEqual(requiredPayloadFiles(manifest), [
    'bin/cli.mjs',
    'dist/extra.js',
    'dist/fallback.cjs',
    'dist/index.cjs',
    'dist/index.d.ts',
    'dist/index.mjs',
    'dist/legacy.d.ts',
  ])

  assert.deepEqual(
    requiredPayloadFiles({
      bin: 'bin/only.js',
      main: '',
    }),
    ['bin/only.js'],
  )

  assert.deepEqual(requiredPayloadPatterns(manifest), [
    'assets/{a,b}.bin',
    'dist/*.map',
    'native/[arch].node',
    'single-?.txt',
  ])
  assert.deepEqual(requiredPayloadPatterns({}), [])
})
