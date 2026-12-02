import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { storagePaths } from '../../packages/pasta/src/storage-paths.mts'
import { DISTRIBUTION } from './catalog.mts'
import { service } from './mcp/tools.mts'
import { stateStore } from './mcp/state.mts'
import { createStateMachine } from './state-machine.mts'

const MESSAGE_LIMIT = 1_048_576

export const DAEMON_CLIENT_STATE = Object.freeze({
  CONNECTING: 'connecting',
  AWAITING_RESPONSE: 'awaiting_response',
  SETTLED: 'settled',
})

const CLIENT_TRANSITIONS = Object.freeze({
  [DAEMON_CLIENT_STATE.CONNECTING]: Object.freeze([
    DAEMON_CLIENT_STATE.AWAITING_RESPONSE,
    DAEMON_CLIENT_STATE.SETTLED,
  ]),
  [DAEMON_CLIENT_STATE.AWAITING_RESPONSE]: Object.freeze([
    DAEMON_CLIENT_STATE.SETTLED,
  ]),
  [DAEMON_CLIENT_STATE.SETTLED]: Object.freeze([]),
})

export const DAEMON_BOOT_STATE = Object.freeze({
  PROBING: 'probing',
  SPAWNING: 'spawning',
  WAITING: 'waiting',
  READY: 'ready',
  FAILED: 'failed',
})

const BOOT_TRANSITIONS = Object.freeze({
  [DAEMON_BOOT_STATE.PROBING]: Object.freeze([
    DAEMON_BOOT_STATE.READY,
    DAEMON_BOOT_STATE.SPAWNING,
    DAEMON_BOOT_STATE.FAILED,
  ]),
  [DAEMON_BOOT_STATE.SPAWNING]: Object.freeze([
    DAEMON_BOOT_STATE.WAITING,
    DAEMON_BOOT_STATE.FAILED,
  ]),
  [DAEMON_BOOT_STATE.WAITING]: Object.freeze([
    DAEMON_BOOT_STATE.READY,
    DAEMON_BOOT_STATE.FAILED,
  ]),
  [DAEMON_BOOT_STATE.READY]: Object.freeze([]),
  [DAEMON_BOOT_STATE.FAILED]: Object.freeze([]),
})

const defaultHome = () =>
  path.resolve(process.env.VOWEN_HOME || path.join(os.homedir(), '.vowen'))

export function locations(home, platform = process.platform) {
  const root = path.resolve(home || defaultHome())
  const paths = storagePaths({ root })
  const socket =
    platform === 'win32'
      ? `\\\\.\\pipe\\vowen-${createHash('sha256').update(root).digest('hex').slice(0, 24)}`
      : path.join(
          '/tmp',
          `vowen-${process.getuid()}-${createHash('sha256').update(root).digest('hex').slice(0, 24)}.sock`,
        )
  return { ...paths, socket }
}

function privateDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const info = lstatSync(directory)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('Vowen daemon state must use real directories')
  }
  chmodSync(directory, 0o700)
}

function prepare(home) {
  const paths = locations(home)
  privateDirectory(paths.root)
  privateDirectory(paths.state)
  return paths
}

