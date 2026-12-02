import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  ConsolidationCandidate,
  EcosystemAdapter,
  FamilyReading,
} from '../../../../.vowen/scripts/analyze-range-consolidation/adapter.mts'

interface CliMockState {
  logs: Array<{ level: 'error' | 'log'; message: string }>
  repoRoot: string
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.analyzeRangeConsolidation.cli.test.mocks')
const mockState: CliMockState = {
  logs: [],
  repoRoot: os.tmpdir(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLI_PATH = path.join(
  SCRIPTS_DIR,
  'analyze-range-consolidation',
  'cli.mts',
)
const CLI_URL = pathToFileURL(CLI_PATH).href
const MOCK_QUERY = '?cli-test-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.analyzeRangeConsolidation.cli.test.mocks')]
const loggerProxy = {
  info(message) { state.logs.push({ level: 'log', message }) },
  log(message) { state.logs.push({ level: 'log', message }) },
  warn(message) { state.logs.push({ level: 'error', message }) },
  error(message) { state.logs.push({ level: 'error', message }) },
  fail(message) { state.logs.push({ level: 'error', message }) },
}
export function getScriptLogger() {
  return loggerProxy
}
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.analyzeRangeConsolidation.cli.test.mocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = value => { REPO_ROOT = value }
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const cli =
  await import('../../../../.vowen/scripts/analyze-range-consolidation/cli.mts')

const ORIGINAL_ADAPTERS = [...cli.ECOSYSTEM_ADAPTERS]

function withAdapters(
  t: test.TestContext,
  adapters: readonly EcosystemAdapter[],
): void {
  const mutable = cli.ECOSYSTEM_ADAPTERS as EcosystemAdapter[]
  mutable.splice(0, mutable.length, ...adapters)
  t.after(() => {
    mutable.splice(0, mutable.length, ...ORIGINAL_ADAPTERS)
  })
}

function makeReading(name: string, declaredRange: string): FamilyReading {
  return {
    evidence: {
      consumers: [
        {
          consumer: 'app-a',
          consumerKind: 'importer',
          declaredRange,
          rangeSource: `pnpm-lock.yaml importers.app-a.dependencies.${name}`,
          resolvedVersion: '1.0.0',
          unreadableReason: undefined,
        },
      ],
      name,
      resolvedVersions: ['1.0.0', '1.1.0'],
    },
    input: {
      consumers: [{ consumer: 'app-a', range: declaredRange }],
      hasOverride: false,
      name,
      resolvedVersions: ['1.0.0', '1.1.0'],
    },
  }
}

test.beforeEach(() => {
  mockState.logs.length = 0
})

test('ECOSYSTEM_ADAPTERS registers the npm adapter', () => {
  assert.ok(
    cli.ECOSYSTEM_ADAPTERS.some(adapter => adapter.purlType === 'pkg:npm'),
  )
})

test('formatCandidateLines renders all optional and consumer fields', () => {
  const fullCandidate: ConsolidationCandidate = {
    evidence: {
      consumers: [
        {
          consumer: 'app-a',
          consumerKind: 'importer',
          declaredRange: '^1.0.0',
          rangeSource: 'package.json',
          resolvedVersion: '1.0.0',
          unreadableReason: undefined,
        },
        {
          consumer: 'dep-b@1.0.0',
          consumerKind: 'package',
          declaredRange: undefined,
          rangeSource: 'node_modules/.pnpm',
          resolvedVersion: '1.0.0',
          unreadableReason: 'missing manifest',
        },
      ],
      name: 'zod',
      resolvedVersions: ['1.0.0', '2.0.0'],
    },
    purlType: 'pkg:npm',
    retirableOverride: true,
    status: 'consolidatable-by-widening',
    target: '2.0.0',
    unprovenReason: 'example unproven note',
    verdict: 'needs-override',
    widenings: [
      {
        consumer: 'app-a',
        consumerKind: 'importer',
        declaredRange: '^1.0.0',
        proposedRange: '^1.0.0 || 2.0.0',
      },
    ],
  }

  assert.deepEqual(cli.formatCandidateLines(fullCandidate), [
    'zod — consolidatable-by-widening (needs-override)',
    '  resolved: 1.0.0, 2.0.0',
    '  target: 2.0.0',
    '  retirable override: this family needs no override',
    '  importer app-a declares ^1.0.0, resolved 1.0.0',
    '    read from package.json',
    '  package dep-b@1.0.0 declares UNREADABLE (missing manifest), resolved 1.0.0',
    '    read from node_modules/.pnpm',
    '  widen app-a: ^1.0.0 -> ^1.0.0 || 2.0.0',
    '  unproven: example unproven note',
  ])

  const minimalCandidate: ConsolidationCandidate = {
    evidence: {
      consumers: [],
      name: 'minimal-pkg',
      resolvedVersions: ['1.0.0'],
    },
    purlType: 'pkg:npm',
    retirableOverride: false,
    status: 'consolidatable',
    target: undefined,
    unprovenReason: undefined,
    verdict: 'range-consolidable',
    widenings: [],
  }

  assert.deepEqual(cli.formatCandidateLines(minimalCandidate), [
    'minimal-pkg — consolidatable (range-consolidable)',
    '  resolved: 1.0.0',
  ])
})

test('summarizeCandidateStatuses tallies statuses in alphabetical order', () => {
  assert.equal(cli.summarizeCandidateStatuses([]), '')

  const makeCandidate = (
    status: ConsolidationCandidate['status'],
  ): ConsolidationCandidate => ({
    evidence: { consumers: [], name: 'x', resolvedVersions: [] },
    purlType: 'pkg:npm',
    retirableOverride: false,
    status,
    target: undefined,
    unprovenReason: undefined,
    verdict: 'range-consolidable',
    widenings: [],
  })

  assert.equal(
    cli.summarizeCandidateStatuses([
      makeCandidate('unproven'),
      makeCandidate('consolidatable-by-widening'),
      makeCandidate('consolidatable'),
      makeCandidate('consolidatable-by-widening'),
    ]),
    '1 consolidatable, 2 consolidatable-by-widening, 1 unproven',
  )
})

test('main handles notApplicableReason, absent detect, and readFamilies failure', async t => {
  withAdapters(t, [
    {
      detect: async () => true,
      notApplicableReason: 'MVS picks one version per major path',
      purlType: 'pkg:golang',
      readFamilies: async () => ({ ok: true, readings: [] }),
    },
    {
      detect: async () => false,
      purlType: 'pkg:cargo',
      readFamilies: async () => ({ ok: true, readings: [] }),
    },
    {
      detect: async () => true,
      purlType: 'pkg:npm',
      readFamilies: async () => ({ ok: false, reason: 'missing lockfile' }),
    },
  ])

  const code = await cli.main()
  assert.equal(code, 1)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message:
        'pkg:golang: not applicable — MVS picks one version per major path',
    },
    {
      level: 'log',
      message: 'pkg:cargo: not applicable — this repo does not use it',
    },
    { level: 'error', message: 'pkg:npm: missing lockfile' },
  ])
})

