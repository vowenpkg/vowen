import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type { BrewTapPin } from '../../../../.vowen/scripts/constants/brew-tap-pins.mts'

interface LogEntry {
  readonly level: 'error' | 'fail' | 'group' | 'groupEnd' | 'info'
  readonly message?: string | undefined
}

interface DebugEntry {
  readonly args: unknown[]
  readonly namespaces: string
}

interface BrewPinnedMockState {
  debugCalls: DebugEntry[]
  logs: LogEntry[]
  runMainCalls: Array<{
    fn: () => Promise<unknown> | unknown
    meta: { describe: string; help: string; json: string }
  }>
  setBrewTapPins: (pins: readonly BrewTapPin[]) => void
  setRepoRoot: (value: string) => void
  setSoakDays: (days: number) => void
}

const MOCK_KEY = Symbol.for('vowen.test.brewInstallIsPinnedMocks')
const mockState: BrewPinnedMockState = {
  debugCalls: [],
  logs: [],
  runMainCalls: [],
  setBrewTapPins: () => {},
  setRepoRoot: () => {},
  setSoakDays: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:brew-pinned-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:brew-pinned-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewInstallIsPinnedMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:brew-pinned-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewInstallIsPinnedMocks')]
          const logger = {
            info(message) { state.logs.push({ level: 'info', message }) },
            fail(message) { state.logs.push({ level: 'fail', message }) },
            error(message) { state.logs.push({ level: 'error', message }) },
            group() { state.logs.push({ level: 'group' }) },
            groupEnd() { state.logs.push({ level: 'groupEnd' }) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:brew-pinned-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewInstallIsPinnedMocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === 'mock:brew-pinned-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewInstallIsPinnedMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:brew-pinned-tap-pins') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewInstallIsPinnedMocks')]
          export let BREW_TAP_PINS = []
          state.setBrewTapPins = pins => {
            BREW_TAP_PINS = pins
          }
        `,
      }
    }
    if (url === 'mock:brew-pinned-soak') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewInstallIsPinnedMocks')]
          export let SOAK_DAYS = 7
          state.setSoakDays = days => {
            SOAK_DAYS = days
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/brew-install-is-pinned.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:brew-pinned-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:brew-pinned-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:brew-pinned-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:brew-pinned-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:brew-pinned-paths' }
      }
      if (specifier === '../constants/brew-tap-pins.mts') {
        return { shortCircuit: true, url: 'mock:brew-pinned-tap-pins' }
      }
      if (specifier === '../constants/soak.mts') {
        return { shortCircuit: true, url: 'mock:brew-pinned-soak' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  findBareInstallViolations,
  findBrewPinningViolations,
  findBrewfileSyncDrift,
  findSoakDaysParityViolation,
  findStalePinViolations,
  main,
} = await import('../../../../.vowen/scripts/check/brew-install-is-pinned.mts')

const { brewfilePath, renderBrewfile } =
  await import('../../../../.vowen/scripts/update/brew.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function writeFixtureRepo(
  root: string,
  options: {
    brewfileContent?: string | undefined
    workflowContent?: string | undefined
  } = {},
): void {
  if (options.workflowContent !== undefined) {
    const workflowsDir = path.join(root, '.github', 'workflows')
    mkdirSync(workflowsDir, { recursive: true })
    writeFileSync(path.join(workflowsDir, 'ci.yml'), options.workflowContent)
  }
  if (options.brewfileContent !== undefined) {
    const bf = brewfilePath(root)
    mkdirSync(path.dirname(bf), { recursive: true })
    writeFileSync(bf, options.brewfileContent)
  }
}

test('entrypoint guard registers main with SCRIPT_META and invokes main', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brew-pinned-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  try {
    process.argv = ['node', 'brew-install-is-pinned.mts']
    process.exitCode = undefined
    mockState.logs = []
    mockState.debugCalls = []
    mockState.setRepoRoot(dir)

    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.describe, /soaked, pinned tap versions/)
    assert.match(entry.meta.help, /--quiet/)
    await entry.fn()
    assert.equal(mockState.logs.length, 1)
    assert.match(mockState.logs[0]!.message ?? '', /not enrolled/)
  } finally {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  }
})

test('findBrewfileSyncDrift detects in-sync and drifted Brewfiles', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brew-pinned-drift-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const workflowContent = 'steps:\n  - run: brew install jq\n'
  const syncedBrewfile = renderBrewfile(
    [{ cask: false, explicit: false, name: 'jq' }],
    7,
  )
  writeFixtureRepo(dir, { brewfileContent: syncedBrewfile, workflowContent })
  assert.deepEqual(findBrewfileSyncDrift(dir, 7), [])

  writeFileSync(brewfilePath(dir), '# stale\n')
  const drift = findBrewfileSyncDrift(dir, 7)
  assert.equal(drift.length, 1)
  assert.match(drift[0]!, /out of sync/)
  assert.match(drift[0]!, /--soak-days 7/)
})

test('findStalePinViolations detects unparseable dates, young pins, and soaked pins', () => {
  const now = new Date('2026-11-10T00:00:00Z')
  const pins: BrewTapPin[] = [
    {
      committedAt: 'not-a-date',
      sha: 'aaa',
      tap: 'Homebrew/homebrew-core',
    },
    {
      committedAt: '2026-11-08T00:00:00Z',
      sha: 'bbb',
      tap: 'Homebrew/homebrew-cask',
    },
    {
      committedAt: '2026-11-01T00:00:00Z',
      sha: 'ccc',
      tap: 'Homebrew/homebrew-core',
    },
  ]

  const violations = findStalePinViolations(pins, 7, now)
  assert.equal(violations.length, 2)
  assert.match(violations[0]!, /not a parseable ISO date/)
  assert.match(violations[1]!, /2\.0d old — under the 7d soak/)
})

test('findBareInstallViolations reports missing formulae and casks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brew-pinned-bare-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const workflowContent = [
    'steps:',
    '  - run: brew install jq ripgrep',
    '  - run: brew install --cask iterm2',
  ].join('\n')
  const brewfileContent = renderBrewfile(
    [{ cask: false, explicit: false, name: 'jq' }],
    7,
  )
  writeFixtureRepo(dir, { brewfileContent, workflowContent })

  const violations = findBareInstallViolations(dir)
  assert.equal(violations.length, 2)
  assert.ok(violations.some(v => v.includes('ripgrep')))
  assert.ok(violations.some(v => v.includes('cask iterm2')))

  writeFileSync(
    brewfilePath(dir),
    renderBrewfile(
      [
        { cask: false, explicit: false, name: 'jq' },
        { cask: false, explicit: false, name: 'ripgrep' },
        { cask: true, explicit: true, name: 'iterm2' },
      ],
      7,
    ),
  )
  assert.deepEqual(findBareInstallViolations(dir), [])
})

test('findSoakDaysParityViolation checks missing, mismatched, and matching headers', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brew-pinned-parity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFixtureRepo(dir, { brewfileContent: 'brew "jq"\n' })
  assert.equal(
    findSoakDaysParityViolation(dir, 7),
    'Brewfile is missing its `# soak-days:` header.',
  )

  writeFileSync(brewfilePath(dir), '# soak-days: 3\nbrew "jq"\n')
  assert.equal(
    findSoakDaysParityViolation(dir, 7),
    'Brewfile soak-days 3 != SOAK_DAYS 7.',
  )

  writeFileSync(brewfilePath(dir), '# soak-days: 7\nbrew "jq"\n')
  assert.equal(findSoakDaysParityViolation(dir, 7), undefined)
})

