import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

type TableVariant = 'excluded' | 'full' | 'snapshot'

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  errors: string[]
  excludedBundlePath: string
  fails: string[]
  hasHookSource: boolean
  hookBundlePath: string
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  snapshotBundlePath: string
  tableSources: Record<TableVariant, string>
  vowenHooksDir: string
}

const STATE_SYMBOL = Symbol.for('vowen.test.dispatchArtifactsAreRebuilt.state')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-dispatch-artifacts-rebuilt-'),
)

const state: MockState = {
  debugCalls: [],
  errors: [],
  excludedBundlePath: path.join(tempRoot, 'excluded.cjs'),
  fails: [],
  hasHookSource: true,
  hookBundlePath: path.join(tempRoot, 'hook.cjs'),
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  snapshotBundlePath: path.join(tempRoot, 'snapshot.cjs'),
  tableSources: {
    excluded: 'export const DISPATCH_TABLE = {}',
    full: 'export const DISPATCH_TABLE = {}',
    snapshot: 'export const DISPATCH_TABLE = {}',
  },
  vowenHooksDir: path.join(tempRoot, '.claude', 'hooks', 'vowen'),
}
globals[STATE_SYMBOL] = state

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchArtifactsAreRebuilt.state')
export const HOOK_BUNDLE_PATH = globalThis[sym].hookBundlePath
export const SNAPSHOT_BUNDLE_PATH = globalThis[sym].snapshotBundlePath
export const EXCLUDED_BUNDLE_PATH = globalThis[sym].excludedBundlePath
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const genHookDispatchMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchArtifactsAreRebuilt.state')
export const VOWEN_HOOKS_DIR = globalThis[sym].vowenHooksDir
export function generateDispatchTableSource(_dir, variant) {
  return globalThis[sym].tableSources[variant]
}
`)}`

const vowenSourcePresentMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchArtifactsAreRebuilt.state')
export function hasVowenHookSource() {
  return globalThis[sym].hasHookSource
}
`)}`

const debugMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchArtifactsAreRebuilt.state')
export function debugNs(namespaces, ...args) {
  globalThis[sym].debugCalls.push({ namespaces, args })
}
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchArtifactsAreRebuilt.state')
export function getScriptLogger() {
  return {
    log(m) { globalThis[sym].logs.push(String(m)) },
    error(m) { globalThis[sym].errors.push(String(m)) },
    fail(m) { globalThis[sym].fails.push(String(m)) },
  }
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() { return true }
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dispatchArtifactsAreRebuilt.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/dispatch-artifacts-are-rebuilt.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === '../gen/hook-dispatch.mts') {
        return { shortCircuit: true, url: genHookDispatchMockUrl }
      }
      if (specifier === '../member/vowen-source-present.mts') {
        return { shortCircuit: true, url: vowenSourcePresentMockUrl }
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
  await import('../../../../.vowen/scripts/check/dispatch-artifacts-are-rebuilt.mts')

const {
  DISPATCH_ARTIFACT_SPECS,
  compareDispatchArtifactRouting,
  diffDispatchRouting,
  extractDispatchTableLiteral,
  main,
  parseDispatchRouting,
  scanDispatchArtifacts,
} = mod

after(() => {
  hook.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
})

function resetTempArtifacts(): void {
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(tempRoot, { recursive: true })
  state.debugCalls = []
  state.errors = []
  state.fails = []
  state.logs = []
  state.hasHookSource = true
  state.tableSources = {
    excluded: 'export const DISPATCH_TABLE = {}',
    full: 'export const DISPATCH_TABLE = {}',
    snapshot: 'export const DISPATCH_TABLE = {}',
  }
}

test('DISPATCH_ARTIFACT_SPECS lists full, snapshot, and excluded specs', () => {
  assert.equal(DISPATCH_ARTIFACT_SPECS.length, 3)
  assert.deepEqual(
    DISPATCH_ARTIFACT_SPECS.map(s => s.variant),
    ['full', 'snapshot', 'excluded'],
  )
})

test('extractDispatchTableLiteral handles named, unwrapped TS, fallback, invalid, and ambiguous tables', () => {
  // Parse error returns undefined
  assert.equal(
    extractDispatchTableLiteral('const DISPATCH_TABLE = {'),
    undefined,
  )

  // Non-variable statement skipped; named table with non-object initializer returns undefined
  assert.equal(
    extractDispatchTableLiteral(
      'function helper() {}\nconst DISPATCH_TABLE = helper()',
    ),
    undefined,
  )

  // Named exported table with TS `as` and `satisfies` unwrapping
  const directTs =
    'export const DISPATCH_TABLE = { PreToolUse: [] } as unknown satisfies Record<string, unknown>'
  assert.equal(extractDispatchTableLiteral(directTs), '{ PreToolUse: [] }')

  // Rollup-suffixed named table takes precedence over structural fallback
  const namedAndFallback = [
    'const other = { ...base, [dyn]: 1, PreToolUse: "not-array" }',
    'const partial = { PreToolUse: [1, { name: "x", check: fn }] }',
    'const fallback = { PreToolUse: [{ name: "fb", check: fn, tools: ["Bash"] }] }',
    'const DISPATCH_TABLE$1 = { Stop: [{ name: "named", check: fn, tools: void 0 }] }',
  ].join('\n')
  assert.equal(
    extractDispatchTableLiteral(namedAndFallback),
    '{ Stop: [{ name: "named", check: fn, tools: void 0 }] }',
  )

  // Ambiguous named tables return undefined
  assert.equal(
    extractDispatchTableLiteral(
      'const DISPATCH_TABLE = {}\nconst DISPATCH_TABLE$2 = {}',
    ),
    undefined,
  )

  // Single structural fallback (with string literal key `'PreToolUse'`) succeeds
  const singleFallback = `var t = { 'PreToolUse': [{ name: 'a', check: c, tools: undefined }] }`
  assert.equal(
    extractDispatchTableLiteral(singleFallback),
    `{ 'PreToolUse': [{ name: 'a', check: c, tools: undefined }] }`,
  )

  // Two structural fallbacks fail closed (undefined)
  const twoFallbacks = [
    'const a = { PreToolUse: [{ name: "a", check: c, tools: ["Bash"] }] }',
    'const b = { PreToolUse: [{ name: "b", check: c, tools: ["Edit"] }] }',
  ].join('\n')
  assert.equal(extractDispatchTableLiteral(twoFallbacks), undefined)

  // Zero tables return undefined
  assert.equal(extractDispatchTableLiteral('const plain = { a: 1 }'), undefined)
})

test('parseDispatchRouting parses events, tool arrays, and wildcard tools', () => {
  assert.equal(parseDispatchRouting('const x = 1'), undefined)

  const tableText = `
    export const DISPATCH_TABLE = {
      'PreToolUse': [
        { name: 'hook-a', check: fnA, tools: ['Bash', "Edit", \`Write\`, ] },
        { name: 'hook-b', check: fnB, tools: void 0 },
        { name: 'hook-c', check: fnC, tools: void0 },
      ],
      Stop: [
        { name: 'hook-d', check: fnD, tools: undefined },
        { name: 'hook-e', check: fnE, tools: null },
        { name: 'hook-f', check: fnF, tools: [] },
      ],
    }
  `
  assert.deepEqual(parseDispatchRouting(tableText), [
    { event: 'PreToolUse', name: 'hook-a', tools: 'Bash,Edit,Write' },
    { event: 'PreToolUse', name: 'hook-b', tools: '*' },
    { event: 'PreToolUse', name: 'hook-c', tools: '*' },
    { event: 'Stop', name: 'hook-d', tools: '*' },
    { event: 'Stop', name: 'hook-e', tools: '*' },
    { event: 'Stop', name: 'hook-f', tools: '' },
  ])
})

test('diffDispatchRouting and compareDispatchArtifactRouting classify current, no-table, and stale', () => {
  const expected = [
    { event: 'PreToolUse', name: 'keep', tools: 'Bash' },
    { event: 'PreToolUse', name: 'changed-hook', tools: 'Bash,Edit' },
    { event: 'Stop', name: 'missing-hook', tools: '*' },
  ]
  const actual = [
    { event: 'PreToolUse', name: 'keep', tools: 'Bash' },
    { event: 'PreToolUse', name: 'changed-hook', tools: 'Bash' },
    { event: 'Stop', name: 'extra-hook', tools: '*' },
  ]
  assert.deepEqual(diffDispatchRouting(expected, actual), {
    changed: ['PreToolUse/changed-hook (tools Bash != Bash,Edit)'],
    extra: ['Stop/extra-hook'],
    missing: ['Stop/missing-hook'],
  })

  assert.deepEqual(
    compareDispatchArtifactRouting({
      artifactText: 'const x = 1',
      moduleSuffix: '_shared/dispatch-table.generated.mts',
      tableSource: 'export const DISPATCH_TABLE = {}',
    }),
    {
      diff: { changed: [], extra: [], missing: [] },
      status: 'no-table',
    },
  )

  const sameTable = `export const DISPATCH_TABLE = { PreToolUse: [{ name: 'a', check: f, tools: ['Bash'] }] }`
  assert.deepEqual(
    compareDispatchArtifactRouting({
      artifactText: sameTable,
      moduleSuffix: '_shared/dispatch-table.generated.mts',
      tableSource: sameTable,
    }),
    {
      diff: { changed: [], extra: [], missing: [] },
      status: 'current',
    },
  )

  // Unparseable tableSource falls back to expected=[] so artifact entries are reported as extra
  const unparseableExpected = compareDispatchArtifactRouting({
    artifactText: sameTable,
    moduleSuffix: '_shared/dispatch-table.generated.mts',
    tableSource: 'not a table',
  })
  assert.equal(unparseableExpected.status, 'stale')
  assert.deepEqual(unparseableExpected.diff.extra, ['PreToolUse/a'])
})

test('scanDispatchArtifacts skips absent files, accepts current ones, and formats no-table and stale failures', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-dispatch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const currentPath = path.join(dir, 'current.cjs')
  const noTablePath = path.join(dir, 'no-table.cjs')
  const stalePath = path.join(dir, 'stale.cjs')
  const absentPath = path.join(dir, 'absent.cjs')

  writeFileSync(
    currentPath,
    `export const DISPATCH_TABLE = { PreToolUse: [{ name: 'ok', check: f, tools: ['Bash'] }] }`,
  )
  writeFileSync(noTablePath, 'const nothingHere = 42')
  writeFileSync(
    stalePath,
    `export const DISPATCH_TABLE = {
      PreToolUse: [
        { name: 'changed', check: f, tools: ['Bash'] },
        { name: 'extra', check: f, tools: ['Read'] },
      ],
    }`,
  )

  const tableByVariant: Record<TableVariant, string> = {
    excluded: `export const DISPATCH_TABLE = {
      PreToolUse: [
        { name: 'changed', check: f, tools: ['Bash', 'Edit'] },
        { name: 'missing', check: f, tools: ['Write'] },
      ],
    }`,
    full: `export const DISPATCH_TABLE = { PreToolUse: [{ name: 'ok', check: f, tools: ['Bash'] }] }`,
    snapshot: 'export const DISPATCH_TABLE = {}',
  }

  const result = scanDispatchArtifacts({
    artifacts: [
      {
        artifactPath: absentPath,
        moduleSuffix: '_shared/absent.mts',
        variant: 'full',
      },
      {
        artifactPath: currentPath,
        moduleSuffix: '_shared/current.mts',
        variant: 'full',
      },
      {
        artifactPath: noTablePath,
        moduleSuffix: '_shared/no-table.mts',
        variant: 'snapshot',
      },
      {
        artifactPath: stalePath,
        moduleSuffix: '_shared/stale.mts',
        variant: 'excluded',
      },
    ],
    repoRoot: dir,
    tableSourceFor: variant => tableByVariant[variant],
  })

  assert.equal(result.present, 3)
  assert.equal(result.failures.length, 2)
  assert.match(result.failures[0]!, /Where: no-table\.cjs/)
  assert.match(result.failures[0]!, /no inlined _shared\/no-table\.mts/)
  assert.match(result.failures[1]!, /Where: stale\.cjs/)
  assert.match(result.failures[1]!, /missing routing : PreToolUse\/missing/)
  assert.match(result.failures[1]!, /stale routing   : PreToolUse\/extra/)
  assert.match(
    result.failures[1]!,
    /changed routing : PreToolUse\/changed \(tools Bash != Bash,Edit\)/,
  )
})

