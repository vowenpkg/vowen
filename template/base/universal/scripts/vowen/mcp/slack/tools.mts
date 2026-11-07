import type { McpToolDefinition } from '../protocol.mts'

export const SLACK_DEFAULT_HISTORY_LIMIT = 50
export const SLACK_DEFAULT_SEARCH_COUNT = 20

export const SLACK_TOOLS: readonly McpToolDefinition[] = [
  {
    description:
      'Read a Slack thread and its replies, @mentions resolved. Takes a permalink, or a channel id plus ts.',
    inputSchema: {
      properties: {
        ts: {
          description:
            'Message timestamp, required only when `url` is a bare channel id',
          type: 'string',
        },
        url: {
          description:
            'A Slack permalink, or a bare channel id when `ts` is also given',
          type: 'string',
        },
      },
      required: ['url'],
      type: 'object',
    },
    name: 'read_thread',
  },
  {
    description:
      "A channel's recent messages, newest first, @mentions resolved.",
    inputSchema: {
      properties: {
        channel: {
          description: 'Channel id, e.g. C08SSFF66N7',
          type: 'string',
        },
        limit: {
          default: SLACK_DEFAULT_HISTORY_LIMIT,
          description: `How many messages to return (default ${SLACK_DEFAULT_HISTORY_LIMIT})`,
          maximum: 1000,
          minimum: 1,
          type: 'integer',
        },
      },
      required: ['channel'],
      type: 'object',
    },
    name: 'read_channel',
  },
  {
    description:
      'Search Slack with the search-box query syntax (`in:#channel`, `from:@user`).',
    inputSchema: {
      properties: {
        count: {
          default: SLACK_DEFAULT_SEARCH_COUNT,
          description: `How many matches to return (default ${SLACK_DEFAULT_SEARCH_COUNT})`,
          maximum: 100,
          minimum: 1,
          type: 'integer',
        },
        query: { description: 'Slack search query', type: 'string' },
      },
      required: ['query'],
      type: 'object',
    },
    name: 'search_messages',
  },
  {
    description:
      'Slack user ids to display names. The read tools already resolve their own.',
    inputSchema: {
      properties: {
        ids: {
          description: 'User ids, e.g. ["U01ABC123DE"]',
          items: { type: 'string' },
          maxItems: 100,
          type: 'array',
        },
      },
      required: ['ids'],
      type: 'object',
    },
    name: 'resolve_users',
  },
  {
    description:
      'Post to a channel AS THE OPERATOR. Omit confirm_token to preview the exact payload; return it unchanged to send.',
    inputSchema: {
      properties: {
        channel: { description: 'Channel id to post into', type: 'string' },
        confirm_token: {
          description: 'Token returned with a preview of this exact payload',
          type: 'string',
        },
        text: { description: 'Message text, Slack mrkdwn', type: 'string' },
      },
      required: ['channel', 'text'],
      type: 'object',
    },
    name: 'post_message',
  },
  {
    description:
      'Reply in a thread AS THE OPERATOR. Omit confirm_token to preview the exact payload; return it unchanged to send.',
    inputSchema: {
      properties: {
        confirm_token: {
          description: 'Token returned with a preview of this exact payload',
          type: 'string',
        },
        text: { description: 'Reply text, Slack mrkdwn', type: 'string' },
        ts: {
          description: 'Thread timestamp when `url` is a bare channel id',
          type: 'string',
        },
        url: {
          description: 'Permalink of the thread, or a bare channel id',
          type: 'string',
        },
      },
      required: ['url', 'text'],
      type: 'object',
    },
    name: 'reply_to_thread',
  },
]

export const SLACK_TOOL_NAMES: ReadonlySet<string> = new Set(
  SLACK_TOOLS.map(tool => tool.name),
)
