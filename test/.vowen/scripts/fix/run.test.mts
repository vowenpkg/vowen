import assert from 'node:assert/strict'
import {
  existsSync,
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
import test, { after, afterEach } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  FixCommand,
  FixContext,
  FixStep,
} from '../../../../.vowen/scripts/fix/plan.mts'

interface RunMockState {
  defaultRoot: string
  failLogs: string[]
  forceDryRun: boolean
  isWin32: boolean
  modifiedFiles: string[]
  rangeCalls: Array<{ range: string; cwd?: string | undefined }>
  rangeFiles: string[]
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnCode: number | null
  stagedFiles: string[]
  untrackedFiles: string[]
}

const DEFAULT_ROOT = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-fix-run-default-'),
)
const MOCK_KEY = Symbol.for('vowen.test.fix.run')
const state: RunMockState = {
  defaultRoot: DEFAULT_ROOT,
  failLogs: [],
  forceDryRun: false,
  isWin32: false,
  modifiedFiles: [],
  rangeCalls: [],
  rangeFiles: [],
  spawnCalls: [],
  spawnCode: 0,
  stagedFiles: [],
  untrackedFiles: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const RUN_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'fix/run.mts')).href
const PLATFORM_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'constants/platform.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const FORMAT_SCOPE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'lint/format-scope.mts'),
).href
const GIT_FILES_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'test-runner/git-files.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const PLAN_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'fix/plan.mts')).href

const MOCK_BY_TARGET = new Map<string, { mockUrl: string; source: string }>([
  [
    PLATFORM_URL,
    {
      mockUrl: 'mock:fix-run-platform',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.run')]
export function isWin32() {
  return state.isWin32
}
`,
    },
  ],
  [
    CHILD_PROCESS_URL,
    {
      mockUrl: 'mock:fix-run-child-process',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.run')]
export async function spawn(command, args, options) {
  state.spawnCalls.push({ command, args, options })
  return { code: state.spawnCode }
}
`,
    },
  ],
  [
    FORMAT_SCOPE_URL,
    {
      mockUrl: 'mock:fix-run-format-scope',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.run')]
export function getModifiedFiles() {
  return state.modifiedFiles
}
export function getRangeFiles(range, options) {
  state.rangeCalls.push({ range, cwd: options?.cwd })
  return state.rangeFiles
}
export function getStagedFiles() {
  return state.stagedFiles
}
`,
    },
  ],
  [
    GIT_FILES_URL,
    {
      mockUrl: 'mock:fix-run-git-files',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.run')]
export function getUntrackedFiles() {
  return state.untrackedFiles
}
`,
    },
  ],
  [
    PATHS_URL,
    {
      mockUrl: 'mock:fix-run-paths',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.run')]
export const REPO_ROOT = state.defaultRoot
`,
    },
  ],
  [
    SCRIPT_OUTPUT_URL,
    {
      mockUrl: 'mock:fix-run-script-output',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.run')]
export function getScriptLogger() {
  return {
    fail(message) {
      state.failLogs.push(message)
    },
  }
}
export function scriptStdio(stdio) {
  return stdio
}
`,
    },
  ],
  [
    PLAN_URL,
    {
      mockUrl: 'mock:fix-run-plan',
      source: `
import * as real from '${PLAN_URL}'
const state = globalThis[Symbol.for('vowen.test.fix.run')]
export const orderFixSteps = real.orderFixSteps
export const shouldSkipCleanScope = real.shouldSkipCleanScope
export function parseFixContext(domain, argv, root, options) {
  const ctx = real.parseFixContext(domain, argv, root, options)
  return state.forceDryRun ? { ...ctx, dryRun: true } : ctx
}
`,
    },
  ],
])

const MOCK_BY_URL = new Map(
  [...MOCK_BY_TARGET.values()].map(entry => [entry.mockUrl, entry.source]),
)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      const entry = MOCK_BY_TARGET.get(resolved.url)
      if (entry) {
        return { ...resolved, shortCircuit: true, url: entry.mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = MOCK_BY_URL.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(DEFAULT_ROOT, { force: true, recursive: true })
})

const { executeFixSteps, fixExitCode, fixReceiptPath, runDomainFix, runFix } =
  await import('../../../../.vowen/scripts/fix/run.mts')

afterEach(() => {
  state.failLogs = []
  state.forceDryRun = false
  state.isWin32 = false
  state.modifiedFiles = []
  state.rangeCalls = []
  state.rangeFiles = []
  state.spawnCalls = []
  state.spawnCode = 0
  state.stagedFiles = []
  state.untrackedFiles = []
})

function makeContext(
  root: string,
  overrides: Partial<FixContext> = {},
): FixContext {
  return {
    all: false,
    args: [],
    domain: 'fix',
    dryRun: false,
    files: [],
    jsOnly: false,
    noAi: false,
    ownedFileHashes: {},
    ownedFiles: [],
    repoOnly: false,
    root,
    scope: 'modified',
    ...overrides,
  }
}

