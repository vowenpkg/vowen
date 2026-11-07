import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import { requestFromBroker } from '../../../catalog/utilities/secrets/broker.mjs'

const state = vi.hoisted(() => ({
  exists: true,
  connection: undefined as unknown,
}))
vi.mock(import('../../../catalog/utilities/paths/socket.mjs'), () => ({
  getRuntimeSocketPath: () => '/fixture/broker.sock',
}))
vi.mock(import('../../../catalog/utilities/node/fs.mjs'), () => ({
  getNodeFs: () => ({ existsSync: () => state.exists }),
}))
vi.mock(import('node:net'), () => ({
  default: { connect: () => state.connection },
}))
class Connection extends EventEmitter {
  setTimeout = vi.fn()
  write = vi.fn()
  destroy = vi.fn()
}
let connection: Connection
const slot = { account: 'fixture-account', service: 'vowen-fixture' }
beforeEach(() => {
  connection = new Connection()
  state.connection = connection
  state.exists = true
})

it('sends one newline-delimited request and waits for a complete response', async () => {
  const result = requestFromBroker(slot)
  connection.emit('connect')
  connection.emit('data', '{"ok":true,')
  expect(connection.destroy).not.toHaveBeenCalled()
  connection.emit('data', '"value":"fixture-secret"}\n')
  connection.emit('error', new Error('late close error'))
  expect(await result).toBe('fixture-secret')
  expect(connection.setTimeout).toHaveBeenCalledWith(1000)
  expect(connection.write.mock.calls).toEqual([
    ['{"account":"fixture-account","op":"get","service":"vowen-fixture"}\n'],
  ])
  expect(connection.destroy).toHaveBeenCalledTimes(1)
})

it.each(['timeout', 'error'])(
  'falls through after a broker %s event',
  async event => {
    const result = requestFromBroker(slot)
    connection.emit(event, new Error('broker unavailable'))
    expect(await result).toBeUndefined()
    expect(connection.destroy).toHaveBeenCalledTimes(1)
  },
)

it.each([
  'not json\n',
  '{"ok":false,"value":"ignored"}\n',
  '{"ok":true,"value":12}\n',
  'null\n',
])('rejects an unusable broker reply %j', async reply => {
  const result = requestFromBroker(slot)
  connection.emit('data', reply)
  expect(await result).toBeUndefined()
})

it('does not create a transport when the daemon socket is absent', async () => {
  state.exists = false
  expect(await requestFromBroker(slot)).toBeUndefined()
  expect(connection.setTimeout).not.toHaveBeenCalled()
})
