import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import type { AvailabilityTable } from '../../../../.vowen/scripts/ai/provider/availability.mts'
import type { BudgetConfig } from '../../../../.vowen/scripts/spend/claude-usage.mts'
import type { ProviderSpend } from '../../../../.vowen/scripts/spend/offload.mts'
import {
  claudeSeatIsParked,
  collidingGaugeNames,
  formatOffloadGauge,
  formatOffloadGauges,
  formatSpendStatusline,
  GAUGE_WIDTH,
  gaugeModelName,
  hostBillsAnthropic,
  isProviderActive,
  neutralSpendLine,
  NEXT_MODEL_CARET,
  nextModelCaret,
  rateWindowLabel,
  remainingForBudget,
  STATUSLINE_STALE_MS,
} from '../../../../.vowen/scripts/spend/statusline-render.mts'
import { statuslinePlainText } from '../../../../.vowen/scripts/statusline/layout.mts'

function makeBudget(overrides: Partial<BudgetConfig> = {}): BudgetConfig {
  return {
    ceiling: { daily: 20, monthly: 400 },
    emergencyPerGrant: 10,
    emergencyReserve: 50,
    emergencyTtlMinutes: 60,
    printAbsoluteFigures: false,
    stretch: { daily: 10, monthly: 200 },
    target: { daily: 5, monthly: 100 },
    warnEveryPct: 10,
    ...overrides,
  }
}

function makeSpend(
  provider: ProviderSpend['provider'],
  overrides: Partial<ProviderSpend> = {},
): ProviderSpend {
  return {
    messages: 0,
    model: '',
    provider,
    usd: 0,
    windowRequests: 0,
    ...overrides,
  }
}

test('constants and nextModelCaret honor linked option', () => {
  assert.equal(GAUGE_WIDTH, 8)
  assert.equal(STATUSLINE_STALE_MS, 300_000)
  assert.equal(NEXT_MODEL_CARET, process.platform === 'darwin' ? ' ⌘⌄' : ' ⌄')
  assert.equal(nextModelCaret('claude', { linked: false }), '')
  const linked = nextModelCaret('fireworks-ai')
  assert.ok(
    linked.includes(
      'x-vowen-security--vowen://next-model?provider=fireworks-ai',
    ),
  )
  assert.equal(statuslinePlainText(linked), NEXT_MODEL_CARET)
})

test('remainingForBudget clamps and handles non-finite or non-positive budgets', () => {
  const budget = makeBudget({ target: { daily: 5, monthly: 200 } })
  assert.equal(remainingForBudget(Number.NaN, budget), 0)
  assert.equal(remainingForBudget(Number.POSITIVE_INFINITY, budget), 0)
  assert.equal(
    remainingForBudget(10, makeBudget({ target: { daily: 0, monthly: 0 } })),
    0,
  )
  assert.equal(remainingForBudget(-50, budget), 1)
  assert.equal(remainingForBudget(50, budget), 0.75)
  assert.equal(remainingForBudget(300, budget), 0)
})

test('rateWindowLabel formats hours, weeks, multi-hour, and multi-day windows', () => {
  assert.equal(rateWindowLabel(60), '/hr')
  assert.equal(rateWindowLabel(119), '/hr')
  assert.equal(rateWindowLabel(120), '/2h')
  assert.equal(rateWindowLabel(300), '/5h')
  assert.equal(rateWindowLabel(1440), '/1d')
  assert.equal(rateWindowLabel(2880), '/2d')
  assert.equal(rateWindowLabel(10_080), '/wk')
})

test('isProviderActive detects any non-zero activity or authoritative reading', () => {
  assert.equal(isProviderActive(makeSpend('fireworks-ai')), false)
  assert.equal(
    isProviderActive(makeSpend('openai', { authoritativeRemaining: 0 })),
    true,
  )
  assert.equal(isProviderActive(makeSpend('fireworks-ai', { usd: 0.01 })), true)
  assert.equal(isProviderActive(makeSpend('synthetic', { messages: 1 })), true)
  assert.equal(
    isProviderActive(makeSpend('synthetic', { windowRequests: 1 })),
    true,
  )
})

