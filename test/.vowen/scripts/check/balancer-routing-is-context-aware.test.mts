import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface ModelEntry {
  id: string
  note: string
}

interface BalancerMockState {
  catalog: Record<string, { defaultId: string; models: ModelEntry[] }>
  contextWindowFor: (modelId: string) => number | undefined
  errors: string[]
  infos: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const BALANCER_PROXY_RELATIVE_PATH = '.vowen/scripts/ai/balancer/proxy.mts'
const MOCK_KEY = Symbol.for('vowen.test.balancerRoutingIsContextAwareMocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-balancer-check-'))

const VALID_PROXY_SOURCE = `
import {
  estimateBodyTokens,
  isCompactionRequest,
  orderLadderByContext,
} from './context-budget.mts'
import { warnOnTrainingRung } from './training-warning.mts'

export function route(req, ladder) {
  const tokens = estimateBodyTokens(req)
  const compact = isCompactionRequest(req)
  const ordered = orderLadderByContext(ladder, tokens, compact)
  warnOnTrainingRung(ordered[0])
  return ordered
}
`

const DEFAULT_CATALOG: Record<
  string,
  { defaultId: string; models: ModelEntry[] }
> = {
  'fireworks-ai': {
    defaultId: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    models: [
      {
        id: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
        note: 'default',
      },
      {
        id: 'fireworks-ai/accounts/fireworks/models/gpt-oss-120b',
        note: 'bulk',
      },
      {
        id: 'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
        note: 'vision',
      },
      {
        id: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-pro',
        note: 'pro',
      },
    ],
  },
  openai: {
    defaultId: 'gpt-6-luna',
    models: [{ id: 'gpt-6-luna', note: 'default' }],
  },
}

const BACKLOG_IDS = new Set([
  'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
  'fireworks-ai/accounts/fireworks/models/gpt-oss-120b',
  'fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
])

