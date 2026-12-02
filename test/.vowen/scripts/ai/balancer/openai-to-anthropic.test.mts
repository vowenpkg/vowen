import assert from 'node:assert/strict'
import { finished } from 'node:stream/promises'
import test from 'node:test'

import {
  createOpenAISseParser,
  createOpenAISseTranslator,
  isOpenAICompletion,
  looksLikeContextLimitError,
  OpenAICompletionSchema,
  OpenAIMessageSchema,
  openAIErrorToAnthropic,
  openAIToAnthropicMessage,
  OpenAIToolCallSchema,
  OpenAIUsageSchema,
} from '../../../../../.vowen/scripts/ai/balancer/openai-to-anthropic.mts'

interface SseEvent {
  data: Record<string, unknown>
  event: string
}

function parseSseFrames(frames: readonly string[]): SseEvent[] {
  return frames.map(frame => {
    const lines = frame.trim().split('\n')
    const event = lines[0]?.replace(/^event:\s*/, '') ?? ''
    const data = JSON.parse(
      lines[1]?.replace(/^data:\s*/, '') ?? '{}',
    ) as Record<string, unknown>
    return { data, event }
  })
}

test('exported TypeBox schemas are defined', () => {
  assert.equal(OpenAIToolCallSchema.type, 'object')
  assert.equal(OpenAIMessageSchema.type, 'object')
  assert.equal(OpenAIUsageSchema.type, 'object')
  assert.equal(OpenAICompletionSchema.type, 'object')
})

test('isOpenAICompletion detects chat.completion shape', () => {
  assert.equal(isOpenAICompletion(null), false)
  assert.equal(isOpenAICompletion('chat.completion'), false)
  assert.equal(isOpenAICompletion({ choices: [], object: 'message' }), false)
  assert.equal(
    isOpenAICompletion({ choices: 'bad', object: 'chat.completion' }),
    false,
  )
  assert.equal(
    isOpenAICompletion({ choices: [], object: 'chat.completion' }),
    true,
  )
})

test('openAIToAnthropicMessage converts text, tool calls, usage, and finish reasons', () => {
  assert.equal(
    openAIToAnthropicMessage({ object: 'message' }, 'claude-sonnet-5'),
    undefined,
  )

  const converted = openAIToAnthropicMessage(
    {
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: 'Running tools',
            reasoning: 'dropped',
            reasoning_content: 'also dropped',
            tool_calls: [
              {
                function: { arguments: '{"path":"a.ts"}', name: 'read_file' },
                id: 'call_ok-1',
              },
              {
                function: { arguments: '{bad-json', name: 'bad_args' },
                id: 'call.bad:id/2',
              },
              {
                function: { name: 'no_args' },
                id: 'call_no_args',
              },
              {
                function: { arguments: '{}' },
                id: 'missing_name',
              },
              {
                function: { arguments: '{}', name: 'missing_id' },
              },
            ],
          },
        },
      ],
      id: 'chatcmpl-123',
      object: 'chat.completion',
      usage: {
        completion_tokens: 15,
        prompt_tokens: 100,
        prompt_tokens_details: { cached_tokens: 40 },
      },
    },
    'claude-sonnet-5',
  )

  assert.deepEqual(converted, {
    content: [
      { text: 'Running tools', type: 'text' },
      {
        id: 'call_ok-1',
        input: { path: 'a.ts' },
        name: 'read_file',
        type: 'tool_use',
      },
      { id: 'call_bad_id_2', input: {}, name: 'bad_args', type: 'tool_use' },
      { id: 'call_no_args', input: {}, name: 'no_args', type: 'tool_use' },
    ],
    id: 'chatcmpl-123',
    model: 'claude-sonnet-5',
    role: 'assistant',
    stop_reason: 'tool_use',
    type: 'message',
    usage: {
      cache_read_input_tokens: 40,
      input_tokens: 60,
      output_tokens: 15,
    },
  })

  const minimal = openAIToAnthropicMessage(
    {
      choices: [],
      object: 'chat.completion',
      usage: {
        completion_tokens: 2,
        prompt_tokens_details: { cached_tokens: 10 },
      },
    },
    'claude-haiku-4-5',
  )
  assert.deepEqual(minimal, {
    content: [],
    id: 'msg_offload',
    model: 'claude-haiku-4-5',
    role: 'assistant',
    stop_reason: 'end_turn',
    type: 'message',
    usage: {
      cache_read_input_tokens: 10,
      input_tokens: 0,
      output_tokens: 2,
    },
  })

  const finishCases: Array<[string, string]> = [
    ['stop', 'end_turn'],
    ['length', 'max_tokens'],
    ['content_filter', 'refusal'],
    ['custom_reason', 'end_turn'],
  ]
  for (const [openAiReason, anthropicReason] of finishCases) {
    const res = openAIToAnthropicMessage(
      {
        choices: [{ finish_reason: openAiReason, message: { content: '' } }],
        object: 'chat.completion',
      },
      'claude-opus-5',
    )
    assert.equal(res?.['stop_reason'], anthropicReason)
  }
})

