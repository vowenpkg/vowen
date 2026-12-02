/**
 * @file Translate an Anthropic /v1/messages REQUEST into the OpenAI
 *   /v1/chat/completions shape the offload providers speak. The response-side
 *   twin lives in `openai-to-anthropic.mts`; this file owns the request-side
 *   conversion. The full Claude Code surface is carried: text, base64 images,
 *   thinking blocks, tool_use/tool_result, tools, tool_choice, system
 *   prompts, and streaming options. Provider-quirk fields (cache_control et al)
 *   are stripped rather than forwarded.
 */

/**
 * Collect the `text` values out of an Anthropic content block array, skipping
 * every block that is not a well-formed text block. Anthropic uses the same
 * block array shape for a system prompt and for a tool_result, so both callers
 * share this walk and differ only in the separator they join the result with.
 */
export function collectAnthropicTextBlocks(
  blocks: readonly unknown[],
): string[] {
  const texts: string[] = []
  for (let i = 0, { length } = blocks; i < length; i += 1) {
    const block = blocks[i]
    if (typeof block !== 'object' || block === null) {
      continue
    }
    const record = block as Record<string, unknown>
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      texts.push(record['text'])
    }
  }
  return texts
}

/**
 * Flatten an Anthropic tool_result content (a string, or blocks of text and
 * other media) to the plain string an OpenAI tool message carries.
 */
export function flattenToolResultContent(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  return collectAnthropicTextBlocks(content).join('\n')
}

/**
 * Build the OpenAI system-role message from Anthropic's `system` field, which
 * arrives either as a plain string or as a block array. A block array joins on
 * a blank line, matching how Anthropic renders consecutive system blocks.
 * Returns undefined when the field is absent or carries no text, because an
 * empty system message is a turn the provider charges for and ignores.
 */
export function anthropicSystemToOpenAIMessage(
  system: unknown,
): Record<string, unknown> | undefined {
  if (typeof system === 'string') {
    return { content: system, role: 'system' }
  }
  if (!Array.isArray(system)) {
    return undefined
  }
  const texts = collectAnthropicTextBlocks(system)
  if (texts.length === 0) {
    return undefined
  }
  return { content: texts.join('\n\n'), role: 'system' }
}

/**
 * Map Anthropic's `tools` array onto the OpenAI function-tool shape, dropping
 * any entry that carries no usable name. Returns undefined when nothing
 * survives, so the caller omits the field: an empty `tools` array is not the
 * same as no tools, and some providers reject it.
 */
export function anthropicToolsToOpenAI(tools: unknown): unknown[] | undefined {
  if (!Array.isArray(tools)) {
    return undefined
  }
  const mapped: unknown[] = []
  for (let i = 0, { length } = tools; i < length; i += 1) {
    const tool = tools[i]
    if (typeof tool !== 'object' || tool === null) {
      continue
    }
    const record = tool as Record<string, unknown>
    const name = record['name']
    if (typeof name !== 'string') {
      continue
    }
    const description = record['description']
    mapped.push({
      function: {
        description: typeof description === 'string' ? description : '',
        name,
        parameters: record['input_schema'] ?? { type: 'object' },
      },
      type: 'function',
    })
  }
  return mapped.length > 0 ? mapped : undefined
}

/**
 * Map Anthropic's `tool_choice` object onto its OpenAI equivalent. Anthropic's
 * `any` is OpenAI's `required`; `auto` and `none` keep their names; a named
 * tool becomes the OpenAI function-reference object. Returns undefined for a
 * shape neither side understands, which leaves the provider on its default.
 */
export function anthropicToolChoiceToOpenAI(
  toolChoice: unknown,
): string | Record<string, unknown> | undefined {
  if (typeof toolChoice !== 'object' || toolChoice === null) {
    return undefined
  }
  const record = toolChoice as Record<string, unknown>
  const type = record['type']
  if (type === 'auto') {
    return 'auto'
  }
  if (type === 'any') {
    return 'required'
  }
  if (type === 'none') {
    return 'none'
  }
  const name = record['name']
  if (type === 'tool' && typeof name === 'string') {
    return { function: { name }, type: 'function' }
  }
  return undefined
}

/**
 * Map an Anthropic tool_use block onto the OpenAI tool_call it becomes. The
 * arguments cross the wire as a JSON string rather than an object, and a
 * missing input is an empty object, because a provider rejects a null one.
 * Returns undefined when the block carries no id or no name.
 */
export function anthropicToolUseToOpenAICall(
  block: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const id = block['id']
  const name = block['name']
  if (typeof id !== 'string' || typeof name !== 'string') {
    return undefined
  }
  return {
    function: { arguments: JSON.stringify(block['input'] ?? {}), name },
    id,
    type: 'function',
  }
}

