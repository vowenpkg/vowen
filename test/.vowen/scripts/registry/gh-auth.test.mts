import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as GhAuthModule from '../../../../.vowen/scripts/registry/gh-auth.mts'

interface SpawnSyncCall {
  args: string[]
  cmd: string
  options: Record<string, unknown>
}

interface MockSpawnResult {
  error?: Error | undefined
  status: number | null
  stderr: string | Buffer | null | undefined
  stdout: string | Buffer | null | undefined
}

interface MockState {
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncImpl?:
    | ((
        cmd: string,
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => MockSpawnResult)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.registry.gh-auth.test.mocks')
const mockState: MockState = {
  spawnSyncCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const GH_AUTH_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/gh-auth.mts',
)
const GH_AUTH_URL = pathToFileURL(GH_AUTH_PATH).href
const MOCK_CHILD_URL = 'mock:registry-gh-auth-child-process?gh-auth-test=1'

const MOCK_CHILD_SOURCE = `
import * as real from 'node:child_process'
const state = globalThis[Symbol.for('vowen.registry.gh-auth.test.mocks')]
export function spawnSync(cmd, args = [], options = {}) {
  state.spawnSyncCalls.push({ cmd, args: [...args], options })
  if (state.spawnSyncImpl) {
    return state.spawnSyncImpl(cmd, args, options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
export const spawn = real.spawn
`

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_CHILD_URL) {
      return { format: 'module', shortCircuit: true, source: MOCK_CHILD_SOURCE }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === GH_AUTH_URL &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: MOCK_CHILD_URL }
    }
    return nextResolve(specifier, context)
  },
})

const ghAuth = (await import(GH_AUTH_URL)) as typeof GhAuthModule

function resetMocks(t: test.TestContext): void {
  mockState.spawnSyncCalls = []
  mockState.spawnSyncImpl = undefined
  t.after(() => {
    mockState.spawnSyncCalls = []
    mockState.spawnSyncImpl = undefined
  })
}

