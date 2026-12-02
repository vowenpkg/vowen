import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { beforeEach, describe, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  READER_MAX_DIGEST_BYTES,
  READER_MAX_INPUT_BYTES,
  READER_PROMPT_VERSION,
} from '../../../../../.vowen/scripts/ai/bounded-reader/types.mts'
import type { ReaderSource } from '../../../../../.vowen/scripts/ai/bounded-reader/types.mts'
import { PROVIDER_APIS } from '../../../../../.vowen/scripts/ai/provider/apis.mts'
import type { CredentialName } from '../../../../../.vowen/scripts/ai/provider/credentials.mts'

interface WorkerMockState {
  credentialCalls: CredentialName[]
  credentialValue: string | undefined
}

const MOCK_STATE_KEY = Symbol.for('vowen.bounded-reader.worker.test.mocks')
const mockState: WorkerMockState = {
  credentialCalls: [],
  credentialValue: 'mock-default-credential',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_STATE_KEY] = mockState

const PROVIDER_CREDENTIALS_MOCK =
  'vowen-mock://bounded-reader-worker/provider-credentials.mts'

const REAL_PROVIDER_CREDENTIALS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/ai/provider/credentials.mts'),
).href

registerHooks({
  load(url, context, nextLoad) {
    if (url === PROVIDER_CREDENTIALS_MOCK) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as real from ${JSON.stringify(REAL_PROVIDER_CREDENTIALS_URL)}
const state = globalThis[Symbol.for('vowen.bounded-reader.worker.test.mocks')]
export const { CLAUDE_KEYCHAIN_ACCOUNT, CLAUDE_KEYCHAIN_SERVICE, CREDENTIAL_SLOTS, isUnderTest, readKeychainCredential, readNpmRegistryToken, storeCredentialCommand } = real
export async function readCredential(name) {
  state.credentialCalls.push(name)
  return state.credentialValue
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../provider/credentials.mts' &&
      context.parentURL?.endsWith('/bounded-reader/worker.mts')
    ) {
      return { shortCircuit: true, url: PROVIDER_CREDENTIALS_MOCK }
    }
    return nextResolve(specifier, context)
  },
})

const {
  parseReaderCompletion,
  readerNativeModel,
  readerWorkerBody,
  requestReaderHttp,
  runReaderWorker,
} = await import('../../../../../.vowen/scripts/ai/bounded-reader/worker.mts')

const SAMPLE_SOURCES: readonly ReaderSource[] = [
  {
    content: 'line one\nline two\nline three',
    path: 'src/example.ts',
    sha256: 'abc123',
  },
]

const VALID_DIGEST = {
  citations: [{ endLine: 2, path: 'src/example.ts', startLine: 1 }],
  limitations: ['only sample source checked'],
  summary: 'Example summary grounded in source lines.',
}

function makeStream(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
      }
      controller.close()
    },
  })
}

function assertReaderError(
  error: unknown,
  expectedCode: string,
  expectedDetail?: string,
): boolean {
  assert.ok(error instanceof Error)
  assert.equal((error as Error & { code?: unknown }).code, expectedCode)
  if (expectedDetail !== undefined) {
    assert.ok(
      error.message.includes(expectedDetail),
      `Expected "${error.message}" to include "${expectedDetail}"`,
    )
  }
  return true
}

beforeEach(() => {
  mockState.credentialCalls = []
  mockState.credentialValue = 'mock-default-credential'
})

