import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  GO_OS_ARCH,
  PLATFORM_UNAVAILABLE_EXIT_CODE,
  canonicalPlatformKey,
  integrityProvenance,
  integrityValue,
  readVersionFromFile,
  resolveCatalogAsset,
  resolveGithubReleaseAsset,
  resolveGoAssetFromManifest,
  resolvePlatformEntry,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/resolve-external-tool-asset.mts'

const scriptUrl = new URL(
  '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/resolve-external-tool-asset.mts',
  import.meta.url,
).href
const scriptPath = fileURLToPath(scriptUrl)

function runCli(args: readonly string[], preloadPath?: string) {
  const nodeArgs = preloadPath
    ? ['--import', pathToFileURL(preloadPath).href, scriptPath, ...args]
    : [scriptPath, ...args]
  return spawnSync(process.execPath, nodeArgs, { encoding: 'utf8' })
}

test('re-exports platform and release-asset helpers and exit code constant', () => {
  assert.equal(PLATFORM_UNAVAILABLE_EXIT_CODE, 42)
  assert.equal(typeof GO_OS_ARCH, 'object')
  assert.equal(typeof canonicalPlatformKey, 'function')
  assert.equal(typeof integrityProvenance, 'function')
  assert.equal(typeof integrityValue, 'function')
  assert.equal(typeof readVersionFromFile, 'function')
  assert.equal(typeof resolveCatalogAsset, 'function')
  assert.equal(typeof resolveGithubReleaseAsset, 'function')
  assert.equal(typeof resolveGoAssetFromManifest, 'function')
  assert.equal(typeof resolvePlatformEntry, 'function')
})

test('CLI skips execution when imported without main module match', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolve-import-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const noArgv = spawnSync(
    process.execPath,
    ['-e', `await import(${JSON.stringify(scriptUrl)})`],
    { encoding: 'utf8' },
  )
  assert.equal(noArgv.status, 0, noArgv.stderr)
  assert.equal(noArgv.stdout, '')

  const badArgv = spawnSync(
    process.execPath,
    [
      '-e',
      `process.argv[1] = ${JSON.stringify(path.join(dir, 'missing.mts'))}; await import(${JSON.stringify(scriptUrl)})`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(badArgv.status, 0, badArgv.stderr)
  assert.equal(badArgv.stdout, '')
})

test('CLI validates arguments and catalog file errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolve-errors-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const missingToolFlag = runCli(['--version'])
  assert.equal(missingToolFlag.status, 1)
  assert.match(missingToolFlag.stderr, /usage: resolve-external-tool-asset/)

  const defaultToolsMissing = runCli(['--tool', 'ripgrep'])
  assert.equal(defaultToolsMissing.status, 1)
  assert.match(defaultToolsMissing.stderr, /external-tools\.json not found/)

  const badJsonPath = path.join(dir, 'bad.json')
  writeFileSync(badJsonPath, '{not-json', 'utf8')
  const badJsonRes = runCli(['--tool', 'ripgrep', '--tools-file', badJsonPath])
  assert.equal(badJsonRes.status, 1)
  assert.match(badJsonRes.stderr, /could not parse/)

  const arrayJsonPath = path.join(dir, 'array.json')
  writeFileSync(arrayJsonPath, '[]', 'utf8')
  const arrayJsonRes = runCli([
    '--tool',
    'ripgrep',
    '--tools-file',
    arrayJsonPath,
  ])
  assert.equal(arrayJsonRes.status, 1)
  assert.match(arrayJsonRes.stderr, /has no valid tools map/)

  const nonPlainPreload = path.join(dir, 'non-plain-json.mjs')
  writeFileSync(nonPlainPreload, 'JSON.parse = () => new Date()\n', 'utf8')
  const validShapePath = path.join(dir, 'placeholder.json')
  writeFileSync(validShapePath, '{}', 'utf8')
  const nonPlainRes = runCli(
    ['--tool', 'ripgrep', '--tools-file', validShapePath],
    nonPlainPreload,
  )
  assert.equal(nonPlainRes.status, 1)
  assert.match(nonPlainRes.stderr, /has no valid tools map/)

  const noToolsMapPath = path.join(dir, 'no-tools.json')
  writeFileSync(noToolsMapPath, JSON.stringify({ tools: [] }), 'utf8')
  const noToolsRes = runCli([
    '--tool',
    'ripgrep',
    '--tools-file',
    noToolsMapPath,
  ])
  assert.equal(noToolsRes.status, 1)
  assert.match(noToolsRes.stderr, /has no valid tools map/)
})

