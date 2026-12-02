import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { HistoryPolicyContext } from '../../../../../.vowen/scripts/git/history/context.mts'
import type {
  HistoryPlan,
  HistoryPlanInput,
} from '../../../../../.vowen/scripts/git/history/plan.mts'
import type { RepositoryHistorySnapshot } from '../../../../../.vowen/scripts/git/history/read.mts'
import type { MemberReleaseSources } from '../../../../../.vowen/scripts/release/member-probe.mts'

const CLI_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/git/history/cli.mts', import.meta.url),
)

interface CliMockState {
  args: string[]
  collectCalls: Array<Record<string, unknown>>
  evidence: RepositoryHistorySnapshot
  plan: HistoryPlan
  planCalls: HistoryPlanInput[]
  policyCalls: Array<{ repoRoot: string; options: unknown }>
  policyContext: HistoryPolicyContext
  probeCalls: unknown[]
  releaseSources: MemberReleaseSources
  repoRoot: string
  stdout: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.historyCliMocks')
const mockState: CliMockState = {
  args: [],
  collectCalls: [],
  evidence: {
    repository: 'example-org/demo',
    remote: 'origin',
    branch: 'main',
    tip: 'tip0',
    remoteTip: 'tip0',
    commits: [],
    tags: [],
    shallow: false,
    tagsVerified: true,
  },
  plan: {
    originalTip: 'tip0',
    groups: [],
    stages: [],
    protectedTags: [],
    reason: 'Already up to date.',
  },
  planCalls: [],
  policyCalls: [],
  policyContext: {
    policy: { mode: 'none', reason: 'No policy.' },
  },
  probeCalls: [],
  releaseSources: { verdict: 'unreleased', sourceShas: [] },
  repoRoot: '/tmp/default-repo',
  stdout: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:history-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyCliMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:history-cli-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyCliMocks')]
          export function getScriptArgs() {
            return state.args
          }
          export function writeScriptStdout(chunk) {
            state.stdout.push(String(chunk))
            return true
          }
        `,
      }
    }
    if (url === 'mock:history-cli-context') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyCliMocks')]
          export function readRepositoryHistoryPolicy(repoRoot, options) {
            state.policyCalls.push({ repoRoot, options })
            return state.policyContext
          }
        `,
      }
    }
    if (url === 'mock:history-cli-read') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyCliMocks')]
          export async function collectHistoryEvidence(config) {
            state.collectCalls.push(config)
            return state.evidence
          }
        `,
      }
    }
    if (url === 'mock:history-cli-plan') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyCliMocks')]
          export function planRepositoryHistory(input) {
            state.planCalls.push(input)
            return state.plan
          }
        `,
      }
    }
    if (url === 'mock:history-cli-probe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.historyCliMocks')]
          export async function probeMemberReleaseSources(repository) {
            state.probeCalls.push(repository)
            return state.releaseSources
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/git/history/cli.mts')) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:history-cli-paths' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:history-cli-output' }
      }
      if (specifier === './context.mts') {
        return { shortCircuit: true, url: 'mock:history-cli-context' }
      }
      if (specifier === './read.mts') {
        return { shortCircuit: true, url: 'mock:history-cli-read' }
      }
      if (specifier === './plan.mts') {
        return { shortCircuit: true, url: 'mock:history-cli-plan' }
      }
      if (specifier === '../../release/member-probe.mts') {
        return { shortCircuit: true, url: 'mock:history-cli-probe' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, SCRIPT_META } =
  await import('../../../../../.vowen/scripts/git/history/cli.mts')

function resetState() {
  mockState.args = []
  mockState.collectCalls = []
  mockState.evidence = {
    repository: 'example-org/demo',
    remote: 'origin',
    branch: 'main',
    tip: 'tip0',
    remoteTip: 'tip0',
    commits: [],
    tags: [],
    shallow: false,
    tagsVerified: true,
  }
  mockState.plan = {
    originalTip: 'tip0',
    groups: [],
    stages: [],
    protectedTags: [],
    reason: 'Already up to date.',
  }
  mockState.planCalls = []
  mockState.policyCalls = []
  mockState.policyContext = {
    policy: { mode: 'none', reason: 'No policy.' },
  }
  mockState.probeCalls = []
  mockState.releaseSources = { verdict: 'unreleased', sourceShas: [] }
  mockState.repoRoot = '/tmp/default-repo'
  mockState.stdout = []
}

test('SCRIPT_META exposes expected CLI metadata', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.help ?? '', /--dry-run/)
})

test('main rejects invocations without --dry-run', async () => {
  resetState()
  await assert.rejects(main, /History preview requires --dry-run/)
})

test('main returns exitCode 1 with warning when policy mode is none or slug/branch missing', async () => {
  resetState()
  mockState.args = ['--dry-run']
  mockState.policyContext = {
    policy: { mode: 'none', reason: 'Repository is not a vowen member.' },
  }

  const noneResult = await main()
  assert.equal(noneResult.exitCode, 1)
  assert.deepEqual(mockState.policyCalls, [
    { repoRoot: path.resolve('/tmp/default-repo'), options: { refresh: true } },
  ])
  assert.equal(
    mockState.stdout.join(''),
    'Warning: Repository admin access was not confirmed. This preview does not authorize a history rewrite or push.\n' +
      'Repository is not a vowen member.\n',
  )

  resetState()
  mockState.args = ['--dry-run', '--repo-root', '/tmp/custom-repo']
  mockState.policyContext = {
    policy: { mode: 'squash', reason: 'Vowen keeps one commit.' },
    access: {
      admin: true,
      branch: '',
      checkedAt: 1,
      host: 'github.com',
      login: 'alice',
      repository: 'example-org/vowen',
      repositoryAdmin: true,
      visibility: 'public',
    },
  }
  const missingBranchResult = await main()
  assert.equal(missingBranchResult.exitCode, 1)
  assert.deepEqual(missingBranchResult.data, {
    policy: { mode: 'squash', reason: 'Vowen keeps one commit.' },
    warnings: [],
  })
})