/**
 * Map an Anthropic tool_result block onto the OpenAI role:tool message it
 * becomes. Returns undefined without a tool_use_id, because an OpenAI tool
 * message that references no call is rejected by the provider.
 */
export function anthropicToolResultToOpenAIMessage(
  block: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const toolUseId = block['tool_use_id']
  if (typeof toolUseId !== 'string') {
    return undefined
  }
  return {
    content: flattenToolResultContent(block['content']),
    role: 'tool',
    tool_call_id: toolUseId,
  }
}

/**
 * Map an Anthropic base64 image block onto the OpenAI image_url content part,
 * which carries the bytes as a data URI. Returns undefined for any other
 * source kind, such as a URL source no offload provider agrees to fetch.
 */
export function anthropicImageToOpenAIPart(
  block: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const source = block['source']
  if (typeof source !== 'object' || source === null) {
    return undefined
  }
  const sourceRecord = source as Record<string, unknown>
  const data = sourceRecord['data']
  const mediaType = sourceRecord['media_type']
  if (
    sourceRecord['type'] !== 'base64' ||
    typeof data !== 'string' ||
    typeof mediaType !== 'string'
  ) {
    return undefined
  }
  return {
    image_url: { url: `data:${mediaType};base64,${data}` },
    type: 'image_url',
  }
}

/**
 * The four separate streams an Anthropic content block array splits into on
 * the OpenAI wire, which keeps them apart where Anthropic interleaves them.
 */
export interface AnthropicContentPartition {
  parts: unknown[]
  reasoning: string
  toolCalls: unknown[]
  toolResults: unknown[]
}

/**
 * Split one Anthropic content block array into the streams OpenAI wants
 * separately: content parts (text and base64 images), the concatenated
 * thinking text, tool_use calls, and tool_result messages. A block of an
 * unknown type, or one missing a field its own type requires, is DROPPED
 * rather than forwarded, which is how Anthropic-only quirk fields such as
 * cache_control are kept off the OpenAI wire.
 */
export function partitionAnthropicContentBlocks(
  content: readonly unknown[],
): AnthropicContentPartition {
  const parts: unknown[] = []
  const toolCalls: unknown[] = []
  const toolResults: unknown[] = []
  let reasoning = ''
  for (let i = 0, { length } = content; i < length; i += 1) {
    const block = content[i]
    if (typeof block !== 'object' || block === null) {
      continue
    }
    const record = block as Record<string, unknown>
    const blockType = record['type']
    if (blockType === 'text' && typeof record['text'] === 'string') {
      parts.push({ text: record['text'], type: 'text' })
    } else if (
      blockType === 'thinking' &&
      typeof record['thinking'] === 'string'
    ) {
      reasoning += (reasoning.length > 0 ? '\n' : '') + record['thinking']
    } else if (blockType === 'tool_use') {
      const call = anthropicToolUseToOpenAICall(record)
      if (call) {
        toolCalls.push(call)
      }
    } else if (blockType === 'tool_result') {
      const toolMessage = anthropicToolResultToOpenAIMessage(record)
      if (toolMessage) {
        toolResults.push(toolMessage)
      }
    } else if (blockType === 'image') {
      const imagePart = anthropicImageToOpenAIPart(record)
      if (imagePart) {
        parts.push(imagePart)
      }
    }
  }
  return { parts, reasoning, toolCalls, toolResults }
}

/**
 * Assemble the OpenAI assistant message for one Anthropic assistant turn.
 * Returns undefined for an empty turn (no text and no calls), which carries
 * nothing and only costs the provider a message to reject.
 */
export function buildOpenAIAssistantMessage(
  parts: readonly unknown[],
  reasoning: string,
  toolCalls: readonly unknown[],
): Record<string, unknown> | undefined {
  const texts: string[] = []
  for (let i = 0, { length } = parts; i < length; i += 1) {
    const part = parts[i]
    if (typeof part !== 'object' || part === null) {
      continue
    }
    const record = part as Record<string, unknown>
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      texts.push(record['text'])
    }
  }
  const text = texts.join('\n')
  if (text.length === 0 && toolCalls.length === 0) {
    return undefined
  }
  const assistant: Record<string, unknown> = {
    // oxlint-disable-next-line vowen/prefer-undefined-over-null -- the OpenAI wire marks a tool-calling assistant turn with a null content, not a missing one.
    content: text.length > 0 ? text : null,
    role: 'assistant',
  }
  if (reasoning.length > 0) {
    assistant['reasoning_content'] = reasoning
  }
  if (toolCalls.length > 0) {
    assistant['tool_calls'] = toolCalls
  }
  return assistant
}