test('main handles bundle-only, empty artifacts, current artifacts, stale artifacts, --quiet, and runMain wiring', t => {
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  // 1. Bundle-only member without --quiet
  resetTempArtifacts()
  state.hasHookSource = false
  process.argv = ['node', 'dispatch-artifacts-are-rebuilt.mts']
  assert.equal(state.runMainCalls[0]!.fn(), 0)
  assert.equal(state.logs.length, 1)
  assert.match(state.logs[0]!, /bundle-only/)

  // 2. Bundle-only member with --quiet
  resetTempArtifacts()
  state.hasHookSource = false
  process.argv = ['node', 'dispatch-artifacts-are-rebuilt.mts', '--quiet']
  assert.equal(main(), 0)
  assert.deepEqual(state.logs, [])

  // 3. Hook source present, zero built artifacts, without --quiet
  resetTempArtifacts()
  process.argv = ['node', 'dispatch-artifacts-are-rebuilt.mts']
  assert.equal(main(), 0)
  assert.equal(state.logs.length, 1)
  assert.match(state.logs[0]!, /no built dispatch artifacts here/)

  // 4. Hook source present, current built artifact, without --quiet
  resetTempArtifacts()
  const validTable = `export const DISPATCH_TABLE = { PreToolUse: [{ name: 'h', check: f, tools: ['Bash'] }] }`
  state.tableSources.full = validTable
  writeFileSync(state.hookBundlePath, validTable, 'utf8')
  process.argv = ['node', 'dispatch-artifacts-are-rebuilt.mts']
  assert.equal(main(), 0)
  assert.equal(state.debugCalls.length, 1)
  assert.equal(state.debugCalls[0]?.namespaces, 'vowen:check')
  assert.match(
    String(state.debugCalls[0]?.args[0]),
    /1 built dispatch artifact\(s\) carry the current routing/,
  )

  // 5. Hook source present, current built artifact, with --quiet
  state.debugCalls = []
  state.logs = []
  process.argv = ['node', 'dispatch-artifacts-are-rebuilt.mts', '--quiet']
  assert.equal(main(), 0)
  assert.deepEqual(state.debugCalls, [])
  assert.deepEqual(state.logs, [])

  // 6. Stale built artifact fails with reportStale output
  resetTempArtifacts()
  state.tableSources.full = validTable
  writeFileSync(state.hookBundlePath, 'const unrelated = 1', 'utf8')
  process.argv = ['node', 'dispatch-artifacts-are-rebuilt.mts']
  assert.equal(main(), 1)
  assert.equal(state.fails.length, 1)
  assert.match(state.fails[0]!, /STALE routing/)
  assert.equal(state.errors.length, 2)
  assert.match(state.errors[0]!, /hook\.cjs/)
  assert.match(state.errors[1]!, /Fix:   rebuild the chain, in order:/)
})
