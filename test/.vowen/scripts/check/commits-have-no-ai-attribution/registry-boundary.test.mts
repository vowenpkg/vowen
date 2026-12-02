import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'

import * as realRoster from '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'

const MOCK_KEY = Symbol.for('vowen.test.registryBoundaryMocks')
const mockState = {
  cargoResult: { latest: undefined, reachable: true } as {
    latest?: string | undefined
    reachable: boolean
  },
  npmResult: { latest: undefined, reachable: true } as {
    latest?: string | undefined
    reachable: boolean
  },
  realRoster,
  repoNameOverride: undefined as string | null | undefined,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:registry-cargo') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryBoundaryMocks')]
          export async function fetchPublishedVersionChecked() {
            return state.cargoResult
          }
        `,
      }
    }
    if (url === 'mock:registry-npm') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryBoundaryMocks')]
          export async function fetchLatestPublishedVersionChecked() {
            return state.npmResult
          }
        `,
      }
    }
    if (url === 'mock:registry-roster') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryBoundaryMocks')]
          export const { findRosterRepo, loadRosterFromRepo, normalizePublishTargets } = state.realRoster
          export function resolveRepoName(repoRoot) {
            if (state.repoNameOverride !== undefined) {
              return state.repoNameOverride === null ? undefined : state.repoNameOverride
            }
            return state.realRoster.resolveRepoName(repoRoot)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/commits-have-no-ai-attribution/registry-boundary.mts',
      )
    ) {
      if (specifier === '../../registry/cargo/registry.mts') {
        return { shortCircuit: true, url: 'mock:registry-cargo' }
      }
      if (specifier === '../../registry/npm/registry.mts') {
        return { shortCircuit: true, url: 'mock:registry-npm' }
      }
      if (
        specifier ===
        '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/roster.mts'
      ) {
        return { shortCircuit: true, url: 'mock:registry-roster' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  fetchPublishedLatest,
  isRegistryBoundarySkip,
  parseTagVersion,
  readCargoPackageName,
  resolveNpmSubjectName,
  resolveRegistrySkip,
  resolveRegistryTarget,
  verifyBoundaryAgainstRegistry,
} =
  await import('../../../../../.vowen/scripts/check/commits-have-no-ai-attribution/registry-boundary.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

beforeEach(() => {
  mockState.cargoResult = { latest: undefined, reachable: true }
  mockState.npmResult = { latest: undefined, reachable: true }
  mockState.repoNameOverride = undefined
})

function createTmpRepo(
  t: {
    after: (fn: () => void) => void
  },
  suffix = '',
): string {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), `vowen-registry-boundary-${suffix}`),
  )
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeVowenConfig(repoRoot: string, data: unknown): void {
  const configDir = path.join(repoRoot, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(
    path.join(configDir, 'vowen.json'),
    JSON.stringify(data),
    'utf8',
  )
}

function writeRoster(repoRoot: string, repos: unknown[]): void {
  const rosterPath = path.join(
    repoRoot,
    '.claude',
    'skills',
    'vowen',
    '_shared',
    'vowen-repos.json',
  )
  mkdirSync(path.dirname(rosterPath), { recursive: true })
  writeFileSync(rosterPath, JSON.stringify({ repos }), 'utf8')
}

describe('registry-boundary', () => {
  it('isRegistryBoundarySkip distinguishes skip objects from verdicts', () => {
    assert.equal(
      isRegistryBoundarySkip({ reason: 'none', skipped: true }),
      true,
    )
    assert.equal(
      isRegistryBoundarySkip({
        agrees: true,
        boundaryVersion: '1.0.0',
        detail: 'ok',
        packageName: 'pkg',
        publishedLatest: '1.0.0',
        reachable: true,
        registry: 'npm',
      }),
      false,
    )
  })

  it('parseTagVersion extracts semver from v-prefixed, bare, and release/ tags', () => {
    assert.equal(parseTagVersion('v1.2.3'), '1.2.3')
    assert.equal(parseTagVersion('1.2.3'), '1.2.3')
    assert.equal(parseTagVersion('release/1.2.3'), '1.2.3')
    assert.equal(parseTagVersion('  release/v2.0.0-rc.1  '), '2.0.0-rc.1')
    assert.equal(parseTagVersion('  v3.0.0+build.4  '), '3.0.0+build.4')
    assert.equal(parseTagVersion('build-asset-1'), undefined)
  })

  describe('resolveNpmSubjectName', () => {
    it('returns the package name for a publishable single-package repo', t => {
      const repoRoot = createTmpRepo(t)
      writeFileSync(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: '@scope/pkg', version: '1.0.0' }),
        'utf8',
      )
      assert.equal(resolveNpmSubjectName(repoRoot), '@scope/pkg')
    })

    it('returns undefined for a multi-package workspace without single subject', t => {
      const repoRoot = createTmpRepo(t)
      writeFileSync(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: 'root', private: true }),
        'utf8',
      )
      writeFileSync(
        path.join(repoRoot, 'pnpm-workspace.yaml'),
        'packages:\n  - packages/*\n',
        'utf8',
      )
      const pkgDir = path.join(repoRoot, 'packages', 'core')
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(
        path.join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@scope/core', version: '1.0.0' }),
        'utf8',
      )
      assert.equal(resolveNpmSubjectName(repoRoot), undefined)
    })

    it('returns undefined when no publishable npm package exists', t => {
      const repoRoot = createTmpRepo(t)
      assert.equal(resolveNpmSubjectName(repoRoot), undefined)
    })
  })

  describe('readCargoPackageName', () => {
    it('returns undefined when the manifest is missing or unreadable', t => {
      const repoRoot = createTmpRepo(t)
      assert.equal(
        readCargoPackageName(path.join(repoRoot, 'Cargo.toml')),
        undefined,
      )

      const dirManifest = path.join(repoRoot, 'Cargo.toml')
      mkdirSync(dirManifest)
      assert.equal(readCargoPackageName(dirManifest), undefined)
    })

    it('reads only the name inside [package] and ignores other tables', t => {
      const repoRoot = createTmpRepo(t)
      const manifestPath = path.join(repoRoot, 'Cargo.toml')
      writeFileSync(
        manifestPath,
        [
          '[dependencies]',
          'name = "not-this"',
          '',
          '[package]',
          'version = "0.1.0"',
          "name = 'my-crate'",
          '',
          '[lib]',
          'name = "lib-name"',
        ].join('\n'),
        'utf8',
      )
      assert.equal(readCargoPackageName(manifestPath), 'my-crate')
    })

    it('returns undefined when [package] has no name field', t => {
      const repoRoot = createTmpRepo(t)
      const manifestPath = path.join(repoRoot, 'Cargo.toml')
      writeFileSync(
        manifestPath,
        [
          '[package]',
          'version = "0.1.0"',
          '[dependencies]',
          'name = "dep"',
        ].join('\n'),
        'utf8',
      )
      assert.equal(readCargoPackageName(manifestPath), undefined)
    })
  })

  describe('resolveRegistryTarget', () => {
    it('returns undefined without config or non-registry build.from', t => {
      const repoRoot = createTmpRepo(t)
      assert.equal(resolveRegistryTarget(repoRoot), undefined)

      writeVowenConfig(repoRoot, { build: 'invalid' })
      assert.equal(resolveRegistryTarget(repoRoot), undefined)

      writeVowenConfig(repoRoot, { build: { from: 'github-release' } })
      assert.equal(resolveRegistryTarget(repoRoot), undefined)
    })

    it('resolves crates-registry target when Cargo.toml has a package name', t => {
      const repoRoot = createTmpRepo(t)
      writeVowenConfig(repoRoot, { build: { from: 'crates-registry' } })
      assert.equal(resolveRegistryTarget(repoRoot), undefined)

      writeFileSync(
        path.join(repoRoot, 'Cargo.toml'),
        '[package]\nname = "vowen-crate"\n',
        'utf8',
      )
      assert.deepEqual(resolveRegistryTarget(repoRoot), {
        packageName: 'vowen-crate',
        registry: 'crates',
      })
    })

    it('resolves npm-registry target when package.json has a publishable subject', t => {
      const repoRoot = createTmpRepo(t)
      writeVowenConfig(repoRoot, { build: { from: 'npm-registry' } })
      assert.equal(resolveRegistryTarget(repoRoot), undefined)

      writeFileSync(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: 'vowen-pkg', version: '1.0.0' }),
        'utf8',
      )
      assert.deepEqual(resolveRegistryTarget(repoRoot), {
        packageName: 'vowen-pkg',
        registry: 'npm',
      })
    })
  })

  describe('fetchPublishedLatest', () => {
    it('returns reachable and unreachable responses for crates and npm', async () => {
      mockState.cargoResult = { latest: '0.4.0', reachable: true }
      assert.deepEqual(
        await fetchPublishedLatest({
          packageName: 'vowen-crate',
          registry: 'crates',
        }),
        { latest: '0.4.0', reachable: true },
      )

      mockState.cargoResult = { reachable: false }
      assert.deepEqual(
        await fetchPublishedLatest({
          packageName: 'vowen-crate',
          registry: 'crates',
        }),
        { latest: undefined, reachable: false },
      )

      mockState.npmResult = { latest: '2.3.4', reachable: true }
      assert.deepEqual(
        await fetchPublishedLatest({
          packageName: 'vowen-pkg',
          registry: 'npm',
        }),
        { latest: '2.3.4', reachable: true },
      )

      mockState.npmResult = { reachable: false }
      assert.deepEqual(
        await fetchPublishedLatest({
          packageName: 'vowen-pkg',
          registry: 'npm',
        }),
        { latest: undefined, reachable: false },
      )
    })
  })

  describe('resolveRegistrySkip', () => {
    it('returns undefined when roster is absent, repoName is unresolved, or repo is unlisted', t => {
      const repoRoot = createTmpRepo(t)
      assert.equal(resolveRegistrySkip(repoRoot), undefined)

      writeRoster(repoRoot, [{ name: 'other-repo', publishes: ['none'] }])
      mockState.repoNameOverride = null
      assert.equal(resolveRegistrySkip(repoRoot), undefined)

      mockState.repoNameOverride = undefined
      assert.equal(resolveRegistrySkip(repoRoot), undefined)
    })

    it('returns undefined when channels are empty or include a registry target', t => {
      const repoRoot = createTmpRepo(t)
      const repoName = path.basename(repoRoot)

      writeRoster(repoRoot, [{ name: repoName, publishes: [] }])
      assert.equal(resolveRegistrySkip(repoRoot), undefined)

      writeRoster(repoRoot, [{ name: repoName, publishes: ['js', 'binary'] }])
      assert.equal(resolveRegistrySkip(repoRoot), undefined)
    })

    it('skips repos declaring none or non-registry channels only', t => {
      const repoRoot = createTmpRepo(t)
      const repoName = path.basename(repoRoot)

      writeRoster(repoRoot, [{ name: repoName, publishes: ['none'] }])
      assert.deepEqual(resolveRegistrySkip(repoRoot), {
        reason: `${repoName} publishes to no registry`,
        skipped: true,
      })

      writeRoster(repoRoot, [
        { name: repoName, publishes: ['binary', 'vscode-extension'] },
      ])
      assert.deepEqual(resolveRegistrySkip(repoRoot), {
        reason: `${repoName} publishes to binary, vscode-extension only, so there is no npm or crates.io latest to compare`,
        skipped: true,
      })
    })
  })

  describe('verifyBoundaryAgainstRegistry', () => {
    it('returns skip outcome when roster skips the repo', async t => {
      const repoRoot = createTmpRepo(t)
      const repoName = path.basename(repoRoot)
      writeRoster(repoRoot, [{ name: repoName, publishes: ['none'] }])

      const outcome = await verifyBoundaryAgainstRegistry(repoRoot, {
        kind: 'no-tags',
      })
      assert.deepEqual(outcome, {
        reason: `${repoName} publishes to no registry`,
        skipped: true,
      })
    })

    it('returns undefined when no registry target is configured', async t => {
      const repoRoot = createTmpRepo(t)
      const outcome = await verifyBoundaryAgainstRegistry(repoRoot, {
        kind: 'no-tags',
      })
      assert.equal(outcome, undefined)
    })

    it('reports unverified when registry is unreachable', async t => {
      const repoRoot = createTmpRepo(t)
      writeVowenConfig(repoRoot, { build: { from: 'npm-registry' } })
      writeFileSync(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: 'pkg-a', version: '1.0.0' }),
        'utf8',
      )
      mockState.npmResult = { reachable: false }

      const outcome = await verifyBoundaryAgainstRegistry(repoRoot, {
        commit: 'abc',
        kind: 'declared-tag',
        tag: 'v1.0.0',
      })
      assert.deepEqual(outcome, {
        agrees: false,
        boundaryVersion: '1.0.0',
        detail:
          'the npm registry could not be consulted, so the offline boundary is unverified',
        packageName: 'pkg-a',
        publishedLatest: undefined,
        reachable: false,
        registry: 'npm',
      })
    })

    it('handles unpublished packages with and without a boundary tag', async t => {
      const repoRoot = createTmpRepo(t)
      writeVowenConfig(repoRoot, { build: { from: 'crates-registry' } })
      writeFileSync(
        path.join(repoRoot, 'Cargo.toml'),
        '[package]\nname = "crate-a"\n',
        'utf8',
      )
      mockState.cargoResult = { latest: undefined, reachable: true }

      const withoutTag = await verifyBoundaryAgainstRegistry(repoRoot, {
        kind: 'no-tags',
      })
      assert.deepEqual(withoutTag, {
        agrees: true,
        boundaryVersion: undefined,
        detail:
          'crate-a has never been published, matching a line with no release boundary',
        packageName: 'crate-a',
        publishedLatest: undefined,
        reachable: true,
        registry: 'crates',
      })

      const withTag = await verifyBoundaryAgainstRegistry(repoRoot, {
        commit: 'abc',
        kind: 'ancestor-tag',
        of: 'origin/main',
        tag: 'v0.1.0',
      })
      assert.deepEqual(withTag, {
        agrees: false,
        boundaryVersion: '0.1.0',
        detail:
          'crate-a has never been published, yet history is frozen at v0.1.0',
        packageName: 'crate-a',
        publishedLatest: undefined,
        reachable: true,
        registry: 'crates',
      })
    })

    it('reports mismatch when published latest exists but no boundary resolved', async t => {
      const repoRoot = createTmpRepo(t)
      writeVowenConfig(repoRoot, { build: { from: 'npm-registry' } })
      writeFileSync(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: 'pkg-a', version: '1.0.0' }),
        'utf8',
      )
      mockState.npmResult = { latest: '1.0.0', reachable: true }

      const outcome = await verifyBoundaryAgainstRegistry(repoRoot, {
        kind: 'no-ancestor-tag',
        ref: 'origin/main',
        tagCount: 1,
      })
      assert.deepEqual(outcome, {
        agrees: false,
        boundaryVersion: undefined,
        detail:
          'pkg-a@1.0.0 is published, yet no release boundary resolved on the scanned branch',
        packageName: 'pkg-a',
        publishedLatest: '1.0.0',
        reachable: true,
        registry: 'npm',
      })
    })

    it('reports mismatch when boundary tag is not a release semver tag', async t => {
      const repoRoot = createTmpRepo(t)
      writeVowenConfig(repoRoot, { build: { from: 'npm-registry' } })
      writeFileSync(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: 'pkg-a', version: '1.0.0' }),
        'utf8',
      )
      mockState.npmResult = { latest: '1.0.0', reachable: true }

      const outcome = await verifyBoundaryAgainstRegistry(repoRoot, {
        commit: 'abc',
        kind: 'declared-tag',
        tag: 'build-asset-99',
      })
      assert.deepEqual(outcome, {
        agrees: false,
        boundaryVersion: undefined,
        detail:
          'pkg-a@1.0.0 is what customers install, but the offline boundary build-asset-99 is not a release tag',
        packageName: 'pkg-a',
        publishedLatest: '1.0.0',
        reachable: true,
        registry: 'npm',
      })
    })

    it('compares parsed boundaryVersion against published latest', async t => {
      const repoRoot = createTmpRepo(t)
      writeVowenConfig(repoRoot, { build: { from: 'npm-registry' } })
      writeFileSync(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: 'pkg-a', version: '1.2.0' }),
        'utf8',
      )
      mockState.npmResult = { latest: '1.2.0', reachable: true }

      const agrees = await verifyBoundaryAgainstRegistry(repoRoot, {
        commit: 'abc',
        kind: 'ancestor-tag',
        of: 'origin/main',
        tag: 'v1.2.0',
      })
      assert.deepEqual(agrees, {
        agrees: true,
        boundaryVersion: '1.2.0',
        detail: 'the offline boundary matches pkg-a@1.2.0',
        packageName: 'pkg-a',
        publishedLatest: '1.2.0',
        reachable: true,
        registry: 'npm',
      })

      const disagrees = await verifyBoundaryAgainstRegistry(repoRoot, {
        commit: 'abc',
        kind: 'declared-tag',
        tag: 'release/1.1.0',
      })
      assert.deepEqual(disagrees, {
        agrees: false,
        boundaryVersion: '1.1.0',
        detail:
          'pkg-a@1.2.0 is what customers install, but the offline boundary resolved 1.1.0',
        packageName: 'pkg-a',
        publishedLatest: '1.2.0',
        reachable: true,
        registry: 'npm',
      })
    })
  })
})
