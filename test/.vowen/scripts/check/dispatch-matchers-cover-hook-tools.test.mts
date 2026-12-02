import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

import type { EligibleHook } from '../../../../.vowen/scripts/hooks/dispatch-scan.mts'

interface MockState {
  claudeSettingsJson: string
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  eligibleHooks: EligibleHook[]
  errors: string[]
  fails: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  vowenHooksDir: string
}

const STATE_SYMBOL = Symbol.for(
  'vowen.test.dispatchMatchersCoverHookTools.state',
)
const globals = globalThis as Record<PropertyKey, unknown>

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-dispatch-matchers-cover-'),
)

const state: MockState = {
  claudeSettingsJson: path.join(tempRoot, '.claude', 'settings.json'),
  debugCalls: [],
  eligibleHooks: [],
  errors: [],
  fails: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  vowenHooksDir: path.join(tempRoot, '.claude', 'hooks', 'vowen'),
}
globals[STATE_SYMBOL] = state

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchMatchersCoverHookTools.state')
export const CLAUDE_SETTINGS_JSON = globalThis[sym].claudeSettingsJson
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const genHookDispatchMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchMatchersCoverHookTools.state')
export const VOWEN_HOOKS_DIR = globalThis[sym].vowenHooksDir
`)}`

const dispatchScanMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchMatchersCoverHookTools.state')
export function collectEligibleHooks() {
  return globalThis[sym].eligibleHooks
}
`)}`

const debugMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchMatchersCoverHookTools.state')
export function debugNs(namespaces, ...args) {
  globalThis[sym].debugCalls.push({ namespaces, args })
}
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchMatchersCoverHookTools.state')
export function getScriptLogger() {
  return {
    error(m) { globalThis[sym].errors.push(String(m)) },
    fail(m) { globalThis[sym].fails.push(String(m)) },
  }
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() { return true }
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchMatchersCoverHookTools.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/dispatch-matchers-cover-hook-tools.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === '../gen/hook-dispatch.mts') {
        return { shortCircuit: true, url: genHookDispatchMockUrl }
      }
      if (specifier === '../hooks/dispatch-scan.mts') {
        return { shortCircuit: true, url: dispatchScanMockUrl }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: debugMockUrl }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: isMainMockUrl }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: runMainMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/dispatch-matchers-cover-hook-tools.mts')

const {
  collectEventToolSurfaces,
  diagnoseDispatcherCoverage,
  diagnoseEventCoverage,
  extractDispatcherEntries,
  main,
  matcherCoversAll,
} = mod

after(() => {
  hook.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
})

function resetState(): void {
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(path.dirname(state.claudeSettingsJson), { recursive: true })
  state.debugCalls = []
  state.eligibleHooks = []
  state.errors = []
  state.fails = []
  process.exitCode = undefined
}

function makeHook(
  overrides: Partial<EligibleHook> & Pick<EligibleHook, 'name'>,
): EligibleHook {
  return {
    events: ['PreToolUse'],
    global: false,
    snapshotExcluded: false,
    tools: [],
    triggers: [],
    ...overrides,
  }
}

test('matcherCoversAll identifies absent, empty, wildcard, and restrictive matchers', () => {
  assert.equal(matcherCoversAll(undefined), true)
  assert.equal(matcherCoversAll(''), true)
  assert.equal(matcherCoversAll('   '), true)
  assert.equal(matcherCoversAll('.*'), true)
  assert.equal(matcherCoversAll(' .* '), true)
  assert.equal(matcherCoversAll('Bash|Edit'), false)
})

