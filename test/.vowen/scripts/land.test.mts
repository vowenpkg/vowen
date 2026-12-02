import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { StagedCommitResult } from '../../../.vowen/scripts/git/staged-commit.mts'
import type { GitPorcelainResult } from '../../../.vowen/scripts/git/porcelain.mts'
import type { CommitGroup } from '../../../.vowen/scripts/land.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface MockGitSyncResult {
  status: number | null
  stderr: string | Buffer | null
  stdout: string | Buffer | null
}

interface LandMockState {
  acquireGitMutex?:
    | ((cwd: string) => Promise<(() => Promise<void>) | undefined>)
    | undefined
  commitMessage?:
    | ((
        group: CommitGroup,
        aiSummary?: string | undefined,
        aiSubject?: string | undefined,
      ) => string)
    | undefined
  commitPaths?:
    | ((
        cwd: string,
        request: {
          body?: string | undefined
          message: string
          mutexHeldByCaller?: boolean | undefined
          paths: readonly string[]
        },
      ) => Promise<StagedCommitResult>)
    | undefined
  expandStagedRenameSources?:
    | ((cwd: string, paths: ReadonlySet<string>) => Set<string> | undefined)
    | undefined
  getScriptArgs?: (() => string[]) | undefined
  gitPorcelain?:
    | ((
        cwd: string,
        options?: { noRenames?: boolean; untrackedAll?: boolean },
      ) => GitPorcelainResult)
    | undefined
  gitSync?:
    | ((
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => MockGitSyncResult)
    | undefined
  logs: LogEntry[]
  odaiSubjects?:
    | ((
        cwd: string,
        groups: readonly CommitGroup[],
      ) => Promise<Map<string, string>>)
    | undefined
  reportCommitFailure?:
    | ((result: StagedCommitResult, paths: readonly string[]) => void)
    | undefined
  repoRoot?: string | undefined
  scriptStdio?: ((stdio: unknown) => unknown) | undefined
  setRepoRoot?: ((value: string) => void) | undefined
  spawnSync?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => { status: number | null })
    | undefined
  summarizeGroups?:
    | ((
        cwd: string,
        groups: readonly CommitGroup[],
      ) => Promise<Map<string, string>>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.land.test.mockState')
const LAND_PATH = new URL('../../../.vowen/scripts/land.mts', import.meta.url)
  .pathname
const LAND_URL = pathToFileURL(LAND_PATH).href
const MOCK_QUERY = '?vowen-land-mock'

function scriptUrl(relPath: string): string {
  return pathToFileURL(
    new URL(`../../../.vowen/scripts/${relPath}`, import.meta.url).pathname,
  ).href
}

const mockState: LandMockState = {
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export function getScriptArgs() {
  return state.getScriptArgs ? state.getScriptArgs() : []
}
export function scriptStdio(stdio) {
  return state.scriptStdio ? state.scriptStdio(stdio) : stdio
}
export function getScriptLogger() {
  const push = level => message => {
    state.logs.push({ level, message: String(message) })
  }
  return {
    info: push('info'),
    log: push('log'),
    warn: push('warn'),
    error: push('error'),
    fail: push('fail'),
    success: push('success'),
  }
}
`,
  ],
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export function spawnSync(command, args, options) {
  if (!state.spawnSync) {
    throw new Error('Unexpected unmocked spawnSync: ' + command)
  }
  return state.spawnSync(command, args, options)
}
`,
  ],
  [
    `${scriptUrl('git/exec.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export function gitSync(args, options) {
  if (!state.gitSync) {
    throw new Error('Unexpected unmocked gitSync: ' + args.join(' '))
  }
  return state.gitSync(args, options)
}
`,
  ],
  [
    `${scriptUrl('git/mutex.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export async function acquireGitMutex(cwd) {
  if (!state.acquireGitMutex) {
    throw new Error('Unexpected unmocked acquireGitMutex')
  }
  return state.acquireGitMutex(cwd)
}
`,
  ],
  [
    `${scriptUrl('git/staged-commit.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export async function commitPaths(cwd, request) {
  if (!state.commitPaths) {
    throw new Error('Unexpected unmocked commitPaths')
  }
  return state.commitPaths(cwd, request)
}
export function reportCommitFailure(result, paths) {
  if (state.reportCommitFailure) {
    state.reportCommitFailure(result, paths)
  }
}
`,
  ],
  [
    `${scriptUrl('git/porcelain.mts')}${MOCK_QUERY}`,
    `
export { parsePorcelain } from '${scriptUrl('git/porcelain.mts')}'
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export function gitPorcelain(cwd, options) {
  if (!state.gitPorcelain) {
    throw new Error('Unexpected unmocked gitPorcelain')
  }
  return state.gitPorcelain(cwd, options)
}
`,
  ],
  [
    `${scriptUrl('land-work/ai-summary.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export async function odaiSubjects(cwd, groups) {
  return state.odaiSubjects ? state.odaiSubjects(cwd, groups) : new Map()
}
export async function summarizeGroups(cwd, groups) {
  return state.summarizeGroups ? state.summarizeGroups(cwd, groups) : new Map()
}
`,
  ],
  [
    `${scriptUrl('land-work/message.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('land-work/message.mts')}'
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export function commitMessage(group, aiSummary, aiSubject) {
  return state.commitMessage
    ? state.commitMessage(group, aiSummary, aiSubject)
    : real.commitMessage(group, aiSummary, aiSubject)
}
`,
  ],
  [
    `${scriptUrl('land-work/renames.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export function expandStagedRenameSources(cwd, paths) {
  if (!state.expandStagedRenameSources) {
    throw new Error('Unexpected unmocked expandStagedRenameSources')
  }
  return state.expandStagedRenameSources(cwd, paths)
}
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.land.test.mockState')]
export let REPO_ROOT = state.repoRoot ?? '/nonexistent-vowen-test-root'
state.setRepoRoot = value => { REPO_ROOT = value }
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === LAND_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const land = await import('../../../.vowen/scripts/land.mts')

function resetMocks(): void {
  mockState.acquireGitMutex = undefined
  mockState.commitMessage = undefined
  mockState.commitPaths = undefined
  mockState.expandStagedRenameSources = undefined
  mockState.getScriptArgs = undefined
  mockState.gitPorcelain = undefined
  mockState.gitSync = undefined
  mockState.logs.length = 0
  mockState.odaiSubjects = undefined
  mockState.reportCommitFailure = undefined
  mockState.scriptStdio = undefined
  mockState.spawnSync = undefined
  mockState.summarizeGroups = undefined
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-land-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeCommitResult(
  overrides: Partial<StagedCommitResult> = {},
): StagedCommitResult {
  return {
    attempts: 1,
    committed: true,
    committedSha: 'a'.repeat(40),
    committedTree: 'b'.repeat(40),
    durationMs: 5,
    fixedPaths: [],
    timings: {
      candidate: 0,
      cleanup: 0,
      commitCommand: 1,
      identity: 1,
      lockWait: 0,
      staging: 1,
    },
    verification: 'unknown',
    ...overrides,
  }
}

test('isSourceArea, deriveScope, deriveType, and re-exports cover all scope/type variants', () => {
  assert.equal(typeof land.parsePorcelain, 'function')
  assert.equal(typeof land.isGenerated, 'function')
  assert.equal(typeof land.isUnmerged, 'function')
  assert.ok(Array.isArray(land.GENERATED_PATTERNS))

  assert.equal(land.isSourceArea('src\\index.ts'), true)
  assert.equal(land.isSourceArea('.claude/hooks/stop.mjs'), true)
  assert.equal(land.isSourceArea('packages/foo/a.ts'), true)
  assert.equal(land.isSourceArea('README.md'), false)
  assert.equal(land.isSourceArea('.vowen/scripts/land.mts'), false)

  assert.equal(
    land.deriveScope('template/base/universal/.claude/hooks/guard.mts'),
    'hooks',
  )
  assert.equal(land.deriveScope('.claude/skills/plan/SKILL.md'), 'skills')
  assert.equal(land.deriveScope('.claude/settings.json'), 'claude')
  assert.equal(land.deriveScope('.config/repo/vowen.json'), 'config')
  assert.equal(land.deriveScope('.github/workflows/ci.yml'), 'ci')
  assert.equal(land.deriveScope('docs/guide.md'), 'docs')
  assert.equal(land.deriveScope('.vowen/scripts/land.mts'), 'vowen')
  assert.equal(land.deriveScope('scripts/build.mts'), 'scripts')
  assert.equal(land.deriveScope('test/unit.test.mts'), 'test')
  assert.equal(land.deriveScope('packages/core/src/index.ts'), 'core')
  assert.equal(
    land.deriveScope('packages/@scope/pkg/src/index.ts'),
    '@scope/pkg',
  )
  assert.equal(land.deriveScope('README.md'), 'repo')
  assert.equal(land.deriveScope('src/index.ts'), 'src')
  assert.equal(land.deriveScope('dir.ext/file.ts'), 'dir')
  assert.equal(land.deriveScope('.hidden/file.ts'), 'repo')

  assert.equal(
    land.deriveType(['test/a.test.mts', 'packages/x/test/b.ts']),
    'test',
  )
  assert.equal(land.deriveType(['src/a.test.ts']), 'test')
  assert.equal(land.deriveType(['README.md', 'docs/api.txt']), 'docs')
  assert.equal(land.deriveType(['src/a.ts', 'test/a.test.ts']), 'chore')
})

test('groupPaths, splitGroupsPastDeletionFloor, partitionTree, and reportSkippedPartition', () => {
  resetMocks()

  const groups = land.groupPaths([
    'src/z.ts',
    'docs/b.md',
    'src/a.ts',
    'docs/a.md',
  ])
  assert.deepEqual(groups, [
    { paths: ['docs/a.md', 'docs/b.md'], scope: 'docs', type: 'docs' },
    { paths: ['src/a.ts', 'src/z.ts'], scope: 'src', type: 'chore' },
  ])

  const deletedPaths = new Set<string>()
  const fiftyOnePaths: string[] = []
  for (let i = 0; i < 51; i += 1) {
    const p = `src/del-${String(i).padStart(2, '0')}.ts`
    fiftyOnePaths.push(p)
    deletedPaths.add(p)
  }
  fiftyOnePaths.push('src/kept.ts')
  const split = land.splitGroupsPastDeletionFloor(
    [
      { paths: fiftyOnePaths, scope: 'src', type: 'chore' },
      { paths: [], scope: 'empty', type: 'chore' },
    ],
    deletedPaths,
  )
  assert.equal(split.length, 2)
  assert.equal(split[0]?.paths.length, 49)
  assert.equal(split[1]?.paths.length, 3)

  const outsidePaths = Array.from(
    { length: 12 },
    (_, i) => `outside-${String(i)}.txt`,
  )
  const partition = land.partitionTree([
    { path: 'vendor/lib/a.js', status: '??' },
    { path: 'packages/x/foo-bundled/b.js', status: '??' },
    { path: 'packages/x/dist/index.js', status: ' M' },
    { path: 'src/app.ts', status: ' M' },
    ...outsidePaths.map(p => ({ path: p, status: '??' })),
  ])
  assert.deepEqual(partition.landable, ['src/app.ts'])
  assert.deepEqual(partition.skippedPeerTree, [
    'vendor/lib/a.js',
    'packages/x/foo-bundled/b.js',
  ])
  assert.deepEqual(partition.skippedGenerated, ['packages/x/dist/index.js'])
  assert.deepEqual(partition.skippedOutsideSource, outsidePaths)

  land.reportSkippedPartition(partition, 'restricted')
  assert.equal(
    mockState.logs.some(l => l.level === 'warn'),
    false,
  )

  mockState.logs.length = 0
  land.reportSkippedPartition(partition, 'whole-tree')
  const warns = mockState.logs.filter(l => l.level === 'warn')
  // 1 summary line + capped at 10 path lines
  assert.equal(warns.length, 11)

  mockState.logs.length = 0
  land.reportSkippedPartition(
    {
      landable: [],
      skippedGenerated: [],
      skippedOutsideSource: [],
      skippedPeerTree: [],
    },
    'whole-tree',
  )
  assert.equal(mockState.logs.length, 0)
})

test('runFix and runsync handle empty, success, and non-zero exit cases', t => {
  resetMocks()
  const dir = makeTempDir(t)
  mockState.setRepoRoot?.(dir)

  assert.equal(land.runFix([]), true)

  const spawnCalls: Array<{
    args: readonly string[] | undefined
    cmd: string
  }> = []
  mockState.spawnSync = (cmd, args) => {
    spawnCalls.push({ args, cmd })
    return { status: 0 }
  }
  assert.equal(land.runFix(['src/a.ts']), true)
  assert.equal(spawnCalls[0]?.cmd, process.execPath)
  assert.deepEqual(spawnCalls[0]?.args, [
    '.vowen/scripts/lint.mts',
    '--fix',
    'src/a.ts',
  ])
  assert.equal(land.runsync(), true)
  assert.deepEqual(spawnCalls[1]?.args, ['scripts/repo/dogfood/fix.mts'])

  mockState.spawnSync = () => ({ status: 2 })
  assert.equal(land.runFix(['src/a.ts']), false)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('exit 2'),
    ),
  )
  assert.equal(land.runsync(), false)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('exited 2'),
    ),
  )
})

test('landGroupsUnderMutex handles mutex contention, success with/without fixes, and commit failures', async () => {
  resetMocks()

  const groupA: CommitGroup = {
    paths: ['src/a.ts'],
    scope: 'src',
    type: 'chore',
  }
  const groupB: CommitGroup = {
    paths: ['docs/b.md'],
    scope: 'docs',
    type: 'docs',
  }

  mockState.acquireGitMutex = async () => undefined
  const busy = await land.landGroupsUnderMutex({
    aiSubjects: new Map(),
    aiSummaries: new Map(),
    cwd: '/tmp/repo',
    groups: [groupA],
  })
  assert.equal(busy, false)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('another session holds'),
    ),
  )

  let released = 0
  mockState.logs.length = 0
  mockState.acquireGitMutex = async () => async () => {
    released += 1
  }
  const commitRequests: Array<{ body: string | undefined; message: string }> =
    []
  mockState.commitMessage = group =>
    group.scope === 'src'
      ? 'chore(src): single line'
      : 'docs(docs): subject\n\nbody line'
  mockState.commitPaths = async (_cwd, req) => {
    commitRequests.push({ body: req.body, message: req.message })
    if (req.paths[0] === 'src/a.ts') {
      return makeCommitResult({ fixedPaths: ['src/a.ts'] })
    }
    return makeCommitResult({ fixedPaths: [] })
  }
  const results: StagedCommitResult[] = []
  const ok = await land.landGroupsUnderMutex({
    aiSubjects: new Map(),
    aiSummaries: new Map(),
    cwd: '/tmp/repo',
    groups: [groupA, groupB],
    results,
  })
  assert.equal(ok, true)
  assert.equal(released, 1)
  assert.equal(results.length, 2)
  assert.deepEqual(commitRequests, [
    { body: undefined, message: 'chore(src): single line' },
    { body: 'body line', message: 'docs(docs): subject' },
  ])
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message.includes('lint-fixed 1 path(s)'),
    ),
  )
  assert.equal(mockState.logs.filter(l => l.level === 'success').length, 2)

  // Missing sha/tree or committed=false triggers reportCommitFailure and returns false.
  mockState.logs.length = 0
  let reportedFailures = 0
  mockState.reportCommitFailure = () => {
    reportedFailures += 1
  }
  mockState.commitPaths = async (_cwd, req) =>
    req.paths[0] === 'src/a.ts'
      ? makeCommitResult({ committedSha: undefined })
      : makeCommitResult({ committed: false, committedSha: undefined })
  const failed = await land.landGroupsUnderMutex({
    aiSubjects: new Map(),
    aiSummaries: new Map(),
    cwd: '/tmp/repo',
    groups: [groupA, groupB],
  })
  assert.equal(failed, false)
  assert.equal(reportedFailures, 2)
  assert.equal(released, 2)
})

test('main handles porcelain failure, clean tree, in-progress ops, restricted mode, fix/commit failures, and full success', async t => {
  const prevLandWorkActive = process.env['VOWEN_LAND_WORK_ACTIVE']
  t.after(() => {
    if (prevLandWorkActive === undefined) {
      delete process.env['VOWEN_LAND_WORK_ACTIVE']
    } else {
      process.env['VOWEN_LAND_WORK_ACTIVE'] = prevLandWorkActive
    }
  })

  const dir = makeTempDir(t)
  mockState.setRepoRoot?.(dir)

  // 1. gitPorcelain failure
  resetMocks()
  mockState.gitPorcelain = () => ({ entries: [], ok: false, raw: '' })
  assert.equal(await land.main(dir), 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('git status failed'),
    ),
  )

  // 2. Clean tree with default cwd=REPO_ROOT and git rev-parse failure
  resetMocks()
  mockState.gitPorcelain = () => ({ entries: [], ok: true, raw: '' })
  mockState.gitSync = () => ({ status: 1, stderr: null, stdout: null })
  assert.equal(await land.main(), 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('Working tree clean'),
    ),
  )

  // 3. In-progress ops (rebase, merge, cherry-pick) + unmerged + no landable changes
  const gitDir = path.join(dir, '.git')
  mkdirSync(path.join(gitDir, 'rebase-merge'), { recursive: true })
  resetMocks()
  mockState.gitSync = () => ({ status: 0, stderr: '', stdout: '.git\n' })
  mockState.gitPorcelain = () => ({
    entries: [
      { path: 'src/conflict.ts', status: 'UU' },
      { path: 'README.md', status: ' M' },
    ],
    ok: true,
    raw: '',
  })
  assert.equal(await land.main(dir), 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message.includes('A rebase is in progress'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('unmerged/conflicted'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('No landable source'),
    ),
  )

  rmSync(path.join(gitDir, 'rebase-merge'), { recursive: true, force: true })
  writeFileSync(path.join(gitDir, 'MERGE_HEAD'), 'deadbeef\n')
  mockState.logs.length = 0
  assert.equal(await land.main(dir), 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message.includes('A merge is in progress'),
    ),
  )

  rmSync(path.join(gitDir, 'MERGE_HEAD'), { force: true })
  writeFileSync(path.join(gitDir, 'CHERRY_PICK_HEAD'), 'deadbeef\n')
  mockState.logs.length = 0
  assert.equal(await land.main(dir), 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('A cherry-pick is in progress'),
    ),
  )
  rmSync(path.join(gitDir, 'CHERRY_PICK_HEAD'), { force: true })

  // Clean .git dir (gitDir.ok = true, no op markers) reaches line 288 return undefined
  mockState.logs.length = 0
  assert.equal(await land.main(dir), 0)
  assert.equal(
    mockState.logs.some(l => l.message.includes('is in progress')),
    false,
  )

  // rebase-apply branch
  mkdirSync(path.join(gitDir, 'rebase-apply'), { recursive: true })
  mockState.logs.length = 0
  assert.equal(await land.main(dir), 0)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message.includes('A rebase is in progress'),
    ),
  )
  rmSync(path.join(gitDir, 'rebase-apply'), { recursive: true, force: true })

  // 4. Restricted mode when expandStagedRenameSources fails
  resetMocks()
  mockState.getScriptArgs = () => ['--json', 'src/a.ts']
  mockState.gitSync = () => ({ status: 1, stderr: '', stdout: '' })
  mockState.gitPorcelain = () => ({
    entries: [{ path: 'src/a.ts', status: ' M' }],
    ok: true,
    raw: '',
  })
  mockState.expandStagedRenameSources = () => undefined
  assert.equal(await land.main(dir), 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' && l.message.includes('cannot read staged renames'),
    ),
  )

  // 5. Restricted mode where runFix fails
  resetMocks()
  mockState.getScriptArgs = () => ['src/a.ts']
  mockState.gitSync = () => ({ status: 1, stderr: '', stdout: '' })
  mockState.gitPorcelain = () => ({
    entries: [
      { path: 'src/a.ts', status: ' M' },
      { path: 'src/other.ts', status: ' M' },
    ],
    ok: true,
    raw: '',
  })
  mockState.expandStagedRenameSources = (_cwd, paths) => new Set(paths)
  mockState.spawnSync = () => ({ status: 1 })
  assert.equal(await land.main(dir), 1)

  // 6. Whole-tree mode where commit fails (runsync must not run)
  resetMocks()
  mockState.gitSync = () => ({ status: 1, stderr: '', stdout: '' })
  mockState.gitPorcelain = () => ({
    entries: [{ path: 'src/gone.ts', status: ' D' }],
    ok: true,
    raw: '',
  })
  const spawnedArgs: string[][] = []
  mockState.spawnSync = (_cmd, args) => {
    spawnedArgs.push([...(args ?? [])])
    return { status: 0 }
  }
  mockState.acquireGitMutex = async () => async () => {}
  mockState.commitPaths = async () =>
    makeCommitResult({ committed: false, committedSha: undefined })
  assert.equal(await land.main(dir), 1)
  assert.equal(spawnedArgs.length, 1)

  // 7. Full success in restricted mode calls runsync and populates results
  resetMocks()
  mockState.getScriptArgs = () => ['src/new.ts']
  mockState.gitSync = () => ({ status: 1, stderr: '', stdout: '' })
  mockState.gitPorcelain = () => ({
    entries: [
      { path: 'src/new.ts', status: 'R ' },
      { path: 'src/old.ts', status: 'D ' },
    ],
    ok: true,
    raw: '',
  })
  mockState.expandStagedRenameSources = (_cwd, paths) =>
    new Set([...paths, 'src/old.ts'])
  mockState.summarizeGroups = async () => new Map([['src', 'summary']])
  mockState.odaiSubjects = async () => new Map([['src', 'subject']])
  const successSpawns: string[][] = []
  mockState.spawnSync = (_cmd, args) => {
    successSpawns.push([...(args ?? [])])
    return { status: 0 }
  }
  mockState.acquireGitMutex = async () => async () => {}
  mockState.commitPaths = async () => makeCommitResult()
  const outResults: StagedCommitResult[] = []
  assert.equal(await land.main(dir, outResults), 0)
  assert.equal(process.env['VOWEN_LAND_WORK_ACTIVE'], '1')
  assert.equal(outResults.length, 1)
  assert.deepEqual(successSpawns, [
    ['.vowen/scripts/lint.mts', '--fix', 'src/new.ts', 'src/old.ts'],
    ['scripts/repo/dogfood/fix.mts'],
  ])
})

test('CLI entrypoint runs under isMainModule via node --import registerHooks', t => {
  const dir = makeTempDir(t)
  const preloadPath = path.join(dir, 'land-cli-preload.mjs')

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

const landUrl = ${JSON.stringify(LAND_URL)}
const pathsUrl = ${JSON.stringify(scriptUrl('paths.mts'))}
const porcelainUrl = ${JSON.stringify(scriptUrl('git/porcelain.mts'))}
const execUrl = ${JSON.stringify(scriptUrl('git/exec.mts'))}
const outputUrl = ${JSON.stringify(scriptUrl('process/script-output.mts'))}
const aiSummaryUrl = ${JSON.stringify(scriptUrl('land-work/ai-summary.mts'))}
const mutexUrl = ${JSON.stringify(scriptUrl('git/mutex.mts'))}
const stagedCommitUrl = ${JSON.stringify(scriptUrl('git/staged-commit.mts'))}
const renamesUrl = ${JSON.stringify(scriptUrl('land-work/renames.mts'))}
const childProcessUrl = ${JSON.stringify(scriptUrl('process/child-process.mts'))}

const mocks = new Map([
  [
    pathsUrl + '?cli-mock',
    'export const REPO_ROOT = ' + ${JSON.stringify(JSON.stringify(dir))} + '\\n',
  ],
  [
    porcelainUrl + '?cli-mock',
    'export function parsePorcelain() { return [] }\\nexport function gitPorcelain() { return { ok: true, raw: "", entries: [] } }\\n',
  ],
  [
    execUrl + '?cli-mock',
    'export function gitSync() { return { status: 1, stdout: "", stderr: "" } }\\n',
  ],
  [
    aiSummaryUrl + '?cli-mock',
    'export async function odaiSubjects() { return new Map() }\\nexport async function summarizeGroups() { return new Map() }\\n',
  ],
  [
    mutexUrl + '?cli-mock',
    'export async function acquireGitMutex() { return async () => {} }\\n',
  ],
  [
    stagedCommitUrl + '?cli-mock',
    'export async function commitPaths() { return { attempts: 0, committed: false, durationMs: 0, fixedPaths: [], timings: {}, verification: "unknown" } }\\nexport function reportCommitFailure() {}\\n',
  ],
  [
    renamesUrl + '?cli-mock',
    'export function expandStagedRenameSources() { return new Set() }\\n',
  ],
  [
    childProcessUrl + '?cli-mock',
    'export function spawnSync() { return { status: 0 } }\\n',
  ],
  [
    outputUrl + '?cli-mock',
    [
      'import process from "node:process"',
      'export function getScriptArgs() { return process.argv.slice(2).filter(a => a !== "--json") }',
      'export function scriptStdio(stdio) { return stdio }',
      'export function getScriptLogger() {',
      '  const write = () => m => process.stderr.write(String(m) + String.fromCharCode(10))',
      '  return { info: write(), log: write(), warn: write(), error: write(), fail: write(), success: write() }',
      '}',
    ].join(String.fromCharCode(10)),
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === landUrl) {
      const resolved = nextResolve(specifier, context)
      if (mocks.has(resolved.url + '?cli-mock')) {
        return { ...resolved, url: resolved.url + '?cli-mock' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = mocks.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, LAND_PATH, '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const parsed = JSON.parse(cliRun.stdout) as {
    data: { commits: unknown[] }
    exitCode: number
    ok: boolean
  }
  assert.deepEqual(parsed, { data: { commits: [] }, exitCode: 0, ok: true })
})
