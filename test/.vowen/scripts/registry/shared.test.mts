import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

interface SpawnCall {
  args: string[]
  cmd: string
  options: Record<string, unknown>
}

class FakeChildProcess extends EventEmitter {
  stderr: PassThrough | null = new PassThrough()
  stdin: PassThrough | null = new PassThrough()
  stdout: PassThrough | null = new PassThrough()
}

interface SharedMockState {
  fstatHandler: (fd: number) => { isFile(): boolean }
  logs: string[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    cmd: string,
    args: string[],
    options: Record<string, unknown>,
  ) => FakeChildProcess
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.registrySharedMocks')
const mockState: SharedMockState = {
  fstatHandler: () => ({ isFile: () => false }),
  logs: [],
  spawnCalls: [],
  spawnHandler: () => new FakeChildProcess(),
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:registry-shared-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registrySharedMocks')]
          export function spawn(cmd, args = [], options = {}) {
            state.spawnCalls.push({ cmd, args: [...args], options })
            return state.spawnHandler(cmd, args, options)
          }
        `,
      }
    }
    if (url === 'mock:registry-shared-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { readFileSync as realReadFileSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.registrySharedMocks')]
          export function fstatSync(fd) {
            return state.fstatHandler(fd)
          }
          export const readFileSync = realReadFileSync
        `,
      }
    }
    if (url === 'mock:registry-shared-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registrySharedMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    if (url === 'mock:registry-shared-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registrySharedMocks')]
          export function getDefaultLogger() {
            return {
              log: message => state.logs.push(String(message)),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/registry/shared.mts')) {
      if (specifier === 'node:child_process') {
        return {
          shortCircuit: true,
          url: 'mock:registry-shared-child-process',
        }
      }
      if (specifier === 'node:fs') {
        return {
          shortCircuit: true,
          url: 'mock:registry-shared-fs',
        }
      }
      if (specifier === '../constants/platform.mts') {
        return {
          shortCircuit: true,
          url: 'mock:registry-shared-platform',
        }
      }
      if (specifier === '../logger/default.mts') {
        return {
          shortCircuit: true,
          url: 'mock:registry-shared-logger',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  NON_INTERACTIVE_RENDER_ENV,
  PTY_FILE_STDOUT_MESSAGE,
  buildPtyInvocation,
  extractFirstJson,
  formatApproveHandoff,
  gitShortSha,
  logApproveHandoff,
  logger,
  provenanceAllowed,
  rootPath,
  runCapture,
  runInherit,
  runInheritTee,
  runInheritTty,
  runPtyPumped,
  stdoutIsFileBacked,
} = await import('../../../../.vowen/scripts/registry/shared.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.fstatHandler = () => ({ isFile: () => false })
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => new FakeChildProcess()
  mockState.win32 = false
}

function captureStreams(t: test.TestContext): {
  stderr: string[]
  stdout: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: unknown) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: unknown) => {
    stderr.push(String(chunk))
    return true
  })
  return { stderr, stdout }
}

test('formatApproveHandoff and logApproveHandoff format and log handoff lines', () => {
  resetMocks()
  assert.equal(typeof rootPath, 'string')
  assert.ok(rootPath.length > 0)
  assert.ok(logger)

  assert.deepEqual(
    formatApproveHandoff('pnpm stage approve', 'Approves release.'),
    [`Next: cd ${rootPath} && pnpm stage approve`, 'Approves release.'],
  )
  assert.deepEqual(
    formatApproveHandoff('pnpm stage approve', 'Approves release.', '/repo'),
    ['Next: cd /repo && pnpm stage approve', 'Approves release.'],
  )

  logApproveHandoff('pnpm stage approve', 'Approves release.')
  logApproveHandoff('pnpm stage reject', 'Rejects release.', '/custom')
  assert.deepEqual(mockState.logs, [
    `Next: cd ${rootPath} && pnpm stage approve`,
    'Approves release.',
    'Next: cd /custom && pnpm stage reject',
    'Rejects release.',
  ])
})

test('runInherit passes cwd, optional env, shell flag, and handles exit/error', async () => {
  resetMocks()

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => child.emit('exit', 0))
    return child
  }
  const code0 = await runInherit('pnpm', ['publish'], '/repo')
  assert.equal(code0, 0)
  assert.equal(mockState.spawnCalls[0]!.cmd, 'pnpm')
  assert.deepEqual(mockState.spawnCalls[0]!.args, ['publish'])
  assert.equal(mockState.spawnCalls[0]!.options.cwd, '/repo')
  assert.equal('env' in mockState.spawnCalls[0]!.options, false)
  assert.equal(mockState.spawnCalls[0]!.options.shell, false)
  assert.equal(mockState.spawnCalls[0]!.options.stdio, 'inherit')

  mockState.win32 = true
  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => child.emit('exit', null))
    return child
  }
  const codeNull = await runInherit('npm', ['whoami'], '/repo', {
    CUSTOM_VAR: '1',
  })
  assert.equal(codeNull, 1)
  assert.equal(mockState.spawnCalls[1]!.options.shell, true)
  assert.equal(
    (mockState.spawnCalls[1]!.options.env as NodeJS.ProcessEnv).CUSTOM_VAR,
    '1',
  )

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => child.emit('error', new Error('spawn failed')))
    return child
  }
  await assert.rejects(
    () => runInherit('missing-bin', [], '/repo'),
    /spawn failed/,
  )
})

