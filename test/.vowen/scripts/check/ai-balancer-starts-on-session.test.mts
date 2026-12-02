import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

interface MockState {
  errorMessages: string[]
  failMessages: string[]
  logMessages: string[]
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.aiBalancerStartsOnSessionMocks')
const mockState: MockState = {
  errorMessages: [],
  failMessages: [],
  logMessages: [],
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:absos-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:absos-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerStartsOnSessionMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:absos-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerStartsOnSessionMocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              info: msg => state.logMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              warn: msg => state.failMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:absos-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiBalancerStartsOnSessionMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/ai-balancer-starts-on-session.mts')) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:absos-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:absos-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:absos-logger' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:absos-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, REQUIRED_BALANCER_HOOKS, tableBinds, wiresEvent } =
  await import('../../../../.vowen/scripts/check/ai-balancer-starts-on-session.mts')
hooks.deregister()

function writeCheckout(
  root: string,
  options: { settings?: string; table?: string },
): void {
  if (options.settings !== undefined) {
    const settingsPath = path.join(root, '.claude', 'settings.json')
    mkdirSync(path.dirname(settingsPath), { recursive: true })
    writeFileSync(settingsPath, options.settings, 'utf8')
  }
  if (options.table !== undefined) {
    const tablePath = path.join(
      root,
      '.claude',
      'hooks',
      'vowen',
      '_shared',
      'dispatch-table.generated.mts',
    )
    mkdirSync(path.dirname(tablePath), { recursive: true })
    writeFileSync(tablePath, options.table, 'utf8')
  }
}

describe('ai-balancer-starts-on-session', () => {
  afterEach(() => {
    mockState.errorMessages = []
    mockState.failMessages = []
    mockState.logMessages = []
    mockState.setRepoRoot('')
  })

  it('registers entrypoint with runMain when loaded as main module', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-absos-entry-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mockState.setRepoRoot(dir)

    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.equal(entry.fn(), 0)
  })

  it('wiresEvent validates settings structure and command patterns', () => {
    assert.equal(wiresEvent(null, 'SessionStart'), false)
    assert.equal(wiresEvent([], 'SessionStart'), false)
    assert.equal(wiresEvent({}, 'SessionStart'), false)
    assert.equal(wiresEvent({ hooks: 'bad' }, 'SessionStart'), false)
    assert.equal(
      wiresEvent({ hooks: { SessionStart: 'bad' } }, 'SessionStart'),
      false,
    )
    assert.equal(
      wiresEvent(
        {
          hooks: {
            SessionStart: [
              'not-object',
              { hooks: 'not-array' },
              {
                hooks: [
                  'not-object',
                  { command: 123 },
                  { command: 'node other.js' },
                ],
              },
            ],
          },
        },
        'SessionStart',
      ),
      false,
    )
    assert.equal(
      wiresEvent(
        {
          hooks: {
            SessionStart: [
              { hooks: [{ command: 'vowen-hook-snapshot SessionStart' }] },
            ],
          },
        },
        'SessionStart',
      ),
      true,
    )
    assert.equal(
      wiresEvent(
        {
          hooks: {
            UserPromptSubmit: [
              {
                hooks: [{ command: 'node .claude/hooks/vowen/index.cjs' }],
              },
            ],
          },
        },
        'UserPromptSubmit',
      ),
      true,
    )
  })

  it('tableBinds handles missing event, bounded blocks, and trailing blocks', () => {
    const fullTable = `export const DISPATCH_TABLE = {
  'SessionStart': [
    { name: 'ai-balancer-proxy-start' },
  ],
  'UserPromptSubmit': [
    { name: 'ai-balancer-watchdog' },`

    assert.equal(
      tableBinds(fullTable, 'PreToolUse', 'ai-balancer-proxy-start'),
      false,
    )
    assert.equal(
      tableBinds(fullTable, 'SessionStart', 'ai-balancer-proxy-start'),
      true,
    )
    assert.equal(
      tableBinds(fullTable, 'SessionStart', 'ai-balancer-watchdog'),
      false,
    )
    assert.equal(
      tableBinds(fullTable, 'UserPromptSubmit', 'ai-balancer-watchdog'),
      true,
    )
  })

  it('main returns 0 when dispatch table does not exist', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-absos-none-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mockState.setRepoRoot(dir)

    assert.equal(main(), 0)
    assert.equal(mockState.failMessages.length, 0)
    assert.equal(mockState.logMessages.length, 1)
    assert.match(mockState.logMessages[0]!, /not a vowen checkout/)
  })

  it('main returns 0 when settings and dispatch table wire and bind all required hooks', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-absos-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mockState.setRepoRoot(dir)

    writeCheckout(dir, {
      settings: JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [{ command: 'node .claude/hooks/vowen/index.cjs' }] },
          ],
          UserPromptSubmit: [
            { hooks: [{ command: 'vowen-hook-snapshot UserPromptSubmit' }] },
          ],
        },
      }),
      table: `export const DISPATCH = {
  'SessionStart': [
    { name: 'ai-balancer-proxy-start' },
  ],
  'UserPromptSubmit': [
    { name: 'ai-balancer-watchdog' },
  ],
}`,
    })

    assert.equal(main(), 0)
    assert.equal(mockState.failMessages.length, 0)
    assert.equal(mockState.errorMessages.length, 0)
    assert.equal(mockState.logMessages.length, 1)
    assert.match(
      mockState.logMessages[0]!,
      new RegExp(
        `${Object.keys(REQUIRED_BALANCER_HOOKS).length} balancer hook\\(s\\) wired and bound`,
      ),
    )
  })

  it('main returns 1 and reports failures when settings is invalid/missing or bindings are absent', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-absos-fail-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mockState.setRepoRoot(dir)

    writeCheckout(dir, {
      settings: '{ invalid json',
      table: `export const DISPATCH = {\n  'SessionStart': [],\n}`,
    })

    assert.equal(main(), 1)
    assert.equal(mockState.errorMessages.length, 1)
    assert.match(mockState.errorMessages[0]!, /FAILED:/)
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('SessionStart is not dispatched'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('ai-balancer-proxy-start is not bound'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('UserPromptSubmit is not dispatched'),
      ),
    )
    assert.ok(
      mockState.failMessages.some(msg =>
        msg.includes('ai-balancer-watchdog is not bound'),
      ),
    )
  })
})
