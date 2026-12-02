import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { describe, it } from 'node:test'

import {
  ResponsesInputError,
  responsesRecord,
  translateResponsesRequest,
} from '../../../../../../.vowen/scripts/ai/balancer/responses/request.mts'

function nullProto<T extends Record<string, unknown>>(obj: T): T {
  return Object.assign(Object.create(null) as T, obj)
}

function expectedNamespaceTool(namespace: string, name: string): string {
  return `ns_${crypto
    .createHash('sha256')
    .update(JSON.stringify([namespace, name]))
    .digest('hex')
    .slice(0, 32)}`
}

function expectInputError(fn: () => unknown, message: string): void {
  assert.throws(
    fn,
    err =>
      err instanceof ResponsesInputError &&
      err.status === 400 &&
      err.name === 'ResponsesInputError' &&
      err.message === message,
  )
}

describe('responses-request', () => {
  it('ResponsesInputError defaults status to 400 and accepts custom status', () => {
    const defaultErr = new ResponsesInputError('bad input')
    assert.equal(defaultErr.name, 'ResponsesInputError')
    assert.equal(defaultErr.message, 'bad input')
    assert.equal(defaultErr.status, 400)

    const customErr = new ResponsesInputError('unprocessable', 422)
    assert.equal(customErr.status, 422)
  })

  it('responsesRecord validates JSON objects and rejects primitives, null, and arrays', () => {
    const obj = { ok: true }
    assert.equal(responsesRecord(obj), obj)
    for (const bad of [null, undefined, 'str', 42, true, ['a']]) {
      expectInputError(() => responsesRecord(bad), 'Expected a JSON object.')
    }
  })

  it('translates minimal string input request with defaults', () => {
    const result = translateResponsesRequest({
      input: 'hello world',
      model: 'gpt-6-sol',
    })

    assert.equal(result.model, 'gpt-6-sol')
    assert.equal(result.stream, false)
    assert.equal(result.tools.size, 0)
    assert.deepEqual(result.body, {
      max_tokens: 8192,
      messages: [
        { content: [{ text: 'hello world', type: 'text' }], role: 'user' },
      ],
      model: 'gpt-6-sol',
      stream: false,
    })
  })

  it('translates instructions, system/developer messages, merged turns, text, and images', () => {
    const pngBase64 = 'iVBORw0KGgo='
    const gifBase64 = 'R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs='
    const result = translateResponsesRequest({
      include: ['reasoning.encrypted_content'],
      input: [
        { content: 'dev prompt', role: 'developer', type: 'message' },
        {
          content: [
            { text: 'sys part 1', type: 'input_text' },
            { text: 'sys part 2', type: 'text' },
          ],
          role: 'system',
        },
        { content: 'first user line', role: 'user' },
        {
          content: [
            { text: 'second user line', type: 'output_text' },
            {
              image_url: `data:image/png;base64,${pngBase64}`,
              type: 'input_image',
            },
          ],
          role: 'user',
        },
        {
          content: [
            {
              image_url: `data:image/gif;base64,${gifBase64}`,
              type: 'input_image',
            },
          ],
          role: 'assistant',
        },
      ],
      instructions: 'top instructions',
      max_output_tokens: 1024,
      model: 'gpt-6-luna',
      parallel_tool_calls: false,
      reasoning: { effort: 'none', summary: 'auto' },
      store: false,
      stream: true,
      stream_options: { include_obfuscation: false, include_usage: true },
      temperature: 0.25,
      text: { format: { type: 'text' } },
      top_p: 0.9,
    })

    assert.equal(result.stream, true)
    assert.deepEqual(result.body, {
      max_tokens: 1024,
      messages: [
        {
          content: [
            { text: 'first user line', type: 'text' },
            nullProto({ text: 'second user line', type: 'text' }),
            nullProto({
              source: {
                data: pngBase64,
                media_type: 'image/png',
                type: 'base64',
              },
              type: 'image',
            }),
          ],
          role: 'user',
        },
        {
          content: [
            nullProto({
              source: {
                data: gifBase64,
                media_type: 'image/gif',
                type: 'base64',
              },
              type: 'image',
            }),
          ],
          role: 'assistant',
        },
      ],
      model: 'gpt-6-luna',
      stream: true,
      system: 'top instructions\n\ndev prompt\n\nsys part 1\n\nsys part 2',
      temperature: 0.25,
      top_p: 0.9,
    })
  })

  it('translates function, custom, and namespaced tools with tool_choice and replay items', () => {
    const nsWire = expectedNamespaceTool('fs', 'read_file')
    const result = translateResponsesRequest({
      input: [
        { content: 'use tools', role: 'user' },
        {
          encrypted_content: '',
          summary: [
            { text: 'step 1', type: 'summary_text' },
            { text: 'step 2', type: 'summary_text' },
          ],
          type: 'reasoning',
        },
        {
          arguments: '{"path":"a.txt"}',
          call_id: 'call_fn_1',
          name: 'read_file',
          namespace: 'fs',
          type: 'function_call',
        },
        {
          call_id: 'call_custom_1',
          input: 'ls -la',
          name: 'shell',
          type: 'custom_tool_call',
        },
        {
          call_id: 'call_fn_1',
          output: [
            { text: 'file contents', type: 'input_text' },
            {
              image_url: 'data:image/webp;base64,UklGRg==',
              type: 'input_image',
            },
          ],
          type: 'function_call_output',
        },
        {
          call_id: 'call_custom_1',
          output: [
            {
              image_url: 'data:image/jpeg;base64,/9j/4AAQ',
              type: 'input_image',
            },
          ],
          type: 'custom_tool_call_output',
        },
        {
          call_id: 'call_empty_1',
          output: [],
          type: 'function_call_output',
        },
        {
          content: null,
          encrypted_content: null,
          summary: [],
          type: 'reasoning',
        },
      ],
      model: 'gpt-6.1-terra',
      parallel_tool_calls: true,
      tool_choice: { name: 'read_file', namespace: 'fs', type: 'function' },
      tools: [
        {
          name: 'fs',
          tools: [
            {
              description: 'Read a file',
              parameters: {
                properties: { path: { type: 'string' } },
                type: 'object',
              },
              type: 'function',
              name: 'read_file',
            },
          ],
          type: 'namespace',
        },
        {
          format: { type: 'text' },
          name: 'shell',
          type: 'custom',
        },
        {
          name: 'ping',
          type: 'function',
        },
      ],
    })

    assert.equal(result.tools.size, 3)
    assert.deepEqual(result.tools.get(nsWire), {
      custom: false,
      name: 'read_file',
      namespace: 'fs',
      wireName: nsWire,
    })
    assert.deepEqual(result.tools.get('shell'), {
      custom: true,
      name: 'shell',
      namespace: undefined,
      wireName: 'shell',
    })
    assert.deepEqual(result.body['tools'], [
      {
        description: 'Read a file',
        input_schema: {
          properties: { path: { type: 'string' } },
          type: 'object',
        },
        name: nsWire,
      },
      {
        description: '',
        input_schema: {
          additionalProperties: false,
          properties: { input: { type: 'string' } },
          required: ['input'],
          type: 'object',
        },
        name: 'shell',
      },
      {
        description: '',
        input_schema: { type: 'object' },
        name: 'ping',
      },
    ])
    assert.deepEqual(result.body['tool_choice'], {
      disable_parallel_tool_use: false,
      name: nsWire,
      type: 'tool',
    })

    const messages = result.body['messages'] as Array<{
      content: unknown[]
      role: string
    }>
    assert.equal(messages.length, 3)
    assert.deepEqual(messages[1], {
      content: [
        { text: '[Reasoning summary]\nstep 1\nstep 2', type: 'text' },
        {
          id: 'call_fn_1',
          input: { path: 'a.txt' },
          name: nsWire,
          type: 'tool_use',
        },
        {
          id: 'call_custom_1',
          input: { input: 'ls -la' },
          name: 'shell',
          type: 'tool_use',
        },
      ],
      role: 'assistant',
    })
    assert.deepEqual(messages[2], {
      content: [
        {
          content: [nullProto({ text: 'file contents', type: 'text' })],
          tool_use_id: 'call_fn_1',
          type: 'tool_result',
        },
        { text: 'Images returned by tool call call_fn_1:', type: 'text' },
        nullProto({
          source: {
            data: 'UklGRg==',
            media_type: 'image/webp',
            type: 'base64',
          },
          type: 'image',
        }),
        {
          content: 'Image output follows.',
          tool_use_id: 'call_custom_1',
          type: 'tool_result',
        },
        { text: 'Images returned by tool call call_custom_1:', type: 'text' },
        nullProto({
          source: {
            data: '/9j/4AAQ',
            media_type: 'image/jpeg',
            type: 'base64',
          },
          type: 'image',
        }),
        {
          content: '',
          tool_use_id: 'call_empty_1',
          type: 'tool_result',
        },
      ],
      role: 'user',
    })
  })

  it('supports string tool_choice variants when tools are declared', () => {
    for (const [choice, expected] of [
      ['auto', { type: 'auto' }],
      ['none', { type: 'none' }],
      ['required', { type: 'any' }],
    ] as const) {
      const res = translateResponsesRequest({
        input: 'hi',
        model: 'gpt-6-sol',
        tool_choice: choice,
        tools: [{ name: 't1', type: 'function' }],
      })
      assert.deepEqual(res.body['tool_choice'], expected)
    }

    const customChoiceRes = translateResponsesRequest({
      input: 'hi',
      model: 'gpt-6-sol',
      parallel_tool_calls: false,
      tool_choice: { name: 'c1', type: 'custom' },
      tools: [{ name: 'c1', type: 'custom' }],
    })
    assert.deepEqual(customChoiceRes.body['tool_choice'], {
      disable_parallel_tool_use: true,
      name: 'c1',
      type: 'tool',
    })
  })

  it('accepts nullable or disabled control fields', () => {
    const res = translateResponsesRequest({
      background: false,
      client_metadata: { trace: '1' },
      conversation: null,
      include: [],
      input: 'hi',
      metadata: { k: 'v' },
      model: 'gpt-6-sol',
      previous_response_id: null,
      prompt_cache_key: 'cache-1',
      reasoning: null,
      service_tier: null,
      stream_options: null,
      text: null,
      tool_choice: 'none',
      truncation: null,
    })
    assert.equal(res.model, 'gpt-6-sol')
    assert.equal(res.body['tool_choice'], undefined)
  })

  it('rejects unsupported request fields, stream options, and stateless/include controls', () => {
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          unknown_field: 1,
        }),
      'Unsupported Responses request field.',
    )

    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          stream_options: { bogus: true },
        }),
      'Unsupported Responses stream option.',
    )

    for (const [field, value] of [
      ['previous_response_id', 'resp_1'],
      ['conversation', 'conv_1'],
      ['background', true],
      ['truncation', 'auto'],
      ['service_tier', 'default'],
    ] as const) {
      expectInputError(
        () =>
          translateResponsesRequest({
            input: 'hi',
            model: 'gpt-6-sol',
            [field]: value,
          }),
        `${field} is not supported by the stateless balancer.`,
      )
    }

    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          store: true,
        }),
      'The balancer supports only store: false.',
    )

    expectInputError(
      () =>
        translateResponsesRequest({
          include: 'reasoning.encrypted_content',
          input: 'hi',
          model: 'gpt-6-sol',
        }),
      'Only optional reasoning.encrypted_content inclusion is accepted; the balancer does not produce opaque reasoning.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          include: ['message.output_text.logprobs'],
          input: 'hi',
          model: 'gpt-6-sol',
        }),
      'Only optional reasoning.encrypted_content inclusion is accepted; the balancer does not produce opaque reasoning.',
    )
  })

  it('rejects unsupported reasoning and text generation controls', () => {
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          reasoning: { effort: 'high' },
        }),
      'Explicit reasoning effort is not supported by every balancer provider.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          reasoning: { effort: 'none', generate_summary: 'concise' },
        }),
      'Unsupported reasoning control.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          text: { verbosity: 'low' },
        }),
      'Verbosity and structured output constraints are not supported by every balancer provider.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          text: { format: { type: 'json_schema' } },
        }),
      'Verbosity and structured output constraints are not supported by every balancer provider.',
    )
  })

  it('validates top-level model, stream, instructions, tools, max_output_tokens, sampling, and tool_choice', () => {
    expectInputError(
      () => translateResponsesRequest({ input: 'hi', model: '' }),
      'Expected nonempty model.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          stream: 'yes',
        }),
      'stream must be a boolean.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          instructions: 123,
          model: 'gpt-6-sol',
        }),
      'instructions must be a string.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tools: {},
        }),
      'tools must be an array.',
    )
    for (const badMax of [0, -5, 1.5, '10']) {
      expectInputError(
        () =>
          translateResponsesRequest({
            input: 'hi',
            max_output_tokens: badMax,
            model: 'gpt-6-sol',
          }),
        'max_output_tokens must be a positive integer.',
      )
    }

    for (const badSampling of [
      -0.1,
      1.1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '0.5',
    ]) {
      expectInputError(
        () =>
          translateResponsesRequest({
            input: 'hi',
            model: 'gpt-6-sol',
            temperature: badSampling,
          }),
        'temperature must be between 0 and 1 for balancer providers.',
      )
      expectInputError(
        () =>
          translateResponsesRequest({
            input: 'hi',
            model: 'gpt-6-sol',
            top_p: badSampling,
          }),
        'top_p must be between 0 and 1 for balancer providers.',
      )
    }

    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tool_choice: 'required',
        }),
      'Required tool choice needs declared tools.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tool_choice: { name: 'missing', type: 'function' },
          tools: [{ name: 'present', type: 'function' }],
        }),
      'tool_choice must select a declared function or custom tool.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tool_choice: { name: 'present', type: 'mcp' },
          tools: [{ name: 'present', type: 'function' }],
        }),
      'tool_choice must select a declared function or custom tool.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          parallel_tool_calls: 'true',
          tools: [{ name: 'present', type: 'function' }],
        }),
      'parallel_tool_calls must be a boolean.',
    )
  })

  it('rejects invalid tools and namespace definitions', () => {
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tools: [{ name: 'ns', tools: 'not-array', type: 'namespace' }],
        }),
      'Namespace tools must be an array.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tools: [
            {
              name: 'outer',
              tools: [{ name: 'inner', tools: [], type: 'namespace' }],
              type: 'namespace',
            },
          ],
        }),
      'Only function, text custom, and namespace tools are supported.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tools: [{ name: 'search', type: 'web_search' }],
        }),
      'Only function, text custom, and namespace tools are supported.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tools: [{ name: 'bad name!', type: 'function' }],
        }),
      'Tool names must contain 1–64 letters, digits, underscores, or hyphens.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tools: [
            { format: { type: 'grammar' }, name: 'gram', type: 'custom' },
          ],
        }),
      'Grammar constrained custom tools are not supported.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tools: [{ name: 'strict_fn', strict: true, type: 'function' }],
        }),
      'Strict tool schema enforcement is not supported by every balancer provider.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: 'hi',
          model: 'gpt-6-sol',
          tools: [
            { name: 'dup', type: 'function' },
            { name: 'dup', type: 'custom' },
          ],
        }),
      'Duplicate tool names are not supported.',
    )
  })

  it('rejects invalid input items, content parts, calls, and reasoning replay items', () => {
    expectInputError(
      () => translateResponsesRequest({ input: 123, model: 'gpt-6-sol' }),
      'input must be a string or an array.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [{ type: 'item_reference' }],
          model: 'gpt-6-sol',
        }),
      'Unsupported Responses input item type.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [{ content: 'only system', role: 'system' }],
          model: 'gpt-6-sol',
        }),
      'At least one user or assistant input message is required.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [{ content: 123, role: 'user' }],
          model: 'gpt-6-sol',
        }),
      'Message content must be a string or an array.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [{ content: [{ text: 99, type: 'text' }], role: 'user' }],
          model: 'gpt-6-sol',
        }),
      'Text content must be a string.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              content: [
                { image_url: 'https://example.com/a.png', type: 'input_image' },
              ],
              role: 'user',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Images must use a supported base64 data URL; remote URLs and file IDs are not supported.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [{ content: [{ type: 'input_audio' }], role: 'user' }],
          model: 'gpt-6-sol',
        }),
      'Unsupported message content type.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              content: [
                {
                  image_url: 'data:image/png;base64,AA==',
                  type: 'input_image',
                },
              ],
              role: 'system',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'System messages support text only.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [{ content: 'bad role', role: 'tool' }],
          model: 'gpt-6-sol',
        }),
      'Unsupported message role.',
    )

    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              arguments: '{}',
              call_id: 'c1',
              encrypted_function_args: 'cipher',
              name: 'fn',
              type: 'function_call',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Encrypted function arguments cannot be replayed through the balancer.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              call_id: 'c2',
              input: 42,
              name: 'sh',
              type: 'custom_tool_call',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Custom tool input must be a string.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              arguments: 'not-json',
              call_id: 'c3',
              name: 'fn',
              type: 'function_call',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Function arguments must contain a JSON object.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              arguments: '[1,2]',
              call_id: 'c4',
              name: 'fn',
              type: 'function_call',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Function arguments must contain a JSON object.',
    )

    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              encrypted_content: 'opaque',
              summary: [],
              type: 'reasoning',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Opaque encrypted reasoning cannot be replayed through the balancer.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              content: [{ text: 'raw', type: 'reasoning_text' }],
              summary: [],
              type: 'reasoning',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Raw reasoning content cannot be replayed through the balancer.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              summary: 'not-array',
              type: 'reasoning',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Reasoning history must contain a summary array.',
    )
    expectInputError(
      () =>
        translateResponsesRequest({
          input: [
            {
              summary: [{ text: 'bad', type: 'other' }],
              type: 'reasoning',
            },
          ],
          model: 'gpt-6-sol',
        }),
      'Unsupported reasoning summary content.',
    )
  })
})
