import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_URL = new URL(
  '../../../../.vowen/scripts/fuzz/report-crash.mts',
  import.meta.url,
).href
const SCRIPT_PATH = fileURLToPath(SCRIPT_URL)

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnResponse {
  status: number | null
  stdout?: string | null | undefined
}

interface RunMainCall {
  fn: () => Promise<void> | void
  meta: {
    describe?: string
    help?: string
    json?: string
  }
}

interface ReportCrashMockState {
  logs: string[]
  runMainCalls: RunMainCall[]
  scriptArgs: string[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnResponse
}

const MOCK_KEY = Symbol.for('vowen.test.reportCrashMocks')
const mockState: ReportCrashMockState = {
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '[]' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:report-crash-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:report-crash-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.reportCrashMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:report-crash-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.reportCrashMocks')]
          export function getScriptArgs(options = {}) {
            const argv = options.argv ?? state.scriptArgs
            return argv.filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push(msg),
              log: msg => state.logs.push(msg),
              warn: msg => state.logs.push(msg),
              error: msg => state.logs.push(msg),
              fail: msg => state.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:report-crash-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.reportCrashMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:report-crash-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:report-crash-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:report-crash-script-output' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:report-crash-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  TITLE_MARKER,
  chooseAction,
  issueBody,
  issueTitle,
  parseCli,
  parseOpenIssues,
  recurrenceComment,
} = await import('../../../../.vowen/scripts/fuzz/report-crash.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMockState(): void {
  mockState.logs.length = 0
  mockState.scriptArgs = []
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: '[]' })
}

test('TITLE_MARKER and issueTitle format the dedupe key', () => {
  assert.equal(TITLE_MARKER, '[fuzz]')
  assert.equal(issueTitle('fuzz-ts'), '[fuzz] fuzz-ts job failed')
})

test('issueBody includes optional runUrl and sha when present and omits when absent', () => {
  const minimal = issueBody({ leg: 'fuzz-rust' })
  assert.match(minimal, /The `fuzz-rust` leg of the weekly fuzz run failed\./)
  assert.doesNotMatch(minimal, /^Run:/m)
  assert.doesNotMatch(minimal, /^Commit:/m)
  assert.match(minimal, /Failure artifacts are available only/)

  const full = issueBody({
    leg: 'fuzz-go',
    runUrl: 'https://github.com/org/repo/actions/runs/123',
    sha: 'deadbeef',
  })
  assert.match(
    full,
    /^Run: https:\/\/github\.com\/org\/repo\/actions\/runs\/123$/m,
  )
  assert.match(full, /^Commit: deadbeef$/m)
})

test('recurrenceComment includes optional runUrl and sha when present and omits when absent', () => {
  const minimal = recurrenceComment({ leg: 'fuzz-rust' })
  assert.equal(
    minimal,
    'The latest weekly fuzz job failed. Inspect the failed step before classifying the failure.',
  )

  const full = recurrenceComment({
    leg: 'fuzz-rust',
    runUrl: 'https://example.test/run/9',
    sha: 'cafebabe',
  })
  assert.equal(
    full,
    [
      'The latest weekly fuzz job failed. Inspect the failed step before classifying the failure.',
      'Run: https://example.test/run/9',
      'Commit: cafebabe',
    ].join('\n'),
  )
})

test('chooseAction matches exact current or legacy titles and ignores prefixes', () => {
  const issues = [
    { number: 10, title: '[fuzz] fuzz-go-extra job failed' },
    { number: 11, title: '[fuzz] fuzz-py is crashing' },
    { number: 12, title: '[fuzz] fuzz-rs job failed' },
  ]

  assert.deepEqual(chooseAction(issues, 'fuzz-go'), { kind: 'create' })
  assert.deepEqual(chooseAction(issues, 'fuzz-py'), {
    kind: 'comment',
    issue: 11,
  })
  assert.deepEqual(chooseAction(issues, 'fuzz-rs'), {
    kind: 'comment',
    issue: 12,
  })
  assert.deepEqual(chooseAction([], 'fuzz-none'), { kind: 'create' })
})

test('parseOpenIssues handles valid arrays, malformed JSON, non-arrays, and bad entries', () => {
  assert.deepEqual(parseOpenIssues('not-json'), [])
  assert.deepEqual(parseOpenIssues('{"number":1,"title":"x"}'), [])
  assert.deepEqual(parseOpenIssues('null'), [])

  const parsed = parseOpenIssues(
    JSON.stringify([
      null,
      { number: '1', title: 'bad number' },
      { number: 2, title: 99 },
      { number: 7, title: '[fuzz] fuzz-ts job failed' },
      { number: 8, title: '[fuzz] fuzz-go is crashing' },
    ]),
  )
  assert.deepEqual(parsed, [
    { number: 7, title: '[fuzz] fuzz-ts job failed' },
    { number: 8, title: '[fuzz] fuzz-go is crashing' },
  ])
})

