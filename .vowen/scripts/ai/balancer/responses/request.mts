import crypto from 'node:crypto'

export type ResponsesRecord = Record<string, unknown>
export type ResponsesTool = {
  custom: boolean
  name: string
  namespace?: string | undefined
  wireName: string
}
export type ResponsesTranslation = {
  body: ResponsesRecord
  model: string
  stream: boolean
  tools: Map<string, ResponsesTool>
}

export class ResponsesInputError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'ResponsesInputError'
    this.status = status
  }
}

export function responsesRecord(value: unknown): ResponsesRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ResponsesInputError('Expected a JSON object.')
  }
  return value as ResponsesRecord
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ResponsesInputError(`Expected nonempty ${field}.`)
  }
  return value
}

function wireToolName(name: string, namespace?: string | undefined): string {
  if (!namespace) {
    return name
  }
  return `ns_${crypto
    .createHash('sha256')
    .update(JSON.stringify([namespace, name]))
    .digest('hex')
    .slice(0, 32)}`
}

function convertTool(
  value: unknown,
  tools: Map<string, ResponsesTool>,
  namespace?: string | undefined,
): ResponsesRecord[] {
  const tool = responsesRecord(value)
  const name = requiredString(tool['name'], 'tool name')
  if (tool['type'] === 'namespace' && !namespace) {
    if (!Array.isArray(tool['tools'])) {
      throw new ResponsesInputError('Namespace tools must be an array.')
    }
    return tool['tools'].flatMap(item => convertTool(item, tools, name))
  }
  if (tool['type'] !== 'custom' && tool['type'] !== 'function') {
    throw new ResponsesInputError(
      'Only function, text custom, and namespace tools are supported.',
    )
  }
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
    throw new ResponsesInputError(
      'Tool names must contain 1–64 letters, digits, underscores, or hyphens.',
    )
  }
  const custom = tool['type'] === 'custom'
  if (
    custom &&
    tool['format'] !== undefined &&
    responsesRecord(tool['format'])['type'] !== 'text'
  ) {
    throw new ResponsesInputError(
      'Grammar constrained custom tools are not supported.',
    )
  }
  if (tool['strict'] === true) {
    throw new ResponsesInputError(
      'Strict tool schema enforcement is not supported by every balancer provider.',
    )
  }
  const wireName = wireToolName(name, namespace)
  if (tools.has(wireName)) {
    throw new ResponsesInputError('Duplicate tool names are not supported.')
  }
  tools.set(wireName, { custom, name, namespace, wireName })
  return [
    {
      description:
        typeof tool['description'] === 'string' ? tool['description'] : '',
      input_schema: custom
        ? {
            additionalProperties: false,
            properties: { input: { type: 'string' } },
            required: ['input'],
            type: 'object',
          }
        : responsesRecord(tool['parameters'] ?? { type: 'object' }),
      name: wireName,
    },
  ]
}

