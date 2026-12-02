import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { expect, it } from 'vitest'

const lifecycleUrl = new URL(
  '../../../packages/pasta/src/events/exit/lifecycle.mts',
  import.meta.url,
).href
const sharedUrl = new URL(
  '../../../packages/pasta/src/events/exit/shared.mts',
  import.meta.url,
).href
function evaluate(body: string) {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import realProcess from 'node:process'
    import assert from 'node:assert/strict'
    import { EventEmitter } from 'node:events'
    ${body}
  `,
    ],
    { encoding: 'utf8', timeout: 5000, env: process.env },
  )
  if (result.error) {
    throw result.error
  }
  expect(result.status).toBe(0)
  expect(result.signal).toBeNull()
  expect(result.stderr).toBe('')
  return JSON.parse(result.stdout)
}

it('filters unsupported signal capabilities, waits for other listeners and maps Windows hangup to interrupt without sending a signal', () => {
  const result = evaluate(`
    const calls = []
    const fake = Object.assign(new EventEmitter(), { platform: 'win32', pid: 404, kill: (...args) => calls.push(args) })
    const originalEmit = fake.emit
    const originalOn = fake.on
    fake.on = function (event, callback) {
      if (event === 'unsupported') throw new Error('unsupported signal capability')
      return originalOn.call(this, event, callback)
    }
    const other = () => {}
    fake.on('SIGHUP', other)
    globalThis.process = fake
    const shared = await import(${JSON.stringify(sharedUrl)})
    const lifecycle = await import(${JSON.stringify(lifecycleUrl)})
    shared.setSignals(['SIGHUP', 'unsupported'])
    const notifications = []
    shared.getEmitter().on('exit', (code, signal) => notifications.push(['exit', code ?? null, signal]))
    shared.getEmitter().on('afterexit', (code, signal) => notifications.push(['afterexit', code ?? null, signal]))
    lifecycle.load()
    assert.deepEqual(shared.getSignals(), ['SIGHUP'])
    lifecycle.getSignalListeners().SIGHUP()
    assert.equal(shared.isLoaded(), true)
    assert.deepEqual(calls, [])
    fake.removeListener('SIGHUP', other)
    lifecycle.getSignalListeners().SIGHUP()
    assert.equal(shared.isLoaded(), false)
    assert.equal(fake.emit, originalEmit)
    assert.equal(fake.listenerCount('SIGHUP'), 0)
    realProcess.stdout.write(JSON.stringify({ calls, notifications, emitterCount: shared.getEmitter().count }))
  `)
  expect(result).toEqual({
    calls: [[404, 'SIGINT']],
    notifications: [
      ['exit', null, 'SIGHUP'],
      ['afterexit', null, 'SIGHUP'],
    ],
    emitterCount: 0,
  })
})

it('accepts a pre-existing emitter without optional counters and retains Linux signal defaults in an embedding fixture', () => {
  const result = evaluate(`
    const emitter = new EventEmitter()
    emitter.infinite = true
    const fake = Object.assign(new EventEmitter(), { platform: 'linux', pid: 405, __signal_exit_emitter__: emitter })
    const originalEmit = fake.emit
    const remove = fake.removeListener
    fake.removeListener = function (event, callback) {
      if (event === 'SIGTERM') throw new Error('restricted removal capability')
      return remove.call(this, event, callback)
    }
    globalThis.process = fake
    const shared = await import(${JSON.stringify(sharedUrl)})
    const lifecycle = await import(${JSON.stringify(lifecycleUrl)})
    assert.equal(shared.getEmitter(), emitter)
    const signals = shared.getSignals()
    assert.equal(signals.includes('SIGPWR'), true)
    assert.equal(signals.includes('SIGVTALRM'), true)
    let notified = 0
    emitter.on('exit', () => notified += 1)
    shared.emit('exit', 1, undefined)
    shared.emit('exit', 2, undefined)
    lifecycle.load()
    lifecycle.unload()
    assert.equal(fake.emit, originalEmit)
    assert.equal(shared.isLoaded(), false)
    realProcess.stdout.write(JSON.stringify({ notified, counterAbsent: emitter.count === undefined, sameEmitter: shared.getEmitter() === emitter }))
  `)
  expect(result).toEqual({
    notified: 2,
    counterAbsent: true,
    sameEmitter: true,
  })
})