test('findBrewPinningViolations aggregates all violations or returns empty when clean', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brew-pinned-agg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const workflowContent = 'steps:\n  - run: brew install jq\n'
  const synced = renderBrewfile(
    [{ cask: false, explicit: false, name: 'jq' }],
    7,
  )
  writeFixtureRepo(dir, { brewfileContent: synced, workflowContent })

  const now = new Date('2026-11-20T00:00:00Z')
  const soakedPins: BrewTapPin[] = [
    {
      committedAt: '2026-11-01T00:00:00Z',
      sha: 'ccc',
      tap: 'Homebrew/homebrew-core',
    },
  ]
  assert.deepEqual(findBrewPinningViolations(dir, soakedPins, 7, now), [])

  writeFileSync(brewfilePath(dir), '# soak-days: 5\n')
  const stalePins: BrewTapPin[] = [
    {
      committedAt: '2026-11-19T00:00:00Z',
      sha: 'ddd',
      tap: 'Homebrew/homebrew-core',
    },
  ]
  const issues = findBrewPinningViolations(dir, stalePins, 7, now)
  assert.equal(issues.length, 4)
})

test('main handles unenrolled, passing, failing, and --quiet modes', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brew-pinned-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  try {
    mockState.setRepoRoot(dir)
    mockState.setSoakDays(7)
    mockState.setBrewTapPins([
      {
        committedAt: '2020-01-01T00:00:00Z',
        sha: 'abc',
        tap: 'Homebrew/homebrew-core',
      },
    ])

    // Unenrolled, verbose
    process.argv = ['node', 'brew-install-is-pinned.mts']
    process.exitCode = undefined
    mockState.logs = []
    await main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs, [
      {
        level: 'info',
        message:
          'brew-install-is-pinned: no repo-root Brewfile (not enrolled).',
      },
    ])

    // Unenrolled, quiet
    process.argv = ['node', 'brew-install-is-pinned.mts', '--quiet']
    mockState.logs = []
    await main()
    assert.deepEqual(mockState.logs, [])

    // Enrolled & clean, verbose
    const workflowContent = 'steps:\n  - run: brew install jq\n'
    writeFixtureRepo(dir, {
      brewfileContent: renderBrewfile(
        [{ cask: false, explicit: false, name: 'jq' }],
        7,
      ),
      workflowContent,
    })
    process.argv = ['node', 'brew-install-is-pinned.mts']
    process.exitCode = undefined
    mockState.logs = []
    mockState.debugCalls = []
    await main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.namespaces, 'vowen:check')

    // Enrolled & clean, quiet
    process.argv = ['node', 'brew-install-is-pinned.mts', '--quiet']
    mockState.debugCalls = []
    await main()
    assert.equal(mockState.debugCalls.length, 0)

    // Enrolled & failing
    writeFileSync(brewfilePath(dir), '# bad\n')
    process.argv = ['node', 'brew-install-is-pinned.mts']
    process.exitCode = undefined
    mockState.logs = []
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs[0]!.level, 'fail')
    assert.equal(mockState.logs[1]!.level, 'group')
    assert.ok(mockState.logs.some(entry => entry.level === 'groupEnd'))
    assert.ok(
      mockState.logs.some(
        entry => entry.level === 'error' && entry.message?.startsWith('Fix:'),
      ),
    )
  } finally {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  }
})
