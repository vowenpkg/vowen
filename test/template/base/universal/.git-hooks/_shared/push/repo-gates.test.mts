import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.repoGatesMocks')
const realRuntimeUrl = new URL(
  '../../../../../../../template/base/universal/.git-hooks/_shared/runtime.mts',
  import.meta.url,
).href
const realTypecheckCacheUrl = new URL(
  '../../../../../../../template/base/universal/.git-hooks/_shared/typecheck-cache.mts',
  import.meta.url,
).href
const realFixerLockUrl = new URL(
  '../../../../../../../.vowen/scripts/process/fixer-lock.mts',
  import.meta.url,
).href

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'warn'
  message: string
}

interface SpawnCall {
  args: readonly string[] | undefined
  command: string
  options: Record<string, unknown> | undefined
}

interface LockResult {
  acquired: boolean
  holder?: { pid: number; script: string; since: string }
  release?: () => void
}

interface RepoGatesMockState {
  acquireFixerLock: (lockFile: string, script: string) => LockResult
  cacheDir: string
  debugMessages: string[]
  gitLinesHandler: (...args: string[]) => string[]
  logs: LogEntry[]
  pollMs: number
  showOutputCalls: Array<{ output: string; status: number | null }>
  showResultCalls: number
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args?: readonly string[],
    options?: Record<string, unknown>,
  ) => { status: number | null; stderr: string | null; stdout: string | null }
  timeoutMs: number
}

