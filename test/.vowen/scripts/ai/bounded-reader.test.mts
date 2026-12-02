import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import { REPO_ROOT } from '../../../../.vowen/scripts/paths.mts'
import type {
  ReaderRunInput,
  ReaderRunResult,
} from '../../../../.vowen/scripts/ai/bounded-reader/run.mts'
import type { ReaderExclusion } from '../../../../.vowen/scripts/ai/bounded-reader/selection.mts'
import type {
  ReaderWebRunInput,
  ReaderWebRunResult,
} from '../../../../.vowen/scripts/ai/bounded-reader/web/run.mts'

interface BoundedReaderMockState {
  clearReaderDigestsCalls: number
  clearReaderDigestsError?: unknown
  runBoundedReader?:
    | ((
        input: ReaderRunInput & {
          approve?: (exclusions: readonly ReaderExclusion[]) => Promise<boolean>
        },
      ) => Promise<ReaderRunResult>)
    | undefined
  runReaderWeb?:
    | ((input: ReaderWebRunInput) => Promise<ReaderWebRunResult>)
    | undefined
  readlineAnswers: string[]
  readlineError?: unknown
  readlineClosed: number
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: unknown
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.boundedReaderCliMocks')
const mockState: BoundedReaderMockState = {
  clearReaderDigestsCalls: 0,
  readlineAnswers: [],
  readlineClosed: 0,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLI_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/bounded-reader.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL) {
      const mapping: Record<string, string> = {
        'node:readline/promises': 'mock:bounded-reader-readline',
        '../process/is-main-module.mts': 'mock:bounded-reader-is-main',
        '../process/main/run.mts': 'mock:bounded-reader-run-main',
        './bounded-reader/cache.mts': 'mock:bounded-reader-cache',
        './bounded-reader/run.mts': 'mock:bounded-reader-run',
        './bounded-reader/web/run.mts': 'mock:bounded-reader-web-run',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:bounded-reader-readline') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.boundedReaderCliMocks')]
          export function createInterface() {
            return {
              async question() {
                if (state.readlineError !== undefined) {
                  throw state.readlineError
                }
                return state.readlineAnswers.shift() ?? ''
              },
              close() {
                state.readlineClosed += 1
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:bounded-reader-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:bounded-reader-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.boundedReaderCliMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:bounded-reader-cache') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.boundedReaderCliMocks')]
          export async function clearReaderDigests() {
            state.clearReaderDigestsCalls += 1
            if (state.clearReaderDigestsError !== undefined) {
              throw state.clearReaderDigestsError
            }
          }
        `,
      }
    }
    if (url === 'mock:bounded-reader-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.boundedReaderCliMocks')]
          export async function runBoundedReader(input) {
            if (state.runBoundedReader) {
              return state.runBoundedReader(input)
            }
            throw new Error('Unexpected unmocked runBoundedReader')
          }
        `,
      }
    }
    if (url === 'mock:bounded-reader-web-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.boundedReaderCliMocks')]
          export async function runReaderWeb(input) {
            if (state.runReaderWeb) {
              return state.runReaderWeb(input)
            }
            throw new Error('Unexpected unmocked runReaderWeb')
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, parseReaderArguments, promptReaderApproval, SCRIPT_META } =
  await import('../../../../.vowen/scripts/ai/bounded-reader.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): {
  stdout: string[]
  stderr: string[]
} {
  mockState.clearReaderDigestsCalls = 0
  mockState.clearReaderDigestsError = undefined
  mockState.runBoundedReader = undefined
  mockState.runReaderWeb = undefined
  mockState.readlineAnswers = []
  mockState.readlineError = undefined
  mockState.readlineClosed = 0

  const stdout: string[] = []
  const stderr: string[] = []
  const prevArgv = process.argv
  const prevStdinTTY = process.stdin.isTTY
  const prevStderrTTY = process.stderr.isTTY

  const outStub = mock.method(process.stdout, 'write', (chunk: string) => {
    stdout.push(String(chunk))
    return true
  })
  const errStub = mock.method(process.stderr, 'write', (chunk: string) => {
    stderr.push(String(chunk))
    return true
  })

  t.after(() => {
    outStub.mock.restore()
    errStub.mock.restore()
    process.argv = prevArgv
    Object.defineProperty(process.stdin, 'isTTY', {
      value: prevStdinTTY,
      configurable: true,
    })
    Object.defineProperty(process.stderr, 'isTTY', {
      value: prevStderrTTY,
      configurable: true,
    })
  })

  return { stdout, stderr }
}

