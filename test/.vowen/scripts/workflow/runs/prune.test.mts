import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import { createBackoff } from '../../../../../.vowen/scripts/process/backoff.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface PruneMockState {
  logs: LogEntry[]
  repoRoot: string
  runCapture?:
    | ((
        cmd: string,
        args: string[],
        cwd: string,
      ) => Promise<{ code: number; stdout: string }>)
    | undefined
  runCaptureCalls: CaptureCall[]
  sleepCalls: number[]
}

const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-prune-test-'))
test.after(() => rmSync(tempRepoRoot, { recursive: true, force: true }))

const MOCK_KEY = Symbol.for('vowen.workflow.runs.prune.test.mocks')
const mockState: PruneMockState = {
  logs: [],
  repoRoot: tempRepoRoot,
  runCaptureCalls: [],
  sleepCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const PRUNE_PATH = path.join(SCRIPTS_DIR, 'workflow/runs/prune.mts')
const PRUNE_URL = pathToFileURL(PRUNE_PATH).href
const MOCK_QUERY = '?workflow-prune-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import process from 'node:process'
const state = globalThis[Symbol.for('vowen.workflow.runs.prune.test.mocks')]
export function getScriptArgs(options = {}) {
  const argv = options.argv ?? process.argv.slice(2)
  return argv.filter(arg => arg !== '--json')
}
export function getScriptLogger() {
  return {
    info(message) { state.logs.push({ level: 'info', message: String(message) }) },
    log(message) { state.logs.push({ level: 'log', message: String(message) }) },
    warn(message) { state.logs.push({ level: 'warn', message: String(message) }) },
    error(message) { state.logs.push({ level: 'error', message: String(message) }) },
    fail(message) { state.logs.push({ level: 'fail', message: String(message) }) },
    success(message) { state.logs.push({ level: 'success', message: String(message) }) },
  }
}
`,
  ],
  [
    `${scriptUrl('promises/timers.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.workflow.runs.prune.test.mocks')]
export async function sleep(ms) {
  state.sleepCalls.push(ms)
}
`,
  ],
  [
    `${scriptUrl('process/backoff.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.workflow.runs.prune.test.mocks')]
export function createBackoff(ms, options = {}) {
  const factor = options.factor ?? 2
  const maxMs = options.maxMs ?? Number.POSITIVE_INFINITY
  const sleeper =
    options.sleeper ??
    (async delay => {
      state.sleepCalls.push(delay)
    })
  let delayMs = ms
  return {
    currentMs() {
      return delayMs
    },
    reset() {
      delayMs = ms
    },
    async wait() {
      await sleeper(delayMs)
      delayMs = Math.min(delayMs * factor, maxMs)
    },
  }
}
`,
  ],
  [
    `${scriptUrl('registry/shared.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.workflow.runs.prune.test.mocks')]
export async function runCapture(cmd, args, cwd) {
  state.runCaptureCalls.push({ cmd, args: [...args], cwd })
  if (!state.runCapture) {
    throw new Error('Unexpected unmocked runCapture: ' + cmd + ' ' + args.join(' '))
  }
  return state.runCapture(cmd, args, cwd)
}
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.workflow.runs.prune.test.mocks')]
export const REPO_ROOT = state.repoRoot
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PRUNE_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const prune =
  await import('../../../../../.vowen/scripts/workflow/runs/prune.mts')

async function withArgv<T>(args: string[], fn: () => Promise<T>): Promise<T> {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  process.argv = ['node', PRUNE_PATH, ...args]
  process.exitCode = undefined
  try {
    return await fn()
  } finally {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  }
}

function apiEndpoint(args: readonly string[]): string {
  return args.find(arg => arg.startsWith('/repos/')) ?? ''
}

function resetRosterDir(): string {
  const rosterDir = path.join(
    tempRepoRoot,
    '.claude',
    'skills',
    'vowen',
    '_shared',
  )
  rmSync(path.join(tempRepoRoot, '.claude'), { recursive: true, force: true })
  return rosterDir
}

test.beforeEach(() => {
  mockState.logs.length = 0
  mockState.runCapture = undefined
  mockState.runCaptureCalls.length = 0
  mockState.sleepCalls.length = 0
  resetRosterDir()
})

test('parsePruneKeepMarker parses valid markers and rejects missing or overflow values', () => {
  assert.equal(prune.parsePruneKeepMarker('name: CI\non: push\n'), undefined)
  assert.equal(
    prune.parsePruneKeepMarker('name: poll\n  #  PRUNE:  keep=2 \non: push\n'),
    2,
  )
  assert.equal(prune.parsePruneKeepMarker('# prune: keep=0'), 0)
  assert.equal(
    prune.parsePruneKeepMarker(`# prune: keep=${'9'.repeat(400)}`),
    undefined,
  )
})

test('globToRegExp and buildPurgeMatcher match paths and names case-insensitively', () => {
  const re = prune.globToRegExp('gh-audit-*.yml?v=[1]+(a)')
  assert.equal(re.test('GH-AUDIT-foo.yml?v=[1]+(a)'), true)
  assert.equal(re.test('gh-audit-foo.ymlXv=1a'), false)

  const match = prune.buildPurgeMatcher(['dynamic/dependabot/', 'gh-audit-*'])
  assert.equal(
    match({
      id: 1,
      name: 'Dependabot Updates',
      path: 'dynamic/dependabot/dependabot-updates',
    }),
    true,
  )
  assert.equal(
    match({
      id: 2,
      name: 'GH-Audit-Daily',
      path: '.github/workflows/audit.yml',
    }),
    true,
  )
  assert.equal(
    match({ id: 3, name: 'CI', path: '.github/workflows/ci.yml' }),
    false,
  )
})

test('retention helpers resolve days, keep counts, cutoffs, and effective keep', () => {
  assert.equal(prune.resolveRetentionDays(undefined), 15)
  assert.equal(prune.resolveRetentionDays('7'), 7)
  assert.equal(prune.resolveRetentionDays('0'), 15)
  assert.equal(prune.resolveRetentionDays('-3'), 15)
  assert.equal(prune.resolveRetentionDays('nope'), 15)

  assert.equal(prune.resolveKeepCount('0'), 0)
  assert.equal(prune.resolveKeepCount('12'), 12)
  assert.equal(prune.resolveKeepCount('-1'), undefined)
  assert.equal(prune.resolveKeepCount('1.5'), undefined)
  assert.equal(prune.resolveKeepCount('abc'), undefined)

  const now = 1_700_000_000_000
  assert.equal(prune.computeCutoff(2, now), now - 2 * 86_400_000)

  assert.equal(prune.resolveEffectiveKeep(2, 20), 2)
  assert.equal(prune.resolveEffectiveKeep(30, 10), 10)
  assert.equal(prune.resolveEffectiveKeep(5, undefined), 5)
  assert.equal(prune.resolveEffectiveKeep(undefined, 8), 8)
  assert.equal(prune.resolveEffectiveKeep(undefined, undefined), undefined)
})

test('selectDoomedRunIds and selectRunsToDelete enforce purged, absent, orphaned, keep, and cutoff rules', () => {
  const runs = [
    { id: 101, workflowId: 1, createdAt: 1000 },
    { id: 102, workflowId: 1, createdAt: 3000 },
    { id: 103, workflowId: 1, createdAt: 2000 },
    { id: 104, workflowId: 1, createdAt: 500 },
    { id: 201, workflowId: 2, createdAt: 5000 },
    { id: 301, workflowId: 3, createdAt: 5000 },
    { id: 401, workflowId: 4, createdAt: 5000 },
  ]
  const statusById = new Map<number, 'absent' | 'present' | 'purged'>([
    [1, 'present'],
    [2, 'purged'],
    [3, 'absent'],
  ])

  const groupDoomed = prune.selectDoomedRunIds(
    [
      { id: 10, workflowId: 1, createdAt: 4000 },
      { id: 11, workflowId: 1, createdAt: 3000 },
      { id: 12, workflowId: 1, createdAt: 1000 },
    ],
    { cutoff: 2000, keep: 2 },
  )
  assert.deepEqual(groupDoomed, [12])

  const doomed = prune.selectRunsToDelete(
    runs,
    statusById,
    { cutoff: 1500, keep: 5 },
    { keepById: new Map([[1, 2]]) },
  )
  // workflow 1 sorted: 102 (3000), 103 (2000), 101 (1000, beyond keep & expired), 104 (500)
  // workflows 2 (purged), 3 (absent), 4 (orphaned -> absent) lose all runs
  assert.deepEqual(doomed, [101, 104, 201, 301, 401])

  // Without options, policy.keep applies directly and cutoff can be undefined
  const withoutOpts = prune.selectRunsToDelete(
    [
      { id: 1, workflowId: 1, createdAt: 100 },
      { id: 2, workflowId: 1, createdAt: 200 },
    ],
    new Map([[1, 'present']]),
    { cutoff: undefined, keep: 1 },
  )
  assert.deepEqual(withoutOpts, [1])
})

test('resolveRepoSlug reads GITHUB_REPOSITORY or parses git remote origin', async () => {
  const fromEnv = await withEnv({ GITHUB_REPOSITORY: 'acme/from-env' }, () =>
    prune.resolveRepoSlug(),
  )
  assert.equal(fromEnv, 'acme/from-env')
  assert.equal(mockState.runCaptureCalls.length, 0)

  await withEnv({ GITHUB_REPOSITORY: undefined }, async () => {
    mockState.runCapture = async () => ({ code: 1, stdout: '' })
    assert.equal(await prune.resolveRepoSlug(), undefined)

    mockState.runCapture = async () => ({
      code: 0,
      stdout: 'https://github.com/acme/https-repo.git\n',
    })
    assert.equal(await prune.resolveRepoSlug(), 'acme/https-repo')

    mockState.runCapture = async () => ({
      code: 0,
      stdout: 'git@github.com:acme/ssh-repo.git',
    })
    assert.equal(await prune.resolveRepoSlug(), 'acme/ssh-repo')

    mockState.runCapture = async () => ({
      code: 0,
      stdout: 'https://gitlab.com/acme/other.git',
    })
    assert.equal(await prune.resolveRepoSlug(), undefined)
  })
})

test('gh API query helpers parse branches, workflow sources, presence, workflows, runs, and deletions', async t => {
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: '  main \n' }
    }
    if (args.includes('.content')) {
      return {
        code: 0,
        stdout: Buffer.from('# prune: keep=3\n', 'utf8').toString('base64'),
      }
    }
    if (args.includes('.sha')) {
      return { code: 0, stdout: 'abc123\n' }
    }
    if (endpoint.includes('/workflows')) {
      return {
        code: 0,
        stdout: [
          '',
          '10\t.github/workflows/ci.yml\tCI',
          'bad\t.github/workflows/ignored.yml\tIgnored',
          '11\t.github/workflows/noname.yml',
        ].join('\n'),
      }
    }
    if (endpoint.includes('/runs')) {
      return {
        code: 0,
        stdout: [
          '',
          '100\t10\t2026-01-01T00:00:00Z\tcompleted',
          '101\t10\t2026-01-02T00:00:00Z\tin_progress',
          '102\t10\tnot-a-date\tcompleted',
          'bad\t10\t2026-01-01T00:00:00Z\tcompleted',
        ].join('\n'),
      }
    }
    return { code: 0, stdout: '' }
  }

  assert.equal(await prune.resolveDefaultBranch('acme/app'), 'main')
  assert.equal(
    await prune.readWorkflowSource(
      'acme/app',
      '.github/workflows/ci.yml',
      'main',
    ),
    '# prune: keep=3\n',
  )
  assert.equal(
    await prune.sourceExistsOnBranch(
      'acme/app',
      '.github/workflows/ci.yml',
      'main',
    ),
    'present',
  )
  assert.deepEqual(await prune.listWorkflows('acme/app'), [
    { id: 10, name: 'CI', path: '.github/workflows/ci.yml' },
    { id: 11, name: '', path: '.github/workflows/noname.yml' },
  ])
  assert.deepEqual(await prune.listAllRuns('acme/app'), [
    {
      createdAt: Date.parse('2026-01-01T00:00:00Z'),
      id: 100,
      workflowId: 10,
    },
    { createdAt: 0, id: 102, workflowId: 10 },
  ])
  assert.equal(await prune.deleteRun('acme/app', 100), 'deleted')

  // Failure & edge branches
  mockState.runCapture = async (_cmd, args) => {
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: '   ' }
    }
    if (args.includes('.content')) {
      return { code: 1, stdout: '' }
    }
    if (args.includes('.sha')) {
      return { code: 1, stdout: '{"message":"Not Found","status":"404"}' }
    }
    if (args[1] === '-X') {
      return { code: 1, stdout: 'You have exceeded a secondary rate limit' }
    }
    return { code: 1, stdout: '' }
  }

  assert.equal(await prune.resolveDefaultBranch('acme/app'), undefined)
  assert.equal(
    await prune.readWorkflowSource(
      'acme/app',
      '.github/workflows/ci.yml',
      'main',
    ),
    undefined,
  )
  assert.equal(
    await prune.sourceExistsOnBranch(
      'acme/app',
      '.github/workflows/missing.yml',
      'main',
    ),
    'absent',
  )
  assert.equal(await prune.listWorkflows('acme/app'), undefined)
  assert.equal(await prune.listAllRuns('acme/app'), undefined)
  assert.equal(await prune.deleteRun('acme/app', 100), 'throttled')

  // Non-404 presence failure and non-throttled delete failure
  mockState.runCapture = async (_cmd, args) => {
    if (args.includes('.sha')) {
      return { code: 1, stdout: '{"status":"500"}' }
    }
    if (args[1] === '-X') {
      return { code: 1, stdout: 'Must have admin rights to Repository.' }
    }
    return { code: 0, stdout: '' }
  }
  assert.equal(
    await prune.sourceExistsOnBranch(
      'acme/app',
      '.github/workflows/err.yml',
      'main',
    ),
    'error',
  )
  assert.equal(await prune.deleteRun('acme/app', 100), 'failed')

  // Buffer.from throw catch in readWorkflowSource
  mockState.runCapture = async () => ({ code: 0, stdout: 'Zm9v' })
  t.mock.method(Buffer, 'from', () => {
    throw new Error('decode failed')
  })
  assert.equal(
    await prune.readWorkflowSource(
      'acme/app',
      '.github/workflows/ci.yml',
      'main',
    ),
    undefined,
  )
})

