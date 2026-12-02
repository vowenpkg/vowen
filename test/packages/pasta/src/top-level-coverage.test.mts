import assert from 'node:assert/strict'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { WriteStream } from 'node:tty'
import { pathToFileURL } from 'node:url'

import {
  CACHE_GITHUB_DIR,
  GITHUB_API_BASE_URL as GITHUB_CONST_API_BASE_URL,
} from '../../../../packages/pasta/src/constants/github.mts'
import {
  CI,
  PRE_COMMIT,
  TEST,
  VITEST,
} from '../../../../packages/pasta/src/constants/testing.mts'
import {
  DLX_BINARY_CACHE_TTL,
  MILLISECONDS_PER_DAY,
  MILLISECONDS_PER_HOUR,
  MILLISECONDS_PER_MINUTE,
  MILLISECONDS_PER_SECOND,
} from '../../../../packages/pasta/src/constants/time.mts'
import {
  agentFamily,
  detectAgent,
} from '../../../../packages/pasta/src/detect-agent.mts'
import {
  binPathAllCache,
  binPathCache,
  getFs,
  getPath,
  voltaBinCache,
} from '../../../../packages/pasta/src/exe/shared.mts'
import {
  clearDefaultAllowedDirectories,
  getDefaultAllowedDirectories,
} from '../../../../packages/pasta/src/fs/shared.mts'
import {
  DEFAULT_CACHE_TTL_MS,
  GITHUB_API_BASE_URL,
  GITHUB_GRAPHQL_URL,
} from '../../../../packages/pasta/src/github/constants.mts'
import {
  isPackageJsonFile,
  resolvePackageJsonDirname,
  resolvePackageJsonPath,
} from '../../../../packages/pasta/src/paths/packages.mts'
import {
  resetPaths,
  setPath,
} from '../../../../packages/pasta/src/paths/rewire.mts'
import { createDebouncer } from '../../../../packages/pasta/src/promises/debounce.mts'
import { pRetry } from '../../../../packages/pasta/src/promises/retry.mts'
import { readJson } from '../../../../packages/pasta/src/read-json.mts'
import { run } from '../../../../packages/pasta/src/run.mts'
import {
  safeDelete,
  safeDeleteSync,
} from '../../../../packages/pasta/src/safe-delete.mts'
import {
  clearLine,
  clearScreenDown,
  cursorTo,
  ensureCursorOnExit,
  getColumns,
  getRows,
  hideCursor,
  isTTY,
  showCursor,
  stdout,
  write,
  writeLine,
} from '../../../../packages/pasta/src/stdio/stdout.mts'
import { storagePaths } from '../../../../packages/pasta/src/storage-paths.mts'

const require = createRequire(import.meta.url)
const { runCheck } = require('../../../../packages/pasta/src/run-check.cjs') as {
  runCheck: (args: string[]) => void
}

function withTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('constants/time, constants/testing, constants/github, github/constants, and exe/shared export expected values', () => {
  assert.equal(MILLISECONDS_PER_SECOND, 1000)
  assert.equal(MILLISECONDS_PER_MINUTE, 60_000)
  assert.equal(MILLISECONDS_PER_HOUR, 3_600_000)
  assert.equal(MILLISECONDS_PER_DAY, 86_400_000)
  assert.equal(DLX_BINARY_CACHE_TTL, 604_800_000)

  assert.equal(TEST, 'test')
  assert.equal(VITEST, 'VITEST')
  assert.equal(CI, 'CI')
  assert.equal(PRE_COMMIT, 'PRE_COMMIT')

  assert.equal(GITHUB_CONST_API_BASE_URL, 'https://api.github.com')
  assert.equal(CACHE_GITHUB_DIR, 'github')

  assert.equal(GITHUB_API_BASE_URL, 'https://api.github.com')
  assert.equal(GITHUB_GRAPHQL_URL, 'https://api.github.com/graphql')
  assert.equal(DEFAULT_CACHE_TTL_MS, 300_000)

  assert.ok(binPathCache instanceof Map)
  assert.ok(binPathAllCache instanceof Map)
  assert.ok(voltaBinCache instanceof Map)
  assert.equal(typeof getFs().existsSync, 'function')
  assert.equal(typeof getPath().join, 'function')
})

