import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { DedupDiagnostics } from '../../../../.vowen/scripts/spend/claude-usage.mts'

interface UsageScanReturn {
  dedup: DedupDiagnostics
  filesScanned: number
}

interface UsageDedupMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errorMessages: string[]
  failMessages: string[]
  logMessages: string[]
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  scanUsage: (startMs: number, endMs: number) => Promise<UsageScanReturn>
}

const MOCK_KEY = Symbol.for('vowen.usage-dedup-key-is-sound.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/usage-dedup-key-is-sound.mts'),
).href
const SHARED_UTILS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/_shared/utils.mts'),
).href
const CLAUDE_USAGE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'spend/claude-usage.mts'),
).href
const RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const mockState: UsageDedupMockState = {
  debugCalls: [],
  errorMessages: [],
  failMessages: [],
  logMessages: [],
  runMainCalls: [],
  scanUsage: async () => ({
    dedup: {
      duplicatesDropped: 0,
      keylessRecords: 0,
      multiRequestMessageIds: 0,
      recordsSeen: 0,
    },
    filesScanned: 0,
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hadDebugNs = Object.hasOwn(globalThis, 'debugNs')
const originalDebugNs = (globalThis as Record<string, unknown>).debugNs
;(globalThis as Record<string, unknown>).debugNs = (
  ns: string,
  ...args: unknown[]
) => {
  mockState.debugCalls.push({ ns, args })
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:dedup-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { getDefaultFormatting, stringifyWithFormatting } from ${JSON.stringify(SHARED_UTILS_URL)}
          const state = globalThis[Symbol.for('vowen.usage-dedup-key-is-sound.test.mocks')]
          export function getDefaultLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              step: msg => state.logMessages.push(msg),
              substep: msg => state.errorMessages.push(msg),
              warn: msg => state.errorMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:dedup-claude-usage') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { dedupKeyIsSound } from ${JSON.stringify(CLAUDE_USAGE_URL)}
          const state = globalThis[Symbol.for('vowen.usage-dedup-key-is-sound.test.mocks')]
          export function scanUsage(startMs, endMs) {
            return state.scanUsage(startMs, endMs)
          }
        `,
      }
    }
    if (url === 'mock:dedup-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:dedup-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { isJsonRequested } from ${JSON.stringify(RUN_URL)}
          const state = globalThis[Symbol.for('vowen.usage-dedup-key-is-sound.test.mocks')]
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
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:dedup-utils' }
      }
      if (specifier === '../spend/claude-usage.mts') {
        return { shortCircuit: true, url: 'mock:dedup-claude-usage' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:dedup-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:dedup-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DEDUP_WINDOW_DAYS,
  MS_PER_DAY,
  flagValue,
  main,
  measureDedupSoundness,
  renderSoundnessReport,
  reportSoundness,
  resolveWindowDays,
} =
  await import('../../../../.vowen/scripts/check/usage-dedup-key-is-sound.mts')

const originalArgv = [...process.argv]

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.errorMessages.length = 0
  mockState.failMessages.length = 0
  mockState.logMessages.length = 0
  mockState.scanUsage = async () => ({
    dedup: {
      duplicatesDropped: 0,
      keylessRecords: 0,
      multiRequestMessageIds: 0,
      recordsSeen: 0,
    },
    filesScanned: 0,
  })
  process.argv = [...originalArgv]
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  if (hadDebugNs) {
    ;(globalThis as Record<string, unknown>).debugNs = originalDebugNs
  } else {
    delete (globalThis as Record<string, unknown>).debugNs
  }
  hooks.deregister()
})

describe('usage-dedup-key-is-sound', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'native')
  })

  it('resolveWindowDays parses positive integers and falls back to DEDUP_WINDOW_DAYS', () => {
    assert.equal(resolveWindowDays(undefined), DEDUP_WINDOW_DAYS)
    assert.equal(resolveWindowDays('0'), DEDUP_WINDOW_DAYS)
    assert.equal(resolveWindowDays('-2'), DEDUP_WINDOW_DAYS)
    assert.equal(resolveWindowDays('abc'), DEDUP_WINDOW_DAYS)
    assert.equal(resolveWindowDays('14'), 14)
  })

  it('flagValue handles space-separated, equals-prefixed, and missing flag values', () => {
    assert.equal(flagValue(['--days', '7'], '--days'), '7')
    assert.equal(flagValue(['--days=10'], '--days'), '10')
    assert.equal(flagValue(['--days'], '--days'), undefined)
    assert.equal(flagValue(['--quiet'], '--days'), undefined)
  })

  it('measureDedupSoundness handles empty scans and populated scans', async () => {
    const calls: Array<{ start: number; end: number }> = []
    mockState.scanUsage = async (start, end) => {
      calls.push({ start, end })
      return {
        dedup: {
          duplicatesDropped: 0,
          keylessRecords: 0,
          multiRequestMessageIds: 0,
          recordsSeen: 0,
        },
        filesScanned: 0,
      }
    }

    const empty = await measureDedupSoundness(5, { nowMs: 1_000_000_000 })
    assert.deepEqual(calls[0], {
      start: 1_000_000_000 - 5 * MS_PER_DAY,
      end: 1_000_000_000,
    })
    assert.equal(empty.skipped, 'no-transcripts')
    assert.equal(empty.duplicateShare, 0)

    mockState.scanUsage = async () => ({
      dedup: {
        duplicatesDropped: 25,
        keylessRecords: 0,
        multiRequestMessageIds: 0,
        recordsSeen: 100,
      },
      filesScanned: 4,
    })
    const populated = await measureDedupSoundness(3)
    assert.equal(populated.skipped, undefined)
    assert.equal(populated.duplicateShare, 0.25)
    assert.equal(populated.filesScanned, 4)
  })

  it('renderSoundnessReport names keyless and multi-request failure directions', () => {
    const both = renderSoundnessReport({
      dedup: {
        duplicatesDropped: 1,
        keylessRecords: 2,
        multiRequestMessageIds: 3,
        recordsSeen: 10,
      },
      duplicateShare: 0.1,
      filesScanned: 2,
      windowDays: 3,
    })
    assert.match(both, /2 record\(s\) with neither message\.id nor requestId/)
    assert.match(both, /OVER-states/)
    assert.match(both, /3 message\.id\(s\) under more than one requestId/)
    assert.match(both, /UNDER-states/)

    const onlyKeyless = renderSoundnessReport({
      dedup: {
        duplicatesDropped: 0,
        keylessRecords: 1,
        multiRequestMessageIds: 0,
        recordsSeen: 5,
      },
      duplicateShare: 0,
      filesScanned: 1,
      windowDays: 1,
    })
    assert.match(onlyKeyless, /OVER-states/)
    assert.doesNotMatch(onlyKeyless, /UNDER-states/)
  })

  it('reportSoundness emits JSON, skipped notice, failure report, and sound debug log', t => {
    const writes: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string) => {
      writes.push(chunk)
      return true
    })

    const skippedResult = {
      dedup: {
        duplicatesDropped: 0,
        keylessRecords: 0,
        multiRequestMessageIds: 0,
        recordsSeen: 0,
      },
      duplicateShare: 0,
      filesScanned: 0,
      skipped: 'no-transcripts' as const,
      windowDays: 3,
    }

    reportSoundness(skippedResult, { json: true })
    assert.equal(writes.length, 1)
    assert.equal(JSON.parse(writes[0]!).skipped, 'no-transcripts')

    reportSoundness(skippedResult)
    assert.match(mockState.logMessages[0] ?? '', /SKIPPED: no local session/)

    reportSoundness({
      dedup: {
        duplicatesDropped: 0,
        keylessRecords: 1,
        multiRequestMessageIds: 0,
        recordsSeen: 10,
      },
      duplicateShare: 0,
      filesScanned: 1,
      windowDays: 3,
    })
    assert.match(
      mockState.failMessages[0] ?? '',
      /the dedup key is no longer sound/,
    )
    assert.match(mockState.errorMessages[0] ?? '', /OVER-states/)

    const soundResult = {
      dedup: {
        duplicatesDropped: 5,
        keylessRecords: 0,
        multiRequestMessageIds: 0,
        recordsSeen: 10,
      },
      duplicateShare: 0.5,
      filesScanned: 2,
      windowDays: 3,
    }

    reportSoundness(soundResult)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')
    assert.match(String(mockState.debugCalls[0]!.args[0]), /50\.0% were copies/)

    mockState.debugCalls.length = 0
    reportSoundness(soundResult, { quiet: true })
    assert.equal(mockState.debugCalls.length, 0)
  })

  it('main returns 0 on skipped or sound scans and 1 on unsound scans', async () => {
    process.argv = ['node', 'script.mts', '--days', '2', '--quiet']
    assert.equal(await mockState.runMainCalls[0]!.fn(), 0)

    mockState.scanUsage = async () => ({
      dedup: {
        duplicatesDropped: 2,
        keylessRecords: 0,
        multiRequestMessageIds: 0,
        recordsSeen: 10,
      },
      filesScanned: 1,
    })
    assert.equal(await main(), 0)

    mockState.scanUsage = async () => ({
      dedup: {
        duplicatesDropped: 0,
        keylessRecords: 0,
        multiRequestMessageIds: 2,
        recordsSeen: 10,
      },
      filesScanned: 1,
    })
    assert.equal(await main(), 1)
  })
})