test('classifyWorkflowStatuses and collectWorkflowKeepCounts memoize across workflows and handle errors', async () => {
  const workflows = [
    { id: 1, name: 'Dependabot', path: 'dynamic/dependabot/updates' },
    { id: 2, name: 'CodeQL', path: 'dynamic/github-code-scanning/codeql' },
    { id: 3, name: 'CI', path: '.github/workflows/ci.yml' },
    { id: 4, name: 'CI Dup', path: '.github/workflows/ci.yml' },
    { id: 5, name: 'Old', path: '.github/workflows/old.yml' },
  ]
  const presenceByPath = new Map<string, 'absent' | 'error' | 'present'>()
  const purgeMatch = prune.buildPurgeMatcher(['dynamic/dependabot/'])

  let shaCalls = 0
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.sha')) {
      shaCalls += 1
      if (endpoint.includes('old.yml')) {
        return { code: 1, stdout: '{"status":"404"}' }
      }
      return { code: 0, stdout: 'sha123' }
    }
    if (args.includes('.content')) {
      return {
        code: 0,
        stdout: Buffer.from('# prune: keep=4\n', 'utf8').toString('base64'),
      }
    }
    return { code: 0, stdout: '' }
  }

  const statusById = await prune.classifyWorkflowStatuses({
    branch: 'main',
    presenceByPath,
    purgeMatch,
    repo: 'acme/app',
    workflows,
  })
  assert.ok(statusById)
  assert.equal(shaCalls, 2) // ci.yml probed once, old.yml once; dynamic/* skipped
  assert.deepEqual(
    [...statusById.entries()],
    [
      [1, 'purged'],
      [2, 'present'],
      [3, 'present'],
      [4, 'present'],
      [5, 'absent'],
    ],
  )

  const keepByPath = new Map<string, number | undefined>()
  const keepById = await prune.collectWorkflowKeepCounts({
    branch: 'main',
    keepByPath,
    repo: 'acme/app',
    statusById,
    workflows,
  })
  assert.deepEqual(
    [...keepById.entries()],
    [
      [3, 4],
      [4, 4],
    ],
  )
  // Subsequent pass with cached undefined (no marker) skips re-reading source
  keepByPath.set('.github/workflows/no-marker.yml', undefined)
  const keepSecond = await prune.collectWorkflowKeepCounts({
    branch: 'main',
    keepByPath,
    repo: 'acme/app',
    statusById: new Map([[6, 'present']]),
    workflows: [
      { id: 6, name: 'NoMarker', path: '.github/workflows/no-marker.yml' },
    ],
  })
  assert.equal(keepSecond.size, 0)

  // Error on source presence probe aborts classification
  mockState.runCapture = async () => ({ code: 1, stdout: '{"status":"502"}' })
  const failed = await prune.classifyWorkflowStatuses({
    branch: 'main',
    presenceByPath: new Map(),
    purgeMatch,
    repo: 'acme/app',
    workflows: [{ id: 9, name: 'Err', path: '.github/workflows/err.yml' }],
  })
  assert.equal(failed, undefined)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Could not verify'),
    ),
  )
})

