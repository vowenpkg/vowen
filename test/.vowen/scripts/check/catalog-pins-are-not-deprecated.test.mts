import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { NPM_REGISTRY_URL } from '../../../../.vowen/scripts/constants/npm-registry.mts'
import type { RawNpmVersionDocument } from '../../../../.vowen/scripts/check/catalog-pins-are-not-deprecated.mts'

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/catalog-pins-are-not-deprecated.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href

interface LogEntry {
  level: 'fail' | 'log' | 'warn'
  message: string
}

interface HttpRequestCall {
  options: unknown
  url: string
}

interface MockState {
  httpCalls: HttpRequestCall[]
  httpHandler: (
    url: string,
    options?: unknown,
  ) => Promise<RawNpmVersionDocument | undefined>
  logs: LogEntry[]
  pnpmWorkspaceYaml: string
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  syncPaths?: (
    repoRoot: string,
    pnpmWorkspaceYaml: string,
    vowenCatalogYaml: string,
  ) => void
  vowenCatalogYaml: string
}

const MOCK_KEY = Symbol.for('vowen.test.catalogPinsNotDeprecatedMocks')
const mockState: MockState = {
  httpCalls: [],
  httpHandler: async () => ({}),
  logs: [],
  pnpmWorkspaceYaml: path.join(os.tmpdir(), 'missing-pnpm-workspace.yaml'),
  repoRoot: os.tmpdir(),
  runMainCalls: [],
  vowenCatalogYaml: path.join(os.tmpdir(), 'missing-vowen-catalog.yaml'),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:catalog-pins-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.catalogPinsNotDeprecatedMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          export let PNPM_WORKSPACE_YAML = globalThis[key].pnpmWorkspaceYaml
          export let VOWEN_CATALOG_YAML = globalThis[key].vowenCatalogYaml
          globalThis[key].syncPaths = (repoRoot, pnpmYaml, vowenYaml) => {
            REPO_ROOT = repoRoot
            PNPM_WORKSPACE_YAML = pnpmYaml
            VOWEN_CATALOG_YAML = vowenYaml
          }
        `,
      }
    }
    if (url === 'mock:catalog-pins-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.catalogPinsNotDeprecatedMocks')
          export async function httpJson(url, options) {
            globalThis[key].httpCalls.push({ url, options })
            return await globalThis[key].httpHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:catalog-pins-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.catalogPinsNotDeprecatedMocks')
          const emit = (level, message) => {
            globalThis[key].logs.push({ level, message })
          }
          export function getScriptLogger() {
            return {
              fail: message => emit('fail', message),
              log: message => emit('log', message),
              warn: message => emit('warn', message),
            }
          }
        `,
      }
    }
    if (url === 'mock:catalog-pins-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:catalog-pins-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.catalogPinsNotDeprecatedMocks')
          export function runMain(fn, meta) {
            globalThis[key].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:catalog-pins-paths' }
      }
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: 'mock:catalog-pins-http' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:catalog-pins-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:catalog-pins-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:catalog-pins-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  collectCatalogPins,
  fetchNpmVersionDocument,
  judgeCatalogPinDeprecation,
  main,
  probeCatalogPins,
  resolveCatalogPin,
} =
  await import('../../../../.vowen/scripts/check/catalog-pins-are-not-deprecated.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupMainEnv(
  t: { after: (fn: () => void) => void },
  options: {
    argv?: string[]
    httpHandler?: MockState['httpHandler']
    pnpmWorkspaceContent?: string
    vowenCatalogContent?: string
  } = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-pins-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const pnpmYaml = path.join(dir, 'pnpm-workspace.yaml')
  const vowenYaml = path.join(dir, '.config', 'pnpm-workspace.vowen.yaml')
  if (options.pnpmWorkspaceContent !== undefined) {
    writeFileSync(pnpmYaml, options.pnpmWorkspaceContent, 'utf8')
  }
  if (options.vowenCatalogContent !== undefined) {
    mkdirSync(path.dirname(vowenYaml), { recursive: true })
    writeFileSync(vowenYaml, options.vowenCatalogContent, 'utf8')
  }

  const prevRoot = mockState.repoRoot
  const prevPnpm = mockState.pnpmWorkspaceYaml
  const prevVowen = mockState.vowenCatalogYaml
  const prevHttp = mockState.httpHandler
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  mockState.repoRoot = dir
  mockState.pnpmWorkspaceYaml = pnpmYaml
  mockState.vowenCatalogYaml = vowenYaml
  mockState.syncPaths?.(dir, pnpmYaml, vowenYaml)
  mockState.httpHandler = options.httpHandler ?? (async () => ({}))
  mockState.httpCalls.length = 0
  mockState.logs.length = 0
  process.argv = ['node', TARGET_SCRIPT_PATH, ...(options.argv ?? [])]
  process.exitCode = undefined

  t.after(() => {
    mockState.repoRoot = prevRoot
    mockState.pnpmWorkspaceYaml = prevPnpm
    mockState.vowenCatalogYaml = prevVowen
    mockState.syncPaths?.(prevRoot, prevPnpm, prevVowen)
    mockState.httpHandler = prevHttp
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })

  return dir
}

