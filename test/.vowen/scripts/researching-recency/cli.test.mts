import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  main,
  parseArgs,
  run,
} from '../../../../.vowen/scripts/researching-recency/cli.mts'
import { ADAPTERS } from '../../../../.vowen/scripts/researching-recency/lib/fetch.mts'
import {
  BADGE_PREFIX,
  EVIDENCE_CLOSE,
  EVIDENCE_OPEN,
  FOOTER_CLOSE,
  FOOTER_OPEN,
} from '../../../../.vowen/scripts/researching-recency/lib/markers.mts'
import type {
  SourceItem,
  SourceName,
} from '../../../../.vowen/scripts/researching-recency/lib/types.mts'

const CLI_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/researching-recency/cli.mts',
    import.meta.url,
  ),
)

function mockAllAdapters(
  t: test.TestContext,
  overrides: Partial<Record<SourceName, SourceItem[]>> = {},
): void {
  for (const [source, adapter] of Object.entries(ADAPTERS)) {
    if (!adapter) {
      continue
    }
    const items = overrides[source as SourceName] ?? []
    t.mock.method(adapter, 'fetch', async () => ({
      source: source as SourceName,
      status: 'ok' as const,
      items,
    }))
  }
}

function makeItem(
  source: SourceName,
  itemId: string,
  title: string,
): SourceItem {
  return {
    itemId,
    source,
    title,
    body: title,
    url: `https://example.com/${source}/${itemId}`,
    publishedAt: new Date().toISOString(),
    engagement: { stars: 100, points: 100 },
    snippet: title,
    metadata: {},
  }
}

test('parseArgs handles positional topic, inline/space flags, defaults, and trailing flag', () => {
  const defaults = parseArgs(['rolldown', 'ignored-second-positional'])
  assert.equal(defaults.topic, 'rolldown')
  assert.equal(defaults.emit, 'compact')
  assert.equal(defaults.days, 30)
  assert.equal(defaults.depth, 'default')
  assert.equal(defaults.search, undefined)
  assert.equal(defaults.planArg, undefined)
  assert.equal(defaults.webFile, undefined)

  const inline = parseArgs([
    '--emit=compact',
    '--days=14',
    '--depth=deep',
    '--search=github, hackernews, , reddit',
    '--plan={"subqueries":[]}',
    '--web-file=/tmp/web.json',
    '--save-dir=/tmp/out',
    '--unknown=val',
    'oxc',
  ])
  assert.deepEqual(inline, {
    topic: 'oxc',
    emit: 'compact',
    days: 14,
    depth: 'deep',
    search: ['github', 'hackernews', 'reddit'],
    planArg: '{"subqueries":[]}',
    webFile: '/tmp/web.json',
    saveDir: '/tmp/out',
  })

  const spaced = parseArgs([
    'vite',
    '--emit',
    'compact',
    '--days',
    'not-a-number',
    '--depth',
    'quick',
    '--search',
    'github,web',
    '--plan',
    '/tmp/plan.json',
    '--web-file',
    '/tmp/hits.json',
    '--save-dir',
    '/tmp/save',
    '--unknown-spaced',
    'ignored',
  ])
  assert.deepEqual(spaced, {
    topic: 'vite',
    emit: 'compact',
    days: 30,
    depth: 'quick',
    search: ['github', 'web'],
    planArg: '/tmp/plan.json',
    webFile: '/tmp/hits.json',
    saveDir: '/tmp/save',
  })

  const trailing = parseArgs(['biome', '--emit'])
  assert.equal(trailing.topic, 'biome')
  assert.equal(trailing.emit, '')
})

test('run rejects when no topic is provided', async () => {
  await assert.rejects(() => run([]), /no topic given/)
})

