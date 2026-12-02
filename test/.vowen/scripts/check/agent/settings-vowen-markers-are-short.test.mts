import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/check/agent/settings-vowen-markers-are-short.mts',
    import.meta.url,
  ),
)

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-markers-short-'))
after(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface MockState {
  collectCalls: Array<{
    patterns: readonly string[]
    config: Record<string, unknown>
  }>
  collectResult: string[]
  debugCalls: Array<{ ns: string; args: unknown[] }>
  logs: LogEntry[]
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.settingsVowenMarkersShortMocks')
const mockState: MockState = {
  collectCalls: [],
  collectResult: [],
  debugCalls: [],
  logs: [],
  repoRoot: tmpRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:markers-short-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.settingsVowenMarkersShortMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:markers-short-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.settingsVowenMarkersShortMocks')]
          const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
          }
          export function getDefaultLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:markers-short-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.settingsVowenMarkersShortMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:markers-short-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.settingsVowenMarkersShortMocks')]
          export async function collectTrackedFiles(patterns, config) {
            state.collectCalls.push({ patterns, config })
            return state.collectResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/agent/settings-vowen-markers-are-short.mts',
      )
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:markers-short-paths' }
      }
      if (specifier === '../_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:markers-short-utils' }
      }
      if (specifier === '../debug.mts') {
        return { shortCircuit: true, url: 'mock:markers-short-debug' }
      }
      if (specifier === '../../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:markers-short-tracked-globs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  VOWEN_REGION_BEGIN,
  VOWEN_REGION_END,
  formatFailure,
  isRegionKey,
  longFormKeys,
  main,
  scanRepo,
  scanSettingsFile,
  settingsFiles,
} =
  await import('../../../../../.vowen/scripts/check/agent/settings-vowen-markers-are-short.mts')

after(() => {
  hooks.deregister()
})

function resetFiles(): void {
  rmSync(path.join(tmpRoot, '.claude'), { recursive: true, force: true })
  rmSync(path.join(tmpRoot, 'packages'), { recursive: true, force: true })
}