test('sweepDoomedRuns paces deletions, logs every 25th, retries throttles, and counts refusals', async () => {
  const doomed = Array.from({ length: 26 }, (_, i) => i + 1)
  let throttledOnce = false
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (endpoint.endsWith('/runs/2') && !throttledOnce) {
      throttledOnce = true
      return { code: 1, stdout: 'secondary rate limit' }
    }
    if (endpoint.endsWith('/runs/26')) {
      return { code: 1, stdout: 'permission denied' }
    }
    return { code: 0, stdout: '' }
  }

  const res = await prune.sweepDoomedRuns({ doomed, repo: 'acme/app' })
  assert.deepEqual(res, { deleted: 25, refused: 1 })
  assert.equal(mockState.sleepCalls.length, 26) // 25 paces (1500ms) + 1 throttle wait (15000ms)
  assert.ok(mockState.sleepCalls.includes(15_000))
  assert.ok(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('throttled at 1'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('deleted 25/26'),
    ),
  )
})

test('awaitRefusedGrace resets on progress and gives up after REFUSED_RETRIES dry rounds', async () => {
  const sleeps: number[] = []
  const grace = createBackoff(180_000, {
    sleeper: async ms => {
      sleeps.push(ms)
    },
  })

  assert.equal(
    await prune.awaitRefusedGrace({
      deleted: 1,
      dryRounds: 2,
      grace,
      refused: 2,
      repo: 'acme/app',
    }),
    0,
  )
  assert.equal(
    await prune.awaitRefusedGrace({
      deleted: 0,
      dryRounds: 0,
      grace,
      refused: 0,
      repo: 'acme/app',
    }),
    0,
  )

  const round1 = await prune.awaitRefusedGrace({
    deleted: 0,
    dryRounds: 0,
    grace,
    refused: 3,
    repo: 'acme/app',
  })
  assert.equal(round1, 1)
  const round2 = await prune.awaitRefusedGrace({
    deleted: 0,
    dryRounds: 1,
    grace,
    refused: 3,
    repo: 'acme/app',
  })
  assert.equal(round2, 2)
  assert.deepEqual(sleeps, [180_000, 360_000])

  const round3 = await prune.awaitRefusedGrace({
    deleted: 0,
    dryRounds: 2,
    grace,
    refused: 3,
    repo: 'acme/app',
  })
  assert.equal(round3, undefined)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('still refused after 3'),
    ),
  )
})

