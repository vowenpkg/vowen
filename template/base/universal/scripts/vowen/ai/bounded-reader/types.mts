export const READER_PROMPT_VERSION = 1
export const READER_MAX_DIGEST_BYTES = 8192
export const READER_MAX_INPUT_BYTES = 262_144
export const READER_CACHE_TTL_MS = 86_400_000

export interface ReaderSource {
  path: string
  content: string
  sha256: string
}

export interface ReaderDigest {
  summary: string
  citations: ReadonlyArray<{
    path: string
    startLine: number
    endLine: number
  }>
  limitations: readonly string[]
}

export interface ReaderIdentity {
  repository: string
  question: string
  provider: string
  model: string
  sources: ReadonlyArray<{ path: string; sha256: string }>
  maxDigestBytes: number
}