test('runInheritTee forwards stdout/stderr live, accumulates output, and handles null exit/streams', async t => {
  resetMocks()
  const streams = captureStreams(t)

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => {
      child.stdout!.write('hello ')
      child.stderr!.write('warn ')
      child.stdout!.write('world')
      child.emit('exit', 2)
    })
    return child
  }
  const res = await runInheritTee('pnpm', ['stage'], '/repo', { FOO: 'bar' })
  assert.equal(res.code, 2)
  assert.equal(res.output, 'hello warn world')
  assert.deepEqual(streams.stdout, ['hello ', 'world'])
  assert.deepEqual(streams.stderr, ['warn '])
  assert.deepEqual(mockState.spawnCalls[0]!.options.stdio, [
    'inherit',
    'pipe',
    'pipe',
  ])
  assert.equal(
    (mockState.spawnCalls[0]!.options.env as NodeJS.ProcessEnv).FOO,
    'bar',
  )

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    child.stdout = null
    child.stderr = null
    queueMicrotask(() => child.emit('exit', null))
    return child
  }
  const resNull = await runInheritTee('pnpm', ['stage'], '/repo')
  assert.deepEqual(resNull, { code: 0, output: '' })
  assert.equal('env' in mockState.spawnCalls[1]!.options, false)

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => child.emit('error', new Error('tee error')))
    return child
  }
  await assert.rejects(
    () => runInheritTee('pnpm', ['stage'], '/repo'),
    /tee error/,
  )
})

test('buildPtyInvocation formats commands for win32, darwin, and posix platforms', () => {
  assert.equal(buildPtyInvocation('win32', 'pnpm', ['approve']), undefined)
  assert.deepEqual(buildPtyInvocation('darwin', 'pnpm', ['stage', 'approve']), {
    args: ['-q', '/dev/null', 'pnpm', 'stage', 'approve'],
    command: 'script',
  })
  assert.deepEqual(buildPtyInvocation('linux', 'pnpm', ['--msg', "it's ok"]), {
    args: ['-qec', "'pnpm' '--msg' 'it'\\''s ok'", '/dev/null'],
    command: 'script',
  })
  assert.deepEqual(NON_INTERACTIVE_RENDER_ENV, { NO_COLOR: '1' })
  assert.ok(PTY_FILE_STDOUT_MESSAGE.includes('stdout is a file'))
})

test('stdoutIsFileBacked inspects fd 1 and returns false on throw', () => {
  resetMocks()
  mockState.fstatHandler = fd => {
    assert.equal(fd, 1)
    return { isFile: () => true }
  }
  assert.equal(stdoutIsFileBacked(), true)

  mockState.fstatHandler = () => ({ isFile: () => false })
  assert.equal(stdoutIsFileBacked(), false)

  mockState.fstatHandler = () => {
    throw new Error('EBADF')
  }
  assert.equal(stdoutIsFileBacked(), false)
})

