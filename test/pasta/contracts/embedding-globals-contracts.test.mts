import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'

const runtimeUrl = new URL(
  '../../../packages/pasta/src/constants/runtime.mts',
  import.meta.url,
).href
function evaluate(body: string) {
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', body],
    { encoding: 'utf8', env: process.env, timeout: 5000 },
  )
  if (result.error) {
    throw result.error
  }
  expect(result.status, result.stderr).toBe(0)
  expect(result.signal).toBeNull()
  expect(result.stderr).toBe('')
  return JSON.parse(result.stdout)
}

it.each([
  { globals: { window: {}, document: {} }, browser: true, worker: false },
  { globals: { self: {} }, browser: false, worker: true },
  { globals: { self: {}, window: {} }, browser: false, worker: false },
  { globals: { self: {}, document: {} }, browser: false, worker: false },
])(
  'classifies explicitly supplied embedding globals $globals',
  ({ globals, browser, worker }) => {
    expect(
      evaluate(`
    const realProcess = globalThis.process
    globalThis.process = undefined
    for (const key of ['window', 'document', 'self']) delete globalThis[key]
    Object.assign(globalThis, ${JSON.stringify(globals)})
    const subject = await import(${JSON.stringify(runtimeUrl)})
    realProcess.stdout.write(JSON.stringify({ node: subject.IS_NODE, browser: subject.IS_BROWSER, worker: subject.IS_WORKER }))
  `),
    ).toEqual({ node: false, browser, worker })
  },
)

it('keeps optional primordial globals absent, uses the wallclock fallback and makes exit registration inert in an owned embedding', () => {
  const urls = Object.fromEntries(
    [
      ['buffer', 'primordials/buffer'],
      ['globals', 'primordials/globals'],
      ['symbol', 'primordials/symbol'],
      ['temporal', 'temporal/system'],
      ['exit', 'events/exit/handler'],
      ['retry', 'process/spawn/retry/node'],
      ['env', 'env/rewire'],
      ['errors', 'errors/predicates'],
    ].map(([key, file]) => [
      key,
      new URL(`../../../packages/pasta/src/${file}.mjs`, import.meta.url).href,
    ]),
  )
  expect(
    evaluate(`
    const realProcess = globalThis.process
    globalThis.process = undefined
    globalThis.Buffer = undefined
    globalThis.SharedArrayBuffer = undefined
    delete Symbol.prototype.description
    delete Error.isError
    Date.now = () => 1234
    const buffer = await import(${JSON.stringify(urls.buffer)})
    const globals = await import(${JSON.stringify(urls.globals)})
    const symbol = await import(${JSON.stringify(urls.symbol)})
    const temporal = await import(${JSON.stringify(urls.temporal)})
    const exit = await import(${JSON.stringify(urls.exit)})
    const retry = await import(${JSON.stringify(urls.retry)})
    const env = await import(${JSON.stringify(urls.env)})
    const errors = await import(${JSON.stringify(urls.errors)})
    let notified = 0
    const remove = exit.onExit(() => notified += 1)
    remove(); remove()
    realProcess.stdout.write(JSON.stringify({
      buffersAbsent: [buffer.BufferCtor, buffer.BufferFrom, buffer.BufferIsBuffer, buffer.BufferPrototypeSlice, buffer.BufferPrototypeToString].every(value => value === undefined),
      sharedBufferAbsent: globals.SharedArrayBufferCtor === undefined,
      symbolDescriptionAbsent: symbol.SymbolPrototypeDescription(Symbol('fixture')) === undefined,
      nanoseconds: String(temporal.systemUTCEpochNanoseconds()),
      sleepUnavailable: retry.canSleepSync() === false && retry.sleepSync(1) === false,
      removable: typeof remove === 'function', notified,
      environmentAbsent: env.safeProcessEnv() === undefined && env.getIsolatedOverrides() === undefined && env.hasOverride('VOWEN_FIXTURE') === false,
      errorShimSelected: errors.isError === errors.isErrorShim,
      errorValues: [errors.isError(new Error('fixture')), errors.isError({ message: 'fixture' }), errors.isError(null)],
    }))
  `),
  ).toEqual({
    buffersAbsent: true,
    sharedBufferAbsent: true,
    symbolDescriptionAbsent: true,
    nanoseconds: '1234000000',
    sleepUnavailable: true,
    removable: true,
    notified: 0,
    environmentAbsent: true,
    errorShimSelected: true,
    errorValues: [true, false, false],
  })
})
