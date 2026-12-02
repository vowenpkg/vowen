import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { PricingData } from '../../../../.vowen/scripts/estimate-ai-cost.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface PricingCurrentMockState {
  debugs: Array<[string, string]>
  loadPricingImpl: () => PricingData
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  warns: string[]
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-pricing-current-'))

const MOCK_KEY = Symbol.for('vowen.test.pricingDataIsCurrent')
const state: PricingCurrentMockState = {
  debugs: [],
  loadPricingImpl: () => ({
    currency: 'USD',
    schemaVersion: 2,
    services: {},
    unit: 'per_mtok',
  }),
  repoRoot: tmpRoot,
  runMainCalls: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/pricing-data-is-current.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pdc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.pricingDataIsCurrent')].repoRoot`,
      }
    }
    if (url === 'mock:pdc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pricingDataIsCurrent')]
          export function getScriptLogger() {
            return {
              error: msg => s.warns.push(msg),
              fail: msg => s.warns.push(msg),
              info: () => {},
              log: () => {},
              warn: msg => s.warns.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:pdc-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pricingDataIsCurrent')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:pdc-estimate') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pricingDataIsCurrent')]
          export function loadPricing() { return s.loadPricingImpl() }
        `,
      }
    }
    if (url === 'mock:pdc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:pdc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pricingDataIsCurrent')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:pdc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:pdc-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:pdc-debug' }
      }
      if (specifier === '../estimate-ai-cost.mts') {
        return { shortCircuit: true, url: 'mock:pdc-estimate' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pdc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pdc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  FRESHNESS_BY_SERVICE,
  FRESHNESS_DAYS,
  checkDocMarker,
  daysBetween,
  freshnessWindow,
  main,
  parseSnapshotDate,
  staleServices,
} = await import('../../../../.vowen/scripts/check/pricing-data-is-current.mts')

const ROUTING_DOC_PATH = path.join(
  tmpRoot,
  'docs',
  'vowen',
  'agents.md',
  'skill-model-routing.md',
)

function isoDaysAgo(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000)
  return d.toISOString().slice(0, 10)
}

function resetState(t: { after: (fn: () => void) => void }): void {
  const originalArgv = [...process.argv]
  t.after(() => {
    process.argv = originalArgv
    state.debugs = []
    state.warns = []
    rmSync(path.join(tmpRoot, 'docs'), { recursive: true, force: true })
  })
  state.debugs = []
  state.warns = []
}

function makeServiceEntry(snapshot: string) {
  return {
    displayName: 'Test',
    kind: 'per-token',
    models: {},
    pricingSource: 'https://example.com/pricing',
    snapshot,
  }
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('pricing-data-is-current', () => {
  it('computes whole UTC days between dates', () => {
    assert.equal(
      daysBetween(
        new Date('2026-06-01T00:00:00Z'),
        new Date('2026-06-11T00:00:00Z'),
      ),
      10,
    )
    assert.equal(
      daysBetween(
        new Date('2026-06-11T00:00:00Z'),
        new Date('2026-06-11T12:00:00Z'),
      ),
      0,
    )
    assert.equal(
      daysBetween(
        new Date('2026-06-12T00:00:00Z'),
        new Date('2026-06-11T00:00:00Z'),
      ),
      -1,
    )
  })

  it('resolves per-service freshness windows and defaults', () => {
    assert.equal(
      freshnessWindow('fireworks'),
      FRESHNESS_BY_SERVICE['fireworks'],
    )
    assert.equal(
      freshnessWindow('synthetic'),
      FRESHNESS_BY_SERVICE['synthetic'],
    )
    assert.equal(freshnessWindow('anthropic'), FRESHNESS_DAYS)
  })

  it('parses valid routing-doc snapshot markers and rejects missing or invalid dates', () => {
    assert.equal(parseSnapshotDate('no marker here'), undefined)
    assert.equal(
      parseSnapshotDate('<!-- MODEL-PRICING-SNAPSHOT: 2026-13-45 -- bad -->'),
      undefined,
    )
    const parsed = parseSnapshotDate(
      '<!-- MODEL-PRICING-SNAPSHOT: 2026-06-11 -- verified -->',
    )
    assert.ok(parsed instanceof Date)
    assert.equal(parsed.toISOString(), '2026-06-11T00:00:00.000Z')
  })

  it('detects stale services and skips missing or unparseable snapshots', () => {
    const now = new Date('2026-06-20T00:00:00Z')
    assert.deepEqual(staleServices({} as PricingData, now), [])

    const pricing: PricingData = {
      currency: 'USD',
      schemaVersion: 2,
      services: {
        anthropic: makeServiceEntry('2026-06-09'), // 11d > 10d (stale)
        emptySnap: makeServiceEntry(''), // skipped
        fireworks: makeServiceEntry('2026-06-12'), // 8d > 7d (stale via override)
        invalidSnap: makeServiceEntry('2026-99-99'), // skipped
        openai: makeServiceEntry('2026-06-10'), // 10d <= 10d (fresh boundary)
        synthetic: makeServiceEntry('2026-06-13'), // 7d <= 7d (fresh boundary)
      },
      unit: 'per_mtok',
    }

    assert.deepEqual(staleServices(pricing, now), [
      {
        age: 11,
        service: 'anthropic',
        snapshot: '2026-06-09',
        window: FRESHNESS_DAYS,
      },
      {
        age: 8,
        service: 'fireworks',
        snapshot: '2026-06-12',
        window: 7,
      },
    ])
  })

  it('checkDocMarker handles absent doc, unparseable marker, stale marker, and fresh marker', t => {
    resetState(t)

    // Missing file: silent return
    checkDocMarker(false)
    assert.equal(state.warns.length, 0)
    assert.equal(state.debugs.length, 0)

    mkdirSync(path.dirname(ROUTING_DOC_PATH), { recursive: true })

    // Unparseable marker: silent return
    writeFileSync(ROUTING_DOC_PATH, '# Model routing\nno snapshot marker\n')
    checkDocMarker(false)
    assert.equal(state.warns.length, 0)
    assert.equal(state.debugs.length, 0)

    // Stale marker: warns twice
    const staleDate = isoDaysAgo(FRESHNESS_DAYS + 5)
    writeFileSync(
      ROUTING_DOC_PATH,
      `<!-- MODEL-PRICING-SNAPSHOT: ${staleDate} -- stale -->\n`,
    )
    checkDocMarker(false)
    assert.equal(state.warns.length, 2)
    assert.match(state.warns[0]!, /model-pricing snapshot is \d+ days old/)
    assert.match(state.warns[1]!, /Fix: run \/update-pricing/)

    // Fresh marker with quiet=false: logs debugNs
    state.warns = []
    const freshDate = isoDaysAgo(2)
    writeFileSync(
      ROUTING_DOC_PATH,
      `<!-- MODEL-PRICING-SNAPSHOT: ${freshDate} -- fresh -->\n`,
    )
    checkDocMarker(false)
    assert.equal(state.warns.length, 0)
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')
    assert.match(state.debugs[0]![1], /model-pricing snapshot is current/)

    // Fresh marker with quiet=true: silent
    state.debugs = []
    checkDocMarker(true)
    assert.equal(state.debugs.length, 0)
  })

  it('main() falls back to doc marker when loadPricing throws or lacks services', t => {
    resetState(t)

    mkdirSync(path.dirname(ROUTING_DOC_PATH), { recursive: true })
    const freshDate = isoDaysAgo(1)
    writeFileSync(
      ROUTING_DOC_PATH,
      `<!-- MODEL-PRICING-SNAPSHOT: ${freshDate} -- fresh -->\n`,
    )

    state.loadPricingImpl = () => {
      throw new Error('missing pricing')
    }
    process.argv = ['node', 'pricing-data-is-current.mts']
    main()
    assert.equal(state.debugs.length, 1)
    assert.match(state.debugs[0]![1], /model-pricing snapshot is current/)

    state.debugs = []
    state.loadPricingImpl = () => ({}) as PricingData
    process.argv = ['node', 'pricing-data-is-current.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
    assert.equal(state.warns.length, 0)
  })

  it('main() reports stale services, emits debugNs when current, and wires runMain', t => {
    resetState(t)

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    // Stale service path
    const staleDate = isoDaysAgo(FRESHNESS_DAYS + 3)
    state.loadPricingImpl = () => ({
      currency: 'USD',
      schemaVersion: 2,
      services: {
        anthropic: makeServiceEntry(staleDate),
      },
      unit: 'per_mtok',
    })
    process.argv = ['node', 'pricing-data-is-current.mts']
    state.runMainCalls[0]!.fn()
    assert.equal(state.warns.length, 2)
    assert.match(state.warns[0]!, /anthropic pricing snapshot is \d+ days old/)
    assert.match(state.warns[1]!, /Fix: run \/update-pricing/)

    // Current services (non-quiet)
    state.warns = []
    const freshDate = isoDaysAgo(1)
    state.loadPricingImpl = () => ({
      currency: 'USD',
      schemaVersion: 2,
      services: {
        anthropic: makeServiceEntry(freshDate),
      },
      unit: 'per_mtok',
    })
    main()
    assert.equal(state.warns.length, 0)
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')
    assert.match(
      state.debugs[0]![1],
      /all 1 service pricing snapshots are current/,
    )

    // Current services (quiet)
    state.debugs = []
    process.argv = ['node', 'pricing-data-is-current.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
  })
})
