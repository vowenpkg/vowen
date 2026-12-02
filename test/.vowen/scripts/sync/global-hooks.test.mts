import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { EligibleHook } from '../../../../.vowen/scripts/hooks/dispatch-scan.mts'

interface LogEntry {
  level: 'fail' | 'info' | 'success' | 'warn'
  message: string
}

interface MockState {
  eligibleHooks: EligibleHook[]
  logs: LogEntry[]
  runMainCalls: Array<{ fn: () => Promise<void>; meta: unknown }>
  setRepoRoot: (repoRoot: string) => void
}

const MOCK_KEY = Symbol.for('vowen.sync.global-hooks.test.mocks')
const mockState: MockState = {
  eligibleHooks: [],
  logs: [],
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'sync/global-hooks.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const DISPATCH_SCAN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'hooks/dispatch-scan.mts'),
).href
const LOGGER_DEFAULT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'logger/default.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?global-hooks-mock=1'

const WRAPPERS = new Map<string, string>([
  [
    `${PATHS_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.global-hooks.test.mocks')]
export let REPO_ROOT = ''
state.setRepoRoot = (repoRoot) => {
  REPO_ROOT = repoRoot
}
`,
  ],
  [
    `${DISPATCH_SCAN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.global-hooks.test.mocks')]
export function collectEligibleHooks() {
  return state.eligibleHooks
}
`,
  ],
  [
    `${LOGGER_DEFAULT_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.global-hooks.test.mocks')]
const logger = {
  fail: (message) => state.logs.push({ level: 'fail', message }),
  info: (message) => state.logs.push({ level: 'info', message }),
  success: (message) => state.logs.push({ level: 'success', message }),
  warn: (message) => state.logs.push({ level: 'warn', message }),
}
export function getDefaultLogger() {
  return logger
}
`,
  ],
  [
    `${IS_MAIN_URL}${MOCK_QUERY}`,
    `
export function isMainModule() {
  return true
}
`,
  ],
  [
    `${RUN_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.sync.global-hooks.test.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = `${resolved.url}${MOCK_QUERY}`
      if (WRAPPERS.has(mockUrl)) {
        return { ...resolved, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPERS.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  collectGlobalHooks,
  dispatchCommandFor,
  findUnregistered,
  registerHook,
  userSettingsPath,
} = await import('../../../../.vowen/scripts/sync/global-hooks.mts')

function makeHook(
  name: string,
  options: { events?: string[]; global?: boolean } = {},
): EligibleHook {
  return {
    events: options.events ?? ['PreToolUse'],
    global: options.global ?? true,
    name,
    snapshotExcluded: false,
    tools: [],
    triggers: [],
  }
}

describe('sync global-hooks', () => {
  const initialArgv = [...process.argv]
  const initialExitCode = process.exitCode
  let tmpDir = ''
  let tmpHome = ''
  let settingsFile = ''

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'global-hooks-test-'))
    tmpHome = path.join(tmpDir, 'home')
    mkdirSync(path.join(tmpHome, '.claude'), { recursive: true })
    settingsFile = path.join(tmpHome, '.claude', 'settings.json')
    process.argv = ['node', 'global-hooks.mts']
    process.exitCode = undefined
    mockState.eligibleHooks = []
    mockState.logs = []
    mockState.setRepoRoot(path.join(tmpDir, 'repo'))
    mock.method(os, 'homedir', () => tmpHome)
  })

  afterEach(() => {
    mock.restoreAll()
    process.argv = [...initialArgv]
    process.exitCode = initialExitCode
    rmSync(tmpDir, { force: true, recursive: true })
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    const meta = entry.meta as { describe: string; help: string; json: string }
    assert.match(meta.describe, /global: true/)
    assert.match(meta.help, /--check/)
    assert.equal(meta.json, 'native')
  })

  it('resolves userSettingsPath with explicit home or os.homedir()', () => {
    assert.equal(userSettingsPath(), settingsFile)
    assert.equal(
      userSettingsPath({ home: '/custom/home' }),
      path.join('/custom/home', '.claude', 'settings.json'),
    )
  })

  it('formats dispatchCommandFor and filters collectGlobalHooks / findUnregistered', () => {
    assert.equal(
      dispatchCommandFor('no-prose'),
      'node ~/.claude/hooks/vowen-dispatch.mts no-prose',
    )

    mockState.eligibleHooks = [
      makeHook('global-one', { events: ['PreToolUse', 'Stop'], global: true }),
      makeHook('local-only', { events: ['PreToolUse'], global: false }),
    ]

    const collected = collectGlobalHooks('/ignored')
    assert.equal(collected.length, 1)
    assert.deepEqual(collected[0]?.events, ['PreToolUse', 'Stop'])
    assert.equal(collected[0]?.name, 'global-one')

    const missing = findUnregistered(
      JSON.stringify({ cmd: dispatchCommandFor('already-there') }),
      [
        { events: ['PreToolUse'], name: 'already-there' },
        { events: ['Stop'], name: 'global-one' },
      ],
    )
    assert.deepEqual(missing, [{ events: ['Stop'], name: 'global-one' }])
  })

  it('registers hooks into empty settings, catch-all groups, and matcher-only groups', () => {
    const empty = registerHook({}, 'PreToolUse', 'hook-a')
    assert.deepEqual(empty, {
      hooks: {
        PreToolUse: [
          {
            hooks: [
              {
                command: dispatchCommandFor('hook-a'),
                type: 'command',
              },
            ],
          },
        ],
      },
    })

    const withCatchAllNoHooks = registerHook(
      { hooks: { Stop: [{}] } },
      'Stop',
      'hook-b',
    )
    assert.deepEqual(withCatchAllNoHooks.hooks?.['Stop'], [
      {
        hooks: [
          {
            command: dispatchCommandFor('hook-b'),
            type: 'command',
          },
        ],
      },
    ])

    const matcherOnly = registerHook(
      { hooks: { PreToolUse: [{ hooks: [], matcher: 'Bash' }] } },
      'PreToolUse',
      'hook-c',
    )
    assert.deepEqual(matcherOnly.hooks?.['PreToolUse'], [
      { hooks: [], matcher: 'Bash' },
      {
        hooks: [
          {
            command: dispatchCommandFor('hook-c'),
            type: 'command',
          },
        ],
      },
    ])
  })

  describe('main', () => {
    const runEntry = () => mockState.runMainCalls[0]!.fn()

    it('warns and returns when settings file does not exist', async () => {
      await runEntry()
      assert.equal(process.exitCode, undefined)
      assert.equal(
        mockState.logs.some(
          l => l.level === 'warn' && l.message.includes('no settings at'),
        ),
        true,
      )
    })

    it('reports all registered in text mode and --json mode', async () => {
      mockState.eligibleHooks = [makeHook('hook-a')]
      writeFileSync(
        settingsFile,
        JSON.stringify({ cmd: dispatchCommandFor('hook-a') }),
      )

      await runEntry()
      assert.equal(
        mockState.logs.some(
          l =>
            l.level === 'success' &&
            l.message.includes('all 1 global hook(s) registered.'),
        ),
        true,
      )

      mockState.logs = []
      process.argv = ['node', 'global-hooks.mts', '--json']
      const stdoutChunks: string[] = []
      mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      })

      await runEntry()
      assert.equal(mockState.logs.length, 0)
      assert.deepEqual(JSON.parse(stdoutChunks.join('')), {
        global: 1,
        missing: [],
      })
    })

    it('fails with exitCode 1 without writing when --check sees drift', async () => {
      mockState.eligibleHooks = [makeHook('hook-missing')]
      const initialContent = JSON.stringify({ hooks: {} })
      writeFileSync(settingsFile, initialContent)
      process.argv = ['node', 'global-hooks.mts', '--check']

      await runEntry()
      assert.equal(process.exitCode, 1)
      assert.equal(readFileSync(settingsFile, 'utf8'), initialContent)
      assert.equal(
        mockState.logs.some(
          l => l.level === 'fail' && l.message.includes('hook-missing'),
        ),
        true,
      )
      assert.equal(
        mockState.logs.some(
          l => l.level === 'info' && l.message.includes('Fix:'),
        ),
        true,
      )
    })

    it('registers missing hooks across events and warns on unroutable hooks', async () => {
      mockState.eligibleHooks = [
        makeHook('hook-multi', { events: ['PreToolUse', 'Stop'] }),
        makeHook('hook-no-event', { events: [] }),
      ]
      writeFileSync(settingsFile, JSON.stringify({ theme: 'dark' }))

      await runEntry()
      assert.equal(process.exitCode, undefined)
      const updated = JSON.parse(readFileSync(settingsFile, 'utf8')) as {
        hooks: Record<string, unknown[]>
        theme: string
      }
      assert.equal(updated.theme, 'dark')
      assert.equal(updated.hooks['PreToolUse']?.length, 1)
      assert.equal(updated.hooks['Stop']?.length, 1)
      assert.equal(
        mockState.logs.some(
          l =>
            l.level === 'success' &&
            l.message.includes('registered hook-multi on PreToolUse, Stop'),
        ),
        true,
      )
      assert.equal(
        mockState.logs.some(
          l =>
            l.level === 'warn' &&
            l.message.includes('hook-no-event declares global'),
        ),
        true,
      )
    })

    it('does not rewrite settings when all missing hooks are unroutable', async () => {
      mockState.eligibleHooks = [makeHook('hook-no-event', { events: [] })]
      const original = '{"hooks":{}}'
      writeFileSync(settingsFile, original)

      await runEntry()
      assert.equal(readFileSync(settingsFile, 'utf8'), original)
      assert.equal(
        mockState.logs.some(
          l =>
            l.level === 'warn' &&
            l.message.includes('hook-no-event declares global'),
        ),
        true,
      )
    })
  })
})
