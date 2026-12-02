import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'

import {
  BYTES_PER_TOKEN,
  estimateTokens,
} from '../../../../.vowen/scripts/context-cost.mts'
import {
  bytesForMonthlyBudget,
  monthlyCost,
  weeklyToMonthly,
} from '../../../../.vowen/scripts/lib/context-spend.mts'

import type {
  CachePricing,
  TrackedUsage,
} from '../../../../.vowen/scripts/lib/context-spend.mts'

const tmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-context-cost-ratchet-'),
)
const tmpRepo = path.join(tmpRoot, 'repo')
const tmpTranscriptDir = path.join(tmpRoot, 'transcripts')
mkdirSync(path.join(tmpRepo, '.config'), { recursive: true })
mkdirSync(path.join(tmpRepo, '.vowen', 'scripts', 'constants'), {
  recursive: true,
})
mkdirSync(tmpTranscriptDir, { recursive: true })

const DEFAULT_PRICING_JSON = {
  services: {
    anthropic: {
      multipliers: {
        cacheRead: 0.1,
        cacheWrite5m: 1.25,
      },
      models: {
        'claude-opus-4-8': {
          inputPerMtok: 5,
        },
      },
    },
  },
}

function writePricingFile(repoRoot: string, payload: unknown): void {
  const dir = path.join(repoRoot, '.vowen', 'scripts', 'constants')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'model-pricing.json'),
    typeof payload === 'string' ? payload : JSON.stringify(payload),
    'utf8',
  )
}

writePricingFile(tmpRepo, DEFAULT_PRICING_JSON)