test('CLI validates tool entries, platforms, versions, and pinned asset emission', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolve-catalog-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const currentPlatform = canonicalPlatformKey()
  const catalogPath = path.join(dir, 'tools.json')
  writeFileSync(
    catalogPath,
    JSON.stringify({
      tools: {
        badPlatforms: { platforms: [] },
        malformedPlatform: {
          version: '1.0.0',
          platforms: { 'linux-x64': { asset: '', integrity: 'sha256-a' } },
        },
        noVersionTool: {
          platforms: {
            'linux-x64': {
              asset: 'https://example.invalid/nv.tgz',
              integrity: 'sha256-a',
            },
          },
        },
        insecureTool: {
          version: '1.0.0',
          platforms: {
            'linux-x64': {
              asset: 'http://insecure.invalid/tool.tgz',
              integrity: 'sha256-a',
            },
          },
        },
        muslFallbackTool: {
          version: '2.0.0',
          platforms: {
            'linux-x64': {
              asset: 'https://example.invalid/tool-linux-x64.tgz',
              integrity: 'sha256-b',
            },
          },
        },
        currentHostTool: {
          origin: 'gh-asset',
          repository: 'github:owner/repo',
          tag: 'v3.0.0',
          version: '3.0.0',
          platforms: {
            [currentPlatform]: {
              asset: 'tool.tgz',
              integrity: {
                value: 'sha256-c',
                src: 'https://github.com/owner/repo/releases/tag/v3.0.0',
                date: '2026-04-01',
              },
            },
          },
        },
      },
    }),
    'utf8',
  )

  const missingTool = runCli(['--tool', 'unknown', '--tools-file', catalogPath])
  assert.equal(missingTool.status, 1)
  assert.match(missingTool.stderr, /no 'unknown' entry/)

  const badPlatforms = runCli([
    '--tool',
    'badPlatforms',
    '--tools-file',
    catalogPath,
  ])
  assert.equal(badPlatforms.status, 1)
  assert.match(badPlatforms.stderr, /has no platforms map/)

  const malformed = runCli([
    '--tool',
    'malformedPlatform',
    '--tools-file',
    catalogPath,
  ])
  assert.equal(malformed.status, 1)
  assert.match(malformed.stderr, /malformed linux-x64 platform entry/)

  const unavailable = runCli([
    '--tool',
    'muslFallbackTool',
    '--tools-file',
    catalogPath,
    '--platform-key',
    'win32-x64',
  ])
  assert.equal(unavailable.status, PLATFORM_UNAVAILABLE_EXIT_CODE)
  assert.match(unavailable.stderr, /has no platform asset for win32-x64/)

  const noVersion = runCli([
    '--tool',
    'noVersionTool',
    '--tools-file',
    catalogPath,
    '--platform-key',
    'linux-x64',
  ])
  assert.equal(noVersion.status, 1)
  assert.match(noVersion.stderr, /no version resolved/)

  const wrongVersion = runCli([
    '--tool',
    'muslFallbackTool',
    '--tools-file',
    catalogPath,
    '--platform-key',
    'linux-x64',
    '--version',
    '9.9.9',
  ])
  assert.equal(wrongVersion.status, 1)
  assert.match(
    wrongVersion.stderr,
    /only accepts its pinned catalog version 2\.0\.0/,
  )

  const insecureEmit = runCli([
    '--tool',
    'insecureTool',
    '--tools-file',
    catalogPath,
    '--platform-key',
    'linux-x64',
  ])
  assert.equal(insecureEmit.status, 1)
  assert.match(insecureEmit.stderr, /missing an HTTPS asset URL/)

  const fallbackRes = runCli([
    '--tool',
    'muslFallbackTool',
    '--tools-file',
    catalogPath,
    '--platform-key',
    'linux-x64-musl',
    '--version',
    'stable',
  ])
  assert.equal(fallbackRes.status, 0, fallbackRes.stderr)
  assert.match(fallbackRes.stderr, /falling back to linux-x64/)
  assert.deepEqual(JSON.parse(fallbackRes.stdout), {
    asset: 'https://example.invalid/tool-linux-x64.tgz',
    integrity: 'sha256-b',
    src: '',
    date: '',
    version: '2.0.0',
  })

  const defaultPlatformRes = runCli([
    '--tool',
    'currentHostTool',
    '--tools-file',
    catalogPath,
  ])
  assert.equal(defaultPlatformRes.status, 0, defaultPlatformRes.stderr)
  const parsedHost = JSON.parse(defaultPlatformRes.stdout)
  assert.equal(parsedHost.repository, 'owner/repo')
  assert.equal(parsedHost.version, '3.0.0')
})

