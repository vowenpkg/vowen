import {
  readReaderDigest,
  validateReaderDigest,
  writeReaderDigest,
} from '../cache.mts'
import { readerError } from '../errors.mts'
import { READER_MAX_DIGEST_BYTES } from '../types.mts'
import { readerNativeModel, runReaderWorker } from '../worker.mts'
import { recordUsage } from '../../balancer/usage-ledger.mts'
import { selectReaderWebSources } from './sources.mts'

import type { ReaderDigest, ReaderIdentity, ReaderSource } from '../types.mts'
import type { ReaderModel } from '../worker.mts'
import type { ResponseUsage } from '../../balancer/usage-ledger.mts'
import type { ReaderWebDocument, ReaderWebInput } from './sources.mts'
import type { fetchReaderPage } from './http.mts'

export interface ReaderWebRunInput extends ReaderModel, ReaderWebInput {
  readonly inspect?: boolean | undefined
}

export interface ReaderWebRunResult {
  readonly status: 'ready' | 'cache-miss'
  readonly sourceKind: 'web'
  readonly cached: boolean
  readonly digest?: ReaderDigest | undefined
  readonly documents: readonly ReaderWebDocument[]
  readonly limitations: readonly string[]
  readonly cacheable: boolean
  readonly elapsedMs: number
  readonly usage?: ResponseUsage | undefined
}

async function readWebDigest(
  identity: ReaderIdentity,
  sources: readonly ReaderSource[],
): Promise<ReaderDigest | undefined> {
  const cached = await readReaderDigest(identity)
  if (!cached) {
    return undefined
  }
  try {
    return validateReaderDigest(cached, sources, READER_MAX_DIGEST_BYTES)
  } catch {
    return undefined
  }
}

export async function runReaderWeb(
  input: ReaderWebRunInput,
  options?:
    | {
        readonly fetch?: typeof fetchReaderPage | undefined
        readonly worker?: typeof runReaderWorker | undefined
        readonly record?: typeof recordUsage | undefined
      }
    | undefined,
): Promise<ReaderWebRunResult> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const model = readerNativeModel(input)
  const started = performance.now()
  const selected = await selectReaderWebSources(input, { fetch: opts.fetch })
  const identity: ReaderIdentity = {
    repository: 'web:anonymous:markdown-v1',
    question: input.question,
    provider: input.provider,
    model,
    sources: selected.sources.map(({ path, sha256 }) => ({
      __proto__: null,
      path,
      sha256,
    })),
    maxDigestBytes: READER_MAX_DIGEST_BYTES,
  }
  const cached = selected.cacheable
    ? await readWebDigest(identity, selected.sources)
    : undefined
  let digest = cached
  let usage: ResponseUsage | undefined
  if (!cached && !input.inspect) {
    const result = await (opts.worker ?? runReaderWorker)(
      {
        provider: input.provider,
        model,
        question: input.question,
        sources: selected.sources,
      },
      {
        beforeSend: async () => {
          if (performance.now() - started > 60_000) {
            throw readerError(
              'READER_WEB_STALE',
              'web snapshots expired during credential lookup',
            )
          }
        },
      },
    )
    if (result.model !== model) {
      throw readerError('READER_MODEL_MISMATCH', 'web worker model identity')
    }
    digest = validateReaderDigest(
      result.digest,
      selected.sources,
      READER_MAX_DIGEST_BYTES,
    )
    usage = result.usage
    if (usage) {
      ;(opts.record ?? recordUsage)({
        ...usage,
        at: new Date().toISOString(),
        credential: 'vowen',
        provider: input.provider,
        wireModel: model,
      })
    }
    if (selected.cacheable) {
      await writeReaderDigest(identity, digest)
    }
  }
  return {
    status: digest ? 'ready' : 'cache-miss',
    sourceKind: 'web',
    cached: Boolean(cached),
    digest,
    documents: selected.documents,
    limitations: selected.limitations,
    cacheable: selected.cacheable,
    elapsedMs: performance.now() - started,
    usage,
  }
}