const MOCK_KEY = Symbol.for('vowen.test.contextCostRatchetMocks')
const mockState = {
  argv: [] as string[],
  bytesForMonthlyBudget,
  BYTES_PER_TOKEN,
  estimateTokens,
  fails: [] as string[],
  logs: [] as string[],
  measuredBytes: 1000,
  monthlyCost,
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>,
  transcriptDir: tmpTranscriptDir,
  usage: { sessions: 4, turns: 40, windowDays: 30 } as TrackedUsage,
  weeklyToMonthly,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ratchet-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.contextCostRatchetMocks')].repoRoot`,
      }
    }
    if (url === 'mock:ratchet-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:ratchet-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.contextCostRatchetMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:ratchet-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.contextCostRatchetMocks')]
          export function getScriptArgs() { return state.argv }
          export function getScriptLogger() {
            return {
              log: msg => state.logs.push(msg),
              fail: msg => state.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:ratchet-context-cost') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.contextCostRatchetMocks')]
          export const BYTES_PER_TOKEN = state.BYTES_PER_TOKEN
          export const estimateTokens = state.estimateTokens
          export function measureContextCost() {
            return {
              bytesPerToken: state.BYTES_PER_TOKEN,
              estimatedTokens: state.estimateTokens(state.measuredBytes),
              redundancyCandidates: [],
              surfaces: [],
              totalBytes: state.measuredBytes,
            }
          }
        `,
      }
    }
    if (url === 'mock:ratchet-context-spend') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.contextCostRatchetMocks')]
          export const bytesForMonthlyBudget = state.bytesForMonthlyBudget
          export const monthlyCost = state.monthlyCost
          export const weeklyToMonthly = state.weeklyToMonthly
          export function defaultTranscriptDir() { return state.transcriptDir }
          export function readTrackedUsage() { return state.usage }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/context-cost-is-under-the-ratchet.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-script-output' }
      }
      if (specifier === '../context-cost.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-context-cost' }
      }
      if (specifier === '../lib/context-spend.mts') {
        return { shortCircuit: true, url: 'mock:ratchet-context-spend' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  BUDGET_REL,
  PRICED_MODEL,
  RATCHET_HEADROOM,
  TARGET_SHARE,
  budgetPath,
  ceilingFor,
  compareToRatchet,
  formatVerdict,
  main,
  nextBudget,
  parseUsd,
  progressLine,
  readBudget,
  readCachePricing,
  spendGoalFrom,
  spendLine,
  targetFor,
  usageCacheFile,
  usd,
  writeBudget,
} =
  await import('../../../../.vowen/scripts/check/context-cost-is-under-the-ratchet.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('context-cost-is-under-the-ratchet', () => {
  beforeEach(() => {
    mockState.argv = []
    mockState.logs = []
    mockState.fails = []
    mockState.measuredBytes = 1000
    mockState.usage = { sessions: 4, turns: 40, windowDays: 30 }
    writePricingFile(tmpRepo, DEFAULT_PRICING_JSON)
    rmSync(path.join(tmpRepo, BUDGET_REL), { force: true })
  })

  it('registers SCRIPT_META with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const call = mockState.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /ratchet|ceiling/i)
    assert.match(call.meta.help, /--update/)
  })

  it('computes ceilingFor, targetFor, usd, and path helpers', () => {
    assert.equal(ceilingFor(1000), Math.ceil(1000 * RATCHET_HEADROOM))
    assert.equal(targetFor(1000), Math.floor(1000 * TARGET_SHARE))
    assert.equal(usd(12.5), '$12.50')
    assert.equal(
      usageCacheFile(),
      path.join(tmpRepo, '.cache', 'vowen', 'context-usage.json'),
    )
    assert.equal(
      usageCacheFile({ repoRoot: '/custom/root' }),
      path.join('/custom/root', '.cache', 'vowen', 'context-usage.json'),
    )
    assert.equal(budgetPath(), path.join(tmpRepo, BUDGET_REL))
    assert.equal(
      budgetPath({ repoRoot: '/custom/root' }),
      path.join('/custom/root', BUDGET_REL),
    )
  })

  it('reads cache pricing across valid, default multiplier, missing model, and invalid file cases', () => {
    assert.deepEqual(readCachePricing(), {
      inputPerMtok: 5,
      cacheRead: 0.1,
      cacheWrite: 1.25,
    })

    const altRepo = mkdtempSync(path.join(tmpRoot, 'pricing-alt-'))
    writePricingFile(altRepo, {
      services: {
        anthropic: {
          models: {
            [PRICED_MODEL]: { inputPerMtok: 8 },
          },
        },
      },
    })
    assert.deepEqual(readCachePricing({ repoRoot: altRepo }), {
      inputPerMtok: 8,
      cacheRead: 1,
      cacheWrite: 1,
    })

    writePricingFile(altRepo, {
      services: {
        anthropic: {
          models: {
            [PRICED_MODEL]: { inputPerMtok: '5' },
          },
        },
      },
    })
    assert.equal(readCachePricing({ repoRoot: altRepo }), undefined)

    writePricingFile(altRepo, '{not-json')
    assert.equal(readCachePricing({ repoRoot: altRepo }), undefined)

    assert.equal(
      readCachePricing({ repoRoot: path.join(tmpRoot, 'does-not-exist') }),
      undefined,
    )
  })

  it('formats spendLine only when pricing and tracked turns are available', () => {
    const budget = {
      measuredBytes: 1000,
      ratchetBytes: 1050,
      baselineBytes: 1200,
      targetBytes: 840,
    }
    const line = spendLine(1000, budget, { repoRoot: tmpRepo })
    assert.ok(line !== undefined)
    assert.match(line, /^ {2}spend: \$.*\/mo already saved, \$.*\/mo left/)
    assert.match(line, /40 turns over 30d on claude-opus-4-8 input/)

    // Default options path and target reached (measured < targetBytes).
    const reachedLine = spendLine(800, budget)
    assert.ok(reachedLine !== undefined)
    assert.match(reachedLine, /\$0\.00\/mo left on the table/)

    // Zero turns returns undefined.
    mockState.usage = { sessions: 0, turns: 0, windowDays: 30 }
    assert.equal(spendLine(1000, budget), undefined)

    // Missing pricing returns undefined.
    mockState.usage = { sessions: 2, turns: 10, windowDays: 30 }
    assert.equal(
      spendLine(1000, budget, { repoRoot: path.join(tmpRoot, 'missing') }),
      undefined,
    )
  })

  it('reads, creates, and writes budget files cleanly', () => {
    const file = budgetPath()
    assert.equal(readBudget(file), undefined)

    writeFileSync(file, 'not-json', 'utf8')
    assert.equal(readBudget(file), undefined)

    writeFileSync(file, JSON.stringify({ measuredBytes: 100 }), 'utf8')
    assert.equal(readBudget(file), undefined)

    const initial = nextBudget(1000, undefined)
    assert.equal(initial.measuredBytes, 1000)
    assert.equal(initial.ratchetBytes, ceilingFor(1000))
    assert.equal(initial.baselineBytes, 1000)
    assert.equal(initial.targetBytes, targetFor(1000))

    writeBudget(file, initial)
    const loaded = readBudget(file)
    assert.deepEqual(loaded, initial)

    // Ratchet tightens when measured drops, and never rises when measured increases.
    const tightened = nextBudget(800, loaded)
    assert.equal(tightened.ratchetBytes, ceilingFor(800))
    assert.equal(tightened.baselineBytes, 1000)

    const heldCeiling = nextBudget(900, tightened)
    assert.equal(heldCeiling.ratchetBytes, tightened.ratchetBytes)
  })

  it('compares measured bytes against ratchet and formats all verdicts', () => {
    assert.equal(compareToRatchet(1000, undefined), 'first-run')
    const budget = {
      measuredBytes: 1000,
      ratchetBytes: 1050,
      baselineBytes: 1200,
      targetBytes: 840,
    }
    assert.equal(compareToRatchet(1051, budget), 'grew')
    assert.equal(compareToRatchet(900, budget), 'tightened')
    assert.equal(compareToRatchet(1020, budget), 'held')

    const firstRunText = formatVerdict('first-run', 1000, undefined)
    assert.match(firstRunText, /no budget recorded/)

    const grewText = formatVerdict('grew', 1100, budget)
    assert.match(grewText, /grew past its ratchet by 50 B/)

    const tightenedWithSpend = formatVerdict('tightened', 900, budget)
    assert.match(tightenedWithSpend, /earns a tighter ratchet/)
    assert.match(tightenedWithSpend, /spend:/)

    const heldWithSpend = formatVerdict('held', 1020, budget)
    assert.match(heldWithSpend, /30 B of room under the 1,050 B ratchet/)
    assert.match(heldWithSpend, /spend:/)

    // When spendLine returns undefined (0 turns), ?? '' fallback keeps output clean.
    mockState.usage = { sessions: 0, turns: 0, windowDays: 30 }
    const tightenedNoSpend = formatVerdict('tightened', 900, budget)
    assert.doesNotMatch(tightenedNoSpend, /spend:/)
    const heldNoSpend = formatVerdict('held', 1020, budget)
    assert.doesNotMatch(heldNoSpend, /spend:/)
  })

  it('formats progressLine for reached, in-progress, and zero-baseline budgets', () => {
    const budget = {
      measuredBytes: 1000,
      ratchetBytes: 1050,
      baselineBytes: 1000,
      targetBytes: 700,
    }
    assert.match(progressLine(700, budget), /target 700 B reached: 300 B cut/)
    assert.match(progressLine(900, budget), /100 B cut.*200 B.*still to reach/)
    assert.match(
      progressLine(0, {
        measuredBytes: 0,
        ratchetBytes: 0,
        baselineBytes: 0,
        targetBytes: 0,
      }),
      /\(0%\)/,
    )
  })

  it('parses USD amounts and rejects bare or non-positive values', () => {
    assert.equal(parseUsd('1000usd'), 1000)
    assert.equal(parseUsd('1,250.5 USD'), 1250.5)
    assert.equal(parseUsd('$500'), 500)
    assert.equal(parseUsd('$ 42.25'), 42.25)
    assert.equal(parseUsd('1000'), undefined)
    assert.equal(parseUsd('0usd'), undefined)
    assert.equal(parseUsd('$0'), undefined)
    assert.equal(parseUsd('-10usd'), undefined)
    assert.equal(parseUsd('invalid'), undefined)
  })

  it('extracts spend goals from argv and rejects invalid goal flags', () => {
    assert.equal(spendGoalFrom(['--update', '--quiet']), undefined)
    assert.deepEqual(spendGoalFrom(['--monthly-budget=$1000']), {
      kind: 'cap',
      monthlyUsd: 1000,
    })
    assert.deepEqual(spendGoalFrom(['--weekly-budget=140usd']), {
      kind: 'cap',
      monthlyUsd: weeklyToMonthly(140),
    })
    assert.deepEqual(spendGoalFrom(['--save-monthly=$250']), {
      kind: 'save',
      monthlyUsd: 250,
    })
    assert.deepEqual(spendGoalFrom(['--save-weekly=70USD']), {
      kind: 'save',
      monthlyUsd: weeklyToMonthly(70),
    })
    assert.throws(
      () => spendGoalFrom(['--monthly-budget=500']),
      /--monthly-budget needs an amount with its unit/,
    )
  })

  it('runs main() across check, update, quiet, grew, and spend-goal modes', async () => {
    // 1. First-run check without --update.
    assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
    assert.equal(mockState.logs.length, 1)
    assert.match(mockState.logs[0]!, /no budget recorded/)

    // 2. Quiet check suppresses stdout log.
    mockState.logs = []
    mockState.argv = ['--quiet']
    assert.equal(await main(), 0)
    assert.equal(mockState.logs.length, 0)

    // 3. --update writes budget and logs summary.
    mockState.argv = ['--update']
    mockState.measuredBytes = 1000
    assert.equal(await main(), 0)
    assert.equal(mockState.logs.length, 2)
    assert.match(mockState.logs[0]!, /measured 1,000 B/)
    assert.equal(readBudget(budgetPath())?.ratchetBytes, ceilingFor(1000))

    // 4. --update --quiet writes budget without logging.
    mockState.logs = []
    mockState.argv = ['--update', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(mockState.logs.length, 0)

    // 5. --update with --monthly-budget cap derives targetBytes from pricing + usage.
    const capBudgetUsd = 50
    const expectedCapBytes = bytesForMonthlyBudget(
      capBudgetUsd,
      mockState.usage,
      readCachePricing() as CachePricing,
      BYTES_PER_TOKEN,
    )!
    mockState.argv = [
      '--update',
      `--monthly-budget=$${capBudgetUsd}`,
      '--quiet',
    ]
    assert.equal(await main(), 0)
    assert.equal(readBudget(budgetPath())?.targetBytes, expectedCapBytes)

    // 6. --update with --save-monthly subtracts worth from baselineBytes, clamped at 0.
    mockState.argv = ['--update', '--save-monthly=$999999', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(readBudget(budgetPath())?.targetBytes, 0)

    // 7. --update with goal when pricing is unavailable keeps nextBudget targetBytes.
    rmSync(
      path.join(
        tmpRepo,
        '.vowen',
        'scripts',
        'constants',
        'model-pricing.json',
      ),
      { force: true },
    )
    mockState.argv = ['--update', '--monthly-budget=$50', '--quiet']
    assert.equal(await main(), 0)
    assert.equal(readBudget(budgetPath())?.targetBytes, targetFor(1000))

    // 8. Check fails with exit code 1 when measuredBytes exceeds ratchetBytes.
    mockState.argv = []
    mockState.fails = []
    mockState.measuredBytes = 2000
    assert.equal(await main(), 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /grew past its ratchet/)
  })
})