describe('settings-vowen-markers-are-short', () => {
  it('classifies region keys accurately', () => {
    assert.equal(isRegionKey('// <vowen>'), true)
    assert.equal(isRegionKey('// </vowen>'), true)
    assert.equal(isRegionKey('// <vowen-canonical>'), true)
    assert.equal(isRegionKey('// </vowen-canonical>'), true)
    assert.equal(isRegionKey('// <vowen-canonical id="standards">'), true)
    assert.equal(isRegionKey('// <vowenwide>'), false)
    assert.equal(isRegionKey('// <statusLine>'), false)
    assert.equal(isRegionKey('// <vowen'), false)
    assert.equal(isRegionKey('# <vowen>'), false)
  })

  it('finds only non-short region keys on object settings', () => {
    assert.deepEqual(longFormKeys(null), [])
    assert.deepEqual(longFormKeys(undefined), [])
    assert.deepEqual(longFormKeys('text'), [])
    assert.deepEqual(longFormKeys([]), [])
    assert.deepEqual(
      longFormKeys({
        [VOWEN_REGION_BEGIN]: '',
        [VOWEN_REGION_END]: '',
        '// <vowen-canonical>': '',
        '// </vowen-canonical>': '',
        '// statusLine': '',
      }),
      ['// <vowen-canonical>', '// </vowen-canonical>'],
    )
  })

  it('normalizes and filters tracked settings.json files', async () => {
    mockState.collectCalls.length = 0
    mockState.collectResult = [
      '.claude\\settings.json',
      'other/settings.json',
      'packages/a/.claude/settings.json',
    ]

    const files = await settingsFiles(tmpRoot)
    assert.deepEqual(files, [
      '.claude/settings.json',
      'packages/a/.claude/settings.json',
    ])
    assert.equal(mockState.collectCalls.length, 1)
    assert.deepEqual(mockState.collectCalls[0]!.patterns, ['**/settings.json'])
    assert.deepEqual(mockState.collectCalls[0]!.config, {
      cwd: tmpRoot,
      dot: true,
      expectMatches: true,
    })
  })

  it('scans settings files, ignores unparseable JSON, and formats findings', async t => {
    t.after(() => {
      resetFiles()
    })
    resetFiles()

    mkdirSync(path.join(tmpRoot, '.claude'), { recursive: true })
    mkdirSync(path.join(tmpRoot, 'packages', 'bad', '.claude'), {
      recursive: true,
    })
    writeFileSync(
      path.join(tmpRoot, '.claude', 'settings.json'),
      JSON.stringify({
        '// <vowen-canonical>': '',
        '// </vowen-canonical>': '',
      }),
      'utf8',
    )
    writeFileSync(
      path.join(tmpRoot, 'packages', 'bad', '.claude', 'settings.json'),
      '{not-json',
      'utf8',
    )

    assert.deepEqual(
      scanSettingsFile(tmpRoot, 'packages/bad/.claude/settings.json'),
      [],
    )
    assert.deepEqual(
      scanSettingsFile(tmpRoot, 'missing/.claude/settings.json'),
      [],
    )

    mockState.collectResult = [
      '.claude/settings.json',
      'packages/bad/.claude/settings.json',
    ]
    const scan = await scanRepo(tmpRoot)
    assert.equal(scan.filesScanned, 2)
    assert.equal(scan.findings.length, 2)
    assert.equal(scan.findings[0]!.file, '.claude/settings.json')
    assert.equal(scan.findings[0]!.key, '// <vowen-canonical>')
    assert.equal(scan.findings[1]!.key, '// </vowen-canonical>')

    const message = formatFailure(scan)
    assert.match(message, /retired marker key/)
    assert.match(message, /\.claude\/settings\.json: \/\/ <vowen-canonical>/)
    assert.match(
      message,
      /Wanted the short pair: \/\/ <vowen> … \/\/ <\/vowen>/,
    )
  })

  it('handles --json, --quiet, pass, and fail paths in main()', async t => {
    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
      resetFiles()
    })

    resetFiles()
    mkdirSync(path.join(tmpRoot, '.claude'), { recursive: true })
    writeFileSync(
      path.join(tmpRoot, '.claude', 'settings.json'),
      JSON.stringify({
        [VOWEN_REGION_BEGIN]: '',
        [VOWEN_REGION_END]: '',
      }),
      'utf8',
    )
    mockState.collectResult = ['.claude/settings.json']

    mockState.logs.length = 0
    mockState.debugCalls.length = 0
    process.argv = ['node', TARGET_PATH]
    assert.equal(await main(), 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /short in 1 tracked settings file\(s\)\./,
    )

    mockState.debugCalls.length = 0
    process.argv = ['node', TARGET_PATH, '--quiet']
    assert.equal(await main(), 0)
    assert.equal(mockState.debugCalls.length, 0)

    mockState.logs.length = 0
    process.argv = ['node', TARGET_PATH, '--json']
    assert.equal(await main(), 0)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]!.level, 'log')
    assert.deepEqual(JSON.parse(mockState.logs[0]!.message), {
      filesScanned: 1,
      findings: [],
    })

    writeFileSync(
      path.join(tmpRoot, '.claude', 'settings.json'),
      JSON.stringify({ '// <vowen-canonical>': '' }),
      'utf8',
    )
    mockState.logs.length = 0
    process.argv = ['node', TARGET_PATH, '--json']
    assert.equal(await main(), 1)
    assert.equal(mockState.logs.length, 1)
    assert.equal(
      JSON.parse(mockState.logs[0]!.message).findings[0].key,
      '// <vowen-canonical>',
    )

    mockState.logs.length = 0
    process.argv = ['node', TARGET_PATH]
    assert.equal(await main(), 1)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]!.level, 'fail')
    assert.match(mockState.logs[0]!.message, /\/\/ <vowen-canonical>/)
  })

  it('exits 0 on --help when executed as CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /settings-vowen-markers-are-short\.mts/)
  })
})