test('pruneRepo handles API failures, dry-run, multi-round convergence, refusal exhaustion, and MAX_PASSES', async () => {
  const baseConfig = {
    dryRun: false,
    policy: { cutoff: undefined, keep: 1 },
    purgeMatch: prune.buildPurgeMatcher([]),
  }

  // 1. Default branch failure
  mockState.runCapture = async () => ({ code: 1, stdout: '' })
  assert.deepEqual(await prune.pruneRepo('acme/app', baseConfig), {
    deleted: 0,
    failed: 0,
    ok: false,
    planned: 0,
  })

  // 2. listWorkflows failure
  mockState.runCapture = async (_cmd, args) => {
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    return { code: 1, stdout: '' }
  }
  assert.deepEqual(await prune.pruneRepo('acme/app', baseConfig), {
    deleted: 0,
    failed: 0,
    ok: false,
    planned: 0,
  })

  // 3. classifyWorkflowStatuses error
  mockState.runCapture = async (_cmd, args) => {
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (apiEndpoint(args).endsWith('/actions/workflows')) {
      return { code: 0, stdout: '1\t.github/workflows/ci.yml\tCI' }
    }
    return { code: 1, stdout: '{"status":"500"}' }
  }
  mockState.logs.length = 0
  assert.deepEqual(await prune.pruneRepo('acme/app', baseConfig), {
    deleted: 0,
    failed: 0,
    ok: false,
    planned: 0,
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Could not verify'),
    ),
  )

  // 4. listAllRuns failure
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (endpoint.includes('/workflows')) {
      return { code: 0, stdout: '1\t.github/workflows/ci.yml\tCI' }
    }
    if (args.includes('.sha')) {
      return { code: 0, stdout: 'sha1' }
    }
    return { code: 1, stdout: '' }
  }
  assert.deepEqual(await prune.pruneRepo('acme/app', baseConfig), {
    deleted: 0,
    failed: 0,
    ok: false,
    planned: 0,
  })

  // 5. Dry-run plans deletions without deleting
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (endpoint.includes('/workflows')) {
      return { code: 0, stdout: '1\t.github/workflows/ci.yml\tCI' }
    }
    if (args.includes('.sha')) {
      return { code: 0, stdout: 'sha1' }
    }
    if (args.includes('.content')) {
      return { code: 0, stdout: '' }
    }
    if (endpoint.includes('/runs')) {
      return {
        code: 0,
        stdout: [
          '10\t1\t2026-01-01T00:00:00Z\tcompleted',
          '11\t1\t2026-01-02T00:00:00Z\tcompleted',
        ].join('\n'),
      }
    }
    throw new Error('should not delete in dry-run')
  }
  assert.deepEqual(
    await prune.pruneRepo('acme/app', { ...baseConfig, dryRun: true }),
    { deleted: 0, failed: 0, ok: true, planned: 1 },
  )

  // 6. Multi-round convergence: round 1 deletes 1 run, round 2 sees 0 doomed
  let runListPass = 0
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (endpoint.includes('/workflows')) {
      return { code: 0, stdout: '1\t.github/workflows/ci.yml\tCI' }
    }
    if (args.includes('.sha')) {
      return { code: 0, stdout: 'sha1' }
    }
    if (args.includes('.content')) {
      return { code: 0, stdout: '' }
    }
    if (endpoint.includes('/runs')) {
      runListPass += 1
      if (runListPass === 1) {
        return {
          code: 0,
          stdout: [
            '10\t1\t2026-01-01T00:00:00Z\tcompleted',
            '11\t1\t2026-01-02T00:00:00Z\tcompleted',
          ].join('\n'),
        }
      }
      return {
        code: 0,
        stdout: '11\t1\t2026-01-02T00:00:00Z\tcompleted',
      }
    }
    return { code: 0, stdout: '' }
  }
  assert.deepEqual(await prune.pruneRepo('acme/app', baseConfig), {
    deleted: 1,
    failed: 0,
    ok: true,
    planned: 0,
  })

  // 7. Refusal exhaustion breaks out with failed count
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (endpoint.includes('/workflows')) {
      return { code: 0, stdout: '1\t.github/workflows/ci.yml\tCI' }
    }
    if (args.includes('.sha')) {
      return { code: 0, stdout: 'sha1' }
    }
    if (args.includes('.content')) {
      return { code: 0, stdout: '' }
    }
    if (endpoint.includes('/runs') && args[1] !== '-X') {
      return {
        code: 0,
        stdout: [
          '10\t1\t2026-01-01T00:00:00Z\tcompleted',
          '11\t1\t2026-01-02T00:00:00Z\tcompleted',
        ].join('\n'),
      }
    }
    return { code: 1, stdout: 'refused' }
  }
  assert.deepEqual(await prune.pruneRepo('acme/app', baseConfig), {
    deleted: 0,
    failed: 1,
    ok: true,
    planned: 0,
  })

  // 8. MAX_PASSES reached while doomed runs remain
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (endpoint.includes('/workflows')) {
      return { code: 0, stdout: '1\t.github/workflows/ci.yml\tCI' }
    }
    if (args.includes('.sha')) {
      return { code: 0, stdout: 'sha1' }
    }
    if (args.includes('.content')) {
      return { code: 0, stdout: '' }
    }
    if (endpoint.includes('/runs') && args[1] !== '-X') {
      return {
        code: 0,
        stdout: [
          '10\t1\t2026-01-01T00:00:00Z\tcompleted',
          '11\t1\t2026-01-02T00:00:00Z\tcompleted',
        ].join('\n'),
      }
    }
    return { code: 0, stdout: '' }
  }
  const maxPassRes = await prune.pruneRepo('acme/app', baseConfig)
  assert.equal(maxPassRes.ok, false)
  assert.equal(maxPassRes.deleted, 49)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('after 50 rounds'),
    ),
  )
})

