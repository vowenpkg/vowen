import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

type SpawnResult = {
  code: number | null
  signal: NodeJS.Signals | null
  stderr: string
  stdout: string
}

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options: Record<string, unknown>,
) => Promise<SpawnResult>

interface MockState {
  env: Record<string, string | undefined>
  spawn: SpawnHandler
  spawnCalls: Array<{ args: string[]; command: string }>
}

const STATE_SYMBOL = Symbol.for('vowen.test.releaseChecksums.githubAuth.state')

const state: MockState = {
  env: {},
  spawn: async () => ({ code: 1, signal: null, stderr: '', stdout: '' }),
  spawnCalls: [],
}

;(globalThis as Record<symbol, unknown>)[STATE_SYMBOL] = state

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.releaseChecksums.githubAuth.state')
export async function spawn(command, args = [], options = {}) {
  const s = globalThis[sym]
  s.spawnCalls.push({ command, args: [...args] })
  return await s.spawn(command, args, options)
}
`)}`

const runtimeMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.releaseChecksums.githubAuth.state')
export function getEnvValue(key) {
  return globalThis[sym].env[key]
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url.endsWith('/.vowen/scripts/process/child-process.mts')) {
      return { shortCircuit: true, url: childProcessMockUrl }
    }
    if (resolved.url.endsWith('/.vowen/scripts/paths/runtime.mts')) {
      return { shortCircuit: true, url: runtimeMockUrl }
    }
    return resolved
  },
})

const {
  clearReleaseChecksumGithubTokenCache,
  getReleaseChecksumGithubHeaders,
  resolveReleaseChecksumGithubToken,
} =
  await import('../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/github-auth.mts')

function resetState(t: test.TestContext): void {
  state.env = {}
  state.spawnCalls = []
  state.spawn = async () => ({ code: 1, signal: null, stderr: '', stdout: '' })
  clearReleaseChecksumGithubTokenCache()
  t.after(() => {
    state.env = {}
    state.spawnCalls = []
    clearReleaseChecksumGithubTokenCache()
  })
}

test('resolves GITHUB_TOKEN and caches across calls until cleared', async t => {
  resetState(t)
  state.env['GITHUB_TOKEN'] = 'env-github-token'
  state.env['GH_TOKEN'] = 'env-gh-token'

  assert.equal(await resolveReleaseChecksumGithubToken(), 'env-github-token')
  assert.equal(state.spawnCalls.length, 0)

  state.env['GITHUB_TOKEN'] = 'mutated-token'
  assert.equal(await resolveReleaseChecksumGithubToken(), 'env-github-token')

  clearReleaseChecksumGithubTokenCache()
  assert.equal(await resolveReleaseChecksumGithubToken(), 'mutated-token')
})

test('falls back to GH_TOKEN when GITHUB_TOKEN is unset', async t => {
  resetState(t)
  state.env['GH_TOKEN'] = 'gh-env-token'

  assert.equal(await resolveReleaseChecksumGithubToken(), 'gh-env-token')
  assert.equal(state.spawnCalls.length, 0)
})

test('falls back to git config github.token when env vars are missing', async t => {
  resetState(t)
  state.spawn = async command => {
    if (command === 'git') {
      return {
        code: 0,
        signal: null,
        stderr: '',
        stdout: '  git-config-token\n',
      }
    }
    return { code: 1, signal: null, stderr: '', stdout: '' }
  }

  assert.equal(await resolveReleaseChecksumGithubToken(), 'git-config-token')
  assert.deepEqual(state.spawnCalls, [
    { args: ['config', 'github.token'], command: 'git' },
  ])
})

test('falls back to gh auth token when git config returns empty or non-zero', async t => {
  resetState(t)
  state.spawn = async command => {
    if (command === 'git') {
      return { code: 0, signal: null, stderr: '', stdout: '   \n' }
    }
    return { code: 0, signal: null, stderr: '', stdout: '  gh-cli-token \n' }
  }

  assert.equal(await resolveReleaseChecksumGithubToken(), 'gh-cli-token')
  assert.deepEqual(state.spawnCalls, [
    { args: ['config', 'github.token'], command: 'git' },
    { args: ['auth', 'token'], command: 'gh' },
  ])
})

test('handles spawn rejections and empty gh stdout gracefully', async t => {
  resetState(t)
  state.spawn = async command => {
    if (command === 'git') {
      throw new Error('git unavailable')
    }
    return { code: 0, signal: null, stderr: '', stdout: '   ' }
  }

  assert.equal(await resolveReleaseChecksumGithubToken(), undefined)

  clearReleaseChecksumGithubTokenCache()
  state.spawn = async () => {
    throw new Error('spawn failed')
  }
  assert.equal(await resolveReleaseChecksumGithubToken(), undefined)
})

test('handles non-zero gh exit code returning undefined', async t => {
  resetState(t)
  state.spawn = async () => ({ code: 1, signal: null, stderr: '', stdout: '' })

  assert.equal(await resolveReleaseChecksumGithubToken(), undefined)
  assert.deepEqual(state.spawnCalls, [
    { args: ['config', 'github.token'], command: 'git' },
    { args: ['auth', 'token'], command: 'gh' },
  ])
})

test('getReleaseChecksumGithubHeaders includes auth when token resolves and merges extra', async t => {
  resetState(t)
  state.env['GITHUB_TOKEN'] = 'default-resolver-token'

  assert.deepEqual(await getReleaseChecksumGithubHeaders(), {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer default-resolver-token',
    'X-GitHub-Api-Version': '2022-11-28',
  })

  assert.deepEqual(
    await getReleaseChecksumGithubHeaders(
      { 'X-Custom': '1' },
      async () => undefined,
    ),
    {
      Accept: 'application/vnd.github+json',
      'X-Custom': '1',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  )

  assert.deepEqual(
    await getReleaseChecksumGithubHeaders(
      { Accept: 'application/octet-stream' },
      async () => 'custom-token',
    ),
    {
      Accept: 'application/octet-stream',
      Authorization: 'Bearer custom-token',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  )
})
