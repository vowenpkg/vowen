import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { resolveCoordinationIdentity } from '../../../../.vowen/scripts/coordination/identity.mts'
import { withGitDispatchCache } from '../../../../.vowen/scripts/git/fs-checkout.mts'
import {
  agentWorktreeActorId,
  agentWorktreeAdmission,
  readAgentWorktreeCheckout,
  readAgentWorktreeCreatorIdentity,
  resolveAgentWorktreeCreatorIdentity,
} from '../../../../.vowen/scripts/worktree/ownership.mts'
import type { AgentWorktreeCheckout } from '../../../../.vowen/scripts/worktree/ownership.mts'

function runGit(cwd: string, args: readonly string[]): void {
  const result = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_AUTHOR_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
    },
  })
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  )
}

function createTempRepo(t: test.TestContext, initialBranch = 'main'): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-worktree-ownership-')),
  )
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  runGit(dir, ['init', '-b', initialBranch])
  writeFileSync(path.join(dir, 'README.md'), 'hello\n', 'utf8')
  runGit(dir, ['add', 'README.md'])
  runGit(dir, ['commit', '-m', 'init'])
  return dir
}

test('agentWorktreeActorId derives actorId from session_id and authorization_harness', () => {
  assert.equal(agentWorktreeActorId({}), undefined)
  assert.equal(agentWorktreeActorId({ session_id: '   ' }), undefined)

  const expectedDefault = resolveCoordinationIdentity(
    {},
    { harness: 'claude', sessionId: 'sess-1' },
  )?.actorId
  assert.equal(agentWorktreeActorId({ session_id: 'sess-1' }), expectedDefault)

  const expectedCodex = resolveCoordinationIdentity(
    {},
    { harness: 'codex', sessionId: 'sess-2' },
  )?.actorId
  assert.equal(
    agentWorktreeActorId({
      authorization_harness: 'codex',
      session_id: 'sess-2',
    }),
    expectedCodex,
  )
})

test('resolveAgentWorktreeCreatorIdentity handles explicit authorization env and harness fallback', () => {
  const explicit = resolveAgentWorktreeCreatorIdentity({
    CLAUDE_CODE_SESSION_ID: 'ignored-claude',
    VOWEN_AUTHORIZATION_HARNESS: 'opencode',
    VOWEN_AUTHORIZATION_SESSION_ID: 'oc-123',
  })
  assert.equal(explicit?.harness, 'opencode')
  assert.equal(
    explicit?.actorId,
    resolveCoordinationIdentity(
      {},
      { harness: 'opencode', sessionId: 'oc-123' },
    )?.actorId,
  )

  assert.equal(
    resolveAgentWorktreeCreatorIdentity({
      VOWEN_AUTHORIZATION_HARNESS: 'unknown',
      VOWEN_AUTHORIZATION_SESSION_ID: 'oc-123',
    }),
    undefined,
  )
  assert.equal(
    resolveAgentWorktreeCreatorIdentity({
      VOWEN_AUTHORIZATION_HARNESS: 'claude',
      VOWEN_AUTHORIZATION_SESSION_ID: '  ',
    }),
    undefined,
  )
  assert.equal(
    resolveAgentWorktreeCreatorIdentity({
      VOWEN_AUTHORIZATION_SESSION_ID: 'oc-123',
    }),
    undefined,
  )

  const fromThread = resolveAgentWorktreeCreatorIdentity({
    CODEX_SESSION_ID: 'codex-session',
    CODEX_THREAD_ID: 'codex-thread',
  })
  assert.equal(fromThread?.harness, 'codex')
  assert.equal(
    fromThread?.actorId,
    resolveCoordinationIdentity(
      {},
      { harness: 'codex', sessionId: 'codex-thread' },
    )?.actorId,
  )

  const fromCodexSession = resolveAgentWorktreeCreatorIdentity({
    CODEX_SESSION_ID: 'codex-session',
  })
  assert.equal(fromCodexSession?.harness, 'codex')
  assert.equal(resolveAgentWorktreeCreatorIdentity({}), undefined)
})

