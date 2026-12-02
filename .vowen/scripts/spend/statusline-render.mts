import process from 'node:process'

import {
  GAUGE_PROVIDERS,
  normalizeModelName,
  PROVIDER_ANTHROPIC,
  PROVIDER_META,
  remainingFractionFor,
  shortModelName,
} from './offload.mts'
import type { GaugeProvider, ProviderSpend } from './offload.mts'
import { gaugeColor, paintSolid } from '../balancer/gauge-ramp.mts'
import type { Rgb } from '../balancer/gauge-ramp.mts'
import { METER_WIDTH, tierFor } from './claude-usage.mts'
import type { BudgetConfig } from './claude-usage.mts'
import { osc8Href, osc8Link } from './report/path.mts'
import { nextModelUrl } from '../cli/terminal-link.mts'
import { CLAUDE_TARGET } from '../ai/model/target-ids.mts'
import type { ModelTargetId } from '../ai/model/target-ids.mts'
import { servingStateFor } from '../ai/provider/availability.mts'
import type { AvailabilityTable } from '../ai/provider/availability.mts'
import { providerModelIsSelectable } from '../ai/provider/apis.mts'
import {
  fitStatuslineParts,
  statuslinePlainText,
  truncateStatuslineText,
} from '../statusline/layout.mts'
import type { StatuslinePart } from '../statusline/layout.mts'
import type { StatuslineSession } from '../statusline/session.mts'

export const NEXT_MODEL_CARET = process.platform === 'darwin' ? ' ⌘⌄' : ' ⌄'
export const GAUGE_WIDTH = METER_WIDTH
export const STATUSLINE_STALE_MS = 300_000

const PROVIDER_SHORT_LABELS: Readonly<Record<GaugeProvider, string>> = {
  'fireworks-ai': 'FW',
  openai: 'OAI',
  synthetic: 'SYN',
}
const INACTIVE_RGB: Rgb = { b: 128, g: 128, r: 128 }
const ANTHROPIC_HOST = 'anthropic.com'
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]']

export interface NextModelCaretOptions {
  linked?: boolean | undefined
}

export function nextModelCaret(
  target: ModelTargetId,
  options?: NextModelCaretOptions | undefined,
): string {
  const opts = { __proto__: null, ...options } as typeof options
  return opts?.linked === false
    ? ''
    : osc8Href(nextModelUrl(target), NEXT_MODEL_CARET)
}

export function remainingForBudget(
  spentUsd: number,
  budget: BudgetConfig,
): number {
  if (!Number.isFinite(spentUsd) || !(budget.target.monthly > 0)) {
    return 0
  }
  return Math.max(0, Math.min(1, 1 - spentUsd / budget.target.monthly))
}

export function rateWindowLabel(minutes: number): string {
  if (minutes < 120) {
    return '/hr'
  }
  if (minutes === 10_080) {
    return '/wk'
  }
  if (minutes < 1440) {
    return `/${Math.round(minutes / 60)}h`
  }
  return `/${Math.round(minutes / 1440)}d`
}

export function isProviderActive(spend: ProviderSpend): boolean {
  return (
    spend.authoritativeRemaining !== undefined ||
    spend.usd > 0 ||
    spend.messages > 0 ||
    spend.windowRequests > 0
  )
}

export function claudeSeatIsParked(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const primaryProvider = env['AI_BALANCER_PRIMARY_PROVIDER']
  const baseUrl = env['ANTHROPIC_BASE_URL']
  return (
    (primaryProvider !== undefined && primaryProvider !== PROVIDER_ANTHROPIC) ||
    (baseUrl !== undefined && hostBillsAnthropic(baseUrl) === false)
  )
}

export function hostBillsAnthropic(baseUrl: string): boolean {
  let host: string
  try {
    host = new URL(baseUrl).hostname
  } catch {
    return false
  }
  return (
    host === ANTHROPIC_HOST ||
    host.endsWith(`.${ANTHROPIC_HOST}`) ||
    LOOPBACK_HOSTS.includes(host)
  )
}

export function gaugeModelName(spend: ProviderSpend): string {
  const name = providerModelIsSelectable(spend.provider)
    ? shortModelName(spend.model)
    : normalizeModelName(spend.model)
  return name || PROVIDER_META[spend.provider].label
}

export function collidingGaugeNames(
  spends: readonly ProviderSpend[],
): Set<string> {
  const seen = new Set<string>()
  const colliding = new Set<string>()
  for (const spend of spends) {
    const name = gaugeModelName(spend)
    if (seen.has(name)) {
      colliding.add(name)
    } else {
      seen.add(name)
    }
  }
  return colliding
}

export interface OffloadGaugeOptions {
  readonly availabilityTable?: AvailabilityTable | undefined
  readonly color?: boolean | undefined
  readonly links?: boolean | undefined
  readonly index?: number | undefined
  readonly inactive?: boolean | undefined
  readonly labelProvider?: boolean | undefined
  readonly total?: number | undefined
  readonly nowMs?: number | undefined
}