test('fixExitCode validates integer range 1..255 and defaults to 1', () => {
  assert.equal(fixExitCode({ code: 42 }), 42)
  assert.equal(fixExitCode({ code: 255 }), 255)
  assert.equal(fixExitCode({ code: 0 }), 1)
  assert.equal(fixExitCode({ code: -1 }), 1)
  assert.equal(fixExitCode({ code: 256 }), 1)
  assert.equal(fixExitCode({ code: 1.5 }), 1)
  assert.equal(fixExitCode({ code: '2' }), 1)
  assert.equal(fixExitCode(null), 1)
  assert.equal(fixExitCode('error'), 1)
})

test('fixReceiptPath resolves receipt under .cache/vowen/fix', () => {
  assert.equal(
    fixReceiptPath('/repo', 'lint'),
    path.join('/repo', '.cache', 'vowen', 'fix', 'lint.json'),
  )
})

test('executeFixSteps runs default command runner for node and pnpm across platforms', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-run-cmd-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  state.spawnCode = 0
  state.isWin32 = false
  const receipt = await executeFixSteps(makeContext(root), [
    {
      command: { args: ['script.mts'], command: 'node' },
      id: 'node:repair',
      phase: 'repair',
    },
    {
      command: { args: ['run', 'build'], command: 'pnpm' },
      id: 'pnpm:build',
      phase: 'build',
    },
  ])

  assert.equal(receipt.exitCode, 0)
  assert.equal(state.spawnCalls.length, 2)
  assert.equal(state.spawnCalls[0]?.command, process.execPath)
  assert.equal(state.spawnCalls[0]?.options.shell, false)
  assert.equal(state.spawnCalls[1]?.command, 'pnpm')
  assert.equal(state.spawnCalls[1]?.options.shell, false)

  state.spawnCalls = []
  state.isWin32 = true
  state.spawnCode = null
  const winReceipt = await executeFixSteps(
    makeContext(root, { domain: 'lint' }),
    [
      {
        command: { args: ['run', 'check'], command: 'pnpm' },
        id: 'pnpm:repair',
        phase: 'repair',
      },
    ],
  )
  assert.equal(state.spawnCalls[0]?.options.shell, true)
  assert.equal(winReceipt.exitCode, 1)
  assert.equal(state.failLogs.length, 1)
  assert.match(state.failLogs[0]!, /rerun lint:fix/)
})

test('executeFixSteps handles recovery, verify failure, missingHandler, skipped dependencies, and artifacts', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-run-exec-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  const recoveredReceipt = await executeFixSteps(makeContext(root), [
    {
      id: 'lint:repair',
      outputs: ['dist/a.txt'],
      phase: 'repair',
      run: () => 2,
    },
    {
      id: 'gen:step',
      outputs: ['dist/gen.txt'],
      phase: 'generate',
      run: () => 0,
    },
    {
      id: 'lint:verify',
      phase: 'verify',
      run: () => 0,
      verifies: ['lint:repair'],
    },
  ])
  assert.equal(recoveredReceipt.exitCode, 0)
  assert.deepEqual(recoveredReceipt.generatedArtifacts, ['dist/gen.txt'])
  assert.equal(recoveredReceipt.missingHandlers, undefined)

  const missingHandler = {
    checkId: 'missing-check',
    locations: ['a.ts'],
    reason: 'missing handler',
    suggestedHandler: 'scripts/repo/fix/index.mts',
  }
  const blockedReceipt = await executeFixSteps(makeContext(root), [
    {
      id: 'missing:repair',
      missingHandler,
      phase: 'repair',
    },
    {
      dependsOn: ['missing:repair'],
      id: 'after:repair',
      phase: 'repair',
      run: () => 0,
    },
    {
      id: 'final:verify',
      phase: 'verify',
      run: () => 3,
    },
  ])
  assert.equal(blockedReceipt.exitCode, 3)
  assert.deepEqual(blockedReceipt.missingHandlers, [missingHandler])
  assert.deepEqual(blockedReceipt.steps[1], {
    blockedBy: 'missing:repair',
    exitCode: 0,
    id: 'after:repair',
    phase: 'repair',
    skipped: true,
  })
  assert.match(state.failLogs[0]!, /Where: final:verify.*rerun fix/)
})

