import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ResponsesOutput,
  responsesError,
} from '../../../../../../.vowen/scripts/ai/balancer/responses/output.mts'

import type {
  ResponsesRecord,
  ResponsesTool,
  ResponsesTranslation,
} from '../../../../../../.vowen/scripts/ai/balancer/responses/request.mts'

function makeTranslation(
  overrides: Partial<ResponsesTranslation> = {},
): ResponsesTranslation {
  const tools = new Map<string, ResponsesTool>([
    [
      'get_weather',
      {
        custom: false,
        name: 'get_weather',
        wireName: 'get_weather',
      },
    ],
    [
      'ns_custom',
      {
        custom: true,
        name: 'edit_file',
        namespace: 'fs',
        wireName: 'ns_custom',
      },
    ],
  ])
  return {
    body: {},
    model: 'claude-sonnet-4-5',
    stream: true,
    tools,
    ...overrides,
  }
}

function parseSse(
  raw: string,
): Array<{ event: string; data: ResponsesRecord }> {
  return raw
    .trim()
    .split('\n\n')
    .filter(Boolean)
    .map(chunk => {
      const [eventLine, dataLine] = chunk.split('\n')
      return {
        data: JSON.parse(dataLine!.slice('data: '.length)) as ResponsesRecord,
        event: eventLine!.slice('event: '.length),
      }
    })
}

describe('responsesError', () => {
  it('defaults to upstream_error and server_error type', () => {
    const err = responsesError('Upstream failed')
    assert.deepEqual(err, {
      error: {
        code: 'upstream_error',
        message: 'Upstream failed',
        // oxlint-disable-next-line vowen/prefer-undefined-over-null -- Responses wire format uses null
        param: null,
        type: 'server_error',
      },
    })
  })

  it('maps invalid_request_error code to invalid_request_error type and other codes to server_error', () => {
    const invalid = responsesError('Bad input', {
      code: 'invalid_request_error',
    })
    assert.equal(
      (invalid['error'] as ResponsesRecord)['type'],
      'invalid_request_error',
    )
    assert.equal(
      (invalid['error'] as ResponsesRecord)['code'],
      'invalid_request_error',
    )

    const rateLimited = responsesError('Too many requests', {
      code: 'rate_limit_exceeded',
    })
    assert.equal(
      (rateLimited['error'] as ResponsesRecord)['type'],
      'server_error',
    )
    assert.equal(
      (rateLimited['error'] as ResponsesRecord)['code'],
      'rate_limit_exceeded',
    )
  })
})