test('hostBillsAnthropic and claudeSeatIsParked inspect URLs and env vars', t => {
  assert.equal(hostBillsAnthropic('not-a-url'), false)
  assert.equal(hostBillsAnthropic('https://anthropic.com/v1'), true)
  assert.equal(hostBillsAnthropic('https://api.anthropic.com/v1'), true)
  assert.equal(hostBillsAnthropic('http://localhost:8080'), true)
  assert.equal(hostBillsAnthropic('http://127.0.0.1:4000'), true)
  assert.equal(hostBillsAnthropic('http://[::1]:4000'), true)
  assert.equal(hostBillsAnthropic('https://api.openai.com/v1'), false)

  assert.equal(claudeSeatIsParked({}), false)
  assert.equal(
    claudeSeatIsParked({ AI_BALANCER_PRIMARY_PROVIDER: 'anthropic' }),
    false,
  )
  assert.equal(
    claudeSeatIsParked({ AI_BALANCER_PRIMARY_PROVIDER: 'fireworks-ai' }),
    true,
  )
  assert.equal(
    claudeSeatIsParked({ ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }),
    false,
  )
  assert.equal(
    claudeSeatIsParked({ ANTHROPIC_BASE_URL: 'https://proxy.example.com' }),
    true,
  )

  const hadPrimary = Object.hasOwn(process.env, 'AI_BALANCER_PRIMARY_PROVIDER')
  const origPrimary = process.env['AI_BALANCER_PRIMARY_PROVIDER']
  const hadBase = Object.hasOwn(process.env, 'ANTHROPIC_BASE_URL')
  const origBase = process.env['ANTHROPIC_BASE_URL']
  t.after(() => {
    if (hadPrimary) {
      process.env['AI_BALANCER_PRIMARY_PROVIDER'] = origPrimary
    } else {
      delete process.env['AI_BALANCER_PRIMARY_PROVIDER']
    }
    if (hadBase) {
      process.env['ANTHROPIC_BASE_URL'] = origBase
    } else {
      delete process.env['ANTHROPIC_BASE_URL']
    }
  })
  delete process.env['AI_BALANCER_PRIMARY_PROVIDER']
  delete process.env['ANTHROPIC_BASE_URL']
  assert.equal(claudeSeatIsParked(), false)
})

test('gaugeModelName and collidingGaugeNames normalize and detect collisions', () => {
  const fw = makeSpend('fireworks-ai', {
    model: 'accounts/fireworks/models/glm-5p2',
  })
  const syn = makeSpend('synthetic', { model: 'hf:zai-org/GLM-5.2' })
  const codex = makeSpend('openai', { model: 'GPT-5.3-Codex' })
  const empty = makeSpend('openai', { model: '' })

  assert.equal(gaugeModelName(fw), 'glm-5.2')
  assert.equal(gaugeModelName(syn), 'glm-5.2')
  assert.equal(gaugeModelName(codex), 'gpt-5.3-codex')
  assert.equal(gaugeModelName(empty), 'codex')

  const collisions = collidingGaugeNames([fw, syn, codex])
  assert.deepEqual([...collisions], ['glm-5.2'])
  assert.deepEqual([...collidingGaugeNames([fw, codex])], [])
})

