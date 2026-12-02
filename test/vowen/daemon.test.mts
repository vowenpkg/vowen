import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { DISTRIBUTION } from '../../src/vowen/catalog.mts'
import {
  DAEMON_BOOT_STATE,
  DAEMON_CLIENT_STATE,
  callDaemon,
  cleanupSocket,
  configureSocket,
  connect,
  daemonStatus,
  ensureDaemon,
  locations,
  isRetryableStartupError,
  isRetryableConnectionError,
  removeStaleSocket,
  startDaemon,
  stopDaemon,
  serveDaemon,
} from '../../src/vowen/daemon.mts'

test('daemon connection handles Windows pipes and duplicate completion events', async () => {
  const socket = new EventEmitter() as EventEmitter & {
    setTimeout: () => void
    destroy: () => void
    end: () => void
  }
  let destroyed = 0
  socket.setTimeout = () => {}
  socket.destroy = () => {
    destroyed++
  }
  socket.end = () => {}
  const result = connect(
    'pipe',
    { operation: 'status' },
    {
      platform: 'win32',
      lstat: () => {
        throw new Error('must not lstat a Windows pipe')
      },
      createConnection: () => socket as never,
    },
  )
  socket.emit('connect')
  socket.emit('data', Buffer.from('{"ok":true,"result":{"running":true}}\n'))
  socket.emit('data', Buffer.from('{"ok":true,"result":false}\n'))
  assert.deepEqual(await result, { running: true })
  assert.equal(destroyed, 1)
})

test('daemon client state machine prevents reading before connect, writing after settle, and double settlement', async () => {
  assert.equal(Object.isFrozen(DAEMON_CLIENT_STATE), true)
  assert.deepEqual(DAEMON_CLIENT_STATE, {
    CONNECTING: 'connecting',
    AWAITING_RESPONSE: 'awaiting_response',
    SETTLED: 'settled',
  })

  const makeSocket = () => {
    const socket = new EventEmitter() as EventEmitter & {
      setTimeout: () => void
      destroy: () => void
      end: () => void
      destroyedCount: number
      endedCount: number
    }
    socket.destroyedCount = 0
    socket.endedCount = 0
    socket.setTimeout = () => {}
    socket.destroy = () => {
      socket.destroyedCount++
    }
    socket.end = () => {
      socket.endedCount++
    }
    return socket
  }

  // Reading before connect is ignored until connect transitions to AWAITING_RESPONSE
  const earlyDataSocket = makeSocket()
  const earlyResult = connect(
    'pipe',
    { operation: 'status' },
    {
      platform: 'win32',
      createConnection: () => earlyDataSocket as never,
    },
  )
  earlyDataSocket.emit(
    'data',
    Buffer.from('{"ok":true,"result":{"early":true}}\n'),
  )
  assert.equal(earlyDataSocket.destroyedCount, 0)
  earlyDataSocket.emit('connect')
  assert.equal(earlyDataSocket.endedCount, 1)
  earlyDataSocket.emit(
    'data',
    Buffer.from('{"ok":true,"result":{"running":true}}\n'),
  )
  earlyDataSocket.emit('error', new Error('late error'))
  assert.deepEqual(await earlyResult, { running: true })
  assert.equal(earlyDataSocket.destroyedCount, 1)

  // Writing after settle (connect emitted after error) is blocked
  const settledSocket = makeSocket()
  const settledResult = connect(
    'pipe',
    { operation: 'status' },
    {
      platform: 'win32',
      createConnection: () => settledSocket as never,
    },
  )
  settledSocket.emit('error', new Error('connection failed'))
  settledSocket.emit('connect')
  settledSocket.emit('data', Buffer.from('{"ok":true,"result":true}\n'))
  await assert.rejects(settledResult, /connection failed/)
  assert.equal(settledSocket.endedCount, 0)
  assert.equal(settledSocket.destroyedCount, 1)
})