const mockState: BalancerMockState = {
  catalog: DEFAULT_CATALOG,
  contextWindowFor: id =>
    BACKLOG_IDS.has(id) || id === 'custom/unlisted-model' ? undefined : 128_000,
  errors: [],
  infos: [],
  isMain: true,
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:balancer-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerRoutingIsContextAwareMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:balancer-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerRoutingIsContextAwareMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:balancer-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerRoutingIsContextAwareMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.infos.push(msg),
              log: msg => state.infos.push(msg),
              warn: msg => state.errors.push(msg),
              error: msg => state.errors.push(msg),
              fail: msg => state.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:balancer-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerRoutingIsContextAwareMocks')]
          export const BALANCER_PROXY_RELATIVE_PATH = ${JSON.stringify(BALANCER_PROXY_RELATIVE_PATH)}
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:balancer-model-catalog') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerRoutingIsContextAwareMocks')]
          export const MODEL_CATALOG = new Proxy({}, {
            ownKeys() { return Reflect.ownKeys(state.catalog) },
            getOwnPropertyDescriptor(_t, prop) {
              return Reflect.getOwnPropertyDescriptor(state.catalog, prop)
            },
            get(_t, prop) { return state.catalog[prop] },
          })
        `,
      }
    }
    if (url === 'mock:balancer-context-budget') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerRoutingIsContextAwareMocks')]
          export function contextWindowFor(id) {
            return state.contextWindowFor(id)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/balancer-routing-is-context-aware.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:balancer-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:balancer-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:balancer-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:balancer-paths' }
      }
      if (specifier === '../ai/model-catalog.mts') {
        return { shortCircuit: true, url: 'mock:balancer-model-catalog' }
      }
      if (specifier === '../ai/balancer/context-budget.mts') {
        return { shortCircuit: true, url: 'mock:balancer-context-budget' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  MODELS_MISSING_CONTEXT_WINDOW,
  balancerRoutingIsContextAware,
  checkCatalogWindows,
  main,
  readProxySource,
} =
  await import('../../../../.vowen/scripts/check/balancer-routing-is-context-aware.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.catalog = DEFAULT_CATALOG
  mockState.contextWindowFor = id =>
    BACKLOG_IDS.has(id) || id === 'custom/unlisted-model' ? undefined : 128_000
  mockState.errors = []
  mockState.infos = []
  rmSync(path.join(tempRoot, '.vowen'), { recursive: true, force: true })
  rmSync(path.join(tempRoot, 'template'), { recursive: true, force: true })
}

function writeMirroredProxy(source: string): void {
  const filePath = path.join(
    tempRoot,
    ...BALANCER_PROXY_RELATIVE_PATH.split('/'),
  )
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, source, 'utf8')
}

function writeTemplatedProxy(source: string): void {
  const filePath = path.join(
    tempRoot,
    'template',
    'base',
    'universal',
    ...BALANCER_PROXY_RELATIVE_PATH.split('/'),
  )
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, source, 'utf8')
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /context capacity/)
  assert.match(entry.meta.help, /--quiet/)

  writeMirroredProxy(VALID_PROXY_SOURCE)
  const exitCode = await entry.fn()
  assert.equal(exitCode, 0)
})

test('readProxySource prefers mirrored proxy, falls back to template, and returns undefined when absent', () => {
  resetMocks()
  assert.equal(readProxySource(), undefined)

  writeTemplatedProxy('// templated')
  assert.equal(readProxySource(), '// templated')

  writeMirroredProxy('// mirrored')
  assert.equal(readProxySource(), '// mirrored')
})

test('checkCatalogWindows passes with backlog, fails on unlisted missing window, and fails on stale backlog entry', () => {
  resetMocks()
  assert.equal(MODELS_MISSING_CONTEXT_WINDOW.size, 3)

  const ok = checkCatalogWindows()
  assert.equal(ok.passed, true)
  assert.match(
    ok.message,
    /2\/5 catalog models sized, 3 in the shrink-only backlog/,
  )

  mockState.catalog = {
    ...DEFAULT_CATALOG,
    custom: {
      defaultId: 'custom/unlisted-model',
      models: [{ id: 'custom/unlisted-model', note: 'missing window' }],
    },
  }
  const unlisted = checkCatalogWindows()
  assert.equal(unlisted.passed, false)
  assert.equal(
    unlisted.name,
    'every catalog model has a recorded context window',
  )
  assert.match(unlisted.message, /custom\/unlisted-model/)

  mockState.catalog = DEFAULT_CATALOG
  mockState.contextWindowFor = () => 200_000
  const stale = checkCatalogWindows()
  assert.equal(stale.passed, false)
  assert.equal(stale.name, 'the missing-window backlog holds no stale entries')
  assert.match(stale.message, /still listed as missing/)
})

test('balancerRoutingIsContextAware reports missing proxy, missing imports/calls, and full pass', () => {
  resetMocks()
  const missingProxy = balancerRoutingIsContextAware()
  assert.equal(missingProxy.passed, false)
  assert.equal(missingProxy.results.length, 2)
  assert.equal(missingProxy.results[1]!.name, 'the balancer proxy is readable')
  assert.equal(missingProxy.results[1]!.passed, false)

  writeTemplatedProxy(`
    import { orderLadderByContext } from './context-budget.mts'
    export const x = orderLadderByContext
  `)
  const unwired = balancerRoutingIsContextAware()
  assert.equal(unwired.passed, false)
  assert.equal(
    unwired.results.find(r => r.name === 'proxy.mts wires estimateBodyTokens')
      ?.passed,
    false,
  )
  assert.equal(
    unwired.results.find(
      r => r.name === 'proxy.mts calls orderLadderByContext()',
    )?.passed,
    false,
  )

  writeMirroredProxy(VALID_PROXY_SOURCE)
  const fullPass = balancerRoutingIsContextAware()
  assert.equal(fullPass.passed, true)
  assert.equal(
    fullPass.results.every(r => r.passed),
    true,
  )
})

test('main handles verbose and --quiet modes for both passing and failing checks', async () => {
  const origArgv = process.argv
  try {
    resetMocks()
    writeMirroredProxy(VALID_PROXY_SOURCE)
    process.argv = ['node', 'balancer-routing-is-context-aware.mts']
    assert.equal(await main(), 0)
    assert.ok(mockState.infos.some(line => line.includes('✓')))
    assert.ok(
      mockState.infos.some(line =>
        line.includes('balancer-routing-is-context-aware: all checks passed'),
      ),
    )

    resetMocks()
    writeMirroredProxy(VALID_PROXY_SOURCE)
    process.argv = ['node', 'balancer-routing-is-context-aware.mts', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(mockState.infos.length, 0)
    assert.equal(mockState.errors.length, 0)

    resetMocks()
    process.argv = ['node', 'balancer-routing-is-context-aware.mts']
    assert.equal(await main(), 1)
    assert.ok(mockState.infos.some(line => line.includes('✗')))
    assert.equal(mockState.errors.length, 0)

    resetMocks()
    process.argv = ['node', 'balancer-routing-is-context-aware.mts', '--quiet']
    assert.equal(await main(), 1)
    assert.equal(mockState.infos.length, 0)
    assert.equal(mockState.errors.length, 1)
    assert.match(
      mockState.errors[0]!,
      /balancer-routing-is-context-aware: 1 check\(s\) failed/,
    )
  } finally {
    process.argv = origArgv
  }
})
