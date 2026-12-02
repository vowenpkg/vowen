import assert from 'node:assert/strict'
import test from 'node:test'

import type { PickerGroup } from '../../../../../.vowen/scripts/cli/picker.mts'
import type {
  BudgetConfig,
  CacheMultipliers,
  ModelRate,
  UsageScan,
  UsageTotals,
} from '../../../../../.vowen/scripts/spend/claude-usage.mts'
import {
  PICKER_SCRIPT,
  ditherBar,
  escapeHtml,
  pickerSection,
  renderSpendReportHtml,
  showsFigures,
} from '../../../../../.vowen/scripts/spend/report/html.mts'

const MODELS: Readonly<Record<string, ModelRate>> = {
  'claude-sonnet': {
    inputPerMtok: 3,
    outputPerMtok: 15,
  },
}

const MULTIPLIERS: CacheMultipliers = {
  cacheRead: 0.1,
  cacheWrite1h: 2,
  cacheWrite5m: 1.25,
}

function makeTotals(overrides: Partial<UsageTotals> = {}): UsageTotals {
  return {
    cacheRead: 0,
    cacheWrite: 0,
    input: 1_000_000,
    output: 100_000,
    requests: 2,
    ...overrides,
  }
}

function makeBudget(overrides: Partial<BudgetConfig> = {}): BudgetConfig {
  return {
    ceiling: { daily: undefined, monthly: 100 },
    emergencyPerGrant: 10,
    emergencyReserve: 20,
    emergencyTtlMinutes: 60,
    printAbsoluteFigures: false,
    stretch: { daily: undefined, monthly: 80 },
    target: { daily: undefined, monthly: 50 },
    warnEveryPct: 10,
    ...overrides,
  }
}

function makeScan(overrides: Partial<UsageScan> = {}): UsageScan {
  const standardTotals = makeTotals({ requests: 3 })
  const fastTotals = makeTotals({ requests: 2 })
  return {
    byDay: new Map<string, UsageTotals>([
      ['2026-11-27', standardTotals],
      ['2026-11-28', fastTotals],
    ]),
    byModel: new Map<string, UsageTotals>([
      [
        'claude-sonnet',
        makeTotals({ input: 2_000_000, output: 200_000, requests: 5 }),
      ],
    ]),
    byModelSpeed: new Map([
      [
        'claude-sonnet|standard',
        { ...standardTotals, model: 'claude-sonnet', speed: 'standard' },
      ],
      [
        'claude-sonnet|fast',
        { ...fastTotals, model: 'claude-sonnet', speed: 'fast' },
      ],
    ]),
    byProject: new Map<string, UsageTotals>([
      ['proj-<alpha>', standardTotals],
      ['proj-beta', fastTotals],
    ]),
    dedup: {
      duplicatesDropped: 1,
      keylessRecords: 0,
      multiRequestMessageIds: 0,
      recordsSeen: 6,
    },
    filesScanned: 2,
    totals: makeTotals({ input: 2_000_000, output: 200_000, requests: 5 }),
    ...overrides,
  }
}

test('escapeHtml escapes special HTML characters', () => {
  assert.equal(escapeHtml('plain'), 'plain')
  assert.equal(
    escapeHtml(`<a href="x" title='y'>&</a>`),
    '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
  )
})

test('ditherBar clamps fractions, renders partial ramp cells, and handles zero width', () => {
  assert.equal(ditherBar(-0.5, 4), '░░░░')
  assert.equal(ditherBar(0, 4), '░░░░')
  assert.equal(ditherBar(1, 4), '████')
  assert.equal(ditherBar(1.5, 4), '████')
  assert.equal(ditherBar(0.5, 0), '')
  // default 40 cells
  assert.equal(ditherBar(1).length, 40)
  // exact=0.1 -> full=0, step=0 -> '░' + 9 '░'
  assert.equal(ditherBar(0.01, 10), '░░░░░░░░░░')
  // exact=5.5 -> full=5, remainder=0.5, step=2 -> '▒'
  assert.equal(ditherBar(0.55, 10), '█████▒░░░░')
  // exact=5.8 -> full=5, remainder=0.8, step=3 -> '▓'
  assert.equal(ditherBar(0.58, 10), '█████▓░░░░')
})

test('showsFigures reflects printAbsoluteFigures opt-in', () => {
  assert.equal(showsFigures(undefined), false)
  assert.equal(showsFigures(makeBudget({ printAbsoluteFigures: false })), false)
  assert.equal(showsFigures(makeBudget({ printAbsoluteFigures: true })), true)
})

test('pickerSection returns empty string for empty groups and renders escaped select rows', () => {
  assert.equal(pickerSection([]), '')

  const groups: PickerGroup[] = [
    {
      choices: [
        {
          id: 'model-a',
          isDefault: true,
          label: 'Model A',
          note: 'fast',
          selected: true,
        },
      ],
      name: 'claude<1>',
      title: 'Claude',
    },
  ]
  const html = pickerSection(groups)
  assert.match(html, /<section id="model-picker">/)
  assert.match(html, /id="picker-claude&lt;1&gt;"/)
  assert.match(html, /data-saved-for="claude&lt;1&gt;"/)
  assert.match(html, /<select id="claude&lt;1&gt;" name="claude&lt;1&gt;">/)
})

