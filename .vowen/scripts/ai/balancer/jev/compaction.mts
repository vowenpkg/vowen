import crypto from 'node:crypto'

import {
  JEV_COMPACTION_COOLDOWN_MS,
  JEV_COMPACTION_MAX_BATCHES,
  JEV_COMPACTION_MAX_CONCURRENCY,
  JEV_COMPACTION_MAX_COOLDOWNS,
  JEV_COMPACTION_OPERATION_TIMEOUT_MS,
  JEV_COMPACTION_QUESTION_BATCH_SIZE,
} from './constants.mts'
import { applyJevAnswers } from './decisions.mts'
import { buildJevState, collectToolCalls, objectValue } from './messages.mts'
import { selectOldestFittingCalls } from './protocol.mts'
import type {
  JevCompactionOptions,
  JevCompactor,
  JsonRecord,
} from './types.mts'

export type { JevCompactionOptions, JevCompactor } from './types.mts'

function withJevSignal<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason)
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    operation.then(
      value => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

function noJevCapacity(
  candidates: readonly unknown[],
  active: number,
  maxConcurrency: number,
): boolean {
  return candidates.length === 0 || active >= maxConcurrency
}

function withinJevCooldown(
  previous: number | undefined,
  currentTime: number,
  cooldownMs: number,
): boolean {
  return previous !== undefined && currentTime - previous < cooldownMs
}

export function createJevCompactor(config: JevCompactionOptions): JevCompactor {
  const settings = { __proto__: null, ...config } as JevCompactionOptions
  const cooldownMs = settings.cooldownMs ?? JEV_COMPACTION_COOLDOWN_MS
  const maxConcurrency = Math.max(
    1,
    Math.floor(settings.maxConcurrency ?? JEV_COMPACTION_MAX_CONCURRENCY),
  )
  const maxCooldownEntries = Math.max(
    1,
    Math.floor(settings.maxCooldownEntries ?? JEV_COMPACTION_MAX_COOLDOWNS),
  )
  const now = settings.now ?? Date.now
  const seen = new Map<string, number>()
  let active = 0
  return async parsed => {
    if (settings.signal?.aborted) {
      return parsed
    }
    const messages = jevMessages(parsed)
    const candidates = selectOldestFittingCalls(
      messages,
      collectToolCalls(messages).filter(call => !call.pinned),
    )
    if (noJevCapacity(candidates, active, maxConcurrency)) {
      return parsed
    }
    const digest = crypto
      .createHash('sha256')
      .update(JSON.stringify(parsed['messages']))
      .digest('hex')
    const currentTime = now()
    const previous = seen.get(digest)
    if (withinJevCooldown(previous, currentTime, cooldownMs)) {
      return parsed
    }
    for (const [key, seenAt] of seen) {
      if (currentTime - seenAt >= cooldownMs) {
        seen.delete(key)
      }
    }
    while (seen.size >= maxCooldownEntries) {
      seen.delete(seen.keys().next().value as string)
    }
    seen.set(digest, currentTime)
    active += 1
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(),
      JEV_COMPACTION_OPERATION_TIMEOUT_MS,
    )
    timeout.unref?.()
    const abort = () => controller.abort(settings.signal?.reason)
    settings.signal?.addEventListener('abort', abort, { once: true })
    try {
      if (settings.evaluate === undefined) {
        return parsed
      }
      const state = buildJevState(
        messages,
        candidates.map(entry => entry.call),
      )
      const answers: JsonRecord = Object.create(null)
      for (
        let offset = 0;
        offset < candidates.length &&
        offset / JEV_COMPACTION_QUESTION_BATCH_SIZE <
          JEV_COMPACTION_MAX_BATCHES;
        offset += JEV_COMPACTION_QUESTION_BATCH_SIZE
      ) {
        Object.assign(
          answers,
          await withJevSignal(
            settings.evaluate(
              state,
              candidates.slice(
                offset,
                offset + JEV_COMPACTION_QUESTION_BATCH_SIZE,
              ),
              controller.signal,
            ),
            controller.signal,
          ),
        )
      }
      return applyJevAnswers(parsed, messages, candidates, answers)
    } catch {
      return parsed
    } finally {
      clearTimeout(timeout)
      settings.signal?.removeEventListener('abort', abort)
      active -= 1
    }
  }
}

function jevMessages(parsed: JsonRecord): JsonRecord[] {
  return Array.isArray(parsed['messages'])
    ? parsed['messages']
        .map(objectValue)
        .filter((message): message is JsonRecord => message !== undefined)
    : []
}
