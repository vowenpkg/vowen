import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { GuardEvent } from '../../../.vowen/scripts/guard-stats.mts'

const STATE_SYMBOL = Symbol.for('vowen.test.guardStats.state')
const REPO_ROOT_SYMBOL = Symbol.for('vowen.test.guardStats.repoRoot')

const globals = globalThis as Record<symbol, unknown>
const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-guard-stats-'))
globals[REPO_ROOT_SYMBOL] = tempRepoRoot

interface MockState {
  logs: string[]
}

const state: MockState = {
  logs: [],
}
globals[STATE_SYMBOL] = state

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
import path from 'node:path'
const sym = Symbol.for('vowen.test.guardStats.repoRoot')
export const REPO_ROOT = globalThis[sym]
export function resolveGuardEventsDir(repoRoot) {
  return path.join(repoRoot, '.cache', 'vowen', 'guard-events')
}
`)}`

const loggerMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.guardStats.state')
export function getDefaultLogger() {
  return {
    log(msg) {
      globalThis[sym].logs.push(String(msg))
    },
  }
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/guard-stats.mts')) {
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === './logger/default.mts') {
        return { shortCircuit: true, url: loggerMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
  delete globals[REPO_ROOT_SYMBOL]
})

const { RETRY_WINDOW_MS, aggregate, main, parseEvents } =
  await import('../../../.vowen/scripts/guard-stats.mts')

const guardStatsScriptPath = fileURLToPath(
  new URL('../../../.vowen/scripts/guard-stats.mts', import.meta.url),
)

function eventsDir(): string {
  return path.join(tempRepoRoot, '.cache', 'vowen', 'guard-events')
}

function resetEventsDir(): string {
  const dir = eventsDir()
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return dir
}

test('RETRY_WINDOW_MS is 10 minutes', () => {
  assert.equal(RETRY_WINDOW_MS, 600_000)
})

test('parseEvents parses valid lines and skips blanks, torn JSON, and incomplete records', () => {
  const raw = [
    '',
    '   ',
    '{"ts": 1000, "kind": "block", "hook": "h1", "file": "a.ts"}\r',
    '{torn-json-line',
    '{"ts": "not-a-number", "kind": "block"}',
    '{"ts": 2000}',
    '{"ts": 3000, "kind": ""}',
    '{"ts": 4000, "kind": "notify"}',
  ].join('\n')

  const parsed = parseEvents(raw)
  assert.deepEqual(parsed, [
    { ts: 1000, kind: 'block', hook: 'h1', file: 'a.ts' },
    { ts: 4000, kind: 'notify' },
  ])
})

test('aggregate computes counts, retry suspects, unattributed defaults, and sort order', () => {
  const base = 1_000_000
  const events: GuardEvent[] = [
    // hook-b: 3 blocks on same file (unsorted), 2 within window (one exact boundary) -> 2 retry suspects
    {
      ts: base + RETRY_WINDOW_MS,
      kind: 'block',
      hook: 'hook-b',
      file: 'f1.ts',
    },
    { ts: base, kind: 'block', hook: 'hook-b', file: 'f1.ts' },
    {
      ts: base + RETRY_WINDOW_MS + 1000,
      kind: 'block',
      hook: 'hook-b',
      file: 'f1.ts',
    },
    { ts: base + 5000, kind: 'notify', hook: 'hook-b', file: 'f2.ts' },
    // hook-a: 0 retry suspects, 2 blocks (spaced > RETRY_WINDOW_MS)
    { ts: base, kind: 'block', hook: 'hook-a', file: 'a.ts' },
    {
      ts: base + RETRY_WINDOW_MS + 1,
      kind: 'block',
      hook: 'hook-a',
      file: 'a.ts',
    },
    // hook-c: 0 retry suspects, 1 block (tests tie-breaker on blocks) and no file
    { ts: base, kind: 'block', hook: 'hook-c' },
    // unattributed notify without file
    { ts: base + 10, kind: 'notify' },
  ]

  const stats = aggregate(events)
  assert.deepEqual(stats, [
    {
      hook: 'hook-b',
      blocks: 3,
      notifies: 1,
      files: 2,
      retrySuspects: 2,
    },
    {
      hook: 'hook-a',
      blocks: 2,
      notifies: 0,
      files: 1,
      retrySuspects: 0,
    },
    {
      hook: 'hook-c',
      blocks: 1,
      notifies: 0,
      files: 0,
      retrySuspects: 0,
    },
    {
      hook: '(unattributed)',
      blocks: 0,
      notifies: 1,
      files: 0,
      retrySuspects: 0,
    },
  ])
})

