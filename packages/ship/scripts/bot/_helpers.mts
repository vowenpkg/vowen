/**
 * @file Self-contained runtime helpers for the portable Vowen `/aiah` GitHub
 *   Actions bot template (`@vowen/ship`). Zero third-party or repo-specific
 *   imports so `scripts/bot/` can be dropped into any Vowen repository.
 */

import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export interface ScriptMeta {
  readonly name?: string | undefined
  readonly describe?: string | undefined
  readonly help?: string | undefined
  readonly category?: string | undefined
  readonly tags?: readonly string[] | undefined
  readonly examples?: readonly string[] | undefined
  readonly npmScript?: string | undefined
  readonly json?: 'native' | 'result' | undefined
}

export function isMainModule(
  importMetaUrl: string,
  entryPath = process.argv[1],
): boolean {
  if (!entryPath) {
    return false
  }
  const modulePath = path.resolve(fileURLToPath(importMetaUrl))
  const resolvedEntry = path.resolve(entryPath)
  if (modulePath === resolvedEntry) {
    return true
  }
  try {
    return realpathSync(modulePath) === realpathSync(resolvedEntry)
  } catch {
    return false
  }
}

function readPackageVersion(cwd = process.cwd()): string {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(cwd, 'package.json'), 'utf8'),
    ) as { version?: unknown }
    return typeof pkg.version === 'string' && pkg.version
      ? pkg.version
      : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function buildDescribePayload(meta: ScriptMeta, entryPath = process.argv[1]) {
  return {
    name: meta.name ?? (entryPath ? path.basename(entryPath) : 'script.mts'),
    version: readPackageVersion(),
    description: meta.describe ?? '',
    ...(meta.category !== undefined ? { category: meta.category } : {}),
    ...(meta.tags && meta.tags.length > 0 ? { tags: [...meta.tags] } : {}),
    ...(meta.npmScript !== undefined ? { npmScript: meta.npmScript } : {}),
    ...(meta.help !== undefined ? { help: meta.help } : {}),
    ...(meta.examples && meta.examples.length > 0
      ? { examples: [...meta.examples] }
      : {}),
    ...(meta.json !== undefined ? { json: meta.json } : {}),
  }
}

function handleMetaQuery(meta: ScriptMeta, argv: readonly string[]): boolean {
  const args = argv[0] === '--' ? argv.slice(1) : argv
  const json = args.includes('--json')
  if (args.includes('--describe') && meta.describe) {
    const out = json
      ? JSON.stringify(buildDescribePayload(meta))
      : meta.describe
    process.stdout.write(`${out}\n`)
    return true
  }
  if (
    (args.includes('-h') || args.includes('--help')) &&
    (meta.help || meta.describe)
  ) {
    const out = json
      ? JSON.stringify(buildDescribePayload(meta))
      : [meta.describe, meta.help].filter(Boolean).join('\n\n')
    process.stdout.write(`${out}\n`)
    return true
  }
  return false
}