function setEnvTemp(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const prev = new Map<string, string | undefined>()
  for (const key of Object.keys(overrides)) {
    prev.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of prev) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('hooks registration remains active across module load', () => {
  assert.equal(typeof hooks.deregister, 'function')
})

test('splitGhAccountBlocks splits multiple account blocks and ignores leading noise', () => {
  assert.deepEqual(ghAuth.splitGhAccountBlocks(''), [])

  const output = [
    'github.com',
    '  X Failed to log in',
    '  ✓ Logged in to github.com account alice (keyring)',
    '  - Active account: false',
    "  - Token scopes: 'repo'",
    '  ✓ Logged in to github.com account bob (/Users/bob/.config/gh/hosts.yml)\r',
    '  - Active account: true\r',
    "  - Token scopes: 'repo', 'workflow'",
  ].join('\n')

  const blocks = ghAuth.splitGhAccountBlocks(output)
  assert.equal(blocks.length, 2)
  assert.match(blocks[0]!, /account alice/)
  assert.match(blocks[1]!, /account bob/)
})

test('parseGhAuthStatus selects active account, parses scopes, and detects keyring vs tokenSource', () => {
  assert.deepEqual(ghAuth.parseGhAuthStatus('You are not logged in.'), {
    account: undefined,
    authenticated: false,
    keyring: false,
    scopes: [],
    tokenSource: undefined,
  })

  const multiAccount = [
    'github.com',
    '  ✓ Logged in to github.com account inactive-user (keyring)',
    '  - Active account: false',
    "  - Token scopes: 'repo', 'workflow'",
    '  ✓ Logged in to github.com account active-user (GH_TOKEN)',
    '  - Active account: true',
    "  - Token scopes: 'repo', \"read:org\", 'gist'",
  ].join('\n')

  assert.deepEqual(ghAuth.parseGhAuthStatus(multiAccount), {
    account: 'active-user',
    authenticated: true,
    keyring: false,
    scopes: ['repo', 'read:org', 'gist'],
    tokenSource: 'GH_TOKEN',
  })

  const singleKeyring = [
    '  ✓ Logged in to github.com account dev (keyring)',
    "  - Token scopes: 'repo'",
  ].join('\n')
  assert.deepEqual(ghAuth.parseGhAuthStatus(singleKeyring), {
    account: 'dev',
    authenticated: true,
    keyring: true,
    scopes: ['repo'],
    tokenSource: 'keyring',
  })

  const noParenthetical = [
    '  ✓ Logged in to github.com account legacy',
    '  - Token stored in keyring',
  ].join('\n')
  assert.deepEqual(ghAuth.parseGhAuthStatus(noParenthetical), {
    account: 'legacy',
    authenticated: true,
    keyring: true,
    scopes: [],
    tokenSource: undefined,
  })
})

test('missingScopes and ghAuthProblems report missing scopes and unauthenticated state', () => {
  assert.deepEqual(
    ghAuth.missingScopes({ scopes: ['repo'] }, ['repo', 'workflow', 'gist']),
    ['workflow', 'gist'],
  )
  assert.deepEqual(
    ghAuth.missingScopes({ scopes: ['repo', 'workflow'] }, ['repo']),
    [],
  )

  assert.deepEqual(
    ghAuth.ghAuthProblems({
      account: undefined,
      authenticated: false,
      keyring: false,
      scopes: [],
      tokenSource: undefined,
    }),
    ['not signed in to GitHub'],
  )

  assert.deepEqual(
    ghAuth.ghAuthProblems(
      {
        account: 'alice',
        authenticated: true,
        keyring: true,
        scopes: ['repo'],
        tokenSource: 'keyring',
      },
      ['repo', 'workflow'],
    ),
    ['the token is missing the workflow scope'],
  )

  assert.deepEqual(
    ghAuth.ghAuthProblems({
      account: 'alice',
      authenticated: true,
      keyring: true,
      scopes: ['repo'],
      tokenSource: 'keyring',
    }),
    [],
  )
})

test('formatScopeGrantMismatch formats both granted and empty scope lists', () => {
  const some = ghAuth.formatScopeGrantMismatch({
    granted: ['repo'],
    requested: ['repo', 'workflow', 'read:packages'],
  })
  assert.match(some, /carrying workflow and read:packages\./)
  assert.match(some, /carries repo; wanted repo, workflow, and read:packages\./)
  assert.match(some, /pnpm gh scope:add workflow read:packages/)

  const none = ghAuth.formatScopeGrantMismatch({
    granted: [],
    requested: ['workflow'],
  })
  assert.match(none, /the token carries \(no scopes\); wanted workflow\./)
})

test('ghTokenIsRunnerSupplied requires authentication, CI/GITHUB_ACTIONS, and GH_ENV_TOKEN_VARS', t => {
  setEnvTemp(t, { CI: undefined, GITHUB_ACTIONS: undefined })

  const unauth: GhAuthModule.GhAuthState = {
    account: undefined,
    authenticated: false,
    keyring: false,
    scopes: [],
    tokenSource: 'GH_TOKEN',
  }
  assert.equal(ghAuth.ghTokenIsRunnerSupplied(unauth, { CI: 'true' }), false)

  const noSource: GhAuthModule.GhAuthState = {
    account: 'bot',
    authenticated: true,
    keyring: false,
    scopes: [],
    tokenSource: undefined,
  }
  assert.equal(ghAuth.ghTokenIsRunnerSupplied(noSource, { CI: 'true' }), false)

  for (const envVar of ghAuth.GH_ENV_TOKEN_VARS) {
    const runnerState: GhAuthModule.GhAuthState = {
      account: 'bot',
      authenticated: true,
      keyring: false,
      scopes: [],
      tokenSource: envVar,
    }
    assert.equal(ghAuth.ghTokenIsRunnerSupplied(runnerState, {}), false)
    assert.equal(
      ghAuth.ghTokenIsRunnerSupplied(runnerState, { GITHUB_ACTIONS: 'true' }),
      true,
    )
    assert.equal(
      ghAuth.ghTokenIsRunnerSupplied(runnerState, { CI: 'true' }),
      true,
    )
  }

  const keyringState: GhAuthModule.GhAuthState = {
    account: 'dev',
    authenticated: true,
    keyring: true,
    scopes: ['repo'],
    tokenSource: 'keyring',
  }
  assert.equal(
    ghAuth.ghTokenIsRunnerSupplied(keyringState, { GITHUB_ACTIONS: 'true' }),
    false,
  )

  process.env['CI'] = 'true'
  assert.equal(
    ghAuth.ghTokenIsRunnerSupplied({
      account: 'bot',
      authenticated: true,
      keyring: false,
      scopes: [],
      tokenSource: 'GH_TOKEN',
    }),
    true,
  )
})

test('ghRepoSlug uses GITHUB_REPOSITORY when set and falls back to gh repo view', t => {
  resetMocks(t)
  setEnvTemp(t, { GITHUB_REPOSITORY: undefined })

  assert.equal(
    ghAuth.ghRepoSlug({ GITHUB_REPOSITORY: 'SocketDev/vowen' }),
    'SocketDev/vowen',
  )
  assert.equal(mockState.spawnSyncCalls.length, 0)

  mockState.spawnSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'SocketDev/from-gh\n',
  })
  assert.equal(ghAuth.ghRepoSlug(), 'SocketDev/from-gh')
  assert.deepEqual(mockState.spawnSyncCalls[0], {
    args: ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'],
    cmd: 'gh',
    options: { encoding: 'utf8' },
  })

  mockState.spawnSyncImpl = () => ({
    status: 1,
    stderr: 'no remote',
    stdout: undefined,
  })
  assert.equal(ghAuth.ghRepoSlug({}), undefined)
})