test('run executes default plan, folds web hits, dedupes, and writes raw brief', async t => {
  const saveDir = mkdtempSync(path.join(os.tmpdir(), 'rr-cli-run-'))
  t.after(() => rmSync(saveDir, { recursive: true, force: true }))

  mockAllAdapters(t, {
    github: [
      makeItem('github', 'gh-1', 'Rolldown bundler release notes'),
      makeItem('github', 'gh-2', 'Rolldown bundler release notes'),
    ],
  })

  const webFile = path.join(saveDir, 'web.json')
  writeFileSync(
    webFile,
    JSON.stringify([
      {
        title: 'Rolldown official docs',
        url: 'https://rolldown.rs/guide',
        snippet: 'Rolldown bundler documentation and benchmarks',
      },
    ]),
  )

  const output = await run([
    'Rolldown v1.0!',
    '--depth=quick',
    '--days=7',
    '--search=github,web',
    `--web-file=${webFile}`,
    `--save-dir=${saveDir}`,
  ])

  assert.ok(output.startsWith(BADGE_PREFIX))
  assert.ok(output.includes(EVIDENCE_OPEN))
  assert.ok(output.includes(EVIDENCE_CLOSE))
  assert.ok(output.includes(FOOTER_OPEN))
  assert.ok(output.includes(FOOTER_CLOSE))
  assert.ok(output.includes('Rolldown bundler release notes'))
  assert.ok(output.includes('Rolldown official docs'))

  const expectedSaved = path.join(saveDir, 'rolldown-v10-raw.md')
  assert.equal(existsSync(expectedSaved), true)
  assert.equal(readFileSync(expectedSaved, 'utf8'), output)
})

test('run resolves inline JSON --plan, file --plan, empty --web-file, and punctuation topic slug', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rr-cli-plan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mockAllAdapters(t, {
    hackernews: [makeItem('hackernews', 'hn-1', 'Oxlint speed benchmarks')],
  })

  const emptyWebFile = path.join(dir, 'empty-web.json')
  writeFileSync(emptyWebFile, '[]')

  const inlineOutput = await run([
    '!!!',
    '--depth=unknown-depth',
    `--plan=${JSON.stringify({
      subqueries: [
        {
          label: 'hn',
          searchQuery: 'oxlint',
          sources: ['hackernews'],
        },
      ],
    })}`,
    `--web-file=${emptyWebFile}`,
    `--save-dir=${dir}`,
  ])
  assert.ok(inlineOutput.includes('Oxlint speed benchmarks'))
  assert.equal(existsSync(path.join(dir, 'research-raw.md')), true)

  const planFile = path.join(dir, 'plan.json')
  writeFileSync(
    planFile,
    JSON.stringify({
      subqueries: [
        {
          label: 'gh',
          searchQuery: 'oxlint',
          sources: ['github'],
        },
      ],
    }),
  )
  const fileOutput = await run([
    'oxlint',
    `--plan=${planFile}`,
    `--save-dir=${dir}`,
  ])
  assert.ok(fileOutput.includes(BADGE_PREFIX))
  assert.equal(existsSync(path.join(dir, 'oxlint-raw.md')), true)
})

test('main logs rendered output on success and logs error + sets exitCode on failure', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rr-cli-main-'))
  const origArgv = process.argv
  const origExitCode = process.exitCode
  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []

  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })
  t.after(() => {
    process.argv = origArgv
    process.exitCode = origExitCode
    rmSync(dir, { recursive: true, force: true })
  })

  mockAllAdapters(t)

  process.exitCode = undefined
  process.argv = [
    process.execPath,
    CLI_PATH,
    'rolldown',
    '--search=web',
    `--save-dir=${dir}`,
  ]
  await main()
  assert.equal(process.exitCode, undefined)
  assert.ok(stdoutChunks.join('').includes(BADGE_PREFIX))

  process.exitCode = undefined
  process.argv = [process.execPath, CLI_PATH]
  await main()
  assert.equal(process.exitCode, 1)
  assert.match(stderrChunks.join(''), /researching-recency failed:/)
})

test('CLI subprocess handles --help and executes with mocked fetch hook', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rr-cli-subproc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const help = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(
    help.stdout,
    /Usage: node \.vowen\/scripts\/researching-recency\/cli\.mts/,
  )

  const hookPath = path.join(dir, 'mock-fetch-hook.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/researching-recency/lib/fetch.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const ADAPTERS = {}
          export async function fetchAll() {
            return {
              streams: new Map(),
              results: [{ source: 'github', status: 'ok', items: [] }],
            }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const runResult = spawnSync(
    process.execPath,
    [
      '--import',
      hookPath,
      CLI_PATH,
      'rolldown',
      '--search=github',
      `--save-dir=${dir}`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(runResult.status, 0, runResult.stderr)
  assert.ok(runResult.stdout.includes(BADGE_PREFIX))
  assert.equal(existsSync(path.join(dir, 'rolldown-raw.md')), true)
})
