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

import type { PricingData } from '../../../../.vowen/scripts/estimate-ai-cost.mts'

const CLI_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/update/model-pricing-cli.mts',
    import.meta.url,
  ),
)
const CLI_URL = pathToFileURL(CLI_PATH).href

const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'mpc-cli-repo-'))

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface CliMockState {
  logs: LogEntry[]
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.modelPricingCliMocks')
const mockState: CliMockState = {
  logs: [],
  repoRoot: tempRepoRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mpc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.modelPricingCliMocks')]
          export const REPO_ROOT = state.repoRoot
          export function resolveModelPricingJson(repoRoot) {
            return path.join(repoRoot, '.vowen', 'scripts', 'constants', 'model-pricing.json')
          }
        `,
      }
    }
    if (url === 'mock:mpc-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import process from 'node:process'
          const state = globalThis[Symbol.for('vowen.test.modelPricingCliMocks')]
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
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:mpc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:mpc-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  applyPricingUpdate,
  canonicalBaseDir,
  deriveDefaultModelId,
  main,
  readSourcedPrices,
  restampDocMarker,
} = await import('../../../../.vowen/scripts/update/model-pricing-cli.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
})

function makePricingFixture(overrides?: Partial<PricingData>): PricingData {
  return {
    schemaVersion: 2,
    currency: 'USD',
    unit: 'per-Mtok',
    services: {
      anthropic: {
        displayName: 'Anthropic',
        kind: 'api',
        defaultModel: 'claude-opus-4-6',
        pricingSource: 'https://example.invalid/anthropic',
        snapshot: '2026-01-01',
        aliases: { opus: 'claude-opus-4-6' },
        models: {
          'claude-opus-4-6': {
            inputPerMtok: 15,
            outputPerMtok: 75,
            contextWindow: 200_000,
          },
          'claude-sonnet-4-6': {
            inputPerMtok: 3,
            outputPerMtok: 15,
          },
        },
      },
      openai: {
        displayName: 'OpenAI',
        kind: 'api',
        pricingSource: 'https://example.invalid/openai',
        snapshot: '2026-01-02',
        models: {
          'gpt-5': { inputPerMtok: 5, outputPerMtok: 15 },
        },
      },
    },
    ...overrides,
  }
}

function writePricingAtBase(baseDir: string, data: PricingData): string {
  const filePath = path.join(
    baseDir,
    '.vowen',
    'scripts',
    'constants',
    'model-pricing.json',
  )
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return filePath
}

function writeRoutingDocAtBase(baseDir: string, content: string): string {
  const docPath = path.join(
    baseDir,
    'docs',
    'vowen',
    'agents.md',
    'skill-model-routing.md',
  )
  mkdirSync(path.dirname(docPath), { recursive: true })
  writeFileSync(docPath, content, 'utf8')
  return docPath
}

test('canonicalBaseDir prefers template/base/universal when present and falls back to REPO_ROOT', t => {
  const templateBase = path.join(tempRepoRoot, 'template', 'base', 'universal')
  rmSync(templateBase, { recursive: true, force: true })
  assert.equal(canonicalBaseDir(), tempRepoRoot)

  mkdirSync(templateBase, { recursive: true })
  t.after(() => rmSync(templateBase, { recursive: true, force: true }))
  assert.equal(canonicalBaseDir(), templateBase)
})

test('readSourcedPrices reads --prices, falls back to stdin, or returns empty object', () => {
  const fromFlag = readSourcedPrices(
    ['--prices', '{"m1":{"inputPerMtok":1,"outputPerMtok":2}}'],
    '{"m2":{"inputPerMtok":9}}',
  )
  assert.deepEqual(
    { ...fromFlag },
    { m1: { inputPerMtok: 1, outputPerMtok: 2 } },
  )

  const fromStdin = readSourcedPrices(
    ['--service', 'anthropic'],
    '  {"m2":{"inputPerMtok":4,"outputPerMtok":8}}  ',
  )
  assert.deepEqual(
    { ...fromStdin },
    { m2: { inputPerMtok: 4, outputPerMtok: 8 } },
  )

  const empty = readSourcedPrices(['--check'], '   \n  ')
  assert.deepEqual({ ...empty }, {})
})

test('applyPricingUpdate merges, replaces, updates aliases/source, and throws on unknown service', () => {
  const current = makePricingFixture()

  // Merge mode preserves omitted models and existing fields on updated models
  const merged = applyPricingUpdate(current, {
    service: 'anthropic',
    prices: {
      'claude-opus-4-6': { inputPerMtok: 10, outputPerMtok: 50 },
    },
    date: '2026-05-01',
  })
  assert.equal(merged.services['anthropic']?.snapshot, '2026-05-01')
  assert.equal(
    merged.services['anthropic']?.pricingSource,
    'https://example.invalid/anthropic',
  )
  assert.deepEqual(merged.services['anthropic']?.models['claude-opus-4-6'], {
    inputPerMtok: 10,
    outputPerMtok: 50,
    contextWindow: 200_000,
  })
  assert.ok(merged.services['anthropic']?.models['claude-sonnet-4-6'])
  assert.deepEqual(merged.services['anthropic']?.aliases, {
    opus: 'claude-opus-4-6',
  })

  // Replace mode with aliases and source override
  const replaced = applyPricingUpdate(current, {
    service: 'anthropic',
    prices: {
      'claude-opus-5': { inputPerMtok: 5, outputPerMtok: 25 },
    },
    date: '2026-06-01',
    source: 'https://example.invalid/new-source',
    replace: true,
    aliases: { main: 'claude-opus-5' },
  })
  assert.equal(
    replaced.services['anthropic']?.pricingSource,
    'https://example.invalid/new-source',
  )
  assert.deepEqual(replaced.services['anthropic']?.aliases, {
    main: 'claude-opus-5',
  })
  assert.deepEqual(
    { ...replaced.services['anthropic']?.models },
    {
      'claude-opus-5': { inputPerMtok: 5, outputPerMtok: 25 },
    },
  )

  // Unknown service throws
  assert.throws(
    () =>
      applyPricingUpdate(current, {
        service: 'missing-svc',
        prices: {},
        date: '2026-06-01',
      }),
    /unknown service "missing-svc".*Known: anthropic, openai/,
  )
  assert.throws(
    () =>
      applyPricingUpdate(
        {
          ...current,
          services: undefined as unknown as PricingData['services'],
        },
        {
          service: 'missing-svc',
          prices: {},
          date: '2026-06-01',
        },
      ),
    /unknown service "missing-svc"/,
  )
})

test('restampDocMarker updates marker date and leaves unmatched docs untouched', () => {
  assert.equal(
    restampDocMarker(
      '<!-- MODEL-PRICING-SNAPSHOT: 2026-01-01 -->',
      '2026-06-15',
    ),
    '<!-- MODEL-PRICING-SNAPSHOT: 2026-06-15 -->',
  )
  assert.equal(
    restampDocMarker('# No marker here\n', '2026-06-15'),
    '# No marker here\n',
  )
})

test('deriveDefaultModelId selects newest non-suspended model and handles missing/empty families', () => {
  assert.equal(deriveDefaultModelId('openai', { 'gpt-5': {} }), undefined)
  assert.equal(
    deriveDefaultModelId('anthropic', {
      'claude-sonnet-4-6': { inputPerMtok: 3 },
      'claude-opus-6': { suspended: true, inputPerMtok: 5 },
    }),
    undefined,
  )
  assert.equal(
    deriveDefaultModelId('anthropic', {
      'claude-opus-4-8': { inputPerMtok: 15 },
      'claude-opus-5-0': { inputPerMtok: 15 },
      'claude-opus-5': { inputPerMtok: 15 },
      'claude-opus-4-5': { inputPerMtok: 15 },
      'claude-opus-5-1': { inputPerMtok: 15 },
      'claude-sonnet-5': { inputPerMtok: 3 },
    }),
    'claude-opus-5-1',
  )
})

test('main --check reports snapshots without writing', t => {
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
    rmSync(path.join(tempRepoRoot, '.vowen'), { recursive: true, force: true })
  })

  writePricingAtBase(tempRepoRoot, makePricingFixture())
  mockState.logs.length = 0
  process.argv = ['node', CLI_PATH, '--check']
  main()

  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message.includes('anthropic: snapshot 2026-01-01'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message.includes('models: gpt-5'),
    ),
  )

  // Also cover `current.services ?? {}` when services is missing
  writePricingAtBase(tempRepoRoot, {
    schemaVersion: 2,
    currency: 'USD',
    unit: 'per-Mtok',
    services: undefined as unknown as PricingData['services'],
  })
  mockState.logs.length = 0
  main()
  assert.equal(mockState.logs.length, 2)
})

test('main --derive-defaults handles missing service, current default, unset default, and updated default', t => {
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
    rmSync(path.join(tempRepoRoot, '.vowen'), { recursive: true, force: true })
  })

  // 1. Missing anthropic service
  writePricingAtBase(tempRepoRoot, {
    schemaVersion: 2,
    currency: 'USD',
    unit: 'per-Mtok',
    services: {
      openai: makePricingFixture().services['openai']!,
    },
  })
  mockState.logs.length = 0
  process.argv = ['node', CLI_PATH, '--derive-defaults']
  main()
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message: '[update-model-pricing] every service default is current.',
    },
  ])

  // 2. Default already current
  writePricingAtBase(tempRepoRoot, makePricingFixture())
  mockState.logs.length = 0
  main()
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message: '[update-model-pricing] every service default is current.',
    },
  ])

  // 3. Unset default gets derived and written
  const unsetFixture = makePricingFixture()
  delete unsetFixture.services['anthropic']!.defaultModel
  const pricingFile = writePricingAtBase(tempRepoRoot, unsetFixture)
  mockState.logs.length = 0
  main()
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message:
        '[update-model-pricing] default anthropic: (unset) -> claude-opus-4-6',
    },
  ])
  const afterUnset = JSON.parse(
    readFileSync(pricingFile, 'utf8'),
  ) as PricingData
  assert.equal(
    afterUnset.services['anthropic']?.defaultModel,
    'claude-opus-4-6',
  )

  // 4. Stale default gets updated to newer opus
  const staleFixture = makePricingFixture()
  staleFixture.services['anthropic']!.models['claude-opus-5'] = {
    inputPerMtok: 5,
    outputPerMtok: 25,
  }
  writePricingAtBase(tempRepoRoot, staleFixture)
  mockState.logs.length = 0
  main()
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message:
        '[update-model-pricing] default anthropic: claude-opus-4-6 -> claude-opus-5',
    },
  ])
})

test('main updates pricing JSON and routing doc across default, restamp, unchanged-doc, and missing-doc paths', t => {
  const origArgv = process.argv
  const origIsTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  t.after(() => {
    process.argv = origArgv
    if (origIsTTY) {
      Object.defineProperty(process.stdin, 'isTTY', origIsTTY)
    } else {
      delete (process.stdin as unknown as { isTTY?: boolean }).isTTY
    }
    rmSync(path.join(tempRepoRoot, '.vowen'), { recursive: true, force: true })
    rmSync(path.join(tempRepoRoot, 'docs'), { recursive: true, force: true })
  })

  Object.defineProperty(process.stdin, 'isTTY', {
    value: true,
    configurable: true,
  })

  // 1. Missing routing doc + default --service + default --date + merge mode
  const pricingFile = writePricingAtBase(tempRepoRoot, makePricingFixture())
  mockState.logs.length = 0
  process.argv = [
    'node',
    CLI_PATH,
    '--prices',
    '{"claude-opus-4-6":{"inputPerMtok":12,"outputPerMtok":60}}',
  ]
  main()
  const today = new Date().toISOString().slice(0, 10)
  const written1 = JSON.parse(readFileSync(pricingFile, 'utf8')) as PricingData
  assert.equal(written1.services['anthropic']?.snapshot, today)
  assert.match(mockState.logs[0]?.message ?? '', /1 model\(s\) re-priced/)

  // 2. Routing doc WITH marker gets restamped; --replace + --aliases + --source + --date
  const docFile = writeRoutingDocAtBase(
    tempRepoRoot,
    'header\n<!-- MODEL-PRICING-SNAPSHOT: 2026-01-01 -->\n',
  )
  mockState.logs.length = 0
  process.argv = [
    'node',
    CLI_PATH,
    '--service',
    'openai',
    '--date',
    '2026-07-20',
    '--source',
    'https://example.invalid/openai-v2',
    '--replace',
    '--aliases',
    '{"fast":"gpt-5-mini"}',
    '--prices',
    '{"gpt-5-mini":{"inputPerMtok":0.5,"outputPerMtok":1.5}}',
  ]
  main()
  assert.equal(
    readFileSync(docFile, 'utf8'),
    'header\n<!-- MODEL-PRICING-SNAPSHOT: 2026-07-20 -->\n',
  )
  assert.equal(mockState.logs.length, 2)
  assert.match(mockState.logs[0]?.message ?? '', /1 model\(s\) set \(replace\)/)
  assert.match(
    mockState.logs[1]?.message ?? '',
    /restamped MODEL-PRICING-SNAPSHOT.*2026-07-20/,
  )

  // 3. Routing doc WITHOUT marker is not rewritten
  writeRoutingDocAtBase(tempRepoRoot, '# Routing doc without marker\n')
  mockState.logs.length = 0
  process.argv = [
    'node',
    CLI_PATH,
    '--service',
    'openai',
    '--date',
    '2026-07-21',
    '--prices',
    '{"gpt-5-mini":{"inputPerMtok":0.6,"outputPerMtok":1.8}}',
  ]
  main()
  assert.equal(mockState.logs.length, 1)
  assert.equal(readFileSync(docFile, 'utf8'), '# Routing doc without marker\n')
})

test('CLI subprocess handles --help and executes stdin update via runMain', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mpc-subproc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const help = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(
    help.stdout,
    /Usage: node \.vowen\/scripts\/update\/model-pricing-cli\.mts/,
  )

  const subRepo = path.join(dir, 'repo')
  const pricingFile = writePricingAtBase(subRepo, makePricingFixture())
  const pathsMock = path.join(dir, 'paths-mock.mjs')
  const outputMock = path.join(dir, 'output-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMock,
    `import path from 'node:path'
export const REPO_ROOT = ${JSON.stringify(subRepo)}
export function resolveModelPricingJson(repoRoot) {
  return path.join(repoRoot, '.vowen', 'scripts', 'constants', 'model-pricing.json')
}
`,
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
    success: msg => process.stdout.write(msg + '\\n'),
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === cliUrl) {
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

  const runResult = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      CLI_PATH,
      '--service',
      'openai',
      '--date',
      '2026-08-01',
    ],
    {
      encoding: 'utf8',
      input: JSON.stringify({
        'gpt-5': { inputPerMtok: 4, outputPerMtok: 12 },
      }),
    },
  )
  assert.equal(runResult.status, 0, runResult.stderr)
  assert.match(runResult.stdout, /service openai, snapshot 2026-08-01/)
  const updated = JSON.parse(readFileSync(pricingFile, 'utf8')) as PricingData
  assert.equal(updated.services['openai']?.models['gpt-5']?.inputPerMtok, 4)
})
