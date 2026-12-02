import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as PrInventoryModule from '../../../../.vowen/scripts/reports/pr-inventory.mts'
import { reportHref as realReportHref } from '../../../../.vowen/scripts/reports/url.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface PrInventoryMockState {
  ensureReportsServer: boolean
  isMainModule: boolean
  logs: LogEntry[]
  reportsDir: string
  runMainCalls: Array<{ fn: () => Promise<number>; meta: unknown }>
}

const MOCK_KEY = Symbol.for('vowen.reports.prInventory.test.mocks')
const mockState: PrInventoryMockState = {
  ensureReportsServer: true,
  isMainModule: true,
  logs: [],
  reportsDir: path.join(os.tmpdir(), 'vowen-pr-inventory-uninitialized'),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const PR_INVENTORY_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/reports/pr-inventory.mts',
    import.meta.url,
  ),
)
const PR_INVENTORY_URL = pathToFileURL(PR_INVENTORY_PATH).href
const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const IS_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/main/run.mts',
)
const SCRIPT_OUT_URL = resolveUrl(
  '../../../../.vowen/scripts/process/script-output.mts',
)
const REPORT_URL = resolveUrl('../../../../.vowen/scripts/reports/url.mts')
const REPORT_PATH_URL = resolveUrl(
  '../../../../.vowen/scripts/spend/report/path.mts',
)
const SERVE_REPORTS_URL = resolveUrl(
  '../../../../.vowen/scripts/serve/reports.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PR_INVENTORY_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:pr-inv-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:pr-inv-run-main' }
      }
      if (resolved.url === SCRIPT_OUT_URL) {
        return { shortCircuit: true, url: 'mock:pr-inv-script-output' }
      }
      if (resolved.url === REPORT_URL) {
        return { shortCircuit: true, url: 'mock:pr-inv-report-url' }
      }
      if (resolved.url === REPORT_PATH_URL) {
        return { shortCircuit: true, url: 'mock:pr-inv-report-path' }
      }
      if (resolved.url === SERVE_REPORTS_URL) {
        return { shortCircuit: true, url: 'mock:pr-inv-serve-reports' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:pr-inv-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.reports.prInventory.test.mocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:pr-inv-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.reports.prInventory.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:pr-inv-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.reports.prInventory.test.mocks')]
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:pr-inv-report-url') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { reportHref as realReportHref } from ${JSON.stringify(REPORT_URL)}
          const state = globalThis[Symbol.for('vowen.reports.prInventory.test.mocks')]
          export function reportHref(target) {
            return realReportHref(target, state.reportsDir)
          }
        `,
      }
    }
    if (url === 'mock:pr-inv-report-path') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.reports.prInventory.test.mocks')]
          export function vowenReportPath(scriptName) {
            return path.join(state.reportsDir, scriptName, 'index.html')
          }
        `,
      }
    }
    if (url === 'mock:pr-inv-serve-reports') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.reports.prInventory.test.mocks')]
          export async function ensureReportsServer() {
            return state.ensureReportsServer
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const prInventory = (await import(PR_INVENTORY_URL)) as typeof PrInventoryModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupReportDir(t: test.TestContext): {
  dir: string
  reportDir: string
  inventoryPath: string
  observationsPath: string
  actionSummaryPath: string
  indexPath: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pr-inventory-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const reportDir = path.join(dir, 'pr-inventory', 'example-org')
  mkdirSync(reportDir, { recursive: true })
  mockState.reportsDir = dir
  mockState.logs = []
  mockState.ensureReportsServer = true
  return {
    dir,
    reportDir,
    inventoryPath: path.join(reportDir, 'inventory.json'),
    observationsPath: path.join(reportDir, 'current-observations.json'),
    actionSummaryPath: path.join(reportDir, 'action-summary.json'),
    indexPath: path.join(reportDir, 'index.html'),
  }
}

test('top-level entrypoint registers main with runMain and SCRIPT_META', async t => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.meta, prInventory.SCRIPT_META)
  assert.equal(prInventory.SCRIPT_META.json, 'result')

  setupReportDir(t)
  const code = await mockState.runMainCalls[0]?.fn()
  assert.equal(code, 1)
})

