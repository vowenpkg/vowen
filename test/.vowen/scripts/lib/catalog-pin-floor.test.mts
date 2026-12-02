import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

interface CatalogHoldMock {
  readonly heldAt: string
  readonly reason: string
  readonly releaseWhen: string
}

const holdsMap = new Map<string, CatalogHoldMock>()
const MOCK_KEY = Symbol.for('vowen.test.catalogPinFloorHolds')
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = holdsMap

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:catalog-pin-floor-holds') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const holds = globalThis[Symbol.for('vowen.test.catalogPinFloorHolds')]
          export function getCatalogHold(name) {
            return holds.get(name)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/lib/catalog-pin-floor.mts',
      ) &&
      specifier === '../constants/catalog-holds.mts'
    ) {
      return { shortCircuit: true, url: 'mock:catalog-pin-floor-holds' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  applyCatalogPinFloor,
  catalogPinnedVersion,
  findVowenPinDowngrades,
  restoreCatalogPinValue,
  revertPinDowngrades,
} = await import('../../../../.vowen/scripts/lib/catalog-pin-floor.mts')

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

describe('lib/catalog-pin-floor', () => {
  describe('catalogPinnedVersion', () => {
    it('extracts concrete versions from bare, quoted, and npm alias specs', () => {
      assert.equal(catalogPinnedVersion('4.1.3'), '4.1.3')
      assert.equal(catalogPinnedVersion(" '4.1.3' "), '4.1.3')
      assert.equal(catalogPinnedVersion('"1.2.3-beta.1"'), '1.2.3-beta.1')
      assert.equal(catalogPinnedVersion('npm:pkg@4.1.3'), '4.1.3')
      assert.equal(catalogPinnedVersion("'npm:@stuie/bin@2.5.0'"), '2.5.0')
    })

    it('returns undefined for non-concrete specs', () => {
      assert.equal(catalogPinnedVersion(''), undefined)
      assert.equal(catalogPinnedVersion('   '), undefined)
      assert.equal(catalogPinnedVersion('catalog:'), undefined)
      assert.equal(catalogPinnedVersion("'false'"), undefined)
      assert.equal(catalogPinnedVersion('false'), undefined)
      assert.equal(catalogPinnedVersion('^4.1.3'), undefined)
      assert.equal(catalogPinnedVersion('npm:@stuie/bin'), undefined)
      assert.equal(catalogPinnedVersion('workspace:*'), undefined)
    })
  })

  describe('findVowenPinDowngrades', () => {
    it('reports only vowen-sourced pins that move down', () => {
      const committed = new Map<string, string>([
        ['@stuie/bin', '2.0.0'],
        ['@abitious/core', "'npm:@abitious/core@3.1.0'"],
        ['@sdxgen/cli', '1.0.0'],
        ['sdxgen', '1.5.0'],
        ['socket', 'catalog:'],
        ['@decmpfs/native', '2.0.0'],
        ['lodash', '4.17.21'],
      ])
      const proposed = new Map<string, string>([
        ['@stuie/bin', '1.9.0'],
        ['@abitious/core', "'npm:@abitious/core@3.0.0'"],
        ['@sdxgen/cli', '1.0.0'],
        ['sdxgen', '1.6.0'],
        ['socket', '1.0.0'],
        ['@decmpfs/native', 'false'],
        ['@node-smol/runtime', '1.0.0'],
        ['lodash', '4.17.20'],
      ])

      assert.deepEqual(findVowenPinDowngrades(committed, proposed), [
        { committed: '2.0.0', name: '@stuie/bin', proposed: '1.9.0' },
        { committed: '3.1.0', name: '@abitious/core', proposed: '3.0.0' },
      ])
    })

    it('allows downgrades at or below a catalog hold and flags ones above it', t => {
      const pkg = '@ultrathink/test-hold'
      holdsMap.set(pkg, {
        heldAt: '2.0.0',
        reason: 'test hold',
        releaseWhen: 'test release',
      })
      t.after(() => holdsMap.delete(pkg))

      const committed = new Map([[pkg, '3.0.0']])
      assert.deepEqual(
        findVowenPinDowngrades(committed, new Map([[pkg, '2.0.0']])),
        [],
      )
      assert.deepEqual(
        findVowenPinDowngrades(committed, new Map([[pkg, '1.8.0']])),
        [],
      )
      assert.deepEqual(
        findVowenPinDowngrades(committed, new Map([[pkg, '2.1.0']])),
        [{ committed: '3.0.0', name: pkg, proposed: '2.1.0' }],
      )
    })
  })

  describe('restoreCatalogPinValue', () => {
    it('preserves npm alias shape and returns bare version otherwise', () => {
      assert.equal(restoreCatalogPinValue('1.0.0', '2.0.0'), '2.0.0')
      assert.equal(restoreCatalogPinValue("'1.0.0'", '2.0.0'), '2.0.0')
      assert.equal(
        restoreCatalogPinValue("'npm:@stuie/bin@1.0.0'", '2.0.0'),
        "'npm:@stuie/bin@2.0.0'",
      )
      assert.equal(
        restoreCatalogPinValue('npm:pkg@1.0.0', '2.0.0'),
        "'npm:pkg@2.0.0'",
      )
    })
  })

  describe('revertPinDowngrades', () => {
    it('restores downgraded pins while skipping missing ones and staying idempotent', () => {
      const yaml = [
        'catalog:',
        "  '@abitious/core': 'npm:@abitious/core@3.0.0'",
        "  '@stuie/bin': 1.9.0",
        "  'lodash': 4.17.21",
        '',
      ].join('\n')

      const downgrades = [
        { committed: '2.0.0', name: '@stuie/bin', proposed: '1.9.0' },
        { committed: '3.1.0', name: '@abitious/core', proposed: '3.0.0' },
        { committed: '4.0.0', name: '@sdxgen/missing', proposed: '3.9.0' },
      ]

      const reverted = revertPinDowngrades(yaml, downgrades)
      assert.equal(
        reverted,
        [
          'catalog:',
          "  '@abitious/core': 'npm:@abitious/core@3.1.0'",
          "  '@stuie/bin': 2.0.0",
          "  'lodash': 4.17.21",
          '',
        ].join('\n'),
      )
      assert.equal(revertPinDowngrades(reverted, downgrades), reverted)
    })
  })

  describe('applyCatalogPinFloor', () => {
    it('returns empty without touching disk when downgrades are empty or already restored', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'catalog-pin-floor-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      const missingFile = path.join(dir, 'missing.yaml')
      assert.deepEqual(applyCatalogPinFloor(missingFile, []), [])

      const file = path.join(dir, 'pnpm-workspace.yaml')
      const original = "catalog:\n  '@stuie/bin': 2.0.0\n"
      writeFileSync(file, original, 'utf8')

      const result = applyCatalogPinFloor(file, [
        { committed: '2.0.0', name: '@stuie/bin', proposed: '2.0.0' },
      ])
      assert.deepEqual(result, [])
      assert.equal(readFileSync(file, 'utf8'), original)
    })

    it('writes restored pins through a read-only mirror lock', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'catalog-pin-floor-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      const file = path.join(dir, 'pnpm-workspace.yaml')
      writeFileSync(
        file,
        "catalog:\n  '@stuie/bin': 1.9.0\n  'socket': 5.0.0\n",
        'utf8',
      )
      chmodSync(file, 0o444)

      const downgrades = [
        { committed: '2.0.0', name: '@stuie/bin', proposed: '1.9.0' },
      ]
      const applied = applyCatalogPinFloor(file, downgrades)
      assert.deepEqual(applied, downgrades)
      assert.notStrictEqual(applied, downgrades)
      assert.equal(
        readFileSync(file, 'utf8'),
        "catalog:\n  '@stuie/bin': 2.0.0\n  'socket': 5.0.0\n",
      )
    })
  })
})
