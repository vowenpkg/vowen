import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/update/model-pricing.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href

const tempWorkspace = mkdtempSync(path.join(os.tmpdir(), 'mp-runner-'))
const tempRepoRoot = path.join(tempWorkspace, 'vowen')
mkdirSync(tempRepoRoot, { recursive: true })

interface LogEntry {
  level: 'error' | 'fail' | 'group' | 'groupEnd' | 'info' | 'log' | 'warn'
  message: string
}

interface RunnerMockState {
  logs: LogEntry[]
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.modelPricingMocks')
const mockState: RunnerMockState = {
  logs: [],
  repoRoot: tempRepoRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mp-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.modelPricingMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:mp-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import process from 'node:process'
          const state = globalThis[Symbol.for('vowen.test.modelPricingMocks')]
          export function getScriptArgs(options = {}) {
            const argv = options.argv ?? process.argv.slice(2)
            return argv.filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              group: () => state.logs.push({ level: 'group', message: '' }),
              groupEnd: () => state.logs.push({ level: 'groupEnd', message: '' }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:mp-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:mp-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  parseAliasRates,
  planFromRepo,
  planPricingUpdate,
  readLocalRates,
  reportPlan,
} = await import('../../../../.vowen/scripts/update/model-pricing.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempWorkspace, { recursive: true, force: true })
})

test('parseAliasRates parses vision and text-only rates and skips non-finite values', () => {
  const sample = [
    '# Mapping',
    '  main   -> kimi-fast-latest  $4.5 / $22.5 - vision',
    '  code   -> deepseek-v3       $0.27 / $1.10 - text-only',
    '  broken -> bad-rate          $.. / $1.0 - text-only',
    '  none   -> missing-dollar    1.0 / 2.0',
  ].join('\n')

  const parsed = parseAliasRates(sample)
  assert.equal(parsed.size, 2)
  assert.deepEqual(parsed.get('kimi-fast-latest'), {
    alias: 'kimi-fast-latest',
    inputPerMtok: 4.5,
    outputPerMtok: 22.5,
    readsImages: true,
  })
  assert.deepEqual(parsed.get('deepseek-v3'), {
    alias: 'deepseek-v3',
    inputPerMtok: 0.27,
    outputPerMtok: 1.1,
    readsImages: false,
  })
})

test('planPricingUpdate partitions observedUnpriced into proposals and unresolved', () => {
  const rates = new Map([
    [
      'kimi-fast-latest',
      {
        alias: 'kimi-fast-latest',
        inputPerMtok: 4.5,
        outputPerMtok: 22.5,
        readsImages: true,
      },
    ],
  ])
  const stale = [
    { service: 'anthropic', snapshot: '2026-01-01', age: 30, window: 10 },
  ]
  const plan = planPricingUpdate({
    observedUnpriced: ['kimi-fast-latest', 'mystery-model'],
    rates,
    stale,
  })
  assert.equal(plan.proposals.length, 1)
  assert.equal(plan.proposals[0]?.alias, 'kimi-fast-latest')
  assert.deepEqual(plan.unresolved, ['mystery-model'])
  assert.equal(plan.stale, stale)
})

test('readLocalRates returns empty when sibling missing or unreadable, and merges when present', t => {
  const sandbox = mkdtempSync(path.join(os.tmpdir(), 'mp-local-rates-'))
  t.after(() => rmSync(sandbox, { recursive: true, force: true }))

  const repo = path.join(sandbox, 'vowen')
  mkdirSync(repo, { recursive: true })

  // Sibling fireconnect/README.md absent
  assert.equal(readLocalRates({ root: repo }).size, 0)

  // Sibling fireconnect/README.md is a directory -> readFileSync throws EISDIR, caught cleanly
  const readmePath = path.join(sandbox, 'fireconnect', 'README.md')
  mkdirSync(readmePath, { recursive: true })
  assert.equal(readLocalRates({ root: repo }).size, 0)
  rmSync(readmePath, { recursive: true, force: true })

  // Sibling fireconnect/README.md is a readable file
  writeFileSync(readmePath, 'slot -> alias-one $1.5 / $3 - vision\n', 'utf8')
  const found = readLocalRates({ root: repo })
  assert.equal(found.size, 1)
  assert.equal(found.get('alias-one')?.inputPerMtok, 1.5)

  // Default options uses mocked REPO_ROOT
  const siblingDefault = path.join(tempWorkspace, 'fireconnect', 'README.md')
  mkdirSync(path.dirname(siblingDefault), { recursive: true })
  t.after(() =>
    rmSync(path.join(tempWorkspace, 'fireconnect'), {
      recursive: true,
      force: true,
    }),
  )
  writeFileSync(
    siblingDefault,
    'slot -> default-alias $2 / $6 - text-only\n',
    'utf8',
  )
  assert.equal(readLocalRates().get('default-alias')?.outputPerMtok, 6)
})

test('reportPlan logs current status, stale services, proposals, and unresolved ids', () => {
  // 1. Current (empty)
  mockState.logs.length = 0
  assert.equal(reportPlan({ proposals: [], stale: [], unresolved: [] }), 0)
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: 'model pricing is current' },
  ])

