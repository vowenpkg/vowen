import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SLACK_DEFAULT_HISTORY_LIMIT,
  SLACK_DEFAULT_SEARCH_COUNT,
  SLACK_TOOL_NAMES,
  SLACK_TOOLS,
} from '../../../../../.vowen/scripts/mcp/slack/tools.mts'

test('exports expected Slack defaults and tool registry', () => {
  assert.equal(SLACK_DEFAULT_HISTORY_LIMIT, 50)
  assert.equal(SLACK_DEFAULT_SEARCH_COUNT, 20)

  const expectedNames = [
    'read_thread',
    'read_channel',
    'search_messages',
    'resolve_users',
    'post_message',
    'reply_to_thread',
  ]
  assert.deepEqual(
    SLACK_TOOLS.map(tool => tool.name),
    expectedNames,
  )
  assert.deepEqual([...SLACK_TOOL_NAMES], expectedNames)
})

test('marks read tools read-only and write tools destructive with bypass schema', () => {
  const byName = new Map(SLACK_TOOLS.map(tool => [tool.name, tool]))

  for (const readToolName of [
    'read_thread',
    'read_channel',
    'search_messages',
    'resolve_users',
  ]) {
    const tool = byName.get(readToolName)
    assert.ok(tool)
    assert.ok(tool.description.length > 0)
    assert.deepEqual(tool.annotations, {
      destructiveHint: false,
      readOnlyHint: true,
    })
  }

  for (const writeToolName of ['post_message', 'reply_to_thread']) {
    const tool = byName.get(writeToolName)
    assert.ok(tool)
    assert.ok(tool.description.includes('Allow connector-write bypass'))
    assert.deepEqual(tool.annotations, {
      destructiveHint: true,
      readOnlyHint: false,
    })
    const properties = tool.inputSchema['properties'] as Record<
      string,
      Record<string, unknown>
    >
    assert.equal(
      properties['authorization_phrase']?.['const'],
      'Allow connector-write bypass',
    )
    assert.ok(
      (tool.inputSchema['required'] as readonly string[]).includes(
        'authorization_phrase',
      ),
    )
  }

  const readChannelProps = byName.get('read_channel')?.inputSchema[
    'properties'
  ] as Record<string, Record<string, unknown>>
  assert.equal(readChannelProps['limit']?.['default'], 50)
  assert.equal(readChannelProps['limit']?.['minimum'], 1)
  assert.equal(readChannelProps['limit']?.['maximum'], 1000)

  const searchProps = byName.get('search_messages')?.inputSchema[
    'properties'
  ] as Record<string, Record<string, unknown>>
  assert.equal(searchProps['count']?.['default'], 20)
  assert.equal(searchProps['count']?.['minimum'], 1)
  assert.equal(searchProps['count']?.['maximum'], 100)

  const resolveProps = byName.get('resolve_users')?.inputSchema[
    'properties'
  ] as Record<string, Record<string, unknown>>
  assert.equal(resolveProps['ids']?.['maxItems'], 100)
})