test('formatOffloadGauge covers readings, windows, availability, color, and links', () => {
  const nowMs = 1_000_000
  const table: AvailabilityTable = {
    'fireworks:kimi': { probedAtMs: nowMs - 10_000, up: true },
    'synthetic:glm': { probedAtMs: nowMs - 10_000, up: false },
  }

  // Fireworks USD with explicit rateWindowMinutes and color + links
  const fwText = formatOffloadGauge(
    makeSpend('fireworks-ai', {
      authoritativeUsd: 25,
      rateWindowMinutes: 2880,
    }),
    { availabilityTable: table, color: true, links: true, nowMs },
  )
  assert.ok(fwText.includes('\u001B[38;2;'))
  assert.ok(
    fwText.includes('https://app.fireworks.ai/account/billing?tab=usage'),
  )
  assert.equal(
    statuslinePlainText(fwText),
    `● FW 75% rem/2d${NEXT_MODEL_CARET}`,
  )

  // Fireworks default /mo window without color or links
  assert.equal(
    formatOffloadGauge(makeSpend('fireworks-ai', { usd: 50 }), {
      availabilityTable: table,
      nowMs,
    }),
    'FW 50% rem/mo',
  )

  // Non-finite authoritativeUsd or authoritativeRemaining degrades to unknown
  assert.equal(
    formatOffloadGauge(
      makeSpend('fireworks-ai', { authoritativeUsd: Number.POSITIVE_INFINITY }),
      { availabilityTable: table, nowMs },
    ),
    'FW unknown',
  )
  assert.equal(
    formatOffloadGauge(
      makeSpend('synthetic', { authoritativeRemaining: Number.NaN }),
      { availabilityTable: table, nowMs },
    ),
    'SYN unknown offline',
  )

  // Synthetic down/offline + cached-rollout + inactive color
  const synDown = formatOffloadGauge(
    makeSpend('synthetic', {
      quotaSource: 'cached-rollout',
      windowRequests: 100,
    }),
    {
      availabilityTable: table,
      color: true,
      inactive: true,
      nowMs,
    },
  )
  assert.ok(synDown.includes('\u001B[38;2;128;128;128m'))
  assert.equal(statuslinePlainText(synDown), '● SYN 80% rem/5h offline cached')

  // Unknown availability with valid reading appends " unknown"
  assert.equal(
    formatOffloadGauge(makeSpend('synthetic', { windowRequests: 0 }), {
      availabilityTable: {},
      nowMs,
    }),
    'SYN 100% rem/5h unknown',
  )

  // Seat (openai) with unknown authoritativeRemaining vs finite authoritativeRemaining
  assert.equal(
    formatOffloadGauge(makeSpend('openai'), {
      availabilityTable: table,
      nowMs,
    }),
    'OAI unknown',
  )
  assert.equal(
    formatOffloadGauge(makeSpend('openai', { authoritativeRemaining: 0.4 }), {
      availabilityTable: table,
      nowMs,
    }),
    'OAI 40% rem',
  )
  // No options argument at all
  assert.equal(formatOffloadGauge(makeSpend('openai')), 'OAI unknown')
})

test('formatOffloadGauges orders by GAUGE_PROVIDERS and joins with pipe', () => {
  const nowMs = 1_000_000
  const table: AvailabilityTable = {
    'fireworks:a': { probedAtMs: nowMs, up: true },
    'synthetic:b': { probedAtMs: nowMs, up: true },
  }
  const output = formatOffloadGauges(
    [
      makeSpend('synthetic', { windowRequests: 250 }),
      makeSpend('fireworks-ai', { usd: 10 }),
      makeSpend('openai', { authoritativeRemaining: 0.5 }),
    ],
    { availabilityTable: table, nowMs },
  )
  assert.equal(output, 'FW 90% rem/mo | OAI 50% rem | SYN 50% rem/5h')
})