test('executeFixSteps stops on invalid exit code, thrown errors, ownership drift, prepareWrites error, exit 75, and build failure', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-run-stop-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  const invalidExitReceipt = await executeFixSteps(makeContext(root), [
    { id: 'bad:exit', phase: 'repair', run: () => 300 },
    { id: 'never:runs', phase: 'verify', run: () => 0 },
  ])
  assert.equal(invalidExitReceipt.exitCode, 1)
  assert.deepEqual(
    invalidExitReceipt.steps.map(s => s.id),
    ['bad:exit'],
  )
  assert.match(state.failLogs[0]!, /Invalid exit status for bad:exit/)

  state.failLogs = []
  const thrownReceipt = await executeFixSteps(makeContext(root), [
    {
      id: 'throws:code',
      phase: 'repair',
      run: () => {
        throw Object.assign(new Error('boom'), { code: 42 })
      },
    },
  ])
  assert.equal(thrownReceipt.exitCode, 42)
  assert.match(state.failLogs[0]!, /boom/)

  state.failLogs = []
  const ownershipReceipt = await executeFixSteps(
    makeContext(root, {
      ownedFileHashes: { 'missing.ts': 'abc123' },
      ownedFiles: ['missing.ts'],
    }),
    [{ id: 'step:one', phase: 'repair', run: () => 0 }],
  )
  assert.equal(ownershipReceipt.exitCode, 1)
  assert.match(state.failLogs[0]!, /Repair ownership changed/)

  state.failLogs = []
  const prepErrorReceipt = await executeFixSteps(makeContext(root), [
    {
      id: 'prep:fail',
      phase: 'repair',
      prepareWrites: () => {
        throw Object.assign(new Error('bad plan'), { code: 23 })
      },
      run: () => 0,
    },
    { id: 'after:prep', phase: 'verify', run: () => 0 },
  ])
  assert.equal(prepErrorReceipt.exitCode, 23)
  assert.equal(prepErrorReceipt.steps.length, 1)

  state.failLogs = []
  const lockExitReceipt = await executeFixSteps(makeContext(root), [
    { id: 'child:locked', phase: 'repair', run: () => 75 },
    { id: 'after:locked', phase: 'verify', run: () => 0 },
  ])
  assert.equal(lockExitReceipt.exitCode, 75)
  assert.equal(lockExitReceipt.steps.length, 1)
  assert.match(state.failLogs[0]!, /Saw exit 75/)

  state.failLogs = []
  const buildFailReceipt = await executeFixSteps(makeContext(root), [
    { id: 'build:prepare', phase: 'build', run: () => 4 },
    { id: 'after:build', phase: 'verify', run: () => 0 },
  ])
  assert.equal(buildFailReceipt.exitCode, 4)
  assert.equal(buildFailReceipt.steps.length, 1)
  assert.match(state.failLogs[0]!, /Where: build:prepare/)
})

test('runFix covers scope discovery modes, mirror filtering, empty scope, lock contention, and receipt saving', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-run-main-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  const emptyReceipt = await runFix('format', [], { root })
  assert.equal(emptyReceipt.exitCode, 0)
  assert.deepEqual(emptyReceipt.planned, [])

  state.modifiedFiles = ['.vowen/scripts/x.mts', 'src/mod.ts']
  const seenCommands: FixCommand[] = []
  const modReceipt = await runFix('lint', [], {
    root,
    run: async cmd => {
      seenCommands.push(cmd)
      return 0
    },
  })
  assert.equal(modReceipt.exitCode, 0)
  assert.deepEqual(modReceipt.files, ['src/mod.ts'])
  assert.ok(seenCommands.length > 0)
  const savedLint = JSON.parse(
    readFileSync(fixReceiptPath(root, 'lint'), 'utf8'),
  ) as { exitCode: number; files: string[] }
  assert.equal(savedLint.exitCode, 0)
  assert.deepEqual(savedLint.files, ['src/mod.ts'])

  state.stagedFiles = ['src/staged.ts']
  const stagedReceipt = await runFix('format', ['--staged'], {
    root,
    run: async () => 0,
    save: () => {},
  })
  assert.deepEqual(stagedReceipt.files, ['src/staged.ts'])

  state.rangeFiles = ['src/ranged.ts']
  const rangeReceipt = await runFix('format', ['--range=HEAD~1..HEAD'], {
    root,
    run: async () => 0,
    save: () => {},
  })
  assert.deepEqual(rangeReceipt.files, ['src/ranged.ts'])
  assert.deepEqual(state.rangeCalls, [{ cwd: root, range: 'HEAD~1..HEAD' }])

  const explicitReceipt = await runFix('format', ['src/explicit.ts'], {
    root,
    run: async () => 0,
    save: () => {},
  })
  assert.deepEqual(explicitReceipt.files, ['src/explicit.ts'])

  const explicitFilesOptReceipt = await runFix('format', [], {
    files: ['src/override.ts'],
    root,
    run: async () => 0,
    save: () => {},
  })
  assert.deepEqual(explicitFilesOptReceipt.files, ['src/override.ts'])

  const lockedReceipt = await runFix('fix', ['--all'], {
    acquire: () => ({
      acquired: false,
      holder: {
        pid: 12_345,
        script: '.vowen/scripts/fix.mts',
        since: '2026-11-29T00:00:00Z',
      },
    }),
    root,
    steps: () => [{ id: 's:1', phase: 'repair', run: () => 0 }],
  })
  assert.equal(lockedReceipt.exitCode, 75)
  assert.deepEqual(lockedReceipt.planned, ['s:1'])
  assert.match(state.failLogs[0]!, /Repair lock unavailable/)
})