test('daemon boot state machine enforces terminal states and readiness timeout', async t => {
  assert.equal(Object.isFrozen(DAEMON_BOOT_STATE), true)
  assert.deepEqual(DAEMON_BOOT_STATE, {
    PROBING: 'probing',
    SPAWNING: 'spawning',
    WAITING: 'waiting',
    READY: 'ready',
    FAILED: 'failed',
  })

  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-boot-sm-'))
  const distribution = path.join(home, 'distribution')
  mkdirSync(path.join(distribution, 'bin'), { recursive: true })
  writeFileSync(path.join(distribution, 'bin/vowen-daemon.cjs'), '')
  t.after(() => rmSync(home, { recursive: true, force: true }))

  // Exhausting 60 wait attempts transitions WAITING -> FAILED
  const timeoutChild = new EventEmitter() as EventEmitter & {
    unref: () => void
  }
  timeoutChild.unref = () => {}
  let attempts = 0
  await assert.rejects(
    ensureDaemon(home, {
      distribution,
      wait: async () => {},
      spawnDaemon: () => timeoutChild as never,
      connectDaemon: async () => {
        attempts++
        throw Object.assign(new Error('not ready'), { code: 'ENOENT' })
      },
    }),
    /did not become ready/,
  )
  assert.equal(attempts, 61)

  // Terminal FAILED preserves first failure even if child emits both error and exit
  const doubleFailChild = new EventEmitter() as EventEmitter & {
    unref: () => void
  }
  doubleFailChild.unref = () => {}
  await assert.rejects(
    ensureDaemon(home, {
      distribution,
      spawnDaemon: () => doubleFailChild as never,
      wait: async () => {
        doubleFailChild.emit('error', new Error('first spawn error'))
        doubleFailChild.emit('exit', 7, null)
      },
      connectDaemon: async () => {
        throw Object.assign(new Error('not ready'), { code: 'ENOENT' })
      },
    }),
    /first spawn error/,
  )

  // Terminal READY ignores subsequent child exit/error events
  const readyChild = new EventEmitter() as EventEmitter & { unref: () => void }
  readyChild.unref = () => {}
  let probe = 0
  const status = await ensureDaemon(home, {
    distribution,
    spawnDaemon: () => readyChild as never,
    wait: async () => {},
    connectDaemon: async () => {
      probe++
      if (probe === 1) {
        throw Object.assign(new Error('not ready'), { code: 'ENOENT' })
      }
      return { running: true, pid: 123 }
    },
  })
  readyChild.emit('exit', 1, 'SIGTERM')
  assert.deepEqual(status, { running: true, pid: 123 })
})

test('daemon startup retry and socket setup handle platform-specific outcomes', () => {
  assert.equal(isRetryableStartupError({ code: 'ENOENT' }), true)
  assert.equal(isRetryableStartupError({ code: 'EACCES' }), false)
  assert.equal(isRetryableConnectionError({ code: 'ENOTCONN' }), true)
  assert.equal(isRetryableConnectionError({ code: 'EACCES' }), false)
  let touched = false
  configureSocket('pipe', 'win32', {
    chmod: () => {
      touched = true
    },
  })
  assert.equal(touched, false)
  assert.throws(
    () =>
      configureSocket('socket', 'linux', {
        chmod: () => {},
        info: { isSocket: () => false, isSymbolicLink: () => false },
        server: {
          close: () => {
            touched = true
          },
        },
      }),
    /private socket/,
  )
  assert.equal(touched, true)
})

test('daemon startup immediately propagates non-retryable readiness errors', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-readiness-'))
  const distribution = path.join(home, 'distribution')
  mkdirSync(path.join(distribution, 'bin'), { recursive: true })
  writeFileSync(path.join(distribution, 'bin/vowen-daemon.cjs'), '')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let attempts = 0
  const failure = Object.assign(new Error('permission denied'), {
    code: 'EACCES',
  })
  const child = new EventEmitter() as EventEmitter & { unref: () => void }
  child.unref = () => {}
  await assert.rejects(
    ensureDaemon(home, {
      distribution,
      connectDaemon: async () => {
        attempts++
        if (attempts === 1) {
          throw Object.assign(new Error('not ready yet'), {
            code: 'ECONNREFUSED',
          })
        }
        throw failure
      },
      spawnDaemon: () => child as never,
    }),
    error => error === failure,
  )
  assert.equal(attempts, 2)
})

function socketPath(home: string) {
  const key = createHash('sha256')
    .update(path.resolve(home))
    .digest('hex')
    .slice(0, 24)
  return path.join('/tmp', `vowen-${process.getuid()}-${key}.sock`)
}

