import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  GO_OS_ARCH as GoOsArchDecl,
  PlatformEntry,
  ReleaseAssetEntry,
  ReleaseAssetTool,
  ResolvedCatalogAsset,
  canonicalPlatformKey as CanonicalPlatformKeyDecl,
  integrityProvenance as IntegrityProvenanceDecl,
  integrityValue as IntegrityValueDecl,
  readVersionFromFile as ReadVersionFromFileDecl,
  resolveCatalogAsset as ResolveCatalogAssetDecl,
  resolveGithubReleaseAsset as ResolveGithubReleaseAssetDecl,
  resolveGoAssetFromManifest as ResolveGoAssetFromManifestDecl,
  resolvePlatformEntry as ResolvePlatformEntryDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/resolve-external-tool-asset.generated.d.mts'
import {
  GO_OS_ARCH,
  canonicalPlatformKey,
  integrityProvenance,
  integrityValue,
  readVersionFromFile,
  resolveCatalogAsset,
  resolveGithubReleaseAsset,
  resolveGoAssetFromManifest,
  resolvePlatformEntry,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/resolve-external-tool-asset.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/resolve-external-tool-asset.generated.d.mts',
    import.meta.url,
  ),
)

describe('resolve-external-tool-asset.generated.d.mts', () => {
  it('declares all exported types, constants, and functions matching resolve-external-tool-asset.mts', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface ReleaseAssetEntry',
      'export interface ReleaseAssetTool',
      'export interface PlatformEntry extends ReleaseAssetEntry',
      'export interface ResolvedCatalogAsset',
      'export const GO_OS_ARCH:',
      'export function canonicalPlatformKey(): string',
      'export function integrityProvenance(integrity: unknown):',
      'export function integrityValue(integrity: unknown): string',
      'export function readVersionFromFile(file: string): string',
      'export function resolveCatalogAsset(',
      'export function resolveGithubReleaseAsset(',
      'export function resolveGoAssetFromManifest(',
      'export function resolvePlatformEntry(',
    ]
    for (const fragment of expectedDeclarations) {
      assert.ok(content.includes(fragment), `missing declaration: ${fragment}`)
    }

    const typedGoOsArch: typeof GoOsArchDecl = GO_OS_ARCH
    const typedCanonicalPlatformKey: typeof CanonicalPlatformKeyDecl =
      canonicalPlatformKey
    const typedIntegrityProvenance: typeof IntegrityProvenanceDecl =
      integrityProvenance
    const typedIntegrityValue: typeof IntegrityValueDecl = integrityValue
    const typedReadVersionFromFile: typeof ReadVersionFromFileDecl =
      readVersionFromFile
    const typedResolveCatalogAsset: typeof ResolveCatalogAssetDecl =
      resolveCatalogAsset
    const typedResolveGithubReleaseAsset: typeof ResolveGithubReleaseAssetDecl =
      resolveGithubReleaseAsset
    const typedResolveGoAssetFromManifest: typeof ResolveGoAssetFromManifestDecl =
      resolveGoAssetFromManifest
    const typedResolvePlatformEntry: typeof ResolvePlatformEntryDecl =
      resolvePlatformEntry

    assert.equal(typedGoOsArch['linux-x64']?.arch, 'amd64')
    assert.match(
      typedCanonicalPlatformKey(),
      /^(darwin|linux|win32)-(arm64|x64)(-musl)?$/u,
    )
    assert.equal(typedIntegrityValue({ value: 'sha256-abc' }), 'sha256-abc')
    assert.deepEqual(
      typedIntegrityProvenance({
        src: 'https://example.invalid',
        date: '2026-01-01',
      }),
      Object.assign(Object.create(null), {
        src: 'https://example.invalid',
        date: '2026-01-01',
      }),
    )

    const tool: ReleaseAssetTool = {
      origin: 'gh-asset',
      repository: 'github:owner/repo',
      tag: 'v1.0.0',
      version: '1.0.0',
    }
    const entry: ReleaseAssetEntry = {
      asset: 'tool-linux-x64.tar.gz',
      integrity: 'sha256-deadbeef',
    }
    const ghResolved: ResolvedCatalogAsset = typedResolveGithubReleaseAsset(
      tool,
      entry,
      'linux-x64',
    )
    assert.equal(ghResolved.repository, 'owner/repo')

    const catalogResolved: ResolvedCatalogAsset = typedResolveCatalogAsset(
      tool,
      entry,
      'linux-x64',
    )
    assert.equal(catalogResolved.version, '1.0.0')

    const platforms: Readonly<Record<string, PlatformEntry>> = {
      'linux-x64': {
        asset: 'https://example.invalid/tool.tar.gz',
        integrity: 'sha256-1234',
      },
    }
    const platformMatch = typedResolvePlatformEntry(platforms, 'linux-x64-musl')
    assert.equal(platformMatch.fallbackKey, 'linux-x64')
    assert.equal(
      platformMatch.entry?.asset,
      'https://example.invalid/tool.tar.gz',
    )

    const goAsset = typedResolveGoAssetFromManifest(
      [
        {
          version: 'go1.24.0',
          stable: true,
          files: [
            {
              os: 'linux',
              arch: 'amd64',
              kind: 'archive',
              filename: 'go1.24.0.linux-amd64.tar.gz',
              sha256: 'abcd',
            },
          ],
        },
      ],
      '1.24.0',
      'linux-x64',
    )
    assert.equal(goAsset.integrity, 'sha256-abcd')
    assert.equal(typedReadVersionFromFile(''), '')
  })

  it('typed readVersionFromFile reads go.mod from a temp directory', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tool-asset-decl-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const goModPath = path.join(dir, 'go.mod')
    writeFileSync(goModPath, 'module example.com/app\n\ngo 1.24.2\n', 'utf8')

    const typedReadVersionFromFile: typeof ReadVersionFromFileDecl =
      readVersionFromFile
    assert.equal(typedReadVersionFromFile(goModPath), '1.24.2')
  })
})