export function connect(
  socketPath,
  request,
  {
    platform = process.platform,
    createConnection = net.createConnection,
    lstat = lstatSync,
  } = {},
) {
  return new Promise((resolve, reject) => {
    if (platform !== 'win32') {
      try {
        const info = lstat(socketPath)
        if (
          !info.isSocket() ||
          info.isSymbolicLink() ||
          info.uid !== process.getuid() ||
          (info.mode & 0o077) !== 0
        ) {
          reject(new Error('Vowen daemon socket is not private'))
          return
        }
      } catch (error) {
        reject(error)
        return
      }
    }
    const socket = createConnection(socketPath)
    let response = ''
    const client = createStateMachine(
      DAEMON_CLIENT_STATE.CONNECTING,
      CLIENT_TRANSITIONS,
    )
    const transition = client.transition
    const finish = (error, value) => {
      if (!transition(DAEMON_CLIENT_STATE.SETTLED)) {
        return
      }
      socket.destroy()
      if (error) {
        reject(error)
      } else {
        resolve(value)
      }
    }
    socket.setTimeout(5000, () =>
      finish(new Error('Timed out waiting for Vowen daemon')),
    )
    socket.on('error', error => finish(error))
    socket.on('connect', () => {
      if (transition(DAEMON_CLIENT_STATE.AWAITING_RESPONSE)) {
        socket.end(JSON.stringify(request) + '\n')
      }
    })
    socket.on('data', chunk => {
      if (client.current() !== DAEMON_CLIENT_STATE.AWAITING_RESPONSE) {
        return
      }
      response += chunk
      if (Buffer.byteLength(response) > MESSAGE_LIMIT) {
        finish(new Error('Vowen daemon response exceeds 1 MiB'))
        return
      }
      const newline = response.indexOf('\n')
      if (newline < 0) {
        return
      }
      let data
      try {
        data = JSON.parse(response.slice(0, newline))
      } catch {
        finish(new Error('Invalid response from Vowen daemon'))
        return
      }
      if (!data.ok) {
        finish(new Error(data.error || 'Vowen daemon request failed'))
      } else {
        finish(null, data.result)
      }
    })
  })
}

export function isRetryableStartupError(error) {
  return ['ENOENT', 'ECONNREFUSED'].includes(error.code)
}

export function isRetryableConnectionError(error) {
  return ['ENOENT', 'ECONNREFUSED', 'ENOTCONN'].includes(error.code)
}

export function configureSocket(socketPath, platform, operations = {}) {
  if (platform === 'win32') {
    return
  }
  const chmod = operations.chmod ?? chmodSync
  const lstat = operations.lstat ?? lstatSync
  chmod(socketPath, 0o600)
  const info = operations.info ?? lstat(socketPath)
  if (!info.isSocket() || info.isSymbolicLink()) {
    operations.server?.close()
    throw new Error('Vowen daemon did not create a private socket')
  }
}

export function removeStaleSocket(
  socketPath,
  platform = process.platform,
  unlink = unlinkSync,
) {
  if (platform === 'win32') {
    return
  }
  let info
  try {
    info = lstatSync(socketPath)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return
    }
    throw error
  }
  if (
    info.isSymbolicLink() ||
    !info.isSocket() ||
    info.uid !== process.getuid()
  ) {
    throw new Error(
      'Refusing to replace an unexpected Vowen daemon socket path',
    )
  }
  try {
    unlink(socketPath)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
}

export function cleanupSocket(socketPath, platform = process.platform) {
  if (platform === 'win32') {
    return
  }
  try {
    unlinkSync(socketPath)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
}

function spawnDaemonProcess(paths, distribution, spawnDaemon, fail) {
  removeStaleSocket(paths.socket)
  const entry = path.join(distribution, 'bin/vowen-daemon.mts')
  if (!existsSync(entry)) {
    throw new Error('Vowen daemon bundle is missing; rebuild the distribution')
  }
  let child
  try {
    child = spawnDaemon(process.execPath, [entry, '--home', paths.root], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        VOWEN_HOME: paths.root,
      },
    })
  } catch (error) {
    throw new Error(`Could not start Vowen daemon: ${error.message}`)
  }
  child.once('error', error => {
    fail(new Error(`Could not start Vowen daemon: ${error.message}`))
  })
  child.once('exit', (code, signal) => {
    if (code !== 0) {
      fail(
        new Error(
          `Could not start Vowen daemon: daemon exited (status ${code}, signal ${signal || 'none'})`,
        ),
      )
    }
  })
  child.unref()
}

async function awaitDaemonReady(
  paths,
  boot,
  connectDaemon,
  wait,
  fail,
  getBootError,
) {
  for (
    let attempt = 0;
    attempt < 60 && boot.current() === DAEMON_BOOT_STATE.WAITING;
    attempt++
  ) {
    try {
      const status = await connectDaemon(paths.socket, { operation: 'status' })
      if (boot.transition(DAEMON_BOOT_STATE.READY)) {
        return status
      }
    } catch (error) {
      if (!isRetryableConnectionError(error)) {
        fail(error)
        throw error
      }
      if (boot.current() === DAEMON_BOOT_STATE.WAITING) {
        await wait(50)
      }
    }
  }
  if (boot.current() !== DAEMON_BOOT_STATE.FAILED) {
    fail(new Error('Vowen daemon did not become ready'))
  }
  throw getBootError()
}

