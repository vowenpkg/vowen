import { StringDecoder } from 'node:string_decoder'
import { once } from 'node:events'
import { tools } from './tools.mjs'
import { callDaemon } from '../daemon.mjs'
function invalidRequest(message) {
  return (
    !message ||
    Array.isArray(message) ||
    message.jsonrpc !== '2.0' ||
    typeof message.method !== 'string' ||
    ('id' in message &&
      typeof message.id !== 'string' &&
      !Number.isSafeInteger(message.id))
  )
}
export function handler(api) {
  let initialized = false,
    ready = false
  const error = (id, code, message) => ({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  })
  function initialize(message, id) {
    if (initialized) {
      return error(id, -32_600, 'Already initialized')
    }
    if (
      typeof message.params?.protocolVersion !== 'string' ||
      !message.params?.clientInfo ||
      !message.params?.capabilities
    ) {
      return error(id, -32_602, 'Invalid initialization parameters')
    }
    initialized = true
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: [
          '2025-11-25',
          '2025-06-18',
          '2025-03-26',
          '2024-11-05',
        ].includes(message.params.protocolVersion)
          ? message.params.protocolVersion
          : '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'vowen', version: '0.1.0' },
        instructions:
          'Search active and archived snippets. Inspect context and tests, tailor to the destination, and record confirmed copies separately from suggestions. Review lifecycle recommendations; never infer unused from absent history.',
      },
    }
  }
  return async message => {
    if (invalidRequest(message)) {
      return error(null, -32_600, 'Invalid Request')
    }
    const id = message.id
    if (id === undefined) {
      if (message.method === 'notifications/initialized' && initialized) {
        ready = true
      }
      return
    }
    if (message.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} }
    }
    if (message.method === 'initialize') {
      return initialize(message, id)
    }
    if (!ready) {
      return error(
        id,
        -32_000,
        'Initialize and send notifications/initialized first',
      )
    }
    if (message.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools } }
    }
    if (message.method !== 'tools/call') {
      return error(id, -32_601, 'Method not found')
    }
    if (!tools.some(t => t.name === message.params?.name)) {
      return error(id, -32_602, 'Unknown tool')
    }
    try {
      const data = await api.call(
        message.params.name,
        message.params.arguments ?? {},
      )
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data) }],
          structuredContent: data,
          isError: false,
        },
      }
    } catch (e) {
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: e.message }], isError: true },
      }
    }
  }
}
export async function serve({
  home,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  const handle = handler({
      call: (name, args) => callDaemon(home, name, args),
    }),
    decoder = new StringDecoder('utf8')
  let buffer = ''
  const write = async response => {
    if (response && !output.write(JSON.stringify(response) + '\n')) {
      await once(output, 'drain')
    }
  }
  for await (const chunk of input) {
    buffer += decoder.write(Buffer.from(chunk))
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (Buffer.byteLength(line) > 1_048_576) {
        throw new Error('MCP message exceeds 1 MiB')
      }
      let request
      try {
        request = JSON.parse(line)
      } catch {
        await write({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32_700, message: 'Parse error' },
        })
        continue
      }
      await write(await handle(request))
    }
    if (Buffer.byteLength(buffer) > 1_048_576) {
      throw new Error('MCP message exceeds 1 MiB')
    }
  }
  buffer += decoder.end()
  if (buffer.trim()) {
    await write({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32_700, message: 'Unterminated MCP message' },
    })
  }
}
