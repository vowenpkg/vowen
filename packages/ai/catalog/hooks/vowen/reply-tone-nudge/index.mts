#!/usr/bin/env node
// @dispatch-snapshot-exclude
import crypto from 'node:crypto'

import { evaluateJudgment } from '../../../../../../.vowen/scripts/ai/typed-judgment/client.mts'
import { evaluateTone } from '../../../../../../.vowen/scripts/prose/tone/evaluate.mts'
import {
  ToneRequestCoordinator,
  ToneSessionCache,
} from '../../../../../../.vowen/scripts/prose/tone/cache.mts'
import { TONE_CATALOG_VERSION } from '../../../../../../.vowen/scripts/prose/tone/catalog.mts'
import { toneModeFor } from '../../../../../../.vowen/scripts/prose/tone/config.mts'
import { readToneConfig } from '../../../../../../.vowen/scripts/prose/tone/settings.mts'

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import { readLastAssistantTurnSnapshot } from '../_shared/transcript.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { AssistantTurnSnapshot } from '../_shared/transcript.mts'
import type { EvaluateJudgment } from '../../../../../../.vowen/scripts/ai/typed-judgment/service.mts'
import type { ToneConfig } from '../../../../../../.vowen/scripts/prose/tone/types.mts'

export interface ReplyToneDependencies {
  readonly cache?: ToneSessionCache | undefined
  readonly config: () => ToneConfig
  readonly evaluateJudgment?: EvaluateJudgment | undefined
  readonly readTurn: (
    payload: ToolCallPayload,
  ) => AssistantTurnSnapshot | undefined
}

export function createReplyToneCheck(
  dependencies: ReplyToneDependencies,
): (payload: ToolCallPayload) => Promise<GuardResult> {
  const cache = dependencies.cache ?? new ToneSessionCache()
  const coordinator = new ToneRequestCoordinator()
  return async payload => {
    if (payload.stop_hook_active === true) {
      return undefined
    }
    const config = dependencies.config()
    const mode = toneModeFor(config, 'agent-reply')
    if (mode !== 'advisory' && mode !== 'shadow') {
      return undefined
    }
    if (dependencies.evaluateJudgment === undefined) {
      return undefined
    }
    const turn = dependencies.readTurn(payload)
    if (turn === undefined || turn.text.length === 0) {
      return undefined
    }
    const { text } = turn
    const digest = crypto.createHash('sha256').update(text).digest('hex')
    const key = `${payload.transcript_path ?? 'unknown'}:${turn.identity}:${digest}:${TONE_CATALOG_VERSION}:${config.settingsVersion ?? '1'}`
    if (!cache.claim(key)) {
      return undefined
    }
    const signal = coordinator.begin()
    const evaluated = await evaluateTone(text, 'agent-reply', config, {
      evaluateJudgment: dependencies.evaluateJudgment,
      signal,
    })
    return evaluated.reminder === undefined
      ? undefined
      : notify(`reply-tone-nudge: ${evaluated.reminder}`)
  }
}

export const check = createReplyToneCheck({
  config: readToneConfig,
  evaluateJudgment,
  readTurn: payload => readLastAssistantTurnSnapshot(payload.transcript_path),
})

export const hook = defineHook({
  check,
  event: 'Stop',
  global: true,
  type: 'nudge',
})

void runHook(hook, import.meta.url)