describe('requestReaderHttp', () => {
  test('streams response chunks, applies manual redirect and timeout signal', async t => {
    let seenUrl: string | URL | Request | undefined
    let seenInit: RequestInit | undefined
    t.mock.method(
      globalThis,
      'fetch',
      async (url: string | URL | Request, init?: RequestInit) => {
        seenUrl = url
        seenInit = init
        return {
          body: makeStream([
            new TextEncoder().encode('{"ok":'),
            new TextEncoder().encode('true}'),
          ]),
          ok: true,
          status: 200,
        } as unknown as Response
      },
    )

    const result = await requestReaderHttp('https://example.test/v1/chat', {
      body: '{"hello":"world"}',
      followRedirects: false,
      headers: { authorization: 'Bearer test' },
      maxResponseSize: 1024,
      method: 'POST',
      timeout: 5000,
    })

    assert.equal(seenUrl, 'https://example.test/v1/chat')
    assert.equal(seenInit?.method, 'POST')
    assert.equal(seenInit?.body, '{"hello":"world"}')
    assert.deepEqual(seenInit?.headers, { authorization: 'Bearer test' })
    assert.equal(seenInit?.redirect, 'manual')
    assert.ok(seenInit?.signal instanceof AbortSignal)
    assert.deepEqual(result, {
      body: Buffer.from('{"ok":true}'),
      ok: true,
      status: 200,
    })
  })

  test('handles null response body and default redirect/timeout/maxResponseSize', async t => {
    let seenInit: RequestInit | undefined
    t.mock.method(
      globalThis,
      'fetch',
      async (_url: string | URL | Request, init?: RequestInit) => {
        seenInit = init
        return {
          body: null,
          ok: false,
          status: 204,
        } as unknown as Response
      },
    )

    const result = await requestReaderHttp('https://example.test/empty', {
      method: 'GET',
    })

    assert.equal(seenInit?.redirect, 'follow')
    assert.equal(seenInit?.signal, undefined)
    assert.deepEqual(result, {
      body: Buffer.alloc(0),
      ok: false,
      status: 204,
    })
  })

  test('cancels stream and throws RangeError when response exceeds maxResponseSize', async t => {
    let cancelled = false
    let lockReleased = false
    let readCount = 0
    const fakeBody = {
      getReader() {
        return {
          async cancel() {
            cancelled = true
          },
          async read() {
            readCount += 1
            if (readCount === 1) {
              return { done: false, value: new Uint8Array(6) }
            }
            return { done: true, value: undefined }
          },
          releaseLock() {
            lockReleased = true
          },
        }
      },
    }
    t.mock.method(
      globalThis,
      'fetch',
      async () =>
        ({
          body: fakeBody,
          ok: true,
          status: 200,
        }) as unknown as Response,
    )

    await assert.rejects(
      () =>
        requestReaderHttp('https://example.test/big', {
          maxResponseSize: 5,
        }),
      (err: unknown) =>
        err instanceof RangeError &&
        err.message === 'Reader response exceeds its byte limit',
    )
    assert.equal(cancelled, true)
    assert.equal(lockReleased, true)
  })
})

describe('readerNativeModel', () => {
  test('strips opencodePrefix when present and passes bare model IDs through', () => {
    assert.equal(
      readerNativeModel({
        model: 'fireworks-ai/accounts/fireworks/models/llama-v3p3-70b-instruct',
        provider: 'fireworks-ai',
      }),
      'accounts/fireworks/models/llama-v3p3-70b-instruct',
    )
    assert.equal(
      readerNativeModel({
        model: 'hf:meta-llama/Llama-3.3-70B-Instruct',
        provider: 'synthetic',
      }),
      'hf:meta-llama/Llama-3.3-70B-Instruct',
    )
  })

  test('rejects unsupported providers, invalid model identities, and privacy-rejected models', () => {
    assert.throws(
      () =>
        readerNativeModel({
          model: 'gpt-4o',
          provider: 'openai' as 'synthetic',
        }),
      err => assertReaderError(err, 'READER_PROVIDER'),
    )

    for (const badModel of [
      '   ',
      'fireworks-ai/',
      ' llama',
      'llama ',
      'm'.repeat(257),
      'llama\u0007',
    ]) {
      assert.throws(
        () =>
          readerNativeModel({
            model: badModel,
            provider: 'fireworks-ai',
          }),
        err => assertReaderError(err, 'READER_MODEL'),
      )
    }

    for (const rejectedModel of [
      'deepseek-v4-flash-free',
      'moonshot/kimi-k2',
    ]) {
      assert.throws(
        () =>
          readerNativeModel({
            model: rejectedModel,
            provider: 'synthetic',
          }),
        err => assertReaderError(err, 'READER_POLICY'),
      )
    }
  })
})

