import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { resetEnv, setEnv } from '../../../catalog/utilities/env/rewire.mjs'
import { getRuntimeSocketPath } from '../../../catalog/utilities/paths/socket.mjs'
import { requestFromBroker } from '../../../catalog/utilities/secrets/broker.mjs'

let root: string
let server: net.Server | undefined
const connections = new Set<net.Socket>()
beforeEach(() => {
  // A short Unix socket path avoids the OS sockaddr length limit.
  root = fs.mkdtempSync(
    path.join(
      process.platform === 'win32' ? os.tmpdir() : '/tmp',
      'vowen-broker-',
    ),
  )
  setEnv('XDG_RUNTIME_DIR', root)
})
afterEach(async () => {
  for (const connection of connections) {
    connection.destroy()
  }
  connections.clear()
  if (server) {
    await new Promise<void>(resolve => server!.close(() => resolve()))
  }
  server = undefined
  resetEnv()
  fs.rmSync(root, { recursive: true, force: true })
})

it('exchanges the credential request and response over the supported local socket transport', async () => {
  const slot = { account: 'fixture-account', service: 'vowen-fixture' }
  if (process.platform === 'win32') {
    // The broker explicitly stays dormant until its named-pipe daemon ships.
    expect(await requestFromBroker(slot)).toBeUndefined()
    return
  }
  let received
  server = net.createServer(connection => {
    connections.add(connection)
    connection.once('data', data => {
      received = JSON.parse(String(data).trim())
      connection.end('{"ok":true,"value":"fixture-secret"}\n')
    })
  })
  const socket = getRuntimeSocketPath('sockeye')
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject)
    server!.listen(socket, resolve)
  })
  expect(await requestFromBroker(slot)).toBe('fixture-secret')
  expect(received).toEqual({
    account: 'fixture-account',
    op: 'get',
    service: 'vowen-fixture',
  })
})
