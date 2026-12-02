import assert from 'node:assert/strict'
import {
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
  DEFAULT_ADD_RELATIVE_PATH,
  describeTool,
  listTools,
  loadManifest,
  MANIFEST_RELATIVE_PATHS,
  npmPackageName,
  relPath,
  requireValue,
  resolveManifestPaths,
  resolveSetupToolsManifest,
  resolveSourceManifestPaths,
  resolveSourceRelativePaths,
  resolveTargets,
  sourceOfTruthFor,
} from '../../../../.vowen/scripts/external-tools/_shared.mts'
import { REPO_ROOT } from '../../../../.vowen/scripts/paths.mts'
import type {
  ExternalToolsJson,
  Tool,
} from '../../../../.vowen/scripts/external-tools/update.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-external-tools-shared-'),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('constants expose expected manifest relative paths and default add target', () => {
  assert.equal(DEFAULT_ADD_RELATIVE_PATH, '.config/repo/external-tools.json')
  assert.ok(MANIFEST_RELATIVE_PATHS.includes('.config/external-tools.json'))
  assert.ok(
    MANIFEST_RELATIVE_PATHS.includes('.config/repo/external-tools.json'),
  )
  assert.ok(
    MANIFEST_RELATIVE_PATHS.includes(
      '.vowen/scripts/setup/external-tools.json',
    ),
  )
  assert.ok(
    MANIFEST_RELATIVE_PATHS.includes(
      '.vowen/scripts/setup/security/external-tools.json',
    ),
  )
})

test('sourceOfTruthFor resolves template twin when present and preserves template or standalone paths', () => {
  assert.equal(
    sourceOfTruthFor('template/base/universal/.config/external-tools.json'),
    'template/base/universal/.config/external-tools.json',
  )
  assert.equal(
    sourceOfTruthFor('.config/repo/external-tools.json'),
    '.config/repo/external-tools.json',
  )
  const customPaths = [
    '.config/external-tools.json',
    'template/base/universal/.config/external-tools.json',
    '.config/repo/external-tools.json',
  ]
  assert.equal(
    sourceOfTruthFor('.config/external-tools.json', { paths: customPaths }),
    'template/base/universal/.config/external-tools.json',
  )
  assert.equal(
    sourceOfTruthFor('.config/repo/external-tools.json', {
      paths: customPaths,
    }),
    '.config/repo/external-tools.json',
  )
})

test('resolveSetupToolsManifest selects existing canonical manifest or falls back to relative path', t => {
  const emptyRoot = makeTempDir(t)
  const expectedFallback = path.join(
    emptyRoot,
    '.vowen/scripts/setup/external-tools.json',
  )
  assert.equal(resolveSetupToolsManifest(emptyRoot), expectedFallback)

  const populatedRoot = makeTempDir(t)
  const manifestPath = path.join(
    populatedRoot,
    '.vowen/scripts/setup/external-tools.json',
  )
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, '{"tools":{}}\n')
  assert.equal(resolveSetupToolsManifest(populatedRoot), manifestPath)
})

test('resolveSourceRelativePaths maps twins and deduplicates entries', () => {
  const defaultResolved = resolveSourceRelativePaths()
  assert.deepEqual(defaultResolved, [
    '.config/external-tools.json',
    '.config/repo/external-tools.json',
    '.vowen/scripts/setup/external-tools.json',
    '.vowen/scripts/setup/security/external-tools.json',
  ])

  const customResolved = resolveSourceRelativePaths({
    paths: [
      '.config/external-tools.json',
      '.config/repo/external-tools.json',
      'template/base/universal/.config/external-tools.json',
      '.config/repo/external-tools.json',
    ],
  })
  assert.deepEqual(customResolved, [
    'template/base/universal/.config/external-tools.json',
    '.config/repo/external-tools.json',
  ])
})