test('renderSpendReportHtml renders full report with absolute figures, pickers, and sound dedup', () => {
  const html = renderSpendReportHtml({
    budget: makeBudget({ printAbsoluteFigures: true }),
    generatedAtIso: '2026-11-29T00:00:00Z',
    models: MODELS,
    multipliers: MULTIPLIERS,
    pickers: [
      {
        choices: [
          {
            id: 'sonnet',
            isDefault: true,
            label: 'Sonnet',
            note: '',
            selected: true,
          },
        ],
        name: 'anthropic',
        title: 'Anthropic',
      },
    ],
    scan: makeScan(),
    usd: 60,
    windowFromIso: '2026-11-01T00:00:00Z',
  })

  assert.match(html, /^<!doctype html>/)
  assert.match(html, /2 transcript file\(s\), 5 billed request\(s\)/)
  assert.match(html, /class="meter stretch"/)
  assert.match(html, /40\.0% left<\/strong> · tier <strong>stretch<\/strong>/)
  assert.match(html, /\$60\.00 of \$100\.00/)
  assert.match(html, /<section id="model-picker">/)
  assert.match(html, /proj-&lt;alpha&gt;/)
  assert.match(html, /<th class="r">cost<\/th>/)
  assert.match(html, /<th class="r">cost band<\/th>/)
  // Standard speed renders single dollar amount; fast speed renders a band ("X to Y")
  assert.match(
    html,
    /<td>standard<\/td><td class="r" data-sort="3">3<\/td><td class="r">\$4\.50<\/td>/,
  )
  assert.match(
    html,
    /<td>fast<\/td><td class="r" data-sort="2">2<\/td><td class="r">\$4\.50 to \$9\.00<\/td>/,
  )
  assert.match(html, /The dedup key held\./)
  assert.equal(html.includes(PICKER_SCRIPT), true)
})

test('renderSpendReportHtml withholds dollar figures when printAbsoluteFigures is false and handles keyless dedup warning', () => {
  const html = renderSpendReportHtml({
    budget: makeBudget({ printAbsoluteFigures: false }),
    generatedAtIso: '2026-11-29T00:00:00Z',
    models: MODELS,
    multipliers: MULTIPLIERS,
    scan: makeScan({
      dedup: {
        duplicatesDropped: 0,
        keylessRecords: 2,
        multiRequestMessageIds: 0,
        recordsSeen: 5,
      },
    }),
    usd: 25,
    windowFromIso: '2026-11-01T00:00:00Z',
  })

  assert.match(html, /class="meter target"/)
  assert.match(
    html,
    /Absolute figures are withheld: this budget sets printAbsoluteFigures to false\./,
  )
  assert.equal(html.includes('<section id="model-picker">'), false)
  assert.equal(html.includes('<th class="r">cost</th>'), false)
  assert.equal(html.includes('<th class="r">cost band</th>'), false)
  assert.match(html, /unkeyed records make the total an OVERSTATEMENT/)
})

test('renderSpendReportHtml handles missing budget, missing ceiling, zero-peak days, and split-id dedup warning', () => {
  const emptyScan: UsageScan = {
    byDay: new Map<string, UsageTotals>([
      ['2026-11-28', makeTotals({ input: 0, output: 0, requests: 1 })],
    ]),
    byModel: new Map(),
    byModelSpeed: new Map(),
    byProject: new Map(),
    dedup: {
      duplicatesDropped: 0,
      keylessRecords: 0,
      multiRequestMessageIds: 3,
      recordsSeen: 4,
    },
    filesScanned: 1,
    totals: makeTotals({ input: 0, output: 0, requests: 1 }),
  }

  const noBudgetHtml = renderSpendReportHtml({
    budget: undefined,
    generatedAtIso: '2026-11-29T00:00:00Z',
    models: MODELS,
    multipliers: MULTIPLIERS,
    scan: emptyScan,
    usd: 0,
    windowFromIso: '2026-11-01T00:00:00Z',
  })
  assert.match(noBudgetHtml, /No budget is configured on this machine/)
  assert.match(
    noBudgetHtml,
    /ids split across requests make the total an UNDERSTATEMENT/,
  )
  assert.match(noBudgetHtml, /2026-11-28/)

  const noCeilingHtml = renderSpendReportHtml({
    budget: makeBudget({ ceiling: undefined }),
    generatedAtIso: '2026-11-29T00:00:00Z',
    models: MODELS,
    multipliers: MULTIPLIERS,
    scan: emptyScan,
    usd: 0,
    windowFromIso: '2026-11-01T00:00:00Z',
  })
  assert.match(noCeilingHtml, /This budget configures no ceiling tier/)
})
