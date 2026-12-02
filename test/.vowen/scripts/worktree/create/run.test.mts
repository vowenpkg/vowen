import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as RunModule from '../../../../../.vowen/scripts/worktree/create/run.mts'
import type { AgentWorktreeScope } from '../../../../../.vowen/scripts/worktree/agent/scope.mts'
import type { CoordinationIdentity } from '../../../../../.vowen/scripts/coordination/identity.mts'
import type { GitSyncResult } from '../../../../../.vowen/scripts/git/exec.mts'
import type { GitWorktree } from '../../../../../.vowen/scripts/git/worktree.mts'

interface RunMockState {
  creator: CoordinationIdentity | undefined
  defaultBranch: string
  existingScopes: Map<string, AgentWorktreeScope | undefined>
  gitSyncCalls: Array<{ args: string[]; cwd?: string | undefined }>
  gitSyncImpl: (
    args: readonly string[],
    options?: { cwd?: string | undefined },
  ) => GitSyncResult
  releasedPaths: string[]
  reservedPath: string
  stdoutWrites: string[]
  worktrees: GitWorktree[]
  writeScopeError?: Error | undefined
  writtenScopes: Array<{ repo: string; scope: AgentWorktreeScope }>
}

const MOCK_KEY = Symbol.for('vowen.test.worktreeCreateRunMocks')
const mockState: RunMockState = {
  creator: {
    actorId: '0123456789abcdef',
    harness: 'claude',
    label: 'claude:test',
  },
  defaultBranch: 'main',
  existingScopes: new Map(),
  gitSyncCalls: [],
  gitSyncImpl: args => {
    if (args[0] === 'rev-parse') {
      return {
        pid: 1,
        output: [null, 'deadbeef'.repeat(5) + '\n', ''],
        stdout: 'deadbeef'.repeat(5) + '\n',
        stderr: '',
        status: 0,
        signal: null,
      }
    }
    return {
      pid: 1,
      output: [null, '', ''],
      stdout: '',
      stderr: '',
      status: 0,
      signal: null,
    }
  },
  releasedPaths: [],
  reservedPath: '/tmp/wt-maple-feat',
  stdoutWrites: [],
  worktrees: [],
  writtenScopes: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_PATH = path.join(SCRIPTS_DIR, 'worktree/create/run.mts')
const RUN_URL = pathToFileURL(RUN_PATH).href
const SCOPE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'worktree/agent/scope.mts'),
).href

