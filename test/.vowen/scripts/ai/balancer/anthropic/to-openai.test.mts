import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  anthropicImageToOpenAIPart,
  anthropicMessagesToOpenAI,
  anthropicSamplingToOpenAI,
  anthropicSystemToOpenAIMessage,
  anthropicToolChoiceToOpenAI,
  anthropicToolResultToOpenAIMessage,
  anthropicToolsToOpenAI,
  anthropicToolUseToOpenAICall,
  anthropicToOpenAI,
  buildOpenAIAssistantMessage,
  collectAnthropicTextBlocks,
  flattenToolResultContent,
  partitionAnthropicContentBlocks,
} from '../../../../../../.vowen/scripts/ai/balancer/anthropic/to-openai.mts'

describe('anthropic-to-openai', () => {
  it('collectAnthropicTextBlocks extracts only valid text blocks', () => {
    assert.deepEqual(
      collectAnthropicTextBlocks([
        // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
        null,
        undefined,
        'raw-string',
        42,
        { type: 'image', source: {} },
        { type: 'text', text: 123 },
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second', cache_control: { type: 'ephemeral' } },
      ]),
      ['first', 'second'],
    )
  })

  it('flattenToolResultContent handles strings, arrays, and non-arrays', () => {
    assert.equal(flattenToolResultContent('plain result'), 'plain result')
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
    assert.equal(flattenToolResultContent(null), '')
    assert.equal(flattenToolResultContent(123), '')
    assert.equal(flattenToolResultContent({ text: 'obj' }), '')
    assert.equal(
      flattenToolResultContent([
        { type: 'text', text: 'line 1' },
        { type: 'image', source: {} },
        { type: 'text', text: 'line 2' },
      ]),
      'line 1\nline 2',
    )
  })

  it('anthropicSystemToOpenAIMessage handles string, block arrays, and empty/invalid values', () => {
    assert.deepEqual(anthropicSystemToOpenAIMessage('You are helpful.'), {
      content: 'You are helpful.',
      role: 'system',
    })
    assert.equal(anthropicSystemToOpenAIMessage(undefined), undefined)
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
    assert.equal(anthropicSystemToOpenAIMessage(null), undefined)
    assert.equal(anthropicSystemToOpenAIMessage(42), undefined)
    assert.equal(anthropicSystemToOpenAIMessage([]), undefined)
    assert.equal(
      anthropicSystemToOpenAIMessage([{ type: 'image', source: {} }]),
      undefined,
    )
    assert.deepEqual(
      anthropicSystemToOpenAIMessage([
        { type: 'text', text: 'Part A' },
        { type: 'text', text: 'Part B' },
      ]),
      {
        content: 'Part A\n\nPart B',
        role: 'system',
      },
    )
  })

  it('anthropicToolsToOpenAI maps valid tools and drops unusable entries', () => {
    assert.equal(anthropicToolsToOpenAI(undefined), undefined)
    assert.equal(anthropicToolsToOpenAI({}), undefined)
    assert.equal(
      anthropicToolsToOpenAI([
        // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
        null,
        'not-an-object',
        { description: 'no name' },
        { name: 123 },
      ]),
      undefined,
    )

    assert.deepEqual(
      anthropicToolsToOpenAI([
        // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
        null,
        { description: 'missing name' },
        {
          description: 'Read a file',
          input_schema: {
            properties: { path: { type: 'string' } },
            required: ['path'],
            type: 'object',
          },
          name: 'read_file',
        },
        {
          description: 999,
          name: 'ping',
        },
      ]),
      [
        {
          function: {
            description: 'Read a file',
            name: 'read_file',
            parameters: {
              properties: { path: { type: 'string' } },
              required: ['path'],
              type: 'object',
            },
          },
          type: 'function',
        },
        {
          function: {
            description: '',
            name: 'ping',
            parameters: { type: 'object' },
          },
          type: 'function',
        },
      ],
    )
  })

  it('anthropicToolChoiceToOpenAI maps auto, any, none, tool, and unknown shapes', () => {
    assert.equal(anthropicToolChoiceToOpenAI(undefined), undefined)
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
    assert.equal(anthropicToolChoiceToOpenAI(null), undefined)
    assert.equal(anthropicToolChoiceToOpenAI('auto'), undefined)
    assert.equal(anthropicToolChoiceToOpenAI({ type: 'auto' }), 'auto')
    assert.equal(anthropicToolChoiceToOpenAI({ type: 'any' }), 'required')
    assert.equal(anthropicToolChoiceToOpenAI({ type: 'none' }), 'none')
    assert.deepEqual(
      anthropicToolChoiceToOpenAI({ name: 'search', type: 'tool' }),
      { function: { name: 'search' }, type: 'function' },
    )
    assert.equal(anthropicToolChoiceToOpenAI({ type: 'tool' }), undefined)
    assert.equal(anthropicToolChoiceToOpenAI({ type: 'other' }), undefined)
  })

  it('anthropicToolUseToOpenAICall handles valid and invalid blocks', () => {
    assert.equal(anthropicToolUseToOpenAICall({ name: 'fn' }), undefined)
    assert.equal(anthropicToolUseToOpenAICall({ id: 'call_1' }), undefined)
    assert.deepEqual(
      anthropicToolUseToOpenAICall({
        id: 'call_1',
        input: { query: 'test' },
        name: 'search',
      }),
      {
        function: { arguments: '{"query":"test"}', name: 'search' },
        id: 'call_1',
        type: 'function',
      },
    )
    assert.deepEqual(
      anthropicToolUseToOpenAICall({
        id: 'call_2',
        name: 'ping',
      }),
      {
        function: { arguments: '{}', name: 'ping' },
        id: 'call_2',
        type: 'function',
      },
    )
  })

  it('anthropicToolResultToOpenAIMessage handles valid and missing tool_use_id', () => {
    assert.equal(
      anthropicToolResultToOpenAIMessage({ content: 'ok' }),
      undefined,
    )
    assert.deepEqual(
      anthropicToolResultToOpenAIMessage({
        content: [{ type: 'text', text: 'output' }],
        tool_use_id: 'call_1',
      }),
      {
        content: 'output',
        role: 'tool',
        tool_call_id: 'call_1',
      },
    )
  })

  it('anthropicImageToOpenAIPart converts base64 images and rejects invalid sources', () => {
    assert.equal(anthropicImageToOpenAIPart({}), undefined)
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
    assert.equal(anthropicImageToOpenAIPart({ source: null }), undefined)
    assert.equal(
      anthropicImageToOpenAIPart({
        source: { type: 'url', url: 'https://example.com/a.png' },
      }),
      undefined,
    )
    assert.equal(
      anthropicImageToOpenAIPart({
        source: { data: 123, media_type: 'image/png', type: 'base64' },
      }),
      undefined,
    )
    assert.equal(
      anthropicImageToOpenAIPart({
        source: { data: 'YWJj', media_type: 123, type: 'base64' },
      }),
      undefined,
    )
    assert.deepEqual(
      anthropicImageToOpenAIPart({
        source: { data: 'YWJj', media_type: 'image/png', type: 'base64' },
      }),
      {
        image_url: { url: 'data:image/png;base64,YWJj' },
        type: 'image_url',
      },
    )
  })

  it('partitionAnthropicContentBlocks splits streams and drops invalid/unknown blocks', () => {
    const partitioned = partitionAnthropicContentBlocks([
      // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
      null,
      'str',
      { type: 'text', text: 'hello' },
      { type: 'text', text: 99 },
      { type: 'thinking', thinking: 'thought 1' },
      { type: 'thinking', thinking: 'thought 2' },
      { type: 'thinking', thinking: 42 },
      { type: 'tool_use', id: 'c1', name: 'run', input: { a: 1 } },
      { type: 'tool_use', id: 'missing-name' },
      { type: 'tool_result', tool_use_id: 'c0', content: 'done' },
      { type: 'tool_result', content: 'no-id' },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: 'AQID' },
      },
      { type: 'image', source: { type: 'url' } },
      { type: 'redacted_thinking', data: 'opaque' },
    ])

    assert.deepEqual(partitioned, {
      parts: [
        { text: 'hello', type: 'text' },
        {
          image_url: { url: 'data:image/jpeg;base64,AQID' },
          type: 'image_url',
        },
      ],
      reasoning: 'thought 1\nthought 2',
      toolCalls: [
        {
          function: { arguments: '{"a":1}', name: 'run' },
          id: 'c1',
          type: 'function',
        },
      ],
      toolResults: [{ content: 'done', role: 'tool', tool_call_id: 'c0' }],
    })
  })

  it('buildOpenAIAssistantMessage builds assistant messages and skips empty turns', () => {
    assert.equal(buildOpenAIAssistantMessage([], '', []), undefined)
    assert.equal(
      buildOpenAIAssistantMessage(
        [
          // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
          null,
          'not-obj',
          { type: 'image_url', image_url: { url: 'data:...' } },
        ],
        'reasoning only without text or toolCalls',
        [],
      ),
      undefined,
    )

    assert.deepEqual(
      buildOpenAIAssistantMessage(
        [
          { type: 'text', text: 'line 1' },
          { type: 'text', text: 'line 2' },
        ],
        '',
        [],
      ),
      {
        content: 'line 1\nline 2',
        role: 'assistant',
      },
    )

    assert.deepEqual(
      buildOpenAIAssistantMessage([], 'thinking...', [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'a', arguments: '{}' },
        },
      ]),
      {
        // oxlint-disable-next-line vowen/prefer-undefined-over-null -- OpenAI tool-calling turn uses null content
        content: null,
        reasoning_content: 'thinking...',
        role: 'assistant',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'a', arguments: '{}' },
          },
        ],
      },
    )
  })

  it('anthropicMessagesToOpenAI converts string, array, and passthrough messages', () => {
    assert.deepEqual(anthropicMessagesToOpenAI(undefined), [])
    assert.deepEqual(anthropicMessagesToOpenAI('not-array'), [])

    const result = anthropicMessagesToOpenAI([
      // oxlint-disable-next-line vowen/prefer-undefined-over-null -- test null input guard
      null,
      'invalid-message',
      { content: 'hi', role: 'user' },
      { content: 'default role', role: 123 },
      {
        content: [
          { type: 'thinking', thinking: 'hmm' },
          { type: 'text', text: 'calling tool' },
          { type: 'tool_use', id: 'c1', name: 'lookup', input: { q: 'x' } },
        ],
        role: 'assistant',
      },
      {
        content: [{ type: 'thinking', thinking: 'empty assistant turn' }],
        role: 'assistant',
      },
      {
        content: [
          { type: 'tool_result', tool_use_id: 'c1', content: 'result' },
          { type: 'text', text: 'follow up' },
        ],
        role: 'user',
      },
      {
        content: [
          { type: 'tool_result', tool_use_id: 'c2', content: 'only tool' },
        ],
        role: 'user',
      },
      {
        content: { custom: true },
        role: 'user',
      },
    ])

    assert.deepEqual(result, [
      { content: 'hi', role: 'user' },
      { content: 'default role', role: 'user' },
      {
        content: 'calling tool',
        reasoning_content: 'hmm',
        role: 'assistant',
        tool_calls: [
          {
            function: { arguments: '{"q":"x"}', name: 'lookup' },
            id: 'c1',
            type: 'function',
          },
        ],
      },
      { content: 'result', role: 'tool', tool_call_id: 'c1' },
      { content: [{ text: 'follow up', type: 'text' }], role: 'user' },
      { content: 'only tool', role: 'tool', tool_call_id: 'c2' },
      { content: { custom: true }, role: 'user' },
    ])
  })

  it('anthropicSamplingToOpenAI extracts sampling and stream_options', () => {
    assert.deepEqual(anthropicSamplingToOpenAI({}), {})
    assert.deepEqual(
      anthropicSamplingToOpenAI({
        stop_sequences: 'not-array',
        stream: false,
        temperature: '0.5',
        top_p: '0.9',
      }),
      {},
    )
    assert.deepEqual(
      anthropicSamplingToOpenAI({
        stop_sequences: ['STOP'],
        stream: true,
        temperature: 0.2,
        top_p: 0.95,
      }),
      {
        stop: ['STOP'],
        stream_options: { include_usage: true },
        temperature: 0.2,
        top_p: 0.95,
      },
    )
  })

  it('anthropicToOpenAI translates full requests and minimal requests', () => {
    assert.deepEqual(
      anthropicToOpenAI(
        {
          max_tokens: 1024,
          messages: [{ content: 'ping', role: 'user' }],
        },
        'gpt-test',
      ),
      {
        max_tokens: 1024,
        messages: [{ content: 'ping', role: 'user' }],
        model: 'gpt-test',
        stream: false,
      },
    )

    assert.deepEqual(
      anthropicToOpenAI(
        {
          max_tokens: 2048,
          messages: [{ content: 'hello', role: 'user' }],
          stop_sequences: ['END'],
          stream: true,
          system: 'System prompt',
          temperature: 0.7,
          tool_choice: {
            disable_parallel_tool_use: true,
            name: 'bash',
            type: 'tool',
          },
          tools: [
            {
              description: 'Run shell',
              input_schema: { type: 'object' },
              name: 'bash',
            },
          ],
          top_p: 0.9,
        },
        'openai/model-x',
      ),
      {
        max_tokens: 2048,
        messages: [
          { content: 'System prompt', role: 'system' },
          { content: 'hello', role: 'user' },
        ],
        model: 'openai/model-x',
        parallel_tool_calls: false,
        stop: ['END'],
        stream: true,
        stream_options: { include_usage: true },
        temperature: 0.7,
        tool_choice: { function: { name: 'bash' }, type: 'function' },
        tools: [
          {
            function: {
              description: 'Run shell',
              name: 'bash',
              parameters: { type: 'object' },
            },
            type: 'function',
          },
        ],
        top_p: 0.9,
      },
    )

    assert.deepEqual(
      anthropicToOpenAI(
        {
          max_tokens: 512,
          messages: [],
          tool_choice: {
            disable_parallel_tool_use: false,
            type: 'auto',
          },
        },
        'openai/model-y',
      ),
      {
        max_tokens: 512,
        messages: [],
        model: 'openai/model-y',
        parallel_tool_calls: true,
        stream: false,
        tool_choice: 'auto',
      },
    )

    assert.deepEqual(
      anthropicToOpenAI(
        {
          max_tokens: 512,
          messages: [],
          tool_choice: {
            disable_parallel_tool_use: 'not-a-boolean',
            type: 'none',
          },
        },
        'openai/model-z',
      ),
      {
        max_tokens: 512,
        messages: [],
        model: 'openai/model-z',
        stream: false,
        tool_choice: 'none',
      },
    )
  })
})