  // 2. Stale + proposals (vision and non-vision), no unresolved -> exit 0, no "current" line
  mockState.logs.length = 0
  assert.equal(
    reportPlan({
      stale: [
        { service: 'anthropic', snapshot: '2026-01-01', age: 25, window: 10 },
      ],
      proposals: [
        {
          alias: 'kimi-fast-latest',
          inputPerMtok: 4.5,
          outputPerMtok: 22.5,
          readsImages: true,
        },
        {
          alias: 'deepseek-v3',
          inputPerMtok: 0.27,
          outputPerMtok: 1.1,
          readsImages: false,
        },
      ],
      unresolved: [],
    }),
    0,
  )
  assert.ok(mockState.logs.some(l => l.level === 'warn'))
  assert.ok(mockState.logs.some(l => l.message.includes('(vision)')))
  assert.ok(
    mockState.logs.some(l => l.message === 'deepseek-v3: in 0.27 / out 1.1'),
  )
  assert.ok(!mockState.logs.some(l => l.message === 'model pricing is current'))

  // 3. Unresolved ids -> exit 1
  mockState.logs.length = 0
  assert.equal(
    reportPlan({
      proposals: [],
      stale: [],
      unresolved: ['unknown-id-1'],
    }),
    1,
  )
  assert.ok(mockState.logs.some(l => l.level === 'fail'))
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message === 'unknown-id-1',
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('Fix: price each id'),
    ),
  )
})

test('planFromRepo handles empty transcriptRoot (skipped) and populated transcripts with gaps', async t => {
  const transcriptDir = mkdtempSync(path.join(os.tmpdir(), 'mp-transcripts-'))
  t.after(() => rmSync(transcriptDir, { recursive: true, force: true }))

  // 1. Empty transcript dir -> skipped warning
  mockState.logs.length = 0
  const skippedPlan = await planFromRepo({ transcriptRoot: transcriptDir })
  assert.deepEqual(skippedPlan.proposals, [])
  assert.deepEqual(skippedPlan.unresolved, [])
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('observed-usage measure skipped (no-transcripts)'),
    ),
  )

  // 2. Populated transcript dir -> resolves local alias and flags unresolved model + stale services
  const projectDir = path.join(transcriptDir, 'proj-a')
  mkdirSync(projectDir, { recursive: true })
  const fixedNow = new Date('2035-01-10T12:00:00Z')
  const recordStamp = new Date('2035-01-09T12:00:00Z').toISOString()
  const lines = [
    JSON.stringify({
      requestId: 'req-1',
      timestamp: recordStamp,
      message: {
        id: 'msg-1',
        model: 'local-alias-model',
        usage: { input_tokens: 100, output_tokens: 50 },
      },
    }),
    JSON.stringify({
      requestId: 'req-2',
      timestamp: recordStamp,
      message: {
        id: 'msg-2',
        model: 'unpriced-unknown-model',
        usage: { input_tokens: 100, output_tokens: 50 },
      },
    }),
  ].join('\n')
  const sessionFile = path.join(projectDir, 'session.jsonl')
  writeFileSync(sessionFile, `${lines}\n`, 'utf8')
  utimesSync(sessionFile, fixedNow, fixedNow)

  const siblingReadme = path.join(tempWorkspace, 'fireconnect', 'README.md')
  mkdirSync(path.dirname(siblingReadme), { recursive: true })
  t.after(() =>
    rmSync(path.join(tempWorkspace, 'fireconnect'), {
      recursive: true,
      force: true,
    }),
  )
  writeFileSync(
    siblingReadme,
    'slot -> local-alias-model $1.0 / $2.0 - text-only\n',
    'utf8',
  )

  mockState.logs.length = 0
  const plan = await planFromRepo({
    now: fixedNow,
    transcriptRoot: transcriptDir,
  })
  assert.ok(plan.stale.length > 0)
  assert.equal(plan.proposals.length, 1)
  assert.equal(plan.proposals[0]?.alias, 'local-alias-model')
  assert.deepEqual(plan.unresolved, ['unpriced-unknown-model'])
  assert.ok(!mockState.logs.some(l => l.level === 'warn'))
})

