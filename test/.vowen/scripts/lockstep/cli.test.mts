import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'
import type * as CliModule from '../../../../.vowen/scripts/lockstep/cli.mts'
import type { LockstepSelection } from '../../../../.vowen/scripts/lockstep/selection.mts'
import type { Row } from '../../../../.vowen/scripts/lockstep/schema.mts'
import type {
  Manifest,
  Report,
  Severity,
} from '../../../../.vowen/scripts/lockstep/types.mts'
import type { AreaSummary } from '../../../../.vowen/scripts/lockstep/report.mts'

class ExitError extends Error {
  readonly code: number | undefined
  constructor(code: number | undefined) {
    super(`process.exit(${code})`)
    this.code = code
  }
}

interface CandidateFlowCall {
  config: { json: boolean }
  manifest: Manifest
  root: string
  rows: ReadonlyArray<{ row: Row }>
  selection: LockstepSelection
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'lockstep-cli-test-'))

const MOCK_KEY = Symbol.for('vowen.lockstep.cli.test.mocks')
const mockState = {
  candidateCalls: [] as CandidateFlowCall[],
  checkCalls: [] as Array<{ area: string; id: string; kind: string }>,
  crossRowErrors: [] as string[],
  emitHumanCode: 0,
  emitHumanCalls: [] as Array<{
    reports: Report[]
    summaries: AreaSummary[]
  }>,
  loadedTree: {
    areas: [{ area: 'root', manifest: { rows: [] } }],
    merged: { rows: [] },
  } as {
    areas: Array<{ area: string; manifest: Manifest }>
    merged: Manifest
  },
  severityById: new Map<string, Severity>(),
  tempRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLI_PATH = path.join(SCRIPTS_DIR, 'lockstep/cli.mts')
const CLI_URL = pathToFileURL(CLI_PATH).href
const QUERY = '?lockstep-cli-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_PATHS_URL = `mock:lockstep-cli-paths${QUERY}`
const MOCK_CHECKS_URL = `mock:lockstep-cli-checks${QUERY}`
const MOCK_MANIFEST_URL = `mock:lockstep-cli-manifest${QUERY}`
const MOCK_CANDIDATE_URL = `mock:lockstep-cli-candidate${QUERY}`
const MOCK_REPORT_URL = `mock:lockstep-cli-report${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_PATHS_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.cli.test.mocks')]
export * from '${scriptUrl('paths.mts')}'
export const REPO_ROOT = state.tempRoot
`,
  ],
  [
    MOCK_MANIFEST_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.cli.test.mocks')]
export function resolveManifestRoot(repoRoot) {
  return repoRoot + '/lockstep.json'
}
export function loadManifestTree() {
  return state.loadedTree
}
`,
  ],
  [
    MOCK_CHECKS_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.cli.test.mocks')]
function severityFor(id) {
  return state.severityById.get(id) ?? 'ok'
}
export function checkCrossRowConsistency() {
  return state.crossRowErrors
}
export function checkFileFork(row, _manifest, area) {
  state.checkCalls.push({ area, id: row.id, kind: row.kind })
  return {
    area,
    drift: [],
    forked_at_sha: row.forked_at_sha,
    id: row.id,
    kind: 'file-fork',
    local: row.local,
    messages: [],
    severity: severityFor(row.id),
    upstream: row.upstream,
    upstream_path: row.upstream_path,
  }
}
export function checkVersionPin(row, _manifest, area) {
  state.checkCalls.push({ area, id: row.id, kind: row.kind })
  return {
    area,
    drift_count: 0,
    head_sha: undefined,
    id: row.id,
    kind: 'version-pin',
    messages: [],
    pinned_sha: row.pinned_sha,
    pinned_tag: row.pinned_tag,
    severity: severityFor(row.id),
    upgrade_policy: row.upgrade_policy,
    upstream: row.upstream,
  }
}
export function checkFeatureParity(row, _manifest, area) {
  state.checkCalls.push({ area, id: row.id, kind: row.kind })
  return {
    area,
    code_score: 1,
    criticality: row.criticality,
    fixture_score: 1,
    id: row.id,
    kind: 'feature-parity',
    local_area: row.local_area,
    messages: [],
    severity: severityFor(row.id),
    test_score: 1,
    total_score: 1,
    upstream: row.upstream,
  }
}
export function checkSpecConformance(row, _manifest, area) {
  state.checkCalls.push({ area, id: row.id, kind: row.kind })
  return {
    area,
    id: row.id,
    kind: 'spec-conformance',
    local_impl: row.local_impl,
    messages: [],
    severity: severityFor(row.id),
    spec_path: row.spec_path,
    spec_version: row.spec_version,
    upstream: row.upstream,
  }
}
export function checkLangParity(row, _manifest, area) {
  state.checkCalls.push({ area, id: row.id, kind: row.kind })
  return {
    area,
    category: row.category,
    id: row.id,
    kind: 'lang-parity',
    messages: [],
    ports: row.ports,
    severity: severityFor(row.id),
  }
}
`,
  ],
  [
    MOCK_CANDIDATE_URL,
    `
const state = globalThis[Symbol.for('vowen.lockstep.cli.test.mocks')]
export async function runLockstepCandidateFlow(root, rows, manifest, selection, config) {
  state.candidateCalls.push({ config, manifest, root, rows, selection })
}
`,
  ],
  [
    MOCK_REPORT_URL,
    `
import * as real from '${scriptUrl('lockstep/report.mts')}'
const state = globalThis[Symbol.for('vowen.lockstep.cli.test.mocks')]
export const summarize = real.summarize
export function emitHuman(reports, summaries) {
  state.emitHumanCalls.push({ reports, summaries })
  return state.emitHumanCode
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: MOCK_PATHS_URL }
      }
      if (specifier === './checks.mts') {
        return { shortCircuit: true, url: MOCK_CHECKS_URL }
      }
      if (specifier === './manifest.mts') {
        return { shortCircuit: true, url: MOCK_MANIFEST_URL }
      }
      if (specifier === './candidate/cli.mts') {
        return { shortCircuit: true, url: MOCK_CANDIDATE_URL }
      }
      if (specifier === './report.mts') {
        return { shortCircuit: true, url: MOCK_REPORT_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const cli = (await import(CLI_URL)) as typeof CliModule

const SHA_A = 'a'.repeat(40)

function makeAllKindRows(): Row[] {
  return [
    {
      deviations: ['local diff'],
      forked_at_sha: SHA_A,
      id: 'row-fork',
      kind: 'file-fork',
      local: 'src/fork.mts',
      upstream: 'u',
      upstream_path: 'src/fork.mts',
    },
    {
      id: 'row-pin',
      kind: 'version-pin',
      upgrade_policy: 'track-latest',
      upstream: 'u',
    },
    {
      criticality: 5,
      id: 'row-feature',
      kind: 'feature-parity',
      local_area: 'src/feat',
      upstream: 'u',
    },
    {
      id: 'row-spec',
      kind: 'spec-conformance',
      local_impl: 'src/spec',
      spec_version: 'v1',
      upstream: 'u',
    },
    {
      category: 'parser',
      description: 'desc',
      id: 'row-lang',
      kind: 'lang-parity',
      name: 'Lang row',
      ports: { ts: { status: 'implemented' } },
    },
  ]
}

function resetState(t: test.TestContext): {
  errors: string[]
  fails: string[]
  writes: string[]
} {
  mockState.candidateCalls = []
  mockState.checkCalls = []
  mockState.crossRowErrors = []
  mockState.emitHumanCode = 0
  mockState.emitHumanCalls = []
  mockState.severityById = new Map()
  mockState.loadedTree = {
    areas: [{ area: 'root', manifest: { rows: [] } }],
    merged: { rows: [] },
  }

  const prevExitCode = process.exitCode
  process.exitCode = undefined

  const errors: string[] = []
  const fails: string[] = []
  const writes: string[] = []
  const logger = getDefaultLogger()
  t.mock.method(logger, 'error', (msg: unknown) => {
    errors.push(String(msg))
    return logger
  })
  t.mock.method(logger, 'fail', (msg: unknown) => {
    fails.push(String(msg))
    return logger
  })
  t.mock.method(logger, 'write', (msg: unknown) => {
    writes.push(String(msg))
    return logger
  })

  t.after(() => {
    process.exitCode = prevExitCode
  })
  return { errors, fails, writes }
}

test('SCRIPT_META exposes lockstep CLI help and json metadata', () => {
  assert.equal(cli.SCRIPT_META.json, 'native')
  assert.match(cli.SCRIPT_META.describe, /lockstep\.json/)
  assert.match(cli.SCRIPT_META.help, /Usage: pnpm run lockstep/)
})

test('main logs cross-row errors and exits 1 before dispatching checks', t => {
  const { errors, fails } = resetState(t)
  mockState.crossRowErrors = ['duplicate id x', 'dangling upstream y']

  t.mock.method(process, 'exit', ((code?: number | string | null) => {
    throw new ExitError(typeof code === 'number' ? code : undefined)
  }) as typeof process.exit)

  assert.throws(
    () => cli.main({ argv: [] }),
    (err: unknown) => err instanceof ExitError && err.code === 1,
  )
  assert.deepEqual(fails, ['duplicate id x', 'dangling upstream y'])
  assert.deepEqual(errors, [
    'lockstep: 2 cross-row error(s) — fix before running drift checks',
  ])
  assert.equal(mockState.checkCalls.length, 0)
})

test('main dispatches all 5 row kinds and unknown kind in human mode', t => {
  resetState(t)
  const unknownRow = {
    id: 'row-unknown',
    kind: 'custom-unknown',
  } as unknown as Row
  const rows = [...makeAllKindRows(), unknownRow]
  mockState.loadedTree = {
    areas: [{ area: 'core', manifest: { rows } }],
    merged: { rows },
  }
  mockState.emitHumanCode = 2

  cli.main({ argv: [] })

  assert.deepEqual(
    mockState.checkCalls.map(c => c.kind),
    [
      'file-fork',
      'version-pin',
      'feature-parity',
      'spec-conformance',
      'lang-parity',
    ],
  )
  assert.equal(mockState.emitHumanCalls.length, 1)
  const reports = mockState.emitHumanCalls[0]!.reports
  assert.equal(reports.length, 6)
  assert.equal(reports[5]?.severity, 'error')
  assert.deepEqual(reports[5]?.messages, [
    "no checker registered for kind 'custom-unknown'",
  ])
  assert.equal(process.exitCode, 2)

  // Clean human run (emitHuman returns 0) leaves exitCode untouched.
  resetState(t)
  const okRows = makeAllKindRows()
  mockState.loadedTree = {
    areas: [{ area: 'core', manifest: { rows: okRows } }],
    merged: { rows: okRows },
  }
  mockState.emitHumanCode = 0
  const savedArgv = process.argv
  process.argv = [process.argv[0]!, process.argv[1]!]
  try {
    cli.main()
  } finally {
    process.argv = savedArgv
  }
  assert.equal(process.exitCode, undefined)
})

test('main handles --json and --format=json exit codes for ok, drift, and error', t => {
  const rows = makeAllKindRows().slice(0, 2)

  // All ok
  const okCapture = resetState(t)
  mockState.loadedTree = {
    areas: [{ area: 'root', manifest: { rows } }],
    merged: { rows },
  }
  cli.main({ argv: ['--json'] })
  assert.equal(okCapture.writes.length, 1)
  const okPayload = JSON.parse(okCapture.writes[0]!) as {
    reports: Report[]
    summaries: AreaSummary[]
  }
  assert.equal(okPayload.reports.length, 2)
  assert.equal(process.exitCode, undefined)

  // Drift -> exitCode 2
  const driftCapture = resetState(t)
  mockState.loadedTree = {
    areas: [{ area: 'root', manifest: { rows } }],
    merged: { rows },
  }
  mockState.severityById.set('row-pin', 'drift')
  cli.main({ argv: ['--format=json'] })
  assert.equal(driftCapture.writes.length, 1)
  assert.equal(process.exitCode, 2)

  // Error overrides drift -> exitCode 1
  const errorCapture = resetState(t)
  mockState.loadedTree = {
    areas: [{ area: 'root', manifest: { rows } }],
    merged: { rows },
  }
  mockState.severityById.set('row-fork', 'error')
  mockState.severityById.set('row-pin', 'drift')
  cli.main({ argv: ['--json'] })
  assert.equal(errorCapture.writes.length, 1)
  assert.equal(process.exitCode, 1)
})

test('main delegates --plan and --verify modes to runLockstepCandidateFlow', async t => {
  resetState(t)
  const rows = makeAllKindRows().slice(0, 2)
  mockState.loadedTree = {
    areas: [{ area: 'root', manifest: { rows } }],
    merged: { rows },
  }

  await cli.main({ argv: ['--plan', '--id', 'row-pin', '--format=json'] })
  assert.equal(mockState.candidateCalls.length, 1)
  assert.deepEqual(mockState.candidateCalls[0]?.selection, {
    id: 'row-pin',
    mode: 'plan',
    offline: false,
  })
  assert.deepEqual(mockState.candidateCalls[0]?.config, { json: true })
  assert.equal(mockState.candidateCalls[0]?.rows.length, 1)

  resetState(t)
  mockState.loadedTree = {
    areas: [{ area: 'root', manifest: { rows } }],
    merged: { rows },
  }
  await cli.main({ argv: ['--verify', '--offline'] })
  assert.equal(mockState.candidateCalls.length, 1)
  assert.deepEqual(mockState.candidateCalls[0]?.selection, {
    id: undefined,
    mode: 'verify',
    offline: true,
  })
  assert.deepEqual(mockState.candidateCalls[0]?.config, { json: false })
})

test('CLI entrypoint handles --describe, --help, and isolated --import runs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-cli-entry-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  writeFileSync(path.join(dir, 'lockstep.json'), JSON.stringify({ rows: [] }))
  const pathsMockPath = path.join(dir, 'paths-mock.mjs')
  const checksMockPath = path.join(dir, 'checks-mock.mjs')
  const candidateMockPath = path.join(dir, 'candidate-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMockPath,
    `export * from ${JSON.stringify(scriptUrl('paths.mts'))}
export const REPO_ROOT = ${JSON.stringify(dir)}
`,
  )
  writeFileSync(
    checksMockPath,
    `export function checkCrossRowConsistency() { return [] }
export function checkFileFork() { return {} }
export function checkVersionPin() { return {} }
export function checkFeatureParity() { return {} }
export function checkSpecConformance() { return {} }
export function checkLangParity() { return {} }
`,
  )
  writeFileSync(
    candidateMockPath,
    `export async function runLockstepCandidateFlow() {}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(CLI_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMockPath).href)} }
      }
      if (specifier === './checks.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(checksMockPath).href)} }
      }
      if (specifier === './candidate/cli.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(candidateMockPath).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'cli.mts')
  assert.match(manifest.description, /lockstep\.json/)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CLI_PATH, '--help'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run lockstep/)

  const cliRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CLI_PATH, '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const payload = JSON.parse(cliRun.stdout) as {
    reports: unknown[]
    summaries: unknown[]
  }
  assert.deepEqual(payload, { reports: [], summaries: [] })
})

test.after(() => {
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})
