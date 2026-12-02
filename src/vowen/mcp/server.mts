import { StringDecoder } from 'node:string_decoder'
import { once } from 'node:events'
import { tools } from './tools.mts'
import { callDaemon } from '../daemon.mts'
import { loadMcpSkills, skillsCapability, skillsHandler } from './skills.mts'
import {
  EVENTS_LIST_METHOD,
  EVENTS_POLL_METHOD,
  eventsCapability,
  eventsHandler,
} from './events.mts'
import { stateStore } from './state.mts'
import {
  SKILLS_GET_METHOD,
  SKILLS_LIST_METHOD,
} from '@modelcontextprotocol/server/ext/skills'
import { PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/server'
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
export function handler(api, { skills = [], listEvents = () => [] } = {}) {
  // Legacy protocol versions hold a per-connection handshake state. The
  // stateless protocol version is selected independently on each request.
  const lifecycle = {
    phase: 'uninitialized',
    protocolVersion: '2025-11-25',
  }
  const handleSkillRequest = skillsHandler(skills)
  const handleEventRequest = eventsHandler(listEvents)
  const capabilities = () => {
    const skillCaps = skillsCapability()
    const eventCaps = eventsCapability()
    return {
      tools: {},
      resources: skillCaps.resources,
      extensions: {
        ...skillCaps.extensions,
        ...eventCaps.extensions,
      },
    }
  }
  const error = (id, code, message) => ({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  })
  const success = (id, result, method, protocolVersion) => {
    if (protocolVersion === '2026-07-28') {
      result.resultType ??= 'complete'
      if (
        [
          'server/discover',
          'tools/list',
          'resources/read',
          EVENTS_LIST_METHOD,
        ].includes(method)
      ) {
        result.ttlMs ??= 300_000
        result.cacheScope ??= 'public'
      }
    }
    return { jsonrpc: '2.0', id, result }
  }
  const instructions =
    'Search active and archived snippets. Inspect context and tests, tailor to the destination, and record confirmed copies separately from suggestions. Review lifecycle recommendations; never infer unused from absent history.'
  function discovery(id) {
    return success(
      id,
      {
        supportedVersions: [
          '2026-07-28',
          '2025-11-25',
          '2025-06-18',
          '2025-03-26',
          '2024-11-05',
        ],
        capabilities: capabilities(),
        instructions,
        _meta: {
          'io.modelcontextprotocol/serverInfo': {
            name: 'vowen',
            version: '0.1.0',
          },
        },
      },
      'server/discover',
      '2026-07-28',
    )
  }
  function initialize(message, id) {
    if (lifecycle.phase !== 'uninitialized') {
      return error(id, -32_600, 'Already initialized')
    }
    if (
      typeof message.params?.protocolVersion !== 'string' ||
      !message.params?.clientInfo ||
      !message.params?.capabilities
    ) {
      return error(id, -32_602, 'Invalid initialization parameters')
    }
    lifecycle.phase = 'initializing'
    lifecycle.protocolVersion = [
      '2025-11-25',
      '2025-06-18',
      '2025-03-26',
      '2024-11-05',
    ].includes(message.params.protocolVersion)
      ? message.params.protocolVersion
      : '2025-11-25'
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: lifecycle.protocolVersion,
        capabilities: capabilities(),
        serverInfo: { name: 'vowen', version: '0.1.0' },
        instructions,
      },
    }
  }
  async function callTool(message, id, protocolVersion) {
    if (!tools.some(t => t.name === message.params?.name)) {
      return error(id, -32_602, 'Unknown tool')
    }
    try {
      const data = await api.call(
        message.params.name,
        message.params.arguments ?? {},
      )
      return success(
        id,
        {
          content: [{ type: 'text', text: JSON.stringify(data) }],
          structuredContent: data,
          isError: false,
        },
        'tools/call',
        protocolVersion,
      )
    } catch (e) {
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: e.message }], isError: true },
      }
    }
  }
  const routes = new Map([
    [
      'tools/list',
      (_message, id, version) => success(id, { tools }, 'tools/list', version),
    ],
    [
      SKILLS_LIST_METHOD,
      (message, id, version) => skillRequest(message, id, version),
    ],
    [
      SKILLS_GET_METHOD,
      (message, id, version) => skillRequest(message, id, version),
    ],
    [
      'resources/read',
      (message, id, version) => skillRequest(message, id, version),
    ],
    [
      EVENTS_LIST_METHOD,
      (message, id, version) => eventRequest(message, id, version),
    ],
    [
      EVENTS_POLL_METHOD,
      (message, id, version) => eventRequest(message, id, version),
    ],
    ['tools/call', callTool],
  ])
  function eventRequest(message, id, protocolVersion) {
    const result = handleEventRequest(message.method, message.params)
    if (result === null || result === undefined) {
      return error(id, -32_602, 'Unknown event')
    }
    return success(id, result, message.method, protocolVersion)
  }
  function skillRequest(message, id, protocolVersion) {
    const result = handleSkillRequest(message.method, message.params)
    if (result === null || result === undefined) {
      return error(id, -32_602, 'Unknown skill resource')
    }
    if (protocolVersion !== '2026-07-28') {
      const compatResult = Object.fromEntries(
        Object.entries(result).filter(
          ([key]) => key !== 'ttlMs' && key !== 'cacheScope',
        ),
      )
      return success(id, compatResult, message.method, protocolVersion)
    }
    return success(id, result, message.method, protocolVersion)
  }
  function prepareRequest(message, id) {
    if (id === undefined) {
      if (
        message.method === 'notifications/initialized' &&
        lifecycle.phase === 'initializing'
      ) {
        lifecycle.phase = 'ready'
      }
      return { handled: true }
    }
    if (message.method === 'ping') {
      const version =
        message.params?._meta?.[PROTOCOL_VERSION_META_KEY] === '2026-07-28'
          ? '2026-07-28'
          : lifecycle.protocolVersion
      return { handled: true, response: success(id, {}, 'ping', version) }
    }
    if (message.method === 'server/discover') {
      return { handled: true, response: discovery(id) }
    }
    if (message.method === 'initialize') {
      return { handled: true, response: initialize(message, id) }
    }
    if (message.params?._meta?.[PROTOCOL_VERSION_META_KEY] === '2026-07-28') {
      return { handled: false, protocolVersion: '2026-07-28' }
    }
    if (lifecycle.phase !== 'ready') {
      return {
        handled: true,
        response: error(
          id,
          -32_000,
          'Initialize and send notifications/initialized first',
        ),
      }
    }
    return { handled: false, protocolVersion: lifecycle.protocolVersion }
  }
  return async function handle(message) {
    if (invalidRequest(message)) {
      return error(null, -32_600, 'Invalid Request')
    }
    const id = message.id
    const prepared = prepareRequest(message, id)
    if (prepared.handled) {
      return prepared.response
    }
    const route = routes.get(message.method)
    if (!route) {
      return error(id, -32_601, 'Method not found')
    }
    return route(message, id, prepared.protocolVersion)
  }
}
export async function serve({
  home,
  input = process.stdin,
  output = process.stdout,
  api,
} = {}) {
  const handle = handler(
      api ?? { call: (name, args) => callDaemon(home, name, args) },
      {
        skills: await loadMcpSkills(),
        listEvents: () => stateStore(home).listEvents(),
      },
    ),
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
