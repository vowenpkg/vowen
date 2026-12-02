import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  BUN_DEFAULT_INCLUDE,
  GATE_SCRIPT_NAMES,
  ISOLATED_VITEST_CONFIG,
  NODE_TEST_DEFAULT_INCLUDE,
  NON_RUNNABLE_GLOBS,
  ROOT_VITEST_CONFIG,
  RUNNER_IDS,
  RUNNER_LABELS,
  RUNNER_SPECIFIERS,
  TEST_FILE_GLOBS,
  TestConfigResolutionError,
  VITEST_CONFIG_CANDIDATES,
  VITEST_DEFAULT_EXCLUDE,
  VITEST_DEFAULT_INCLUDE,
  WORKSPACE_MANIFEST,
  detectTestCommandRunner,
  detectTestFileRunner,
  extractConfigFlagPath,
  globCollection,
  isKnownRunnerId,
  listRepoTestFiles,
  listWorkspacePackageDirs,
  loadVitestConfigTestBlock,
  mergeVitestProjectGlobs,
  readDeclaredRunner,
  readDeclaredTestCommands,
  readGlobList,
  readManifestTestCommands,
  readWorkspacePackageGlobs,
  resolveCommandCollection,
  resolveVitestConfigPath,
  workspaceRunIsDelegated,
} from '../../../../.vowen/scripts/test-support/collection.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-collection-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeTempFile(root: string, relPath: string, content: string): void {
  const fullPath = path.join(root, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

test('exported runner and glob constants have expected entries', () => {
  assert.deepEqual(RUNNER_IDS, ['bun', 'jest', 'node', 'vitest'])
  assert.equal(RUNNER_LABELS.bun, 'bun:test')
  assert.equal(RUNNER_LABELS.node, 'node:test')
  assert.deepEqual(RUNNER_SPECIFIERS.vitest, ['vitest'])
  assert.ok(TEST_FILE_GLOBS.length > 0)
  assert.ok(NON_RUNNABLE_GLOBS.includes('template/**'))
  assert.ok(VITEST_DEFAULT_INCLUDE.length > 0)
  assert.ok(VITEST_DEFAULT_EXCLUDE.includes('**/node_modules/**'))
  assert.ok(BUN_DEFAULT_INCLUDE.length > 0)
  assert.ok(NODE_TEST_DEFAULT_INCLUDE.length > 0)
  assert.deepEqual(GATE_SCRIPT_NAMES, ['test', 'cover'])
  assert.equal(VITEST_CONFIG_CANDIDATES[0], ROOT_VITEST_CONFIG)
  assert.equal(WORKSPACE_MANIFEST, 'pnpm-workspace.yaml')
  assert.equal(
    ISOLATED_VITEST_CONFIG,
    '.config/repo/vitest.config.isolated.mts',
  )
})

test('isKnownRunnerId narrows valid runner strings only', () => {
  for (const id of RUNNER_IDS) {
    assert.equal(isKnownRunnerId(id), true)
  }
  assert.equal(isKnownRunnerId('mocha'), false)
  assert.equal(isKnownRunnerId(undefined), false)
  assert.equal(isKnownRunnerId(null), false)
  assert.equal(isKnownRunnerId(42), false)
})

test('readWorkspacePackageGlobs parses packages list and handles missing or terminated sections', t => {
  const emptyDir = createTempDir(t)
  assert.deepEqual(readWorkspacePackageGlobs(emptyDir), [])

  const noPackagesDir = createTempDir(t)
  writeTempFile(
    noPackagesDir,
    WORKSPACE_MANIFEST,
    'onlyBuiltDependencies:\n  - esbuild\n',
  )
  assert.deepEqual(readWorkspacePackageGlobs(noPackagesDir), [])

  const dir = createTempDir(t)
  writeTempFile(
    dir,
    WORKSPACE_MANIFEST,
    [
      '# header comment',
      'catalog:',
      '  vitest: ^3.0.0',
      'packages:',
      '  # inline comment',
      '  - packages/*',
      "  - 'apps/*' # trailing comment",
      '  - "tools/*"   ',
      '',
      'overrides:',
      '  - ignored/*',
      '',
    ].join('\r\n'),
  )
  assert.deepEqual(readWorkspacePackageGlobs(dir), [
    'packages/*',
    'apps/*',
    'tools/*',
  ])
})

test('listWorkspacePackageDirs resolves sorted package directories and ignores node_modules', t => {
  const emptyDir = createTempDir(t)
  assert.deepEqual(listWorkspacePackageDirs(emptyDir), [])

  const dir = createTempDir(t)
  writeTempFile(
    dir,
    WORKSPACE_MANIFEST,
    'packages:\n  - packages/*/\n  - apps/*\n',
  )
  writeTempFile(dir, 'packages/zebra/package.json', '{}')
  writeTempFile(dir, 'packages/alpha/package.json', '{}')
  writeTempFile(dir, 'apps/web/package.json', '{}')
  writeTempFile(dir, 'packages/alpha/node_modules/dep/package.json', '{}')

  assert.deepEqual(listWorkspacePackageDirs(dir), [
    'apps/web',
    'packages/alpha',
    'packages/zebra',
  ])
})

test('TestConfigResolutionError records message, configPath, and script', () => {
  const err = new TestConfigResolutionError(
    'bad config',
    '.config/vitest.config.mts',
    'test:unit',
  )
  assert.ok(err instanceof Error)
  assert.equal(err.name, 'TestConfigResolutionError')
  assert.equal(err.message, 'bad config')
  assert.equal(err.configPath, '.config/vitest.config.mts')
  assert.equal(err.script, 'test:unit')
})

test('detectTestFileRunner identifies ESM/CJS imports and ignores non-import mentions', () => {
  assert.equal(
    detectTestFileRunner(`import { describe, it } from 'vitest'\n`),
    'vitest',
  )
  assert.equal(detectTestFileRunner(`  import "bun:test"\n`), 'bun')
  assert.equal(detectTestFileRunner(`import test from 'node:test'\n`), 'node')
  assert.equal(
    detectTestFileRunner(`import { expect } from '@jest/globals'\n`),
    'jest',
  )
  assert.equal(
    detectTestFileRunner(`const test = require('node:test')\n`),
    'node',
  )
  assert.equal(
    detectTestFileRunner(`  let { expect } = require( "bun:test" )\n`),
    'bun',
  )
  assert.equal(
    detectTestFileRunner(`var g = require('@jest/globals')\n`),
    'jest',
  )
  assert.equal(
    detectTestFileRunner(
      [
        `// import { test } from 'vitest'`,
        `const fixture = "from 'vitest'"`,
        `const text = "require('node:test')"`,
        `export const helper = () => 1`,
      ].join('\n'),
    ),
    undefined,
  )
})

test('detectTestCommandRunner recognizes vowen scripts, direct runners, and unknown commands', () => {
  assert.equal(
    detectTestCommandRunner('node scripts/vowen/cover.mts', 'bun'),
    'bun',
  )
  assert.equal(
    detectTestCommandRunner('node .vowen/scripts/repo/test.mts', 'unknown'),
    'vitest',
  )
  assert.equal(detectTestCommandRunner('node scripts/vowen/test.mts'), 'vitest')
  assert.equal(detectTestCommandRunner('bun test --bail'), 'bun')
  assert.equal(detectTestCommandRunner('FOO=1; bun test'), 'bun')
  assert.equal(detectTestCommandRunner('vitest run'), 'vitest')
  assert.equal(
    detectTestCommandRunner('./node_modules/.bin/vitest run'),
    'vitest',
  )
  assert.equal(detectTestCommandRunner('run-vitest --fast'), undefined)
  assert.equal(detectTestCommandRunner('node --test test/*.test.mts'), 'node')
  assert.equal(
    detectTestCommandRunner('node build.mjs && echo --test'),
    undefined,
  )
  assert.equal(detectTestCommandRunner('jest --ci'), 'jest')
  assert.equal(detectTestCommandRunner('./node_modules/.bin/jest'), 'jest')
  assert.equal(detectTestCommandRunner('my-jest'), undefined)
  assert.equal(detectTestCommandRunner('jest2'), undefined)
  assert.equal(detectTestCommandRunner('tsc --noEmit'), undefined)
})

test('extractConfigFlagPath parses --config flags with spaces, equals, and quotes', () => {
  assert.equal(
    extractConfigFlagPath('vitest --config .config/vitest.mts'),
    '.config/vitest.mts',
  )
  assert.equal(
    extractConfigFlagPath('vitest --config=.config/vitest.mts'),
    '.config/vitest.mts',
  )
  assert.equal(
    extractConfigFlagPath('vitest --config "custom/vitest.mts"'),
    'custom/vitest.mts',
  )
  assert.equal(
    extractConfigFlagPath("vitest --config='single/vitest.mts'"),
    'single/vitest.mts',
  )
  assert.equal(extractConfigFlagPath('vitest run'), undefined)
})

test('resolveVitestConfigPath prefers --config flag, then repo-first candidates', t => {
  const dir = createTempDir(t)
  assert.equal(
    resolveVitestConfigPath(dir, 'vitest --config custom.mts'),
    'custom.mts',
  )
  assert.equal(resolveVitestConfigPath(dir, 'vitest run'), undefined)

  writeTempFile(dir, 'vitest.config.ts', 'export default {}')
  assert.equal(resolveVitestConfigPath(dir, 'vitest run'), 'vitest.config.ts')

  writeTempFile(dir, '.config/vitest.config.mts', 'export default {}')
  assert.equal(
    resolveVitestConfigPath(dir, 'vitest run'),
    '.config/vitest.config.mts',
  )

  writeTempFile(dir, ROOT_VITEST_CONFIG, 'export default {}')
  assert.equal(resolveVitestConfigPath(dir, 'vitest run'), ROOT_VITEST_CONFIG)
})

test('readDeclaredRunner reads cover.runner from vowen.json safely', t => {
  const dir = createTempDir(t)
  assert.equal(readDeclaredRunner(dir), undefined)

  writeTempFile(dir, '.config/repo/vowen.json', '{not valid json')
  assert.equal(readDeclaredRunner(dir), undefined)

  writeTempFile(
    dir,
    '.config/repo/vowen.json',
    JSON.stringify({ cover: { runner: 123 } }),
  )
  assert.equal(readDeclaredRunner(dir), undefined)

  writeTempFile(
    dir,
    '.config/repo/vowen.json',
    JSON.stringify({ cover: { runner: 'bun' } }),
  )
  assert.equal(readDeclaredRunner(dir), 'bun')
})

test('readManifestTestCommands handles missing/invalid manifests, filters scripts, resolves e2e and isolated configs', t => {
  const missingDir = createTempDir(t)
  assert.deepEqual(readManifestTestCommands(missingDir, '.'), [])

  const badJsonDir = createTempDir(t)
  writeTempFile(badJsonDir, 'package.json', '{broken')
  assert.deepEqual(readManifestTestCommands(badJsonDir, '.'), [])

  const noScriptsDir = createTempDir(t)
  writeTempFile(noScriptsDir, 'package.json', JSON.stringify({ name: 'x' }))
  assert.deepEqual(readManifestTestCommands(noScriptsDir, '.'), [])

  const dir = createTempDir(t)
  writeTempFile(dir, ROOT_VITEST_CONFIG, 'export default { test: {} }')
  writeTempFile(dir, ISOLATED_VITEST_CONFIG, 'export default { test: {} }')
  writeTempFile(
    dir,
    '.config/repo/e2e/vitest.e2e.config.mts',
    'export default { test: {} }',
  )
  writeTempFile(
    dir,
    'package.json',
    JSON.stringify({
      scripts: {
        build: 'tsc',
        cover: 'node .vowen/scripts/vowen/cover.mts',
        'coverage:ci': 'node --test test/*.test.mts',
        invalid: 123,
        test: 'vitest run',
        'test:e2e': 'node scripts/run-e2e.mts',
        'test:tsc': 'tsc --noEmit',
        testing: 'vitest run',
      },
    }),
  )

  const commands = readManifestTestCommands(dir, '.')
  assert.deepEqual(commands, [
    {
      command: 'node .vowen/scripts/vowen/cover.mts',
      configPath: ROOT_VITEST_CONFIG,
      isGate: true,
      packageDir: '.',
      runner: 'vitest',
      script: 'cover',
    },
    {
      command: 'node .vowen/scripts/vowen/cover.mts',
      configPath: ISOLATED_VITEST_CONFIG,
      isGate: true,
      packageDir: '.',
      runner: 'vitest',
      script: 'cover:isolated',
    },
    {
      command: 'node --test test/*.test.mts',
      configPath: undefined,
      isGate: false,
      packageDir: '.',
      runner: 'node',
      script: 'coverage:ci',
    },
    {
      command: 'vitest run',
      configPath: ROOT_VITEST_CONFIG,
      isGate: true,
      packageDir: '.',
      runner: 'vitest',
      script: 'test',
    },
    {
      command: 'node scripts/run-e2e.mts',
      configPath: '.config/repo/e2e/vitest.e2e.config.mts',
      isGate: false,
      packageDir: '.',
      runner: 'vitest',
      script: 'test:e2e',
    },
  ])

  // Multiple e2e configs are ambiguous, so test:e2e without an explicit runner is skipped.
  const multiE2eDir = createTempDir(t)
  writeTempFile(
    multiE2eDir,
    '.config/repo/a/vitest.e2e.config.mts',
    'export default {}',
  )
  writeTempFile(
    multiE2eDir,
    '.config/repo/b/vitest.e2e.config.ts',
    'export default {}',
  )
  writeTempFile(
    multiE2eDir,
    'package.json',
    JSON.stringify({
      scripts: {
        'test:e2e': 'node scripts/run-e2e.mts',
      },
    }),
  )
  assert.deepEqual(readManifestTestCommands(multiE2eDir, '.'), [])
})

test('workspaceRunIsDelegated and readDeclaredTestCommands handle delegated and single-suite workspaces', t => {
  const singleDir = createTempDir(t)
  writeTempFile(singleDir, WORKSPACE_MANIFEST, 'packages:\n  - packages/*\n')
  writeTempFile(singleDir, ROOT_VITEST_CONFIG, 'export default { test: {} }')
  writeTempFile(
    singleDir,
    'package.json',
    JSON.stringify({ scripts: { test: 'vitest run' } }),
  )
  writeTempFile(
    singleDir,
    'packages/a/package.json',
    JSON.stringify({ scripts: { test: 'bun test' } }),
  )
  assert.equal(workspaceRunIsDelegated(singleDir), false)
  assert.deepEqual(
    readDeclaredTestCommands(singleDir).map(c => `${c.packageDir}:${c.script}`),
    ['.:test'],
  )

  const delegatedDir = createTempDir(t)
  writeTempFile(delegatedDir, WORKSPACE_MANIFEST, 'packages:\n  - packages/*\n')
  writeTempFile(
    delegatedDir,
    'package.json',
    JSON.stringify({ scripts: { test: 'pnpm -r test' } }),
  )
  writeTempFile(
    delegatedDir,
    'packages/a/package.json',
    JSON.stringify({ scripts: { test: 'bun test' } }),
  )
  writeTempFile(
    delegatedDir,
    'packages/b/package.json',
    JSON.stringify({ scripts: { test: 'jest' } }),
  )
  assert.equal(workspaceRunIsDelegated(delegatedDir), true)
  assert.deepEqual(
    readDeclaredTestCommands(delegatedDir).map(
      c => `${c.packageDir}:${c.runner}`,
    ),
    ['packages/a:bun', 'packages/b:jest'],
  )
})

test('listRepoTestFiles excludes non-runnable trees and vitest.conformanceExclude globs', async t => {
  const dir = createTempDir(t)
  writeTempFile(dir, 'test/unit/a.test.mts', '')
  writeTempFile(dir, 'test/conformance/c.test.mts', '')
  writeTempFile(dir, 'dist/d.test.mjs', '')
  writeTempFile(dir, 'template/t.test.mts', '')
  writeTempFile(dir, 'fixtures/f.spec.ts', '')

  // No vowen.json: conformance file is included.
  const withoutConfig = await listRepoTestFiles(dir)
  assert.deepEqual(withoutConfig.toSorted(), [
    'test/conformance/c.test.mts',
    'test/unit/a.test.mts',
  ])

  // Invalid vowen.json falls back cleanly.
  writeTempFile(dir, '.config/repo/vowen.json', '{bad')
  const invalidConfig = await listRepoTestFiles(dir)
  assert.deepEqual(invalidConfig.toSorted(), [
    'test/conformance/c.test.mts',
    'test/unit/a.test.mts',
  ])

  // Non-array conformanceExclude falls back cleanly.
  writeTempFile(
    dir,
    '.config/repo/vowen.json',
    JSON.stringify({ vitest: { conformanceExclude: 'test/conformance/**' } }),
  )
  const nonArrayConfig = await listRepoTestFiles(dir)
  assert.deepEqual(nonArrayConfig.toSorted(), [
    'test/conformance/c.test.mts',
    'test/unit/a.test.mts',
  ])

  // Valid conformanceExclude array filters string globs and ignores non-strings.
  writeTempFile(
    dir,
    '.config/repo/vowen.json',
    JSON.stringify({
      vitest: { conformanceExclude: ['test/conformance/**', 99] },
    }),
  )
  const withConfig = await listRepoTestFiles(dir)
  assert.deepEqual(withConfig, ['test/unit/a.test.mts'])
})

test('loadVitestConfigTestBlock loads object and function exports and throws TestConfigResolutionError on failures', async t => {
  const dir = createTempDir(t)

  await assert.rejects(
    () => loadVitestConfigTestBlock(dir, 'missing.config.mts', 'test'),
    (err: unknown) => {
      assert.ok(err instanceof TestConfigResolutionError)
      assert.equal(err.configPath, 'missing.config.mts')
      assert.equal(err.script, 'test')
      assert.match(err.message, /does not exist/)
      return true
    },
  )

  writeTempFile(
    dir,
    'throws.config.mjs',
    `throw new Error('boom during import')\n`,
  )
  await assert.rejects(
    () => loadVitestConfigTestBlock(dir, 'throws.config.mjs', 'cover'),
    (err: unknown) => {
      assert.ok(err instanceof TestConfigResolutionError)
      assert.equal(err.configPath, 'throws.config.mjs')
      assert.equal(err.script, 'cover')
      assert.match(err.message, /boom during import/)
      return true
    },
  )

  writeTempFile(dir, 'no-test.config.mjs', `export default { plugins: [] }\n`)
  await assert.rejects(
    () => loadVitestConfigTestBlock(dir, 'no-test.config.mjs', 'test:unit'),
    (err: unknown) => {
      assert.ok(err instanceof TestConfigResolutionError)
      assert.match(err.message, /exposes no `test` block/)
      return true
    },
  )

  writeTempFile(
    dir,
    'object.config.mjs',
    `export default { test: { include: ['src/**/*.test.mts'] } }\n`,
  )
  const objBlock = await loadVitestConfigTestBlock(
    dir,
    'object.config.mjs',
    'test',
  )
  assert.deepEqual(objBlock, { include: ['src/**/*.test.mts'] })

  writeTempFile(
    dir,
    'fn.config.mjs',
    `export default async (env) => ({ test: { include: [env.command + ':' + env.mode] } })\n`,
  )
  const fnBlock = await loadVitestConfigTestBlock(dir, 'fn.config.mjs', 'test')
  assert.deepEqual(fnBlock, { include: ['serve:test'] })
})

test('readGlobList and mergeVitestProjectGlobs handle mixed values and projects arrays', () => {
  assert.deepEqual(readGlobList('not-array'), [])
  assert.deepEqual(readGlobList(['a/*.ts', 123, null, 'b/*.mts']), [
    'a/*.ts',
    'b/*.mts',
  ])

  assert.deepEqual(
    mergeVitestProjectGlobs({
      exclude: ['**/fixtures/**', 42],
      include: ['test/**/*.test.mts'],
      projects: [
        null,
        { test: null },
        { test: { include: ['packages/a/**/*.test.mts'] } },
        { test: { include: ['packages/b/**/*.spec.ts', false] } },
      ],
    }),
    {
      exclude: ['**/fixtures/**'],
      include: [
        'test/**/*.test.mts',
        'packages/a/**/*.test.mts',
        'packages/b/**/*.spec.ts',
      ],
    },
  )
})

test('resolveCommandCollection collects files for vitest (with/without config and root), bun, node, and jest', async t => {
  const dir = createTempDir(t)
  writeTempFile(dir, 'src/a.test.mts', '')
  writeTempFile(dir, 'src/b_test.ts', '')
  writeTempFile(dir, 'test/helper.mts', '')
  writeTempFile(dir, 'packages/pkg/sub/c.spec.mts', '')
  writeTempFile(dir, 'packages/pkg/sub/skip.spec.mts', '')

  // Vitest without configPath & empty packageDir falls back to '.' and defaults.
  const vitestDefault = await resolveCommandCollection(dir, {
    command: 'vitest run',
    configPath: undefined,
    isGate: true,
    packageDir: '',
    runner: 'vitest',
    script: 'test',
  })
  assert.equal(vitestDefault.base, '.')
  assert.deepEqual(vitestDefault.collected, [
    'packages/pkg/sub/c.spec.mts',
    'packages/pkg/sub/skip.spec.mts',
    'src/a.test.mts',
  ])

  // Vitest with configPath specifying test.root and empty include/exclude (uses defaults).
  writeTempFile(
    dir,
    'packages/pkg/vitest.root.config.mjs',
    `export default { test: { root: 'sub' } }\n`,
  )
  const vitestRooted = await resolveCommandCollection(dir, {
    command: 'vitest --config vitest.root.config.mjs',
    configPath: 'vitest.root.config.mjs',
    isGate: true,
    packageDir: 'packages/pkg',
    runner: 'vitest',
    script: 'test',
  })
  assert.equal(vitestRooted.base, 'packages/pkg/sub')
  assert.deepEqual(vitestRooted.collected, [
    'packages/pkg/sub/c.spec.mts',
    'packages/pkg/sub/skip.spec.mts',
  ])

  // Vitest with configPath specifying custom include and exclude, no root.
  writeTempFile(
    dir,
    'packages/pkg/vitest.custom.config.mjs',
    `export default { test: { include: ['**/*.spec.mts'], exclude: ['**/skip.spec.mts'] } }\n`,
  )
  const vitestCustom = await resolveCommandCollection(dir, {
    command: 'vitest --config vitest.custom.config.mjs',
    configPath: 'vitest.custom.config.mjs',
    isGate: false,
    packageDir: 'packages/pkg',
    runner: 'vitest',
    script: 'test:custom',
  })
  assert.equal(vitestCustom.base, 'packages/pkg')
  assert.deepEqual(vitestCustom.collected, ['packages/pkg/sub/c.spec.mts'])

  // Bun runner uses BUN_DEFAULT_INCLUDE (*_test.* included).
  const bunRes = await resolveCommandCollection(dir, {
    command: 'bun test',
    configPath: undefined,
    isGate: true,
    packageDir: '.',
    runner: 'bun',
    script: 'test',
  })
  assert.deepEqual(bunRes.collected, [
    'packages/pkg/sub/c.spec.mts',
    'packages/pkg/sub/skip.spec.mts',
    'src/a.test.mts',
    'src/b_test.ts',
  ])

  // Node runner uses NODE_TEST_DEFAULT_INCLUDE (**/test/**/* included).
  const nodeRes = await resolveCommandCollection(dir, {
    command: 'node --test',
    configPath: undefined,
    isGate: true,
    packageDir: '.',
    runner: 'node',
    script: 'test',
  })
  assert.deepEqual(nodeRes.collected, ['src/a.test.mts', 'test/helper.mts'])

  // Jest runner uses VITEST_DEFAULT_INCLUDE / VITEST_DEFAULT_EXCLUDE fallback.
  const jestRes = await resolveCommandCollection(dir, {
    command: 'jest',
    configPath: undefined,
    isGate: true,
    packageDir: '.',
    runner: 'jest',
    script: 'test',
  })
  assert.deepEqual(jestRes.collected, [
    'packages/pkg/sub/c.spec.mts',
    'packages/pkg/sub/skip.spec.mts',
    'src/a.test.mts',
  ])
})

test('globCollection handles missing directories, trailing-slash bases, and absolute include globs', t => {
  const dir = createTempDir(t)
  writeTempFile(dir, 'packages/app/a.test.mts', '')
  writeTempFile(dir, 'test/isolated/iso.test.mts', '')

  const missing = globCollection(dir, 'does-not-exist', ['**/*.test.mts'], [])
  assert.deepEqual(missing.collected, [])

  const withTrailingSlash = globCollection(
    dir,
    'packages/app/',
    ['**/*.test.mts'],
    [],
  )
  assert.deepEqual(withTrailingSlash.collected, ['packages/app/a.test.mts'])

  const absGlob = path.join(dir, 'test/isolated/**/*.test.mts')
  const withAbsoluteInclude = globCollection(dir, '', [absGlob], [])
  assert.deepEqual(withAbsoluteInclude.collected, [
    'test/isolated/iso.test.mts',
  ])
})
