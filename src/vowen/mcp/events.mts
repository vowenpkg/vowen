import { USAGE_EVENT_KIND } from './state.mts'

export const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events'
export const EVENTS_LIST_METHOD = 'events/list'
export const EVENTS_POLL_METHOD = 'events/poll'
export const DEFAULT_NEXT_POLL_MS = 5000
const MAX_POLL_LIMIT = 100

export const EVENTS = Object.freeze([
  Object.freeze({
    name: 'snippet_usage',
    description:
      'Snippet usage and lifecycle events recorded by Vowen (suggested, inspected, previewed, copied, active, archived, removed).',
    deliveryModes: Object.freeze(['poll']),
    inputSchema: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        id: Object.freeze({
          type: 'string',
          description: 'Filter events to a specific snippet ID.',
        }),
        kind: Object.freeze({
          type: 'string',
          enum: Object.freeze(Object.values(USAGE_EVENT_KIND)),
          description: 'Filter events to a specific usage or lifecycle kind.',
        }),
      }),
      additionalProperties: false,
    }),
    payloadSchema: Object.freeze({
      type: 'object',
      required: Object.freeze(['id', 'kind', 'at']),
      properties: Object.freeze({
        id: Object.freeze({ type: 'string' }),
        kind: Object.freeze({
          type: 'string',
          enum: Object.freeze(Object.values(USAGE_EVENT_KIND)),
        }),
        at: Object.freeze({ type: 'number' }),
      }),
    }),
  }),
])

function encodeCursor(event) {
  return `${event.at}:${event.order ?? '0'}:${event.eventId}`
}

function parseCursor(cursor) {
  const parts = cursor.split(':')
  if (parts.length < 2) {
    return null
  }
  const at = Number(parts[0])
  if (!Number.isFinite(at)) {
    return null
  }
  try {
    return { at, order: BigInt(parts[1]) }
  } catch {
    return null
  }
}

function sliceAfterCursor(events, cursor) {
  const index = events.findIndex(event => encodeCursor(event) === cursor)
  if (index >= 0) {
    return events.slice(index + 1)
  }
  const parsed = parseCursor(cursor)
  if (!parsed) {
    return events
  }
  return events.filter(event => {
    const order = BigInt(event.order ?? 0)
    return (
      event.at > parsed.at || (event.at === parsed.at && order > parsed.order)
    )
  })
}

export function eventsCapability() {
  return {
    extensions: {
      [EVENTS_EXTENSION_ID]: { deliveryModes: ['poll'] },
    },
  }
}

function pollEvents(allEvents, params) {
  if (params?.name !== 'snippet_usage') {
    return null
  }
  if (params.cursor === null || params.cursor === undefined) {
    const latest = allEvents.at(-1)
    return {
      events: [],
      cursor: latest ? encodeCursor(latest) : null,
      nextPollMs: DEFAULT_NEXT_POLL_MS,
    }
  }
  if (typeof params.cursor !== 'string') {
    return null
  }
  const rawLimit = params.limit
  const limit =
    Number.isInteger(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, MAX_POLL_LIMIT)
      : MAX_POLL_LIMIT
  const filterId = params.arguments?.id
  const filterKind = params.arguments?.kind
  const mapped = sliceAfterCursor(allEvents, params.cursor)
    .filter(
      event =>
        (filterId === undefined || event.id === filterId) &&
        (filterKind === undefined || event.kind === filterKind),
    )
    .slice(0, limit)
    .map(event => ({
      eventId: event.eventId,
      name: 'snippet_usage',
      timestamp: new Date(event.at).toISOString(),
      data: { id: event.id, kind: event.kind, at: event.at },
      cursor: encodeCursor(event),
    }))
  return {
    events: mapped,
    cursor: mapped.at(-1)?.cursor ?? params.cursor,
    nextPollMs: DEFAULT_NEXT_POLL_MS,
  }
}

export function eventsHandler(listEvents = () => []) {
  return function handleEventRequest(method, params = {}) {
    if (method === EVENTS_LIST_METHOD) {
      return { events: EVENTS }
    }
    if (method === EVENTS_POLL_METHOD) {
      return pollEvents(listEvents(), params)
    }
    return undefined
  }
}
