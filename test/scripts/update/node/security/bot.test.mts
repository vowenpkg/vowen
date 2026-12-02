import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { runBot } from '../../../../../scripts/update/node/security/bot.mts'
import { BOT_RUN_STATES } from '../../../../../scripts/update/node/security/state.mts'

const INDEX_JSON = JSON.stringify([
  { version: 'v26.15.1', date: '2026-12-17', lts: 'Lithium', security: true },
])

const UPCOMING_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><item>
  <title><![CDATA[Wednesday, December 23, 2026 Security Releases]]></title>
  <link>https://nodejs.org/en/blog/vulnerability/dec-23-2026</link>
  <pubDate>Wed, 16 Dec 2026 00:00:00 GMT</pubDate>
</item></channel></rss>`

const UPCOMING_MD = `The Node.js project will release new versions of the 26.x release line on or shortly after Wednesday, December 23, 2026.`

test('runBot creates reminder issue and deduplicates release-day polling comments', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'node-sec-bot-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, '.node-version'), '26.15.1\n')

  const issues: Array<{
    number: number
    title: string
    body: string
    html_url: string
  }> = []
  const comments: Array<{ body: string }> = []
  const github = async <T,>(
    method: string,
    apiPath: string,
    body?: unknown,
  ) => {
    if (method === 'GET' && apiPath.includes('/issues?')) {
      return { status: 200, data: issues as unknown as T }
    }
    if (method === 'POST' && apiPath.endsWith('/issues')) {
      const b = body as { title: string; body: string }
      const created = {
        number: 42,
        title: b.title,
        body: b.body,
        html_url: 'https://github.com/o/r/issues/42',
      }
      issues.push(created)
      return { status: 201, data: created as unknown as T }
    }
    if (method === 'PATCH' && apiPath.includes('/issues/42')) {
      const b = body as { title: string; body: string }
      issues[0]!.title = b.title
      issues[0]!.body = b.body
      return { status: 200, data: issues[0] as unknown as T }
    }
    if (method === 'GET' && apiPath.endsWith('/comments?per_page=100')) {
      return { status: 200, data: comments as unknown as T }
    }
    if (method === 'POST' && apiPath.endsWith('/comments')) {
      comments.push(body as { body: string })
      return { status: 201, data: body as unknown as T }
    }
    return { status: 200, data: {} as T }
  }

  const fetchText = async (url: string) => {
    if (url.includes('index.json')) {
      return INDEX_JSON
    }
    if (url.includes('vulnerability.xml')) {
      return UPCOMING_RSS
    }
    if (url.includes('schedule.json')) {
      return '{}'
    }
    return UPCOMING_MD
  }

  const r1 = await runBot(
    ['--root', root, '--repo', 'o/r', '--today', '2026-12-17', '--json'],
    { fetchText, github, token: 'tok' },
  )
  assert.equal(r1.result.state, BOT_RUN_STATES.REMINDER_SYNCED)
  assert.equal(r1.result.issueNumber, 42)
  assert.equal(comments.length, 0)

  const r2 = await runBot(
    ['--root', root, '--repo', 'o/r', '--today', '2026-12-23', '--json'],
    { fetchText, github, token: 'tok' },
  )
  assert.equal(r2.result.state, BOT_RUN_STATES.POLLING_NOTED)
  assert.equal(comments.length, 1)

  // Second poll on the same day must not post a duplicate comment.
  await runBot(
    ['--root', root, '--repo', 'o/r', '--today', '2026-12-23', '--json'],
    { fetchText, github, token: 'tok' },
  )
  assert.equal(comments.length, 1)
})

test('runBot opens PR on update and falls back to issue if workflows permission is missing', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'node-sec-pr-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, '.node-version'), '26.12.0\n')

  const gitCalls: string[][] = []
  let pushStderr = ''
  let pushStatus = 0
  let sameAsRemote = false
  let prPostBody: Record<string, unknown> | undefined
  const github = async <T,>(
    method: string,
    apiPath: string,
    body?: unknown,
  ) => {
    if (method === 'GET' && apiPath === '/repos/o/r') {
      return { status: 200, data: { default_branch: 'main' } as unknown as T }
    }
    if (method === 'GET' && apiPath.includes('/pulls?')) {
      return { status: 200, data: [] as unknown as T }
    }
    if (method === 'GET' && apiPath === '/repos/o/r/pulls/99') {
      return {
        status: 200,
        data: {
          number: 99,
          mergeable: true,
          mergeable_state: 'clean',
        } as unknown as T,
      }
    }
    if (method === 'GET' && apiPath.includes('/issues?')) {
      return { status: 200, data: [] as unknown as T }
    }
    if (method === 'POST' && apiPath.endsWith('/pulls')) {
      prPostBody = body as Record<string, unknown>
      return {
        status: 201,
        data: {
          number: 99,
          html_url: 'https://github.com/o/r/pull/99',
        } as unknown as T,
      }
    }
    if (method === 'POST' && apiPath.endsWith('/issues')) {
      return {
        status: 201,
        data: {
          number: 100,
          html_url: 'https://github.com/o/r/issues/100',
        } as unknown as T,
      }
    }
    return { status: 200, data: {} as T }
  }

  const fetchText = async (url: string) => {
    if (url.includes('index.json')) {
      return INDEX_JSON
    }
    if (url.includes('vulnerability.xml')) {
      return '<rss></rss>'
    }
    return '{}'
  }

  const mockGit = (args: readonly string[]) => {
    gitCalls.push([...args])
    if (args.includes('push')) {
      return { status: pushStatus, stdout: '', stderr: pushStderr }
    }
    if (args.includes('--cached') && args.includes('--quiet')) {
      return { status: 1, stdout: '', stderr: '' }
    }
    if (args.includes('FETCH_HEAD') && args.includes('--quiet')) {
      return { status: sameAsRemote ? 0 : 1, stdout: '', stderr: '' }
    }
    return { status: 0, stdout: '', stderr: '' }
  }

  const prRes = await runBot(
    ['--root', root, '--repo', 'o/r', '--today', '2026-12-17', '--json'],
    { fetchText, github, token: 'tok', git: mockGit },
  )
  assert.equal(prRes.result.state, BOT_RUN_STATES.PR_SYNCED)
  assert.equal(prRes.result.prNumber, 99)
  assert.equal(prRes.result.mergeable, true)
  assert.equal(prRes.result.mergeableState, 'clean')
  assert.equal(prRes.result.skippedPush, false)
  assert.equal(prPostBody?.['draft'], false)
  assert.equal(prPostBody?.['maintainer_can_modify'], true)
  assert.ok(
    gitCalls.some(
      c => c.includes('push') && c.some(a => a.includes('.extraheader=')),
    ),
  )
  assert.equal(
    readFileSync(path.join(root, '.node-version'), 'utf8'),
    '26.15.1\n',
  )

  sameAsRemote = true
  writeFileSync(path.join(root, '.node-version'), '26.12.0\n')
  const skipRes = await runBot(
    ['--root', root, '--repo', 'o/r', '--today', '2026-12-17', '--json'],
    { fetchText, github, token: 'tok', git: mockGit },
  )
  assert.equal(skipRes.result.skippedPush, true)

  sameAsRemote = false
  writeFileSync(path.join(root, '.node-version'), '26.12.0\n')
  pushStatus = 1
  pushStderr =
    'refusing to allow a GitHub App to create or update workflow without `workflows` permission'
  const fallbackRes = await runBot(
    ['--root', root, '--repo', 'o/r', '--today', '2026-12-17', '--json'],
    { fetchText, github, token: 'tok', git: mockGit },
  )
  assert.equal(fallbackRes.result.state, BOT_RUN_STATES.FALLBACK_ISSUE_NOTIFIED)
  assert.equal(fallbackRes.result.issueNumber, 100)
})