test('looksLikeContextLimitError matches known provider phrasings', () => {
  assert.equal(looksLikeContextLimitError('Prompt is too long for model'), true)
  assert.equal(looksLikeContextLimitError('exceeded context length'), true)
  assert.equal(looksLikeContextLimitError('context_length_exceeded'), true)
  assert.equal(looksLikeContextLimitError('Context Limit reached'), true)
  assert.equal(looksLikeContextLimitError('Maximum context window'), true)
  assert.equal(looksLikeContextLimitError('Token limit exceeded'), true)
  assert.equal(looksLikeContextLimitError('rate limit exceeded'), false)
})

test('openAIErrorToAnthropic translates OpenAI errors and ignores non-OpenAI bodies', () => {
  assert.equal(openAIErrorToAnthropic(null), undefined)
  assert.equal(openAIErrorToAnthropic('boom'), undefined)
  assert.equal(openAIErrorToAnthropic({ error: null }), undefined)
  assert.equal(openAIErrorToAnthropic({ error: { message: 123 } }), undefined)

  assert.deepEqual(
    openAIErrorToAnthropic({
      error: { code: 'context_length_exceeded', message: 'too many tokens' },
    }),
    {
      error: {
        message: 'prompt is too long: context limit exceeded',
        type: 'invalid_request_error',
      },
      type: 'error',
    },
  )

  assert.deepEqual(
    openAIErrorToAnthropic({
      error: { message: 'Maximum context reached' },
    }),
    {
      error: {
        message: 'prompt is too long: context limit exceeded',
        type: 'invalid_request_error',
      },
      type: 'error',
    },
  )

  const mappedTypes: Array<[Record<string, unknown>, string]> = [
    [{ code: 'model_not_found', message: 'no model' }, 'not_found_error'],
    [{ code: 'rate_limit_reached', message: 'slow down' }, 'rate_limit_error'],
    [
      { type: 'insufficient_quota', message: 'out of quota' },
      'rate_limit_error',
    ],
    [{ code: 'invalid_api_key', message: 'bad key' }, 'authentication_error'],
    [{ type: 'auth_failed', message: 'bad auth' }, 'authentication_error'],
    [{ code: 'permission_denied', message: 'denied' }, 'authentication_error'],
    [{ code: 'invalid_request', message: 'bad req' }, 'invalid_request_error'],
    [
      { type: 'bad_request_error', message: 'bad req' },
      'invalid_request_error',
    ],
    [{ message: 'unknown failure' }, 'api_error'],
  ]
  for (const [err, expectedType] of mappedTypes) {
    assert.deepEqual(openAIErrorToAnthropic({ error: err }), {
      error: { message: err['message'], type: expectedType },
      type: 'error',
    })
  }
})