function convertContent(value: unknown): ResponsesRecord[] {
  if (typeof value === 'string') {
    return [{ text: value, type: 'text' }]
  }
  if (!Array.isArray(value)) {
    throw new ResponsesInputError(
      'Message content must be a string or an array.',
    )
  }
  return value.map(item => {
    const part = responsesRecord(item)
    const type = part['type']
    if (type === 'input_text' || type === 'output_text' || type === 'text') {
      if (typeof part['text'] !== 'string') {
        throw new ResponsesInputError('Text content must be a string.')
      }
      return { __proto__: null, text: part['text'], type: 'text' }
    }
    if (type === 'input_image') {
      const image = requiredString(part['image_url'], 'image_url')
      // Supported image MIME type, followed by base64 bytes with optional padding.
      const match =
        /^data:(image\/(?:gif|jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
          image,
        )
      if (!match) {
        throw new ResponsesInputError(
          'Images must use a supported base64 data URL; remote URLs and file IDs are not supported.',
        )
      }
      return {
        __proto__: null,
        source: { data: match[2], media_type: match[1], type: 'base64' },
        type: 'image',
      }
    }
    throw new ResponsesInputError('Unsupported message content type.')
  })
}

function convertCall(item: ResponsesRecord): ResponsesRecord {
  const name = requiredString(item['name'], 'tool call name')
  const namespace =
    typeof item['namespace'] === 'string' ? item['namespace'] : undefined
  if (item['encrypted_function_args'] !== undefined) {
    throw new ResponsesInputError(
      'Encrypted function arguments cannot be replayed through the balancer.',
    )
  }
  let input: ResponsesRecord
  if (item['type'] === 'custom_tool_call') {
    if (typeof item['input'] !== 'string') {
      throw new ResponsesInputError('Custom tool input must be a string.')
    }
    input = { input: item['input'] }
  } else {
    try {
      input = responsesRecord(
        JSON.parse(requiredString(item['arguments'], 'function arguments')),
      )
    } catch {
      throw new ResponsesInputError(
        'Function arguments must contain a JSON object.',
      )
    }
  }
  return {
    id: requiredString(item['call_id'], 'call_id'),
    input,
    name: wireToolName(name, namespace),
    type: 'tool_use',
  }
}

function appendMessage(
  messages: ResponsesRecord[],
  role: string,
  content: ResponsesRecord[],
): void {
  const last = messages.at(-1)
  if (last?.['role'] === role && Array.isArray(last['content'])) {
    last['content'].push(...content)
  } else {
    messages.push({ content, role })
  }
}

function convertMessage(
  item: ResponsesRecord,
  messages: ResponsesRecord[],
  system: string[],
): void {
  const role = item['role']
  const content = convertContent(item['content'])
  if (role === 'developer' || role === 'system') {
    for (
      let partIndex = 0, { length: count } = content;
      partIndex < count;
      partIndex += 1
    ) {
      const part = content[partIndex]!
      if (part['type'] !== 'text') {
        throw new ResponsesInputError('System messages support text only.')
      }
      system.push(String(part['text']))
    }
  } else if (role === 'assistant' || role === 'user') {
    appendMessage(messages, role, content)
  } else {
    throw new ResponsesInputError('Unsupported message role.')
  }
}

function convertReasoning(
  item: ResponsesRecord,
  messages: ResponsesRecord[],
): void {
  if (
    item['encrypted_content'] !== undefined &&
    item['encrypted_content'] !== null &&
    item['encrypted_content'] !== ''
  ) {
    throw new ResponsesInputError(
      'Opaque encrypted reasoning cannot be replayed through the balancer.',
    )
  }
  if (item['content'] !== undefined && item['content'] !== null) {
    throw new ResponsesInputError(
      'Raw reasoning content cannot be replayed through the balancer.',
    )
  }
  if (!Array.isArray(item['summary'])) {
    throw new ResponsesInputError(
      'Reasoning history must contain a summary array.',
    )
  }
  const summary = item['summary']
    .map(part => {
      const record = responsesRecord(part)
      if (
        record['type'] !== 'summary_text' ||
        typeof record['text'] !== 'string'
      ) {
        throw new ResponsesInputError('Unsupported reasoning summary content.')
      }
      return record['text']
    })
    .join('\n')
  if (summary) {
    appendMessage(messages, 'assistant', [
      { text: `[Reasoning summary]\n${summary}`, type: 'text' },
    ])
  }
}

function convertToolOutput(
  item: ResponsesRecord,
  messages: ResponsesRecord[],
): void {
  const content = convertContent(item['output'])
  const callId = requiredString(item['call_id'], 'call_id')
  const images = content.filter(part => part['type'] === 'image')
  const text = content.filter(part => part['type'] === 'text')
  const blocks: ResponsesRecord[] = [
    {
      content:
        text.length > 0
          ? text
          : images.length > 0
            ? 'Image output follows.'
            : '',
      tool_use_id: callId,
      type: 'tool_result',
    },
  ]
  if (images.length > 0) {
    blocks.push(
      { text: `Images returned by tool call ${callId}:`, type: 'text' },
      ...images,
    )
  }
  appendMessage(messages, 'user', blocks)
}

function convertInput(input: unknown, system: string[]): ResponsesRecord[] {
  if (typeof input === 'string') {
    return [{ content: [{ text: input, type: 'text' }], role: 'user' }]
  }
  if (!Array.isArray(input)) {
    throw new ResponsesInputError('input must be a string or an array.')
  }
  const messages: ResponsesRecord[] = []
  for (let index = 0, { length } = input; index < length; index += 1) {
    const item = responsesRecord(input[index])
    const type = item['type']
    if (type === undefined || type === 'message') {
      convertMessage(item, messages, system)
    } else if (type === 'custom_tool_call' || type === 'function_call') {
      appendMessage(messages, 'assistant', [convertCall(item)])
    } else if (
      type === 'custom_tool_call_output' ||
      type === 'function_call_output'
    ) {
      convertToolOutput(item, messages)
    } else if (type === 'reasoning') {
      convertReasoning(item, messages)
    } else {
      throw new ResponsesInputError('Unsupported Responses input item type.')
    }
  }
  if (messages.length === 0) {
    throw new ResponsesInputError(
      'At least one user or assistant input message is required.',
    )
  }
  return messages
}

function validateGenerationControls(request: ResponsesRecord): void {
  if (request['reasoning'] !== undefined && request['reasoning'] !== null) {
    const reasoning = responsesRecord(request['reasoning'])
    if (reasoning['effort'] !== undefined && reasoning['effort'] !== 'none') {
      throw new ResponsesInputError(
        'Explicit reasoning effort is not supported by every balancer provider.',
      )
    }
    if (
      Object.keys(reasoning).some(key => key !== 'effort' && key !== 'summary')
    ) {
      throw new ResponsesInputError('Unsupported reasoning control.')
    }
  }
  if (request['text'] !== undefined && request['text'] !== null) {
    const text = responsesRecord(request['text'])
    if (
      text['verbosity'] !== undefined ||
      (text['format'] !== undefined &&
        responsesRecord(text['format'])['type'] !== 'text')
    ) {
      throw new ResponsesInputError(
        'Verbosity and structured output constraints are not supported by every balancer provider.',
      )
    }
  }
}

function validateRequestFields(request: ResponsesRecord): void {
  const fields = new Set([
    'background',
    'client_metadata',
    'conversation',
    'include',
    'input',
    'instructions',
    'max_output_tokens',
    'metadata',
    'model',
    'parallel_tool_calls',
    'previous_response_id',
    'prompt_cache_key',
    'reasoning',
    'service_tier',
    'store',
    'stream',
    'stream_options',
    'temperature',
    'text',
    'tool_choice',
    'tools',
    'top_p',
    'truncation',
  ])
  if (Object.keys(request).some(key => !fields.has(key))) {
    throw new ResponsesInputError('Unsupported Responses request field.')
  }
  if (
    request['stream_options'] !== undefined &&
    request['stream_options'] !== null
  ) {
    if (
      Object.keys(responsesRecord(request['stream_options'])).some(
        key => key !== 'include_obfuscation' && key !== 'include_usage',
      )
    ) {
      throw new ResponsesInputError('Unsupported Responses stream option.')
    }
  }
}

function validateControls(request: ResponsesRecord): void {
  validateRequestFields(request)
  for (const field of [
    'previous_response_id',
    'conversation',
    'background',
    'truncation',
    'service_tier',
  ]) {
    if (
      request[field] !== undefined &&
      request[field] !== null &&
      request[field] !== false
    ) {
      throw new ResponsesInputError(
        `${field} is not supported by the stateless balancer.`,
      )
    }
  }
  if (request['store'] !== undefined && request['store'] !== false) {
    throw new ResponsesInputError('The balancer supports only store: false.')
  }
  if (
    request['include'] !== undefined &&
    (!Array.isArray(request['include']) ||
      request['include'].some(item => item !== 'reasoning.encrypted_content'))
  ) {
    throw new ResponsesInputError(
      'Only optional reasoning.encrypted_content inclusion is accepted; the balancer does not produce opaque reasoning.',
    )
  }
  validateGenerationControls(request)
}

function applyToolChoice(
  request: ResponsesRecord,
  body: ResponsesRecord,
  tools: Map<string, ResponsesTool>,
): void {
  const choice = request['tool_choice'] ?? 'auto'
  if (tools.size === 0 && choice !== 'auto' && choice !== 'none') {
    throw new ResponsesInputError('Required tool choice needs declared tools.')
  }
  if (choice === 'auto' || choice === 'none' || choice === 'required') {
    body['tool_choice'] = { type: choice === 'required' ? 'any' : choice }
  } else {
    const selected = responsesRecord(choice)
    const name = requiredString(selected['name'], 'tool choice name')
    const wireName = wireToolName(
      name,
      typeof selected['namespace'] === 'string'
        ? selected['namespace']
        : undefined,
    )
    if (
      !tools.has(wireName) ||
      (selected['type'] !== 'custom' && selected['type'] !== 'function')
    ) {
      throw new ResponsesInputError(
        'tool_choice must select a declared function or custom tool.',
      )
    }
    body['tool_choice'] = { name: wireName, type: 'tool' }
  }
  if (request['parallel_tool_calls'] !== undefined) {
    if (typeof request['parallel_tool_calls'] !== 'boolean') {
      throw new ResponsesInputError('parallel_tool_calls must be a boolean.')
    }
    responsesRecord(body['tool_choice'])['disable_parallel_tool_use'] =
      !request['parallel_tool_calls']
  }
}

function applySampling(request: ResponsesRecord, body: ResponsesRecord): void {
  for (const field of ['temperature', 'top_p']) {
    const value = request[field]
    if (value !== undefined) {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > 1
      ) {
        throw new ResponsesInputError(
          `${field} must be between 0 and 1 for balancer providers.`,
        )
      }
      body[field] = value
    }
  }
}