describe('readerWorkerBody', () => {
  test('builds OpenAI-compatible chat completion request body with default and custom limits', () => {
    const rawDefault = readerWorkerBody({
      model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
      provider: 'fireworks-ai',
      question: 'What does line 1 say?',
      sources: SAMPLE_SOURCES,
    })
    const parsedDefault = JSON.parse(rawDefault) as {
      max_tokens: number
      messages: Array<{ content: string; role: string }>
      model: string
      stream: boolean
    }
    assert.equal(
      parsedDefault.model,
      'accounts/fireworks/models/llama-v3p3-70b-instruct',
    )
    assert.equal(parsedDefault.max_tokens, 4096)
    assert.equal(parsedDefault.stream, false)
    assert.equal(parsedDefault.messages.length, 2)
    assert.equal(parsedDefault.messages[0]?.role, 'system')
    assert.ok(
      parsedDefault.messages[0]?.content.includes(
        `Reader contract ${READER_PROMPT_VERSION}.`,
      ),
    )
    assert.ok(
      parsedDefault.messages[0]?.content.includes(
        `at most ${READER_MAX_DIGEST_BYTES} UTF-8 bytes`,
      ),
    )
    assert.equal(parsedDefault.messages[1]?.role, 'user')
    assert.deepEqual(JSON.parse(parsedDefault.messages[1]?.content ?? ''), {
      question: 'What does line 1 say?',
      sources: SAMPLE_SOURCES,
    })

    const rawCustom = readerWorkerBody({
      maxDigestBytes: 512,
      model: 'hf:meta-llama/Llama-3.3-70B-Instruct',
      provider: 'synthetic',
      question: 'Summarize.',
      sources: SAMPLE_SOURCES,
    })
    const parsedCustom = JSON.parse(rawCustom) as {
      messages: Array<{ content: string }>
    }
    assert.ok(
      parsedCustom.messages[0]?.content.includes('at most 512 UTF-8 bytes'),
    )
  })

  test('validates maxDigestBytes, question, sources, and serialized input byte limit', () => {
    for (const maxDigestBytes of [
      255,
      READER_MAX_DIGEST_BYTES + 1,
      512.5,
      Number.NaN,
    ]) {
      assert.throws(
        () =>
          readerWorkerBody({
            maxDigestBytes,
            model: 'llama-3.3-70b',
            provider: 'fireworks-ai',
            question: 'Question?',
            sources: SAMPLE_SOURCES,
          }),
        err => assertReaderError(err, 'READER_LIMIT', 'digest byte limit'),
      )
    }

    assert.throws(
      () =>
        readerWorkerBody({
          model: 'llama-3.3-70b',
          provider: 'fireworks-ai',
          question: '   ',
          sources: SAMPLE_SOURCES,
        }),
      err => assertReaderError(err, 'READER_INPUT'),
    )

    assert.throws(
      () =>
        readerWorkerBody({
          model: 'llama-3.3-70b',
          provider: 'fireworks-ai',
          question: 'q'.repeat(8193),
          sources: SAMPLE_SOURCES,
        }),
      err => assertReaderError(err, 'READER_INPUT'),
    )

    assert.throws(
      () =>
        readerWorkerBody({
          model: 'llama-3.3-70b',
          provider: 'fireworks-ai',
          question: 'Valid question',
          sources: [],
        }),
      err => assertReaderError(err, 'READER_INPUT'),
    )

    assert.throws(
      () =>
        readerWorkerBody({
          model: 'llama-3.3-70b',
          provider: 'fireworks-ai',
          question: 'Valid question',
          sources: [
            {
              content: 'x'.repeat(READER_MAX_INPUT_BYTES),
              path: 'big.txt',
              sha256: 'deadbeef',
            },
          ],
        }),
      err => assertReaderError(err, 'READER_LIMIT', 'input limit'),
    )
  })
})