test('main handles 0 families without auditOverrides, 1 family with failing auditOverrides, and 2 families with passing auditOverrides', async t => {
  withAdapters(t, [
    {
      detect: async () => true,
      purlType: 'pkg:pypi',
      readFamilies: async () => ({ ok: true, readings: [] }),
    },
    {
      auditOverrides: async () => ({ ok: false, reason: 'audit unreadable' }),
      detect: async () => true,
      purlType: 'pkg:cargo',
      readFamilies: async () => ({
        ok: true,
        readings: [makeReading('serde', '^1.0.0')],
      }),
    },
  ])

  const failedCode = await cli.main()
  assert.equal(failedCode, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'log' &&
        entry.message === 'pkg:pypi: 0 duplicated families',
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'log' &&
        entry.message.includes('no override audit for this ecosystem yet'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'log' &&
        entry.message === 'pkg:cargo: 1 duplicated family — 1 consolidatable',
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'error' &&
        entry.message === 'pkg:cargo: audit unreadable',
    ),
  )

  mockState.logs.length = 0
  withAdapters(t, [
    {
      auditOverrides: async () => ({ ok: true, rows: [] }),
      detect: async () => true,
      purlType: 'pkg:npm',
      readFamilies: async () => ({
        ok: true,
        readings: [
          makeReading('alpha', '^1.0.0'),
          makeReading('beta', '^1.0.0'),
        ],
      }),
    },
  ])

  const okCode = await cli.main()
  assert.equal(okCode, 0)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'log' &&
        entry.message === 'pkg:npm: 2 duplicated families — 2 consolidatable',
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'log' &&
        entry.message ===
          'pkg:npm overrides: 0 override entries — 0 retirable, 0 load-bearing, 0 unproven',
    ),
  )
})

test('CLI subprocess handles --describe, --help, and isolated temp repo execution', t => {
  const describeRes = spawnSync(process.execPath, [CLI_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /duplicated dependency families/)

  const helpRes = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage:/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-range-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const pathsMock = path.join(dir, 'paths-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')
  const tempRepo = path.join(dir, 'repo')

  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(tempRepo)}\n`,
  )
  writeFileSync(
    preload,
    `import { mkdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
mkdirSync(${JSON.stringify(tempRepo)}, { recursive: true })
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/analyze-range-consolidation/cli.mts') &&
      specifier === '../paths.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(pathsMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const notApplicableRes = spawnSync(
    process.execPath,
    ['--import', preload, CLI_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(notApplicableRes.status, 0, notApplicableRes.stderr)
  assert.match(
    notApplicableRes.stdout,
    /pkg:npm: not applicable — this repo does not use it/,
  )

  writeFileSync(
    path.join(tempRepo, 'package.json'),
    JSON.stringify({ name: 'fixture-repo', version: '1.0.0' }),
  )
  const missingLockRes = spawnSync(
    process.execPath,
    ['--import', preload, CLI_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(missingLockRes.status, 1, missingLockRes.stdout)
  assert.match(missingLockRes.stderr, /cannot read the pnpm lockfile/)

  writeFileSync(
    path.join(tempRepo, 'pnpm-lock.yaml'),
    "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies: {}\n",
  )
  const cleanRes = spawnSync(
    process.execPath,
    ['--import', preload, CLI_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(cleanRes.status, 0, cleanRes.stderr)
  assert.match(cleanRes.stdout, /pkg:npm: 0 duplicated families/)
  assert.match(cleanRes.stdout, /pkg:npm overrides: 0 override entries/)
})
