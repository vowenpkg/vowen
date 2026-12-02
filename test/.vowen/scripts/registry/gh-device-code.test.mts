import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface ExecFileCall {
  args: readonly string[]
  file: string
  options: Record<string, unknown>
}

interface OpenBrowseCall {
  allowedOrigins: readonly string[]
  group: string
  targetUrl: string
}

interface FakeBrowseTask {
  closeCalls: number
  close(): Promise<void>
  handoff(reason: string, timeoutMs?: number): Promise<unknown>
}

interface DeviceCodeMockState {
  execFileCalls: ExecFileCall[]
  execFileHandler: (
    file: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ stdout: string; stderr: string }>
  openBrowseCalls: OpenBrowseCall[]
  openBrowseHandler: (options: OpenBrowseCall) => Promise<FakeBrowseTask>
  originRemoteUrl: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.ghDeviceCodeMocks')
const mockState: DeviceCodeMockState = {
  execFileCalls: [],
  execFileHandler: async () => ({ stdout: '', stderr: '' }),
  openBrowseCalls: [],
  openBrowseHandler: async () => ({
    closeCalls: 0,
    async close() {
      this.closeCalls += 1
    },
    async handoff() {
      return { outcome: 'continued' }
    },
  }),
  originRemoteUrl: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-device-code-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDeviceCodeMocks')]
          export function execFile(file, args, options, callback) {
            let opts = options
            let cb = callback
            if (typeof opts === 'function') {
              cb = opts
              opts = {}
            }
            state.execFileCalls.push({ file, args: [...args], options: opts ?? {} })
            state.execFileHandler(file, args, opts ?? {}).then(
              result => cb(null, result),
              error => cb(error),
            )
          }
        `,
      }
    }
    if (url === 'mock:gh-device-code-browse-task') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghDeviceCodeMocks')]
          export function openBrowseTask(options) {
            state.openBrowseCalls.push(options)
            return state.openBrowseHandler(options)
          }
        `,
      }
    }
    if (url === 'mock:gh-device-code-path-to-repo') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { parseGitRemoteUrl } from '${new URL('../../../../.vowen/scripts/fs/path-to-repo.mts', import.meta.url).href}'
          const state = globalThis[Symbol.for('vowen.test.ghDeviceCodeMocks')]
          export function getOriginRemoteUrl() {
            return state.originRemoteUrl
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/gh-device-code.mts')
    ) {
      if (specifier === 'node:child_process') {
        return {
          shortCircuit: true,
          url: 'mock:gh-device-code-child-process',
        }
      }
      if (specifier === '../browser/browse/task.mts') {
        return { shortCircuit: true, url: 'mock:gh-device-code-browse-task' }
      }
      if (specifier === '../fs/path-to-repo.mts') {
        return { shortCircuit: true, url: 'mock:gh-device-code-path-to-repo' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DEVICE_CODE_LENGTH,
  DEVICE_LOGIN_URL,
  DEVICE_SUCCESS_PATH,
  GITHUB_ORIGIN,
  deviceFlowOrg,
  enterDeviceCodeInBrowser,
  formatDeviceCode,
  gitConfiguredLogin,
  isGithubLogin,
  normalizeDeviceCode,
} = await import('../../../../.vowen/scripts/registry/gh-device-code.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.execFileCalls.length = 0
  mockState.execFileHandler = async () => ({ stdout: '', stderr: '' })
  mockState.openBrowseCalls.length = 0
  mockState.openBrowseHandler = async () => ({
    closeCalls: 0,
    async close() {
      this.closeCalls += 1
    },
    async handoff() {
      return { outcome: 'continued' }
    },
  })
  mockState.originRemoteUrl = undefined
}

test('exports expected device code constants and helpers', () => {
  assert.equal(GITHUB_ORIGIN, 'https://github.com')
  assert.equal(
    DEVICE_LOGIN_URL,
    'https://github.com/login/device?skip_account_picker=true',
  )
  assert.equal(DEVICE_SUCCESS_PATH, '/login/device/success')
  assert.equal(DEVICE_CODE_LENGTH, 8)

  assert.equal(normalizeDeviceCode('fc47-db80'), 'FC47DB80')
  assert.equal(normalizeDeviceCode('  a1b2 c3d4 '), 'A1B2C3D4')
  assert.equal(normalizeDeviceCode('short'), '')
  assert.equal(formatDeviceCode('FC47DB80'), 'FC47-DB80')
})

test('isGithubLogin validates GitHub login rules', () => {
  assert.equal(isGithubLogin('octocat'), true)
  assert.equal(isGithubLogin('my-org-1'), true)
  assert.equal(isGithubLogin('a'.repeat(39)), true)

  assert.equal(isGithubLogin(''), false)
  assert.equal(isGithubLogin('a'.repeat(40)), false)
  assert.equal(isGithubLogin('-leading'), false)
  assert.equal(isGithubLogin('trailing-'), false)
  assert.equal(isGithubLogin('double--dash'), false)
  assert.equal(isGithubLogin('bad_char'), false)
})

test('deviceFlowOrg validates explicit repository and falls back to origin remote', () => {
  resetMocks()

  assert.equal(deviceFlowOrg({ repository: 'vowen/core' }), 'vowen')
  assert.throws(
    () => deviceFlowOrg({ repository: 'invalid' }),
    /GitHub target is invalid/u,
  )
  assert.throws(
    () => deviceFlowOrg({ repository: '-bad/repo' }),
    /GitHub target is invalid/u,
  )
  assert.throws(
    () => deviceFlowOrg({ repository: 'owner/bad$repo' }),
    /GitHub target is invalid/u,
  )
  assert.throws(
    () => deviceFlowOrg({ repository: 'owner/repo/extra' }),
    /GitHub target is invalid/u,
  )

  mockState.originRemoteUrl = undefined
  assert.equal(deviceFlowOrg(), '')

  mockState.originRemoteUrl = 'not-a-remote-url'
  assert.equal(deviceFlowOrg(), '')

  mockState.originRemoteUrl = 'https://github.com/my-org/my-repo.git'
  assert.equal(deviceFlowOrg(), 'my-org')
})

test('gitConfiguredLogin returns valid git user.name or empty string on invalid/error', async () => {
  resetMocks()

  mockState.execFileHandler = async () => ({
    stdout: 'octocat\n',
    stderr: '',
  })
  assert.equal(await gitConfiguredLogin(), 'octocat')

  mockState.execFileHandler = async () => ({
    stdout: 'Octo Cat\n',
    stderr: '',
  })
  assert.equal(await gitConfiguredLogin(), '')

  mockState.execFileHandler = async () => {
    throw new Error('git missing')
  }
  assert.equal(await gitConfiguredLogin(), '')
})

test('enterDeviceCodeInBrowser returns empty on invalid code, pre-aborted signal, or expired deadline', async () => {
  resetMocks()

  assert.equal(await enterDeviceCodeInBrowser('bad'), '')

  const aborted = new AbortController()
  aborted.abort()
  assert.equal(
    await enterDeviceCodeInBrowser('FC47-DB80', { signal: aborted.signal }),
    '',
  )

  assert.equal(
    await enterDeviceCodeInBrowser('FC47-DB80', {
      deadline: Date.now() - 1000,
    }),
    '',
  )
  assert.equal(
    await enterDeviceCodeInBrowser('FC47-DB80', {
      deadline: Number.NaN,
    }),
    '',
  )
  assert.equal(mockState.openBrowseCalls.length, 0)
})

test('enterDeviceCodeInBrowser rejects invalid expectedLogin', async () => {
  resetMocks()

  await assert.rejects(
    () =>
      enterDeviceCodeInBrowser('FC47-DB80', {
        expectedLogin: 'bad login',
      }),
    /GitHub identity is invalid/u,
  )
  assert.equal(mockState.openBrowseCalls.length, 0)
})

test('enterDeviceCodeInBrowser completes approval with gh session login and closes browser task', async () => {
  resetMocks()

  let createdTask: FakeBrowseTask | undefined
  mockState.execFileHandler = async file => {
    assert.equal(file, 'gh')
    return { stdout: 'OctoCat\n', stderr: '' }
  }
  mockState.openBrowseHandler = async options => {
    assert.deepEqual(options, {
      allowedOrigins: [GITHUB_ORIGIN],
      group: 'github-device-authorization',
      targetUrl: DEVICE_LOGIN_URL,
    })
    createdTask = {
      closeCalls: 0,
      async close() {
        this.closeCalls += 1
      },
      async handoff(reason, timeoutMs) {
        assert.match(reason, /one-time code/u)
        assert.ok((timeoutMs ?? 0) > 0)
        return { outcome: 'continued' }
      },
    }
    return createdTask
  }

  const login = await enterDeviceCodeInBrowser('FC47-DB80')
  assert.equal(login, 'OctoCat')
  assert.equal(createdTask?.closeCalls, 1)
  assert.equal(mockState.execFileCalls.length, 2)
})

test('enterDeviceCodeInBrowser falls back to gitConfiguredLogin when gh session is unauthenticated', async () => {
  resetMocks()

  let ghCallCount = 0
  mockState.execFileHandler = async file => {
    if (file === 'gh') {
      ghCallCount += 1
      if (ghCallCount === 1) {
        throw new Error('not logged in')
      }
      return { stdout: 'git-user\n', stderr: '' }
    }
    return { stdout: 'git-user\n', stderr: '' }
  }

  const login = await enterDeviceCodeInBrowser('FC47-DB80')
  assert.equal(login, 'git-user')
  assert.deepEqual(
    mockState.execFileCalls.map(call => call.file),
    ['gh', 'git', 'gh'],
  )
})

test('enterDeviceCodeInBrowser returns empty when handoff is not continued or authenticated login mismatches', async () => {
  resetMocks()

  mockState.openBrowseHandler = async () => ({
    closeCalls: 0,
    async close() {
      this.closeCalls += 1
    },
    async handoff() {
      return { outcome: 'cancelled' }
    },
  })
  assert.equal(
    await enterDeviceCodeInBrowser('FC47-DB80', { expectedLogin: 'octocat' }),
    '',
  )

  mockState.openBrowseHandler = async () => ({
    closeCalls: 0,
    async close() {
      this.closeCalls += 1
    },
    async handoff() {
      return { outcome: 'continued' }
    },
  })
  mockState.execFileHandler = async () => ({
    stdout: 'different-user\n',
    stderr: '',
  })
  assert.equal(
    await enterDeviceCodeInBrowser('FC47-DB80', { expectedLogin: 'octocat' }),
    '',
  )

  mockState.execFileHandler = async () => ({
    stdout: 'not valid login!\n',
    stderr: '',
  })
  assert.equal(
    await enterDeviceCodeInBrowser('FC47-DB80', { expectedLogin: '' }),
    '',
  )
})

test('enterDeviceCodeInBrowser rethrows non-abort errors from openBrowseTask and handoff', async () => {
  resetMocks()

  mockState.openBrowseHandler = async () => {
    throw new Error('browse launch failed')
  }
  await assert.rejects(
    () => enterDeviceCodeInBrowser('FC47-DB80', { expectedLogin: 'octocat' }),
    /browse launch failed/u,
  )

  let createdTask: FakeBrowseTask | undefined
  mockState.openBrowseHandler = async () => {
    createdTask = {
      closeCalls: 0,
      async close() {
        this.closeCalls += 1
      },
      async handoff() {
        throw new Error('handoff failed')
      },
    }
    return createdTask
  }
  await assert.rejects(
    () => enterDeviceCodeInBrowser('FC47-DB80', { expectedLogin: 'octocat' }),
    /handoff failed/u,
  )
  assert.equal(createdTask?.closeCalls, 1)
})

test('enterDeviceCodeInBrowser aborts cleanly while openBrowseTask is pending and closes late task', async () => {
  resetMocks()

  const ac = new AbortController()
  let resolvePending: ((task: FakeBrowseTask) => void) | undefined
  let lateCloseCalls = 0

  mockState.openBrowseHandler = async () =>
    await new Promise<FakeBrowseTask>(resolve => {
      resolvePending = resolve
      ac.abort()
    })

  const result = await enterDeviceCodeInBrowser('FC47-DB80', {
    expectedLogin: 'octocat',
    signal: ac.signal,
  })
  assert.equal(result, '')

  resolvePending?.({
    closeCalls: 0,
    async close() {
      lateCloseCalls += 1
    },
    async handoff() {
      return { outcome: 'continued' }
    },
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(lateCloseCalls, 1)

  const ac2 = new AbortController()
  let rejectPending: ((error: Error) => void) | undefined
  mockState.openBrowseHandler = async () =>
    await new Promise<FakeBrowseTask>((_resolve, reject) => {
      rejectPending = reject
      setTimeout(() => ac2.abort(), 5)
    })

  const result2 = await enterDeviceCodeInBrowser('FC47-DB80', {
    expectedLogin: 'octocat',
    signal: ac2.signal,
  })
  assert.equal(result2, '')
  rejectPending?.(new Error('late rejection'))
  await new Promise(resolve => setTimeout(resolve, 10))
})

test('enterDeviceCodeInBrowser aborts when deadline timer expires', async () => {
  resetMocks()

  let closeCalls = 0
  mockState.openBrowseHandler = async () => ({
    closeCalls: 0,
    async close() {
      closeCalls += 1
    },
    async handoff() {
      return await new Promise(() => {})
    },
  })

  const result = await enterDeviceCodeInBrowser('FC47-DB80', {
    deadline: Date.now() + 25,
    expectedLogin: 'octocat',
  })
  assert.equal(result, '')
  assert.equal(closeCalls, 1)
})