test('readAgentWorktreeCreatorIdentity reads process.env variables', t => {
  const keys = [
    'CLAUDE_CODE_SESSION_ID',
    'CODEX_SESSION_ID',
    'CODEX_THREAD_ID',
    'OPENCODE_SESSION_ID',
    'VOWEN_AUTHORIZATION_HARNESS',
    'VOWEN_AUTHORIZATION_SESSION_ID',
  ] as const
  const saved = new Map<string, string | undefined>()
  for (const key of keys) {
    saved.set(key, process.env[key])
    delete process.env[key]
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  assert.equal(readAgentWorktreeCreatorIdentity(), undefined)

  process.env['VOWEN_AUTHORIZATION_HARNESS'] = 'claude'
  process.env['VOWEN_AUTHORIZATION_SESSION_ID'] = 'env-session'
  const identity = readAgentWorktreeCreatorIdentity()
  assert.equal(identity?.harness, 'claude')
  assert.equal(
    identity?.actorId,
    resolveCoordinationIdentity(
      {},
      { harness: 'claude', sessionId: 'env-session' },
    )?.actorId,
  )
})

test('readAgentWorktreeCheckout inspects real primary, bare, broken, origin/HEAD, and linked worktrees', t => {
  const nonGitDir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-non-git-')),
  )
  t.after(() => rmSync(nonGitDir, { force: true, recursive: true }))
  assert.equal(readAgentWorktreeCheckout(nonGitDir), undefined)

  const bareDir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-bare-git-')),
  )
  t.after(() => rmSync(bareDir, { force: true, recursive: true }))
  runGit(bareDir, ['init', '--bare'])
  assert.equal(readAgentWorktreeCheckout(bareDir), undefined)

  // Main branch fallback
  const mainRepo = createTempRepo(t, 'main')
  const mainCheckout = readAgentWorktreeCheckout(mainRepo)
  assert.ok(mainCheckout)
  assert.equal(mainCheckout.root, mainRepo)
  assert.equal(mainCheckout.gitDirectory, mainCheckout.commonDirectory)
  assert.equal(mainCheckout.shared, true)
  assert.equal(mainCheckout.actorId, undefined)

  // Master branch fallback
  const masterRepo = createTempRepo(t, 'master')
  const masterCheckout = readAgentWorktreeCheckout(masterRepo)
  assert.equal(masterCheckout?.shared, true)

  // Non-default branch with no main/master/origin/HEAD
  const customRepo = createTempRepo(t, 'trunk')
  const customCheckout = readAgentWorktreeCheckout(customRepo)
  assert.equal(customCheckout?.shared, false)

  // refs/remotes/origin/HEAD pointing to origin/trunk
  runGit(customRepo, ['update-ref', 'refs/remotes/origin/trunk', 'HEAD'])
  runGit(customRepo, [
    'symbolic-ref',
    'refs/remotes/origin/HEAD',
    'refs/remotes/origin/trunk',
  ])
  assert.equal(readAgentWorktreeCheckout(customRepo)?.shared, true)

  // Linked worktree with agent scope metadata
  const linkedParent = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-linked-wt-')),
  )
  t.after(() => rmSync(linkedParent, { force: true, recursive: true }))
  const linkedPath = path.join(linkedParent, 'wt')
  runGit(mainRepo, ['worktree', 'add', '-b', 'feat/agent', linkedPath])
  const linkedCheckoutWithoutMeta = readAgentWorktreeCheckout(linkedPath)
  assert.ok(linkedCheckoutWithoutMeta)
  assert.equal(linkedCheckoutWithoutMeta.shared, false)
  assert.notEqual(
    linkedCheckoutWithoutMeta.gitDirectory,
    linkedCheckoutWithoutMeta.commonDirectory,
  )
  assert.equal(linkedCheckoutWithoutMeta.actorId, undefined)

  const actorId = '0123456789abcdef'
  writeFileSync(
    path.join(
      linkedCheckoutWithoutMeta.gitDirectory,
      'vowen-agent-worktree.json',
    ),
    JSON.stringify({
      actorId,
      agent: 'maple',
      feature: 'test-feature',
      paths: ['src'],
      version: 1,
    }),
    'utf8',
  )
  assert.equal(readAgentWorktreeCheckout(linkedPath)?.actorId, actorId)

  // Broken core.worktree triggers catch block in readAgentWorktreeCheckout
  const brokenRepo = createTempRepo(t, 'main')
  mkdirSync(path.join(brokenRepo, 'sub'), { recursive: true })
  runGit(brokenRepo, [
    'config',
    'core.worktree',
    path.join(brokenRepo, 'missing-wt'),
  ])
  assert.equal(readAgentWorktreeCheckout(brokenRepo), undefined)
})

test('readAgentWorktreeCheckout memoizes within withGitDispatchCache', async t => {
  const repo = createTempRepo(t, 'main')
  await withGitDispatchCache(() => {
    const first = readAgentWorktreeCheckout(repo)
    const second = readAgentWorktreeCheckout(repo)
    assert.ok(first)
    assert.equal(second, first)
  })
})

test('agentWorktreeAdmission enforces repository boundary, shared, readOnlyPrimary, and actor ownership', () => {
  const primaryCheckout: AgentWorktreeCheckout = {
    actorId: undefined,
    commonDirectory: '/repo/.git',
    gitDirectory: '/repo/.git',
    root: '/repo',
    shared: false,
  }
  const linkedCheckout: AgentWorktreeCheckout = {
    actorId: 'aaaa1111bbbb2222',
    commonDirectory: '/repo/.git',
    gitDirectory: '/repo/.git/worktrees/wt',
    root: '/wt',
    shared: false,
  }

  assert.equal(
    agentWorktreeAdmission(linkedCheckout, 'aaaa1111bbbb2222', {
      context: {
        ...primaryCheckout,
        commonDirectory: '/other/.git',
      },
    }),
    'foreign-repository',
  )

  assert.equal(
    agentWorktreeAdmission({ ...primaryCheckout, shared: true }, undefined, {
      context: primaryCheckout,
    }),
    undefined,
  )

  assert.equal(
    agentWorktreeAdmission(primaryCheckout, undefined, {
      readOnlyPrimary: true,
    }),
    undefined,
  )

  assert.equal(
    agentWorktreeAdmission(linkedCheckout, undefined, {
      readOnlyPrimary: true,
    }),
    'unowned',
  )

  assert.equal(
    agentWorktreeAdmission(
      { ...linkedCheckout, actorId: undefined },
      'aaaa1111bbbb2222',
    ),
    'unowned',
  )

  assert.equal(
    agentWorktreeAdmission(linkedCheckout, 'aaaa1111bbbb2222'),
    undefined,
  )

  assert.equal(
    agentWorktreeAdmission(linkedCheckout, 'cccc3333dddd4444'),
    'peer-owned',
  )
})