test('parseGhContentsCapability handles exit codes, true, false, unexpected, and empty output', () => {
  assert.deepEqual(
    ghAuth.parseGhContentsCapability({
      code: 1,
      output: 'HTTP 404: Not Found\nextra line',
      repo: 'org/repo',
    }),
    {
      detail:
        'the token could not read org/repo (gh api exited 1: HTTP 404: Not Found)',
      repo: 'org/repo',
      writesContents: false,
    },
  )

  assert.deepEqual(
    ghAuth.parseGhContentsCapability({
      code: 2,
      output: '   \n',
      repo: 'org/repo',
    }),
    {
      detail: 'the token could not read org/repo (gh api exited 2)',
      repo: 'org/repo',
      writesContents: false,
    },
  )

  assert.deepEqual(
    ghAuth.parseGhContentsCapability({
      code: 0,
      output: 'true\n',
      repo: 'org/repo',
    }),
    {
      detail: 'the token carries contents: write on org/repo',
      repo: 'org/repo',
      writesContents: true,
    },
  )

  assert.deepEqual(
    ghAuth.parseGhContentsCapability({
      code: 0,
      output: 'false\n',
      repo: 'org/repo',
    }),
    {
      detail:
        'the token authenticates against org/repo but is READ-ONLY there (permissions.push is false), so it can create neither a tag nor a release',
      repo: 'org/repo',
      writesContents: false,
    },
  )

  assert.deepEqual(
    ghAuth.parseGhContentsCapability({
      code: 0,
      output: 'null',
      repo: 'org/repo',
    }),
    {
      detail:
        'GitHub reported no permissions.push for org/repo (saw "null"), so the token\'s write access could not be established',
      repo: 'org/repo',
      writesContents: false,
    },
  )

  assert.deepEqual(
    ghAuth.parseGhContentsCapability({
      code: 0,
      output: '  ',
      repo: 'org/repo',
    }),
    {
      detail:
        "GitHub reported no permissions.push for org/repo (saw (empty)), so the token's write access could not be established",
      repo: 'org/repo',
      writesContents: false,
    },
  )
})

test('readGhContentsCapability handles missing repo, explicit repo, null status, and env fallback', t => {
  resetMocks(t)
  setEnvTemp(t, { GITHUB_REPOSITORY: undefined })

  mockState.spawnSyncImpl = () => ({
    status: 1,
    stderr: '',
    stdout: '',
  })
  assert.deepEqual(ghAuth.readGhContentsCapability(), {
    detail:
      "the repository could not be resolved (no GITHUB_REPOSITORY and no gh remote), so the token's write access could not be checked",
    repo: undefined,
    writesContents: false,
  })
  assert.equal(mockState.spawnSyncCalls.length, 1)

  mockState.spawnSyncCalls = []
  mockState.spawnSyncImpl = () => ({
    status: null,
    stderr: null,
    stdout: undefined,
  })
  assert.deepEqual(ghAuth.readGhContentsCapability({ repo: 'org/explicit' }), {
    detail: 'the token could not read org/explicit (gh api exited 1)',
    repo: 'org/explicit',
    writesContents: false,
  })
  assert.deepEqual(mockState.spawnSyncCalls[0], {
    args: ['api', 'repos/org/explicit', '--jq', '.permissions.push'],
    cmd: 'gh',
    options: { encoding: 'utf8' },
  })

  process.env['GITHUB_REPOSITORY'] = 'org/from-env'
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'true\n',
  })
  assert.deepEqual(ghAuth.readGhContentsCapability(), {
    detail: 'the token carries contents: write on org/from-env',
    repo: 'org/from-env',
    writesContents: true,
  })
})