/**
 * Convert the Anthropic message array to the OpenAI message array. A string
 * content passes straight through; a block array splits into its streams; any
 * other shape is forwarded untouched so a future Anthropic block type degrades
 * to a passthrough rather than vanishing. A non-array input yields no
 * messages, which is what an absent `messages` field means.
 */
export function anthropicMessagesToOpenAI(messages: unknown): unknown[] {
  const converted: unknown[] = []
  if (!Array.isArray(messages)) {
    return converted
  }
  for (let i = 0, { length } = messages; i < length; i += 1) {
    const message = messages[i]
    if (typeof message !== 'object' || message === null) {
      continue
    }
    const record = message as Record<string, unknown>
    const rawRole = record['role']
    const role = typeof rawRole === 'string' ? rawRole : 'user'
    const content = record['content']

    if (typeof content === 'string') {
      converted.push({ content, role })
      continue
    }

    if (Array.isArray(content)) {
      const { parts, reasoning, toolCalls, toolResults } =
        partitionAnthropicContentBlocks(content)
      // Tool results ride their own messages, and OpenAI wants them right
      // after the assistant turn that called the tools — emit them first.
      converted.push(...toolResults)
      if (role === 'assistant') {
        const assistant = buildOpenAIAssistantMessage(
          parts,
          reasoning,
          toolCalls,
        )
        if (assistant) {
          converted.push(assistant)
        }
      } else if (parts.length > 0) {
        converted.push({ content: parts, role })
      }
      continue
    }

    // Unknown content shape — pass through as-is.
    converted.push({ content, role })
  }
  return converted
}

/**
 * Collect the optional sampling and streaming fields for the outgoing body.
 * Anthropic's stop_sequences becomes OpenAI's stop; temperature and top_p keep
 * their names and are only sent when actually numbers. A streaming request
 * also asks for the trailing usage chunk, which the response translator folds
 * into message_delta.
 */
export function anthropicSamplingToOpenAI(
  anthropic: Record<string, unknown>,
): Record<string, unknown> {
  const sampling: Record<string, unknown> = {}
  const stopSequences = anthropic['stop_sequences']
  if (Array.isArray(stopSequences)) {
    sampling['stop'] = stopSequences
  }
  const temperature = anthropic['temperature']
  if (typeof temperature === 'number') {
    sampling['temperature'] = temperature
  }
  const topP = anthropic['top_p']
  if (typeof topP === 'number') {
    sampling['top_p'] = topP
  }
  if (anthropic['stream'] === true) {
    // The trailing usage chunk feeds message_delta's token counts.
    sampling['stream_options'] = { include_usage: true }
  }
  return sampling
}

/**
 * Convert an Anthropic /v1/messages request body to OpenAI /v1/chat/completions
 * format. The model is already mapped to the primary's equivalent by the
 * caller. The full Claude Code surface is carried, because a routed session
 * lives and dies by it: text passes through, base64 images become image_url
 * data URIs, thinking blocks become reasoning_content, tool_use blocks become
 * tool_calls, tool_result blocks become role:tool messages, the tools and
 * tool_choice fields map onto their OpenAI function shapes, and a system
 * field — string or block array — becomes a system-role message. Provider
 * quirks are stripped rather than forwarded: cache_control and other
 * Anthropic-only fields never reach the OpenAI wire. A streaming request asks
 * for the trailing usage chunk (stream_options include_usage), which the
 * response translator folds into message_delta.
 */
export function anthropicToOpenAI(
  anthropic: Record<string, unknown>,
  openaiModel: string,
): Record<string, unknown> {
  const messages: unknown[] = []

  // Anthropic's `system` becomes OpenAI's system-role message, joining block
  // arrays to one string.
  const systemMessage = anthropicSystemToOpenAIMessage(anthropic['system'])
  if (systemMessage) {
    messages.push(systemMessage)
  }

  // Convert each Anthropic message.
  messages.push(...anthropicMessagesToOpenAI(anthropic['messages']))

  const out: Record<string, unknown> = {
    max_tokens: anthropic['max_tokens'],
    messages,
    model: openaiModel,
    stream: anthropic['stream'] ?? false,
  }
  // Tools map onto OpenAI's function shape; tool_choice follows.
  const tools = anthropicToolsToOpenAI(anthropic['tools'])
  if (tools) {
    out['tools'] = tools
  }
  const toolChoice = anthropicToolChoiceToOpenAI(anthropic['tool_choice'])
  if (toolChoice) {
    out['tool_choice'] = toolChoice
  }
  const choice = anthropic['tool_choice']
  if (typeof choice === 'object' && choice !== null) {
    const disableParallel = (choice as Record<string, unknown>)[
      'disable_parallel_tool_use'
    ]
    if (typeof disableParallel === 'boolean') {
      out['parallel_tool_calls'] = !disableParallel
    }
  }
  return Object.assign(out, anthropicSamplingToOpenAI(anthropic))
}
