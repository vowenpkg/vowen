import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  fallowCheckArguments,
  fallowProjectConfig,
  fallowProjectScope,
  spawnFallowCommand,
  writeFallowProjectConfig,
} from '../../../../.vowen/scripts/analysis/util.mts'
import { sharedTemplateBasePath } from '../../../../.vowen/scripts/paths/util.mts'

function createTempRoot(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-analysis-util-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('fallowProjectScope detects vowen vs member repository scope', t => {
  const memberRoot = createTempRoot(t)
  assert.equal(fallowProjectScope(memberRoot), '.')

  const vowenRoot = createTempRoot(t)
  mkdirSync(sharedTemplateBasePath(vowenRoot), { recursive: true })
  assert.equal(fallowProjectScope(vowenRoot), 'scripts/repo')
})

test('fallowProjectConfig and writeFallowProjectConfig generate expected config', t => {
  const memberRoot = createTempRoot(t)
  writeFileSync(
    path.join(memberRoot, 'pnpm-workspace.yaml'),
    "packages:\n  - 'packages/*'\n",
  )
  mkdirSync(path.join(memberRoot, 'packages', 'pkg-a'), { recursive: true })
  writeFileSync(
    path.join(memberRoot, 'packages', 'pkg-a', 'package.json'),
    JSON.stringify({ name: '@test/pkg-a' }),
  )

  const memberConfig = fallowProjectConfig(memberRoot)
  assert.deepEqual(memberConfig.publicPackages, ['@test/pkg-a'])
  assert.deepEqual(memberConfig.ignoreFindings, [
    '.vowen/scripts/**',
    '.claude/**',
    '.agents/**',
    '.config/**',
  ])
  assert.equal(Object.getPrototypeOf(memberConfig), null)

  const vowenRoot = createTempRoot(t)
  mkdirSync(sharedTemplateBasePath(vowenRoot), { recursive: true })
  const cacheDir = path.join(vowenRoot, '.cache', 'fallow')
  const configPath = writeFallowProjectConfig(vowenRoot, cacheDir)
  assert.equal(configPath, path.join(cacheDir, 'config.json'))
  assert.equal(existsSync(configPath), true)
  const written = JSON.parse(readFileSync(configPath, 'utf8')) as {
    ignoreFindings: string[]
    publicPackages: string[]
  }
  assert.deepEqual(written.ignoreFindings, ['!scripts/repo/**'])
  assert.deepEqual(written.publicPackages, [])
})

test('fallowCheckArguments validates modes, strips --json, and rejects extra flags', () => {
  assert.deepEqual(fallowCheckArguments(['deadcode'], '.'), [
    'dead-code',
    '.',
    '--format',
    'json',
    '--quiet',
    '--no-cache',
    '--no-type-aware',
  ])
  assert.deepEqual(
    fallowCheckArguments(['--json', 'duplication'], 'scripts/repo'),
    [
      'dupes',
      'scripts/repo',
      '--format',
      'json',
      '--quiet',
      '--no-cache',
      '--no-type-aware',
    ],
  )

  assert.throws(
    () => fallowCheckArguments([], '.'),
    /Unknown Fallow check\. Use check:deadcode or check:duplication\./u,
  )
  assert.throws(
    () => fallowCheckArguments(['other'], '.'),
    /Unknown Fallow check\. Use check:deadcode or check:duplication\./u,
  )
  assert.throws(
    () => fallowCheckArguments(['deadcode', '--fix'], '.'),
    /Automatic Fallow cleanup is unavailable/u,
  )
})

test('spawnFallowCommand executes fallow binary, passes config and env, and trims output', t => {
  const root = createTempRoot(t)
  const binDir = path.join(root, 'node_modules', 'fallow', 'bin')
  mkdirSync(binDir, { recursive: true })
  const fallowBin = path.join(binDir, 'fallow')
  writeFileSync(
    fallowBin,
    [
      "process.stdout.write('  ' + JSON.stringify({ argv: process.argv.slice(2), noUpdate: process.env.NO_UPDATE_NOTIFIER }) + '  \\n')",
      "process.stderr.write('  warn line  \\n')",
    ].join('\n'),
  )
  const configPath = path.join(root, 'config.json')
  writeFileSync(configPath, '{}')

  const withConfig = spawnFallowCommand(root, ['dead-code', '.'], configPath)
  assert.equal(withConfig.status, 0)
  assert.equal(withConfig.stderr, 'warn line')
  const parsedWithConfig = JSON.parse(withConfig.stdout) as {
    argv: string[]
    noUpdate: string
  }
  assert.deepEqual(parsedWithConfig.argv, [
    'dead-code',
    '.',
    '--root',
    root,
    '--config',
    configPath,
  ])
  assert.equal(parsedWithConfig.noUpdate, '1')

  const withoutConfig = spawnFallowCommand(root, ['--version'], configPath, {
    timeout: 5000,
    usesConfig: false,
  })
  assert.equal(withoutConfig.status, 0)
  const parsedWithoutConfig = JSON.parse(withoutConfig.stdout) as {
    argv: string[]
  }
  assert.deepEqual(parsedWithoutConfig.argv, ['--version'])
})
