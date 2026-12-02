import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assertSlackCount,
  slackChannelIdIsValid,
  slackCountIsValid,
  slackToolArgumentsProblem,
} from '../../../../../.vowen/scripts/mcp/slack/validation.mts'

test('slackCountIsValid and assertSlackCount enforce bounded positive safe integers', () => {
  assert.equal(slackCountIsValid(1, 100), true)
  assert.equal(slackCountIsValid(100, 100), true)

  for (const invalid of [
    0,
    -1,
    101,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '10',
    undefined,
  ]) {
    assert.equal(slackCountIsValid(invalid, 100), false)
    assert.throws(() => assertSlackCount(invalid as number, 100), {
      name: 'RangeError',
      message: /wanted an integer from 1 to 100/,
    })
  }

  assert.doesNotThrow(() => assertSlackCount(1, 100))
  assert.doesNotThrow(() => assertSlackCount(100, 100))
})

test('slackChannelIdIsValid accepts C/G/D alphanumeric IDs only', () => {
  for (const valid of ['C08SSFF66N7', 'G123ABC', 'D01XYZ']) {
    assert.equal(slackChannelIdIsValid(valid), true)
  }

  for (const invalid of [
    '',
    'C',
    'U01ABC123',
    'W01ABC123',
    'c08ssff66n7',
    'C08-SSFF',
    123,
    undefined,
  ]) {
    assert.equal(slackChannelIdIsValid(invalid), false)
  }
})

test('slackToolArgumentsProblem rejects unknown tools and non-object arguments', () => {
  assert.equal(
    slackToolArgumentsProblem('unknown_tool', {}),
    'Unknown Slack tool. Fix: select a tool from tools/list.',
  )

  for (const nonObject of [
    undefined,
    'text',
    42,
    [],
    JSON.parse('null') as unknown,
  ]) {
    assert.equal(
      slackToolArgumentsProblem('read_channel', nonObject),
      'Slack tool arguments must be an object.',
    )
  }
})

test('slackToolArgumentsProblem validates read_thread, read_channel, search_messages, and resolve_users', () => {
  assert.equal(
    slackToolArgumentsProblem('read_thread', {}),
    'url must be a Slack permalink or channel ID.',
  )
  assert.equal(
    slackToolArgumentsProblem('read_thread', { url: '   ' }),
    'url must be a Slack permalink or channel ID.',
  )
  assert.equal(
    slackToolArgumentsProblem('read_thread', { url: 'C123', ts: 123 }),
    'ts must be a Slack timestamp string.',
  )
  assert.equal(
    slackToolArgumentsProblem('read_thread', { url: 'C123', ts: 'bad-ts' }),
    'ts must be a Slack timestamp string.',
  )
  assert.equal(
    slackToolArgumentsProblem('read_thread', {
      url: 'https://team.slack.com/archives/C123/p1700000000000100',
    }),
    undefined,
  )
  assert.equal(
    slackToolArgumentsProblem('read_thread', {
      ts: '1700000000.000100',
      url: 'C123',
    }),
    undefined,
  )

  assert.equal(
    slackToolArgumentsProblem('read_channel', { channel: 'U123' }),
    'channel must be a Slack channel ID.',
  )
  assert.equal(
    slackToolArgumentsProblem('read_channel', { channel: 'C123', limit: 0 }),
    'limit must be an integer from 1 to 1000.',
  )
  assert.equal(
    slackToolArgumentsProblem('read_channel', { channel: 'C123', limit: 1001 }),
    'limit must be an integer from 1 to 1000.',
  )
  assert.equal(
    slackToolArgumentsProblem('read_channel', { channel: 'C123' }),
    undefined,
  )
  assert.equal(
    slackToolArgumentsProblem('read_channel', { channel: 'C123', limit: 1000 }),
    undefined,
  )

  assert.equal(
    slackToolArgumentsProblem('search_messages', { query: '  ' }),
    'query must contain search text.',
  )
  assert.equal(
    slackToolArgumentsProblem('search_messages', { count: 0, query: 'deploy' }),
    'count must be an integer from 1 to 100.',
  )
  assert.equal(
    slackToolArgumentsProblem('search_messages', {
      count: 101,
      query: 'deploy',
    }),
    'count must be an integer from 1 to 100.',
  )
  assert.equal(
    slackToolArgumentsProblem('search_messages', { query: 'deploy' }),
    undefined,
  )
  assert.equal(
    slackToolArgumentsProblem('search_messages', {
      count: 100,
      query: 'deploy',
    }),
    undefined,
  )

  assert.equal(
    slackToolArgumentsProblem('resolve_users', { ids: 'U123' }),
    'ids must contain at most 100 Slack user ID strings.',
  )
  assert.equal(
    slackToolArgumentsProblem('resolve_users', { ids: ['C123'] }),
    'ids must contain at most 100 Slack user ID strings.',
  )
  assert.equal(
    slackToolArgumentsProblem('resolve_users', {
      ids: Array.from({ length: 101 }, () => 'U01ABC'),
    }),
    'ids must contain at most 100 Slack user ID strings.',
  )
  assert.equal(
    slackToolArgumentsProblem('resolve_users', { ids: [] }),
    undefined,
  )
  assert.equal(
    slackToolArgumentsProblem('resolve_users', {
      ids: ['U01ABC123', 'W02DEF456'],
    }),
    undefined,
  )
})

test('slackToolArgumentsProblem validates post_message and reply_to_thread', () => {
  const bypass = 'Allow connector-write bypass'

  assert.equal(
    slackToolArgumentsProblem('post_message', {
      channel: 'C123',
      text: 'hello',
    }),
    'Slack writes require the exact user-typed `Allow connector-write bypass` phrase.',
  )
  assert.equal(
    slackToolArgumentsProblem('post_message', {
      authorization_phrase: bypass,
      channel: 'C123',
      text: '   ',
    }),
    'text must contain a message.',
  )
  assert.equal(
    slackToolArgumentsProblem('post_message', {
      authorization_phrase: bypass,
      channel: 'C123',
      confirm_token: 42,
      text: 'hello',
    }),
    'confirm_token must be the preview token string.',
  )
  assert.equal(
    slackToolArgumentsProblem('post_message', {
      authorization_phrase: bypass,
      channel: 'bad',
      text: 'hello',
    }),
    'channel must be a Slack channel ID.',
  )
  assert.equal(
    slackToolArgumentsProblem('post_message', {
      authorization_phrase: bypass,
      channel: 'C123',
      text: 'hello',
    }),
    undefined,
  )
  assert.equal(
    slackToolArgumentsProblem('post_message', {
      authorization_phrase: bypass,
      channel: 'C123',
      confirm_token: 'send-abc',
      text: 'hello',
    }),
    undefined,
  )

  assert.equal(
    slackToolArgumentsProblem('reply_to_thread', {
      authorization_phrase: 'wrong',
      text: 'reply',
      url: 'C123',
    }),
    'Slack writes require the exact user-typed `Allow connector-write bypass` phrase.',
  )
  assert.equal(
    slackToolArgumentsProblem('reply_to_thread', {
      authorization_phrase: bypass,
      text: 'reply',
      ts: 'not-a-ts',
      url: 'C123',
    }),
    'ts must be a Slack timestamp string.',
  )
  assert.equal(
    slackToolArgumentsProblem('reply_to_thread', {
      authorization_phrase: bypass,
      confirm_token: 'send-xyz',
      text: 'reply',
      ts: '1700000000.000100',
      url: 'C123',
    }),
    undefined,
  )
})