function providerRemaining(spend: ProviderSpend): number | undefined {
  if (
    PROVIDER_META[spend.provider].quota.kind === 'seat' &&
    !Number.isFinite(spend.authoritativeRemaining)
  ) {
    return undefined
  }
  if (
    (spend.authoritativeUsd !== undefined &&
      !Number.isFinite(spend.authoritativeUsd)) ||
    (spend.authoritativeRemaining !== undefined &&
      !Number.isFinite(spend.authoritativeRemaining))
  ) {
    return undefined
  }
  const remaining = remainingFractionFor(spend)
  return typeof remaining === 'number' && Number.isFinite(remaining)
    ? remaining
    : undefined
}

function providerWindow(spend: ProviderSpend): string {
  if (
    typeof spend.rateWindowMinutes === 'number' &&
    Number.isFinite(spend.rateWindowMinutes) &&
    spend.rateWindowMinutes > 0
  ) {
    return rateWindowLabel(spend.rateWindowMinutes)
  }
  const { quota } = PROVIDER_META[spend.provider]
  return quota.kind === 'usd'
    ? '/mo'
    : quota.kind === 'requests'
      ? rateWindowLabel(quota.windowMs / 60_000)
      : ''
}

function providerPart(
  spend: ProviderSpend,
  config: OffloadGaugeOptions,
): StatuslinePart {
  const opts = { __proto__: null, ...config } as typeof config
  const remaining = providerRemaining(spend)
  const label = `${opts.color === true ? '● ' : ''}${PROVIDER_SHORT_LABELS[spend.provider]}`
  const serving = servingStateFor(
    spend.provider,
    opts.availabilityTable,
    opts.nowMs ?? Date.now(),
  )
  const reading =
    remaining === undefined ? 'unknown' : `${Math.round(remaining * 100)}%`
  const window = remaining === undefined ? '' : providerWindow(spend)
  const state =
    serving === 'down'
      ? ' offline'
      : serving === 'unknown' && remaining !== undefined
        ? ' unknown'
        : ''
  const cached = spend.quotaSource === 'cached-rollout' ? ' cached' : ''
  return {
    id: spend.provider,
    text: `${label} ${reading}${remaining === undefined ? '' : ' rem'}${window}${state}${cached}${opts.links === true ? NEXT_MODEL_CARET : ''}`,
    compact:
      serving === 'down'
        ? `${label} offline${cached}`
        : `${label} ${reading}${window}${state}${cached}${opts.links === true ? NEXT_MODEL_CARET : ''}`,
    priority: serving === 'down' || remaining === 0 ? 100 : 40,
  }
}

function decorateProvider(
  text: string,
  spend: ProviderSpend,
  config: OffloadGaugeOptions,
): string {
  const opts = { __proto__: null, ...config } as typeof config
  const rgb =
    opts.inactive === true
      ? INACTIVE_RGB
      : gaugeColor({
          index: opts.index ?? 0,
          remaining: providerRemaining(spend),
          total: opts.total ?? 1,
        })
  const marked =
    opts.color === true && text.startsWith('●')
      ? `${paintSolid('●', rgb)}${text.slice(1)}`
      : text
  if (opts.links !== true) {
    return marked
  }
  const caret = marked.endsWith(NEXT_MODEL_CARET)
  return (
    osc8Href(
      PROVIDER_META[spend.provider].dashboardUrl,
      caret ? marked.slice(0, -NEXT_MODEL_CARET.length) : marked,
    ) + (caret ? nextModelCaret(spend.provider) : '')
  )
}

export function formatOffloadGauge(
  spend: ProviderSpend,
  options?: OffloadGaugeOptions | undefined,
): string {
  const opts = options ?? {}
  const part = providerPart(spend, opts)
  return decorateProvider(part.text, spend, opts)
}

export function formatOffloadGauges(
  spends: readonly ProviderSpend[],
  options?: OffloadGaugeOptions | undefined,
): string {
  const ordered = GAUGE_PROVIDERS.flatMap(provider =>
    spends.filter(spend => spend.provider === provider),
  )
  return ordered
    .map((spend, index) =>
      formatOffloadGauge(spend, {
        ...options,
        index,
        total: GAUGE_PROVIDERS.length,
      }),
    )
    .join(' | ')
}

export interface StatuslineRenderConfig {
  readonly budget?: BudgetConfig | undefined
  readonly color?: boolean | undefined
  readonly links?: boolean | undefined
  readonly model?: string | undefined
  readonly session?: StatuslineSession | undefined
  readonly columns?: number | undefined
  readonly activeProvider?: string | undefined
  readonly balanced?: boolean | undefined
  readonly offload?: readonly ProviderSpend[] | undefined
  readonly availabilityTable?: AvailabilityTable | undefined
  readonly nowMs?: number | undefined
  readonly reportPath?: string | undefined
  readonly snapshot?:
    | { readonly usd: number; readonly measuredAtMs?: number | undefined }
    | undefined
}