test('resolveSourceManifestPaths and resolveManifestPaths filter to existing manifests', t => {
  const emptyRoot = makeTempDir(t)
  assert.deepEqual(resolveSourceManifestPaths({ repoRoot: emptyRoot }), [])
  assert.deepEqual(resolveManifestPaths(emptyRoot), [])

  const root = makeTempDir(t)
  const first = path.join(root, '.config/external-tools.json')
  const second = path.join(root, '.config/repo/external-tools.json')
  mkdirSync(path.dirname(first), { recursive: true })
  mkdirSync(path.dirname(second), { recursive: true })
  writeFileSync(first, '{"tools":{}}\n')
  writeFileSync(second, '{"tools":{}}\n')

  assert.deepEqual(resolveSourceManifestPaths({ repoRoot: root }), [
    first,
    second,
  ])
  assert.deepEqual(resolveManifestPaths(root), [first, second, first])

  // Default repoRoot resolution returns existing repo manifests without throwing.
  const repoManifests = resolveManifestPaths()
  const repoSources = resolveSourceManifestPaths()
  assert.ok(repoManifests.length >= repoSources.length)
  for (const file of repoSources) {
    assert.ok(path.isAbsolute(file))
  }
})

test('resolveTargets honors explicit target, sources flag, and default mode', () => {
  assert.deepEqual(
    resolveTargets({ target: '.config/repo/external-tools.json' }),
    [path.resolve('.config/repo/external-tools.json')],
  )
  assert.deepEqual(
    resolveTargets({ sources: true }),
    resolveSourceManifestPaths(),
  )
  assert.deepEqual(resolveTargets(), resolveManifestPaths())
})

test('loadManifest preserves formatting, tracks dirty state, and supports sorted save', async t => {
  const dir = makeTempDir(t)
  const filePath = path.join(dir, 'external-tools.json')
  const initialText =
    '{\r\n    "z": 1,\r\n    "tools": {\r\n        "jq": {\r\n            "version": "1.7.1"\r\n        }\r\n    }\r\n}\r\n'
  writeFileSync(filePath, initialText)

  const handle = await loadManifest(filePath)
  assert.equal(handle.willSave(), false)
  assert.equal(await handle.save(), false)

  // Updating with unsorted keys and saving with sort: false keeps insertion order and formatting.
  const returned = handle.update({
    tools: {
      jq: { version: '1.8.0' } as unknown as Tool,
    },
  })
  assert.equal(returned, handle)
  assert.equal(handle.willSave(), true)
  assert.equal(await handle.save({ sort: false }), true)

  const savedUnsorted = readFileSync(filePath, 'utf8')
  assert.ok(savedUnsorted.includes('\r\n    "z": 1,\r\n    "tools":'))
  assert.ok(savedUnsorted.includes('"version": "1.8.0"'))
  assert.equal(await handle.save(), false)

  // Saving with sort: true reorders top-level keys.
  assert.equal(handle.willSave({ sort: true }), true)
  assert.equal(await handle.save({ sort: true }), true)
  const savedSorted = readFileSync(filePath, 'utf8')
  assert.ok(savedSorted.indexOf('"tools"') < savedSorted.indexOf('"z"'))
  assert.equal(await handle.save({ sort: true }), false)
})

test('loadManifest rejects on missing or invalid JSON files', async t => {
  const dir = makeTempDir(t)
  await assert.rejects(() => loadManifest(path.join(dir, 'missing.json')))

  const badFile = path.join(dir, 'bad.json')
  writeFileSync(badFile, '{not valid json')
  await assert.rejects(() => loadManifest(badFile))
})

test('relPath formats repo-relative paths and falls back to REPO_ROOT when equal', () => {
  assert.equal(
    relPath(path.join(REPO_ROOT, '.config/external-tools.json')),
    path.join('.config', 'external-tools.json'),
  )
  assert.equal(relPath(REPO_ROOT), REPO_ROOT)
  const outside = path.join(os.tmpdir(), 'outside-manifest.json')
  assert.equal(relPath(outside), path.relative(REPO_ROOT, outside))
})