test('entrypoint registers main and SCRIPT_META', async t => {
  const { stdout } = resetMocks(t)
  assert.equal(SCRIPT_META.json, 'native')
  assert.equal(mockState.runMainCalls.length, 1)

  process.argv = ['node', 'bounded-reader.mts', '--clear-cache']
  const exitCode = await mockState.runMainCalls[0]!.fn()
  assert.equal(exitCode, 0)
  assert.equal(mockState.clearReaderDigestsCalls, 1)
  assert.equal(stdout[0], '{"status":"cleared"}\n')
})

test('parseReaderArguments handles clear-cache, file inputs, web inputs, and validation errors', () => {
  assert.equal(parseReaderArguments(['--clear-cache']), 'clear-cache')
  assert.equal(parseReaderArguments(['--clear-cache', '--json']), 'clear-cache')

  assert.throws(() => parseReaderArguments(['--clear-cache', 'a.ts']), {
    code: 'READER_ARGUMENTS',
  })
  assert.throws(
    () => parseReaderArguments(['--clear-cache', '--provider', 'synthetic']),
    { code: 'READER_ARGUMENTS' },
  )

  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'openai',
        '--model',
        'gpt-4o',
        '--question',
        'q',
        'a.ts',
      ]),
    { code: 'READER_ARGUMENTS' },
  )
  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'fireworks-ai',
        '--model',
        '  ',
        '--question',
        'q',
        'a.ts',
      ]),
    { code: 'READER_ARGUMENTS' },
  )
  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'synthetic',
        '--model',
        'm',
        '--question',
        ' ',
        'a.ts',
      ]),
    { code: 'READER_ARGUMENTS' },
  )
  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'synthetic',
        '--model',
        'm',
        '--question',
        'q',
      ]),
    { code: 'READER_ARGUMENTS' },
  )

  // Web inputs
  assert.deepEqual(
    parseReaderArguments([
      '--provider',
      'fireworks-ai',
      '--model',
      'm',
      '--question',
      'q',
      '--url',
      'https://example.com',
      '--discover',
      '--inspect',
    ]),
    {
      urls: ['https://example.com'],
      discover: true,
      provider: 'fireworks-ai',
      model: 'm',
      question: 'q',
      inspect: true,
    },
  )
  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'fireworks-ai',
        '--model',
        'm',
        '--question',
        'q',
        '--url',
        'https://example.com',
        'file.ts',
      ]),
    { code: 'READER_ARGUMENTS' },
  )
  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'fireworks-ai',
        '--model',
        'm',
        '--question',
        'q',
        '--url',
        'https://example.com',
        '--repository',
        '/tmp/repo',
      ]),
    { code: 'READER_ARGUMENTS' },
  )
  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'fireworks-ai',
        '--model',
        'm',
        '--question',
        'q',
        '--url',
        'https://1.example.com',
        '--url',
        'https://2.example.com',
        '--url',
        'https://3.example.com',
        '--url',
        'https://4.example.com',
        '--url',
        'https://5.example.com',
      ]),
    { code: 'READER_ARGUMENTS' },
  )
  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'fireworks-ai',
        '--model',
        'm',
        '--question',
        'q',
        '--url',
        '   ',
      ]),
    { code: 'READER_ARGUMENTS' },
  )

  // --discover requires --url
  assert.throws(
    () =>
      parseReaderArguments([
        '--provider',
        'fireworks-ai',
        '--model',
        'm',
        '--question',
        'q',
        '--discover',
        'file.ts',
      ]),
    { code: 'READER_ARGUMENTS' },
  )

  // File inputs with default and explicit repository
  assert.deepEqual(
    parseReaderArguments([
      '--provider',
      'synthetic',
      '--model',
      'm',
      '--question',
      'q',
      'src/a.ts',
    ]),
    {
      repository: REPO_ROOT,
      paths: ['src/a.ts'],
      provider: 'synthetic',
      model: 'm',
      question: 'q',
      inspect: undefined,
    },
  )
  assert.deepEqual(
    parseReaderArguments([
      '--provider',
      'synthetic',
      '--model',
      'm',
      '--question',
      'q',
      '--repository',
      '/tmp/custom',
      '--inspect',
      'src/a.ts',
    ]),
    {
      repository: '/tmp/custom',
      paths: ['src/a.ts'],
      provider: 'synthetic',
      model: 'm',
      question: 'q',
      inspect: true,
    },
  )
})

