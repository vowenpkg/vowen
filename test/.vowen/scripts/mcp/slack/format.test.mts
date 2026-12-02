import assert from 'node:assert/strict'
import test from 'node:test'

import {
  collectUserIds,
  parseSlackArgumentsRef,
  parseSlackRef,
  permalinkTsToApiTs,
  renderMrkdwn,
  renderThread,
} from '../../../../../.vowen/scripts/mcp/slack/format.mts'

test('permalinkTsToApiTs converts permalink timestamps idempotently', () => {
  assert.equal(permalinkTsToApiTs('p1788519936685169'), '1788519936.685169')
  assert.equal(permalinkTsToApiTs('1788519936685169'), '1788519936.685169')
  assert.equal(permalinkTsToApiTs('1788519936.685169'), '1788519936.685169')
  assert.equal(permalinkTsToApiTs('p1788519936.685169'), '1788519936.685169')
  assert.equal(permalinkTsToApiTs('1234567890'), '1234567890')
  assert.equal(permalinkTsToApiTs('p12345'), '12345')
})

function nullProtoRef(channel: string, ts: string) {
  return Object.assign(Object.create(null), { channel, ts })
}

test('parseSlackRef parses Slack permalinks and rejects invalid URLs', () => {
  assert.equal(parseSlackRef(''), undefined)
  assert.equal(parseSlackRef('   '), undefined)

  assert.deepEqual(
    parseSlackRef(
      '  https://acme.slack.com/archives/c012abc/p1788519936685169  ',
    ),
    nullProtoRef('C012ABC', '1788519936.685169'),
  )

  assert.deepEqual(
    parseSlackRef(
      'https://acme.slack.com/archives/C012ABC/p1788519936685169?thread_ts=1788519900.123456&cid=C012ABC',
    ),
    nullProtoRef('C012ABC', '1788519900.123456'),
  )

  assert.equal(
    parseSlackRef(
      'https://acme.slack.com/archives/C012ABC/p1788519936685169?thread_ts=not-a-ts',
    ),
    undefined,
  )
  assert.equal(
    parseSlackRef('http://acme.slack.com/archives/C012ABC/p1788519936685169'),
    undefined,
  )
  assert.equal(
    parseSlackRef(
      'https://evil.example.com/archives/C012ABC/p1788519936685169',
    ),
    undefined,
  )
  assert.equal(
    parseSlackRef('https://acme.slack.com/client/T123/C012ABC'),
    undefined,
  )
})

test('parseSlackRef parses channel and ts pairs', () => {
  assert.deepEqual(
    parseSlackRef('c012abc', { ts: '1788519936.685169' }),
    nullProtoRef('C012ABC', '1788519936.685169'),
  )
  assert.deepEqual(
    parseSlackRef('C012ABC', { ts: 'p1788519936685169' }),
    nullProtoRef('C012ABC', '1788519936.685169'),
  )

  assert.equal(parseSlackRef('C012ABC'), undefined)
  assert.equal(parseSlackRef('C012ABC', { ts: 'invalid' }), undefined)
  assert.equal(parseSlackRef('12345', { ts: '1788519936.685169' }), undefined)
})

test('parseSlackArgumentsRef extracts url and optional ts from tool arguments', () => {
  assert.deepEqual(
    parseSlackArgumentsRef({
      url: 'https://acme.slack.com/archives/C012ABC/p1788519936685169',
    }),
    nullProtoRef('C012ABC', '1788519936.685169'),
  )

  assert.deepEqual(
    parseSlackArgumentsRef({
      url: 'C012ABC',
      ts: '1788519936.685169',
    }),
    nullProtoRef('C012ABC', '1788519936.685169'),
  )

  assert.equal(parseSlackArgumentsRef({}), undefined)
})

test('renderMrkdwn formats user mentions, channel mentions, and links', () => {
  const names = new Map<string, string>([
    ['U123', 'alice'],
    ['W456', 'bob'],
  ])

  const input =
    'Hi <@U123> and <@W456|Robert> and <@U999> in <#C111|general>, <#G222>, <#C333|> — see <https://example.com|docs>, <https://example.com/raw>, <https://example.com/empty|>'
  assert.equal(
    renderMrkdwn(input, { names }),
    'Hi @alice and @bob and @U999 in #general, #G222, #C333 — see [docs](https://example.com), https://example.com/raw, https://example.com/empty',
  )

  assert.equal(renderMrkdwn('Ping <@U123>'), 'Ping @U123')
})

test('collectUserIds deduplicates authors and mentioned user IDs', () => {
  const ids = collectUserIds([
    { user: 'U1', text: 'Hello <@U2> and <@W3|bob>' },
    { user: 'U2', text: '<@U1> again' },
    { text: undefined },
    {},
  ])
  assert.deepEqual(ids, ['U1', 'U2', 'W3'])
})

test('renderThread formats messages and handles empty lists', () => {
  assert.equal(renderThread([]), '')
  assert.equal(
    renderThread([
      { author: 'alice', ts: '1700000000.000100', text: 'first' },
      { author: 'bob', ts: '1700000001.000200', text: 'second' },
    ]),
    'alice (1700000000.000100):\nfirst\n\nbob (1700000001.000200):\nsecond',
  )
})
