import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface CaptureResult {
  code: number
  stdout: string
}

interface TagRefCall {
  repo: string
  sha: string
  tag: string
  token: string
}

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface ReconcileMockState {
  captureCalls: CaptureCall[]
  captureHandler: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<CaptureResult> | CaptureResult
  createTagRefCalls: TagRefCall[]
  createTagRefHandler: (cfg: TagRefCall) => Promise<void>
  logs: LogEntry[]
  rootPath: string
}

const MOCK_KEY = Symbol.for('vowen.test.releaseGitReconcileMocks')
const mockState: ReconcileMockState = {
  captureCalls: [],
  captureHandler: () => ({ code: 0, stdout: '' }),
  createTagRefCalls: [],
  createTagRefHandler: async () => {},
  logs: [],
  rootPath: '/mock/repo',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:reconcile-github-git-refs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGitReconcileMocks')]
          export async function createTagRef(cfg) {
            state.createTagRefCalls.push(cfg)
            return state.createTagRefHandler(cfg)
          }
        `,
      }
    }
    if (url === 'mock:reconcile-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGitReconcileMocks')]
          export const rootPath = state.rootPath
          export const logger = {
            fail(message) { state.logs.push({ level: 'fail', message }) },
            log(message) { state.logs.push({ level: 'log', message }) },
          }
          export async function runCapture(cmd, args, cwd) {
            state.captureCalls.push({ cmd, args: [...args], cwd })
            return state.captureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/release/git/reconcile.mts')
    ) {
      if (specifier === '../../lib/github-git-refs.mts') {
        return { shortCircuit: true, url: 'mock:reconcile-github-git-refs' }
      }
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:reconcile-registry-shared' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { ensureLocalTag, pushTagToOrigin, verifyRemoteTagCommit } =
  await import('../../../../../.vowen/scripts/release/git/reconcile.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.captureCalls.length = 0
  mockState.createTagRefCalls.length = 0
  mockState.logs.length = 0
  mockState.captureHandler = () => ({ code: 0, stdout: '' })
  mockState.createTagRefHandler = async () => {}
}

async function withProcessEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const prev = new Map<string, string | undefined>()
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, process.env[k])
    if (v === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = v
    }
  }
  try {
    await fn()
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) {
        delete process.env[k]
      } else {
        process.env[k] = v
      }
    }
  }
}

test('ensureLocalTag handles existing matching, mismatched, and missing tags', async t => {
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
  })

  // Existing tag without expected commit returns true without checking commit.
  resetMocks()
  mockState.captureHandler = () => ({ code: 0, stdout: 'abc123\n' })
  assert.equal(await ensureLocalTag('v1.0.0', undefined), true)
  assert.equal(mockState.captureCalls.length, 1)

  // Existing tag matching expected commit returns true.
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'rev-parse' && args[1] === '-q') {
      return { code: 0, stdout: 'tag-obj\n' }
    }
    return { code: 0, stdout: 'deadbeef123456\n' }
  }
  assert.equal(await ensureLocalTag('v1.0.0', 'deadbeef123456'), true)

  // Existing tag pointing to different commit fails without setting exitCode.
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[1] === '-q') {
      return { code: 0, stdout: 'tag-obj\n' }
    }
    return { code: 0, stdout: 'othercommit\n' }
  }
  assert.equal(await ensureLocalTag('v1.0.0', 'deadbeef123456'), false)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /saw othercommit, expected staged commit deadbeef123456/,
  )

  // Existing tag that fails rev-parse ^{commit} reports unresolved commit.
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[1] === '-q') {
      return { code: 0, stdout: 'tag-obj\n' }
    }
    return { code: 1, stdout: '' }
  }
  assert.equal(await ensureLocalTag('v1.0.0', 'deadbeef123456'), false)
  assert.match(mockState.logs[0]?.message ?? '', /saw unresolved commit/)

  // Missing tag created at commit succeeds and logs short SHA.
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'rev-parse') {
      return { code: 1, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }
  assert.equal(await ensureLocalTag('v1.0.0', 'abcdef1234567890'), true)
  assert.deepEqual(mockState.captureCalls[1]?.args, [
    'tag',
    'v1.0.0',
    'abcdef1234567890',
  ])
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Created tag v1\.0\.0 at abcdef123456 \(the staged content commit\)\./,
  )

  // Missing tag created without commit succeeds.
  resetMocks()
  mockState.captureHandler = (_cmd, args) =>
    args[0] === 'rev-parse' ? { code: 1, stdout: '' } : { code: 0, stdout: '' }
  assert.equal(await ensureLocalTag('v1.0.1', undefined), true)
  assert.deepEqual(mockState.captureCalls[1]?.args, ['tag', 'v1.0.1'])
  assert.equal(mockState.logs[0]?.message, 'Created tag v1.0.1.')

  // Missing tag where `git tag` fails with commit sets process.exitCode = 1.
  resetMocks()
  process.exitCode = 0
  mockState.captureHandler = () => ({ code: 1, stdout: '' })
  assert.equal(await ensureLocalTag('v1.0.2', 'deadbeef'), false)
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs[0]?.message,
    'could not create tag v1.0.2 at deadbeef',
  )

  // Missing tag where `git tag` fails without commit sets process.exitCode = 1.
  resetMocks()
  process.exitCode = 0
  mockState.captureHandler = () => ({ code: 1, stdout: '' })
  assert.equal(await ensureLocalTag('v1.0.3', undefined), false)
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs[0]?.message, 'could not create tag v1.0.3')
})

test('pushTagToOrigin handles direct push, existing remote match/mismatch, and API fallback', async t => {
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
  })

  // Direct `git push` succeeds.
  resetMocks()
  assert.equal(await pushTagToOrigin('v1.0.0'), true)
  assert.deepEqual(mockState.captureCalls[0]?.args, [
    'push',
    'origin',
    'v1.0.0',
  ])

  // Direct push fails, remote has peeled annotated tag matching local commit.
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'push') {
      return { code: 128, stdout: '' }
    }
    if (args[0] === 'ls-remote') {
      return {
        code: 0,
        stdout:
          'tagobj111\trefs/tags/v1.0.0\r\ncommit222\trefs/tags/v1.0.0^{}\r\n',
      }
    }
    return { code: 0, stdout: 'commit222\n' }
  }
  assert.equal(await pushTagToOrigin('v1.0.0'), true)
  assert.equal(
    mockState.logs[0]?.message,
    'Tag v1.0.0 already on origin; continuing.',
  )

  // Direct push fails, remote has lightweight tag matching local commit.
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'push') {
      return { code: 1, stdout: '' }
    }
    if (args[0] === 'ls-remote') {
      return { code: 0, stdout: 'commit333 refs/tags/v1.0.0\n' }
    }
    return { code: 0, stdout: 'commit333\n' }
  }
  assert.equal(await pushTagToOrigin('v1.0.0'), true)

  // Remote tag exists but mismatches local commit (or local rev-parse fails).
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'push') {
      return { code: 1, stdout: '' }
    }
    if (args[0] === 'ls-remote') {
      return { code: 0, stdout: 'remote999\trefs/tags/v1.0.0\n' }
    }
    return { code: 0, stdout: 'local111\n' }
  }
  assert.equal(await pushTagToOrigin('v1.0.0'), false)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /saw remote999, expected local commit local111/,
  )

  // Remote line has ref without sha and local rev-parse fails -> unresolved commit fallback.
  resetMocks()
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'push') {
      return { code: 1, stdout: '' }
    }
    if (args[0] === 'ls-remote') {
      return { code: 0, stdout: '\trefs/tags/v1.0.0\n' }
    }
    return { code: 1, stdout: '' }
  }
  assert.equal(await pushTagToOrigin('v1.0.0'), false)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /saw unresolved commit, expected local commit unresolved commit/,
  )

  // Remote does not carry tag and env/tagSha missing -> fails and sets exitCode = 1.
  resetMocks()
  process.exitCode = 0
  mockState.captureHandler = (_cmd, args) => {
    if (args[0] === 'push') {
      return { code: 128, stdout: '' }
    }
    if (args[0] === 'ls-remote') {
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: 'tagsha123\n' }
  }
  await withProcessEnv(
    {
      GITHUB_REPOSITORY: undefined,
      RELEASE_APP_TOKEN: undefined,
      GH_TOKEN: undefined,
      GITHUB_TOKEN: undefined,
    },
    async () => {
      assert.equal(await pushTagToOrigin('v1.0.0'), false)
    },
  )
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs[0]?.message ?? '',
    /could not push tag v1\.0\.0 to origin \(git push exited 128\)/,
  )

  // Remote does not carry tag; fallback via GitHub API using RELEASE_APP_TOKEN, GH_TOKEN, and GITHUB_TOKEN.
  for (const tokenEnv of [
    {
      RELEASE_APP_TOKEN: 'app-tok',
      GH_TOKEN: undefined,
      GITHUB_TOKEN: undefined,
    },
    {
      RELEASE_APP_TOKEN: undefined,
      GH_TOKEN: 'gh-tok',
      GITHUB_TOKEN: undefined,
    },
    {
      RELEASE_APP_TOKEN: undefined,
      GH_TOKEN: undefined,
      GITHUB_TOKEN: 'gha-tok',
    },
  ]) {
    resetMocks()
    mockState.captureHandler = (_cmd, args) => {
      if (args[0] === 'push') {
        return { code: 128, stdout: '' }
      }
      if (args[0] === 'ls-remote') {
        return { code: 1, stdout: '' }
      }
      return { code: 0, stdout: 'tagsha999\n' }
    }
    await withProcessEnv(
      { GITHUB_REPOSITORY: 'owner/repo', ...tokenEnv },
      async () => {
        assert.equal(await pushTagToOrigin('v1.0.0'), true)
      },
    )
    assert.equal(mockState.createTagRefCalls.length, 1)
    assert.equal(mockState.createTagRefCalls[0]?.repo, 'owner/repo')
    assert.equal(mockState.createTagRefCalls[0]?.sha, 'tagsha999')
    assert.equal(mockState.createTagRefCalls[0]?.tag, 'v1.0.0')
    assert.equal(
      mockState.logs[0]?.message,
      'Created tag v1.0.0 on origin via the GitHub API.',
    )
  }
})

test('verifyRemoteTagCommit checks ls-remote exit status, missing tag, mismatch, and match', async () => {
  // ls-remote fails.
  resetMocks()
  mockState.captureHandler = () => ({ code: 128, stdout: '' })
  assert.equal(await verifyRemoteTagCommit('v2.0.0', 'abc123'), false)
  assert.equal(
    mockState.logs[0]?.message,
    'Cannot verify reserved tag v2.0.0 on origin.',
  )

  // ls-remote returns no matching tag.
  resetMocks()
  mockState.captureHandler = () => ({ code: 0, stdout: '' })
  assert.equal(await verifyRemoteTagCommit('v2.0.0', 'abc123'), false)
  assert.match(mockState.logs[0]?.message ?? '', /saw no remote tag\./)

  // ls-remote returns mismatched commit.
  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: 'wrongsha\trefs/tags/v2.0.0\n',
  })
  assert.equal(await verifyRemoteTagCommit('v2.0.0', 'abc123'), false)
  assert.match(mockState.logs[0]?.message ?? '', /saw wrongsha\./)

  // ls-remote returns matching peeled commit.
  resetMocks()
  mockState.captureHandler = () => ({
    code: 0,
    stdout: 'tagobj\trefs/tags/v2.0.0\nabc123\trefs/tags/v2.0.0^{}\n',
  })
  assert.equal(await verifyRemoteTagCommit('v2.0.0', 'abc123'), true)
})
