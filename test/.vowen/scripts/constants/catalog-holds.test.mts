import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'

import type * as catalogHoldsModule from '../../../../.vowen/scripts/constants/catalog-holds.mts'

type CatalogHoldsModule = typeof catalogHoldsModule

let tmpDir: string | undefined
let hook: ReturnType<typeof registerHooks> | undefined
let mod: CatalogHoldsModule

before(async () => {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), 'catalog-holds-test-'))
  const yamlPath = path.join(tmpDir, 'pnpm-workspace.vowen.yaml')
  writeFileSync(
    yamlPath,
    [
      'catalogHolds:',
      "  'example-pkg':",
      "    heldAt: '1.2.3'",
      "    reason: 'Broken 1.2.4'",
      "    releaseWhen: 'Fixed in 1.2.5'",
      '',
    ].join('\n'),
  )

  hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url.endsWith('/.vowen/scripts/paths.mts')) {
        return {
          ...resolved,
          url: `${resolved.url}?mock=catalog-holds-test`,
        }
      }
      return resolved
    },
    load(url, context, nextLoad) {
      if (url.endsWith('/.vowen/scripts/paths.mts?mock=catalog-holds-test')) {
        return {
          format: 'module',
          shortCircuit: true,
          source: `export const VOWEN_CATALOG_YAML = ${JSON.stringify(yamlPath)};`,
        }
      }
      return nextLoad(url, context)
    },
  })

  mod = await import('../../../../.vowen/scripts/constants/catalog-holds.mts')
})

after(() => {
  hook?.deregister()
  if (tmpDir) {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('CATALOG_HOLDS_BLOCK_KEY matches catalogHolds', () => {
  assert.equal(mod.CATALOG_HOLDS_BLOCK_KEY, 'catalogHolds')
})

test('parseCatalogHolds returns an empty map when catalogHolds is missing or non-object', () => {
  assert.deepEqual([...mod.parseCatalogHolds('')], [])
  assert.deepEqual([...mod.parseCatalogHolds('catalog:\n  foo: 1.0.0\n')], [])
  assert.deepEqual([...mod.parseCatalogHolds('catalogHolds: null\n')], [])
  assert.deepEqual([...mod.parseCatalogHolds('catalogHolds: "invalid"\n')], [])
})

test('parseCatalogHolds skips malformed entries and preserves valid holds', () => {
  const yaml = `
catalogHolds:
  not-an-object: "1.0.0"
  null-entry: null
  missing-held-at:
    reason: Broken release
    releaseWhen: Fixed upstream
  missing-reason:
    heldAt: 1.0.0
    releaseWhen: Fixed upstream
  missing-release-when:
    heldAt: 1.0.0
    reason: Broken release
  non-string-fields:
    heldAt: 100
    reason: Broken release
    releaseWhen: Fixed upstream
  valid-pkg:
    heldAt: 2.3.4
    reason: Regression in 2.3.5
    releaseWhen: Upstream publishes 2.3.6 with fix
  '@scope/another-pkg':
    heldAt: 0.9.0
    reason: Untrusted tarball
    releaseWhen: Provenance restored
`

  const holds = mod.parseCatalogHolds(yaml)
  assert.equal(holds.size, 2)
  assert.deepEqual(holds.get('valid-pkg'), {
    heldAt: '2.3.4',
    reason: 'Regression in 2.3.5',
    releaseWhen: 'Upstream publishes 2.3.6 with fix',
  })
  assert.deepEqual(holds.get('@scope/another-pkg'), {
    heldAt: '0.9.0',
    reason: 'Untrusted tarball',
    releaseWhen: 'Provenance restored',
  })
  assert.equal(holds.has('missing-held-at'), false)
  assert.equal(holds.has('missing-reason'), false)
  assert.equal(holds.has('missing-release-when'), false)
  assert.equal(holds.has('non-string-fields'), false)
})

test('getCatalogHolds and getCatalogHold read and cache VOWEN_CATALOG_YAML', () => {
  const first = mod.getCatalogHolds()
  const second = mod.getCatalogHolds()
  assert.ok(first instanceof Map)
  assert.equal(first, second)
  assert.deepEqual(mod.getCatalogHold('example-pkg'), {
    heldAt: '1.2.3',
    reason: 'Broken 1.2.4',
    releaseWhen: 'Fixed in 1.2.5',
  })
  assert.equal(
    mod.getCatalogHold('definitely-not-a-held-package-name-xyz'),
    undefined,
  )
})
