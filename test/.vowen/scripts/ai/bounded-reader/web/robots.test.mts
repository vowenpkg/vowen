import assert from 'node:assert/strict'
import test from 'node:test'

import {
  READER_USER_AGENT,
  readerRobotsAllow,
} from '../../../../../../.vowen/scripts/ai/bounded-reader/web/robots.mts'

test('READER_USER_AGENT matches VowenReader', () => {
  assert.equal(READER_USER_AGENT, 'VowenReader')
})

test('readerRobotsAllow parses groups, comments, empty rules, and unknown directives', () => {
  const robots = [
    '# Leading comment and orphan directive before user-agent',
    'Disallow: /orphan',
    'not a directive',
    '',
    'User-agent: OtherBot # ignored comment',
    'Disallow: /',
    '',
    'User-agent: *',
    'Crawl-delay: 5',
    'Disallow:',
    'Disallow: /private',
  ].join('\r\n')

  assert.equal(readerRobotsAllow(robots, 'https://example.com/public'), true)
  assert.equal(readerRobotsAllow(robots, 'https://example.com/private'), false)
  assert.equal(readerRobotsAllow(robots, 'https://example.com/orphan'), true)
})

test('readerRobotsAllow selects most specific matching user-agent group(s)', () => {
  const onlyOther = `
User-agent: Googlebot
Disallow: /
`
  assert.equal(readerRobotsAllow(onlyOther, 'https://example.com/docs'), true)

  const multiAgents = `
User-agent: *
Disallow: /

User-agent: FooBot
User-agent: Vowen
Disallow: /vowen-partial

User-agent: VowenReader
Disallow: /exact-blocked

User-agent: VowenReader
Allow: /exact-blocked/ok
`
  assert.equal(
    readerRobotsAllow(multiAgents, 'https://example.com/vowen-partial'),
    true,
  )
  assert.equal(
    readerRobotsAllow(multiAgents, 'https://example.com/exact-blocked'),
    false,
  )
  assert.equal(
    readerRobotsAllow(multiAgents, 'https://example.com/exact-blocked/ok'),
    true,
  )
})

test('readerRobotsAllow resolves longest match and allow-wins-ties', () => {
  const robots = `
User-agent: *
Allow: /docs/public
Disallow: /docs
Disallow: /tie
Allow: /tie
Allow: /tie2
Disallow: /tie2
Disallow: /deep/secret
Allow: /deep
`
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/docs/public/intro'),
    true,
  )
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/docs/other'),
    false,
  )
  assert.equal(readerRobotsAllow(robots, 'https://example.com/tie'), true)
  assert.equal(readerRobotsAllow(robots, 'https://example.com/tie2'), true)
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/deep/secret/key'),
    false,
  )
})

test('readerRobotsAllow handles wildcards, anchors, query strings, percent-encoding, and non-ASCII', () => {
  const robots = `
User-agent: *
Disallow: /search?q=secret
Disallow: /files/*.pdf$
Disallow: /exact$
Disallow: /mid*end
Disallow: /caf%65/%2f
Disallow: /naïve
`
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/search?q=secret'),
    false,
  )
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/search?q=public'),
    true,
  )
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/files/report.pdf'),
    false,
  )
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/files/report.pdf?v=1'),
    true,
  )
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/files/.pdf'),
    false,
  )
  assert.equal(readerRobotsAllow(robots, 'https://example.com/exact'), false)
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/exact/more'),
    true,
  )
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/mid/part/end/more'),
    false,
  )
  assert.equal(readerRobotsAllow(robots, 'https://example.com/mid/part'), true)
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/cafe/%2Fitem'),
    false,
  )
  assert.equal(
    readerRobotsAllow(robots, 'https://example.com/na%C3%AFve/page'),
    false,
  )
})
