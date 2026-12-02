import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as CliModule from '../../../../.vowen/scripts/triaging-findings/cli.mts'
import type { TriageEnvelope } from '../../../../.vowen/scripts/triaging-findings/lib/report.mts'

const MOCK_KEY = Symbol.for('vowen.triaging_findings.cli.test.mocks')

interface OdaiMockResult {
  outcome: 'ok' | 'skipped' | 'failed'
  value?: unknown
  reason?: string
}

const mockState = {
  fails: [] as string[],
  infos: [] as string[],
  localAssist: false,
  odaiBin: '/mock/bin/odai' as string | undefined,
  odaiCalls: [] as Array<{
    task: string
    digest: string
    bin: string
    cwd: string
  }>,
  odaiResult: {
    outcome: 'skipped',
    reason: 'not configured',
  } as OdaiMockResult,
  repoRoot: '',
  stdoutWrites: [] as string[],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLI_PATH = path.join(SCRIPTS_DIR, 'triaging-findings/cli.mts')
const CLI_URL = pathToFileURL(CLI_PATH).href
const QUERY = '?triaging-findings-cli-test=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_OUTPUT_URL = `mock:triaging-findings-output${QUERY}`
const MOCK_GIT_URL = `mock:triaging-findings-git${QUERY}`
const MOCK_ODAI_URL = `mock:triaging-findings-odai${QUERY}`

const WRAPPER_SOURCES = new Map<string, string>([
  [
    MOCK_OUTPUT_URL,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.triaging_findings.cli.test.mocks')]
export const getScriptArgs = real.getScriptArgs
export function getScriptLogger() {
  return {
    info(msg) { state.infos.push(String(msg)) },
    log(msg) { state.infos.push(String(msg)) },
    warn(msg) { state.fails.push(String(msg)) },
    error(msg) { state.fails.push(String(msg)) },
    fail(msg) { state.fails.push(String(msg)) },
  }
}
export function writeScriptStdout(chunk) {
  state.stdoutWrites.push(String(chunk))
  return true
}
`,
  ],
  [
    MOCK_GIT_URL,
    `
const state = globalThis[Symbol.for('vowen.triaging_findings.cli.test.mocks')]
export function resolveRepoRoot(dir) {
  return state.repoRoot || dir
}
`,
  ],
  [
    MOCK_ODAI_URL,
    `
const state = globalThis[Symbol.for('vowen.triaging_findings.cli.test.mocks')]
export function localAssistEnabled() {
  return state.localAssist
}
export function resolveOdaiBin() {
  return state.odaiBin
}
export async function runOdai(task, digest, cfg) {
  state.odaiCalls.push({ task, digest, bin: cfg.bin, cwd: cfg.cwd })
  return state.odaiResult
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
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_OUTPUT_URL }
      }
      if (specifier === '../git/mutex.mts') {
        return { shortCircuit: true, url: MOCK_GIT_URL }
      }
      if (specifier === '../ai/odai.mts') {
        return { shortCircuit: true, url: MOCK_ODAI_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const cli = (await import(CLI_URL)) as typeof CliModule

function resetState(dir = ''): void {
  mockState.fails = []
  mockState.infos = []
  mockState.localAssist = false
  mockState.odaiBin = '/mock/bin/odai'
  mockState.odaiCalls = []
  mockState.odaiResult = { outcome: 'skipped', reason: 'not configured' }
  mockState.repoRoot = dir
  mockState.stdoutWrites = []
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'triaging-findings-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('cmdIngest requires --from and supports bare arrays, container objects, --source, and --out vs stdout', async t => {
  const dir = makeTempDir(t)
  resetState(dir)

  assert.equal(cli.cmdIngest([]), 1)
  assert.match(mockState.fails[0] ?? '', /--from <records\.json> is required/)

  // Bare array -> stdout, default --source from file path.
  resetState(dir)
  const arrayPath = path.join(dir, 'records.json')
  writeFileSync(
    arrayPath,
    JSON.stringify([{ file: 'src/a.ts', title: 'Issue A' }]),
  )
  assert.equal(cli.cmdIngest(['--from', arrayPath]), 0)
  const stdoutPayload = JSON.parse(mockState.stdoutWrites.join('')) as {
    findings: Array<{ id: string; source: string; file?: string }>
  }
  assert.equal(stdoutPayload.findings.length, 1)
  assert.equal(stdoutPayload.findings[0]?.source, arrayPath)
  assert.equal(stdoutPayload.findings[0]?.file, 'src/a.ts')

  // Container object keys (findings, results, issues, vulnerabilities) + --out + --source.
  for (const key of ['findings', 'results', 'issues', 'vulnerabilities']) {
    resetState(dir)
    const inPath = path.join(dir, `${key}.json`)
    const outPath = path.join(dir, `${key}-out.json`)
    writeFileSync(
      inPath,
      JSON.stringify({
        [key]: [{ path: 'src/b.ts', name: `From ${key}` }],
      }),
    )
    assert.equal(
      cli.cmdIngest([
        '--from',
        inPath,
        '--source',
        `src-${key}`,
        '--out',
        outPath,
      ]),
      0,
    )
    const written = JSON.parse(readFileSync(outPath, 'utf8')) as {
      findings: Array<{ source: string; title?: string }>
    }
    assert.equal(written.findings[0]?.source, `src-${key}`)
    assert.equal(written.findings[0]?.title, `From ${key}`)
    assert.match(mockState.infos[0] ?? '', /ingested 1 finding\(s\)/)
  }

  // Invalid container throws inside main() and returns 1.
  resetState(dir)
  const badPath = path.join(dir, 'bad.json')
  writeFileSync(badPath, JSON.stringify({ unknown: [] }))
  assert.equal(await cli.main(['ingest', '--from', badPath]), 1)
  assert.match(mockState.fails[0] ?? '', /no records\[\] found/)

  resetState(dir)
  const nullPath = path.join(dir, 'null.json')
  writeFileSync(nullPath, 'null')
  assert.equal(await cli.main(['ingest', '--from', nullPath]), 1)
  assert.match(mockState.fails[0] ?? '', /no records\[\] found/)
})

test('findingsDigest and odaiTriageExplanation cover opt-out, missing bin, empty digest, non-ok run, and sentence normalization', async t => {
  const dir = makeTempDir(t)
  const baseEnv: TriageEnvelope = {
    triage_completed: true,
    triage_context: {},
    summary: {
      input_count: 2,
      duplicates: 0,
      false_positives: 1,
      true_positives: 1,
      needs_manual_test: 0,
      by_severity: { HIGH: 1, MEDIUM: 0, LOW: 0 },
    },
    findings: [
      { id: 'f001', verdict: 'true_positive', severity: 'HIGH', title: 'XSS' },
      { id: 'f002', verdict: 'false_positive' },
    ],
  }
  const noConfirmedEnv: TriageEnvelope = {
    ...baseEnv,
    findings: [{ id: 'f002', verdict: 'false_positive' }],
  }
  const noTitleEnv: TriageEnvelope = {
    ...baseEnv,
    findings: [{ id: 'f009', verdict: 'true_positive', severity: 'LOW' }],
  }

  assert.equal(cli.findingsDigest(noConfirmedEnv), '')
  assert.match(cli.findingsDigest(baseEnv), /- \[HIGH\] XSS/)
  assert.match(cli.findingsDigest(noTitleEnv), /- \[LOW\] f009/)

  // Opted out.
  resetState(dir)
  mockState.localAssist = false
  assert.equal(await cli.odaiTriageExplanation(dir, baseEnv), '')

  // Missing odai bin.
  resetState(dir)
  mockState.localAssist = true
  mockState.odaiBin = undefined
  assert.equal(await cli.odaiTriageExplanation(dir, baseEnv), '')

  // Empty digest (no confirmed findings).
  resetState(dir)
  mockState.localAssist = true
  assert.equal(await cli.odaiTriageExplanation(dir, noConfirmedEnv), '')
  assert.equal(mockState.odaiCalls.length, 0)

  // Non-ok run outcome.
  resetState(dir)
  mockState.localAssist = true
  mockState.odaiResult = { outcome: 'failed', reason: 'timeout' }
  assert.equal(await cli.odaiTriageExplanation(dir, baseEnv), '')
  assert.equal(mockState.odaiCalls.length, 1)

  // Non-array sentences.
  resetState(dir)
  mockState.localAssist = true
  mockState.odaiResult = { outcome: 'ok', value: { sentences: 'not-array' } }
  assert.equal(await cli.odaiTriageExplanation(dir, baseEnv), '')

  // Null value.
  resetState(dir)
  mockState.localAssist = true
  mockState.odaiResult = { outcome: 'ok', value: null }
  assert.equal(await cli.odaiTriageExplanation(dir, baseEnv), '')

  // Valid sentences normalized.
  resetState(dir)
  mockState.localAssist = true
  mockState.odaiResult = {
    outcome: 'ok',
    value: { sentences: ['  First\n sentence. ', 42, ' Second  sentence.  '] },
  }
  assert.equal(
    await cli.odaiTriageExplanation(dir, baseEnv),
    'First sentence. Second sentence.',
  )
})

test('cmdReport requires --from, writes --out-json or ./TRIAGE.json in cwd, defaults optional fields, and prints optional odai summary', async t => {
  const dir = makeTempDir(t)
  resetState(dir)

  assert.equal(await cli.cmdReport([]), 1)
  assert.match(mockState.fails[0] ?? '', /--from <triaged\.json> is required/)

  // Explicit --out-json with odai explanation.
  resetState(dir)
  mockState.localAssist = true
  mockState.odaiResult = {
    outcome: 'ok',
    value: { sentences: ['One high XSS issue needs fix.'] },
  }
  const inPath = path.join(dir, 'triaged.json')
  const outPath = path.join(dir, 'out-triage.json')
  writeFileSync(
    inPath,
    JSON.stringify({
      context: { scanner: 'semgrep' },
      input_ids: ['f001'],
      findings: [
        {
          id: 'f001',
          verdict: 'true_positive',
          severity: 'HIGH',
          title: 'XSS',
        },
      ],
    }),
  )
  assert.equal(
    await cli.cmdReport(['--from', inPath, '--out-json', outPath]),
    0,
  )
  const outEnv = JSON.parse(readFileSync(outPath, 'utf8')) as TriageEnvelope
  assert.equal(outEnv.triage_completed, true)
  const printed = mockState.stdoutWrites.join('')
  assert.match(printed, /1 confirmed\./)
  assert.match(printed, /Plain-language triage \(on-device\):/)
  assert.match(printed, /One high XSS issue needs fix\./)

  // Default ./TRIAGE.json (in temp cwd) + omitted context/findings/input_ids.
  resetState(dir)
  const minimalIn = path.join(dir, 'minimal.json')
  writeFileSync(minimalIn, JSON.stringify({}))
  const prevCwd = process.cwd()
  process.chdir(dir)
  t.after(() => process.chdir(prevCwd))
  assert.equal(await cli.main(['report', '--from', minimalIn]), 0)
  const defaultOut = JSON.parse(
    readFileSync(path.join(dir, 'TRIAGE.json'), 'utf8'),
  ) as TriageEnvelope
  assert.deepEqual(defaultOut.findings, [])
  assert.deepEqual(defaultOut.triage_context, {})
})

test('main handles unknown subcommands, missing subcommand, and thrown errors', async t => {
  const dir = makeTempDir(t)

  resetState(dir)
  assert.equal(await cli.main([]), 1)
  assert.match(mockState.fails[0] ?? '', /unknown subcommand \(none\)/)

  resetState(dir)
  assert.equal(await cli.main(['bogus']), 1)
  assert.match(mockState.fails[0] ?? '', /unknown subcommand bogus/)

  resetState(dir)
  assert.equal(
    await cli.main(['ingest', '--from', path.join(dir, 'missing.json')]),
    1,
  )
  assert.match(mockState.fails[0] ?? '', /triaging-findings engine failed:/)
})

test('CLI entrypoint handles --describe --json, --help, ingest, and report in an isolated child process', t => {
  const dir = makeTempDir(t)
  const odaiMockPath = path.join(dir, 'odai-mock.mjs')
  const gitMockPath = path.join(dir, 'git-mock.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    odaiMockPath,
    `export function localAssistEnabled() { return false }
export function resolveOdaiBin() { return undefined }
export async function runOdai() { return { outcome: 'skipped', reason: 'mock' } }
`,
  )
  writeFileSync(
    gitMockPath,
    `export function resolveRepoRoot() { return ${JSON.stringify(dir)} }
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(CLI_URL)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === '../ai/odai.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(odaiMockPath).href)} }
      }
      if (specifier === '../git/mutex.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(gitMockPath).href)} }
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
    name: string
    description: string
  }
  assert.equal(manifest.name, 'cli.mts')
  assert.match(manifest.description, /TRIAGE\.json/)

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CLI_PATH, '--help'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /triaging-findings\/cli\.mts/)

  const rawPath = path.join(dir, 'raw.json')
  const ingestedPath = path.join(dir, 'ingested.json')
  writeFileSync(
    rawPath,
    JSON.stringify([{ file: 'src/x.ts', line: 10, title: 'Leak' }]),
  )
  const ingestRun = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      CLI_PATH,
      'ingest',
      '--from',
      rawPath,
      '--source',
      'unit',
      '--out',
      ingestedPath,
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(ingestRun.status, 0, ingestRun.stderr)

  const triagedPath = path.join(dir, 'triaged.json')
  writeFileSync(
    triagedPath,
    JSON.stringify({
      context: { source: 'unit' },
      input_ids: ['f001'],
      findings: [
        {
          id: 'f001',
          verdict: 'true_positive',
          severity: 'LOW',
          title: 'Leak',
        },
      ],
    }),
  )
  const reportRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, CLI_PATH, 'report', '--from', triagedPath],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(reportRun.status, 0, reportRun.stderr)
  assert.match(
    reportRun.stdout,
    /1 in → 0 duplicate, 0 false positive, 1 confirmed\./,
  )
  assert.equal(
    JSON.parse(readFileSync(path.join(dir, 'TRIAGE.json'), 'utf8'))
      .triage_completed,
    true,
  )
})

test.after(() => {
  hooks.deregister()
})