test('daemon path helpers keep Windows pipes separate and reject unexpected stale paths', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-windows-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  assert.ok(
    locations(home, 'win32').socket.startsWith(String.raw`\\.\pipe\vowen-`),
  )
  const unexpected = path.join(home, 'not-a-socket')
  writeFileSync(unexpected, 'owned by another process')
  assert.throws(
    () => removeStaleSocket(unexpected),
    /unexpected Vowen daemon socket path/,
  )
  assert.doesNotThrow(() => removeStaleSocket(unexpected, 'win32'))
  assert.doesNotThrow(() => cleanupSocket(unexpected, 'win32'))
  assert.equal(readFileSync(unexpected, 'utf8'), 'owned by another process')
  assert.throws(() => removeStaleSocket('\0'))
  assert.throws(() => cleanupSocket(home))
  await assert.rejects(
    ensureDaemon(home, { distribution: path.join(home, 'missing') }),
    /daemon bundle is missing/,
  )
})

test('stale socket cleanup reports unlink errors instead of ignoring them', async t => {
  if (process.platform === 'win32') {
    t.skip('Unix socket cleanup is unavailable on Windows')
    return
  }
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-unlink-'))
  const socket = path.join(directory, 'daemon.sock')
  const server = net.createServer()
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
  const failure = Object.assign(new Error('disk failure'), { code: 'EIO' })
  assert.throws(
    () =>
      removeStaleSocket(socket, process.platform, () => {
        throw failure
      }),
    error => error === failure,
  )
  assert.doesNotThrow(() =>
    removeStaleSocket(socket, process.platform, () => {
      throw Object.assign(new Error('already removed'), { code: 'ENOENT' })
    }),
  )
})

test('daemon status rejects a non-socket at its private socket path', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-not-socket-'))
  const socket = socketPath(home)
  writeFileSync(socket, 'not a socket')
  chmodSync(socket, 0o600)
  t.after(() => {
    rmSync(home, { recursive: true, force: true })
    rmSync(socket, { force: true })
  })
  await assert.rejects(daemonStatus(home), /socket is not private/)
})

function rawDaemonRequest(home: string, input: string) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = net.createConnection(socketPath(home))
    let output = ''
    socket.once('error', reject)
    socket.once('connect', () => socket.end(input))
    socket.on('data', chunk => {
      output += chunk.toString()
      const newline = output.indexOf('\n')
      if (newline >= 0) {
        socket.destroy()
        try {
          resolve(JSON.parse(output.slice(0, newline)))
        } catch (error) {
          reject(error)
        }
      }
    })
  })
}

test('daemon server validates local protocol requests and shuts down cleanly', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-server-'))
  const socket = socketPath(home)
  t.after(() => {
    rmSync(home, { recursive: true, force: true })
    rmSync(socket, { force: true })
  })
  const controller = new AbortController()
  const serving = serveDaemon(home, { signal: controller.signal })
  serving.catch(() => {})
  t.after(async () => {
    controller.abort()
    await serving.catch(() => {})
  })
  for (let attempt = 0; attempt < 40; attempt++) {
    if ((await daemonStatus(home)).running) {
      break
    }
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal((await daemonStatus(home)).running, true)
  assert.equal(
    (
      await rawDaemonRequest(
        home,
        JSON.stringify({ operation: 'call', name: 'discover_assets' }) + '\n',
      )
    ).ok,
    true,
  )
  assert.equal((await rawDaemonRequest(home, 'invalid-json\n')).ok, false)
  assert.equal((await rawDaemonRequest(home, '{}\n')).ok, false)
  assert.equal(
    (
      await rawDaemonRequest(
        home,
        JSON.stringify({ operation: 'unknown' }) + '\n',
      )
    ).ok,
    false,
  )
  assert.equal(
    (await rawDaemonRequest(home, JSON.stringify({ operation: 'call' }) + '\n'))
      .ok,
    false,
  )
  assert.equal(
    (await rawDaemonRequest(home, 'x'.repeat(1_048_577))).error,
    'Request exceeds 1 MiB',
  )
  const idle = net.createConnection(socket)
  const serverTimeout = new Promise<void>((resolve, reject) => {
    idle.once('error', reject)
    idle.once('close', resolve)
  })
  const silentHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-silent-'))
  const silentSocket = socketPath(silentHome)
  const silentServer = net.createServer()
  await new Promise<void>((resolve, reject) => {
    silentServer.once('error', reject)
    silentServer.listen(silentSocket, resolve)
  })
  chmodSync(silentSocket, 0o600)
  t.after(() => {
    silentServer.close()
    rmSync(silentHome, { recursive: true, force: true })
    rmSync(silentSocket, { force: true })
  })
  const clientTimeout = assert.rejects(
    daemonStatus(silentHome),
    /Timed out waiting for Vowen daemon/,
  )
  await Promise.all([serverTimeout, clientTimeout])
  assert.deepEqual(
    await rawDaemonRequest(home, JSON.stringify({ operation: 'stop' }) + '\n'),
    { ok: true, result: { running: false } },
  )
  await serving
})

