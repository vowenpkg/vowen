import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  SEED_REL,
  loadPackAppliedManifestReader,
  loadPackFetcher,
  loadPackGreenResolver,
  loadPackPlacement,
} from '../../../../.vowen/scripts/pack/fetcher.mts'

function createSeedRepo(t: test.TestContext, body: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pack-fetcher-test-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const seedPath = path.join(root, SEED_REL)
  mkdirSync(path.dirname(seedPath), { recursive: true })
  writeFileSync(seedPath, body, 'utf8')
  return root
}

test('SEED_REL points to the bootstrap vowen seed path', () => {
  assert.equal(SEED_REL, path.join('scripts', 'repo', 'bootstrap', 'vowen.mjs'))
})

test('loaders fail loud when the dep-0 seed is missing', async t => {
  const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'pack-fetcher-missing-'))
  t.after(() => rmSync(emptyRoot, { force: true, recursive: true }))

  await assert.rejects(
    loadPackGreenResolver(emptyRoot),
    /the dep-0 seed is missing/,
  )
  await assert.rejects(loadPackFetcher(emptyRoot), /the dep-0 seed is missing/)
  await assert.rejects(
    loadPackAppliedManifestReader(emptyRoot),
    /the dep-0 seed is missing/,
  )
  await assert.rejects(
    loadPackPlacement(emptyRoot),
    /the dep-0 seed is missing/,
  )
})

test('loaders validate that required seed exports are functions', async t => {
  const badRoot = createSeedRepo(
    t,
    `export const resolveGreenPack = 'not-a-fn'
export const fetchBundleSource = 123
export const applyMovedPaths = () => 0
`,
  )

  await assert.rejects(
    loadPackGreenResolver(badRoot),
    /the dep-0 seed exports no resolveGreenPack/,
  )
  await assert.rejects(
    loadPackFetcher(badRoot),
    /the dep-0 seed exports no fetchBundleSource/,
  )
  await assert.rejects(
    loadPackAppliedManifestReader(badRoot),
    /the dep-0 seed exports no readAppliedManifest/,
  )
  await assert.rejects(
    loadPackPlacement(badRoot),
    /the dep-0 seed exports no removeTombstonedPaths/,
  )

  const missingMovedRoot = createSeedRepo(
    t,
    `export const removeTombstonedPaths = () => 0\n`,
  )
  await assert.rejects(
    loadPackPlacement(missingMovedRoot),
    /the dep-0 seed exports no applyMovedPaths/,
  )
})

test('loaders return bound functions from a valid dep-0 seed', async t => {
  const validRoot = createSeedRepo(
    t,
    `export async function resolveGreenPack(repo) {
  return { ref: repo + '-sha' }
}
export async function fetchBundleSource(config) {
  return {
    manifest: config.tmp + '/manifest.json',
    tarball: config.tmp + '/pack.tgz',
  }
}
export function readAppliedManifest(root) {
  return { root }
}
export function applyMovedPaths(dest, manifest) {
  return (manifest.movedPaths?.length ?? 0) + dest.length
}
export function removeTombstonedPaths(_dest, manifest) {
  return manifest.removedPaths?.length ?? 0
}
`,
  )

  const resolveGreen = await loadPackGreenResolver(validRoot)
  assert.deepEqual(await resolveGreen('example-org/vowen'), {
    ref: 'example-org/vowen-sha',
  })

  const fetchPack = await loadPackFetcher(validRoot)
  assert.deepEqual(
    await fetchPack({
      ref: '0123456789abcdef0123456789abcdef01234567',
      repo: 'example-org/vowen',
      tmp: '/tmp/x',
    }),
    { manifest: '/tmp/x/manifest.json', tarball: '/tmp/x/pack.tgz' },
  )

  const readApplied = await loadPackAppliedManifestReader(validRoot)
  assert.deepEqual(readApplied(validRoot), { root: validRoot })

  const placement = await loadPackPlacement(validRoot)
  assert.equal(
    placement.applyMovedPaths('dest', {
      files: {},
      movedPaths: [{ from: 'a', to: 'b' }],
    }),
    5,
  )
  assert.equal(
    placement.removeTombstonedPaths('dest', {
      files: {},
      removedPaths: ['x', 'y'],
    }),
    2,
  )
})
