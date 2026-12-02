import crypto from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { CommentCandidate, CommentUnit } from './types.mts'

const CACHE_SCHEMA_VERSION = '1'
const DEFAULT_CACHE_DIR = path.join(
  os.tmpdir(),
  'socket-vowen-comment-review-cache',
)

export class CommentReviewCache {
  readonly #directory: string

  constructor(directory = DEFAULT_CACHE_DIR) {
    this.#directory = directory
  }

  get(key: string): CommentCandidate | undefined {
    try {
      const value = JSON.parse(readFileSync(this.#cachePath(key), 'utf8')) as {
        readonly candidate?: CommentCandidate | undefined
        readonly schemaVersion?: string | undefined
      }
      return value.schemaVersion === CACHE_SCHEMA_VERSION
        ? value.candidate
        : undefined
    } catch {
      return undefined
    }
  }

  set(key: string, candidate: CommentCandidate): void {
    try {
      mkdirSync(this.#directory, { recursive: true })
      writeFileSync(
        this.#cachePath(key),
        JSON.stringify({ candidate, schemaVersion: CACHE_SCHEMA_VERSION }),
        { encoding: 'utf8', mode: 0o600 },
      )
    } catch {
      // Cache failure cannot change review behavior.
    }
  }

  #cachePath(key: string): string {
    return path.join(this.#directory, `${key}.json`)
  }
}

export function commentReviewCacheKey(
  unit: CommentUnit,
  source: string,
  modelId: string,
): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        extractor: unit.extraction,
        modelId,
        policyVersion: '1',
        questionsVersion: '1',
        snapshotHash: unit.snapshotHash,
        source,
        text: unit.text,
      }),
    )
    .digest('hex')
}
