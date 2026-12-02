import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { ScriptExit } from '../../../../../.vowen/scripts/process/script-result.mts'

interface RunMockState {
  argv: string[]
  exitCode: number | undefined
  heavyJobCalls: string[]
  packageJson: string | Error | undefined
  stderr: string[]
  stdout: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.processMainRunMocks')

const mockState: RunMockState = {
  argv: ['node', 'script.mts'],
  exitCode: undefined,
  heavyJobCalls: [],
  packageJson: JSON.stringify({ version: '1.0.0' }),
  stderr: [],
  stdout: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:run-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.processMainRunMocks')]
          export function readFileSync(filePath) {
            if (filePath !== 'package.json') {
              throw new Error('Unexpected readFileSync: ' + filePath)
            }
            if (state.packageJson instanceof Error) {
              throw state.packageJson
            }
            if (typeof state.packageJson === 'string') {
              return state.packageJson
            }
            throw new Error('ENOENT')
          }
        `,
      }
    }
    if (url === 'mock:run-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.processMainRunMocks')]
          export default {
            get argv() {
              return state.argv
            },
            get exitCode() {
              return state.exitCode
            },
            set exitCode(value) {
              state.exitCode = value
            },
            stdout: {
              write(chunk) {
                state.stdout.push(String(chunk))
                return true
              },
            },
            stderr: {
              write(chunk) {
                state.stderr.push(String(chunk))
                return true
              },
            },
          }
        `,
      }
    }
    if (url === 'mock:run-heavy-admission') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.processMainRunMocks')]
          export async function withHeavyJob(config) {
            state.heavyJobCalls.push(config.job)
            return await config.run()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/process/main/run.mts')) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:run-fs' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:run-process' }
      }
      if (specifier === '../job/heavy/admission.mts') {
        return { shortCircuit: true, url: 'mock:run-heavy-admission' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runMain, runMainAsync } =
  await import('../../../../../.vowen/scripts/process/main/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(argv: string[]): void {
  mockState.argv = argv
  mockState.exitCode = undefined
  mockState.heavyJobCalls.length = 0
  mockState.packageJson = JSON.stringify({ version: '2.4.6' })
  mockState.stderr.length = 0
  mockState.stdout.length = 0
}

const baseMeta = {
  describe: 'Demo script purpose',
  help: 'Usage: demo [flags]',
} as const

test('runMainAsync handles --describe, -h/--help, and --describe --json with repoVersion variants', async () => {
  resetMocks(['node', '/tmp/bin/demo.mts', '--describe'])
  let called = false
  await runMainAsync(() => {
    called = true
  }, baseMeta)
  assert.equal(called, false)
  assert.equal(mockState.exitCode, 0)
  assert.deepEqual(mockState.stdout, ['Demo script purpose\n'])

  resetMocks(['node', '/tmp/bin/demo.mts', '-h'])
  await runMainAsync(() => {}, baseMeta)
  assert.equal(mockState.exitCode, 0)
  assert.deepEqual(mockState.stdout, [
    'Demo script purpose\n\nUsage: demo [flags]\n',
  ])

  resetMocks(['node', '/tmp/bin/demo.mts', '--describe', '--json'])
  await runMainAsync(() => {}, baseMeta)
  assert.equal(mockState.exitCode, 0)
  const manifest = JSON.parse(mockState.stdout.join(''))
  assert.equal(manifest.name, 'demo.mts')
  assert.equal(manifest.version, '2.4.6')
  assert.equal(manifest.description, 'Demo script purpose')

  resetMocks(['node', undefined as unknown as string, '--describe', '--json'])
  mockState.packageJson = JSON.stringify({})
  await runMainAsync(() => {}, baseMeta)
  const fallbackManifest = JSON.parse(mockState.stdout.join(''))
  assert.equal(fallbackManifest.name, 'script')
  assert.equal(fallbackManifest.version, '0.0.0')

  resetMocks(['node', 'demo.mts', '--describe', '--json'])
  mockState.packageJson = new Error('ENOENT')
  await runMainAsync(() => {}, baseMeta)
  const missingPkgManifest = JSON.parse(mockState.stdout.join(''))
  assert.equal(missingPkgManifest.version, '0.0.0')
})

test('runMainAsync handles passthroughArgs and commandBoundary', async () => {
  resetMocks(['node', 'pass.mts', '--describe', '--json'])
  let called = false
  await runMainAsync(
    () => {
      called = true
    },
    { ...baseMeta, passthroughArgs: true },
  )
  assert.equal(called, false)
  assert.equal(mockState.exitCode, 0)
  assert.match(
    mockState.stdout.join(''),
    /"description": "Demo script purpose"/,
  )

  resetMocks(['node', 'pass.mts', '--help', '--', '--json'])
  called = false
  await runMainAsync(
    () => {
      called = true
      return 3
    },
    { ...baseMeta, passthroughArgs: true },
  )
  assert.equal(called, true)
  assert.equal(mockState.exitCode, 3)

  resetMocks(['node', 'bound.mts', '--json', '--exec', '--', '--help'])
  called = false
  await runMainAsync(
    () => {
      called = true
      return { exitCode: 0, data: { ok: true } }
    },
    { ...baseMeta, commandBoundary: '--exec', json: 'result' },
  )
  assert.equal(called, true)
  assert.equal(mockState.exitCode, 0)
  assert.deepEqual(JSON.parse(mockState.stdout.join('')), {
    ok: true,
    exitCode: 0,
    data: { ok: true },
  })

  resetMocks(['node', 'bound.mts', '--flag'])
  called = false
  await runMainAsync(
    () => {
      called = true
    },
    { ...baseMeta, commandBoundary: '--exec' },
  )
  assert.equal(called, true)
  assert.equal(mockState.exitCode, 0)
})

test('runMainAsync rejects unsupported --json and bare --', async () => {
  resetMocks(['node', 'plain.mts', '--json'])
  let called = false
  await runMainAsync(() => {
    called = true
  }, baseMeta)
  assert.equal(called, false)
  assert.equal(mockState.exitCode, 1)
  assert.deepEqual(JSON.parse(mockState.stdout.join('')), {
    ok: false,
    exitCode: 1,
    error: 'This script has not declared JSON execution support.',
  })

  resetMocks(['node', undefined as unknown as string, '--', '--flag'])
  called = false
  await runMainAsync(() => {
    called = true
  })
  assert.equal(called, false)
  assert.equal(mockState.exitCode, 1)
  assert.match(mockState.stderr.join(''), /argv for this script/)

  resetMocks(['node', 'tool.mts', '--json', '--', '--flag'])
  await runMainAsync(() => {}, { ...baseMeta, json: 'native' })
  assert.equal(mockState.exitCode, 1)
  const parsed = JSON.parse(mockState.stdout.join(''))
  assert.equal(parsed.ok, false)
  assert.equal(parsed.exitCode, 1)
  assert.match(parsed.error, /argv for tool\.mts/)
})

test('runMainAsync handles return values, ScriptResult, heavyJob, and runMain', async () => {
  resetMocks(['node', 'app.mts'])
  await runMainAsync(() => {
    mockState.exitCode = 4
  })
  assert.equal(mockState.exitCode, 4)

  resetMocks(['node', 'app.mts'])
  await runMainAsync(() => ({ exitCode: 2, error: 'bad input' }), {
    ...baseMeta,
    json: 'result',
  })
  assert.equal(mockState.exitCode, 2)
  assert.deepEqual(mockState.stderr, ['bad input\n'])
  assert.deepEqual(mockState.stdout, [])

  resetMocks(['node', 'app.mts', '--json'])
  await runMainAsync(() => undefined, {
    ...baseMeta,
    json: 'result',
    heavyJob: 'coverage',
  })
  assert.deepEqual(mockState.heavyJobCalls, ['coverage'])
  assert.equal(mockState.exitCode, 0)
  assert.deepEqual(JSON.parse(mockState.stdout.join('')), {
    ok: true,
    exitCode: 0,
  })

  resetMocks(['node', 'app.mts', '--json'])
  await runMainAsync(() => 0, { ...baseMeta, json: 'native' })
  assert.equal(mockState.exitCode, 0)
  assert.deepEqual(mockState.stdout, [])

  resetMocks(['node', 'fire.mts'])
  runMain(() => 6, baseMeta)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(mockState.exitCode, 6)
})

test('runMainAsync catches errors and ScriptExit in text and JSON modes', async () => {
  resetMocks(['node', 'err.mts'])
  await runMainAsync(() => {
    throw new ScriptExit(5)
  }, baseMeta)
  assert.equal(mockState.exitCode, 5)
  assert.match(mockState.stderr.join(''), /exit code 5/)

  resetMocks(['node', 'err.mts', '--json'])
  await runMainAsync(
    () => {
      throw new ScriptExit(5)
    },
    { ...baseMeta, json: 'result' },
  )
  assert.equal(mockState.exitCode, 5)
  const parsed = JSON.parse(mockState.stdout.join(''))
  assert.equal(parsed.ok, false)
  assert.equal(parsed.exitCode, 5)
  assert.match(parsed.error, /exit code 5/)

  resetMocks(['node', 'err.mts'])
  await runMainAsync(async () => {
    throw new Error('kaboom')
  })
  assert.equal(mockState.exitCode, 1)
  assert.deepEqual(mockState.stderr, ['kaboom\n'])

  resetMocks(['node', 'err.mts', '--json'])
  await runMainAsync(
    () => {
      throw 'string failure'
    },
    { ...baseMeta, json: 'native' },
  )
  assert.equal(mockState.exitCode, 1)
  assert.deepEqual(JSON.parse(mockState.stdout.join('')), {
    ok: false,
    exitCode: 1,
    error: 'string failure',
  })
})