test('extractDispatcherEntries extracts index.cjs and vowen-hook-snapshot dispatchers per event', () => {
  assert.deepEqual({ ...extractDispatcherEntries({}) }, {})

  const extracted = extractDispatcherEntries({
    hooks: {
      EmptyEvent: undefined as unknown as never[],
      PostToolUse: [
        {
          hooks: [{}],
          matcher: 'Edit',
        },
        {
          hooks: [{ command: 'vowen-hook-snapshot PostToolUse' }],
          matcher: 'Edit|Write',
        },
      ],
      PreToolUse: [
        {
          matcher: 'Bash',
        },
        {
          hooks: [
            { command: 'node .claude/hooks/vowen/standalone.mjs' },
            { command: 'node .claude/hooks/vowen/index.cjs Stop' },
          ],
          matcher: 'Read',
        },
        {
          hooks: [{ command: 'node .claude/hooks/vowen/index.cjs PreToolUse' }],
          matcher: 'Bash|Edit|Write',
        },
      ],
      Stop: [
        {
          hooks: [{ command: 'vowen-hook-snapshot Stop' }],
        },
      ],
    },
  })

  assert.equal(extracted['EmptyEvent'], undefined)
  assert.deepEqual(
    { ...extracted['PreToolUse'] },
    { matcher: 'Bash|Edit|Write', present: true },
  )
  assert.deepEqual(
    { ...extracted['PostToolUse'] },
    { matcher: 'Edit|Write', present: true },
  )
  assert.deepEqual(
    { ...extracted['Stop'] },
    { matcher: undefined, present: true },
  )
})

test('collectEventToolSurfaces unions tools and match-all flags per event', () => {
  const hooks: EligibleHook[] = [
    makeHook({
      events: ['PreToolUse', 'PostToolUse'],
      name: 'multi-event',
      tools: ['Edit', 'Write'],
    }),
    makeHook({
      events: ['PreToolUse'],
      name: 'bash-only',
      tools: ['Bash'],
    }),
    makeHook({
      events: ['Stop'],
      name: 'stop-all',
      tools: [],
    }),
    makeHook({
      events: ['PostToolUse'],
      name: 'post-all',
      tools: undefined as unknown as string[],
    }),
  ]

  const surfaces = collectEventToolSurfaces(hooks)
  assert.equal(surfaces.get('PreToolUse')?.hasMatchAll, false)
  assert.deepEqual([...(surfaces.get('PreToolUse')?.tools ?? [])].toSorted(), [
    'Bash',
    'Edit',
    'Write',
  ])
  assert.equal(surfaces.get('PostToolUse')?.hasMatchAll, true)
  assert.deepEqual(
    [...(surfaces.get('PostToolUse')?.tools ?? [])],
    ['Edit', 'Write'],
  )
  assert.equal(surfaces.get('Stop')?.hasMatchAll, true)
  assert.equal(surfaces.get('Stop')?.tools.size, 0)
})

test('diagnoseEventCoverage and diagnoseDispatcherCoverage detect all finding kinds and covered cases', () => {
  // Not wired: explicit tools vs match-all
  assert.deepEqual(
    {
      ...diagnoseEventCoverage(
        'PreToolUse',
        { hasMatchAll: false, tools: new Set(['Write', 'Bash']) },
        undefined,
      ),
    },
    {
      event: 'PreToolUse',
      kind: 'not-wired',
      matcher: undefined,
      missing: ['Bash', 'Write'],
    },
  )
  assert.deepEqual(
    {
      ...diagnoseEventCoverage(
        'Stop',
        { hasMatchAll: true, tools: new Set() },
        undefined,
      ),
    },
    {
      event: 'Stop',
      kind: 'not-wired',
      matcher: undefined,
      missing: ['<all tools>'],
    },
  )

  // Match-all hook with restrictive vs catch-all matcher
  assert.equal(
    diagnoseEventCoverage(
      'Stop',
      { hasMatchAll: true, tools: new Set() },
      { matcher: '.*', present: true },
    ),
    undefined,
  )
  assert.deepEqual(
    {
      ...diagnoseEventCoverage(
        'Stop',
        { hasMatchAll: true, tools: new Set() },
        { matcher: 'Bash', present: true },
      ),
    },
    {
      event: 'Stop',
      kind: 'match-all-needs-catch-all',
      matcher: 'Bash',
      missing: [],
    },
  )

  // Explicit tools covered by catch-all or full token set, vs missing tools
  assert.equal(
    diagnoseEventCoverage(
      'PreToolUse',
      { hasMatchAll: false, tools: new Set(['Bash']) },
      { matcher: undefined, present: true },
    ),
    undefined,
  )
  assert.equal(
    diagnoseEventCoverage(
      'PreToolUse',
      { hasMatchAll: false, tools: new Set(['Bash', 'Edit']) },
      { matcher: ' Edit | Bash | mcp__.* ', present: true },
    ),
    undefined,
  )
  assert.deepEqual(
    {
      ...diagnoseEventCoverage(
        'PreToolUse',
        { hasMatchAll: false, tools: new Set(['Write', 'MultiEdit', 'Bash']) },
        { matcher: 'Bash|Edit', present: true },
      ),
    },
    {
      event: 'PreToolUse',
      kind: 'missing-tools',
      matcher: 'Bash|Edit',
      missing: ['MultiEdit', 'Write'],
    },
  )

  // Sorted findings across multiple events
  const findings = diagnoseDispatcherCoverage(
    [
      makeHook({ events: ['Stop'], name: 'stop-hook', tools: [] }),
      makeHook({
        events: ['PreToolUse'],
        name: 'pre-hook',
        tools: ['Bash', 'Edit'],
      }),
      makeHook({ events: ['SessionStart'], name: 'ok-hook', tools: [] }),
    ],
    {
      PreToolUse: { matcher: 'Bash', present: true },
      SessionStart: { matcher: undefined, present: true },
    },
  )
  assert.deepEqual(
    findings.map(f => ({ event: f.event, kind: f.kind })),
    [
      { event: 'PreToolUse', kind: 'missing-tools' },
      { event: 'Stop', kind: 'not-wired' },
    ],
  )
})

