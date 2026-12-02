import assert from 'node:assert/strict'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { checkPackageReadmeText } from '../../../packages/check/codify/check-package-readmes.mts'
import {
  checkPatchContent,
  checkPatches,
  checkWorkspacePatchDeclarations,
} from '../../../packages/check/codify/check-patches.mts'
import {
  checkPnpmWorkspaceText,
  checkPnpmWorkspaceWarnings,
} from '../../../packages/check/codify/check-pnpm-workspace.mts'
import { parseWorkspacePatchConfig } from '../../../packages/check/codify/pnpm-workspace-patches.mts'
import { assertPackedTarballClean } from '../../../scripts/publish/check-package-artifact.mts'
import { assertUnpackedSecurityPatches } from '../../../scripts/publish/check-security-patches-artifact.mts'

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const pkgDir = path.join(rootDir, 'packages/security-patches')
const templatePatchesDir = path.join(
  rootDir,
  'template/base/universal/patches/vowen',
)

interface SecurityPatchesManifest {
  readonly name: string
  readonly version: string
  readonly description: string
  readonly license: string
  readonly pnpm?: { readonly config?: string }
  readonly files?: readonly string[]
  readonly exports?: Readonly<Record<string, string>>
  readonly publishConfig?: {
    readonly access?: string
    readonly provenance?: boolean
  }
  readonly engines?: { readonly node?: string; readonly pnpm?: string }
}

function listAllFiles(dir: string, relBase = ''): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      out.push(...listAllFiles(path.join(dir, entry.name), rel))
    } else {
      out.push(rel)
    }
  }
  return out.toSorted()
}

test('@vowen/security-patches package.json declares static publishable configDependencies metadata', () => {
  const manifest = JSON.parse(
    readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
  ) as SecurityPatchesManifest
  assert.equal(manifest.name, '@vowen/security-patches')
  assert.equal(manifest.version, '0.1.0')
  assert.equal(manifest.license, 'MIT')
  assert.deepEqual(manifest.pnpm, { config: './patches/config.yaml' })
  assert.deepEqual(manifest.publishConfig, {
    access: 'public',
    provenance: true,
  })
  assert.deepEqual(manifest.files, ['LICENSE', 'README.md', 'patches'])
  assert.deepEqual(manifest.exports, {
    './package.json': './package.json',
  })
  assert.equal(manifest.engines?.pnpm, '>=12.30.1')
  assert.equal(existsSync(path.join(pkgDir, 'pnpm-workspace.yaml')), false)
  assert.equal(existsSync(path.join(pkgDir, 'patches/config.yaml')), true)
  for (const entry of manifest.files ?? []) {
    assert.equal(existsSync(path.join(pkgDir, entry)), true, entry)
  }

  // Purely static configDependencies pack: no JS/TS scripts or pnpmfile hooks.
  const allFiles = listAllFiles(pkgDir)
  assert.deepEqual(
    allFiles.filter(f => /\.(?:cjs|cts|js|mjs|mts|ts)$/iu.test(f)),
    [],
  )
})

test('@vowen/security-patches patches/config.yaml and patches match canonical templates and pass codify gates', () => {
  const configRel = 'patches/config.yaml'
  const configPath = path.join(pkgDir, configRel)
  const configText = readFileSync(configPath, 'utf8')
  assert.deepEqual(checkPnpmWorkspaceText(configText), [])
  assert.deepEqual(checkPnpmWorkspaceWarnings(configText), [])
  assert.deepEqual(checkWorkspacePatchDeclarations(pkgDir, configRel), [])

  const parsed = parseWorkspacePatchConfig(configText)
  assert.equal(parsed.defaultUnused?.value, 'ignore')
  assert.equal(parsed.hasRules, true)
  assert.deepEqual(
    parsed.patches.map(p => p.spec),
    ['@polka/url@1.0.0-next.29', 'brace-expansion@5.0.12', 'minimatch@10.2.6'],
  )

  const configDir = path.dirname(configPath)
  for (const patch of parsed.patches) {
    assert.equal(patch.inRules, true, patch.spec)
    assert.ok(patch.patchPath, patch.spec)
    const packedPatchAbs = path.resolve(configDir, patch.patchPath)
    const templatePatchAbs = path.join(
      templatePatchesDir,
      path.basename(patch.patchPath),
    )
    assert.equal(existsSync(packedPatchAbs), true, patch.patchPath)
    assert.equal(existsSync(templatePatchAbs), true, templatePatchAbs)
    const packedBytes = readFileSync(packedPatchAbs, 'utf8')
    const templateBytes = readFileSync(templatePatchAbs, 'utf8')
    assert.equal(packedBytes, templateBytes, `patch drift for ${patch.spec}`)
    assert.deepEqual(checkPatchContent(patch.patchPath, packedBytes), [])
  }

  const patchesSummary = checkPatches(rootDir)
  assert.equal(patchesSummary.ok, true)
})

