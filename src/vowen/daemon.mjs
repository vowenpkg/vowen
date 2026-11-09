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
import { storagePaths } from '../../catalog/utilities/storage-paths.mjs'
import { DISTRIBUTION } from './catalog.mjs'
import { service } from './mcp/tools.mjs'
import { stateStore } from './mcp/state.mjs'

const MESSAGE_LIMIT = 1_048_576
const defaultHome = () =>
  path.resolve(process.env.VOWEN_HOME || path.join(os.homedir(), '.vowen'))

function locations(home) {
  const root = path.resolve(home || defaultHome())
  const paths = storagePaths({ root })
  const socket =
    process.platform === 'win32'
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

function connect(socketPath, request) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      try {
        const info = lstatSync(socketPath)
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
    const socket = net.createConnection(socketPath)
    let response = ''
    let settled = false
    const finish = (error, value) => {
      if (settled) {
        return
      }
      settled = true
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
    socket.on('connect', () => socket.end(JSON.stringify(request) + '\n'))
    socket.on('data', chunk => {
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

function removeStaleSocket(socketPath) {
  if (process.platform === 'win32') {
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
    unlinkSync(socketPath)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
}

function cleanupSocket(socketPath) {
  if (process.platform === 'win32') {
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

async function ensureDaemon(home) {
  const paths = prepare(home)
  try {
    return await connect(paths.socket, { operation: 'status' })
  } catch (error) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) {
      throw error
    }
  }
  removeStaleSocket(paths.socket)
  const entry = path.join(DISTRIBUTION, 'bin/vowen-daemon.mjs')
  if (!existsSync(entry)) {
    throw new Error('Vowen daemon bundle is missing; rebuild the distribution')
  }
  let child
  let startupError
  try {
    child = spawn(process.execPath, [entry, '--home', paths.root], {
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
    startupError = error
  })
  child.once('exit', (code, signal) => {
    if (code !== 0) {
      startupError = new Error(
        `daemon exited (status ${code}, signal ${signal || 'none'})`,
      )
    }
  })
  child.unref()
  for (let attempt = 0; attempt < 60; attempt++) {
    if (startupError) {
      throw new Error(`Could not start Vowen daemon: ${startupError.message}`)
    }
    try {
      return await connect(paths.socket, { operation: 'status' })
    } catch (error) {
      if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) {
        throw error
      }
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  throw new Error('Vowen daemon did not become ready')
}

export async function daemonStatus(home) {
  const { socket } = locations(home)
  try {
    return await connect(socket, { operation: 'status' })
  } catch (error) {
    if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) {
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
    if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) {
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
  if (process.platform !== 'win32') {
    chmodSync(paths.socket, 0o600)
    const info = lstatSync(paths.socket)
    if (!info.isSocket() || info.isSymbolicLink()) {
      server.close()
      throw new Error('Vowen daemon did not create a private socket')
    }
  }
  await new Promise(resolve => {
    server.once('close', resolve)
    const shutdown = () => server.close()
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  })
  cleanupSocket(paths.socket)
}
