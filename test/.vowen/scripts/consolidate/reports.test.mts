import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ReportFile } from '../../../../.vowen/scripts/consolidate/reports.mts'

interface LogEntry {
  level: 'fail' | 'log' | 'substep' | 'success'
  message: string
}

interface ReportsMockState {
  logs: LogEntry[]
  repoRoot: string
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/consolidate/reports.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.consolidateReports.mocks')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-consolidate-reports-'),
)

const state: ReportsMockState = {
  logs: [],
  repoRoot: tempRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.consolidateReports.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.consolidateReports.mocks')]
export function getScriptLogger() {
  return {
    fail(message) { state.logs.push({ level: 'fail', message }) },
    log(message) { state.logs.push({ level: 'log', message }) },
    substep(message) { state.logs.push({ level: 'substep', message }) },
    success(message) { state.logs.push({ level: 'success', message }) },
  }
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tempRoot, { force: true, recursive: true })
})

const reportsModule =
  await import('../../../../.vowen/scripts/consolidate/reports.mts')

function resetLogs(): void {
  state.logs = []
}

function reportsDir(): string {
  return path.join(tempRoot, '.claude', 'reports')
}

function writeReport(relToReports: string, mtimeSec?: number): string {
  const full = path.join(reportsDir(), relToReports)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, `# ${relToReports}\n`, 'utf8')
  if (mtimeSec !== undefined) {
    utimesSync(full, mtimeSec, mtimeSec)
  }
  return full
}

function cleanReportsTree(): void {
  rmSync(path.join(tempRoot, '.claude'), { force: true, recursive: true })
}

test('isDatedReportName checks YYYY-MM-DD- and YYYY-MM-DD-HHMM- prefixes', () => {
  assert.equal(
    reportsModule.isDatedReportName('2026-07-26-owner-todo.md'),
    true,
  )
  assert.equal(
    reportsModule.isDatedReportName('2026-07-26-1430-owner-todo.MD'),
    true,
  )
  assert.equal(reportsModule.isDatedReportName('owner-todo.md'), false)
  assert.equal(
    reportsModule.isDatedReportName('2026-7-26-owner-todo.md'),
    false,
  )
})

test('normalizeReportSlug strips date prefixes, save-counter suffixes, and .md extension', () => {
  assert.equal(
    reportsModule.normalizeReportSlug('2026-07-26-owner-todo.md'),
    'owner-todo',
  )
  assert.equal(
    reportsModule.normalizeReportSlug('2026-07-26-1430-owner-todo-12.MD'),
    'owner-todo',
  )
  assert.equal(
    reportsModule.normalizeReportSlug('owner-todo-2.md'),
    'owner-todo',
  )
  assert.equal(reportsModule.normalizeReportSlug('owner-todo.md'), 'owner-todo')
})

test('collectReportFiles walks recursively, skips sync-reaped, non-md files, and broken symlinks', t => {
  cleanReportsTree()
  t.after(cleanReportsTree)

  // Missing directory returns empty list.
  assert.deepEqual(reportsModule.collectReportFiles(reportsDir()), [])

  const rootFile = writeReport('2026-07-26-alpha.md', 1_700_000_000)
  const nestedFile = writeReport('nested/beta.MD', 1_700_000_100)
  writeReport('sync-reaped/reaped.md')
  writeReport('nested/sync-reaped/deep-reaped.md')
  writeReport('notes.txt')
  mkdirSync(path.join(reportsDir(), 'empty-dir'), { recursive: true })
  symlinkSync(
    path.join(reportsDir(), 'does-not-exist.md'),
    path.join(reportsDir(), 'broken.md'),
  )

  const collected = reportsModule
    .collectReportFiles(reportsDir())
    .toSorted((a, b) => a.relPath.localeCompare(b.relPath))

  assert.equal(collected.length, 2)
  assert.deepEqual(
    collected.map(f => ({
      absPath: f.absPath,
      basename: f.basename,
      relPath: f.relPath,
    })),
    [
      {
        absPath: rootFile,
        basename: '2026-07-26-alpha.md',
        relPath: '.claude/reports/2026-07-26-alpha.md',
      },
      {
        absPath: nestedFile,
        basename: 'beta.MD',
        relPath: '.claude/reports/nested/beta.MD',
      },
    ],
  )
  assert.ok(Number.isFinite(collected[0]!.mtimeMs))
})