test('daemon handles SIGTERM and removes its socket before exiting', async t => {
  if (process.platform === 'win32') {
    t.skip('SIGTERM socket cleanup is a POSIX daemon contract')
    return
  }
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-sigterm-'))
  const socket = socketPath(home)
  const entry = new URL('../../src/vowen/daemon.mts', import.meta.url).href
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { serveDaemon } from ${JSON.stringify(entry)}; await serveDaemon(${JSON.stringify(home)})`,
    ],
    { stdio: 'ignore' },
  )
  const exited = new Promise<{
    code: number | null
    signal: NodeJS.Signals | null
  }>(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await exited
    }
    await stopDaemon(home)
    rmSync(home, { recursive: true, force: true })
    rmSync(socket, { force: true })
  })

  let status = { running: false }
  for (let attempt = 0; attempt < 100; attempt++) {
    status = await daemonStatus(home)
    if (status.running) {
      break
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      assert.fail(
        `daemon exited before ready: ${child.exitCode}/${child.signalCode}`,
      )
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(status.running, true)
  child.kill('SIGTERM')
  assert.deepEqual(await exited, { code: 0, signal: null })
  assert.deepEqual(await daemonStatus(home), { running: false })
  assert.equal(existsSync(socket), false)
})

test('daemon rejects unexpected state directories and socket files', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-invalid-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const external = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-external-'))
  t.after(() => rmSync(external, { recursive: true, force: true }))
  symlinkSync(external, path.join(home, 'state'))
  await assert.rejects(startDaemon(home), /real directories/)
  rmSync(path.join(home, 'state'))

  const socket = socketPath(home)
  writeFileSync(socket, 'unexpected')
  chmodSync(socket, 0o600)
  t.after(() => rmSync(socket, { force: true }))
  await assert.rejects(daemonStatus(home), /socket is not private/)
  await assert.rejects(startDaemon(home), /socket is not private/)
  await assert.rejects(stopDaemon(home), /socket is not private/)
})

test('daemon reports malformed socket responses instead of accepting them', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-response-'))
  const socket = socketPath(home)
  t.after(() => {
    rmSync(home, { recursive: true, force: true })
    rmSync(socket, { force: true })
  })
  const server = net.createServer(client => client.end('not-json\n'))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
  chmodSync(socket, 0o600)
  t.after(() => server.close())
  await assert.rejects(daemonStatus(home), /Invalid response from Vowen daemon/)
})

test('daemon handles chunked success, daemon errors, and oversized responses', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-protocol-'))
  const socket = socketPath(home)
  t.after(() => {
    rmSync(home, { recursive: true, force: true })
    rmSync(socket, { force: true })
  })
  let response = 'split'
  const server = net.createServer(client => {
    if (response === 'split') {
      client.write('{"ok":')
      setTimeout(() => client.end('true,"result":{"running":true}}\n'), 5)
    } else if (response === 'error') {
      client.end('{"ok":false}\n')
    } else {
      client.end('x'.repeat(1_048_577))
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
  chmodSync(socket, 0o600)
  t.after(() => server.close())
  assert.deepEqual(await daemonStatus(home), { running: true })
  response = 'error'
  await assert.rejects(daemonStatus(home), /Vowen daemon request failed/)
  response = 'large'
  await assert.rejects(daemonStatus(home), /response exceeds 1 MiB/)
})

test('daemon removes a stale private socket and starts cleanly', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-stale-'))
  const socket = socketPath(home)
  t.after(async () => {
    await stopDaemon(home)
    rmSync(home, { recursive: true, force: true })
    rmSync(socket, { force: true })
  })
  const stale = spawn(
    process.execPath,
    [
      '-e',
      `require('node:net').createServer().listen(${JSON.stringify(socket)}, () => { require('node:fs').chmodSync(${JSON.stringify(socket)}, 0o600); process.stdout.write('ready') })`,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  t.after(() => {
    if (stale.exitCode === null && stale.signalCode === null) {
      stale.kill('SIGKILL')
    }
  })
  await new Promise<void>((resolve, reject) => {
    stale.once('error', reject)
    stale.once('exit', (code, signal) =>
      reject(
        new Error(
          `stale socket helper exited before ready (code=${code}, signal=${signal})`,
        ),
      ),
    )
    stale.stdout.on('data', chunk => {
      if (chunk.toString().includes('ready')) {
        resolve()
      }
    })
  })
  const exited = new Promise<void>(resolve =>
    stale.once('exit', () => resolve()),
  )
  stale.kill('SIGKILL')
  await exited
  assert.equal((await startDaemon(home)).running, true)
  await stopDaemon(home)
})

test('daemon reports a child runtime that cannot launch or exits before ready', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-launch-error-'))
  const runtime = path.join(home, 'runtime')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const originalRuntime = process.execPath
  try {
    Object.defineProperty(process, 'execPath', {
      configurable: true,
      value: null,
    })
    await assert.rejects(startDaemon(home), /Could not start Vowen daemon/)

    Object.defineProperty(process, 'execPath', {
      configurable: true,
      value: path.join(home, 'missing-runtime'),
    })
    await assert.rejects(startDaemon(home), /Could not start Vowen daemon/)

    writeFileSync(runtime, '#!/bin/sh\nexit 7\n')
    chmodSync(runtime, 0o755)
    Object.defineProperty(process, 'execPath', {
      configurable: true,
      value: runtime,
    })
    await assert.rejects(
      startDaemon(home),
      /Could not start Vowen daemon: daemon exited/,
    )
  } finally {
    Object.defineProperty(process, 'execPath', {
      configurable: true,
      value: originalRuntime,
    })
  }
})

test('MCP lazily starts a daemon shared by the CLI until explicitly stopped', async t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-daemon-'))
  t.after(async () => {
    await stopDaemon(home)
    rmSync(home, { recursive: true, force: true })
  })

  assert.deepEqual(await daemonStatus(home), { running: false })
  const mcpInput =
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'daemon-test', version: '1' },
          capabilities: {},
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'suggest_snippets',
          arguments: { query: 'array unique' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'usage_stats', arguments: {} },
      },
    ]
      .map(message => JSON.stringify(message))
      .join('\n') + '\n'
  const mcp = spawnSync(
    process.execPath,
    [path.join(DISTRIBUTION, 'bin/vowen-mcp.cjs'), '--home', home],
    {
      input: mcpInput,
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, HOME: home, USERPROFILE: home },
    },
  )
  assert.equal(mcp.status, 0, mcp.stderr)
  const replies = mcp.stdout
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
  assert.equal(replies.length, 3)
  assert.ok(replies[1].result.structuredContent.snippets.length)
  assert.ok(
    replies[2].result.structuredContent.entries.some(
      entry => entry.suggested > 0,
    ),
  )
  const started = await daemonStatus(home)
  assert.equal(started.running, true)
  assert.ok(Number.isInteger(started.pid))
  assert.equal((await rawDaemonRequest(home, 'not-json\n')).ok, false)
  assert.equal(
    (
      await rawDaemonRequest(
        home,
        JSON.stringify({ operation: 'unknown' }) + '\n',
      )
    ).ok,
    false,
  )
  assert.equal(
    (await rawDaemonRequest(home, JSON.stringify({ operation: 'call' }) + '\n'))
      .ok,
    false,
  )
  assert.equal(
    (await rawDaemonRequest(home, 'x'.repeat(1_048_577))).error,
    'Request exceeds 1 MiB',
  )

  const cli = spawnSync(
    process.execPath,
    [path.join(DISTRIBUTION, 'bin/vowen.cjs'), 'catalog', '--json'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        VOWEN_HOME: home,
      },
    },
  )
  assert.equal(cli.status, 0, cli.stderr)
  assert.ok(JSON.parse(cli.stdout).length)
  assert.equal((await daemonStatus(home)).pid, started.pid)
  const defaultLocations = locations()
  assert.ok(defaultLocations.socket.length > 0)
  const daemonResult = (await callDaemon(home, 'discover_assets')) as unknown[]
  assert.ok(Array.isArray(daemonResult) && daemonResult.length > 0)

  const stopped = spawnSync(
    process.execPath,
    [
      path.join(DISTRIBUTION, 'bin/vowen.cjs'),
      'daemon',
      'stop',
      '--home',
      home,
      '--json',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, VOWEN_HOME: home },
    },
  )
  assert.equal(stopped.status, 0, stopped.stderr)
  assert.equal(JSON.parse(stopped.stdout).running, false)
  for (let attempt = 0; attempt < 30; attempt++) {
    if (!(await daemonStatus(home)).running) {
      return
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.fail('Vowen daemon did not stop')
})