function appendSessionQuota(
  parts: StatuslinePart[],
  session: StatuslineSession,
  config: StatuslineRenderConfig,
): void {
  const windows = [
    { quota: session.fiveHour, label: '/5h' },
    { quota: session.sevenDay, label: '/wk' },
  ].filter(
    window =>
      typeof window.quota?.usedPercent === 'number' &&
      Number.isFinite(window.quota.usedPercent),
  )
  windows.sort(
    (left, right) => right.quota!.usedPercent - left.quota!.usedPercent,
  )
  const limiting = windows[0]
  if (limiting) {
    const remaining = Math.round(
      Math.max(0, Math.min(100, 100 - limiting.quota!.usedPercent)),
    )
    parts.push({
      id: 'claude',
      text: `Claude ${remaining}% rem${limiting.label}`,
      compact: `Claude ${remaining}%${limiting.label}`,
      priority:
        remaining === 0
          ? 100
          : config.activeProvider === PROVIDER_ANTHROPIC
            ? 90
            : 45,
    })
  }
}

function sessionParts(config: StatuslineRenderConfig): StatuslinePart[] {
  const session = config.session
  const model =
    statuslinePlainText(session?.model ?? config.model ?? 'Claude').trim() ||
    'Claude'
  const mode = config.balanced === true ? ' · balanced' : ''
  const advance =
    config.links === true && config.balanced !== true && !claudeSeatIsParked()
      ? NEXT_MODEL_CARET
      : ''
  const parts: StatuslinePart[] = [
    {
      id: 'model',
      text: `${truncateStatuslineText(model, 32)}${mode}${advance}`,
      compact: `${truncateStatuslineText(model, 16)}${mode}`,
      priority: 110,
    },
  ]
  if (session) {
    const context =
      typeof session.contextUsedPercent === 'number' &&
      Number.isFinite(session.contextUsedPercent)
        ? `${Math.round(Math.max(0, Math.min(100, session.contextUsedPercent)))}%`
        : 'unknown'
    parts.push({
      id: 'context',
      text: `ctx ${context} used`,
      compact: `ctx ${context}`,
      priority: 95,
    })
    if (session.effort) {
      parts.push({
        id: 'effort',
        text: `effort ${statuslinePlainText(session.effort)}`,
        priority: 20,
      })
    }
    appendSessionQuota(parts, session, config)
  }
  return parts
}

function budgetPart(config: StatuslineRenderConfig): StatuslinePart {
  const budget = config.budget
  if (!budget) {
    return {
      id: 'budget',
      text: 'no budget configured',
      compact: 'no budget',
      priority: 10,
    }
  }
  const usd = config.snapshot?.usd
  if (typeof usd !== 'number' || !Number.isFinite(usd)) {
    return { id: 'budget', text: 'est unknown/mo', priority: 60 }
  }
  const tier = tierFor(usd, budget)
  const state = tier === 'target' ? '' : ` ${tier}`
  const remaining = Math.round(remainingForBudget(usd, budget) * 100)
  const figures = budget.printAbsoluteFigures
    ? ` ${usd}/${budget.target.monthly}`
    : ''
  return {
    id: 'budget',
    text: `est ${remaining}% rem/mo${state}${figures}`,
    compact: `est ${remaining}%/mo${state}${figures}`,
    priority: tier === 'target' ? 35 : 100,
  }
}

export function neutralSpendLine(model: string | undefined): string {
  return formatSpendStatusline({ model })
}

export function formatSpendStatusline(config: StatuslineRenderConfig): string {
  const parts = sessionParts(config)
  const spends = GAUGE_PROVIDERS.flatMap(provider =>
    (config.offload ?? []).filter(spend => spend.provider === provider),
  )
  for (let i = 0, { length } = spends; i < length; i += 1) {
    const spend = spends[i]!
    const part = providerPart(spend, config)
    parts.push({
      ...part,
      priority:
        spend.provider === config.activeProvider
          ? Math.max(part.priority, 90)
          : part.priority,
    })
  }
  parts.push(budgetPart(config))
  const measuredAtMs = config.snapshot?.measuredAtMs
  if (
    typeof measuredAtMs === 'number' &&
    Number.isFinite(measuredAtMs) &&
    (config.nowMs ?? Date.now()) - measuredAtMs >= STATUSLINE_STALE_MS
  ) {
    parts.push({ id: 'freshness', text: 'stale', priority: 105 })
  }
  return fitStatuslineParts(parts, { columns: config.columns })
    .map(part => {
      const spend = spends.find(candidate => candidate.provider === part.id)
      if (spend) {
        return decorateProvider(part.text, spend, {
          ...config,
          index: GAUGE_PROVIDERS.indexOf(spend.provider),
          total: GAUGE_PROVIDERS.length,
        })
      }
      if (
        part.id === 'model' &&
        config.links === true &&
        part.text.endsWith(NEXT_MODEL_CARET)
      ) {
        return (
          part.text.slice(0, -NEXT_MODEL_CARET.length) +
          nextModelCaret(CLAUDE_TARGET)
        )
      }
      return part.id === 'budget' && config.links === true && config.reportPath
        ? osc8Link(config.reportPath, part.text)
        : part.text
    })
    .join(' | ')
}