export async function runMain(
  main: () => unknown | Promise<unknown>,
  meta: ScriptMeta = {},
  argv = process.argv.slice(2),
): Promise<void> {
  if (handleMetaQuery(meta, argv)) {
    return
  }
  try {
    const result = await main()
    if (typeof result === 'number' && Number.isInteger(result)) {
      process.exitCode = result
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  }
}

async function awaitWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    throw signal.reason ?? new Error('Aborted')
  }
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new Error('Aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      err => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

export async function readTextResponse(
  response: Response,
  signal: AbortSignal,
  limit: { bytes: number; source: string },
): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) {
    throw new Error(`${limit.source} had no response body.`)
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let bytes = 0
  try {
    while (true) {
      const result = await awaitWithAbort(reader.read(), signal)
      if (result.done) {
        signal.throwIfAborted()
        return text + decoder.decode()
      }
      bytes += result.value.byteLength
      if (bytes > limit.bytes) {
        throw new Error(`${limit.source} exceeded the response size limit.`)
      }
      text += decoder.decode(result.value, { stream: true })
    }
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function readJsonResponse(
  response: Response,
  signal: AbortSignal,
  limit: { bytes: number; source: string },
): Promise<unknown> {
  const text = await readTextResponse(response, signal, limit)
  signal.throwIfAborted()
  return JSON.parse(text) as unknown
}

export const PROOF_OF_INFERENCE_HEADER_NAME = 'X-Aiah-Proof'

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i
const PREFIX12_HEX_RE = /^[0-9a-f]{12}$/i
const ISA_TOKEN_RE = /^[a-z0-9._-]+$/i
const ALLOWED_PROOF_KEYS = new Set([
  'v',
  'receipt',
  'model',
  'elf',
  'isa',
  'ulp',
  'mtp',
])

export interface InferenceProof {
  readonly version: 1
  readonly receiptSha256: string
  readonly modelPrefix: string
  readonly elfPrefix: string
  readonly isa: string
  readonly zeroUlp: boolean
  readonly mtpPrefix?: string | undefined
  readonly rawHeader: string
}

function stripProofPrefix(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.toLowerCase().startsWith('x-aiah-proof:')
    ? trimmed.slice('x-aiah-proof:'.length).trim()
    : trimmed
}

function parseProofPairs(body: string): Map<string, string> | null {
  const pairs = new Map<string, string>()
  for (const segment of body.split(';')) {
    const eq = segment.indexOf('=')
    if (eq <= 0 || eq === segment.length - 1) {
      return null
    }
    const key = segment.slice(0, eq).trim()
    const val = segment.slice(eq + 1).trim()
    if (!ALLOWED_PROOF_KEYS.has(key) || pairs.has(key) || !val) {
      return null
    }
    pairs.set(key, val)
  }
  return pairs
}

function isValidProofFields(pairs: Map<string, string>): {
  receipt: string
  model: string
  elf: string
  isa: string
  ulp: string
  mtp: string | undefined
} | null {
  if (pairs.get('v') !== '1') {
    return null
  }
  const receipt = pairs.get('receipt')
  const model = pairs.get('model')
  const elf = pairs.get('elf')
  const isa = pairs.get('isa')
  const ulp = pairs.get('ulp')
  const mtp = pairs.get('mtp')
  const validCore =
    Boolean(receipt && SHA256_HEX_RE.test(receipt)) &&
    Boolean(model && PREFIX12_HEX_RE.test(model)) &&
    Boolean(elf && PREFIX12_HEX_RE.test(elf)) &&
    Boolean(isa && ISA_TOKEN_RE.test(isa)) &&
    (ulp === '0' || ulp === '1') &&
    (mtp === undefined || PREFIX12_HEX_RE.test(mtp))
  if (!validCore) {
    return null
  }
  return {
    receipt: receipt!,
    model: model!,
    elf: elf!,
    isa: isa!,
    ulp: ulp!,
    mtp,
  }
}

export function parseInferenceProof(header: string): InferenceProof | null {
  const body = stripProofPrefix(header)
  if (!body) {
    return null
  }
  const pairs = parseProofPairs(body)
  const fields = pairs ? isValidProofFields(pairs) : null
  if (!fields) {
    return null
  }
  return {
    version: 1,
    receiptSha256: fields.receipt.toLowerCase(),
    modelPrefix: fields.model.toLowerCase(),
    elfPrefix: fields.elf.toLowerCase(),
    isa: fields.isa,
    zeroUlp: fields.ulp === '0',
    ...(fields.mtp !== undefined
      ? { mtpPrefix: fields.mtp.toLowerCase() }
      : {}),
    rawHeader: body,
  }
}

export function readProofFromHeaders(
  headers: Pick<Headers, 'get'>,
): InferenceProof | undefined {
  const raw =
    headers.get(PROOF_OF_INFERENCE_HEADER_NAME) ??
    headers.get(PROOF_OF_INFERENCE_HEADER_NAME.toLowerCase())
  return raw === null ? undefined : (parseInferenceProof(raw) ?? undefined)
}

export function formatProofCommentBadge(proof: InferenceProof): string {
  const label = proof.zeroUlp ? '0-ULP verified' : 'verified'
  const badge = `${label} · sha256:${proof.receiptSha256.slice(0, 12)} · ${proof.isa}`
  return `<!-- aiah-proof:${proof.rawHeader} -->\n\`${badge}\``
}
