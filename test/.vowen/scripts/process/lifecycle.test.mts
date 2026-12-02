import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  installChildTeardown,
  teardownChildren,
} from '../../../../.vowen/scripts/process/lifecycle.mts'

test('teardownChildren aborts provided target and default controller', () => {
  let aborted = 0
  teardownChildren({
    abort() {
      aborted += 1
    },
  })
  assert.equal(aborted, 1)

  assert.doesNotThrow(() => teardownChildren())
})

test('installChildTeardown wires SIGINT, SIGTERM, and exit handlers via deps', () => {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  let aborts = 0
  const exitCodes: number[] = []

  installChildTeardown({
    abort() {
      aborts += 1
    },
    exit(code) {
      exitCodes.push(code)
    },
    on(event, handler) {
      handlers.set(event, handler)
    },
  })

  assert.deepEqual([...handlers.keys()], ['SIGINT', 'SIGTERM', 'exit'])

  handlers.get('SIGINT')?.()
  assert.equal(aborts, 1)
  assert.deepEqual(exitCodes, [130])

  handlers.get('SIGTERM')?.()
  assert.equal(aborts, 2)
  assert.deepEqual(exitCodes, [130, 143])

  handlers.get('exit')?.()
  assert.equal(aborts, 3)
  assert.deepEqual(exitCodes, [130, 143])
})

test('installChildTeardown falls back to default deps and is idempotent without deps', t => {
  const registered: Array<{
    event: string
    handler: (...args: unknown[]) => void
  }> = []
  const exitCodes: number[] = []

  t.mock.method(process, 'once', ((
    event: string,
    handler: (...args: unknown[]) => void,
  ) => {
    registered.push({ event, handler })
    return process
  }) as typeof process.once)
  t.mock.method(process, 'exit', ((code?: number) => {
    exitCodes.push(code ?? 0)
    return undefined as never
  }) as typeof process.exit)

  installChildTeardown({})
  assert.deepEqual(
    registered.map(entry => entry.event),
    ['SIGINT', 'SIGTERM', 'exit'],
  )
  registered[0]?.handler()
  assert.deepEqual(exitCodes, [130])

  registered.length = 0
  installChildTeardown()
  assert.deepEqual(
    registered.map(entry => entry.event),
    ['SIGINT', 'SIGTERM', 'exit'],
  )

  registered.length = 0
  installChildTeardown()
  assert.equal(registered.length, 0)
})
