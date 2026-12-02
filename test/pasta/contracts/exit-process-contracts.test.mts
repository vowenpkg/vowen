import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { expect, it } from 'vitest'

const shared = new URL(
  '../../../packages/pasta/src/events/exit/shared.mts',
  import.meta.url,
).href
const lifecycle = new URL(
  '../../../packages/pasta/src/events/exit/lifecycle.mts',
  import.meta.url,
).href
const intercept = new URL(
  '../../../packages/pasta/src/events/exit/intercept.mts',
  import.meta.url,
).href
function child(body: string, bootstrap = '') {
  const code = `
    import { writeSync } from 'node:fs'
    ${bootstrap}
    const shared = await import(${JSON.stringify(shared)})
    const lifecycle = await import(${JSON.stringify(lifecycle)})
    const events = []
    const emitter = shared.getEmitter()
    emitter.on('exit', (code, signal) => events.push(['exit', code, signal]))
    emitter.on('afterexit', (code, signal) => events.push(['afterexit', code, signal]))
    const publish = value => writeSync(1, JSON.stringify(value))
    ${body}
  `
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', code],
    { encoding: 'utf8', timeout: 5000, env: process.env },
  )
  if (result.error) {
    throw result.error
  }
  expect(result.signal).toBeNull()
  expect(result.stderr).toBe('')
  return { status: result.status, value: JSON.parse(result.stdout) }
}

it.each([0, 7])(
  'broadcasts each exit phase exactly once when its owned child exits with %s',
  code => {
    const result = child(`
    emitter.on('afterexit', () => publish({ events, loaded: shared.isLoaded() }))
    lifecycle.load()
    lifecycle.load()
    process.exit(${code})
  `)
    expect(result.status).toBe(code)
    expect(result.value).toEqual({
      events: [
        ['exit', code, null],
        ['afterexit', code, null],
      ],
      loaded: true,
    })
  },
)

it('forwards other events and restores captured process methods when unloaded', () => {
  const result = child(`
    const received = []
    process.on('vowen-fixture', (...values) => received.push(values))
    lifecycle.load()
    const dispatched = process.emit('vowen-fixture', 'alpha', 42)
    const count = emitter.count
    lifecycle.unload()
    lifecycle.unload()
    publish({ received, dispatched, count, loaded: shared.isLoaded(), restoredEmit: process.emit === shared.originalProcessEmit, restoredReallyExit: process.reallyExit === shared.originalProcessReallyExit, finalCount: emitter.count })
  `)
  expect(result.status).toBe(0)
  expect(result.value).toEqual({
    received: [['alpha', 42]],
    dispatched: true,
    count: 1,
    loaded: false,
    restoredEmit: true,
    restoredReallyExit: true,
    finalCount: 0,
  })
})

it.each([undefined, 5])(
  'uses the owned process exitCode when an emitted exit has no explicit code %#',
  code => {
    const result = child(`
    lifecycle.load()
    process.exitCode = ${JSON.stringify(code) ?? 'undefined'}
    process.emit('exit')
    process.emit('exit')
    lifecycle.unload()
    process.exitCode = 0
    publish({ events })
  `)
    expect(result.status).toBe(0)
    expect(result.value).toEqual({
      events: [
        ['exit', code ?? null, null],
        ['afterexit', code ?? null, null],
      ],
    })
  },
)

it('calls the native reallyExit of its owned process with the default zero code', () => {
  const result = child(`
    emitter.on('afterexit', () => publish({ events }))
    lifecycle.load()
    process.reallyExit()
  `)
  expect(result.status).toBe(0)
  expect(result.value).toEqual({
    events: [
      ['exit', 0, null],
      ['afterexit', 0, null],
    ],
  })
})

it('throws its nonreturning-contract error if an embedder replaced reallyExit with a returning function', () => {
  const result = child(
    `
    process.reallyExit = savedReallyExit
    const intercept = await import(${JSON.stringify(intercept)})
    let message
    try { intercept.processReallyExit(9) }
    catch (error) { message = error.message }
    process.exitCode = 0
    publish({ message, calls, events })
  `,
    `
    const savedReallyExit = process.reallyExit
    const calls = []
    process.reallyExit = function(code) { calls.push({ code, receiver: this === process }) }
  `,
  )
  expect(result.status).toBe(0)
  expect(result.value).toEqual({
    message: 'processReallyExit should never return',
    calls: [{ code: 9, receiver: true }],
    events: [
      ['exit', 9, null],
      ['afterexit', 9, null],
    ],
  })
})