describe('parseReaderCompletion', () => {
  const baseInput = {
    model: 'fireworks-ai/accounts/fireworks/models/llama-v3p3-70b-instruct',
    provider: 'fireworks-ai' as const,
    question: 'What is in example.ts?',
    sources: SAMPLE_SOURCES,
  }

  test('parses valid completion with and without usage and custom maxDigestBytes', () => {
    const withUsage = parseReaderCompletion(
      {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify(VALID_DIGEST),
              role: 'assistant',
            },
          },
        ],
        model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
        usage: {
          completion_tokens: 45,
          prompt_tokens: 120,
        },
      },
      { ...baseInput, maxDigestBytes: 1024 },
    )
    assert.deepEqual(withUsage, {
      digest: VALID_DIGEST,
      model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
      usage: {
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        inputTokens: 120,
        outputTokens: 45,
      },
    })

    const withoutUsage = parseReaderCompletion(
      {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify(VALID_DIGEST),
              role: 'assistant',
            },
          },
        ],
        model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
      },
      baseInput,
    )
    assert.deepEqual(withoutUsage, {
      digest: VALID_DIGEST,
      model: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
      usage: undefined,
    })
  })

  test('rejects model mismatch, invalid choices/messages, and non-JSON digest content', () => {
    for (const badPayload of [
      null,
      [],
      'not-an-object',
      { choices: [], model: 'wrong-model' },
    ]) {
      assert.throws(
        () => parseReaderCompletion(badPayload, baseInput),
        err => assertReaderError(err, 'READER_MODEL_MISMATCH'),
      )
    }

    const strippedModel = 'accounts/fireworks/models/llama-v3p3-70b-instruct'
    const badChoices: unknown[] = [
      'not-array',
      [],
      [{}, {}],
      [null],
      [
        {
          finish_reason: 'length',
          message: { content: '{}', role: 'assistant' },
        },
      ],
      [{ finish_reason: 'stop', message: null }],
      [{ finish_reason: 'stop', message: { content: '{}', role: 'user' } }],
      [
        {
          finish_reason: 'stop',
          message: { content: '{}', role: 'assistant', tool_calls: [] },
        },
      ],
      [
        {
          finish_reason: 'stop',
          message: { content: '{}', function_call: {}, role: 'assistant' },
        },
      ],
      [
        {
          finish_reason: 'stop',
          message: { content: '{}', refusal: 'no', role: 'assistant' },
        },
      ],
      [{ finish_reason: 'stop', message: { content: 123, role: 'assistant' } }],
    ]
    for (const choices of badChoices) {
      assert.throws(
        () =>
          parseReaderCompletion({ choices, model: strippedModel }, baseInput),
        err => assertReaderError(err, 'READER_COMPLETION'),
      )
    }

    assert.throws(
      () =>
        parseReaderCompletion(
          {
            choices: [
              {
                finish_reason: 'stop',
                message: { content: '{not json', role: 'assistant' },
              },
            ],
            model: strippedModel,
          },
          baseInput,
        ),
      err => assertReaderError(err, 'READER_DIGEST'),
    )
  })
})