test('runPtyPumped pumps child stdout/stderr and handles exit/error', async t => {
  resetMocks()
  const streams = captureStreams(t)

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => {
      child.stdout!.write('out-chunk')
      child.stderr!.write('err-chunk')
      child.emit('exit', 0)
    })
    return child
  }
  const code = await runPtyPumped(
    { args: ['-q', '/dev/null', 'pnpm'], command: 'script' },
    '/repo',
    { NO_COLOR: '1' },
  )
  assert.equal(code, 0)
  assert.deepEqual(streams.stdout, ['out-chunk'])
  assert.deepEqual(streams.stderr, ['err-chunk'])
  assert.equal(
    (mockState.spawnCalls[0]!.options.env as NodeJS.ProcessEnv).NO_COLOR,
    '1',
  )

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    child.stdout = null
    child.stderr = null
    queueMicrotask(() => child.emit('exit', null))
    return child
  }
  assert.equal(await runPtyPumped({ args: [], command: 'script' }, '/repo'), 1)

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => child.emit('error', new Error('pty fail')))
    return child
  }
  await assert.rejects(
    () => runPtyPumped({ args: [], command: 'script' }, '/repo'),
    /pty fail/,
  )
})

test('runInheritTty selects direct inherit, pty pumped, or pty inherit per environment', async t => {
  resetMocks()
  const originalIsTty = process.stdin.isTTY
  const originalPlatform = process.platform
  t.after(() => {
    Object.defineProperty(process.stdin, 'isTTY', {
      configurable: true,
      value: originalIsTty,
    })
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: originalPlatform,
    })
  })

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => child.emit('exit', 0))
    return child
  }

  // 1. stdin is a TTY -> direct runInherit
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: true,
  })
  assert.equal(await runInheritTty('pnpm', ['approve'], '/repo'), 0)
  assert.equal(mockState.spawnCalls[0]!.cmd, 'pnpm')

  // 2. Non-TTY + isWin32() -> direct runInherit
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: false,
  })
  mockState.win32 = true
  assert.equal(await runInheritTty('pnpm', ['approve'], '/repo'), 0)
  assert.equal(mockState.spawnCalls[1]!.cmd, 'pnpm')

  // 3. Non-TTY + !isWin32() + process.platform === 'win32' -> buildPtyInvocation returns undefined -> runInherit
  mockState.win32 = false
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'win32',
  })
  assert.equal(await runInheritTty('pnpm', ['approve'], '/repo'), 0)
  assert.equal(mockState.spawnCalls[2]!.cmd, 'pnpm')

  // 4. Non-TTY + posix + stdoutIsFileBacked() === true -> log + runPtyPumped
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'darwin',
  })
  mockState.fstatHandler = () => ({ isFile: () => true })
  assert.equal(await runInheritTty('pnpm', ['approve'], '/repo'), 0)
  assert.equal(mockState.spawnCalls[3]!.cmd, 'script')
  assert.deepEqual(mockState.spawnCalls[3]!.options.stdio, [
    'inherit',
    'pipe',
    'pipe',
  ])
  assert.deepEqual(mockState.logs, [`[pty] ${PTY_FILE_STDOUT_MESSAGE}`])

  // 5. Non-TTY + posix + stdoutIsFileBacked() === false -> runInherit(script)
  mockState.fstatHandler = () => ({ isFile: () => false })
  assert.equal(await runInheritTty('pnpm', ['approve'], '/repo'), 0)
  assert.equal(mockState.spawnCalls[4]!.cmd, 'script')
  assert.equal(mockState.spawnCalls[4]!.options.stdio, 'inherit')
})