test('neutralSpendLine and formatSpendStatusline cover session, budget, staleness, links, and compact truncation', t => {
  const hadPrimary = Object.hasOwn(process.env, 'AI_BALANCER_PRIMARY_PROVIDER')
  const origPrimary = process.env['AI_BALANCER_PRIMARY_PROVIDER']
  const hadBase = Object.hasOwn(process.env, 'ANTHROPIC_BASE_URL')
  const origBase = process.env['ANTHROPIC_BASE_URL']
  t.after(() => {
    if (hadPrimary) {
      process.env['AI_BALANCER_PRIMARY_PROVIDER'] = origPrimary
    } else {
      delete process.env['AI_BALANCER_PRIMARY_PROVIDER']
    }
    if (hadBase) {
      process.env['ANTHROPIC_BASE_URL'] = origBase
    } else {
      delete process.env['ANTHROPIC_BASE_URL']
    }
  })
  delete process.env['AI_BALANCER_PRIMARY_PROVIDER']
  delete process.env['ANTHROPIC_BASE_URL']

  assert.equal(neutralSpendLine('sonnet'), 'sonnet | no budget configured')
  assert.equal(
    neutralSpendLine('\u001B[31m   \u001B[0m'),
    'Claude | no budget configured',
  )

  const nowMs = 1_000_000
  const table: AvailabilityTable = {
    'fireworks:m': { probedAtMs: nowMs, up: true },
    'synthetic:m': { probedAtMs: nowMs, up: false },
  }

  // Full statusline with session, balanced mode, stale snapshot, ceiling tier, absolute figures, report link
  const full = formatSpendStatusline({
    activeProvider: 'anthropic',
    availabilityTable: table,
    balanced: true,
    budget: makeBudget({ printAbsoluteFigures: true }),
    columns: 200,
    links: true,
    nowMs,
    offload: [
      makeSpend('fireworks-ai', { usd: 25 }),
      makeSpend('openai', { authoritativeRemaining: 0.6 }),
    ],
    reportPath: '/tmp/vowen-report/index.html',
    session: {
      contextUsedPercent: 42.4,
      effort: 'high',
      fiveHour: { usedPercent: 30 },
      model: 'Opus 4.1',
      sevenDay: { usedPercent: 80 },
    },
    snapshot: { measuredAtMs: nowMs - STATUSLINE_STALE_MS, usd: 250 },
  })
  const plainFull = statuslinePlainText(full)
  assert.ok(plainFull.includes('Opus 4.1 · balanced'))
  assert.ok(plainFull.includes('ctx 42% used'))
  assert.ok(plainFull.includes('effort high'))
  assert.ok(plainFull.includes('Claude 20% rem/wk'))
  assert.ok(plainFull.includes('est 0% rem/mo ceiling 250/100'))
  assert.ok(plainFull.includes('stale'))
  assert.ok(full.includes('index.html'))

  // Model link caret when not balanced and not parked, plus unknown budget & non-anthropic active provider
  const withCaret = formatSpendStatusline({
    activeProvider: 'fireworks-ai',
    availabilityTable: table,
    balanced: false,
    budget: makeBudget(),
    columns: 200,
    links: true,
    nowMs,
    offload: [
      makeSpend('fireworks-ai', { usd: 100 }),
      makeSpend('synthetic', { windowRequests: 0 }),
    ],
    session: {
      fiveHour: { usedPercent: 100 },
    },
  })
  assert.ok(
    withCaret.includes('x-vowen-security--vowen://next-model?provider=claude'),
  )
  assert.ok(statuslinePlainText(withCaret).includes('Claude 0% rem/5h'))
  assert.ok(statuslinePlainText(withCaret).includes('est unknown/mo'))

  // Target tier + compact down provider with links=true (exercises compact offline branch without trailing caret)
  const compactOffline = formatSpendStatusline({
    availabilityTable: table,
    budget: makeBudget(),
    columns: 45,
    links: true,
    nowMs,
    offload: [makeSpend('synthetic', { windowRequests: 50 })],
    session: {
      model: 'Sonnet',
    },
    snapshot: { measuredAtMs: nowMs - 1000, usd: 40 },
  })
  const plainCompact = statuslinePlainText(compactOffline)
  assert.ok(plainCompact.includes('SYN offline'))
  assert.ok(compactOffline.includes('https://synthetic.new/billing'))

  // Session with undefined contextUsedPercent and stretch tier
  const stretchLine = formatSpendStatusline({
    availabilityTable: table,
    budget: makeBudget(),
    columns: 160,
    nowMs,
    session: {},
    snapshot: { measuredAtMs: nowMs - 1000, usd: 120 },
  })
  assert.ok(stretchLine.includes('ctx unknown used'))
  assert.ok(stretchLine.includes('est 0% rem/mo stretch'))
})