test('main reports empty message when no guard event logs exist', () => {
  rmSync(eventsDir(), { recursive: true, force: true })
  state.logs = []

  const code = main()
  assert.equal(code, 0)
  assert.deepEqual(state.logs, ['guard-stats: no guard events recorded yet.'])
})

test('main reads rotated and active logs and formats table output', t => {
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })
  process.argv = ['node', 'guard-stats.mts']

  const dir = resetEventsDir()
  writeFileSync(
    path.join(dir, 'events.1.jsonl'),
    `${JSON.stringify({ ts: 1000, kind: 'block', hook: 'alpha', file: 'x.ts' })}\n`,
  )
  writeFileSync(
    path.join(dir, 'events.jsonl'),
    `${JSON.stringify({ ts: 2000, kind: 'block', hook: 'alpha', file: 'x.ts' })}\n`,
  )
  state.logs = []

  const code = main()
  assert.equal(code, 0)
  assert.equal(state.logs.length, 4)
  assert.match(state.logs[0]!, /guard-stats: 2 event\(s\)\./)
  assert.equal(state.logs[1], '')
  assert.match(
    state.logs[2]!,
    /hook\s+blocks\s+notify\s+files\s+retry-suspects/,
  )
  assert.match(state.logs[3]!, /alpha\s+2\s+0\s+1\s+1/)
})

test('main prints JSON when --json is in process.argv', t => {
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })
  process.argv = ['node', 'guard-stats.mts', '--json']

  const dir = resetEventsDir()
  writeFileSync(
    path.join(dir, 'events.jsonl'),
    `${JSON.stringify({ ts: 5000, kind: 'notify', hook: 'beta', file: 'y.ts' })}\n`,
  )
  state.logs = []

  const code = main()
  assert.equal(code, 0)
  assert.equal(state.logs.length, 1)
  const parsed = JSON.parse(state.logs[0]!) as {
    events: number
    stats: Array<{ hook: string; notifies: number }>
  }
  assert.equal(parsed.events, 1)
  assert.equal(parsed.stats[0]!.hook, 'beta')
  assert.equal(parsed.stats[0]!.notifies, 1)
})

test('CLI entrypoint responds to --help and --json via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-guard-stats-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(
    process.execPath,
    [guardStatsScriptPath, '--help'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: node \.vowen\/scripts\/guard-stats\.mts/)

  const repoDir = path.join(dir, 'repo')
  const evDir = path.join(repoDir, '.cache', 'vowen', 'guard-events')
  mkdirSync(evDir, { recursive: true })
  writeFileSync(
    path.join(evDir, 'events.jsonl'),
    `${JSON.stringify({ ts: 100, kind: 'block', hook: 'cli-hook', file: 'z.ts' })}\n`,
  )

  const pathsMock = path.join(dir, 'paths.mjs')
  writeFileSync(
    pathsMock,
    `import path from 'node:path'
export const REPO_ROOT = ${JSON.stringify(repoDir)}
export function resolveGuardEventsDir(r) {
  return path.join(r, '.cache', 'vowen', 'guard-events')
}
`,
  )
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/guard-stats.mts') &&
      specifier === './paths.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(pathsMock).href)},
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preload, guardStatsScriptPath, '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  const parsed = JSON.parse(cliRes.stdout) as {
    events: number
    stats: Array<{ hook: string; blocks: number }>
  }
  assert.equal(parsed.events, 1)
  assert.equal(parsed.stats[0]!.hook, 'cli-hook')
  assert.equal(parsed.stats[0]!.blocks, 1)
})
