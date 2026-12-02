import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { render } from '../../../src/vowen/catalog.mts'
import { resolveRepositoryContext } from '../../../src/vowen/context.mts'

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const template = path.join(root, 'template')
const inventory = JSON.parse(
  readFileSync(path.join(root, 'src/vowen/catalog/inventory.json'), 'utf8'),
)
const catalog = JSON.parse(
  readFileSync(path.join(root, 'src/vowen/catalog/manifest.json'), 'utf8'),
)

function files(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const absolute = path.join(directory, name)
    const relative = path.relative(template, absolute).split(path.sep).join('/')
    return statSync(absolute).isDirectory() ? files(absolute) : [relative]
  })
}

function classify(source: string) {
  const hookRoot = 'packages/ai/catalog/hooks/vowen/'
  if (source.startsWith(hookRoot)) {
    const name = source.slice(hookRoot.length).split('/')[0]
    if (inventory.coreSafetyHookCandidates.includes(name)) {
      return {
        category: 'core-safety-hook-candidate',
        delivery: inventory.coreSafetyDelivery,
      }
    }
    if (inventory.developmentOnlyHookPackages.includes(name)) {
      return { category: 'vowen-governance', delivery: 'excluded' }
    }
  }

  const rule = inventory.rules
    .filter(
      entry => source === entry.source || source.startsWith(entry.source + '/'),
    )
    .toSorted((left, right) => right.source.length - left.source.length)[0]
  return rule && { category: rule.category, delivery: rule.delivery }
}

test('template inventory classifies every universal and conditional source file', () => {
  const sources = [
    ...files(path.join(root, 'template/base/universal')),
    ...files(path.join(root, 'template/base/conditional')),
  ]
  const missing = sources.filter(source => !classify(source))
  assert.deepEqual(missing, [])
})

test('unreviewed conditional source directories are never deliverable', () => {
  const conditional = files(path.join(root, 'template/base/conditional'))
  assert.ok(conditional.length > 0)
  for (const source of conditional) {
    const classification = classify(source)
    assert.ok(
      classification?.delivery.startsWith('excluded'),
      `${source} is not explicitly excluded from delivery`,
    )
  }
})

test('core safety candidates are explicit but withheld until independently bundled', () => {
  const assetCatalog = JSON.parse(
    readFileSync(path.join(root, 'packages/ai/catalog/manifest.json'), 'utf8'),
  )
  for (const name of inventory.coreSafetyHookCandidates) {
    const source = `packages/ai/catalog/hooks/vowen/${name}/index.mts`
    assert.ok(
      readFileSync(path.join(root, source), 'utf8').length > 0,
      `Missing core hook source: ${source}`,
    )
    const asset = assetCatalog.assets.find(
      (candidate: { id: string }) => candidate.id === `hook/${name}`,
    )
    assert.ok(asset, `Missing catalog metadata for hook: ${name}`)
    assert.equal(asset.installState, 'disabled')
    assert.match(asset.readiness, /withheld-unbundled/)
    assert.deepEqual(classify(source), {
      category: 'core-safety-hook-candidate',
      delivery: 'excluded-until-independent-bundle',
    })
  }

  for (const name of inventory.developmentOnlyHookPackages) {
    const source = `packages/ai/catalog/hooks/vowen/${name}/index.mts`
    assert.deepEqual(classify(source), {
      category: 'vowen-governance',
      delivery: 'excluded',
    })
  }
})

test('context rendering emits only reviewed canonical assets, not conditional source trees', () => {
  const resolved = resolveRepositoryContext({
    schemaVersion: 2,
    snippets: [],
    contexts: [
      { path: '.', profile: 'javascript', conditions: ['npm'] },
      { path: 'crates/core', profile: 'rust', conditions: ['codeql'] },
      { path: 'packages/native', profile: 'cpp' },
      { path: 'packages/service', profile: 'go' },
    ],
  })
  const rendered = render([], resolved)
  const expected = [
    '.vowen/config.schema.json',
    '.editorconfig',
    'crates/core/rustfmt.toml',
    'crates/core/clippy.toml',
    'packages/native/.clang-format',
    'packages/native/.clang-tidy',
    'packages/service/.golangci.yml',
    '.vowen/context.json',
  ]
  assert.deepEqual([...rendered.files.keys()].toSorted(), expected.toSorted())
  for (const source of files(path.join(root, 'template/base/conditional'))) {
    const target = source.slice('base/conditional/'.length)
    assert.equal(
      rendered.files.has(target),
      false,
      `Unreviewed conditional source was rendered: ${source}`,
    )
  }
})

test('context settings use canonical catalog sources and no divergent template copies', () => {
  assert.deepEqual(inventory.contextAssets.model.precedence, [
    'universal',
    'profile',
    'condition',
  ])
  assert.equal(
    inventory.contextAssets.model.npm.settings,
    'unsupported-no-canonical-asset',
  )
  assert.equal(
    inventory.contextAssets.model.externalMultiRepository,
    'unknown-not-inferred',
  )

  const assets = [
    ...inventory.contextAssets.universal,
    ...Object.values(inventory.contextAssets.profiles).flat(),
  ]
  for (const asset of assets) {
    assert.ok(
      catalog.entries.some(entry =>
        Object.entries(entry.files ?? {}).some(
          ([source, target]) =>
            source === asset.source && target === asset.target,
        ),
      ),
      `No catalog entry owns ${asset.source} -> ${asset.target}`,
    )
  }

  for (const source of [
    'base/universal/.editorconfig',
    'base/universal/.github/actions/vowen/debug/action.yml',
    'base/conditional/cargo/clippy.toml',
    'base/conditional/cargo/rustfmt.toml',
    'base/conditional/cpp/.clang-format',
    'base/conditional/cpp/.clang-tidy',
    'base/conditional/go/.golangci.yml',
  ]) {
    assert.equal(
      files(path.join(root, 'template')).includes(source),
      false,
      `Divergent catalog copy remains: ${source}`,
    )
  }
})