test('readJson parses valid JSON and enriches errors with source path', t => {
  const dir = withTempDir(t, 'vowen-read-json-')
  const validPath = path.join(dir, 'valid.json')
  writeFileSync(validPath, '{"ok":true,"items":[1,2]}\n')
  assert.deepEqual(readJson(validPath), { items: [1, 2], ok: true })

  const invalidPath = path.join(dir, 'invalid.json')
  writeFileSync(invalidPath, '{bad json')
  assert.throws(
    () => readJson(invalidPath),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes(`Cannot read JSON from ${invalidPath}:`) &&
      error.cause instanceof SyntaxError,
  )

  const missingPath = path.join(dir, 'missing.json')
  assert.throws(
    () => readJson(missingPath),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes(`Cannot read JSON from ${missingPath}:`) &&
      (error.cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT',
  )
})

test('storagePaths normalizes explicit roots, defaults subdirectories, and validates inputs', () => {
  const posixResult = storagePaths({ platform: 'posix', root: '/tmp//vowen' })
  assert.equal(Object.isFrozen(posixResult), true)
  assert.deepEqual(posixResult, {
    cache: '/tmp/vowen/cache',
    dlx: '/tmp/vowen/dlx',
    root: '/tmp/vowen',
    state: '/tmp/vowen/state',
  })

  const customResult = storagePaths({
    cache: '/var/cache/vowen',
    dlx: '/var/dlx/vowen',
    platform: 'posix',
    root: '/opt/vowen',
    state: '/var/state/vowen',
  })
  assert.deepEqual(customResult, {
    cache: '/var/cache/vowen',
    dlx: '/var/dlx/vowen',
    root: '/opt/vowen',
    state: '/var/state/vowen',
  })

  const winResult = storagePaths({ platform: 'win32', root: 'C:\\vowen\\..' })
  assert.deepEqual(winResult, {
    cache: 'C:\\cache',
    dlx: 'C:\\dlx',
    root: 'C:\\',
    state: 'C:\\state',
  })

  const hostRoot =
    process.platform === 'win32' ? 'C:\\host-vowen' : '/tmp/host-vowen'
  assert.equal(
    storagePaths({ root: hostRoot }).cache,
    path.join(path.normalize(hostRoot), 'cache'),
  )

  assert.throws(
    () => storagePaths({ platform: 'darwin', root: '/tmp/vowen' }),
    { message: 'Storage platform must be posix or win32', name: 'TypeError' },
  )
  for (const badRoot of [undefined, 123, 'relative/path', '/bad\0path']) {
    assert.throws(() => storagePaths({ root: badRoot as string }), {
      message: 'root must be an explicit absolute path',
      name: 'TypeError',
    })
  }
  assert.throws(() => storagePaths({ platform: 'win32', root: '\\no-drive' }), {
    message: 'root must be an explicit absolute path',
    name: 'TypeError',
  })
  assert.throws(
    () => storagePaths({ cache: 'relative', platform: 'posix', root: '/tmp' }),
    { message: 'cache must be an explicit absolute path', name: 'TypeError' },
  )
})

test('run executes argument-array commands without a shell and formats failures', () => {
  assert.equal(
    run(process.execPath, ['-e', 'process.stdout.write("hello")']),
    'hello',
  )
  assert.equal(run('true'), '')

  assert.throws(
    () =>
      run(process.execPath, [
        '-e',
        'process.stderr.write("bad"); process.exit(2)',
      ]),
    /failed \(2\): bad/u,
  )
  assert.throws(
    () =>
      run(process.execPath, [
        '-e',
        'process.stdout.write("out-detail"); process.exit(3)',
      ]),
    /failed \(3\): out-detail/u,
  )
  assert.throws(
    () => run(process.execPath, ['-e', 'process.exit(4)']),
    /failed \(4\): /u,
  )
  assert.throws(
    () => run(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")']),
    /failed \(SIGTERM\): /u,
  )
  assert.throws(() => run('nonexistent-vowen-command-xyz'), {
    code: 'ENOENT',
  })
})

test('runCheck validates args, forwards exit status, propagates spawn errors, and re-raises signals', t => {
  const dir = withTempDir(t, 'vowen-run-check-')
  const okScript = path.join(dir, 'ok.mjs')
  const failScript = path.join(dir, 'fail.mjs')
  writeFileSync(
    okScript,
    'if (process.argv[2] !== "arg1") process.exit(9); process.exit(0)\n',
  )
  writeFileSync(failScript, 'process.exit(5)\n')

  assert.throws(() => runCheck([]), {
    message: 'Usage: hook check <repository-check-script> [args...]',
  })

  const previousExitCode = process.exitCode
  try {
    runCheck([okScript, 'arg1'])
    assert.equal(process.exitCode, 0)

    runCheck([failScript])
    assert.equal(process.exitCode, 5)
  } finally {
    process.exitCode = previousExitCode
  }

  const cp = require('node:child_process') as {
    spawnSync: (...args: unknown[]) => {
      error?: Error
      signal?: NodeJS.Signals | null
      status?: number | null
    }
  }
  const originalSpawnSync = cp.spawnSync
  const originalKill = process.kill
  const killed: Array<[number, string | number | undefined]> = []
  try {
    cp.spawnSync = () => ({ error: new Error('spawn failed') })
    assert.throws(() => runCheck([okScript]), { message: 'spawn failed' })

    cp.spawnSync = () => ({ signal: null, status: null })
    runCheck([okScript])
    assert.equal(process.exitCode, 1)

    process.kill = ((pid: number, signal?: string | number) => {
      killed.push([pid, signal])
      return true
    }) as typeof process.kill
    cp.spawnSync = () => ({ signal: 'SIGTERM', status: null })
    runCheck([okScript])
    assert.deepEqual(killed, [[process.pid, 'SIGTERM']])
  } finally {
    process.kill = originalKill
    cp.spawnSync = originalSpawnSync
    process.exitCode = previousExitCode
  }
})

test('safeDelete and safeDeleteSync delete descendants and enforce root/path boundaries', async t => {
  const dir = withTempDir(t, 'vowen-safe-delete-')
  const realDir = realpathSync(dir)

  writeFileSync(path.join(realDir, 'a.txt'), 'a')
  safeDeleteSync('a.txt', { root: realDir })
  assert.throws(() => lstatSync(path.join(realDir, 'a.txt')), {
    code: 'ENOENT',
  })

  mkdirSync(path.join(realDir, 'dir', 'sub'), { recursive: true })
  writeFileSync(path.join(realDir, 'dir', 'sub', 'b.txt'), 'b')
  safeDeleteSync('dir', { recursive: true, root: realDir })
  assert.throws(() => lstatSync(path.join(realDir, 'dir')), {
    code: 'ENOENT',
  })

  writeFileSync(path.join(realDir, 'c.txt'), 'c')
  await safeDelete('c.txt', { root: realDir })
  assert.throws(() => lstatSync(path.join(realDir, 'c.txt')), {
    code: 'ENOENT',
  })

  mkdirSync(path.join(realDir, 'async-dir', 'nested'), { recursive: true })
  writeFileSync(path.join(realDir, 'async-dir', 'nested', 'd.txt'), 'd')
  await safeDelete('async-dir', { recursive: true, root: realDir })
  assert.throws(() => lstatSync(path.join(realDir, 'async-dir')), {
    code: 'ENOENT',
  })

  // Missing descendant is allowed as a no-op.
  safeDeleteSync('missing/nested.txt', { root: realDir })
  await safeDelete('missing/async.txt', { root: realDir })

  assert.throws(() => safeDeleteSync('file.txt'), {
    message: 'An explicit root is required',
    name: 'TypeError',
  })
  await assert.rejects(() => safeDelete('file.txt', { root: '' }), {
    message: 'An explicit root is required',
    name: 'TypeError',
  })

  for (const invalidRelative of [
    '',
    '/abs/path',
    'C:/win/abs',
    'win\\sep',
    'glob*path',
    'colon:path',
    'a//b',
    './a',
    'a/../b',
    '.git/config',
  ]) {
    assert.throws(() => safeDeleteSync(invalidRelative, { root: realDir }), {
      message: 'Delete requires a literal descendant path',
    })
  }

  const symlinkRoot = path.join(realDir, 'root-link')
  const targetDir = path.join(realDir, 'target-dir')
  mkdirSync(targetDir)
  symlinkSync(targetDir, symlinkRoot)
  assert.throws(() => safeDeleteSync('file.txt', { root: symlinkRoot }), {
    message: 'Delete root must not be a symlink',
  })

  const fsRoot = path.parse(realDir).root
  assert.throws(() => safeDeleteSync('file.txt', { root: fsRoot }), {
    message: 'Refusing filesystem root as deletion boundary',
  })

  const childLink = path.join(realDir, 'child-link')
  symlinkSync(targetDir, childLink)
  assert.throws(() => safeDeleteSync('child-link', { root: realDir }), {
    message: 'Refusing symlink in delete path',
  })

  const regularFile = path.join(realDir, 'regular-file')
  writeFileSync(regularFile, 'not a dir')
  assert.throws(() => safeDeleteSync('regular-file/child', { root: realDir }), {
    message: 'Delete ancestor is not a directory',
  })

  const lockedDir = path.join(realDir, 'locked')
  mkdirSync(lockedDir)
  writeFileSync(path.join(lockedDir, 'secret.txt'), 'x')
  chmodSync(lockedDir, 0o000)
  try {
    if (process.getuid?.() !== 0) {
      assert.throws(
        () => safeDeleteSync('locked/secret.txt', { root: realDir }),
        {
          code: 'EACCES',
        },
      )
    }
  } finally {
    chmodSync(lockedDir, 0o700)
  }
})

test('detectAgent and agentFamily identify agent families and special signals', () => {
  assert.equal(agentFamily('claude'), 'claude')
  assert.equal(agentFamily('Claude-Code'), 'claude')
  assert.equal(agentFamily('cursor_agent'), 'cursor')
  assert.equal(agentFamily('github_copilot'), 'copilot')
  assert.equal(agentFamily('github-copilot-cli'), 'copilot')
  assert.equal(agentFamily('unknown-agent'), undefined)

  assert.deepEqual(detectAgent({ AI_AGENT: 'claude-code' }), {
    agent: 'claude',
    isAgent: true,
    signal: 'AI_AGENT',
  })
  assert.deepEqual(detectAgent({ AI_AGENT: 'custom-bot' }), {
    agent: 'custom-bot',
    isAgent: true,
    signal: 'AI_AGENT',
  })
  assert.deepEqual(detectAgent({ AI_AGENT: 'false' }), { isAgent: false })

  assert.deepEqual(detectAgent({ CURSOR_EXTENSION_HOST_ROLE: 'agent-exec' }), {
    agent: 'cursor',
    isAgent: true,
    signal: 'CURSOR_EXTENSION_HOST_ROLE',
  })

  const originalIsTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  try {
    Object.defineProperty(process.stdout, 'isTTY', {
      configurable: true,
      value: false,
    })
    assert.deepEqual(detectAgent({ TERM_PROGRAM: 'kiro' }), {
      agent: 'kiro',
      isAgent: true,
      signal: 'TERM_PROGRAM',
    })
    Object.defineProperty(process.stdout, 'isTTY', {
      configurable: true,
      value: true,
    })
    assert.deepEqual(detectAgent({ TERM_PROGRAM: 'kiro' }), { isAgent: false })
  } finally {
    if (originalIsTTY) {
      Object.defineProperty(process.stdout, 'isTTY', originalIsTTY)
    } else {
      delete (process.stdout as { isTTY?: boolean }).isTTY
    }
  }

  assert.deepEqual(detectAgent({ PATH: '/usr/bin:/Users/dev/.pi/agent/bin' }), {
    agent: 'pi',
    isAgent: true,
    signal: 'PATH',
  })
  assert.deepEqual(detectAgent({ EDITOR: 'devin-cli' }), {
    agent: 'devin',
    isAgent: true,
    signal: 'EDITOR',
  })
  assert.deepEqual(
    detectAgent({ CLAUDECODE: '1', CLAUDE_CODE_IS_COWORK: '1' }),
    {
      agent: 'cowork',
      isAgent: true,
      signal: 'CLAUDECODE',
    },
  )
  assert.deepEqual(detectAgent({ CODEX_CI: '1' }), {
    agent: 'codex',
    isAgent: true,
    signal: 'CODEX_CI',
  })
  assert.deepEqual(detectAgent({}), { isAgent: false })
  assert.equal(typeof detectAgent().isAgent, 'boolean')
})

test('stdio/stdout covers TTY/non-TTY stream controls, dimensions, and exit hooks', () => {
  assert.equal(stdout, process.stdout)

  const originalProto = Object.getPrototypeOf(stdout)
  const originalDescriptors = {
    clearLine: Object.getOwnPropertyDescriptor(stdout, 'clearLine'),
    clearScreenDown: Object.getOwnPropertyDescriptor(stdout, 'clearScreenDown'),
    columns: Object.getOwnPropertyDescriptor(stdout, 'columns'),
    cursorTo: Object.getOwnPropertyDescriptor(stdout, 'cursorTo'),
    isTTY: Object.getOwnPropertyDescriptor(stdout, 'isTTY'),
    rows: Object.getOwnPropertyDescriptor(stdout, 'rows'),
    write: Object.getOwnPropertyDescriptor(stdout, 'write'),
  }
  const originalExit = process.exit

  const restoreDescriptor = (key: keyof typeof originalDescriptors) => {
    const desc = originalDescriptors[key]
    if (desc) {
      Object.defineProperty(stdout, key, desc)
    } else {
      delete (stdout as unknown as Record<string, unknown>)[key]
    }
  }

  const written: string[] = []
  let clearedDown = 0
  let clearedLine = 0
  const cursorMoves: Array<[number, number | undefined]> = []

  try {
    if (!(stdout instanceof WriteStream)) {
      Object.setPrototypeOf(stdout, WriteStream.prototype)
    }
    Object.defineProperty(stdout, 'write', {
      configurable: true,
      value: (chunk: string | Uint8Array) => {
        written.push(String(chunk))
        return true
      },
    })
    Object.defineProperty(stdout, 'clearScreenDown', {
      configurable: true,
      value: () => {
        clearedDown += 1
        return true
      },
    })
    Object.defineProperty(stdout, 'clearLine', {
      configurable: true,
      value: () => {
        clearedLine += 1
        return true
      },
    })
    Object.defineProperty(stdout, 'cursorTo', {
      configurable: true,
      value: (x: number, y?: number) => {
        cursorMoves.push([x, y])
        return true
      },
    })

    // Non-TTY branches.
    Object.defineProperty(stdout, 'isTTY', { configurable: true, value: false })
    Object.defineProperty(stdout, 'columns', {
      configurable: true,
      value: undefined,
    })
    Object.defineProperty(stdout, 'rows', {
      configurable: true,
      value: undefined,
    })
    assert.equal(isTTY(), false)
    assert.equal(getColumns(), 80)
    assert.equal(getRows(), 24)
    clearLine()
    clearScreenDown()
    cursorTo(4, 2)
    hideCursor()
    showCursor()
    assert.equal(clearedDown, 0)
    assert.equal(clearedLine, 0)
    assert.deepEqual(cursorMoves, [])
    assert.deepEqual(written, [])

    write('hello')
    writeLine('world')
    writeLine()
    assert.deepEqual(written, ['hello', 'world\n', '\n'])

    // TTY branches.
    written.length = 0
    Object.defineProperty(stdout, 'isTTY', { configurable: true, value: true })
    Object.defineProperty(stdout, 'columns', { configurable: true, value: 120 })
    Object.defineProperty(stdout, 'rows', { configurable: true, value: 40 })
    assert.equal(isTTY(), true)
    assert.equal(getColumns(), 120)
    assert.equal(getRows(), 40)
    clearLine()
    clearScreenDown()
    cursorTo(10, 5)
    hideCursor()
    showCursor()
    assert.equal(clearedDown, 1)
    assert.equal(clearedLine, 1)
    assert.deepEqual(cursorMoves, [
      [0, undefined],
      [10, 5],
    ])
    assert.deepEqual(written, ['\u001B[?25l', '\u001B[?25h'])

    const beforeSigint = process.listeners('SIGINT').length
    const beforeSigterm = process.listeners('SIGTERM').length
    const beforeExit = process.listeners('exit').length

    ensureCursorOnExit()
    ensureCursorOnExit()

    assert.equal(process.listeners('exit').length, beforeExit + 1)
    assert.equal(process.listeners('SIGINT').length, beforeSigint + 1)
    assert.equal(process.listeners('SIGTERM').length, beforeSigterm + 1)

    const exitCodes: Array<number | undefined> = []
    process.exit = ((code?: number) => {
      exitCodes.push(code)
      return undefined as never
    }) as typeof process.exit

    const sigintListener = process.listeners('SIGINT').at(-1) as () => void
    const sigtermListener = process.listeners('SIGTERM').at(-1) as () => void
    const exitListener = process.listeners('exit').at(-1) as () => void
    written.length = 0
    sigintListener()
    sigtermListener()
    exitListener()
    assert.deepEqual(exitCodes, [130, 143])
    assert.deepEqual(written, ['\u001B[?25h', '\u001B[?25h', '\u001B[?25h'])

    process.removeListener('SIGINT', sigintListener)
    process.removeListener('SIGTERM', sigtermListener)
    process.removeListener('exit', exitListener)
  } finally {
    process.exit = originalExit
    Object.setPrototypeOf(stdout, originalProto)
    restoreDescriptor('clearLine')
    restoreDescriptor('clearScreenDown')
    restoreDescriptor('columns')
    restoreDescriptor('cursorTo')
    restoreDescriptor('isTTY')
    restoreDescriptor('rows')
    restoreDescriptor('write')
  }
})

test('promises/debounce supports scheduling, canceling prior requests, explicit abort, and errors', async () => {
  const seen: Array<{ aborted: boolean; id: string }> = []
  const debouncer = createDebouncer(
    async (signal, id) => {
      seen.push({ aborted: signal.aborted, id })
      if (id === 'boom') {
        throw new Error('fn failed')
      }
      return `done:${id}`
    },
    { delayMs: 5 },
  )

  const first = debouncer()
  void first.promise.catch(() => undefined)
  const second = debouncer()
  assert.equal(first.requestId, '1')
  assert.equal(second.requestId, '2')
  assert.equal(await second.promise, 'done:2')

  const abortedReq = debouncer('abort-me')
  abortedReq.abort()
  await assert.rejects(() => abortedReq.promise, {
    message: 'Request aborted',
  })

  const failingReq = debouncer('boom')
  await assert.rejects(() => failingReq.promise, {
    message: 'fn failed',
  })

  assert.deepEqual(seen, [
    { aborted: false, id: '2' },
    { aborted: false, id: 'boom' },
  ])
})

test('promises/retry covers retries=0, backoff, jitter, onRetry modes, undefined throws, and abort', async () => {
  assert.equal(
    await pRetry(async (a: string, b: number) => `${a}:${b}`, {
      args: ['x', 1],
      retries: 0,
    }),
    'x:1',
  )

  const preAborted = new AbortController()
  preAborted.abort()
  assert.equal(
    await pRetry(async () => 'never', { signal: preAborted.signal }),
    undefined,
  )

  let count = 0
  const retried = await pRetry(
    async () => {
      count += 1
      if (count < 3) {
        throw new Error(`try ${count}`)
      }
      return 'ok'
    },
    {
      backoffFactor: 2,
      baseDelayMs: 1,
      jitter: true,
      maxDelayMs: 5,
      retries: 3,
    },
  )
  assert.equal(retried, 'ok')
  assert.equal(count, 3)

  await assert.rejects(
    () =>
      pRetry(
        async () => {
          throw undefined
        },
        { baseDelayMs: 1, jitter: false, retries: 1 },
      ),
    (err: unknown) => err === undefined,
  )

  const delays: number[] = []
  let cancelCalls = 0
  await assert.rejects(
    () =>
      pRetry(
        async () => {
          cancelCalls += 1
          throw new Error('stop')
        },
        {
          baseDelayMs: 1,
          jitter: false,
          onRetry: (_attempt, _err, delay) => {
            delays.push(delay)
            return false
          },
          onRetryCancelOnFalse: true,
          retries: 3,
        },
      ),
    { message: 'stop' },
  )
  assert.equal(cancelCalls, 1)
  assert.deepEqual(delays, [1])

  let customAttempts = 0
  const customResult = await pRetry(
    async () => {
      customAttempts += 1
      if (customAttempts < 2) {
        throw new Error('retry-me')
      }
      return 'recovered'
    },
    {
      baseDelayMs: 1,
      maxDelayMs: 2,
      onRetry: () => 50,
      retries: 2,
    },
  )
  assert.equal(customResult, 'recovered')

  let swallowAttempts = 0
  assert.equal(
    await pRetry(
      async () => {
        swallowAttempts += 1
        if (swallowAttempts < 2) {
          throw new Error('transient')
        }
        return 'ok'
      },
      {
        baseDelayMs: 1,
        onRetry: () => {
          throw new Error('ignored')
        },
        onRetryRethrow: false,
        retries: 2,
      },
    ),
    'ok',
  )

  await assert.rejects(
    () =>
      pRetry(
        async () => {
          throw new Error('orig')
        },
        {
          baseDelayMs: 1,
          onRetry: () => {
            throw new Error('rethrown')
          },
          onRetryRethrow: true,
          retries: 2,
        },
      ),
    { message: 'rethrown' },
  )

  const midDelayController = new AbortController()
  setTimeout(() => midDelayController.abort(), 5)
  assert.equal(
    await pRetry(
      async () => {
        throw new Error('wait-then-abort')
      },
      { baseDelayMs: 50, retries: 2, signal: midDelayController.signal },
    ),
    undefined,
  )
})

test('fs/allowed-dirs-cache defers until rewire binding is callable and flushes cache on setPath', async t => {
  const realRewireUrl = pathToFileURL(
    path.resolve('packages/pasta/src/paths/rewire.mts'),
  ).href
  const proxyUrl = 'vowen-test://rewire-tdz-proxy'
  let ready = false

  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (url === proxyUrl) {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            import { registerCacheInvalidation as realRegister } from '${realRewireUrl}'
            export let registerCacheInvalidation
            globalThis.__vowenActivateRewireProxy = () => {
              registerCacheInvalidation = realRegister
            }
          `,
        }
      }
      return nextLoad(url, context)
    },
    resolve(specifier, context, nextResolve) {
      if (
        specifier === '../paths/rewire.mts' &&
        context.parentURL?.endsWith(
          '/packages/pasta/src/fs/allowed-dirs-cache.mts',
        )
      ) {
        return { shortCircuit: true, url: proxyUrl }
      }
      return nextResolve(specifier, context)
    },
  })

  try {
    const cacheModule =
      await import('../../../../packages/pasta/src/fs/allowed-dirs-cache.mts')
    // First microtask runs attempt 0 while registerCacheInvalidation is undefined,
    // exercising the re-deferral branch before activating the binding.
    await new Promise<void>(resolve => queueMicrotask(resolve))
    const activate = (
      globalThis as unknown as { __vowenActivateRewireProxy?: () => void }
    ).__vowenActivateRewireProxy
    if (activate) {
      activate()
      ready = true
    }
    await new Promise<void>(resolve => queueMicrotask(resolve))
    assert.equal(ready, true)

    const dir = withTempDir(t, 'vowen-allowed-cache-')
    try {
      setPath('tmpdir', path.join(dir, 'first'))
      clearDefaultAllowedDirectories()
      assert.ok(
        getDefaultAllowedDirectories().includes(
          path.resolve(path.join(dir, 'first')),
        ),
      )
      setPath('tmpdir', path.join(dir, 'second'))
      assert.ok(
        getDefaultAllowedDirectories().includes(
          path.resolve(path.join(dir, 'second')),
        ),
      )
      cacheModule.invalidatePathCache()
      cacheModule.registerInvalidationCallback(10)
    } finally {
      resetPaths()
      clearDefaultAllowedDirectories()
    }
  } finally {
    delete (
      globalThis as unknown as { __vowenActivateRewireProxy?: () => void }
    ).__vowenActivateRewireProxy
    hook.deregister()
  }
})

test('paths/packages handles bare Windows drives, trailing separators, UNC shares, and predicates', () => {
  assert.equal(isPackageJsonFile('package.json'), true)
  assert.equal(isPackageJsonFile('C:package.json'), true)
  assert.equal(isPackageJsonFile('/foo/package.json'), true)
  assert.equal(isPackageJsonFile('C:\\foo\\package.json'), true)
  assert.equal(isPackageJsonFile('/foo/package.json/'), false)
  assert.equal(isPackageJsonFile('/foo/my-package.json'), false)

  assert.equal(resolvePackageJsonDirname('C:'), 'C:')
  assert.equal(resolvePackageJsonPath('C:'), 'C:package.json')
  assert.equal(resolvePackageJsonDirname('C:\\'), 'C:/')
  assert.equal(resolvePackageJsonDirname('/foo/bar/'), '/foo/bar')
  assert.equal(resolvePackageJsonDirname('C:\\foo\\bar\\'), 'C:/foo/bar')
  assert.equal(
    resolvePackageJsonDirname('\\\\server\\share\\pkg\\package.json'),
    '//server/share/pkg',
  )
  assert.equal(
    resolvePackageJsonPath('//server/share/pkg/'),
    '//server/share/pkg/package.json',
  )
})
