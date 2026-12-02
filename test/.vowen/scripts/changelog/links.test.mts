import assert from 'node:assert/strict'
import test from 'node:test'

import {
  changelogRepoUrl,
  extractChangelogLinks,
  verifyChangelogLinks,
} from '../../../../.vowen/scripts/changelog/links.mts'

test('changelogRepoUrl normalizes GitHub HTTPS and SSH URLs', () => {
  assert.equal(changelogRepoUrl(undefined), undefined)
  assert.equal(changelogRepoUrl(''), undefined)
  assert.equal(changelogRepoUrl('https://gitlab.com/org/repo.git'), undefined)
  assert.equal(
    changelogRepoUrl('https://github.com/org/repo.git'),
    'https://github.com/org/repo',
  )
  assert.equal(
    changelogRepoUrl('git@github.com:org/repo.git'),
    'https://github.com/org/repo',
  )
  assert.equal(
    changelogRepoUrl('https://github.com/org/repo'),
    'https://github.com/org/repo',
  )
})

test('extractChangelogLinks deduplicates URLs and strips trailing punctuation', () => {
  assert.deepEqual(extractChangelogLinks('No links here.'), [])
  assert.deepEqual(
    extractChangelogLinks(
      'See [home](https://example.com/a), http://example.com/b., https://example.com/a; and (https://example.com/c)).',
    ),
    ['https://example.com/a', 'http://example.com/b', 'https://example.com/c'],
  )
})

test('verifyChangelogLinks checks HEAD, falls back to GET on 405, reports 404 and errors', async t => {
  const calls: Array<{ method: string | undefined; url: string }> = []

  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ method: init?.method, url })
      if (url.endsWith('/ok')) {
        return new Response(null, { status: 200 })
      }
      if (url.endsWith('/405-ok')) {
        return new Response(null, {
          status: init?.method === 'HEAD' ? 405 : 200,
        })
      }
      if (url.endsWith('/405-404')) {
        return new Response(null, {
          status: init?.method === 'HEAD' ? 405 : 404,
        })
      }
      if (url.endsWith('/missing')) {
        return new Response(null, { status: 404 })
      }
      throw new Error('network error')
    },
  )

  assert.deepEqual(await verifyChangelogLinks('no links'), [])
  assert.equal(calls.length, 0)

  const broken = await verifyChangelogLinks(
    [
      'https://example.test/ok',
      'https://example.test/405-ok',
      'https://example.test/405-404',
      'https://example.test/missing',
      'https://example.test/boom',
    ].join(' '),
  )

  assert.deepEqual(broken, [
    { status: '404', url: 'https://example.test/405-404' },
    { status: '404', url: 'https://example.test/missing' },
    { status: 'network error', url: 'https://example.test/boom' },
  ])

  assert.deepEqual(calls, [
    { method: 'HEAD', url: 'https://example.test/ok' },
    { method: 'HEAD', url: 'https://example.test/405-ok' },
    { method: 'GET', url: 'https://example.test/405-ok' },
    { method: 'HEAD', url: 'https://example.test/405-404' },
    { method: 'GET', url: 'https://example.test/405-404' },
    { method: 'HEAD', url: 'https://example.test/missing' },
    { method: 'HEAD', url: 'https://example.test/boom' },
  ])
})

test('verifyChangelogLinks aborts slow requests via timeout timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(
    globalThis,
    'fetch',
    (_input: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'))
        })
      }),
  )

  const pending = verifyChangelogLinks('https://example.test/slow')
  t.mock.timers.tick(10_000)
  const broken = await pending

  assert.deepEqual(broken, [
    { status: 'aborted', url: 'https://example.test/slow' },
  ])
})