test('npmPackageName extracts names from npm repository or purl entries', () => {
  assert.equal(
    npmPackageName({ repository: 'npm:oxlint' } as unknown as Tool),
    'oxlint',
  )
  assert.equal(
    npmPackageName({ repository: 'npm:' } as unknown as Tool),
    undefined,
  )
  assert.equal(
    npmPackageName({
      purl: 'pkg:npm/ecc-agentshield@1.2.3',
    } as unknown as Tool),
    'ecc-agentshield',
  )
  assert.equal(
    npmPackageName({ purl: 'pkg:npm/%40vowen/cli@2.0.0' } as unknown as Tool),
    '@vowen/cli',
  )
  assert.equal(
    npmPackageName({ repository: 'github:owner/repo' } as unknown as Tool),
    undefined,
  )
  assert.equal(
    npmPackageName({ purl: 'pkg:pypi/requests@2.32.0' } as unknown as Tool),
    undefined,
  )
  assert.equal(
    npmPackageName({ repository: 42, purl: 99 } as unknown as Tool),
    undefined,
  )
})

test('describeTool classifies purl, github, other repository, and bare version tools', () => {
  assert.deepEqual(
    describeTool({ purl: 'pkg:npm/ecc-agentshield@1.2.3' } as unknown as Tool),
    { kind: 'purl:npm', version: '1.2.3' },
  )
  assert.deepEqual(
    describeTool({ purl: 'pkg:pypi/ruff@0.5.0' } as unknown as Tool),
    { kind: 'purl:pypi', version: '0.5.0' },
  )
  assert.deepEqual(
    describeTool({ purl: 'malformed-purl' } as unknown as Tool),
    { kind: 'purl', version: 'malformed-purl' },
  )
  assert.deepEqual(
    describeTool({
      repository: 'github:owner/repo',
      version: '1.0.0',
      platforms: { linux: { asset: 'a.tar.gz', integrity: 'sha512-x' } },
    } as unknown as Tool),
    { kind: 'github:gh-asset', version: '1.0.0' },
  )
  assert.deepEqual(
    describeTool({
      repository: 'github:owner/repo',
      origin: 'custom-origin',
      platforms: {},
    } as unknown as Tool),
    { kind: 'github:custom-origin', version: '(none)' },
  )
  assert.deepEqual(
    describeTool({
      repository: 'github:owner/repo',
      origin: 'gh-tag',
      version: '2.0.0',
    } as unknown as Tool),
    { kind: 'github:gh-tag', version: '2.0.0' },
  )
  assert.deepEqual(
    describeTool({
      repository: 'github:owner/repo',
      version: '3.0.0',
    } as unknown as Tool),
    { kind: 'github:version-only', version: '3.0.0' },
  )
  assert.deepEqual(
    describeTool({
      repository: 'npm:oxlint',
      version: '1.0.0',
    } as unknown as Tool),
    { kind: 'other', version: '1.0.0' },
  )
  assert.deepEqual(
    describeTool({
      repository: 'npm:oxlint',
      version: 123,
    } as unknown as Tool),
    { kind: 'other', version: '(none)' },
  )
  assert.deepEqual(describeTool({ version: '22.0.0' } as unknown as Tool), {
    kind: 'version',
    version: '22.0.0',
  })
  assert.deepEqual(describeTool({} as unknown as Tool), {
    kind: 'version',
    version: '(none)',
  })
})

test('listTools summarizes manifest tools in order and handles missing tools map', () => {
  const manifest = {
    tools: {
      alpha: { purl: 'pkg:npm/alpha@1.0.0' },
      beta: { repository: 'github:org/beta', version: '2.1.0' },
      gamma: { version: '3.0.0' },
    },
  } as unknown as ExternalToolsJson

  assert.deepEqual(listTools(manifest), [
    { name: 'alpha', version: '1.0.0', kind: 'purl:npm' },
    { name: 'beta', version: '2.1.0', kind: 'github:version-only' },
    { name: 'gamma', version: '3.0.0', kind: 'version' },
  ])
  assert.deepEqual(listTools({} as unknown as ExternalToolsJson), [])
})

test('requireValue returns next argv element or throws when missing', () => {
  assert.equal(
    requireValue(['--target', 'foo.json'], 0, '--target'),
    'foo.json',
  )
  assert.equal(requireValue(['--target', ''], 0, '--target'), '')
  assert.throws(
    () => requireValue(['--target'], 0, '--target'),
    /--target requires a value/,
  )
})
