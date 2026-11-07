#!/usr/bin/env node
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { evaluateTone } from '../prose/tone/evaluate.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ChoiceAnswer } from '../ai/typed-judgment/types.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

function answer(probabilities: Readonly<Record<string, number>>): ChoiceAnswer {
  const choice = Object.entries(probabilities).toSorted(
    (first, second) => second[1] - first[1],
  )[0]![0]
  return {
    choice,
    confidence: probabilities[choice]!,
    probabilities,
    type: 'choice',
  }
}

function neutralResult(): never {
  return {
    ok: true,
    answers: {
      clarity: answer({ ambiguous: 0, clear: 1, missing_context: 0 }),
      constructiveness: answer({
        actionable: 1,
        dismissive: 0,
        informational: 0,
        insufficient_context: 0,
      }),
      literalness: answer({
        figurative: 0,
        insufficient_context: 0,
        literal: 1,
        sarcastic: 0,
      }),
      tension: answer({
        confrontational: 0,
        insufficient_context: 0,
        measured: 1,
        personally_hostile: 0,
      }),
    },
    receipt: {
      costStatus: 'unavailable',
      model: 'fixture-model',
      usage: { inputTokens: 0, outputTokens: 0 },
      usageStatus: 'provider-reported',
    },
  } as never
}

export async function proseSemanticBoundaryFindings(): Promise<string[]> {
  let calls = 0
  const off = await evaluateTone(
    'Selected prose.',
    'agent-reply',
    { externalTransmissionAccepted: false, surfaces: {} },
    {
      evaluateJudgment: async () => {
        calls += 1
        return neutralResult()
      },
    },
  )
  const manual = await evaluateTone(
    'Selected prose.',
    'agent-reply',
    {
      externalTransmissionAccepted: true,
      externalTransmissionScope: 'user',
      surfaces: { 'agent-reply': 'manual' },
    },
    { evaluateJudgment: async () => neutralResult() },
  )
  const findings: string[] = []
  if (calls !== 0 || off.receipt.status !== 'skipped') {
    findings.push('off mode can send a semantic request')
  }
  if (manual.reminder !== undefined) {
    findings.push('manual mode can emit an automatic reminder')
  }
  return findings
}

export async function main(): Promise<number> {
  const findings = await proseSemanticBoundaryFindings()
  for (const finding of findings) {
    logger.error(finding)
  }
  return findings.length === 0 ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks semantic prose review stays opt-in, advisory, and separate',
  help: 'Usage: node scripts/vowen/check/prose-semantic-boundary-is-safe.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