test('@vowen/security-patches consumer configDependencies + top-level include + GHSA fixes validate cleanly', () => {
  const consumerWs = [
    'packages:',
    '  - packages/*',
    'virtualStoreType: global',
    'configDependencies:',
    "  '@vowen/security-patches': 0.1.0+sha512-abcdef0123456789==",
    'include:',
    "  '@vowen/security-patches':",
    '    - patchedDependencies',
    'patchedDependencies:',
    '  unused: warn',
    '  rules:',
    "    'example-backport@1.0.0':",
    '      path: patches/repo/example-backport@1.0.0.patch',
    '      unused: ignore',
    '      fixes:',
    '        - GHSA-abcd-efgh-ijkl',
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(consumerWs), [])
  assert.deepEqual(checkPnpmWorkspaceWarnings(consumerWs), [])

  const readme = readFileSync(path.join(pkgDir, 'README.md'), 'utf8')
  const manifest = JSON.parse(
    readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
  ) as SecurityPatchesManifest
  assert.deepEqual(
    checkPackageReadmeText({
      pkg: manifest,
      relPath: 'packages/security-patches/README.md',
      markdown: readme,
    }),
    [],
  )
})

test('assertUnpackedSecurityPatches verifies packed @vowen/security-patches and rejects scripts, workspace yaml, or invalid metadata', t => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sec-patches-'))
  t.after(() => rmSync(tempDir, { recursive: true, force: true }))
  const unpackedDir = path.join(tempDir, '@vowen', 'security-patches')
  mkdirSync(unpackedDir, { recursive: true })
  cpSync(pkgDir, unpackedDir, { recursive: true })

  const validEntries = [
    'package/package.json',
    'package/README.md',
    'package/LICENSE',
    'package/patches/config.yaml',
    'package/patches/@polka__url@1.0.0-next.29.patch',
    'package/patches/brace-expansion@5.0.12.patch',
    'package/patches/minimatch@10.2.6.patch',
  ]

  const manifest = JSON.parse(
    readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
  ) as SecurityPatchesManifest
  assert.doesNotThrow(() =>
    assertPackedTarballClean(
      manifest,
      validEntries,
      'vowen-security-patches-0.1.0.tgz',
    ),
  )

  assert.doesNotThrow(() =>
    assertUnpackedSecurityPatches(tempDir, [
      { name: '@vowen/security-patches', entries: validEntries },
    ]),
  )

  assert.throws(
    () =>
      assertUnpackedSecurityPatches(tempDir, [
        {
          name: '@vowen/security-patches',
          entries: [...validEntries, 'package/pnpm-workspace.yaml'],
        },
      ]),
    /must not ship pnpm-workspace\.yaml/u,
  )

  assert.throws(
    () =>
      assertUnpackedSecurityPatches(tempDir, [
        {
          name: '@vowen/security-patches',
          entries: [...validEntries, 'package/pnpmfile.cjs'],
        },
      ]),
    /static-only/u,
  )

  assert.throws(
    () =>
      assertUnpackedSecurityPatches(tempDir, [
        {
          name: '@vowen/security-patches',
          entries: validEntries.filter(
            e => !e.endsWith('minimatch@10.2.6.patch'),
          ),
        },
      ]),
    /missing declared patch/u,
  )

  writeFileSync(
    path.join(unpackedDir, 'patches/config.yaml'),
    [
      'patchedDependencies:',
      '  unused: ignore',
      "  'minimatch@10.2.6':",
      '    path: ./minimatch@10.2.6.patch',
      '',
    ].join('\n'),
  )
  assert.throws(
    () =>
      assertUnpackedSecurityPatches(tempDir, [
        { name: '@vowen/security-patches', entries: validEntries },
      ]),
    /patchedDependencies\.unused requires patchedDependencies\.rules/u,
  )

  writeFileSync(
    path.join(unpackedDir, 'patches/config.yaml'),
    [
      'patchedDependencies:',
      '  unused: error',
      '  rules:',
      "    'minimatch@10.2.6':",
      '      path: ./minimatch@10.2.6.patch',
      '',
    ].join('\n'),
  )
  assert.throws(
    () =>
      assertUnpackedSecurityPatches(tempDir, [
        { name: '@vowen/security-patches', entries: validEntries },
      ]),
    /patchedDependencies\.unused: ignore/u,
  )

  writeFileSync(
    path.join(unpackedDir, 'patches/config.yaml'),
    [
      'patchedDependencies:',
      '  unused: ignore',
      '  rules:',
      "    'minimatch@10.2.6':",
      '      path: ./minimatch@10.2.6.patch',
      '      fixes: [CVE-2026-0001]',
      '',
    ].join('\n'),
  )
  assert.throws(
    () =>
      assertUnpackedSecurityPatches(tempDir, [
        { name: '@vowen/security-patches', entries: validEntries },
      ]),
    /workspace-invalid-patch-fixes/u,
  )
})