const mockState: RepoGatesMockState = {
  acquireFixerLock: () => ({ acquired: true, release: () => {} }),
  cacheDir: os.tmpdir(),
  debugMessages: [],
  gitLinesHandler: () => [],
  logs: [],
  pollMs: 1,
  showOutputCalls: [],
  showResultCalls: 0,
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stderr: '', stdout: '' }),
  timeoutMs: 2,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:repo-gates-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { normalizePath } from ${JSON.stringify(realRuntimeUrl)}
          const state = globalThis[Symbol.for('vowen.test.repoGatesMocks')]
          export { normalizePath }
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
          export function getDefaultLogger() {
            return {
              error: (...args) => state.logs.push({ level: 'error', message: args.map(String).join(' ') }),
              fail: (...args) => state.logs.push({ level: 'fail', message: args.map(String).join(' ') }),
              info: (...args) => state.logs.push({ level: 'info', message: args.map(String).join(' ') }),
              warn: (...args) => state.logs.push({ level: 'warn', message: args.map(String).join(' ') }),
            }
          }
        `,
      }
    }
    if (url === 'mock:repo-gates-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.repoGatesMocks')]
          export const gitLines = (...args) => state.gitLinesHandler(...args)
        `,
      }
    }
    if (url === 'mock:repo-gates-check-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.repoGatesMocks')]
          export function debugCheck(...args) {
            state.debugMessages.push(args.map(String).join(' '))
          }
          export function showCheckOutput(status, output) {
            state.showOutputCalls.push({ status, output })
          }
          export function showCheckResult(result) {
            state.showResultCalls += 1
            state.showOutputCalls.push({
              status: result.status,
              output: String(result.stdout ?? '') + String(result.stderr ?? ''),
            })
          }
        `,
      }
    }
    if (url === 'mock:repo-gates-typecheck-cache') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import {
            dirtyEntry,
            readTypecheckVerdict,
            typecheckCacheKey,
            waitForTypecheckTurn as realWait,
            writeTypecheckVerdict,
          } from ${JSON.stringify(realTypecheckCacheUrl)}
          const state = globalThis[Symbol.for('vowen.test.repoGatesMocks')]
          export { dirtyEntry, readTypecheckVerdict, typecheckCacheKey, writeTypecheckVerdict }
          export function waitForTypecheckTurn(deps) {
            return realWait(deps, state.timeoutMs, state.pollMs)
          }
        `,
      }
    }
    if (url === 'mock:repo-gates-fixer-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { fixerLockPath } from ${JSON.stringify(realFixerLockUrl)}
          const state = globalThis[Symbol.for('vowen.test.repoGatesMocks')]
          export { fixerLockPath }
          export function acquireFixerLock(lockFile, script) {
            return state.acquireFixerLock(lockFile, script)
          }
        `,
      }
    }
    if (url === 'mock:repo-gates-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.repoGatesMocks')]
          export const VOWEN_TYPE_SCRIPT = 'scripts/vowen/type.mts'
          export const TYPECHECK_CACHE_DIR = state.cacheDir
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/template/base/universal/.git-hooks/_shared/push/repo-gates.mts',
      )
    ) {
      if (specifier === '../runtime.mts') {
        return { shortCircuit: true, url: 'mock:repo-gates-runtime' }
      }
      if (specifier === '../git.mts') {
        return { shortCircuit: true, url: 'mock:repo-gates-git' }
      }
      if (specifier === '../check-output.mts') {
        return { shortCircuit: true, url: 'mock:repo-gates-check-output' }
      }
      if (specifier === '../typecheck-cache.mts') {
        return { shortCircuit: true, url: 'mock:repo-gates-typecheck-cache' }
      }
      if (
        specifier === '../../../../../../.vowen/scripts/process/fixer-lock.mts'
      ) {
        return { shortCircuit: true, url: 'mock:repo-gates-fixer-lock' }
      }
      if (specifier === '../../../../../../.vowen/scripts/paths.mts') {
        return { shortCircuit: true, url: 'mock:repo-gates-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { writeTypecheckVerdict } = await import(realTypecheckCacheUrl)

function resetMocks(cacheDir: string): void {
  mockState.acquireFixerLock = () => ({ acquired: true, release: () => {} })
  mockState.cacheDir = cacheDir
  mockState.debugMessages.length = 0
  mockState.gitLinesHandler = () => []
  mockState.logs.length = 0
  mockState.pollMs = 1
  mockState.showOutputCalls.length = 0
  mockState.showResultCalls = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stderr: '', stdout: '' })
  mockState.timeoutMs = 2
}

const tempCacheRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-repo-gates-cache-'),
)
mockState.cacheDir = tempCacheRoot
const {
  checkSubmodules,
  parseTypeErrorFiles,
  pushedRangeFiles,
  readDirtyFiles,
  scanDispatchDrift,
  scanSoakAnnotations,
  scanTypeCheck,
  splitTypeErrorBlame,
} =
  await import('../../../../../../../template/base/universal/.git-hooks/_shared/push/repo-gates.mts')

function setupCheckout(
  dir: string,
  options?: { withGen?: boolean; withTsc?: boolean },
): void {
  writeFileSync(path.join(dir, 'package.json'), '{}\n')
  mkdirSync(path.join(dir, '.config', 'vowen'), { recursive: true })
  writeFileSync(
    path.join(dir, '.config', 'vowen', 'tsconfig.check.json'),
    '{}\n',
  )
  if (options?.withTsc !== false) {
    mkdirSync(path.join(dir, 'node_modules', 'typescript', 'bin'), {
      recursive: true,
    })
    writeFileSync(
      path.join(dir, 'node_modules', 'typescript', 'bin', 'tsc'),
      '',
    )
  }
  if (options?.withGen) {
    mkdirSync(path.join(dir, 'scripts', 'vowen', 'gen'), { recursive: true })
    writeFileSync(
      path.join(dir, 'scripts', 'vowen', 'gen', 'hook-dispatch.mts'),
      '',
    )
  }
}

function captureStderr(fn: () => number): { result: number; stderr: string } {
  const chunks: string[] = []
  const origWrite = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  }) as typeof process.stderr.write
  try {
    const result = fn()
    return { result, stderr: chunks.join('') }
  } finally {
    process.stderr.write = origWrite
  }
}

test.after(() => {
  rmSync(tempCacheRoot, { recursive: true, force: true })
})

test('checkSubmodules passes without .gitmodules, handles clean/uninit, and blocks drifted/conflicted submodules', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-submodules-'))
  const origCwd = process.cwd()
  t.after(() => {
    process.chdir(origCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  resetMocks(tempCacheRoot)

  assert.equal(checkSubmodules(), 0)

  writeFileSync(path.join(dir, '.gitmodules'), '')
  mockState.gitLinesHandler = () => [
    '',
    ' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa sub/ok (v1.0)',
    '-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb sub/uninit',
  ]
  assert.equal(checkSubmodules(), 0)
  assert.deepEqual(mockState.debugMessages, [
    'Checking submodules are pristine…',
    'All submodules pristine',
  ])

  resetMocks(tempCacheRoot)
  mockState.gitLinesHandler = () => [
    '+cccccccccccccccccccccccccccccccccccccccc sub/drifted',
    'Udddddddddddddddddddddddddddddddddddddddd sub/conflict',
    '+eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
  ]
  assert.equal(checkSubmodules(), 3)
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('sub/drifted'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('sub/conflict'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('<unknown>'),
    ),
    true,
  )
})

test('scanSoakAnnotations handles missing, unreadable, valid, singular, and >5 hits', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-'))
  const origCwd = process.cwd()
  t.after(() => {
    process.chdir(origCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  resetMocks(tempCacheRoot)

  // Missing pnpm-workspace.yaml
  assert.equal(scanSoakAnnotations(), 0)

  // Directory at pnpm-workspace.yaml causes readFileSync to throw EISDIR
  mkdirSync(path.join(dir, 'pnpm-workspace.yaml'))
  assert.equal(scanSoakAnnotations(), 0)
  rmSync(path.join(dir, 'pnpm-workspace.yaml'), {
    recursive: true,
    force: true,
  })

  // Valid annotated soak-exclude
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'minimumReleaseAgeExclude:',
      '  # published: 2026-01-01 | removable: 2026-01-08',
      '  - pkg@1.0.0',
    ].join('\n'),
  )
  assert.equal(scanSoakAnnotations(), 0)

  // 1 missing annotation -> singular "entry"
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    ['minimumReleaseAgeExclude:', '  - pkg@1.0.0'].join('\n'),
  )
  assert.equal(scanSoakAnnotations(), 1)
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('1 soak-bypass entry '),
    ),
    true,
  )

  // 6 missing annotations -> plural "entries", truncated to 5 lines
  resetMocks(tempCacheRoot)
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'minimumReleaseAgeExclude:',
      '  - p1@1.0.0',
      '  - p2@1.0.0',
      '  - p3@1.0.0',
      '  - p4@1.0.0',
      '  - p5@1.0.0',
      '  - p6@1.0.0',
    ].join('\n'),
  )
  assert.equal(scanSoakAnnotations(), 6)
  assert.equal(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('6 soak-bypass entries '),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      l => l.level === 'info' && l.message.includes('p6@1.0.0'),
    ),
    false,
  )
})

test('parseTypeErrorFiles, splitTypeErrorBlame, readDirtyFiles, and pushedRangeFiles behave accurately', () => {
  resetMocks(tempCacheRoot)
  assert.deepEqual(
    parseTypeErrorFiles(
      [
        'src\\b.mts(10,2): error TS2322: nope',
        'src/a.mts(1,1): error TS1005: missing',
        'src/b.mts(12,3): error TS2345: duplicate file',
        'unrelated warning line',
      ].join('\r\n'),
    ),
    ['src/a.mts', 'src/b.mts'],
  )

  // Empty pushedFiles forces all errors to block conservatively
  assert.deepEqual(
    splitTypeErrorBlame(['src/a.mts'], new Set(['src/a.mts']), new Set()),
    { blocking: ['src/a.mts'], foreign: [] },
  )
  assert.deepEqual(
    splitTypeErrorBlame(
      ['src/foreign.mts', 'src/owned-dirty.mts', 'src/clean.mts'],
      new Set(['src/foreign.mts', 'src/owned-dirty.mts']),
      new Set(['src/owned-dirty.mts']),
    ),
    {
      blocking: ['src/owned-dirty.mts', 'src/clean.mts'],
      foreign: ['src/foreign.mts'],
    },
  )

  mockState.gitLinesHandler = (...args) => {
    if (args[0] === 'status') {
      return [
        '   ',
        ' M src/mod.mts',
        '?? src\\untracked.mts',
        'R  src/old.mts -> src/new.mts',
      ]
    }
    if (args[0] === 'diff') {
      return ['', '  src/mod.mts  ', 'src\\extra.mts']
    }
    return []
  }
  assert.deepEqual([...readDirtyFiles()].toSorted(), [
    'src/mod.mts',
    'src/new.mts',
    'src/untracked.mts',
  ])
  assert.deepEqual(pushedRangeFiles(['a..b', 'b..c']), [
    'src/mod.mts',
    'src/extra.mts',
  ])
})

test('scanTypeCheck skips non-vowen repos and fails closed when tsc is missing', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-typecheck-gate-'))
  const origCwd = process.cwd()
  t.after(() => {
    process.chdir(origCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  resetMocks(tempCacheRoot)

  // No package.json
  assert.equal(scanTypeCheck(), 0)

  // package.json present, no tsconfig.check.json
  writeFileSync(path.join(dir, 'package.json'), '{}\n')
  assert.equal(scanTypeCheck(), 0)

  // Both present, missing tsc
  setupCheckout(dir, { withTsc: false })
  assert.equal(scanTypeCheck(), 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('TypeScript compiler is missing'),
    ),
    true,
  )
})

test('scanTypeCheck runs dispatch gen, computes cache key with dirty stats, caches verdicts, and skips caching busy exit 75', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-typecheck-cache-'))
  const origCwd = process.cwd()
  t.after(() => {
    process.chdir(origCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  setupCheckout(dir, { withGen: true })
  writeFileSync(path.join(dir, 'present.mts'), 'export const x = 1\n')

  // 1. Busy exit code 75 is NOT written to cache and returns 1 (no TS errors)
  resetMocks(tempCacheRoot)
  mockState.gitLinesHandler = (...args) => {
    if (args[0] === 'status') {
      return [' M present.mts', ' D missing.mts']
    }
    if (args[0] === 'rev-parse') {
      return []
    }
    return []
  }
  let released = 0
  mockState.acquireFixerLock = () => ({
    acquired: true,
    release: () => {
      released += 1
    },
  })
  mockState.spawnHandler = (_cmd, args) => {
    if (args?.[0] === 'scripts/vowen/type.mts') {
      return { status: null, stderr: null, stdout: null }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  const busyRun = captureStderr(() => scanTypeCheck())
  assert.equal(busyRun.result, 1)
  assert.equal(busyRun.stderr, '\n')
  assert.equal(released, 1)
  assert.equal(mockState.spawnCalls.length, 2)

  // Override status to 75 specifically
  resetMocks(tempCacheRoot)
  mockState.gitLinesHandler = (...args) =>
    args[0] === 'rev-parse' ? ['deadbeef'] : []
  mockState.spawnHandler = (_cmd, args) => {
    if (args?.[0] === 'scripts/vowen/type.mts') {
      return { status: 75, stderr: 'busy', stdout: '' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  const busy75 = captureStderr(() => scanTypeCheck())
  assert.equal(busy75.result, 1)
  assert.equal(busy75.stderr, 'busy\n')

  // 2. Passing run writes to cache, and second call reuses cached verdict
  resetMocks(tempCacheRoot)
  mockState.gitLinesHandler = (...args) =>
    args[0] === 'rev-parse' ? ['cafebabe'] : []
  mockState.spawnHandler = (_cmd, args) => {
    if (args?.[0] === 'scripts/vowen/type.mts') {
      return { status: 0, stderr: '', stdout: 'ok\n' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(scanTypeCheck(), 0)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.showOutputCalls, [{ output: 'ok\n', status: 0 }])

  // Second run hits cache -> only dispatch gen spawns, type script does not
  resetMocks(tempCacheRoot)
  mockState.gitLinesHandler = (...args) =>
    args[0] === 'rev-parse' ? ['cafebabe'] : []
  assert.equal(scanTypeCheck(), 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(
    mockState.debugMessages.includes(
      'Type check: reusing the verdict for this exact tree.',
    ),
    true,
  )
})

test('scanTypeCheck handles contended fixer lock: retry acquisition, peer-finished cache hit, and timeout fallback', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-typecheck-lock-'))
  const origCwd = process.cwd()
  t.after(() => {
    process.chdir(origCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  setupCheckout(dir, { withGen: false })

  // Case A: First lock fails, retry succeeds and releases the retried lock
  resetMocks(tempCacheRoot)
  mockState.gitLinesHandler = (...args) =>
    args[0] === 'rev-parse' ? ['sha-lock-a'] : []
  let acquireAttempts = 0
  let retryReleased = 0
  mockState.acquireFixerLock = () => {
    acquireAttempts += 1
    if (acquireAttempts === 1) {
      return {
        acquired: false,
        holder: { pid: 999, script: 'peer', since: '2026-01-01' },
      }
    }
    return {
      acquired: true,
      release: () => {
        retryReleased += 1
      },
    }
  }
  assert.equal(scanTypeCheck(), 0)
  assert.equal(acquireAttempts, 2)
  assert.equal(retryReleased, 1)

  // Case B: Lock stays held, peer writes verdict while waiter polls -> peer-finished returns peer verdict
  resetMocks(tempCacheRoot)
  mockState.timeoutMs = 500
  mockState.gitLinesHandler = (...args) =>
    args[0] === 'rev-parse' ? ['sha-lock-b'] : []
  const { typecheckCacheKey: realKey } = await import(realTypecheckCacheUrl)
  const keyB = realKey('sha-lock-b', [])
  let lockCallsB = 0
  mockState.acquireFixerLock = () => {
    lockCallsB += 1
    if (lockCallsB === 2) {
      writeTypecheckVerdict(tempCacheRoot, keyB, {
        output: 'peer ok\n',
        status: 0,
      })
    }
    return {
      acquired: false,
      holder: { pid: 999, script: 'peer', since: '2026-01-01' },
    }
  }
  assert.equal(scanTypeCheck(), 0)
  assert.equal(mockState.spawnCalls.length, 0)
  assert.deepEqual(mockState.showOutputCalls, [
    { output: 'peer ok\n', status: 0 },
  ])

  // Case C: Lock stays held past deadline -> timeout runs typecheck without held lock
  resetMocks(tempCacheRoot)
  mockState.timeoutMs = 2
  mockState.pollMs = 1
  mockState.gitLinesHandler = (...args) =>
    args[0] === 'rev-parse' ? ['sha-lock-c'] : []
  mockState.acquireFixerLock = () => ({
    acquired: false,
    holder: { pid: 999, script: 'peer', since: '2026-01-01' },
  })
  assert.equal(scanTypeCheck(), 0)
  assert.equal(mockState.spawnCalls.length, 1)
})

test('scanTypeCheck blames foreign vs blocking errors across pushed ranges', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-typecheck-blame-'))
  const origCwd = process.cwd()
  t.after(() => {
    process.chdir(origCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  setupCheckout(dir)

  // Only foreign dirty errors -> warns and allows push (returns 0)
  resetMocks(path.join(tempCacheRoot, 'blame1'))
  mockState.gitLinesHandler = (...args) => {
    if (args[0] === 'rev-parse') {
      return ['sha-blame-1']
    }
    if (args[0] === 'status') {
      return [' M src/foreign.mts']
    }
    if (args[0] === 'diff') {
      return ['src/pushed.mts']
    }
    return []
  }
  mockState.spawnHandler = () => ({
    status: 1,
    stderr: '',
    stdout: 'src/foreign.mts(5,1): error TS2304: Cannot find name x.\n',
  })
  const foreignOnly = captureStderr(() => scanTypeCheck(['a..b']))
  assert.equal(foreignOnly.result, 0)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('1 file(s) with errors, all in uncommitted work'),
    ),
    true,
  )

  // Mix of blocking + foreign errors -> fails (returns 1) and prints Note about foreign
  resetMocks(path.join(tempCacheRoot, 'blame2'))
  mockState.gitLinesHandler = (...args) => {
    if (args[0] === 'rev-parse') {
      return ['sha-blame-2']
    }
    if (args[0] === 'status') {
      return [' M src/foreign.mts']
    }
    if (args[0] === 'diff') {
      return ['src/pushed.mts']
    }
    return []
  }
  mockState.spawnHandler = () => ({
    status: 1,
    stderr: '',
    stdout: [
      'src/pushed.mts(2,1): error TS2322: bad',
      'src/foreign.mts(5,1): error TS2304: foreign',
    ].join('\n'),
  })
  const mixed = captureStderr(() => scanTypeCheck(['a..b']))
  assert.equal(mixed.result, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('1 further file(s) with errors are uncommitted'),
    ),
    true,
  )
})

test('scanDispatchDrift skips non-vowen repos and gates on dispatch-table check exit code', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dispatch-drift-'))
  const origCwd = process.cwd()
  t.after(() => {
    process.chdir(origCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  resetMocks(tempCacheRoot)

  assert.equal(scanDispatchDrift(), 0)
  assert.equal(mockState.spawnCalls.length, 0)

  mkdirSync(path.join(dir, 'template', 'base', 'universal'), {
    recursive: true,
  })
  mockState.spawnHandler = () => ({ status: 0, stderr: '', stdout: 'clean' })
  assert.equal(scanDispatchDrift(), 0)
  assert.equal(mockState.showResultCalls, 1)

  resetMocks(tempCacheRoot)
  mockState.spawnHandler = () => ({ status: 1, stderr: 'stale', stdout: '' })
  assert.equal(scanDispatchDrift(), 1)
  assert.equal(mockState.showResultCalls, 1)
  assert.equal(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Hook dispatch table is stale'),
    ),
    true,
  )
})
