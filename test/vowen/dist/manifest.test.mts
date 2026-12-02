import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const distCatalog = path.join(root, 'dist/src/vowen/catalog')
const distManifestPath = path.join(distCatalog, 'manifest.json')

test('standalone distribution contains every catalog manifest source', () => {
  assert.ok(
    existsSync(distManifestPath),
    'standalone catalog manifest is missing; run pnpm build',
  )

  const manifest = JSON.parse(readFileSync(distManifestPath, 'utf8'))
  const prim = manifest.entries.find(entry => entry.id === 'cli/prim')
  assert.ok(prim, 'standalone catalog is missing the Prim CLI entry')

  const requiredPrimSources = [
    'packages/prim/build/bin/prim.mts',
    'packages/prim/build/src/index.mts',
    'packages/prim/build/acorn-wasm.cjs',
    'packages/prim/build/acorn.wasm.base64',
    'packages/prim/build/dependencies.json',
    'packages/prim/build/licenses/diff.LICENSE',
    'packages/prim/build/licenses/optique.LICENSE',
  ]
  for (const source of requiredPrimSources) {
    assert.ok(
      Object.hasOwn(prim.files, source),
      `Prim manifest entry is missing ${source}`,
    )
  }

  const missingSources = manifest.entries.flatMap(entry =>
    Object.keys(entry.files ?? {})
      .filter(
        source =>
          !existsSync(path.join(distCatalog, source)) &&
          !existsSync(path.join(root, 'dist', source)),
      )
      .map(source => `${entry.id}: ${source}`),
  )
  assert.deepEqual(missingSources, [])

  const inventoryPath = path.join(root, 'dist/src/vowen/catalog/inventory.json')
  assert.ok(existsSync(inventoryPath), 'catalog inventory is missing')
  const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'))
  const contextAssets = [
    ...inventory.contextAssets.universal,
    ...Object.values(inventory.contextAssets.profiles).flat(),
  ]
  for (const asset of contextAssets) {
    assert.ok(
      existsSync(path.join(distCatalog, asset.source)) ||
        existsSync(path.join(root, 'dist', asset.source)),
      `context asset source is missing: ${asset.source}`,
    )
  }
})
