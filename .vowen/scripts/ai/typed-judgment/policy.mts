import type { JudgmentProfile, JudgmentProfileName } from './types.mts'

export const JUDGMENT_COMPACTION_MAX_STATE_BYTES = 320 * 1024

export const JUDGMENT_PROFILES: Readonly<
  Record<JudgmentProfileName, JudgmentProfile>
> = Object.freeze({
  'compaction-v1': {
    deadlineMs: 10_000,
    maxAttempts: 1,
    maxQuestions: 64,
    maxStateBytes: JUDGMENT_COMPACTION_MAX_STATE_BYTES,
  },
  'explicit-v1': {
    deadlineMs: 10_000,
    maxAttempts: 1,
    maxQuestions: 16,
    maxStateBytes: 64 * 1024,
  },
  'hook-v1': {
    deadlineMs: 750,
    maxAttempts: 1,
    maxQuestions: 16,
    maxStateBytes: 16 * 1024,
  },
  'routing-v1': {
    deadlineMs: 1500,
    maxAttempts: 1,
    maxQuestions: 16,
    maxStateBytes: 16 * 1024,
  },
})

export const JUDGMENT_MODEL = 'jev-1.13.0'
export const JUDGMENT_DEFAULT_COOLDOWN_MS = 30_000
export const JUDGMENT_MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000
export const JUDGMENT_RESPONSE_LIMIT_BYTES = 1024 * 1024
export const JUDGMENT_ROUNDING_TOLERANCE = 0.01