test('CLI resolves custom go versions via mocked go.dev manifest and handles fetch/error variants', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolve-go-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const catalogPath = path.join(dir, 'go-tools.json')
  writeFileSync(
    catalogPath,
    JSON.stringify({
      tools: {
        go: {
          version: '1.23.0',
          platforms: {
            'linux-x64': {
              asset: 'https://go.dev/dl/go1.23.0.linux-amd64.tar.gz',
              integrity: 'sha256-pin',
            },
          },
        },
        customGoNoPin: {
          manager: 'go',
          platforms: {
            'linux-x64': {
              asset: 'https://go.dev/dl/go1.23.0.linux-amd64.tar.gz',
              integrity: 'sha256-pin',
            },
          },
        },
      },
    }),
    'utf8',
  )

  const goModPath = path.join(dir, 'go.mod')
  writeFileSync(goModPath, 'module example.com/test\n\ngo 1.24.1\n', 'utf8')

  const okPreload = path.join(dir, 'fetch-ok.mjs')
  writeFileSync(
    okPreload,
    `globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ([
        {
          version: 'go1.24.1',
          stable: true,
          files: [
            {
              os: 'linux',
              arch: 'amd64',
              kind: 'archive',
              filename: 'go1.24.1.linux-amd64.tar.gz',
              sha256: 'feedface',
            },
          ],
        },
      ]),
    })\n`,
    'utf8',
  )

  const goModRes = runCli(
    [
      '--tool',
      'go',
      '--tools-file',
      catalogPath,
      '--platform-key',
      'linux-x64',
      '--version-file',
      goModPath,
    ],
    okPreload,
  )
  assert.equal(goModRes.status, 0, goModRes.stderr)
  assert.deepEqual(JSON.parse(goModRes.stdout), {
    asset: 'https://go.dev/dl/go1.24.1.linux-amd64.tar.gz',
    integrity: 'sha256-feedface',
    version: '1.24.1',
  })

  const customManagerRes = runCli(
    [
      '--tool',
      'customGoNoPin',
      '--tools-file',
      catalogPath,
      '--platform-key',
      'linux-x64',
      '--version',
      '1.24.1',
    ],
    okPreload,
  )
  assert.equal(customManagerRes.status, 0, customManagerRes.stderr)
  assert.equal(JSON.parse(customManagerRes.stdout).version, '1.24.1')

  const missingManifestVersion = runCli(
    [
      '--tool',
      'go',
      '--tools-file',
      catalogPath,
      '--platform-key',
      'linux-x64',
      '--version',
      '1.99.0',
    ],
    okPreload,
  )
  assert.equal(missingManifestVersion.status, 1)
  assert.match(missingManifestVersion.stderr, /no stable release 'go1\.99\.0'/)

  const httpFailPreload = path.join(dir, 'fetch-http-fail.mjs')
  writeFileSync(
    httpFailPreload,
    'globalThis.fetch = async () => ({ ok: false, status: 503 })\n',
    'utf8',
  )
  const httpFailRes = runCli(
    [
      '--tool',
      'go',
      '--tools-file',
      catalogPath,
      '--platform-key',
      'linux-x64',
      '--version',
      '1.24.1',
    ],
    httpFailPreload,
  )
  assert.equal(httpFailRes.status, 1)
  assert.match(httpFailRes.stderr, /go\.dev manifest fetch failed: HTTP 503/)

  const errorCases: Array<{ expr: string; expected: RegExp }> = [
    { expr: 'new Error("")', expected: /Unknown error/ },
    { expr: 'null', expected: /Unknown error/ },
    { expr: '{}', expected: /Unknown error/ },
    { expr: '"socket hang up"', expected: /socket hang up/ },
  ]
  for (const [index, entry] of errorCases.entries()) {
    const rejectPreload = path.join(dir, `fetch-reject-${index}.mjs`)
    writeFileSync(
      rejectPreload,
      `globalThis.fetch = async () => { throw ${entry.expr} }\n`,
      'utf8',
    )
    const rejectRes = runCli(
      [
        '--tool',
        'go',
        '--tools-file',
        catalogPath,
        '--platform-key',
        'linux-x64',
        '--version',
        '1.24.1',
      ],
      rejectPreload,
    )
    assert.equal(rejectRes.status, 1)
    assert.match(rejectRes.stderr, entry.expected)
  }
})