const MOCK_DEFAULT_BRANCH_URL = 'mock:run-default-branch'
const MOCK_GIT_EXEC_URL = 'mock:run-git-exec'
const MOCK_OWNERSHIP_URL = 'mock:run-ownership'
const MOCK_SCOPE_URL = 'mock:run-scope'
const MOCK_WORKTREE_URL = 'mock:run-worktree'
const MOCK_SCRIPT_OUTPUT_URL = 'mock:run-script-output'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_DEFAULT_BRANCH_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeCreateRunMocks')]
          export async function resolveDefaultBranch() {
            return state.defaultBranch
          }
        `,
      }
    }
    if (url === MOCK_GIT_EXEC_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeCreateRunMocks')]
          export function gitSync(args, options) {
            state.gitSyncCalls.push({ args: [...args], cwd: options?.cwd })
            return state.gitSyncImpl(args, options)
          }
        `,
      }
    }
    if (url === MOCK_OWNERSHIP_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeCreateRunMocks')]
          export function readAgentWorktreeCreatorIdentity() {
            return state.creator
          }
        `,
      }
    }
    if (url === MOCK_SCOPE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { validateAgentWorktreeScope } from '${SCOPE_URL}'
          const state = globalThis[Symbol.for('vowen.test.worktreeCreateRunMocks')]
          export { validateAgentWorktreeScope }
          export function readAgentWorktreeScope(repo) {
            return state.existingScopes.get(repo)
          }
          export function writeAgentWorktreeScope(repo, scope) {
            if (state.writeScopeError) {
              throw state.writeScopeError
            }
            state.writtenScopes.push({ repo, scope })
          }
        `,
      }
    }
    if (url === MOCK_WORKTREE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeCreateRunMocks')]
          export function listWorktrees() {
            return state.worktrees
          }
          export function worktreePathFor() {
            return state.reservedPath
          }
          export function releaseWorktreeReservation(directory) {
            state.releasedPaths.push(directory)
            return true
          }
        `,
      }
    }
    if (url === MOCK_SCRIPT_OUTPUT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeCreateRunMocks')]
          export function getScriptArgs() {
            return process.argv.slice(2).filter(arg => arg !== '--json')
          }
          export function writeScriptStdout(text) {
            state.stdoutWrites.push(text)
            return true
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (
        specifier ===
        '../../../../packages/ai/catalog/skills/vowen/_shared/scripts/git-default-branch.mts'
      ) {
        return { shortCircuit: true, url: MOCK_DEFAULT_BRANCH_URL }
      }
      if (specifier === '../../git/exec.mts') {
        return { shortCircuit: true, url: MOCK_GIT_EXEC_URL }
      }
      if (specifier === '../ownership.mts') {
        return { shortCircuit: true, url: MOCK_OWNERSHIP_URL }
      }
      if (specifier === '../agent/scope.mts') {
        return { shortCircuit: true, url: MOCK_SCOPE_URL }
      }
      if (specifier === '../../git/worktree.mts') {
        return { shortCircuit: true, url: MOCK_WORKTREE_URL }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_SCRIPT_OUTPUT_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { createScopedAgentWorktree, main } = (await import(
  RUN_URL
)) as typeof RunModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(t: test.TestContext): void {
  mockState.creator = {
    actorId: '0123456789abcdef',
    harness: 'claude',
    label: 'claude:test',
  }
  mockState.defaultBranch = 'main'
  mockState.existingScopes = new Map()
  mockState.gitSyncCalls = []
  mockState.gitSyncImpl = args => {
    if (args[0] === 'rev-parse') {
      return {
        pid: 1,
        output: [null, 'deadbeef'.repeat(5) + '\n', ''],
        stdout: 'deadbeef'.repeat(5) + '\n',
        stderr: '',
        status: 0,
        signal: null,
      }
    }
    return {
      pid: 1,
      output: [null, '', ''],
      stdout: '',
      stderr: '',
      status: 0,
      signal: null,
    }
  }
  mockState.releasedPaths = []
  mockState.reservedPath = '/tmp/wt-maple-feat'
  mockState.stdoutWrites = []
  mockState.worktrees = []
  mockState.writeScopeError = undefined
  mockState.writtenScopes = []
  t.after(() => {
    mockState.writeScopeError = undefined
  })
}

test('createScopedAgentWorktree creates worktree with defaults and explicit options', async t => {
  resetState(t)

  const created = await createScopedAgentWorktree('vowen-cli', {
    agent: 'maple',
    repo: '/tmp/fake-repo',
    scope: ['src/index.mts'],
  })

  assert.deepEqual(created, {
    path: '/tmp/wt-maple-feat',
    branch: 'work/wt-maple-feat',
    base: 'deadbeef'.repeat(5),
  })
  assert.equal(mockState.writtenScopes.length, 1)
  assert.deepEqual(mockState.writtenScopes[0]?.scope, {
    version: 1,
    actorId: '0123456789abcdef',
    agent: 'maple',
    feature: 'vowen-cli',
    paths: ['src/index.mts'],
  })

  // With explicit base, branch, and default repo (undefined options path)
  resetState(t)
  const withExplicit = await createScopedAgentWorktree('vowen-cli', {
    agent: 'maple',
    base: 'origin/main',
    branch: 'feat/custom',
    scope: ['src/a.mts'],
  })
  assert.equal(withExplicit.branch, 'feat/custom')
  assert.ok(
    mockState.gitSyncCalls.some(
      call =>
        call.args[0] === 'check-ref-format' && call.args[2] === 'feat/custom',
    ),
  )
})

test('createScopedAgentWorktree validates creator, duplicates, git failures, and rollback', async t => {
  resetState(t)

  // Missing options -> fails scope validation
  await assert.rejects(
    () => createScopedAgentWorktree('feat'),
    /Invalid agent name/u,
  )

  // Unknown creator
  mockState.creator = undefined
  await assert.rejects(
    () =>
      createScopedAgentWorktree('feat', {
        agent: 'maple',
        repo: '/tmp/repo',
        scope: ['src'],
      }),
    /Worktree creator is unknown/u,
  )

  // Duplicate existing worktree for same actorId and feature
  resetState(t)
  mockState.worktrees = [
    {
      bare: false,
      branch: 'work/existing',
      detached: false,
      head: 'a'.repeat(40),
      locked: false,
      lockReason: undefined,
      main: false,
      path: '/tmp/existing-wt',
      prunable: false,
      prunableReason: undefined,
    },
  ]
  mockState.existingScopes.set('/tmp/existing-wt', {
    version: 1,
    actorId: '0123456789abcdef',
    agent: 'maple',
    feature: 'feat',
    paths: ['src'],
  })
  await assert.rejects(
    () =>
      createScopedAgentWorktree('feat', {
        agent: 'maple',
        repo: '/tmp/repo',
        scope: ['src'],
      }),
    /Agent feature already has a worktree/u,
  )

  // worktree add fails before worktreeAdded = true -> releases reservation without remove
  resetState(t)
  mockState.gitSyncImpl = args => {
    if (args[0] === 'rev-parse') {
      return {
        pid: 1,
        output: [null, 'deadbeef'.repeat(5) + '\n', ''],
        stdout: 'deadbeef'.repeat(5) + '\n',
        stderr: '',
        status: 0,
        signal: null,
      }
    }
    return {
      pid: 1,
      output: [null, '', 'add failed\n'],
      stdout: '',
      stderr: 'add failed\n',
      status: 128,
      signal: null,
    }
  }
  await assert.rejects(
    () =>
      createScopedAgentWorktree('feat', {
        agent: 'maple',
        repo: '/tmp/repo',
        scope: ['src'],
      }),
    /Worktree Git command failed.*add failed/u,
  )
  assert.deepEqual(mockState.releasedPaths, ['/tmp/wt-maple-feat'])
  assert.equal(
    mockState.gitSyncCalls.some(
      c => c.args[0] === 'worktree' && c.args[1] === 'remove',
    ),
    false,
  )

  // writeAgentWorktreeScope throws after worktreeAdded = true -> removes worktree, deletes branch, releases reservation
  resetState(t)
  mockState.writeScopeError = new Error('disk full')
  await assert.rejects(
    () =>
      createScopedAgentWorktree('feat', {
        agent: 'maple',
        repo: '/tmp/repo',
        scope: ['src'],
      }),
    /disk full/u,
  )
  assert.ok(
    mockState.gitSyncCalls.some(
      c => c.args[0] === 'worktree' && c.args[1] === 'remove',
    ),
  )
  assert.ok(
    mockState.gitSyncCalls.some(
      c => c.args[0] === 'branch' && c.args[1] === '-D',
    ),
  )
  assert.deepEqual(mockState.releasedPaths, ['/tmp/wt-maple-feat'])

  // Rollback cleanup failure is swallowed and original error still propagates
  resetState(t)
  mockState.writeScopeError = new Error('scope write failed')
  mockState.gitSyncImpl = args => {
    if (args[0] === 'rev-parse') {
      return {
        pid: 1,
        output: [null, 'deadbeef'.repeat(5) + '\n', ''],
        stdout: 'deadbeef'.repeat(5) + '\n',
        stderr: '',
        status: 0,
        signal: null,
      }
    }
    if (args[0] === 'worktree' && args[1] === 'remove') {
      return {
        pid: 1,
        output: [null, '', 'remove failed'],
        stdout: '',
        stderr: 'remove failed',
        status: 1,
        signal: null,
      }
    }
    return {
      pid: 1,
      output: [null, '', ''],
      stdout: '',
      stderr: '',
      status: 0,
      signal: null,
    }
  }
  await assert.rejects(
    () =>
      createScopedAgentWorktree('feat', {
        agent: 'maple',
        repo: '/tmp/repo',
        scope: ['src'],
      }),
    /scope write failed/u,
  )
  assert.deepEqual(mockState.releasedPaths, ['/tmp/wt-maple-feat'])
})

test('main parses CLI args, handles missing feature error, and writes stdout unless --json', async t => {
  resetState(t)
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  process.argv = ['node', RUN_PATH]
  await assert.rejects(() => main(), /Missing worktree feature/u)

  resetState(t)
  process.argv = [
    'node',
    RUN_PATH,
    'vowen-cli',
    '--agent',
    'maple',
    '--scope',
    'src',
    '--repo',
    '/tmp/repo',
  ]
  const res = await main()
  assert.equal(res.exitCode, 0)
  assert.deepEqual(mockState.stdoutWrites, ['/tmp/wt-maple-feat\n'])

  resetState(t)
  process.argv = [
    'node',
    RUN_PATH,
    'vowen-cli',
    '--agent',
    'maple',
    '--scope',
    'src',
    '--repo',
    '/tmp/repo',
    '--json',
  ]
  const jsonRes = await main()
  assert.equal(jsonRes.exitCode, 0)
  assert.deepEqual(mockState.stdoutWrites, [])
})

test('CLI entrypoint responds to --describe, --help, and runs main via isMainModule', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-create-run-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = spawnSync(
    process.execPath,
    [RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /scoped agent worktree/u)

  const helpRun = spawnSync(process.execPath, [RUN_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run worktree:create/u)

  const preloadPath = path.join(dir, 'preload.mjs')
  const gitExecMock = path.join(dir, 'git-exec.mjs')
  const ownershipMock = path.join(dir, 'ownership.mjs')
  const scopeMock = path.join(dir, 'scope.mjs')
  const worktreeMock = path.join(dir, 'worktree.mjs')
  const defaultBranchMock = path.join(dir, 'default-branch.mjs')
  writeFileSync(
    gitExecMock,
    `export function gitSync(args) {
      if (args[0] === 'rev-parse') {
        return { status: 0, stdout: '${'a'.repeat(40)}\\n', stderr: '' }
      }
      return { status: 0, stdout: '', stderr: '' }
    }`,
  )
  writeFileSync(
    ownershipMock,
    `export function readAgentWorktreeCreatorIdentity() {
      return { actorId: '0123456789abcdef', harness: 'claude', label: 'claude:test' }
    }`,
  )
  writeFileSync(
    scopeMock,
    `export function validateAgentWorktreeScope(agent, feature, paths) {
      return { version: 1, agent, feature, paths }
    }
    export function readAgentWorktreeScope() { return undefined }
    export function writeAgentWorktreeScope() {}`,
  )
  writeFileSync(
    worktreeMock,
    `export function listWorktrees() { return [] }
    export function worktreePathFor() { return '/tmp/cli-wt' }
    export function releaseWorktreeReservation() { return true }`,
  )
  writeFileSync(
    defaultBranchMock,
    `export async function resolveDefaultBranch() { return 'main' }`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const runUrl = ${JSON.stringify(RUN_URL)}
const map = new Map([
  ['../../../../packages/ai/catalog/skills/vowen/_shared/scripts/git-default-branch.mts', ${JSON.stringify(pathToFileURL(defaultBranchMock).href)}],
  ['../../git/exec.mts', ${JSON.stringify(pathToFileURL(gitExecMock).href)}],
  ['../ownership.mts', ${JSON.stringify(pathToFileURL(ownershipMock).href)}],
  ['../agent/scope.mts', ${JSON.stringify(pathToFileURL(scopeMock).href)}],
  ['../../git/worktree.mts', ${JSON.stringify(pathToFileURL(worktreeMock).href)}],
])
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === runUrl && map.has(specifier)) {
      return { shortCircuit: true, url: map.get(specifier) }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRun = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      RUN_PATH,
      'cli-feat',
      '--agent',
      'maple',
      '--scope',
      'src',
      '--repo',
      dir,
      '--json',
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const result = JSON.parse(cliRun.stdout) as {
    exitCode: number
    data: { path: string; branch: string; base: string }
  }
  assert.equal(result.exitCode, 0)
  assert.equal(result.data.path, '/tmp/cli-wt')
})
