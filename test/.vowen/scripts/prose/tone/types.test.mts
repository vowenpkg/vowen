import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  ToneCalibrationEvidence,
  ToneCalibrationObservation,
  ToneCalibrationReceipt,
  ToneConfig,
  ToneDistribution,
  ToneDistributions,
  ToneEvaluationOptions,
  ToneLabels,
  ToneMode,
  ToneReceipt,
  ToneSurface,
} from '../../../../../.vowen/scripts/prose/tone/types.mts'

describe('prose/tone/types', () => {
  it('loads as a type-only module at runtime', async () => {
    const mod =
      await import('../../../../../.vowen/scripts/prose/tone/types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('supports all tone configuration, calibration, and receipt contracts', async () => {
    const modes: readonly ToneMode[] = ['off', 'manual', 'shadow', 'advisory']
    const surfaces: readonly ToneSurface[] = [
      'agent-reply',
      'documentation',
      'github-issue-body',
      'github-pr-body',
    ]

    const observation: ToneCalibrationObservation = {
      actualPositive: true,
      family: 'concise-doc',
      positiveProbability: 0.91,
      predicted: 'positive',
    }

    const calibrationReceipt: ToneCalibrationReceipt = {
      abstention: 0.05,
      brierScore: 0.04,
      calibrationError: 0.02,
      catalogVersion: '1.0.0',
      classifierRevision: 'rev-1',
      corpusDigest: 'sha256:corpus',
      developmentFamilies: 10,
      developmentFamilyDigest: 'sha256:dev-fam',
      developmentSamples: 100,
      holdoutFamilies: 5,
      holdoutFamilyDigest: 'sha256:holdout-fam',
      holdoutSamples: 50,
      lowerConfidenceBound: 0.85,
      model: 'test-model',
      precision: 0.93,
      recall: 0.9,
      surface: surfaces[1]!,
    }

    const evidence: ToneCalibrationEvidence = {
      development: [observation],
      holdout: [
        {
          actualPositive: false,
          family: 'terse-reply',
          positiveProbability: 0.12,
          predicted: 'negative',
        },
      ],
      receipt: calibrationReceipt,
    }

    const config: ToneConfig = {
      calibrationEvidence: [evidence],
      externalTransmissionAccepted: true,
      externalTransmissionScope: 'user',
      settingsVersion: 'v1',
      surfaces: {
        [surfaces[0]!]: modes[2],
        [surfaces[1]!]: modes[3],
      },
    }

    const controller = new AbortController()
    const evalOptions: ToneEvaluationOptions = {
      evaluateJudgment: undefined,
      signal: controller.signal,
    }

    const distribution: ToneDistribution = { direct: 0.8, indirect: 0.2 }
    const distributions: ToneDistributions = { directness: distribution }
    const labels: ToneLabels = { directness: 'direct' }

    const receipt: ToneReceipt = {
      cacheOutcome: 'miss',
      catalogVersion: '1.0.0',
      confidence: 0.8,
      digest: 'sha256:text',
      distributions,
      durationMs: 42,
      labels,
      model: 'test-model',
      reason: 'ok',
      requestCount: 1,
      settingsVersion: 'v1',
      status: 'advisory',
      surface: 'documentation',
      usage: { input: 20, output: 10 },
    }

    assert.equal(modes.length, 4)
    assert.equal(surfaces.length, 4)
    assert.equal(config.externalTransmissionAccepted, true)
    assert.equal(evalOptions.signal, controller.signal)
    assert.equal(receipt.distributions?.directness?.direct, 0.8)
    assert.equal(receipt.usage?.input, 20)
  })
})