export async function ensureDaemon(
  home,
  {
    distribution = DISTRIBUTION,
    connectDaemon = connect,
    spawnDaemon = spawn,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  } = {},
) {
  const paths = prepare(home)
  const boot = createStateMachine(DAEMON_BOOT_STATE.PROBING, BOOT_TRANSITIONS)
  let bootError
  const fail = error => {
    if (boot.transition(DAEMON_BOOT_STATE.FAILED)) {
      bootError = error
    }
  }
  try {
    const status = await connectDaemon(paths.socket, { operation: 'status' })
    boot.transition(DAEMON_BOOT_STATE.READY)
    return status
  } catch (error) {
    if (!isRetryableStartupError(error)) {
      fail(error)
      throw error
    }
    boot.transition(DAEMON_BOOT_STATE.SPAWNING)
  }
  try {
    spawnDaemonProcess(paths, distribution, spawnDaemon, fail)
    boot.transition(DAEMON_BOOT_STATE.WAITING)
  } catch (error) {
    fail(error)
    throw error
  }
  return awaitDaemonReady(
    paths,
    boot,
    connectDaemon,
    wait,
    fail,
    () => bootError,
  )
}

export async function daemonStatus(home) {
  const { socket } = locations(home)
  try {
    return await connect(socket, { operation: 'status' })
  } catch (error) {
    if (['ENOENT', 'ECONNREFUSED', 'ENOTCONN'].includes(error.code)) {
      return { running: false }
    }
    throw error
  }
}

export async function startDaemon(home) {
  return ensureDaemon(home)
}

export async function stopDaemon(home) {
  const { socket } = locations(home)
  try {
    return await connect(socket, { operation: 'stop' })
  } catch (error) {
    if (['ENOENT', 'ECONNREFUSED', 'ENOTCONN'].includes(error.code)) {
      return { running: false }
    }
    throw error
  }
}

export async function callDaemon(home, name, args = {}) {
  await ensureDaemon(home)
  const { socket } = locations(home)
  return connect(socket, { operation: 'call', name, args })
}

export async function serveDaemon(home) {
  const paths = prepare(home)
  const api = service(stateStore(paths.root))
  const server = net.createServer(socket => {
    let buffer = ''
    socket.setEncoding('utf8')
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('data', async chunk => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > MESSAGE_LIMIT) {
        socket.end(
          JSON.stringify({ ok: false, error: 'Request exceeds 1 MiB' }) + '\n',
        )
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline < 0) {
        return
      }
      socket.removeAllListeners('data')
      let request
      try {
        request = JSON.parse(buffer.slice(0, newline))
        if (!request || typeof request.operation !== 'string') {
          throw new Error('Invalid daemon request')
        }
        let result
        if (request.operation === 'status') {
          result = { running: true, pid: process.pid }
        } else if (request.operation === 'ping') {
          result = { running: true }
        } else if (request.operation === 'stop') {
          result = { running: false }
        } else if (request.operation === 'call') {
          if (typeof request.name !== 'string') {
            throw new Error('Invalid daemon operation')
          }
          result = await api.call(request.name, request.args ?? {})
        } else {
          throw new Error('Unknown daemon operation')
        }
        socket.end(JSON.stringify({ ok: true, result }) + '\n', () => {
          if (request.operation === 'stop') {
            server.close(() => cleanupSocket(paths.socket))
          }
        })
      } catch (error) {
        socket.end(JSON.stringify({ ok: false, error: error.message }) + '\n')
      }
    })
  })
  const previousUmask = process.umask(0o077)
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(paths.socket, resolve)
    })
  } finally {
    process.umask(previousUmask)
  }
  configureSocket(paths.socket, process.platform, { server })
  await new Promise(resolve => {
    server.once('close', resolve)
    const shutdown = () => server.close()
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  })
  cleanupSocket(paths.socket)
}