test('ghRunnerAuthProblems checks authentication and capability.writesContents', () => {
  assert.deepEqual(
    ghAuth.ghRunnerAuthProblems(
      {
        account: undefined,
        authenticated: false,
        keyring: false,
        scopes: [],
        tokenSource: undefined,
      },
      { detail: 'ok', repo: 'org/repo', writesContents: true },
    ),
    ['not signed in to GitHub'],
  )

  const authed: GhAuthModule.GhAuthState = {
    account: 'app[bot]',
    authenticated: true,
    keyring: false,
    scopes: [],
    tokenSource: 'GH_TOKEN',
  }
  assert.deepEqual(
    ghAuth.ghRunnerAuthProblems(authed, {
      detail: 'ok',
      repo: 'org/repo',
      writesContents: true,
    }),
    [],
  )
  assert.deepEqual(
    ghAuth.ghRunnerAuthProblems(authed, {
      detail: 'read only',
      repo: 'org/repo',
      writesContents: false,
    }),
    ['read only'],
  )
})

test('formatGhAuthFailure handles default, workflow, custom fix, and custom wanted', () => {
  const workflowMsg = ghAuth.formatGhAuthFailure({
    flow: 'release',
    problems: ['the token is missing the workflow scope'],
    requiredScopes: ['repo', 'workflow'],
  })
  assert.match(
    workflowMsg,
    /release needs an authenticated gh before it starts\./,
  )
  assert.match(workflowMsg, /carrying repo and workflow\./)
  assert.ok(workflowMsg.includes(`Fix: ${ghAuth.GH_LOGIN_FIX}`))

  const plainMsg = ghAuth.formatGhAuthFailure({
    flow: 'npm',
    problems: ['not signed in to GitHub'],
    requiredScopes: [],
  })
  assert.match(plainMsg, /wanted an authenticated GitHub CLI login\./)
  assert.match(
    plainMsg,
    /Fix: gh auth login --hostname github\.com --git-protocol ssh --web/,
  )

  const scopedMsg = ghAuth.formatGhAuthFailure({
    flow: 'cargo',
    problems: ['the token is missing the read:org scope'],
    requiredScopes: ['read:org'],
  })
  assert.match(scopedMsg, /--scopes read:org --web/)

  const customMsg = ghAuth.formatGhAuthFailure({
    fix: 'custom-fix-cmd',
    flow: 'custom',
    problems: ['bad token'],
    requiredScopes: [],
    wanted: 'a valid custom token',
  })
  assert.match(customMsg, /wanted a valid custom token\./)
  assert.match(customMsg, /Fix: custom-fix-cmd/)
})

test('readGhAuthState combines stdout and stderr from gh auth status', t => {
  resetMocks(t)

  mockState.spawnSyncImpl = () => ({
    status: 0,
    stderr:
      "  ✓ Logged in to github.com account octocat (keyring)\n  - Token scopes: 'repo'\n",
    stdout: undefined,
  })
  assert.deepEqual(ghAuth.readGhAuthState(), {
    account: 'octocat',
    authenticated: true,
    keyring: true,
    scopes: ['repo'],
    tokenSource: 'keyring',
  })

  mockState.spawnSyncImpl = () => ({
    status: 1,
    stderr: null,
    stdout: null,
  })
  assert.deepEqual(ghAuth.readGhAuthState(), {
    account: undefined,
    authenticated: false,
    keyring: false,
    scopes: [],
    tokenSource: undefined,
  })
})