test('promptReaderApproval handles non-TTY and interactive TTY approval/rejection/error', async t => {
  const { stderr } = resetMocks(t)
  const exclusions: ReaderExclusion[] = [
    {
      path: 'dist/a.js',
      reason: 'excluded directory',
      resolvedPath: '/repo/dist/a.js',
    },
  ]
  const meta = {
    provider: 'fireworks-ai' as const,
    model: 'm',
    question: 'q',
  }

  Object.defineProperty(process.stdin, 'isTTY', {
    value: false,
    configurable: true,
  })
  Object.defineProperty(process.stderr, 'isTTY', {
    value: true,
    configurable: true,
  })
  assert.equal(await promptReaderApproval(exclusions, meta), false)

  Object.defineProperty(process.stdin, 'isTTY', {
    value: true,
    configurable: true,
  })
  Object.defineProperty(process.stderr, 'isTTY', {
    value: false,
    configurable: true,
  })
  assert.equal(await promptReaderApproval(exclusions, meta), false)

  Object.defineProperty(process.stderr, 'isTTY', {
    value: true,
    configurable: true,
  })

  mockState.readlineAnswers = [' YES ']
  assert.equal(await promptReaderApproval(exclusions, meta), true)
  assert.equal(mockState.readlineClosed, 1)
  assert.ok(stderr.join('').includes('dist/a.js'))

  mockState.readlineAnswers = ['no']
  assert.equal(await promptReaderApproval(exclusions, meta), false)
  assert.equal(mockState.readlineClosed, 2)

  mockState.readlineError = new Error('aborted')
  await assert.rejects(() => promptReaderApproval(exclusions, meta), {
    message: 'aborted',
  })
  assert.equal(mockState.readlineClosed, 3)
})

test('main dispatches file, web, exit codes, and error formatting', async t => {
  const { stdout } = resetMocks(t)

  // File run: ready (0) and exercises approve forwarding
  process.argv = [
    'node',
    'bounded-reader.mts',
    '--provider',
    'fireworks-ai',
    '--model',
    'm',
    '--question',
    'q',
    'src/a.ts',
  ]
  let approveResult: boolean | undefined
  mockState.runBoundedReader = async input => {
    approveResult = await input.approve?.([])
    return {
      status: 'ready',
      cached: false,
      sources: [],
      exclusions: [],
      elapsedMs: 1,
    }
  }
  assert.equal(await main(), 0)
  assert.equal(approveResult, false)
  assert.equal(JSON.parse(stdout.at(-1)!).status, 'ready')

  // File run: needs-approval (2)
  mockState.runBoundedReader = async () => ({
    status: 'needs-approval',
    cached: false,
    sources: [],
    exclusions: [],
    elapsedMs: 1,
  })
  assert.equal(await main(), 2)

  // File run: cache-miss (3)
  mockState.runBoundedReader = async () => ({
    status: 'cache-miss',
    cached: false,
    sources: [],
    exclusions: [],
    elapsedMs: 1,
  })
  assert.equal(await main(), 3)

  // Web run: ready (0)
  process.argv = [
    'node',
    'bounded-reader.mts',
    '--provider',
    'synthetic',
    '--model',
    'm',
    '--question',
    'q',
    '--url',
    'https://example.com',
  ]
  mockState.runReaderWeb = async () => ({
    status: 'ready',
    sourceKind: 'web',
    cached: true,
    documents: [],
    limitations: [],
    cacheable: true,
    elapsedMs: 1,
  })
  assert.equal(await main(), 0)
  assert.equal(JSON.parse(stdout.at(-1)!).sourceKind, 'web')

  // Error with string code -> uses error.code
  process.argv = ['node', 'bounded-reader.mts', '--invalid-flag']
  assert.equal(await main(), 1)
  assert.equal(JSON.parse(stdout.at(-1)!).status, 'error')

  // Error with coded object
  process.argv = ['node', 'bounded-reader.mts', '--clear-cache']
  mockState.clearReaderDigestsError = Object.assign(new Error('boom'), {
    code: 'READER_CUSTOM',
  })
  assert.equal(await main(), 1)
  assert.deepEqual(JSON.parse(stdout.at(-1)!), {
    status: 'error',
    code: 'READER_CUSTOM',
  })

  // Non-object thrown -> fallback READER_FAILED
  mockState.clearReaderDigestsError = 'plain-string-error'
  assert.equal(await main(), 1)
  assert.deepEqual(JSON.parse(stdout.at(-1)!), {
    status: 'error',
    code: 'READER_FAILED',
  })
})