test('findUndatedReports returns undated entries sorted by relPath', () => {
  const files: ReportFile[] = [
    {
      absPath: '/r/2026-07-26-ok.md',
      basename: '2026-07-26-ok.md',
      mtimeMs: 100,
      relPath: '.claude/reports/2026-07-26-ok.md',
    },
    {
      absPath: '/r/z.md',
      basename: 'z.md',
      mtimeMs: 200,
      relPath: '.claude/reports/z.md',
    },
    {
      absPath: '/r/a/b.md',
      basename: 'b.md',
      mtimeMs: 300,
      relPath: '.claude/reports/a/b.md',
    },
  ]

  assert.deepEqual(
    reportsModule.findUndatedReports(files).map(f => f.relPath),
    ['.claude/reports/a/b.md', '.claude/reports/z.md'],
  )
})

test('findSlugCollisions groups collisions newest-first and sorts groups by slug', () => {
  const files: ReportFile[] = [
    {
      absPath: '/r/unique.md',
      basename: '2026-07-26-unique.md',
      mtimeMs: 100,
      relPath: '.claude/reports/2026-07-26-unique.md',
    },
    {
      absPath: '/r/zeta-old.md',
      basename: '2026-07-25-zeta.md',
      mtimeMs: 100,
      relPath: '.claude/reports/2026-07-25-zeta.md',
    },
    {
      absPath: '/r/zeta-new.md',
      basename: 'zeta-2.md',
      mtimeMs: 500,
      relPath: '.claude/reports/zeta-2.md',
    },
    {
      absPath: '/r/alpha-1.md',
      basename: 'alpha.md',
      mtimeMs: 200,
      relPath: '.claude/reports/alpha.md',
    },
    {
      absPath: '/r/alpha-2.md',
      basename: '2026-07-26-alpha-3.md',
      mtimeMs: 400,
      relPath: '.claude/reports/2026-07-26-alpha-3.md',
    },
  ]

  const collisions = reportsModule.findSlugCollisions(files)
  assert.deepEqual(
    collisions.map(c => ({
      files: c.files.map(f => f.basename),
      slug: c.slug,
    })),
    [
      { files: ['2026-07-26-alpha-3.md', 'alpha.md'], slug: 'alpha' },
      { files: ['zeta-2.md', '2026-07-25-zeta.md'], slug: 'zeta' },
    ],
  )
})

test('main handles clean pass with and without --quiet', t => {
  cleanReportsTree()
  t.after(cleanReportsTree)

  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })

  writeReport('2026-07-26-clean.md')

  resetLogs()
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = undefined
  assert.equal(reportsModule.main(), 0)
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.logs, [
    {
      level: 'success',
      message:
        '[consolidate-reports] no slug collisions, every report is dated.',
    },
  ])

  resetLogs()
  process.argv = ['node', SCRIPT_PATH, '--quiet']
  process.exitCode = undefined
  assert.equal(reportsModule.main(), 0)
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.logs, [])
})

test('main reports slug collisions and undated reports and sets exitCode 1', t => {
  cleanReportsTree()
  t.after(cleanReportsTree)

  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })

  // Collisions only (both files dated so undated is empty).
  writeReport('2026-07-25-triage.md', 1_700_000_000)
  writeReport('2026-07-26-triage-2.md', 1_700_000_500)

  resetLogs()
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = undefined
  assert.equal(reportsModule.main(), 1)
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.logs.some(
      l =>
        l.level === 'fail' && l.message.includes('1 report slug collision(s)'),
    ),
  )
  assert.ok(
    state.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('merge into .claude/reports/2026-07-26-triage-2.md'),
    ),
  )
  assert.equal(
    state.logs.some(l => l.level === 'substep'),
    false,
  )

  // Add an undated unique report so both sections run.
  writeReport('stale-notes.md', 1_700_000_200)
  resetLogs()
  process.exitCode = undefined
  assert.equal(reportsModule.main(), 1)
  assert.equal(process.exitCode, 1)
  assert.deepEqual(
    state.logs.filter(l => l.level === 'substep'),
    [{ level: 'substep', message: '.claude/reports/stale-notes.md' }],
  )
  assert.ok(
    state.logs.some(
      l => l.level === 'fail' && l.message.includes('1 undated report(s)'),
    ),
  )
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reports-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'reports.mts')

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/consolidate\/reports\.mts/,
  )
})