test('runCapture collects stdout, optionally captures and caps stderr, and resolves gitShortSha', async () => {
  resetMocks()

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => {
      child.stdout!.write('  abc1234\n')
      child.emit('close', 0)
    })
    return child
  }
  assert.equal(await gitShortSha('/repo'), 'abc1234')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    'rev-parse',
    '--short',
    'HEAD',
  ])
  assert.deepEqual(mockState.spawnCalls[0]!.options.stdio, [
    'ignore',
    'pipe',
    'inherit',
  ])

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => child.emit('close', 128))
    return child
  }
  assert.equal(await gitShortSha('/repo'), 'unknown')

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => {
      child.stdout!.write('ok')
      child.stderr!.write('x'.repeat(5000))
      child.emit('close', null)
    })
    return child
  }
  const captured = await runCapture('cmd', ['arg'], '/repo', {
    captureStderr: true,
    env: { TEST_ENV: 'yes' },
  })
  assert.equal(captured.code, 0)
  assert.equal(captured.stdout, 'ok')
  assert.equal(captured.stderr!.length, 4096)
  assert.deepEqual(mockState.spawnCalls[2]!.options.stdio, [
    'ignore',
    'pipe',
    'pipe',
  ])

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    child.stdout = null
    child.stderr = null
    queueMicrotask(() => child.emit('close', 3))
    return child
  }
  const emptyCap = await runCapture('cmd', [], '/repo', {
    captureStderr: true,
  })
  assert.deepEqual(emptyCap, { code: 3, stderr: '', stdout: '' })

  mockState.spawnHandler = () => {
    const child = new FakeChildProcess()
    queueMicrotask(() => child.emit('error', new Error('capture error')))
    return child
  }
  await assert.rejects(() => runCapture('cmd', [], '/repo'), /capture error/)
})

test('extractFirstJson extracts first balanced object across noise and string escapes', () => {
  assert.equal(extractFirstJson('no json here'), undefined)
  assert.equal(extractFirstJson('{"unclosed": true'), undefined)
  assert.equal(extractFirstJson('{"escape":"\\'), undefined)
  assert.equal(
    extractFirstJson('banner line\n{"ok":true,"nested":{"x":1}} trailing'),
    '{"ok":true,"nested":{"x":1}}',
  )
  assert.equal(
    extractFirstJson('pre {"msg":"brace } { quote \\" slash \\\\"} post'),
    '{"msg":"brace } { quote \\" slash \\\\"}',
  )
})

test('provenanceAllowed validates GitHub Actions event repository visibility', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-shared-provenance-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.equal(
    withEnvSync({ GITHUB_ACTIONS: 'false' }, () => provenanceAllowed()),
    false,
  )
  assert.equal(
    withEnvSync({ GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: '' }, () =>
      provenanceAllowed(),
    ),
    false,
  )
  assert.equal(
    withEnvSync(
      {
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_PATH: path.join(dir, 'missing.json'),
      },
      () => provenanceAllowed(),
    ),
    false,
  )

  const badJsonPath = path.join(dir, 'bad.json')
  writeFileSync(badJsonPath, '{not-json')
  assert.equal(
    withEnvSync(
      { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: badJsonPath },
      () => provenanceAllowed(),
    ),
    false,
  )

  const noRepoPath = path.join(dir, 'no-repo.json')
  writeFileSync(noRepoPath, JSON.stringify({}))
  assert.equal(
    withEnvSync({ GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: noRepoPath }, () =>
      provenanceAllowed(),
    ),
    false,
  )

  const publicVisPath = path.join(dir, 'public-vis.json')
  writeFileSync(
    publicVisPath,
    JSON.stringify({ repository: { visibility: 'public' } }),
  )
  assert.equal(
    withEnvSync(
      { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: publicVisPath },
      () => provenanceAllowed(),
    ),
    true,
  )

  const privateVisPath = path.join(dir, 'private-vis.json')
  writeFileSync(
    privateVisPath,
    JSON.stringify({ repository: { visibility: 'private' } }),
  )
  assert.equal(
    withEnvSync(
      { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: privateVisPath },
      () => provenanceAllowed(),
    ),
    false,
  )

  const publicFlagPath = path.join(dir, 'public-flag.json')
  writeFileSync(
    publicFlagPath,
    JSON.stringify({ repository: { private: false } }),
  )
  assert.equal(
    withEnvSync(
      { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: publicFlagPath },
      () => provenanceAllowed(),
    ),
    true,
  )

  const privateFlagPath = path.join(dir, 'private-flag.json')
  writeFileSync(
    privateFlagPath,
    JSON.stringify({ repository: { private: true } }),
  )
  assert.equal(
    withEnvSync(
      { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: privateFlagPath },
      () => provenanceAllowed(),
    ),
    false,
  )
})