describe('ResponsesOutput', () => {
  it('streams text, thinking, function_call, and custom_tool_call blocks end-to-end', () => {
    const out = new ResponsesOutput(
      makeTranslation({
        body: { tool_choice: { disable_parallel_tool_use: true } },
      }),
    )

    assert.equal(out.consume({ type: 'ping' }), '')

    const startEvents = parseSse(
      out.consume({
        message: {
          usage: {
            cache_creation_input_tokens: 4,
            cache_read_input_tokens: 6,
            input_tokens: 10,
            output_tokens: 2,
          },
        },
        type: 'message_start',
      }),
    )
    assert.deepEqual(
      startEvents.map(entry => entry.event),
      ['response.created', 'response.in_progress'],
    )
    assert.equal(startEvents[0]!.data['sequence_number'], 0)
    assert.equal(startEvents[1]!.data['sequence_number'], 1)
    const createdResp = startEvents[0]!.data['response'] as ResponsesRecord
    assert.equal(createdResp['parallel_tool_calls'], false)
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- Responses wire format uses null
    assert.equal(createdResp['usage'], null)
    // Verify start() is idempotent
    assert.equal(out.start(), '')

    // Reasoning block with initial thinking, delta, signature_delta, and stop
    const thinkStart = parseSse(
      out.consume({
        content_block: { thinking: 'Plan: ', type: 'thinking' },
        index: 0,
        type: 'content_block_start',
      }),
    )
    assert.deepEqual(
      thinkStart.map(entry => entry.event),
      [
        'response.output_item.added',
        'response.reasoning_summary_part.added',
        'response.reasoning_summary_text.delta',
      ],
    )
    assert.equal(thinkStart[2]!.data['delta'], 'Plan: ')

    const thinkDelta = parseSse(
      out.consume({
        delta: { thinking: 'done.', type: 'thinking_delta' },
        index: 0,
        type: 'content_block_delta',
      }),
    )
    assert.equal(thinkDelta[0]!.event, 'response.reasoning_summary_text.delta')
    assert.equal(thinkDelta[0]!.data['delta'], 'done.')

    assert.equal(
      out.consume({
        delta: { signature: 'sig_123', type: 'signature_delta' },
        index: 0,
        type: 'content_block_delta',
      }),
      '',
    )

    const thinkStop = parseSse(
      out.consume({ index: 0, type: 'content_block_stop' }),
    )
    assert.deepEqual(
      thinkStop.map(entry => entry.event),
      [
        'response.reasoning_summary_text.done',
        'response.reasoning_summary_part.done',
        'response.output_item.done',
      ],
    )
    assert.equal(thinkStop[0]!.data['text'], 'Plan: done.')
    assert.equal(
      (thinkStop[2]!.data['item'] as ResponsesRecord)['status'],
      undefined,
    )

    // Text block with initial text, delta, and stop
    const textStart = parseSse(
      out.consume({
        content_block: { text: 'Hello ', type: 'text' },
        index: 1,
        type: 'content_block_start',
      }),
    )
    assert.deepEqual(
      textStart.map(entry => entry.event),
      [
        'response.output_item.added',
        'response.content_part.added',
        'response.output_text.delta',
      ],
    )
    assert.deepEqual(
      (textStart[0]!.data['item'] as ResponsesRecord)['content'],
      [],
    )

    const textDelta = parseSse(
      out.consume({
        delta: { text: 'world!', type: 'text_delta' },
        index: 1,
        type: 'content_block_delta',
      }),
    )
    assert.equal(textDelta[0]!.event, 'response.output_text.delta')
    assert.equal(textDelta[0]!.data['delta'], 'world!')

    const textStop = parseSse(
      out.consume({ index: 1, type: 'content_block_stop' }),
    )
    assert.deepEqual(
      textStop.map(entry => entry.event),
      [
        'response.output_text.done',
        'response.content_part.done',
        'response.output_item.done',
      ],
    )
    assert.equal(textStop[0]!.data['text'], 'Hello world!')
    assert.equal(
      (textStop[2]!.data['item'] as ResponsesRecord)['status'],
      'completed',
    )

    // Function tool_use block with pre-populated input and additional json delta
    const fnStart = parseSse(
      out.consume({
        content_block: {
          id: 'call_fn_1',
          input: { city: 'NYC' },
          name: 'get_weather',
          type: 'tool_use',
        },
        index: 2,
        type: 'content_block_start',
      }),
    )
    assert.deepEqual(
      fnStart.map(entry => entry.event),
      ['response.output_item.added', 'response.function_call_arguments.delta'],
    )
    assert.equal(fnStart[1]!.data['delta'], '{"city":"NYC"}')

    const fnStop = parseSse(
      out.consume({ index: 2, type: 'content_block_stop' }),
    )
    assert.deepEqual(
      fnStop.map(entry => entry.event),
      ['response.function_call_arguments.done', 'response.output_item.done'],
    )
    assert.equal(fnStop[0]!.data['arguments'], '{"city":"NYC"}')

    // Custom namespaced tool_use block with streamed partial_json
    const ctcStart = parseSse(
      out.consume({
        content_block: {
          id: 'call_ctc_1',
          input: {},
          name: 'ns_custom',
          type: 'tool_use',
        },
        index: 3,
        type: 'content_block_start',
      }),
    )
    assert.equal(ctcStart.length, 1)
    assert.equal(ctcStart[0]!.event, 'response.output_item.added')
    assert.equal(
      (ctcStart[0]!.data['item'] as ResponsesRecord)['namespace'],
      'fs',
    )

    assert.equal(
      out.consume({
        delta: { partial_json: '{"input":"patch', type: 'input_json_delta' },
        index: 3,
        type: 'content_block_delta',
      }),
      '',
    )
    assert.equal(
      out.consume({
        delta: { partial_json: ' body"}', type: 'input_json_delta' },
        index: 3,
        type: 'content_block_delta',
      }),
      '',
    )

    const ctcStop = parseSse(
      out.consume({ index: 3, type: 'content_block_stop' }),
    )
    assert.deepEqual(
      ctcStop.map(entry => entry.event),
      [
        'response.custom_tool_call_input.delta',
        'response.custom_tool_call_input.done',
        'response.output_item.done',
      ],
    )
    assert.equal(ctcStop[1]!.data['input'], 'patch body')

    // message_delta updates stop_reason and usage
    assert.equal(
      out.consume({
        delta: { stop_reason: 'max_tokens' },
        type: 'message_delta',
        usage: { output_tokens: 42 },
      }),
      '',
    )

    const stopEvents = parseSse(out.consume({ type: 'message_stop' }))
    assert.equal(stopEvents.length, 1)
    assert.equal(stopEvents[0]!.event, 'response.incomplete')
    const finalResp = stopEvents[0]!.data['response'] as ResponsesRecord
    assert.equal(finalResp['status'], 'incomplete')
    assert.deepEqual(finalResp['incomplete_details'], {
      reason: 'max_output_tokens',
    })
    assert.deepEqual(finalResp['usage'], {
      input_tokens: 20,
      input_tokens_details: { cached_tokens: 6 },
      output_tokens: 42,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 62,
    })
  })

  it('handles empty blocks, missing message.usage/delta fields, and completed termination', () => {
    const out = new ResponsesOutput(makeTranslation())

    // Start implicitly via content_block_start and without initial text/thinking/input
    const textStart = parseSse(
      out.consume({
        content_block: { text: '', type: 'text' },
        index: 0,
        type: 'content_block_start',
      }),
    )
    assert.deepEqual(
      textStart.map(entry => entry.event),
      [
        'response.created',
        'response.in_progress',
        'response.output_item.added',
        'response.content_part.added',
      ],
    )
    out.consume({ index: 0, type: 'content_block_stop' })

    const thinkStart = parseSse(
      out.consume({
        content_block: { type: 'thinking' },
        index: 1,
        type: 'content_block_start',
      }),
    )
    assert.deepEqual(
      thinkStart.map(entry => entry.event),
      ['response.output_item.added', 'response.reasoning_summary_part.added'],
    )
    out.consume({ index: 1, type: 'content_block_stop' })

    // Function call with no input or deltas defaults arguments to '{}'
    out.consume({
      content_block: { id: 'call_2', name: 'get_weather', type: 'tool_use' },
      index: 2,
      type: 'content_block_start',
    })
    const fnDone = parseSse(
      out.consume({ index: 2, type: 'content_block_stop' }),
    )
    assert.equal(fnDone[0]!.data['arguments'], '{}')

    // message_start when already started and without usage
    assert.equal(out.consume({ message: {}, type: 'message_start' }), '')
    // message_delta without stop_reason string or usage
    assert.equal(
      out.consume({ delta: { stop_reason: 123 }, type: 'message_delta' }),
      '',
    )

    const completed = parseSse(out.consume({ type: 'message_stop' }))
    assert.equal(completed[0]!.event, 'response.completed')
    const resp = completed[0]!.data['response'] as ResponsesRecord
    assert.equal(resp['status'], 'completed')
    assert.equal(resp['parallel_tool_calls'], true)
    assert.deepEqual(resp['usage'], {
      input_tokens: 0,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 0,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 0,
    })
  })

  it('translates buffered responses including usage edge cases and stop reasons', () => {
    const out1 = new ResponsesOutput(makeTranslation())
    const resp1 = out1.buffered({
      content: [
        { text: 'Hi', type: 'text' },
        {
          id: 'fc_1',
          input: { q: 'x' },
          name: 'get_weather',
          type: 'tool_use',
        },
      ],
      stop_reason: 'tool_use',
      type: 'message',
      usage: {
        cache_read_input_tokens: -5,
        input_tokens: Number.POSITIVE_INFINITY,
        output_tokens: 7,
      },
    })
    assert.equal(resp1['status'], 'completed')
    assert.equal((resp1['output'] as ResponsesRecord[]).length, 2)
    assert.deepEqual(resp1['usage'], {
      input_tokens: 0,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 7,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 7,
    })

    const out2 = new ResponsesOutput(makeTranslation())
    const resp2 = out2.buffered({
      content: [],
      stop_reason: 'max_tokens',
      type: 'message',
    })
    assert.equal(resp2['status'], 'incomplete')

    const out3 = new ResponsesOutput(makeTranslation())
    const resp3 = out3.buffered({
      content: [],
      type: 'message',
    })
    assert.equal(resp3['status'], 'completed')
    assert.equal(out3.stopReason, 'end_turn')
  })

  it('rejects malformed blocks, deltas, and invalid stream states', () => {
    const out = new ResponsesOutput(makeTranslation())

    assert.throws(
      () =>
        out.createItem({
          id: 123,
          name: 'get_weather',
          type: 'tool_use',
        }),
      /Malformed upstream tool call/,
    )
    assert.throws(
      () =>
        out.createItem({
          id: 'call_x',
          name: 'undeclared',
          type: 'tool_use',
        }),
      /Upstream selected an undeclared tool/,
    )
    assert.throws(
      () => out.createItem({ type: 'image' }),
      /Unsupported upstream content block/,
    )

    out.addBlock(0, { type: 'text' })
    assert.throws(
      () => out.addBlock(0, { type: 'text' }),
      /Duplicate upstream content block index/,
    )
    assert.throws(
      () => out.delta(99, { text: 'x', type: 'text_delta' }),
      /Unknown upstream content block index/,
    )
    assert.throws(
      () => out.delta(0, { thinking: 'x', type: 'thinking_delta' }),
      /Unsupported upstream content delta/,
    )
    assert.throws(
      () => out.finishBlock(99),
      /Unknown upstream content block index/,
    )

    // complete() fails when blocks are still open
    assert.throws(() => out.complete(), /Invalid upstream message termination/)

    // Custom tool call with invalid parsed arguments (empty / extra keys / non-string)
    out.addBlock(1, { id: 'c1', name: 'ns_custom', type: 'tool_use' })
    assert.throws(
      () => out.finishBlock(1),
      /Upstream returned invalid custom tool arguments/,
    )
    out.blocks.delete(1)

    out.addBlock(2, { id: 'c2', name: 'ns_custom', type: 'tool_use' })
    out.delta(2, {
      partial_json: '{"input":"ok","extra":1}',
      type: 'input_json_delta',
    })
    assert.throws(
      () => out.finishBlock(2),
      /Upstream returned invalid custom tool arguments/,
    )
    out.blocks.delete(2)

    out.finishBlock(0)
    out.complete()

    // Calling complete() twice fails
    assert.throws(() => out.complete(), /Invalid upstream message termination/)
    // Consuming after completion fails
    assert.throws(
      () => out.consume({ type: 'ping' }),
      /Upstream sent data after message termination/,
    )

    const outErr = new ResponsesOutput(makeTranslation())
    assert.throws(
      () => outErr.consume({ type: 'error' }),
      /Upstream reported a streaming error/,
    )
    assert.throws(
      () => outErr.consume({ type: 'unknown_event' }),
      /Unsupported upstream streaming event/,
    )
    assert.throws(
      () => outErr.buffered({ content: [], type: 'not_message' }),
      /Invalid upstream Messages response/,
    )
    assert.throws(
      () => outErr.buffered({ content: 'bad', type: 'message' }),
      /Invalid upstream Messages response/,
    )
  })
})