test('CLI subprocess handles --help and executes main via runMain with mocked coverage check', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mp-subproc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const realPath = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/update/model-pricing.mts',
      import.meta.url,
    ),
  )

  const help = spawnSync(process.execPath, [realPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(
    help.stdout,
    /Usage: node \.vowen\/scripts\/update\/model-pricing\.mts/,
  )

  const coverageMock = path.join(dir, 'coverage-mock.mjs')
  const pathsMock = path.join(dir, 'paths-mock.mjs')
  const outputMock = path.join(dir, 'output-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')

  const siblingDir = path.join(dir, 'fireconnect')
  mkdirSync(siblingDir, { recursive: true })
  writeFileSync(
    path.join(siblingDir, 'README.md'),
    'slot -> resolved-alias $1 / $2 - text-only\n',
    'utf8',
  )
  const subRepo = path.join(dir, 'vowen')
  mkdirSync(subRepo, { recursive: true })

  writeFileSync(
    coverageMock,
    `export const OBSERVED_WINDOW_DAYS = 7
export async function measureModelCoverage() {
  return {
    filesScanned: 1,
    gaps: [{ model: 'resolved-alias', reason: 'unpriced', requests: 1 }],
    observedModels: 1,
    skipped: undefined,
    windowDays: 7,
  }
}
`,
  )
  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(subRepo)}\n`,
  )
  writeFileSync(
    outputMock,
    `import process from 'node:process'
export function getScriptArgs(options = {}) {
  const argv = options.argv ?? process.argv.slice(2)
  return argv.filter(arg => arg !== '--json')
}
export function getScriptLogger() {
  return {
    info: msg => process.stdout.write(msg + '\\n'),
    log: msg => process.stdout.write(msg + '\\n'),
    warn: msg => process.stderr.write(msg + '\\n'),
    error: msg => process.stderr.write(msg + '\\n'),
    fail: msg => process.stderr.write(msg + '\\n'),
    group: () => {},
    groupEnd: () => {},
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const scriptUrl = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === scriptUrl) {
      if (specifier === '../check/priced-models-cover-observed-usage.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(coverageMock).href)} }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(outputMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const applyHintRun = spawnSync(
    process.execPath,
    ['--import', preload, realPath],
    { encoding: 'utf8' },
  )
  assert.equal(applyHintRun.status, 0, applyHintRun.stderr)
  assert.match(applyHintRun.stdout, /resolved-alias: in 1 \/ out 2/)
  assert.match(applyHintRun.stdout, /apply: hand these to/)

  const dryRun = spawnSync(
    process.execPath,
    ['--import', preload, realPath, '--dry-run'],
    { encoding: 'utf8' },
  )
  assert.equal(dryRun.status, 0, dryRun.stderr)
  assert.doesNotMatch(dryRun.stdout, /apply: hand these to/)

  assert.ok(SCRIPT_PATH.endsWith('model-pricing.mts'))
})
