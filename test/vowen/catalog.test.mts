import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addContextFiles,
  mapAgentAssets,
  mapCatalog,
} from '../../src/vowen/catalog.mts'

test('catalog mapping handles absent files and optional status filters', () => {
  const manifest = {
    schemaVersion: 1,
    entries: [
      { id: 'active', status: 'active' },
      { id: 'archived', status: 'archived', files: {} },
    ],
  }
  const lifecycle = {
    entries: {
      active: { description: 'Active asset' },
      archived: { description: 'Archived asset' },
    },
  }
  const all = mapCatalog(manifest, lifecycle)
  assert.deepEqual(
    all.map(({ id, files }) => [id, files]),
    [
      ['active', {}],
      ['archived', {}],
    ],
  )
  assert.deepEqual(
    mapCatalog(manifest, lifecycle, { status: 'archived' }).map(({ id }) => id),
    ['archived'],
  )
})

test('agent asset mapping handles missing file lists and unresolved dependencies', () => {
  const assets = mapAgentAssets({
    schemaVersion: 1,
    assets: [
      {
        id: 'root',
        source: 'root/SKILL.md',
        files: ['root/reference.md'],
        dependencies: ['child', 'missing'],
      },
      {
        id: 'child',
        source: 'child/SKILL.md',
        files: ['child/reference.md'],
        dependencies: ['root'],
      },
      { id: 'bare', source: 'bare/SKILL.md' },
    ],
  })
  assert.deepEqual(assets.find(({ id }) => id === 'root').supportFiles, [
    'packages/ai/catalog/child/reference.md',
    'packages/ai/catalog/root/reference.md',
  ])
  assert.deepEqual(assets.find(({ id }) => id === 'bare').supportFiles, [])
})

test('repository context with no selected files records no source hashes', () => {
  const files = new Map()
  const sources = {}
  addContextFiles(files, sources, { contexts: [] }, () => ({
    contextAssets: { universal: [], profiles: {} },
  }))
  assert.deepEqual([...files], [])
  assert.deepEqual(sources, {})
})
