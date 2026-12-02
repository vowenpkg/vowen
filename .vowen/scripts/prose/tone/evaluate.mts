import crypto from 'node:crypto'

import { scanSecretValues } from '../../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'
import { JudgmentError } from '../../ai/typed-judgment/errors.mts'

import { TONE_CATALOG_VERSION } from './catalog.mts'
import { validToneCalibrationReceipt } from './calibration.mts'
import { toneModeFor } from './config.mts'
import { eligibleToneInput } from './input.mts'
import { toneReminder } from './policy.mts'
import { buildToneRequest } from './request.mts'
import { parseToneLabels } from './response.mts'
import type {
  ToneConfig,
  ToneEvaluationOptions,
  ToneLabels,
  ToneMode,
  ToneReceipt,
  ToneSurface,
} from './types.mts'

export async function evaluateTone(
  source: string,
  surface: ToneSurface,
  config: ToneConfig,
  options: ToneEvaluationOptions = {},
): Promise<{
  readonly receipt: ToneReceipt
  readonly reminder?: string | undefined
}> {
  const opts = { __proto__: null, ...options } as ToneEvaluationOptions
  const digest = crypto.createHash('sha256').update(source).digest('hex')
  const base = {
    cacheOutcome: 'miss',
    catalogVersion: TONE_CATALOG_VERSION,
    digest,
    labels: {},
    requestCount: 0,
    settingsVersion: config.settingsVersion ?? '1',
    surface,
  } as const
  const mode = toneModeFor(config, surface)
  if (mode === 'off') {
    return { receipt: { ...base, reason: 'not-opted-in', status: 'skipped' } }
  }
  const eligible = eligibleToneInput(source)
  if (eligible.text === undefined) {
    return {
      receipt: {
        ...base,
        reason: eligible.reason ?? 'ineligible',
        status: 'skipped',
      },
    }
  }
  if (opts.evaluateJudgment === undefined) {
    return {
      receipt: {
        ...base,
        reason: 'provider-unavailable',
        status: 'unavailable',
      },
    }
  }
  if (toneSignalAborted(opts.signal)) {
    return {
      receipt: { ...base, reason: 'cancelled', status: 'unavailable' },
    }
  }
  const request = buildToneRequest(eligible.text, surface, mode)
  if (scanSecretValues(JSON.stringify(request)) !== undefined) {
    return {
      receipt: { ...base, reason: 'private-content', status: 'skipped' },
    }
  }
  const started = performance.now()
  try {
    const result = await opts.evaluateJudgment(request, {
      signal: opts.signal,
    })
    if (toneSignalAborted(opts.signal)) {
      return {
        receipt: {
          ...base,
          reason: 'cancelled',
          requestCount: 1,
          status: 'unavailable',
        },
      }
    }
    if (!result.ok) {
      return {
        receipt: {
          ...base,
          reason: result.code,
          requestCount: 1,
          status: 'unavailable',
        },
      }
    }
    const parsed = parseToneLabels(result)
    if (parsed === undefined) {
      return {
        receipt: {
          ...base,
          reason: 'malformed-response',
          requestCount: 1,
          status: 'unavailable',
        },
      }
    }
    return {
      receipt: {
        ...base,
        confidence: parsed.confidence,
        distributions: parsed.distributions,
        durationMs: performance.now() - started,
        labels: parsed.labels,
        model: result.receipt.model,
        reason: 'advisory-only',
        requestCount: 1,
        status: 'advisory',
        usage: {
          input: result.receipt.usage.inputTokens,
          output: result.receipt.usage.outputTokens,
        },
      },
      reminder: advisoryToneReminder(
        mode,
        config,
        surface,
        parsed.labels,
        parsed.confidence,
        result.receipt.model,
      ),
    }
  } catch (error) {
    return {
      receipt: {
        ...base,
        reason: toneFailureReason(error, opts.signal),
        requestCount: 1,
        status: 'unavailable',
      },
    }
  }
}

function toneSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function advisoryToneReminder(
  mode: ToneMode,
  config: ToneConfig,
  surface: ToneSurface,
  labels: ToneLabels,
  confidence: number,
  model: string | undefined,
): string | undefined {
  const calibrated =
    model !== undefined &&
    config.calibrationEvidence?.some(evidence =>
      validToneCalibrationReceipt(evidence, { model, surface }),
    ) === true
  return mode === 'advisory' && calibrated
    ? toneReminder(labels, confidence)
    : undefined
}

function toneFailureReason(
  error: unknown,
  signal: AbortSignal | undefined,
): string {
  if (signal?.aborted === true) {
    return 'cancelled'
  }
  return error instanceof JudgmentError ? error.code : 'provider-unavailable'
}