test('createOpenAISseParser translates text, reasoning, tool calls, usage, and DONE', () => {
  const parser = createOpenAISseParser('claude-sonnet-5')

  const frames1 = parser.push(
    [
      'event: message',
      'data: {not-json}',
      '',
      'data: {"id":"chatcmpl-9","choices":[null,{}]}',
      '',
      'data: {"choices":[{"delta":{"reasoning_content":"think","content":""}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"Hello "}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"world"}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[null,{"id":"call_1","function":{"name":"lookup","arguments":""}}]}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"{\\"q\\":1}"}}]}}]}',
      '',
      'data: {"choices":[{"delta":{"tool_calls":[{"id":"call.2","function":{"name":"second"}}]}}]}',
      '',
      'data: {"choices":[{"finish_reason":"tool_calls"}]}',
      '',
      'data: {"usage":{"prompt_tokens":20,"completion_tokens":8,"prompt_tokens_details":{"cached_tokens":5}}}',
      '',
      'data: [DONE]',
      '',
      'data: [DONE]',
      '',
    ].join('\n'),
  )

  const events = parseSseFrames(frames1)
  assert.deepEqual(
    events.map(e => e.event),
    [
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'content_block_start',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ],
  )
  assert.equal(
    (events[0]!.data['message'] as Record<string, unknown>)['id'],
    'chatcmpl-9',
  )
  assert.equal(
    (events[0]!.data['message'] as Record<string, unknown>)['model'],
    'claude-sonnet-5',
  )
  assert.deepEqual(events[10]!.data, {
    delta: { stop_reason: 'tool_use' },
    type: 'message_delta',
    usage: { cache_read_input_tokens: 5, input_tokens: 15, output_tokens: 8 },
  })

  // Calling end() after [DONE] emits no duplicate frames.
  assert.deepEqual(parser.end(), [])
})

test('createOpenAISseParser handles args-before-id, CRLF framing, and end without DONE', () => {
  const parser = createOpenAISseParser('claude-haiku-4-5')

  const frames = parser.push(
    'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"{\\"a\\":1}"}}]}}]}\r\n\r\n',
  )
  const endFrames = parser.end()

  const events = parseSseFrames([...frames, ...endFrames])
  assert.deepEqual(
    events.map(e => e.event),
    [
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ],
  )
  const block = events[1]!.data['content_block'] as Record<string, unknown>
  assert.match(String(block['id']), /^toolu_offload_\d+$/)
  assert.equal(block['name'], '')
  assert.deepEqual(events[4]!.data, {
    delta: { stop_reason: 'end_turn' },
    type: 'message_delta',
    usage: { input_tokens: 0, output_tokens: 0 },
  })
})

test('createOpenAISseTranslator preserves split UTF-8 characters across chunks and flushes', async () => {
  const translator = createOpenAISseTranslator('claude-sonnet-5')
  const output: string[] = []
  translator.on('data', chunk => {
    output.push(String(chunk))
  })

  const fullFrame = Buffer.from(
    'data: {"choices":[{"delta":{"content":"こんにちは🚀"}}]}\n\n',
    'utf8',
  )
  // Split right inside the 4-byte emoji at the end.
  const splitAt = fullFrame.length - 5
  translator.write(fullFrame.subarray(0, splitAt))
  translator.write(fullFrame.subarray(splitAt))
  // Also send an incomplete UTF-8 lead byte with no frame terminator so flush handles decoder.end().
  translator.end(Buffer.from([0xf0, 0x9f]))

  await finished(translator)

  const events = parseSseFrames(output)
  assert.equal(events[0]!.event, 'message_start')
  assert.deepEqual(events[2]!.data, {
    delta: { text: 'こんにちは🚀', type: 'text_delta' },
    index: 0,
    type: 'content_block_delta',
  })
  assert.equal(events.at(-1)!.event, 'message_stop')
})
