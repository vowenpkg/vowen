import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  STATUS_ORDER,
  main,
  planningChildItems,
  renderStatusUpdate,
} from '../../../../../.vowen/scripts/notion/status/update.mts'
import type { StatusUpdateInput } from '../../../../../.vowen/scripts/notion/status/update.mts'

const STATUS_UPDATE_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/notion/status/update.mts'),
).href

function captureStdoutSync<T>(
  t: test.TestContext,
  fn: () => T,
): { result: T; stdout: string } {
  const chunks: string[] = []
  const spy = t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      chunks.push(String(chunk))
      return true
    },
  )
  try {
    const result = fn()
    return { result, stdout: chunks.join('') }
  } finally {
    spy.mock.restore()
  }
}

const PERSON_URL = 'user://11111111-2222-3333-4444-555555555555'
const PAGE_ID = '0123456789abcdef0123456789abcdef'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'notion-status-update-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(filePath: string, value: unknown): string {
  writeFileSync(filePath, JSON.stringify(value))
  return filePath
}

test('STATUS_ORDER defines expected group sequence', () => {
  assert.deepEqual(STATUS_ORDER, ['In Progress', 'In Review', 'Todo'])
})

test('renderStatusUpdate formats standup updates in markdown and notion HTML', () => {
  const input: StatusUpdateInput = {
    items: [
      {
        issue: 'ENG-10',
        status: 'In Progress',
        summary: 'Ship [v1] & <verify> "quoted" see ENG-9',
        pullRequests: [
          { number: 101, repository: 'acme/app' },
          { number: 102, repository: 'acme/lib' },
        ],
      },
      {
        status: 'Todo',
        summary: 'PR-only work item',
        pullRequests: [
          { number: 201, repository: 'acme/app' },
          { number: 202, repository: 'acme/app' },
        ],
      },
    ],
    planningDocument: {
      title: 'Q4 [Plan] & <Notes>',
      url: 'https://app.notion.com/doc?a=1&b=2',
    },
  }

  const md = renderStatusUpdate(input, 'markdown')
  assert.equal(
    md,
    [
      '## In Progress',
      '- [ENG-10](https://linear.app/example-org/issue/ENG-10): Ship \\[v1\\] & <verify> "quoted" see [ENG-9](https://linear.app/example-org/issue/ENG-9)',
      '  - [PR #101](https://github.com/acme/app/pull/101)',
      '  - [PR #102](https://github.com/acme/lib/pull/102)',
      '',
      '## Todo',
      '- [PR #201](https://github.com/acme/app/pull/201): PR-only work item',
      '  - [PR #202](https://github.com/acme/app/pull/202)',
      '',
      '## Planning',
      '- [Q4 \\[Plan\\] & <Notes>](https://app.notion.com/doc?a=1&b=2)',
    ].join('\n'),
  )

  const html = renderStatusUpdate(input, 'notion', { layout: 'standup' })
  assert.equal(
    html,
    [
      '<h2>In Progress</h2><ul><li><a href="https://linear.app/example-org/issue/ENG-10">ENG-10</a>: Ship [v1] &amp; &lt;verify&gt; &quot;quoted&quot; see <a href="https://linear.app/example-org/issue/ENG-9">ENG-9</a><ul><li><a href="https://github.com/acme/app/pull/101">PR #101</a></li><li><a href="https://github.com/acme/lib/pull/102">PR #102</a></li></ul></li></ul>',
      '<h2>Todo</h2><ul><li><a href="https://github.com/acme/app/pull/201">PR #201</a>: PR-only work item<ul><li><a href="https://github.com/acme/app/pull/202">PR #202</a></li></ul></li></ul>',
      '\n\n<p><strong>Planning</strong></p><ul><li><a href="https://app.notion.com/doc?a=1&amp;b=2">Q4 [Plan] &amp; &lt;Notes&gt;</a></li></ul>',
    ].join(''),
  )

  // Also test fallback label when called directly with an unvalidated item without issue or PRs.
  const fallback = renderStatusUpdate(
    { items: [{ status: 'In Review', summary: 'Bare summary' }] },
    'markdown',
  )
  assert.equal(
    fallback,
    '## In Review\n- Bare summary'.replace(
      'Bare summary',
      'Work item: Bare summary',
    ),
  )
})