test('runFix loads repo steps, missing handlers, and handles repoSteps override', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-run-repo-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  writeFileSync(path.join(root, 'src.ts'), 'export const x = 1\n')
  mkdirSync(path.join(root, 'scripts', 'repo', 'fix'), { recursive: true })
  const repoEntry = path.join(root, 'scripts', 'repo', 'fix', 'index.mts')
  writeFileSync(
    repoEntry,
    `export const fixSteps = [
  {
    id: 'repo:custom',
    phase: 'repair',
    files: ['src.ts'],
    run: () => 0,
  },
]
export async function missingHandlers() {
  return [
    {
      checkId: 'repo-missing',
      locations: ['src.ts'],
      reason: 'needs handler',
      suggestedHandler: 'scripts/repo/fix/index.mts',
    },
  ]
}
`,
  )

  const withMissing = await runFix('fix', ['src.ts'], {
    root,
    run: async () => 0,
    steps: () => [],
  })
  assert.equal(withMissing.exitCode, 1)
  assert.equal(withMissing.missingHandlers?.length, 1)
  assert.deepEqual(withMissing.planned, ['repo:custom'])

  const cleanRoot = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-fix-run-repo-clean-'),
  )
  t.after(() => rmSync(cleanRoot, { force: true, recursive: true }))
  writeFileSync(path.join(cleanRoot, 'src.ts'), 'export const x = 1\n')
  mkdirSync(path.join(cleanRoot, 'scripts', 'repo', 'fix'), { recursive: true })
  writeFileSync(
    path.join(cleanRoot, 'scripts', 'repo', 'fix', 'index.mts'),
    `export const fixSteps = [
  {
    id: 'repo:ok',
    phase: 'repair',
    files: ['src.ts'],
    run: () => 0,
  },
]
export async function missingHandlers() {
  return []
}
`,
  )
  const cleanRepo = await runFix('fix', ['src.ts'], {
    root: cleanRoot,
    run: async () => 0,
    steps: () => [],
  })
  assert.equal(cleanRepo.exitCode, 0)
  assert.equal(cleanRepo.missingHandlers, undefined)

  const customRepoSteps = await runFix('fix', ['src.ts'], {
    repoSteps: async () => [
      { id: 'repo:override', phase: 'repair', run: () => 0 } satisfies FixStep,
    ],
    root,
    steps: () => [],
  })
  assert.equal(customRepoSteps.exitCode, 0)
  assert.deepEqual(customRepoSteps.planned, ['repo:override'])
})

test('runFix handles dryRun receipts with empty scope, plain domain, and repo preview extension', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-run-dry-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  state.forceDryRun = true
  const emptyDry = await runFix('format', [], { root })
  assert.equal(emptyDry.dryRun, true)
  assert.equal(emptyDry.exitCode, 0)
  assert.deepEqual(emptyDry.planned, [])

  const lintDry = await runFix('lint', ['src/a.ts'], { root })
  assert.equal(lintDry.dryRun, true)
  assert.equal(lintDry.repoExtension, undefined)
  assert.deepEqual(lintDry.planned, ['lint:repair', 'lint:verify'])

  mkdirSync(path.join(root, 'scripts', 'repo', 'fix'), { recursive: true })
  const repoEntry = path.join(root, 'scripts', 'repo', 'fix', 'index.mts')
  writeFileSync(
    repoEntry,
    `export const fixPreview = [
  {
    id: 'repo:gen',
    phase: 'generate',
    selector: 'src/**',
    files: ['src/**'],
    outputs: ['out/gen.txt'],
  },
]
`,
  )
  const fixDry = await runFix('fix', ['src/a.ts'], { root })
  assert.equal(fixDry.dryRun, true)
  assert.equal(fixDry.repoExtension, repoEntry)
  assert.deepEqual(fixDry.generatedArtifacts, ['out/gen.txt'])
  assert.ok(fixDry.planned.includes('repo:gen'))
})

test('runDomainFix delegates to runFix with default REPO_ROOT and wraps ScriptResult', async () => {
  const result = await runDomainFix('format', [])
  assert.equal(result.exitCode, 0)
  assert.deepEqual((result.data as { domain: string }).domain, 'format')
  assert.equal(existsSync(fixReceiptPath(DEFAULT_ROOT, 'format')), false)
})