test('escapeHtml escapes special HTML characters and defaults nullish values', () => {
  assert.equal(prInventory.escapeHtml(null), 'Unknown')
  assert.equal(prInventory.escapeHtml(undefined), 'Unknown')
  assert.equal(
    prInventory.escapeHtml(`<a href="x&y">'test'</a>`),
    '&lt;a href=&quot;x&amp;y&quot;&gt;&#39;test&#39;&lt;/a&gt;',
  )
  assert.equal(prInventory.escapeHtml(42), '42')
})

test('main returns 1 and logs fail when input JSON files are missing or invalid', async t => {
  const { inventoryPath, observationsPath } = setupReportDir(t)

  const missingCode = await prInventory.main()
  assert.equal(missingCode, 1)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(mockState.logs[0]!.message, /Could not read/)

  mockState.logs = []
  writeFileSync(inventoryPath, '{not valid json', 'utf8')
  writeFileSync(observationsPath, '{}', 'utf8')
  const invalidCode = await prInventory.main()
  assert.equal(invalidCode, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
})

test('main returns 1 and logs fail when writing output files fails', async t => {
  const { inventoryPath, observationsPath, actionSummaryPath } =
    setupReportDir(t)

  writeFileSync(inventoryPath, JSON.stringify({ rows: [] }), 'utf8')
  writeFileSync(observationsPath, JSON.stringify({ rows: [] }), 'utf8')
  mkdirSync(actionSummaryPath, { recursive: true })

  const code = await prInventory.main()
  assert.equal(code, 1)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]!.message,
    /Could not write the example-org PR inventory report/,
  )
})