describe('catalog-pins-are-not-deprecated', () => {
  it('registers entrypoint with runMain when invoked as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
  })

  it('resolveCatalogPin resolves bare exact pins and npm: aliases and skips non-exact specs', () => {
    assert.deepEqual(
      resolveCatalogPin('lodash', '4.17.21', 'pnpm-workspace.yaml'),
      {
        catalogName: 'lodash',
        name: 'lodash',
        source: 'pnpm-workspace.yaml',
        version: '4.17.21',
      },
    )

    assert.equal(
      resolveCatalogPin('pkg', 'workspace:*', 'pnpm-workspace.yaml'),
      undefined,
    )
    assert.equal(
      resolveCatalogPin('pkg', '^1.2.3', 'pnpm-workspace.yaml'),
      undefined,
    )
    assert.equal(
      resolveCatalogPin('pkg', 'npm:foo', 'pnpm-workspace.yaml'),
      undefined,
    )
    assert.equal(
      resolveCatalogPin('pkg', 'npm:@scope/foo', 'pnpm-workspace.yaml'),
      undefined,
    )
    assert.equal(
      resolveCatalogPin('pkg', 'npm:foo@^1.0.0', 'pnpm-workspace.yaml'),
      undefined,
    )

    assert.deepEqual(
      resolveCatalogPin(
        'alias-pkg',
        'npm:@scope/real-pkg@1.2.3',
        'pnpm-workspace.yaml',
      ),
      {
        catalogName: 'alias-pkg',
        name: '@scope/real-pkg',
        source: 'pnpm-workspace.yaml',
        version: '1.2.3',
      },
    )
  })

  it('collectCatalogPins deduplicates across files and skips missing or unreadable paths', t => {
    const dir = setupMainEnv(t)
    const fileA = path.join(dir, 'pnpm-workspace.yaml')
    const fileB = path.join(dir, '.config', 'pnpm-workspace.vowen.yaml')
    const unreadableDir = path.join(dir, 'unreadable-dir')
    mkdirSync(path.dirname(fileB), { recursive: true })
    mkdirSync(unreadableDir, { recursive: true })

    writeFileSync(
      fileA,
      [
        'catalog:',
        '  lodash: 4.17.21',
        '  local: workspace:*',
        '  alias-nock: npm:nock@14.0.17',
      ].join('\n'),
      'utf8',
    )
    writeFileSync(
      fileB,
      ['catalog:', '  lodash: 4.17.21', '  chalk: 5.3.0'].join('\n'),
      'utf8',
    )

    const pins = collectCatalogPins([
      path.join(dir, 'missing.yaml'),
      unreadableDir,
      fileA,
      fileB,
    ])

    assert.deepEqual(pins, [
      {
        catalogName: 'lodash',
        name: 'lodash',
        source: 'pnpm-workspace.yaml',
        version: '4.17.21',
      },
      {
        catalogName: 'alias-nock',
        name: 'nock',
        source: 'pnpm-workspace.yaml',
        version: '14.0.17',
      },
      {
        catalogName: 'chalk',
        name: 'chalk',
        source: path.join('.config', 'pnpm-workspace.vowen.yaml'),
        version: '5.3.0',
      },
    ])
  })

  it('judgeCatalogPinDeprecation classifies absent, deprecated, and clean documents', () => {
    const pin = {
      catalogName: 'nock',
      name: 'nock',
      source: 'pnpm-workspace.yaml',
      version: '15.0.0',
    }

    assert.deepEqual(judgeCatalogPinDeprecation(pin, undefined), {
      pin,
      reason: 'the registry returned no document for this version',
      verdict: 'unverified',
    })

    const deprecated = judgeCatalogPinDeprecation(pin, {
      deprecated: 'released accidentally and is unstable',
    })
    assert.equal(deprecated.verdict, 'deprecated')
    assert.match(deprecated.deprecation ?? '', /released accidentally/)

    assert.deepEqual(judgeCatalogPinDeprecation(pin, { deprecated: '   ' }), {
      pin,
      verdict: 'clean',
    })
    assert.deepEqual(judgeCatalogPinDeprecation(pin, { deprecated: false }), {
      pin,
      verdict: 'clean',
    })
    assert.deepEqual(judgeCatalogPinDeprecation(pin, {}), {
      pin,
      verdict: 'clean',
    })
  })

  it('fetchNpmVersionDocument encodes scoped packages and fails open on errors', async t => {
    setupMainEnv(t, {
      httpHandler: async () => ({ deprecated: 'use v2' }),
    })

    const doc = await fetchNpmVersionDocument('@scope/pkg', '1.0.0+build')
    assert.deepEqual(doc, { deprecated: 'use v2' })
    assert.equal(mockState.httpCalls.length, 1)
    assert.equal(
      mockState.httpCalls[0]!.url,
      `${NPM_REGISTRY_URL}/@scope%2Fpkg/1.0.0%2Bbuild`,
    )

    setupMainEnv(t, {
      httpHandler: async () => {
        throw new Error('offline')
      },
    })
    const failed = await fetchNpmVersionDocument('lodash', '4.17.21')
    assert.equal(failed, undefined)
  })

  it('probeCatalogPins probes with injected or default fetchDocument', async t => {
    const pins = [
      {
        catalogName: 'a',
        name: 'a',
        source: 'pnpm-workspace.yaml',
        version: '1.0.0',
      },
      {
        catalogName: 'b',
        name: 'b',
        source: 'pnpm-workspace.yaml',
        version: '2.0.0',
      },
      {
        catalogName: 'c',
        name: 'c',
        source: 'pnpm-workspace.yaml',
        version: '3.0.0',
      },
    ]

    const verdicts = await probeCatalogPins(pins, async name => {
      if (name === 'a') {
        return {}
      }
      if (name === 'b') {
        return { deprecated: 'broken' }
      }
      return undefined
    })

    assert.deepEqual(
      verdicts.map(v => v.verdict),
      ['clean', 'deprecated', 'unverified'],
    )

    setupMainEnv(t, {
      httpHandler: async () => ({}),
    })
    const defaultVerdicts = await probeCatalogPins([pins[0]!])
    assert.equal(defaultVerdicts.length, 1)
    assert.equal(defaultVerdicts[0]!.verdict, 'clean')
  })

  it('main handles empty catalogs with and without --quiet', async t => {
    setupMainEnv(t, {
      pnpmWorkspaceContent: 'catalog:\n  local: workspace:*\n',
    })
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message:
          'catalog-pins-are-not-deprecated: no exact catalog pins to check.',
      },
    ])

    setupMainEnv(t, {
      argv: ['--quiet'],
    })
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logs.length, 0)
  })

  it('main warns on unverified pins, exits 0 when none deprecated, and respects --quiet', async t => {
    setupMainEnv(t, {
      httpHandler: async url => {
        if (url.includes('/clean-pkg/')) {
          return {}
        }
        throw new Error('network error')
      },
      pnpmWorkspaceContent: [
        'catalog:',
        '  clean-pkg: 1.0.0',
        '  offline-pkg: 2.0.0',
      ].join('\n'),
    })

    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logs.filter(l => l.level === 'warn').length, 2)
    assert.equal(mockState.logs.filter(l => l.level === 'log').length, 1)
    assert.match(
      mockState.logs.find(l => l.level === 'log')!.message,
      /1 pin\(s\) confirmed live on the registry/,
    )

    setupMainEnv(t, {
      argv: ['--quiet'],
      httpHandler: async () => ({}),
      pnpmWorkspaceContent: 'catalog:\n  clean-pkg: 1.0.0\n',
    })

    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logs.length, 0)
  })

  it('main fails with exit code 1 when any catalog pin is deprecated', async t => {
    setupMainEnv(t, {
      httpHandler: async url => {
        if (url.includes('/nock/')) {
          return { deprecated: 'released accidentally and is unstable' }
        }
        return {}
      },
      pnpmWorkspaceContent: [
        'catalog:',
        '  nock-alias: npm:nock@15.0.0',
        '  clean-pkg: 1.0.0',
      ].join('\n'),
    })

    await main()
    assert.equal(process.exitCode, 1)
    const fails = mockState.logs.filter(l => l.level === 'fail')
    assert.equal(fails.length, 3)
    assert.match(
      fails[0]!.message,
      /1 catalog pin\(s\) resolve to a DEPRECATED/,
    )
    assert.match(fails[1]!.message, /nock-alias → nock@15\.0\.0/)
    assert.match(fails[2]!.message, /Fix:/)
  })
})