test('renderStatusUpdate formats planning layout and validates personUrl', () => {
  assert.throws(
    () =>
      renderStatusUpdate({ items: [] }, 'markdown', {
        layout: 'planning',
      }),
    /Planning output requires/,
  )
  assert.throws(
    () =>
      renderStatusUpdate({ items: [] }, 'markdown', {
        layout: 'planning',
        personUrl: 'user://invalid',
      }),
    /Planning output requires/,
  )

  const emptyMd = renderStatusUpdate(
    {
      items: [],
      planningDocument: {
        title: 'Ignored in planning',
        url: 'https://app.notion.com/doc',
      },
    },
    'markdown',
    { layout: 'planning', personUrl: PERSON_URL },
  )
  assert.equal(
    emptyMd,
    `## Status\n\n- <mention url="${PERSON_URL}" />\n\n## Plan for the week\n\n- <mention url="${PERSON_URL}" />`,
  )

  const emptyHtml = renderStatusUpdate({ items: [] }, 'notion', {
    layout: 'planning',
    personUrl: PERSON_URL,
  })
  assert.equal(
    emptyHtml,
    `<h2>Status</h2><ul><li><mention url="${PERSON_URL}" /></li></ul><h2>Plan for the week</h2><ul><li><mention url="${PERSON_URL}" /></li></ul>`,
  )

  const populatedInput: StatusUpdateInput = {
    items: [
      { issue: 'ENG-1', status: 'In Progress', summary: 'Active' },
      { issue: 'ENG-2', status: 'In Review', summary: 'Reviewing' },
      { issue: 'ENG-3', status: 'Todo', summary: 'Next' },
    ],
  }
  const populatedMd = renderStatusUpdate(populatedInput, 'markdown', {
    layout: 'planning',
    personUrl: PERSON_URL,
  })
  assert.match(populatedMd, /## Status\n\n- <mention/)
  assert.match(populatedMd, /\n  - \[ENG-1\]/)
  assert.match(populatedMd, /\n  - \[ENG-2\]/)
  assert.match(populatedMd, /## Plan for the week\n\n- <mention/)
  assert.match(populatedMd, /\n  - \[ENG-3\]/)

  const populatedHtml = renderStatusUpdate(populatedInput, 'notion', {
    layout: 'planning',
    personUrl: PERSON_URL,
  })
  assert.match(
    populatedHtml,
    /<h2>Status<\/h2><ul><li><mention[^>]+><\/mention|<ul><li><mention[^>]+ \/><ul><li>/,
  )
  assert.ok(
    populatedHtml.includes(
      `<h2>Status</h2><ul><li><mention url="${PERSON_URL}" /><ul><li>`,
    ),
  )
})

test('planningChildItems strips mention line and two-space indent', () => {
  assert.equal(
    planningChildItems(
      `- <mention url="${PERSON_URL}" />\n  - Item 1\n    - Nested\n`,
    ),
    '- Item 1\n  - Nested',
  )
  assert.equal(planningChildItems(`- <mention url="${PERSON_URL}" />`), '')
})

test('main validates CLI flags and input JSON schema', t => {
  const dir = makeTempDir(t)

  assert.throws(
    () => main(['--format', 'yaml', '--input', 'x.json'], 'standup'),
    /--format must be markdown, notion, or update-json/,
  )
  assert.throws(() => main([], 'standup'), /Pass --input <file.json>/)
  assert.throws(() => main(['--input'], 'standup'), /Pass --input <file.json>/)

  const cases: Array<[unknown, RegExp]> = [
    [null, /Input must be an object with an items array/],
    [{ items: 'not-array' }, /Input must be an object with an items array/],
    [{ items: ['not-object'] }, /Item 1 must be an object/],
    [
      { items: [{ issue: 123, status: 'Todo', summary: 'x' }] },
      /Item 1 has an invalid Linear identifier/,
    ],
    [
      { items: [{ issue: 'bad', status: 'Todo', summary: 'x' }] },
      /Item 1 has an invalid Linear identifier/,
    ],
    [
      { items: [{ issue: 'ENG-1', status: 'Todo', summary: '   ' }] },
      /Item ENG-1 needs a summary/,
    ],
    [{ items: [{ status: 'Todo' }] }, /Item 1 needs a summary/],
    [
      { items: [{ issue: 'ENG-1', status: 'Done', summary: 'x' }] },
      /Item ENG-1 has an unsupported status/,
    ],
    [
      { items: [{ status: 'Done', summary: 'x' }] },
      /Item 1 has an unsupported status/,
    ],
    [
      {
        items: [
          { issue: 'ENG-1', status: 'Todo', summary: 'x', pullRequests: 'bad' },
        ],
      },
      /Item ENG-1 has an invalid pull request/,
    ],
    [
      { items: [{ status: 'Todo', summary: 'x', pullRequests: ['bad'] }] },
      /Item 1 has an invalid pull request/,
    ],
    [
      {
        items: [
          {
            status: 'Todo',
            summary: 'x',
            pullRequests: [{ number: 0, repository: 'acme/app' }],
          },
        ],
      },
      /Item 1 has an invalid pull request/,
    ],
    [
      {
        items: [
          {
            status: 'Todo',
            summary: 'x',
            pullRequests: [{ number: 1.5, repository: 'acme/app' }],
          },
        ],
      },
      /Item 1 has an invalid pull request/,
    ],
    [
      {
        items: [
          {
            status: 'Todo',
            summary: 'x',
            pullRequests: [{ number: 1, repository: 'invalid-repo' }],
          },
        ],
      },
      /Item 1 has an invalid pull request/,
    ],
    [
      { items: [{ status: 'Todo', summary: 'x', pullRequests: [] }] },
      /Item 1 needs a Linear issue or pull request/,
    ],
    [
      { items: [], planningDocument: 'not-object' },
      /Planning document needs a title and Notion URL/,
    ],
    [
      {
        items: [],
        planningDocument: { title: '   ', url: 'https://app.notion.com/p' },
      },
      /Planning document needs a title and Notion URL/,
    ],
    [
      {
        items: [],
        planningDocument: { title: 'Plan', url: 'https://example.com/p' },
      },
      /Planning document needs a title and Notion URL/,
    ],
  ]

  cases.forEach(([payload, pattern], index) => {
    const filePath = writeJson(path.join(dir, `bad-${index}.json`), payload)
    assert.throws(() => main(['--input', filePath], 'standup'), pattern)
  })
})

test('main executes standup, planning, and update-json flows', t => {
  const dir = makeTempDir(t)
  const inputPath = writeJson(path.join(dir, 'input.json'), {
    items: [
      {
        issue: 'ENG-7',
        status: 'In Progress',
        summary: 'Working on tests',
        pullRequests: [{ number: 7, repository: 'acme/repo' }],
      },
      {
        issue: 'ENG-8',
        status: 'Todo',
        summary: 'Queued next',
      },
    ],
    planningDocument: {
      title: 'Weekly Plan',
      url: 'https://app.notion.com/weekly-plan',
    },
  })

  const snapshotPath = path.join(dir, 'snapshot.txt')
  writeFileSync(
    snapshotPath,
    [
      '## Status',
      `<li><mention url="${PERSON_URL}" />`,
      '',
      '- Old status',
      '</li>',
      '',
      '## Plan for the week',
      `<li><mention url="${PERSON_URL}" />`,
      '',
      '- Old plan',
      '</li>',
    ].join('\n'),
  )

  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  // Standup markdown default
  process.argv = ['node', 'update.mts', '--input', inputPath]
  const standupMd = captureStdoutSync(t, () =>
    main(['--input', inputPath], 'standup'),
  )
  assert.deepEqual(standupMd.result, { exitCode: 0 })
  assert.match(standupMd.stdout, /## In Progress/)

  // Standup notion with --json in process.argv
  process.argv = ['node', 'update.mts', '--input', inputPath, '--json']
  const jsonStandup = main(
    ['--input', inputPath, '--format', 'notion'],
    'standup',
  )
  assert.equal(jsonStandup.exitCode, 0)
  assert.match(
    String((jsonStandup.data as { output: string }).output),
    /<h2>In Progress<\/h2>/,
  )

  // Standup rejects update-json
  assert.throws(
    () => main(['--input', inputPath, '--format', 'update-json'], 'standup'),
    /update-json supports planning pages only/,
  )

  // Planning rejects missing or flag-like required arguments
  assert.throws(
    () => main(['--input', inputPath], 'planning'),
    /Missing --person/,
  )
  assert.throws(
    () => main(['--input', inputPath, '--person', '--page-id'], 'planning'),
    /Missing --person/,
  )
  assert.throws(
    () => main(['--input', inputPath, '--format', 'update-json'], 'planning'),
    /Missing --page-snapshot/,
  )

  // Planning markdown without --json
  process.argv = ['node', 'update.mts', '--input', inputPath]
  const planningMd = captureStdoutSync(t, () =>
    main(['--input', inputPath, '--person', PERSON_URL], 'planning'),
  )
  assert.deepEqual(planningMd.result, { exitCode: 0 })
  assert.match(planningMd.stdout, /## Plan for the week/)

  // Planning update-json without --json (logs JSON string)
  const updateArgs = [
    '--input',
    inputPath,
    '--format',
    'update-json',
    '--page-snapshot',
    snapshotPath,
    '--page-id',
    PAGE_ID,
    '--person',
    PERSON_URL,
  ]
  const updateJsonRun = captureStdoutSync(t, () => main(updateArgs, 'planning'))
  assert.deepEqual(updateJsonRun.result, { exitCode: 0 })
  const loggedUpdate = JSON.parse(updateJsonRun.stdout) as {
    page_id: string
    command: string
    content_updates: Array<{ old_str: string; new_str: string }>
  }
  assert.equal(loggedUpdate.page_id, PAGE_ID)
  assert.equal(loggedUpdate.command, 'update_content')
  assert.equal(loggedUpdate.content_updates.length, 2)

  // Planning update-json with --json in process.argv
  process.argv = ['node', 'update.mts', ...updateArgs, '--json']
  const jsonUpdate = main(updateArgs, 'planning')
  assert.equal(jsonUpdate.exitCode, 0)
  assert.equal((jsonUpdate.data as { page_id: string }).page_id, PAGE_ID)
})

test('runStatusUpdate executes main via runMain', t => {
  const dir = makeTempDir(t)
  const inputPath = writeJson(path.join(dir, 'run.json'), {
    items: [{ issue: 'ENG-99', status: 'Todo', summary: 'Run via wrapper' }],
  })
  const runnerPath = path.join(dir, 'run-wrapper.mjs')
  writeFileSync(
    runnerPath,
    `import { runStatusUpdate } from ${JSON.stringify(STATUS_UPDATE_URL)}
runStatusUpdate('standup')
`,
  )

  const run = spawnSync(process.execPath, [runnerPath, '--input', inputPath], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /ENG-99/)
})