test('parseCli parses space-separated, equals-separated, and missing flags', () => {
  assert.deepEqual(parseCli([]), {
    dryRun: false,
    leg: 'unknown',
    runUrl: undefined,
    sha: undefined,
  })

  assert.deepEqual(
    parseCli([
      '--leg',
      'fuzz-ts',
      '--run-url',
      'https://example.test/runs/1',
      '--sha',
      'abc123',
      '--dry-run',
    ]),
    {
      dryRun: true,
      leg: 'fuzz-ts',
      runUrl: 'https://example.test/runs/1',
      sha: 'abc123',
    },
  )

  assert.deepEqual(
    parseCli([
      '--leg=fuzz-go',
      '--run-url=https://example.test/runs/2',
      '--sha=def456',
    ]),
    {
      dryRun: false,
      leg: 'fuzz-go',
      runUrl: 'https://example.test/runs/2',
      sha: 'def456',
    },
  )

  // Flag at end with no value falls back to undefined / 'unknown'
  assert.deepEqual(parseCli(['--leg']), {
    dryRun: false,
    leg: 'unknown',
    runUrl: undefined,
    sha: undefined,
  })
})

test('entrypoint registers SCRIPT_META and executes dry-run, comment, and create flows', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'files or updates the issue tracking a crashing fuzz leg',
  )
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help ?? '', /--leg <name>/)

  // 1. Dry-run when no matching open issue exists
  resetMockState()
  mockState.scriptArgs = ['--leg', 'fuzz-alpha', '--dry-run']
  mockState.spawnHandler = () => ({ status: 0, stdout: '[]' })
  await entry.fn()
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0], {
    command: 'gh',
    args: [
      'issue',
      'list',
      '--state',
      'open',
      '--search',
      '[fuzz]',
      '--json',
      'number,title',
      '--limit',
      '100',
    ],
    options: { stdioString: true },
  })
  assert.deepEqual(mockState.logs, [
    'report-crash: would open "[fuzz] fuzz-alpha job failed".',
  ])

  // 2. Dry-run when matching open issue exists
  resetMockState()
  mockState.scriptArgs = ['--leg=fuzz-beta', '--dry-run']
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: JSON.stringify([
      { number: 42, title: '[fuzz] fuzz-beta job failed' },
    ]),
  })
  await entry.fn()
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.logs, ['report-crash: would comment on #42.'])

  // 3. Live comment on existing issue
  resetMockState()
  mockState.scriptArgs = [
    '--leg',
    'fuzz-beta',
    '--run-url',
    'https://example.test/run/5',
    '--sha',
    '112233',
  ]
  mockState.spawnHandler = (_cmd, args) => {
    if (args[1] === 'list') {
      return {
        status: 0,
        stdout: JSON.stringify([
          { number: 99, title: '[fuzz] fuzz-beta is crashing' },
        ]),
      }
    }
    return { status: 0, stdout: null }
  }
  await entry.fn()
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[1]?.args, [
    'issue',
    'comment',
    '99',
    '--body-file',
    '-',
  ])
  assert.match(
    String(mockState.spawnCalls[1]?.options.input),
    /Run: https:\/\/example\.test\/run\/5/,
  )
  assert.match(String(mockState.spawnCalls[1]?.options.input), /Commit: 112233/)
  assert.deepEqual(mockState.logs, ['report-crash: commented on #99.'])

  // 4. Live create when gh issue list fails (non-zero status -> '')
  resetMockState()
  mockState.scriptArgs = ['--leg', 'fuzz-gamma', '--sha', '445566']
  mockState.spawnHandler = (_cmd, args) => {
    if (args[1] === 'list') {
      return { status: 1, stdout: 'ignored error output' }
    }
    return { status: 0, stdout: undefined }
  }
  await entry.fn()
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[1]?.args, [
    'issue',
    'create',
    '--title',
    '[fuzz] fuzz-gamma job failed',
    '--body-file',
    '-',
  ])
  assert.match(
    String(mockState.spawnCalls[1]?.options.input),
    /The `fuzz-gamma` leg of the weekly fuzz run failed\./,
  )
  assert.deepEqual(mockState.logs, [
    'report-crash: opened "[fuzz] fuzz-gamma job failed".',
  ])
})

test('CLI subprocess handles --describe, --help, and mocked gh execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'report-crash-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const childMock = path.join(dir, 'child.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    childMock,
    `import process from 'node:process'
export function spawnSync(_cmd, args = []) {
  if (args[1] === 'list') {
    return { status: 0, stdout: process.env.TEST_ISSUES_JSON ?? '[]', stderr: '' }
  }
  return { status: 0, stdout: '', stderr: '' }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(SCRIPT_URL)} && specifier === '../process/child-process.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeRes = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(
    describeRes.stdout,
    /files or updates the issue tracking a crashing fuzz leg/,
  )

  const helpRes = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /--dry-run/)

  const dryRunRes = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--leg', 'fuzz-cli', '--dry-run'],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_ISSUES_JSON: '[]' },
    },
  )
  assert.equal(dryRunRes.status, 0, dryRunRes.stderr)
  assert.match(
    dryRunRes.stdout,
    /report-crash: would open "\[fuzz\] fuzz-cli job failed"\./,
  )
})