test('main merges observations, renders all PR card/table/review states, and writes report files', async t => {
  const { dir, inventoryPath, observationsPath, actionSummaryPath, indexPath } =
    setupReportDir(t)

  const inventory = {
    observedAt: '2026-11-01T00:00:00Z',
    refreshObservedAt: '2026-11-02T00:00:00Z',
    refreshSummary: { noCiAfterRetry: 2, metadataFailures: 1 },
    rows: [
      {
        repo: 'example-org/alpha',
        number: 1,
        title: 'Ready <PR>',
        url: 'https://github.com/example-org/alpha/pull/1',
        sha: 'oldsha1111111111',
        base: 'main',
        headRef: 'feat/ready',
        state: 'open',
        merged: false,
        mergeable: true,
        ci: 'Pending',
        action: 'wait',
        ciObservedAt: '2026-11-01T12:00:00Z',
        cohort: 'original-43',
        initialSnapshot: { sha: 'init111', ci: 'Pending' },
      },
      {
        repo: 'example-org/alpha',
        number: 2,
        title: 'Approved checks pass',
        url: 'https://github.com/example-org/alpha/pull/2',
        sha: 'sha2222222222222',
        base: 'main',
        state: 'open',
        merged: false,
        mergeable: true,
        ci: 'Reported checks pass',
        approvals: ['alice'],
        unresolved: 0,
        checks: [
          { name: 'lint', state: 'PASS', url: 'https://ci.example/lint' },
          { state: 'PENDING' },
        ],
        feedback: [
          { path: 'src/a.ts', url: 'https://github.com/a#1' },
          { path: 'src/b.ts', url: null },
        ],
      },
      {
        repo: 'example-org/alpha',
        number: 12,
        title: 'Stale headSha with existing history',
        url: 'https://github.com/example-org/alpha/pull/12',
        sha: 'sha1212121212121',
        base: 'main',
        state: 'open',
        merged: false,
        mergeable: true,
        ci: 'Reported checks pass',
        approvals: ['alice'],
        unresolved: 0,
        history: [{ sha: 'older1212' }],
      },
      {
        repo: 'example-org/beta',
        number: 3,
        title: 'Approved failing with conflicts',
        url: 'https://github.com/example-org/beta/pull/3',
        sha: 'sha3333333333333',
        base: 'release',
        state: 'open',
        merged: false,
        mergeable: false,
        ci: 'Failing',
        approvals: ['bob', 'carol'],
        unresolved: 0,
        cohort: 'original-43',
      },
      {
        repo: 'example-org/beta',
        number: 4,
        title: 'Unapproved tests pass',
        url: 'https://github.com/example-org/beta/pull/4',
        sha: 'sha4444444444444',
        base: 'main',
        state: 'open',
        merged: false,
        mergeable: true,
        ci: 'Reported tests pass',
        approvals: [],
        unresolved: 0,
      },
      {
        repo: 'example-org/gamma',
        number: 5,
        title: 'Unapproved checks pass with unresolved',
        url: 'https://github.com/example-org/gamma/pull/5',
        sha: 'sha5555555555555',
        base: 'main',
        state: 'open',
        merged: false,
        mergeable: true,
        ci: 'Reported checks pass',
        approvals: ['dave'],
        unresolved: 2,
      },
      {
        repo: 'example-org/gamma',
        number: 6,
        title: 'Cohort tests unverified & stale',
        url: 'https://github.com/example-org/gamma/pull/6',
        sha: 'sha6666666666666',
        base: 'main',
        state: 'open',
        merged: false,
        ci: 'Tests unverified',
        cohort: 'original-43',
        reviewEvidenceStale: true,
        unresolved: Number.NaN,
      },
      {
        repo: 'example-org/delta',
        number: 7,
        title: 'Cohort pending',
        url: 'https://github.com/example-org/delta/pull/7',
        sha: 'sha7777777777777',
        base: 'main',
        state: 'open',
        merged: false,
        ci: 'Pending',
        cohort: 'original-43',
      },
      {
        repo: 'example-org/delta',
        number: 8,
        title: 'Merged with sha',
        url: 'https://github.com/example-org/delta/pull/8',
        sha: 'sha8888888888888',
        base: 'main',
        state: 'closed',
        merged: true,
        ci: 'Merged',
      },
      {
        repo: 'example-org/delta',
        number: 9,
        title: 'Merged without sha',
        url: 'https://github.com/example-org/delta/pull/9',
        sha: 'sha9999999999999',
        base: 'main',
        state: 'closed',
        merged: true,
        ci: 'Merged',
      },
      {
        repo: 'example-org/delta',
        number: 10,
        title: 'Closed unmerged',
        url: 'https://github.com/example-org/delta/pull/10',
        sha: 'sha1010101010101',
        base: 'main',
        state: 'closed',
        merged: false,
        ci: 'Pending',
      },
    ],
  }

  const observations = {
    observedAt: '2026-11-03T00:00:00Z',
    rows: [
      {
        repo: 'example-org/missing',
        number: 999,
        sha: 'ignored',
      },
      {
        repo: 'example-org/alpha',
        number: 1,
        sha: 'newsha1111111111',
        headSha: 'newsha1111111111',
        ci: 'Reported tests pass',
        approvals: ['alice'],
        unresolved: 0,
        reviewEvidenceAt: '2026-11-03T00:00:00Z',
        ciNote: 'All suites green',
      },
      {
        repo: 'example-org/alpha',
        number: 12,
        sha: 'newsha1212121212',
        headSha: 'different-evidence-sha',
        reviewEvidenceStale: false,
      },
      {
        repo: 'example-org/gamma',
        number: 5,
        sha: 'sha5555555555555',
        ci: 'Reported checks pass',
      },
      {
        repo: 'example-org/delta',
        number: 8,
        sha: 'sha8888888888888',
        mergeCommitSha: 'mergedef123456',
      },
    ],
  }

  writeFileSync(inventoryPath, JSON.stringify(inventory), 'utf8')
  writeFileSync(observationsPath, JSON.stringify(observations), 'utf8')

  const code = await prInventory.main()
  assert.equal(code, 0)

  const updated = JSON.parse(readFileSync(inventoryPath, 'utf8')) as {
    observedAt: string
    latestVerificationAt: string
    actionSummary: { counts: Record<string, number> }
    rows: Array<Record<string, unknown>>
  }
  assert.equal(updated.observedAt, '2026-11-03T00:00:00Z')
  assert.equal(updated.latestVerificationAt, '2026-11-03T00:00:00Z')
  const row1 = updated.rows.find(row => row['number'] === 1)!
  const row8 = updated.rows.find(row => row['number'] === 8)!
  const row12 = updated.rows.find(row => row['number'] === 12)!
  assert.equal(row1['reviewEvidenceStale'], undefined)
  assert.equal((row1['history'] as Array<Record<string, unknown>>).length, 1)
  assert.equal((row12['history'] as Array<Record<string, unknown>>).length, 2)
  assert.equal(row12['reviewEvidenceStale'], true)
  assert.equal(row8['mergeSha'], 'mergedef123456')

  const actionSummary = JSON.parse(readFileSync(actionSummaryPath, 'utf8')) as {
    counts: Record<string, number>
  }
  assert.deepEqual(actionSummary, {
    counts: {
      'Reported tests pass': 2,
      'Reported checks pass': 3,
      Failing: 1,
      'Tests unverified': 1,
      Pending: 2,
    },
  })

  const html = readFileSync(indexPath, 'utf8')
  assert.match(html, /Ready &lt;PR&gt;/)
  assert.match(html, /Ready to merge/)
  assert.match(html, /Conflicts · release/)
  assert.match(html, /Review state needs refresh after head change/)
  assert.match(html, /2 unresolved threads at review snapshot/)
  assert.match(html, /2 returned checks \/ jobs/)
  assert.match(html, /Feedback locations/)
  assert.match(html, /Previous snapshot/)
  assert.match(html, /Merged at mergedef123456/)
  assert.match(html, /title="Merged"/)
  assert.match(html, /10 PRs shown/)
  assert.match(html, /Full inventory · 11 rows/)
  assert.doesNotMatch(html, /Closed unmerged/)
  assert.match(html, /data-readiness="1"/)
  assert.match(html, /data-readiness="2"/)
  assert.match(html, /data-readiness="3"/)
  assert.match(html, /data-readiness="4"/)
  assert.match(html, /data-readiness="5"/)

  assert.equal(mockState.logs[0]?.level, 'success')
  assert.equal(mockState.logs[1]?.level, 'log')
  assert.equal(mockState.logs[1]?.message, realReportHref(indexPath, dir))
})