export function translateResponsesRequest(
  value: unknown,
): ResponsesTranslation {
  const request = responsesRecord(value)
  validateControls(request)
  const model = requiredString(request['model'], 'model')
  if (
    request['stream'] !== undefined &&
    typeof request['stream'] !== 'boolean'
  ) {
    throw new ResponsesInputError('stream must be a boolean.')
  }
  const stream = request['stream'] === true
  const system: string[] = []
  if (request['instructions'] !== undefined) {
    if (typeof request['instructions'] !== 'string') {
      throw new ResponsesInputError('instructions must be a string.')
    }
    system.push(request['instructions'])
  }
  const tools = new Map<string, ResponsesTool>()
  if (request['tools'] !== undefined && !Array.isArray(request['tools'])) {
    throw new ResponsesInputError('tools must be an array.')
  }
  const definitions = ((request['tools'] ?? []) as unknown[]).flatMap(tool =>
    convertTool(tool, tools),
  )
  const maxTokens = request['max_output_tokens'] ?? 8192
  if (!Number.isSafeInteger(maxTokens) || Number(maxTokens) < 1) {
    throw new ResponsesInputError(
      'max_output_tokens must be a positive integer.',
    )
  }
  const body: ResponsesRecord = {
    max_tokens: maxTokens,
    messages: convertInput(request['input'], system),
    model,
    stream,
  }
  if (system.length > 0) {
    body['system'] = system.join('\n\n')
  }
  if (definitions.length > 0) {
    body['tools'] = definitions
  }
  applyToolChoice(request, body, tools)
  if (definitions.length === 0) {
    delete body['tool_choice']
  }
  applySampling(request, body)
  return { body, model, stream, tools }
}