describe('runReaderWorker', () => {
  const input = {
    model: 'hf:meta-llama/Llama-3.3-70B-Instruct',
    provider: 'synthetic' as const,
    question: 'Summarize example.ts',
    sources: SAMPLE_SOURCES,
  }

  test('executes full flow using injected credential, beforeSend, and request', async () => {
    const order: string[] = []
    let capturedUrl: string | undefined
    let capturedOptions: Record<string, unknown> | undefined

    const result = await runReaderWorker(input, {
      async beforeSend() {
        order.push('beforeSend')
      },
      async credential(name) {
        order.push(`credential:${name}`)
        return 'secret-token'
      },
      async request(url, options) {
        order.push('request')
        capturedUrl = url
        capturedOptions = options as Record<string, unknown>
        return {
          body: Buffer.from(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify(VALID_DIGEST),
                    role: 'assistant',
                  },
                },
              ],
              model: input.model,
              usage: { input_tokens: 10, output_tokens: 5 },
            }),
          ),
          ok: true,
          status: 200,
        }
      },
    })

    assert.deepEqual(order, [
      `credential:${PROVIDER_APIS.synthetic!.credential}`,
      'beforeSend',
      'request',
    ])
    assert.equal(
      capturedUrl,
      `${PROVIDER_APIS.synthetic!.baseUrl}/chat/completions`,
    )
    assert.equal(capturedOptions?.['method'], 'POST')
    assert.equal(capturedOptions?.['followRedirects'], false)
    assert.equal(capturedOptions?.['maxResponseSize'], 65_536)
    assert.equal(capturedOptions?.['retries'], 0)
    assert.equal(capturedOptions?.['timeout'], 30_000)
    assert.deepEqual(capturedOptions?.['headers'], {
      accept: 'application/json',
      authorization: 'Bearer secret-token',
      'content-type': 'application/json',
    })
    assert.deepEqual(result, {
      digest: VALID_DIGEST,
      model: input.model,
      usage: {
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        inputTokens: 10,
        outputTokens: 5,
      },
    })
  })

  test('falls back to default readCredential and requestReaderHttp when options are omitted', async t => {
    mockState.credentialValue = 'hooked-synthetic-key'
    const fetchMock = mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify(VALID_DIGEST),
                  role: 'assistant',
                },
              },
            ],
            model: input.model,
          }),
          { status: 200 },
        ),
    )
    t.after(() => fetchMock.mock.restore())

    const result = await runReaderWorker(input)
    assert.deepEqual(mockState.credentialCalls, ['syntheticApiKey'])
    assert.equal(fetchMock.mock.callCount(), 1)
    assert.deepEqual(result.digest, VALID_DIGEST)
  })

  test('throws mapped reader errors for missing credential, transport failure, HTTP error, size limit, and non-JSON body', async () => {
    await assert.rejects(
      () =>
        runReaderWorker(input, {
          async credential() {
            return undefined
          },
        }),
      err => assertReaderError(err, 'READER_CREDENTIAL'),
    )

    await assert.rejects(
      () =>
        runReaderWorker(input, {
          async credential() {
            return 'tok'
          },
          async request() {
            throw new Error('socket hang up')
          },
        }),
      err => assertReaderError(err, 'READER_TRANSPORT'),
    )

    await assert.rejects(
      () =>
        runReaderWorker(input, {
          async credential() {
            return 'tok'
          },
          async request() {
            return { body: Buffer.from('rate limited'), ok: false, status: 429 }
          },
        }),
      err => assertReaderError(err, 'READER_HTTP', 'HTTP 429'),
    )

    await assert.rejects(
      () =>
        runReaderWorker(input, {
          async credential() {
            return 'tok'
          },
          async request() {
            return {
              body: Buffer.alloc(65_537, 0x61),
              ok: true,
              status: 200,
            }
          },
        }),
      err => assertReaderError(err, 'READER_LIMIT', 'native response exceeds'),
    )

    await assert.rejects(
      () =>
        runReaderWorker(input, {
          async credential() {
            return 'tok'
          },
          async request() {
            return {
              body: Buffer.from('not-json'),
              ok: true,
              status: 200,
            }
          },
        }),
      err =>
        assertReaderError(
          err,
          'READER_COMPLETION',
          'native response is not JSON',
        ),
    )
  })
})
