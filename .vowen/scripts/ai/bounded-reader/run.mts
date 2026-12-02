import {
  readReaderDigest,
  validateReaderDigest,
  writeReaderDigest,
} from './cache.mts'
import { readerError } from './errors.mts'
import { revalidateReaderSources, selectReaderSources } from './selection.mts'
import { READER_MAX_DIGEST_BYTES } from './types.mts'
import { readerNativeModel, runReaderWorker } from './worker.mts'
import { recordUsage } from '../balancer/usage-ledger.mts'

import type { ReaderExclusion } from './selection.mts'
import type { ReaderDigest, ReaderIdentity, ReaderSource } from './types.mts'
import type { ReaderModel } from './worker.mts'
import type { ResponseUsage } from '../balancer/usage-ledger.mts'

export interface ReaderRunInput extends ReaderModel {
  readonly repository: string
  readonly paths: readonly string[]
  readonly question: string
  readonly inspect?: boolean | undefined
  readonly approve?:
    | ((exclusions: readonly ReaderExclusion[]) => Promise<boolean>)
    | undefined
}

export interface ReaderRunResult {
  readonly status: 'ready' | 'needs-approval' | 'cache-miss'
  readonly cached: boolean
  readonly digest?: ReaderDigest | undefined
  readonly sources: ReaderIdentity['sources']
  readonly exclusions: readonly ReaderExclusion[]
  readonly elapsedMs: number
  readonly usage?: ResponseUsage | undefined
}

export async function runBoundedReader(
  input: ReaderRunInput,
  options?:
    | {
        readonly worker?: typeof runReaderWorker | undefined
        readonly record?: typeof recordUsage | undefined
      }
    | undefined,
): Promise<ReaderRunResult> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const started = performance.now()
  const model = readerNativeModel(input)
  if (!input.question.trim() || Buffer.byteLength(input.question) > 8192) {
    throw readerError('READER_INPUT', 'missing or oversized question')
  }
  const selected = await selectReaderSources({
    repository: input.repository,
    paths: input.paths,
    ...(input.approve ? { approve: input.approve } : {}),
  })
  if (selected.exclusions.length > 0) {
    return {
      status: 'needs-approval',
      cached: false,
      sources: [],
      exclusions: selected.exclusions,
      elapsedMs: performance.now() - started,
    }
  }
  const identity: ReaderIdentity = {
    repository: selected.repository,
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
  const cached = await readValidatedReaderCache(identity, selected.sources)
  let digest = cached
  let usage: ResponseUsage | undefined
  if (!cached && !input.inspect) {
    await verifyReaderSources(selected.repository, selected.sources)
    const result = await (opts.worker ?? runReaderWorker)(
      {
        provider: input.provider,
        model,
        question: input.question,
        sources: selected.sources,
      },
      {
        beforeSend: async () => {
          await verifyReaderSources(selected.repository, selected.sources)
        },
      },
    )
    if (result.model !== model) {
      throw readerError('READER_MODEL_MISMATCH', 'worker model identity')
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
  }
  await verifyReaderSources(selected.repository, selected.sources)
  if (digest && !cached) {
    await writeReaderDigest(identity, digest)
  }
  return {
    status: digest ? 'ready' : 'cache-miss',
    cached: Boolean(cached),
    digest,
    sources: identity.sources,
    exclusions: [],
    elapsedMs: performance.now() - started,
    usage,
  }
}

async function readValidatedReaderCache(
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

async function verifyReaderSources(
  repository: string,
  sources: readonly ReaderSource[],
): Promise<void> {
  if (!(await revalidateReaderSources(repository, sources))) {
    throw readerError(
      'READER_STALE',
      'selected files or read policy changed during the request',
    )
  }
}