test('assertGhAuth validates developer logins and runner tokens', t => {
  resetMocks(t)
  setEnvTemp(t, {
    CI: undefined,
    GITHUB_ACTIONS: undefined,
    GITHUB_REPOSITORY: undefined,
  })

  // Developer login: succeeds with required scopes.
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stderr:
      "  ✓ Logged in to github.com account dev (keyring)\n  - Token scopes: 'repo', 'workflow'\n",
    stdout: '',
  })
  assert.doesNotThrow(() =>
    ghAuth.assertGhAuth({ flow: 'publish', requiredScopes: ['repo'] }),
  )
  assert.doesNotThrow(() => ghAuth.assertGhAuth({ flow: 'publish' }))

  // Developer login: fails when missing scope, preserving custom fix.
  assert.throws(
    () =>
      ghAuth.assertGhAuth({
        fix: 'run custom login',
        flow: 'publish',
        requiredScopes: ['admin:org'],
      }),
    /publish needs an authenticated gh[\s\S]*the token is missing the admin:org scope[\s\S]*Fix: run custom login/,
  )

  // Runner token: skips capability check when appGrantVerified is true.
  process.env['GITHUB_ACTIONS'] = 'true'
  process.env['GITHUB_REPOSITORY'] = 'SocketDev/vowen'
  mockState.spawnSyncCalls = []
  mockState.spawnSyncImpl = () => ({
    status: 0,
    stderr:
      '  ✓ Logged in to github.com account github-actions[bot] (GH_TOKEN)\n',
    stdout: '',
  })
  assert.doesNotThrow(() =>
    ghAuth.assertGhAuth({ appGrantVerified: true, flow: 'ci-release' }),
  )
  assert.equal(mockState.spawnSyncCalls.length, 1)

  // Runner token: probes capability and passes when permissions.push is true.
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'auth') {
      return {
        status: 0,
        stderr: '  ✓ Logged in to github.com account bot (GH_TOKEN)\n',
        stdout: '',
      }
    }
    return { status: 0, stderr: '', stdout: 'true\n' }
  }
  assert.doesNotThrow(() => ghAuth.assertGhAuth({ flow: 'ci-release' }))

  // Runner token: fails with GH_APP_GRANT_FIX and resolved repo name when read-only.
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'auth') {
      return {
        status: 0,
        stderr: '  ✓ Logged in to github.com account bot (GH_TOKEN)\n',
        stdout: '',
      }
    }
    return { status: 0, stderr: '', stdout: 'false\n' }
  }
  assert.throws(
    () => ghAuth.assertGhAuth({ flow: 'ci-release' }),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /READ-ONLY/)
      assert.match(err.message, /SocketDev\/vowen's contents/)
      assert.ok(err.message.includes(ghAuth.GH_APP_GRANT_FIX))
      return true
    },
  )

  // Runner token: fails with fallback "this repository's contents" when repo is unresolved.
  delete process.env['GITHUB_REPOSITORY']
  mockState.spawnSyncImpl = (_cmd, args) => {
    if (args[0] === 'auth') {
      return {
        status: 0,
        stderr: '  ✓ Logged in to github.com account bot (GH_TOKEN)\n',
        stdout: '',
      }
    }
    return { status: 1, stderr: '', stdout: '' }
  }
  assert.throws(
    () => ghAuth.assertGhAuth({ flow: 'ci-release' }),
    /wanted a token that can write this repository's contents/,
  )
})

test('refreshScopeArgs builds gh auth refresh arguments for add and remove', () => {
  assert.deepEqual(ghAuth.refreshScopeArgs({}), [
    'auth',
    'refresh',
    '-h',
    'github.com',
  ])
  assert.deepEqual(ghAuth.refreshScopeArgs({ add: 'workflow' }), [
    'auth',
    'refresh',
    '-h',
    'github.com',
    '-s',
    'workflow',
  ])
  assert.deepEqual(ghAuth.refreshScopeArgs({ remove: 'workflow' }), [
    'auth',
    'refresh',
    '-h',
    'github.com',
    '-r',
    'workflow',
  ])
  assert.deepEqual(
    ghAuth.refreshScopeArgs({ add: 'read:org', remove: 'workflow' }),
    ['auth', 'refresh', '-h', 'github.com', '-s', 'read:org', '-r', 'workflow'],
  )
})