test('main handles non-array rows, fallback timestamps, and server unavailable warning', async t => {
  const { inventoryPath, observationsPath, indexPath } = setupReportDir(t)
  mockState.ensureReportsServer = false

  writeFileSync(
    inventoryPath,
    JSON.stringify({
      observedAt: '2026-10-01T00:00:00Z',
      refreshSummary: 'not-an-object',
      rows: [
        {
          repo: 'example-org/edge',
          number: 11,
          title: 'Merged badge when unmerged',
          state: 'open',
          merged: false,
          ci: 'Merged',
          initialSnapshot: ['not-a-record'],
        },
      ],
    }),
    'utf8',
  )
  writeFileSync(
    observationsPath,
    JSON.stringify({
      rows: 'not-an-array',
    }),
    'utf8',
  )

  const code = await prInventory.main()
  assert.equal(code, 0)

  const html = readFileSync(indexPath, 'utf8')
  assert.match(html, /Latest evidence observed 2026-10-01T00:00:00Z/)
  assert.match(html, /class="pill merged"/)

  assert.equal(mockState.logs[0]?.level, 'success')
  assert.equal(mockState.logs[1]?.level, 'warn')
  assert.match(mockState.logs[1]!.message, /Could not start the reports server/)
  assert.equal(mockState.logs[2]?.level, 'log')
  assert.equal(mockState.logs[2]?.message, pathToFileURL(indexPath).href)

  // Also cover valueRows when inventory.rows itself is not an array.
  mockState.logs = []
  writeFileSync(inventoryPath, JSON.stringify({ rows: 'not-an-array' }), 'utf8')
  assert.equal(await prInventory.main(), 0)
  const emptyHtml = readFileSync(indexPath, 'utf8')
  assert.match(emptyHtml, /0 PRs shown/)
})

test('CLI entrypoint handles --describe --json and --help via --import preload', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pr-inv-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, PR_INVENTORY_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'pr-inventory.mts')
  assert.equal(manifest.description, prInventory.SCRIPT_META.describe)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, PR_INVENTORY_PATH, '--help'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /report:pr-inventory/)
})
