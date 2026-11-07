import crypto from 'node:crypto'

import { responsesRecord } from './responses-request.mts'

import type {
  ResponsesRecord,
  ResponsesTranslation,
} from './responses-request.mts'

// oxlint-disable-next-line keel/prefer-undefined-over-null -- Responses requires explicit null for absent wire fields.
const RESPONSES_NULL = null

function responseId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`
}

function numericUsage(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : 0
}

function responseUsage(usage: ResponsesRecord): ResponsesRecord {
  const cached = numericUsage(usage['cache_read_input_tokens'])
  const input =
    numericUsage(usage['input_tokens']) +
    cached +
    numericUsage(usage['cache_creation_input_tokens'])
  const output = numericUsage(usage['output_tokens'])
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: cached },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: input + output,
  }
}

export function responsesError(
  message: string,
  options?: { code?: string | undefined } | undefined,
): ResponsesRecord {
  const { code = 'upstream_error' } = {
    __proto__: null,
    ...options,
  } as NonNullable<typeof options>
  return {
    error: {
      code,
      message,
      param: RESPONSES_NULL,
      type:
        code === 'invalid_request_error'
          ? 'invalid_request_error'
          : 'server_error',
    },
  }
}

export class ResponsesOutput {
  readonly id = responseId('resp')
  readonly created = Math.floor(Date.now() / 1000)
  readonly translation: ResponsesTranslation
  readonly items: ResponsesRecord[] = []
  readonly blocks = new Map<
    number,
    { item: ResponsesRecord; outputIndex: number; raw: string }
  >()
  usage: ResponsesRecord = {}
  sequence = 0
  started = false
  completed = false
  stopReason = 'end_turn'

  constructor(translation: ResponsesTranslation) {
    this.translation = translation
  }

  event(type: string, values: ResponsesRecord): string {
    const data = { ...values, sequence_number: this.sequence, type }
    this.sequence += 1
    return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
  }

  response(status: string): ResponsesRecord {
    return {
      created_at: this.created,
      error: RESPONSES_NULL,
      id: this.id,
      incomplete_details:
        status === 'incomplete'
          ? { reason: 'max_output_tokens' }
          : RESPONSES_NULL,
      model: this.translation.model,
      object: 'response',
      output: this.items,
      parallel_tool_calls: !(
        responsesRecord(this.translation.body['tool_choice'] ?? {})[
          'disable_parallel_tool_use'
        ] === true
      ),
      status,
      store: false,
      usage:
        status === 'in_progress' ? RESPONSES_NULL : responseUsage(this.usage),
    }
  }

  start(): string {
    if (this.started) {
      return ''
    }
    this.started = true
    return (
      this.event('response.created', {
        response: this.response('in_progress'),
      }) +
      this.event('response.in_progress', {
        response: this.response('in_progress'),
      })
    )
  }

  createItem(block: ResponsesRecord): ResponsesRecord {
    if (block['type'] === 'text') {
      return {
        content: [{ annotations: [], text: '', type: 'output_text' }],
        id: responseId('msg'),
        role: 'assistant',
        status: 'in_progress',
        type: 'message',
      }
    }
    if (block['type'] === 'thinking') {
      return {
        id: responseId('rs'),
        summary: [{ text: '', type: 'summary_text' }],
        type: 'reasoning',
      }
    }
    if (block['type'] === 'tool_use') {
      if (
        typeof block['id'] !== 'string' ||
        typeof block['name'] !== 'string'
      ) {
        throw new Error('Malformed upstream tool call.')
      }
      const tool = this.translation.tools.get(block['name'])
      if (!tool) {
        throw new Error('Upstream selected an undeclared tool.')
      }
      const item: ResponsesRecord = {
        call_id: block['id'],
        id: responseId(tool.custom ? 'ctc' : 'fc'),
        name: tool.name,
        status: 'in_progress',
        type: tool.custom ? 'custom_tool_call' : 'function_call',
      }
      if (tool.namespace) {
        item['namespace'] = tool.namespace
      }
      item[tool.custom ? 'input' : 'arguments'] = ''
      return item
    }
    throw new Error('Unsupported upstream content block.')
  }

  addBlock(index: number, block: ResponsesRecord): string {
    if (this.blocks.has(index)) {
      throw new Error('Duplicate upstream content block index.')
    }
    const item = this.createItem(block)
    const outputIndex = this.items.length
    this.items.push(item)
    this.blocks.set(index, { item, outputIndex, raw: '' })
    let events = this.event('response.output_item.added', {
      item: { ...item, ...(item['type'] === 'message' ? { content: [] } : {}) },
      output_index: outputIndex,
    })
    if (item['type'] === 'message') {
      events += this.event('response.content_part.added', {
        content_index: 0,
        item_id: item['id'],
        output_index: outputIndex,
        part: { annotations: [], text: '', type: 'output_text' },
      })
      if (typeof block['text'] === 'string' && block['text']) {
        events += this.delta(index, { text: block['text'], type: 'text_delta' })
      }
    } else if (item['type'] === 'reasoning') {
      events += this.event('response.reasoning_summary_part.added', {
        item_id: item['id'],
        output_index: outputIndex,
        part: { text: '', type: 'summary_text' },
        summary_index: 0,
      })
      if (typeof block['thinking'] === 'string' && block['thinking']) {
        events += this.delta(index, {
          thinking: block['thinking'],
          type: 'thinking_delta',
        })
      }
    } else if (
      block['input'] !== undefined &&
      Object.keys(responsesRecord(block['input'])).length > 0
    ) {
      events += this.delta(index, {
        partial_json: JSON.stringify(block['input']),
        type: 'input_json_delta',
      })
    }
    return events
  }

  delta(index: number, delta: ResponsesRecord): string {
    const block = this.blocks.get(index)
    if (!block) {
      throw new Error('Unknown upstream content block index.')
    }
    const { item, outputIndex } = block
    const coordinates = { item_id: item['id'], output_index: outputIndex }
    if (
      delta['type'] === 'text_delta' &&
      item['type'] === 'message' &&
      typeof delta['text'] === 'string'
    ) {
      const part = (item['content'] as ResponsesRecord[])[0]!
      part['text'] = String(part['text']) + delta['text']
      return this.event('response.output_text.delta', {
        ...coordinates,
        content_index: 0,
        delta: delta['text'],
      })
    }
    if (
      delta['type'] === 'thinking_delta' &&
      item['type'] === 'reasoning' &&
      typeof delta['thinking'] === 'string'
    ) {
      const part = (item['summary'] as ResponsesRecord[])[0]!
      part['text'] = String(part['text']) + delta['thinking']
      return this.event('response.reasoning_summary_text.delta', {
        ...coordinates,
        delta: delta['thinking'],
        summary_index: 0,
      })
    }
    if (delta['type'] === 'signature_delta' && item['type'] === 'reasoning') {
      return ''
    }
    if (
      delta['type'] === 'input_json_delta' &&
      typeof delta['partial_json'] === 'string' &&
      (item['type'] === 'custom_tool_call' || item['type'] === 'function_call')
    ) {
      block.raw += delta['partial_json']
      if (item['type'] === 'custom_tool_call') {
        return ''
      }
      item['arguments'] = block.raw
      return this.event('response.function_call_arguments.delta', {
        ...coordinates,
        delta: delta['partial_json'],
      })
    }
    throw new Error('Unsupported upstream content delta.')
  }

  finishBlock(index: number): string {
    const block = this.blocks.get(index)
    if (!block) {
      throw new Error('Unknown upstream content block index.')
    }
    const { item, outputIndex } = block
    const coordinates = { item_id: item['id'], output_index: outputIndex }
    let events = ''
    if (item['type'] === 'message') {
      const part = (item['content'] as ResponsesRecord[])[0]!
      events += this.event('response.output_text.done', {
        ...coordinates,
        content_index: 0,
        text: part['text'],
      })
      events += this.event('response.content_part.done', {
        ...coordinates,
        content_index: 0,
        part,
      })
    } else if (item['type'] === 'reasoning') {
      const part = (item['summary'] as ResponsesRecord[])[0]!
      events += this.event('response.reasoning_summary_text.done', {
        ...coordinates,
        summary_index: 0,
        text: part['text'],
      })
      events += this.event('response.reasoning_summary_part.done', {
        ...coordinates,
        part,
        summary_index: 0,
      })
    } else {
      const parsed = responsesRecord(JSON.parse(block.raw || '{}'))
      if (item['type'] === 'custom_tool_call') {
        if (
          typeof parsed['input'] !== 'string' ||
          Object.keys(parsed).length !== 1
        ) {
          throw new Error('Upstream returned invalid custom tool arguments.')
        }
        item['input'] = parsed['input']
        events += this.event('response.custom_tool_call_input.delta', {
          ...coordinates,
          delta: parsed['input'],
        })
        events += this.event('response.custom_tool_call_input.done', {
          ...coordinates,
          input: parsed['input'],
        })
      } else {
        item['arguments'] = block.raw || '{}'
        events += this.event('response.function_call_arguments.done', {
          ...coordinates,
          arguments: item['arguments'],
        })
      }
    }
    if (item['type'] !== 'reasoning') {
      item['status'] = 'completed'
    }
    events += this.event('response.output_item.done', {
      item,
      output_index: outputIndex,
    })
    this.blocks.delete(index)
    return events
  }

  complete(): string {
    if (this.completed || this.blocks.size !== 0) {
      throw new Error('Invalid upstream message termination.')
    }
    this.completed = true
    const incomplete = this.stopReason === 'max_tokens'
    return this.event(
      incomplete ? 'response.incomplete' : 'response.completed',
      { response: this.response(incomplete ? 'incomplete' : 'completed') },
    )
  }

  consume(value: unknown): string {
    const event = responsesRecord(value)
    if (this.completed) {
      throw new Error('Upstream sent data after message termination.')
    }
    switch (event['type']) {
      case 'ping':
        return ''
      case 'message_start': {
        const message = responsesRecord(event['message'])
        this.usage = responsesRecord(message['usage'] ?? {})
        return this.start()
      }
      case 'content_block_start':
        return (
          this.start() +
          this.addBlock(
            Number(event['index']),
            responsesRecord(event['content_block']),
          )
        )
      case 'content_block_delta':
        return this.delta(
          Number(event['index']),
          responsesRecord(event['delta']),
        )
      case 'content_block_stop':
        return this.finishBlock(Number(event['index']))
      case 'message_delta': {
        const delta = responsesRecord(event['delta'])
        if (typeof delta['stop_reason'] === 'string') {
          this.stopReason = delta['stop_reason']
        }
        Object.assign(this.usage, responsesRecord(event['usage'] ?? {}))
        return ''
      }
      case 'message_stop':
        return this.complete()
      case 'error':
        throw new Error('Upstream reported a streaming error.')
      default:
        throw new Error('Unsupported upstream streaming event.')
    }
  }

  buffered(value: unknown): ResponsesRecord {
    const message = responsesRecord(value)
    if (message['type'] !== 'message' || !Array.isArray(message['content'])) {
      throw new Error('Invalid upstream Messages response.')
    }
    this.usage = responsesRecord(message['usage'] ?? {})
    this.stopReason =
      typeof message['stop_reason'] === 'string'
        ? message['stop_reason']
        : 'end_turn'
    const content = message['content']
    for (let index = 0, { length } = content; index < length; index += 1) {
      this.addBlock(index, responsesRecord(content[index]))
      this.finishBlock(index)
    }
    this.completed = true
    return this.response(
      this.stopReason === 'max_tokens' ? 'incomplete' : 'completed',
    )
  }
}
