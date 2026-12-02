import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { collectTrackedFiles as realCollectTrackedFiles } from '../../../../.vowen/scripts/fs/tracked-globs.mts'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/endpoints-are-outside-china-jurisdiction.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const PATHS_URL = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href
const TRACKED_GLOBS_URL = new URL(
  '../../../../.vowen/scripts/fs/tracked-globs.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-endpoints-suite-'))

interface LogEvent {
  kind: 'fail' | 'group' | 'groupEnd' | 'substep'
  message?: string | undefined
}

interface MockState {
  events: LogEvent[]
  realCollectTrackedFiles: typeof realCollectTrackedFiles
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  trackedOverride: string[] | null
}

const MOCK_KEY = Symbol.for('vowen.test.endpointsMocks')
const mockState: MockState = {
  events: [],
  realCollectTrackedFiles,
  repoRoot: tmpRoot,
  runMainCalls: [],
  trackedOverride: null,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?endpoints-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.endpointsMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === `${TRACKED_GLOBS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.endpointsMocks')]
          export async function collectTrackedFiles(patterns, config) {
            if (state.trackedOverride !== null) {
              return state.trackedOverride
            }
            return await state.realCollectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.endpointsMocks')]
          const logger = {
            fail: message => state.events.push({ kind: 'fail', message }),
            group: message => state.events.push({ kind: 'group', message }),
            groupEnd: () => state.events.push({ kind: 'groupEnd' }),
            substep: message => state.events.push({ kind: 'substep', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.endpointsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === TRACKED_GLOBS_URL ||
        resolved.url === SCRIPT_OUTPUT_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  CHINA_ENDPOINT_HOSTS,
  lineOf,
  main,
  scanEndpoints,
  scanRepositoryEndpoints,
} =
  await import('../../../../.vowen/scripts/check/endpoints-are-outside-china-jurisdiction.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

describe('endpoints-are-outside-china-jurisdiction', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode
  const originalDebug = process.env['SOCKET_DEBUG']

  afterEach(() => {
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    if (originalDebug === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = originalDebug
    }
    mockState.events.length = 0
    mockState.trackedOverride = null
  })

  it('computes 1-based line numbers via lineOf', () => {
    assert.equal(lineOf('first\nsecond\nthird', 0), 1)
    assert.equal(lineOf('first\nsecond\nthird', 6), 2)
    assert.equal(lineOf('first\nsecond\nthird', 13), 3)
    assert.equal(lineOf('first\nsecond', 999), 2)
  })

  it('matches bounded banned hosts while ignoring prose, lookalikes, and US hosts', () => {
    assert.ok(CHINA_ENDPOINT_HOSTS.includes('api.deepseek.com'))

    const sample = [
      '// DeepSeek weights served on Fireworks (api.fireworks.ai) are fine.',
      'const ignoredPrefix = "https://not-api.deepseek.com/v1"',
      'const ignoredSuffix = "https://api.deepseek.com.deny.test/v1"',
      'const hitOne = "https://api.deepseek.com/v1/chat"',
      'const hitTwo = "wss://kimi.com:443/stream"',
    ].join('\n')

    const findings = scanEndpoints(sample, 'scripts/ai.mts')
    assert.deepEqual(findings, [
      { file: 'scripts/ai.mts', host: 'kimi.com', line: 5 },
      { file: 'scripts/ai.mts', host: 'api.deepseek.com', line: 4 },
    ])

    const custom = scanEndpoints('host=example.cn', 'a.mts', ['example.cn'])
    assert.deepEqual(custom, [{ file: 'a.mts', host: 'example.cn', line: 1 }])
  })

  it('scans repository surfaces and skips unreadable files', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-endpoints-scan-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    mkdirSync(path.join(dir, '.config'), { recursive: true })
    mkdirSync(path.join(dir, 'scripts'), { recursive: true })
    mkdirSync(path.join(dir, 'test'), { recursive: true })
    writeFileSync(
      path.join(dir, '.config', 'providers.json'),
      JSON.stringify({ url: 'https://api.fireworks.ai/inference/v1' }),
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'scripts', 'client.mts'),
      'export const endpoint = "https://open.bigmodel.cn/api/paas/v4"\n',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'test', 'ignored.test.mts'),
      'export const fixture = "https://api.moonshot.cn/v1"\n',
      'utf8',
    )

    const findings = await scanRepositoryEndpoints(dir)
    assert.deepEqual(findings, [
      { file: 'scripts/client.mts', host: 'open.bigmodel.cn', line: 1 },
    ])

    mockState.trackedOverride = [
      '.config/providers.json',
      'scripts/missing.mts',
    ]
    const withMissing = await scanRepositoryEndpoints(dir)
    assert.deepEqual(withMissing, [])
  })

  it('runs main() in quiet, verbose-clean, and failing modes', async t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    mkdirSync(path.join(tmpRoot, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, 'scripts', 'clean.mts'),
      'export const url = "https://api.fireworks.ai"\n',
      'utf8',
    )

    process.env['SOCKET_DEBUG'] = 'vowen:check'
    const debugCalls: unknown[][] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      debugCalls.push(args)
    })

    // Clean, non-quiet -> calls debugNs
    process.argv = ['node', 'endpoints.mts']
    process.exitCode = 0
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(debugCalls.length, 1)
    assert.match(
      String(debugCalls[0]?.[0]),
      /no committed surface points at one/,
    )

    // Clean, --quiet -> suppresses debugNs
    debugCalls.length = 0
    process.argv = ['node', 'endpoints.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(debugCalls.length, 0)

    // Failing -> logs grouped findings and sets exitCode 1
    writeFileSync(
      path.join(tmpRoot, 'scripts', 'bad.mts'),
      'export const url = "https://api.stepfun.com/v1"\n',
      'utf8',
    )
    process.argv = ['node', 'endpoints.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.events[0]?.kind, 'fail')
    assert.equal(mockState.events[1]?.kind, 'group')
    assert.match(
      mockState.events[2]?.message ?? '',
      /scripts\/bad\.mts:1 — api\.stepfun\.com/,
    )
    assert.match(mockState.events[3]?.message ?? '', /Fix: route the model/)
    assert.equal(mockState.events[4]?.kind, 'groupEnd')
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /endpoints-are-outside-china-jurisdiction\.mts/)
  })
})
