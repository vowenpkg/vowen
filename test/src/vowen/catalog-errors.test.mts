import assert from 'node:assert/strict'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

async function fixture(
  t: import('node:test').TestContext,
  distribution = false,
) {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-errors-'))
  const root = distribution ? path.join(temporary, 'dist') : temporary
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'src/vowen'), { recursive: true })
  mkdirSync(path.join(root, 'catalog'), { recursive: true })
  const checkout = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../..',
  )
  for (const name of ['catalog', 'files']) {
    copyFileSync(
      path.join(checkout, 'src/vowen', name + '.mts'),
      path.join(root, 'src/vowen', name + '.mts'),
    )
  }
  mkdirSync(path.join(root, 'packages/pasta'), { recursive: true })
  symlinkSync(
    path.join(checkout, 'packages/pasta/src'),
    path.join(root, 'packages/pasta/src'),
    'dir',
  )
  const writeJson = (relative: string, value: unknown) => {
    const file = path.join(root, relative)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(value))
  }
  writeJson('src/vowen/catalog/manifest.json', { schemaVersion: 1, entries: [] })
  writeJson('src/vowen/catalog/lifecycle.json', { entries: {} })
  writeJson('packages/check/quality/fixtures.json', [])
  const catalog = await import(
    pathToFileURL(path.join(root, 'src/vowen/catalog.mts')).href
  )
  return { root, writeJson, catalog }
}

test('catalog reports missing source roots and config schemas', async t => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'vowen-no-catalog-'))
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  mkdirSync(path.join(temporary, 'src/vowen'), { recursive: true })
  mkdirSync(path.join(temporary, 'catalog'), { recursive: true })
  const checkout = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../..',
  )
  for (const name of ['catalog', 'files']) {
    copyFileSync(
      path.join(checkout, 'src/vowen', name + '.mts'),
      path.join(temporary, 'src/vowen', name + '.mts'),
    )
  }
  mkdirSync(path.join(temporary, 'packages/pasta'), { recursive: true })
  symlinkSync(
    path.join(checkout, 'packages/pasta/src'),
    path.join(temporary, 'packages/pasta/src'),
    'dir',
  )
  await assert.rejects(
    import(pathToFileURL(path.join(temporary, 'src/vowen/catalog.mts')).href),
    /Cannot locate Vowen catalog resources/,
  )

  const f = await fixture(t)
  assert.throws(() => f.catalog.configSchema(), /Missing Vowen config schema/)
})

test('catalog context loading reports missing inventory and asset sources', async t => {
  const f = await fixture(t)
  assert.throws(
    () => f.catalog.render([], { contexts: [] }),
    /Missing catalog inventory/,
  )
  f.writeJson('src/vowen/catalog/inventory.json', {
    contextAssets: {
      universal: [{ target: 'settings.txt', source: 'missing.txt' }],
      profiles: {},
    },
  })
  assert.throws(
    () => f.catalog.render([], { contexts: [] }),
    /Missing context asset source: missing.txt/,
  )
})

test('catalog rejects conflicting context assets and unsupported agent catalogs', async t => {
  const f = await fixture(t)
  writeFileSync(path.join(f.root, 'src/vowen/config.schema.json'), '{}')
  writeFileSync(
    path.join(f.root, 'src/vowen/catalog/asset.txt'),
    'other schema',
  )
  f.writeJson('src/vowen/catalog/inventory.json', {
    contextAssets: {
      universal: [{ target: '.vowen/config.schema.json', source: 'asset.txt' }],
      profiles: {},
    },
  })
  assert.throws(
    () => f.catalog.render([], { contexts: [] }),
    /Conflicting context outputs: \.vowen\/config\.schema\.json/,
  )
  f.writeJson('packages/ai/catalog/manifest.json', {
    schemaVersion: 2,
    assets: [],
  })
  assert.throws(
    () => f.catalog.agentAssets(),
    /Unsupported agent asset catalog version/,
  )
})

test('distribution catalog requires its bundled config schema', async t => {
  const f = await fixture(t, true)
  assert.throws(() => f.catalog.render([]), /Missing Vowen config schema/)
})
