import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { writeReaderDigest } from '../../../../../.vowen/scripts/ai/bounded-reader/cache.mts'
import {
  READER_MAX_DIGEST_BYTES,
  type ReaderDigest,
  type ReaderIdentity,
} from '../../../../../.vowen/scripts/ai/bounded-reader/types.mts'
import type {
  ReaderWorkerInput,
  ReaderWorkerResult,
} from '../../../../../.vowen/scripts/ai/bounded-reader/worker.mts'
import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'

interface RunMockState {
  defaultWorker?:
    | ((
        input: ReaderWorkerInput,
        options?: { beforeSend?: () => Promise<void> },
      ) => Promise<ReaderWorkerResult>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.boundedReaderRunMocks')
const mockState: RunMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/bounded-reader/run.mts'),
).href
const WORKER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/bounded-reader/worker.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL && specifier === './worker.mts') {
      return { shortCircuit: true, url: 'mock:bounded-reader-run-worker' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:bounded-reader-run-worker') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { readerNativeModel } from ${JSON.stringify(WORKER_URL)}
          const state = globalThis[Symbol.for('vowen.test.boundedReaderRunMocks')]
          export async function runReaderWorker(input, options) {
            if (state.defaultWorker) {
              return state.defaultWorker(input, options)
            }
            throw new Error('Unexpected unmocked runReaderWorker')
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { runBoundedReader } =
  await import('../../../../../.vowen/scripts/ai/bounded-reader/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const MODEL = 'accounts/fireworks/models/deepseek-v3'

function setupWorkspace(t: test.TestContext): {
  repo: string
  vowenDir: string
  ledgerDir: string
  filePath: string
} {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-reader-run-'))
  const repo = path.join(root, 'repo')
  const vowenDir = path.join(root, 'vowen')
  const ledgerDir = path.join(root, 'ledger')
  mkdirSync(path.join(repo, 'src'), { recursive: true })
  mkdirSync(vowenDir, { recursive: true })
  mkdirSync(ledgerDir, { recursive: true })

  const gitInit = spawnSync('git', ['init'], { cwd: repo, encoding: 'utf8' })
  assert.equal(gitInit.status, 0, gitInit.stderr)

  const filePath = path.join(repo, 'src', 'sample.ts')
  writeFileSync(filePath, 'export const a = 1\nexport const b = 2\n', 'utf8')

  const prevLedger = process.env['AI_BALANCER_LEDGER_DIR']
  process.env['AI_BALANCER_LEDGER_DIR'] = ledgerDir
  setPath('socket-tool-cache-dir', vowenDir)

  t.after(() => {
    mockState.defaultWorker = undefined
    clearPath('socket-tool-cache-dir')
    if (prevLedger === undefined) {
      delete process.env['AI_BALANCER_LEDGER_DIR']
    } else {
      process.env['AI_BALANCER_LEDGER_DIR'] = prevLedger
    }
    rmSync(root, { recursive: true, force: true })
  })

  return { repo, vowenDir, ledgerDir, filePath }
}

function validDigest(filePath = 'src/sample.ts'): ReaderDigest {
  return {
    summary: 'Exports a and b.',
    citations: [{ path: filePath, startLine: 1, endLine: 2 }],
    limitations: [],
  }
}

test('runBoundedReader rejects empty or oversized questions', async t => {
  const { repo } = setupWorkspace(t)
  await assert.rejects(
    () =>
      runBoundedReader({
        repository: repo,
        paths: ['src/sample.ts'],
        provider: 'fireworks-ai',
        model: MODEL,
        question: '   ',
      }),
    { code: 'READER_INPUT' },
  )
  await assert.rejects(
    () =>
      runBoundedReader({
        repository: repo,
        paths: ['src/sample.ts'],
        provider: 'fireworks-ai',
        model: MODEL,
        question: 'x'.repeat(8193),
      }),
    { code: 'READER_INPUT' },
  )
})

test('runBoundedReader handles exclusions with and without approval', async t => {
  const { repo } = setupWorkspace(t)
  mkdirSync(path.join(repo, 'dist'), { recursive: true })
  writeFileSync(
    path.join(repo, 'dist', 'bundle.js'),
    'console.log(1)\n',
    'utf8',
  )

  const unapproved = await runBoundedReader({
    repository: repo,
    paths: ['dist/bundle.js'],
    provider: 'fireworks-ai',
    model: MODEL,
    question: 'What is in bundle?',
  })
  assert.equal(unapproved.status, 'needs-approval')
  assert.equal(unapproved.cached, false)
  assert.equal(unapproved.exclusions.length, 1)

  const rejected = await runBoundedReader({
    repository: repo,
    paths: ['dist/bundle.js'],
    provider: 'fireworks-ai',
    model: MODEL,
    question: 'What is in bundle?',
    approve: async () => false,
  })
  assert.equal(rejected.status, 'needs-approval')
  assert.equal(rejected.exclusions.length, 1)

  const approved = await runBoundedReader(
    {
      repository: repo,
      paths: ['dist/bundle.js'],
      provider: 'fireworks-ai',
      model: MODEL,
      question: 'What is in bundle?',
      approve: async () => true,
    },
    {
      worker: async input => ({
        digest: validDigest('dist/bundle.js'),
        model: input.model,
        usage: undefined,
      }),
    },
  )
  assert.equal(approved.status, 'ready')
  assert.equal(approved.cached, false)
  assert.equal(approved.exclusions.length, 0)
})

test('runBoundedReader runs worker, records usage, caches digest, and supports inspect', async t => {
  const { repo, ledgerDir } = setupWorkspace(t)
  const recorded: unknown[] = []
  let workerCalls = 0
  let beforeSendRan = false

  const miss = await runBoundedReader({
    repository: repo,
    paths: ['src/sample.ts'],
    provider: 'fireworks-ai',
    model: MODEL,
    question: 'What is exported?',
    inspect: true,
  })
  assert.equal(miss.status, 'cache-miss')
  assert.equal(miss.cached, false)
  assert.equal(miss.digest, undefined)

  // Exercise default worker and default recordUsage
  mockState.defaultWorker = async (input, opts) => {
    workerCalls += 1
    await opts?.beforeSend?.()
    beforeSendRan = true
    return {
      digest: validDigest(),
      model: input.model,
      usage: {
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        inputTokens: 12,
        outputTokens: 6,
      },
    }
  }

  const fresh = await runBoundedReader({
    repository: repo,
    paths: ['src/sample.ts'],
    provider: 'fireworks-ai',
    model: MODEL,
    question: 'What is exported?',
  })
  assert.equal(workerCalls, 1)
  assert.equal(beforeSendRan, true)
  assert.equal(fresh.status, 'ready')
  assert.equal(fresh.cached, false)
  assert.deepEqual(fresh.digest, validDigest())
  assert.equal(readdirSync(ledgerDir).length, 1)

  // Second run hits cache without calling worker
  const cachedHit = await runBoundedReader({
    repository: repo,
    paths: ['src/sample.ts'],
    provider: 'fireworks-ai',
    model: MODEL,
    question: 'What is exported?',
  })
  assert.equal(workerCalls, 1)
  assert.equal(cachedHit.status, 'ready')
  assert.equal(cachedHit.cached, true)
  assert.deepEqual(cachedHit.digest, validDigest())

  // Custom worker + custom record callback
  const custom = await runBoundedReader(
    {
      repository: repo,
      paths: ['src/sample.ts'],
      provider: 'fireworks-ai',
      model: MODEL,
      question: 'Another question?',
    },
    {
      worker: async input => ({
        digest: validDigest(),
        model: input.model,
        usage: {
          cacheReadTokens: 1,
          cacheWriteTokens: 2,
          inputTokens: 3,
          outputTokens: 4,
        },
      }),
      record: entry => {
        recorded.push(entry)
        return true
      },
    },
  )
  assert.equal(custom.status, 'ready')
  assert.equal(recorded.length, 1)
})

test('runBoundedReader ignores cached digest that fails source line validation', async t => {
  const { repo } = setupWorkspace(t)
  let workerCalled = false

  // Populate sources via an initial inspect miss or direct select to get exact sha256/repo
  const initial = await runBoundedReader(
    {
      repository: repo,
      paths: ['src/sample.ts'],
      provider: 'fireworks-ai',
      model: MODEL,
      question: 'Line validation check',
    },
    {
      worker: async input => ({
        digest: validDigest(),
        model: input.model,
        usage: undefined,
      }),
    },
  )

  const identity: ReaderIdentity = {
    repository: await import('node:fs/promises').then(fs => fs.realpath(repo)),
    question: 'Line validation check',
    provider: 'fireworks-ai',
    model: MODEL,
    sources: initial.sources,
    maxDigestBytes: READER_MAX_DIGEST_BYTES,
  }
  // Overwrite cache with a citation whose endLine exceeds file line count (2)
  assert.equal(
    await writeReaderDigest(identity, {
      summary: 'Stale line ref',
      citations: [{ path: 'src/sample.ts', startLine: 1, endLine: 999 }],
      limitations: [],
    }),
    true,
  )

  const result = await runBoundedReader(
    {
      repository: repo,
      paths: ['src/sample.ts'],
      provider: 'fireworks-ai',
      model: MODEL,
      question: 'Line validation check',
    },
    {
      worker: async input => {
        workerCalled = true
        return {
          digest: validDigest(),
          model: input.model,
          usage: undefined,
        }
      },
    },
  )
  assert.equal(workerCalled, true)
  assert.equal(result.cached, false)
  assert.equal(result.status, 'ready')
})

test('runBoundedReader rejects worker model mismatch and stale source edits', async t => {
  const { repo, filePath } = setupWorkspace(t)

  await assert.rejects(
    () =>
      runBoundedReader(
        {
          repository: repo,
          paths: ['src/sample.ts'],
          provider: 'fireworks-ai',
          model: MODEL,
          question: 'Mismatch test',
        },
        {
          worker: async () => ({
            digest: validDigest(),
            model: 'wrong-model',
            usage: undefined,
          }),
        },
      ),
    { code: 'READER_MODEL_MISMATCH' },
  )

  await assert.rejects(
    () =>
      runBoundedReader(
        {
          repository: repo,
          paths: ['src/sample.ts'],
          provider: 'fireworks-ai',
          model: MODEL,
          question: 'Stale test',
        },
        {
          worker: async input => {
            writeFileSync(filePath, 'export const a = 999\n', 'utf8')
            return {
              digest: validDigest(),
              model: input.model,
              usage: undefined,
            }
          },
        },
      ),
    { code: 'READER_STALE' },
  )
})