test('resolvePrunePolicy handles invalid-keep, defaults, days-only, and combined flags', () => {
  assert.deepEqual(prune.resolvePrunePolicy(undefined, 'bad'), {
    kind: 'invalid-keep',
    rawKeep: 'bad',
  })
  assert.deepEqual(prune.resolvePrunePolicy(undefined, undefined), {
    kind: 'resolved',
    policy: { cutoff: undefined, keep: 20 },
  })
  assert.deepEqual(prune.resolvePrunePolicy(undefined, '5'), {
    kind: 'resolved',
    policy: { cutoff: undefined, keep: 5 },
  })
  const daysOnly = prune.resolvePrunePolicy('10', undefined)
  assert.equal(daysOnly.kind, 'resolved')
  if (daysOnly.kind === 'resolved') {
    assert.equal(daysOnly.policy.keep, undefined)
    assert.equal(typeof daysOnly.policy.cutoff, 'number')
  }
})

test('main validates CLI flags, resolves targets, runs concurrent workers, and reports failures', async () => {
  // Invalid --keep
  await withArgv(['--keep', '-5'], async () => {
    await prune.main()
    assert.equal(process.exitCode, 1)
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Invalid --keep value'),
    ),
  )

  // Invalid --repo
  mockState.logs.length = 0
  await withArgv(['--repo', 'not-a-slug'], async () => {
    await prune.main()
    assert.equal(process.exitCode, 1)
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Invalid --repo value'),
    ),
  )

  // --all with missing vowen-repos.json
  mockState.logs.length = 0
  await withArgv(['--all'], async () => {
    await prune.main()
    assert.equal(process.exitCode, 1)
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('No vowen roster at'),
    ),
  )

  // Default repo resolution failure
  mockState.logs.length = 0
  await withEnv({ GITHUB_REPOSITORY: undefined }, async () => {
    mockState.runCapture = async () => ({ code: 1, stdout: '' })
    await withArgv([], async () => {
      await prune.main()
      assert.equal(process.exitCode, 1)
    })
  })
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Could not resolve owner/repo'),
    ),
  )

  // --repo + --days + --purge + --dry-run
  mockState.logs.length = 0
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (endpoint.includes('/workflows')) {
      return { code: 0, stdout: '1\t.github/workflows/ci.yml\tCI' }
    }
    if (args.includes('.sha')) {
      return { code: 0, stdout: 'sha1' }
    }
    if (args.includes('.content')) {
      return { code: 0, stdout: '' }
    }
    if (endpoint.includes('/runs')) {
      return { code: 0, stdout: '10\t1\t2020-01-01T00:00:00Z\tcompleted' }
    }
    return { code: 0, stdout: '' }
  }
  await withArgv(
    ['--repo', 'acme/app', '--days', '7', '--purge', 'legacy-*', '--dry-run'],
    async () => {
      await prune.main()
      assert.equal(process.exitCode, undefined)
    },
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('Dry-run: 1 listed run(s) would be deleted'),
    ),
  )

  // --all with 4 repos: one succeeds cleanly, one throws, one fails API, one has refused deletion
  const rosterDir = resetRosterDir()
  mkdirSync(rosterDir, { recursive: true })
  writeFileSync(
    path.join(rosterDir, 'vowen-repos.json'),
    JSON.stringify({
      repos: [
        { owner: 'acme', name: 'ok-repo' },
        { owner: 'acme', name: 'throw-repo' },
        { owner: 'acme', name: 'fail-repo' },
        { owner: 'acme', name: 'refused-repo' },
      ],
    }),
  )
  mockState.logs.length = 0
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (endpoint.includes('throw-repo')) {
      throw new Error('boom')
    }
    if (endpoint.includes('fail-repo')) {
      return { code: 1, stdout: '' }
    }
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (endpoint.includes('/workflows')) {
      return { code: 0, stdout: '1\t.github/workflows/ci.yml\tCI' }
    }
    if (args.includes('.sha')) {
      return { code: 0, stdout: 'sha1' }
    }
    if (args.includes('.content')) {
      return { code: 0, stdout: '' }
    }
    if (endpoint.includes('/runs') && args[1] !== '-X') {
      if (endpoint.includes('refused-repo')) {
        return {
          code: 0,
          stdout: [
            '1\t1\t2026-01-01T00:00:00Z\tcompleted',
            '2\t1\t2026-01-02T00:00:00Z\tcompleted',
          ].join('\n'),
        }
      }
      return { code: 0, stdout: '' }
    }
    return { code: 1, stdout: 'refused' }
  }
  await withArgv(['--all', '--keep', '1'], async () => {
    await prune.main()
    assert.equal(process.exitCode, 1)
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('[acme/throw-repo] boom'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('1 refused deletion'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes(
          'Pruning incomplete for acme/fail-repo and acme/throw-repo',
        ),
    ),
  )

  // Default detected repo via GITHUB_REPOSITORY without --repo / --all
  mockState.logs.length = 0
  mockState.runCapture = async (_cmd, args) => {
    const endpoint = apiEndpoint(args)
    if (args.includes('.default_branch')) {
      return { code: 0, stdout: 'main' }
    }
    if (endpoint.includes('/workflows')) {
      return { code: 0, stdout: '' }
    }
    if (endpoint.includes('/runs')) {
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }
  await withEnv({ GITHUB_REPOSITORY: 'acme/detected' }, async () => {
    await withArgv([], async () => {
      await prune.main()
      assert.equal(process.exitCode, undefined)
    })
  })
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message === 'Pruned 0 workflow run(s) across 1 repo(s).',
    ),
  )
})

test('CLI entrypoint responds to --describe --json under isMainModule without calling gh', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prune-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const res = spawnSync(
    process.execPath,
    [PRUNE_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(res.status, 0, res.stderr)
  const manifest = JSON.parse(res.stdout) as { name: string }
  assert.equal(manifest.name, 'prune.mts')
})