test('main handles unreadable settings.json, all finding kinds, clean pass, --quiet, and runMain wiring', t => {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })

  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  // 1. Missing/invalid settings.json
  resetState()
  writeFileSync(state.claudeSettingsJson, '{not-json', 'utf8')
  process.argv = ['node', 'dispatch-matchers-cover-hook-tools.mts']
  state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 1)
  assert.equal(state.fails.length, 1)
  assert.match(state.fails[0]!, /could not read\/parse/)
  assert.equal(state.errors.length, 1)

  // 2. Findings for not-wired, match-all-needs-catch-all, and missing-tools
  resetState()
  state.eligibleHooks = [
    makeHook({ events: ['UnwiredEvent'], name: 'h1', tools: ['Bash'] }),
    makeHook({ events: ['Stop'], name: 'h2', tools: [] }),
    makeHook({
      events: ['PreToolUse'],
      name: 'h3',
      tools: ['Bash', 'MultiEdit'],
    }),
  ]
  writeFileSync(
    state.claudeSettingsJson,
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            hooks: [
              { command: 'node .claude/hooks/vowen/index.cjs PreToolUse' },
            ],
            matcher: 'Bash',
          },
        ],
        Stop: [
          {
            hooks: [{ command: 'vowen-hook-snapshot Stop' }],
            matcher: 'Bash',
          },
        ],
      },
    }),
    'utf8',
  )
  process.argv = ['node', 'dispatch-matchers-cover-hook-tools.mts']
  main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.fails.length, 1)
  const errorText = state.errors.join('\n')
  assert.match(errorText, /no index\.cjs UnwiredEvent entry is wired/)
  assert.match(errorText, /a match-all Stop hook, but the matcher is `Bash`/)
  assert.match(errorText, /matcher `Bash` omits: MultiEdit/)
  assert.match(errorText, /Fix:   add the missing tool\(s\)/)

  // 3. Clean pass without --quiet
  resetState()
  state.eligibleHooks = [
    makeHook({ events: ['PreToolUse'], name: 'h3', tools: ['Bash', 'Edit'] }),
  ]
  writeFileSync(
    state.claudeSettingsJson,
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            hooks: [
              { command: 'node .claude/hooks/vowen/index.cjs PreToolUse' },
            ],
            matcher: 'Bash|Edit',
          },
        ],
      },
    }),
    'utf8',
  )
  process.argv = ['node', 'dispatch-matchers-cover-hook-tools.mts']
  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(state.debugCalls.length, 1)
  assert.equal(state.debugCalls[0]?.namespaces, 'vowen:check')
  assert.match(
    String(state.debugCalls[0]?.args[0]),
    /every dispatcher matcher covers its bundled hooks/,
  )

  // 4. Clean pass with --quiet
  state.debugCalls = []
  process.argv = ['node', 'dispatch-matchers-cover-hook-tools.mts', '--quiet']
  main()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.debugCalls, [])
})