test('main skips release probing when repository does not publish cargo or js and prints plan stages', async () => {
  resetState()
  mockState.args = [
    '--dry-run',
    '--repo-root',
    '/tmp/repo',
    '--stage-size',
    '5',
  ]
  mockState.policyContext = {
    policy: {
      mode: 'squash',
      reason: 'Private repository opted into squashing.',
    },
    repository: { name: 'demo', publishes: ['binary'] },
    repositorySlug: 'example-org/demo',
    branch: 'main',
    access: {
      admin: true,
      branch: 'main',
      checkedAt: 1,
      host: 'github.com',
      login: 'alice',
      repository: 'example-org/demo',
      repositoryAdmin: true,
      visibility: 'private',
    },
  }
  mockState.plan = {
    originalTip: 'tip1',
    base: 'base0',
    protectedTags: [],
    groups: [
      { commits: [], message: 'g1', tree: 't1' },
      { commits: [], message: 'g2', tree: 't2' },
    ],
    stages: [
      {
        base: 'base0',
        tip: 'tip1',
        commits: [
          {
            sha: 'c1',
            parents: ['base0'],
            tree: 't1',
            author: 'a',
            message: 'm1',
            files: ['a.ts'],
          },
          {
            sha: 'c2',
            parents: ['c1'],
            tree: 't2',
            author: 'a',
            message: 'm2',
            files: ['a.ts'],
          },
        ],
        groups: [
          { commits: [], message: 'g1', tree: 't1' },
          { commits: [], message: 'g2', tree: 't2' },
        ],
      },
    ],
  }

  const result = await main()
  assert.equal(result.exitCode, 0)
  assert.equal(mockState.probeCalls.length, 0)
  assert.equal(mockState.planCalls[0]?.maxStageCommits, 5)
  assert.equal(
    mockState.stdout.join(''),
    'squash: 2 commits across 1 stage(s) and 2 signed commit group(s).\n  1. base0..tip1: 2 commits into 2 group(s)\n',
  )
  assert.equal((result.data as { maxStageCommits: number }).maxStageCommits, 5)
})

test('main handles unverified and released package probes for cargo/js repositories', async () => {
  resetState()
  mockState.args = ['--dry-run']
  mockState.policyContext = {
    policy: { mode: 'squash', reason: 'Opted into squash.' },
    repository: { name: 'demo', publishes: ['cargo'] },
    repositorySlug: 'example-org/demo',
    branch: 'main',
  }
  mockState.releaseSources = {
    verdict: 'unverified',
    sourceShas: [],
    reason: 'Missing token.',
  }

  const unverified = await main()
  assert.equal(unverified.exitCode, 1)
  assert.match(
    mockState.stdout.join(''),
    /Package release state cannot be verified; refusing a history plan\. Missing token\./,
  )

  mockState.stdout = []
  mockState.releaseSources = {
    verdict: 'unverified',
    sourceShas: [],
  }
  const unverifiedNoReason = await main()
  assert.equal(unverifiedNoReason.exitCode, 1)
  assert.equal(
    (unverifiedNoReason.data as { reason: string }).reason,
    'Package release state cannot be verified; refusing a history plan.',
  )

  mockState.stdout = []
  mockState.policyContext = {
    policy: { mode: 'squash', reason: 'Opted into squash.' },
    repository: { name: 'demo', publishes: ['js'] },
    repositorySlug: 'example-org/demo',
    branch: 'main',
    access: {
      admin: true,
      branch: 'main',
      checkedAt: 1,
      host: 'github.com',
      login: 'alice',
      repository: 'example-org/demo',
      repositoryAdmin: true,
      visibility: 'public',
    },
  }
  mockState.releaseSources = {
    verdict: 'released',
    sourceShas: ['abc123'],
  }

  const released = await main()
  assert.equal(released.exitCode, 0)
  assert.deepEqual(mockState.planCalls[0]?.releaseSourceShas, ['abc123'])
  assert.equal(mockState.planCalls[0]?.mode, 'consolidate')
  assert.equal(
    (released.data as { maxStageCommits: number }).maxStageCommits,
    15,
  )
  assert.equal(mockState.stdout.join(''), 'Already up to date.\n')

  mockState.stdout = []
  mockState.releaseSources = {
    verdict: 'unreleased',
    sourceShas: [],
  }
  const unreleased = await main()
  assert.equal(unreleased.exitCode, 0)
  assert.equal(mockState.planCalls[1]?.mode, 'squash')
})

test('cli.mts entrypoint runs fail-soft via node --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-history-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeResult = nodeSpawnSync(
    process.execPath,
    [CLI_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /Preview vowen history changes/)

  const contextMock = path.join(dir, 'context-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    contextMock,
    `export function readRepositoryHistoryPolicy() {
      return {
        policy: { mode: 'none', reason: 'Mocked non-member repo.' },
      }
    }
    `,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
    registerHooks({
      resolve(specifier, ctx, nextResolve) {
        if (
          ctx.parentURL?.endsWith('/.vowen/scripts/git/history/cli.mts') &&
          specifier === './context.mts'
        ) {
          return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(contextMock).href)} }
        }
        return nextResolve(specifier, ctx)
      },
    })
    `,
  )

  const runResult = nodeSpawnSync(
    process.execPath,
    ['--import', preload, CLI_PATH, '--dry-run', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(runResult.status, 1, runResult.stderr)
  assert.match(runResult.stdout, /"reason":"Mocked non-member repo\."/)
})
