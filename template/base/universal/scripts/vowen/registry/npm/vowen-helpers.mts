import { createHash } from 'node:crypto'
import { lstatSync, realpathSync, rmSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import nodeReadline from 'node:readline'
import { Readable } from 'node:stream'
import { Writable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { setTimeout as delay } from 'node:timers/promises'

import {
  httpResponse,
  type HttpOptions,
  type HttpResult,
} from '../../researching-recency/lib/sources/http.mts'
import { errorMessage } from '../../errors/message.mts'

export { errorMessage }

export interface HttpResponse extends HttpResult {
  arrayBuffer(): ArrayBuffer
  json<T = unknown>(): T
  rawResponse?: Readable | undefined
  text(): string
}

export class HttpResponseError extends Error {
  readonly response: HttpResponse

  constructor(response: HttpResponse) {
    super(
      `HTTP ${response.status}: ${response.statusText || 'No status message'}`,
    )
    this.name = 'HttpResponseError'
    this.response = response
  }
}

export interface HttpRequestOptions extends HttpOptions {
  followRedirects?: boolean
  retries?: number
  stream?: boolean
  throwOnError?: boolean
}

function responseView(response: HttpResult): HttpResponse {
  return {
    ...response,
    arrayBuffer: () =>
      response.body.buffer.slice(
        response.body.byteOffset,
        response.body.byteOffset + response.body.byteLength,
      ),
    json<T = unknown>(): T {
      try {
        return JSON.parse(new TextDecoder().decode(response.body)) as T
      } catch (error) {
        throw new Error('Failed to parse JSON response', { cause: error })
      }
    },
    text: () => new TextDecoder().decode(response.body),
  }
}

export async function httpJson<T = unknown>(
  url: string,
  options?: HttpOptions,
): Promise<T> {
  const body = options?.body
  const response = responseView(
    await httpResponse(url, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : undefined),
        ...options?.headers,
      },
    }),
  )
  if (!response.ok) {
    throw new HttpResponseError(response)
  }
  return response.json<T>()
}

export async function httpRequest(
  url: string,
  options: HttpRequestOptions = {},
): Promise<HttpResponse> {
  if (options.stream) {
    const response = await fetch(url, {
      body: options.body,
      headers: {
        'User-Agent':
          `socketsecurity-lib/${process.env['INLINED_LIB_VERSION'] ?? '0.0.0'} ` +
          `node/${process.version} ${process.platform}/${process.arch}`,
        ...options.headers,
      },
      method: options.method,
      redirect: options.followRedirects === false ? 'manual' : 'follow',
      signal:
        options.timeout === undefined
          ? undefined
          : AbortSignal.timeout(options.timeout),
    })
    const rawResponse = response.body
      ? Readable.fromWeb(response.body as ReadableStream)
      : undefined
    const result: HttpResponse = {
      body: Buffer.alloc(0),
      headers: response.headers,
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      arrayBuffer: async () => new ArrayBuffer(0),
      json: () => {
        throw new Error('A streamed response cannot be read as JSON')
      },
      rawResponse,
      text: () => '',
    }
    if (options.throwOnError && !response.ok) {
      throw new HttpResponseError(result)
    }
    return result
  }
  const response = responseView(await httpResponse(url, options))
  if (options.throwOnError && !response.ok) {
    throw new HttpResponseError(response)
  }
  return response
}

interface SafeDeleteOptions {
  allowedDirs?: readonly string[] | undefined
}

function deletionTarget(
  input: string,
  allowedDirs: readonly string[] = [],
): string {
  const target = path.resolve(input)
  const roots = [process.cwd(), os.tmpdir(), ...allowedDirs]
  for (const root of roots) {
    let rootReal: string
    try {
      rootReal = realpathSync(root)
    } catch {
      continue
    }
    const rootResolved = path.resolve(root)
    const relative = path.relative(rootResolved, target)
    const realRelative = path.relative(rootReal, target)
    const descendant = isDescendant(relative) || isDescendant(realRelative)
    if (!descendant) {
      continue
    }
    let current = rootReal
    const parts = (relative.startsWith('..') ? realRelative : relative)
      .split(path.sep)
      .filter(Boolean)
    for (const part of parts) {
      current = nextDeletePath(current, part)
    }
    return current
  }
  throw new Error('Refusing to delete outside an allowed Vowen temporary root')
}

function isDescendant(relative: string): boolean {
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

function nextDeletePath(current: string, part: string): string {
  const next = path.join(current, part)
  try {
    if (lstatSync(next).isSymbolicLink()) {
      throw new Error('Refusing to delete through a symbolic link')
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  return next
}

export async function safeDelete(
  target: string,
  options?: SafeDeleteOptions,
): Promise<void> {
  await rm(deletionTarget(target, options?.allowedDirs), {
    force: true,
    maxRetries: 3,
    recursive: true,
    retryDelay: 200,
  })
}

export function safeDeleteSync(
  target: string,
  options?: SafeDeleteOptions,
): void {
  rmSync(deletionTarget(target, options?.allowedDirs), {
    force: true,
    maxRetries: 3,
    recursive: true,
    retryDelay: 200,
  })
}

export const sleep = (ms: number): Promise<void> => delay(ms).then(() => {})

export function joinAnd(values: readonly string[]): string {
  return new Intl.ListFormat('en', {
    style: 'long',
    type: 'conjunction',
  }).format(values)
}

export function isWin32(): boolean {
  return process.platform === 'win32'
}

export function isError(value: unknown): value is Error {
  if (typeof Error.isError === 'function') {
    return Error.isError(value)
  }
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.prototype.toString.call(value) === '[object Error]'
  )
}

export function getEnvValue(key: string): string | undefined {
  return process.env[key]
}

export function envAsString(
  value: unknown,
  options?: { defaultValue?: string; trim?: boolean },
): string {
  const { defaultValue = '', trim = true } = options ?? {}
  const result =
    value === undefined || value === null ? defaultValue : String(value)
  return trim ? result.trim() : result
}

export function stripAnsi(value: string): string {
  return value.replace(
    /(?:\u001b\][\s\S]*?(?:\u0007|\u001b\\|\u009c))|(?:[\u001b\u009b][[\]()#;?]*(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~])/g,
    '',
  )
}

export interface RetryOptions {
  retries?: number
  baseDelayMs?: number
  maxDelayMs?: number
  backoffFactor?: number
  jitter?: boolean
  onRetryCancelOnFalse?: boolean
  onRetryRethrow?: boolean
  onRetry?: (
    attempt: number,
    error: unknown,
    delay: number,
  ) => boolean | number | void
  signal?: AbortSignal
}

// This follows the catalog retry contract: cancellation, callback failures,
// and delay backoff are distinct branches that must remain explicit.
// oxlint-disable-next-line complexity -- retry policy
export async function pRetry<T>(
  callback: (...args: unknown[]) => Promise<T>,
  options: RetryOptions = {},
): Promise<T | undefined> {
  const {
    retries = 0,
    baseDelayMs = 1000,
    maxDelayMs = 30_000,
    backoffFactor = 2,
    jitter = false,
    onRetry,
    onRetryCancelOnFalse = false,
    onRetryRethrow = false,
    signal,
  } = options
  if (signal?.aborted) {
    return undefined
  }
  let waitMs = baseDelayMs
  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) {
      return undefined
    }
    try {
      return await callback({ signal })
    } catch (error) {
      lastError = error
      if (attempt === retries) {
        break
      }
      let nextDelay = Math.min(
        maxDelayMs,
        waitMs + (jitter ? Math.floor(Math.random() * waitMs) : 0),
      )
      try {
        const result = onRetry?.(attempt + 1, error, nextDelay)
        if (result === false && onRetryCancelOnFalse) {
          break
        }
        if (typeof result === 'number' && result >= 0) {
          nextDelay = Math.min(result, maxDelayMs)
        }
      } catch (retryError) {
        if (onRetryRethrow) {
          throw retryError
        }
      }
      try {
        await delay(nextDelay, undefined, { signal })
      } catch {
        return undefined
      }
      waitMs = Math.min(waitMs * backoffFactor, maxDelayMs)
    }
  }
  throw lastError
}

export function getFleetApiToken(): string | undefined {
  return (
    process.env['KEEL_API_TOKEN_FOR_CLI_AND_SFW'] ||
    process.env['KEEL_API_TOKEN'] ||
    process.env['KEEL_API_KEY']
  )
}

export interface LocalAgentProvider {
  availability(): Promise<
    'available' | 'downloadable' | 'downloading' | 'unavailable'
  >
  generate(options: {
    prompt: string
    cwd: string
    model?: string
    signal?: AbortSignal
    timeoutMs?: number
  }): Promise<string>
}

type LanguageModelFactory = {
  availability(): Promise<
    'available' | 'downloadable' | 'downloading' | 'unavailable'
  >
  create(options?: unknown): Promise<unknown>
}

let localModelFactory: LanguageModelFactory | undefined
let localModelProbed = false
const requireFromHere = createRequire(import.meta.url)

function getLanguageModel(): LanguageModelFactory | undefined {
  if (localModelProbed) {
    return localModelFactory
  }
  localModelProbed = true
  const browserModel = (globalThis as { LanguageModel?: unknown }).LanguageModel
  if (isLanguageModelFactory(browserModel)) {
    localModelFactory = browserModel
    return localModelFactory
  }
  try {
    const builtin = process.getBuiltinModule('node:smol-ai') as unknown
    if (isLanguageModelFactory(builtin)) {
      localModelFactory = builtin
      return localModelFactory
    }
  } catch {
    // Stock Node does not expose the smol-only builtin.
  }
  try {
    const addon = requireFromHere('@node-smol/ai') as unknown
    localModelFactory = normalizeLanguageModelFactory(addon)
  } catch (error) {
    const candidate = error as NodeJS.ErrnoException
    if (
      candidate.code !== 'MODULE_NOT_FOUND' ||
      !candidate.message?.startsWith("Cannot find module '@node-smol/ai'")
    ) {
      throw error
    }
  }
  return localModelFactory
}

function isLanguageModelFactory(value: unknown): value is LanguageModelFactory {
  if (
    (typeof value !== 'function' && typeof value !== 'object') ||
    value === null
  ) {
    return false
  }
  const candidate = value as Partial<LanguageModelFactory>
  return (
    typeof candidate.availability === 'function' &&
    typeof candidate.create === 'function'
  )
}

function normalizeLanguageModelFactory(
  value: unknown,
): LanguageModelFactory | undefined {
  if (isLanguageModelFactory(value)) {
    return value
  }
  if (
    (typeof value !== 'function' && typeof value !== 'object') ||
    value === null
  ) {
    return undefined
  }
  const namespace = value as {
    LanguageModel?: unknown
    default?: unknown
  }
  if (isLanguageModelFactory(namespace.LanguageModel)) {
    return namespace.LanguageModel
  }
  return isLanguageModelFactory(namespace.default)
    ? namespace.default
    : undefined
}

export function builtinLocalProvider(): LocalAgentProvider {
  return {
    async availability() {
      const factory = getLanguageModel()
      return factory ? await factory.availability() : 'unavailable'
    },
    async generate(options) {
      const factory = getLanguageModel()
      if (!factory) {
        throw new Error('No on-device LanguageModel is available')
      }
      const session = await factory.create(
        options.model ? { model: options.model } : undefined,
      )
      if (
        (typeof session !== 'object' && typeof session !== 'function') ||
        session === null ||
        typeof (session as { prompt?: unknown }).prompt !== 'function'
      ) {
        throw new Error(
          'The local LanguageModel session has no callable prompt()',
        )
      }
      return await (
        session as { prompt(input: unknown): Promise<string> }
      ).prompt(options.prompt)
    },
  }
}

export async function spawnLocalAgent(
  options: { prompt: string; cwd: string; model?: string },
  provider: LocalAgentProvider,
): Promise<{
  attempts: number
  durationMs: number
  exitCode: number
  overloaded: false
  stderr: string
  stdout: string
  unavailable: boolean
}> {
  const start = Date.now()
  let availability: string
  try {
    availability = await provider.availability()
  } catch (error) {
    return {
      attempts: 1,
      durationMs: Date.now() - start,
      exitCode: 1,
      overloaded: false,
      stderr: errorMessage(error),
      stdout: '',
      unavailable: true,
    }
  }
  if (availability !== 'available') {
    return {
      attempts: 1,
      durationMs: Date.now() - start,
      exitCode: 1,
      overloaded: false,
      stderr: `local engine unavailable (availability: ${availability})`,
      stdout: '',
      unavailable: true,
    }
  }
  try {
    return {
      attempts: 1,
      durationMs: Date.now() - start,
      exitCode: 0,
      overloaded: false,
      stderr: '',
      stdout: await provider.generate(options),
      unavailable: false,
    }
  } catch (error) {
    return {
      attempts: 1,
      durationMs: Date.now() - start,
      exitCode: 1,
      overloaded: false,
      stderr: errorMessage(error),
      stdout: '',
      unavailable: false,
    }
  }
}

interface PromptChoice {
  name: string
  value: string
  checked?: boolean
}

async function askLine(message: string): Promise<string> {
  const { createInterface } = await import('node:readline/promises')
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    return await readline.question(`${message} `)
  } finally {
    readline.close()
  }
}

export async function confirm(config: {
  message: string
  default?: boolean
}): Promise<boolean> {
  const suffix = config.default ? '[Y/n]' : '[y/N]'
  const answer = (await askLine(`${config.message} ${suffix}`))
    .trim()
    .toLowerCase()
  return answer === ''
    ? Boolean(config.default)
    : answer === 'y' || answer === 'yes'
}

export async function checkbox(config: {
  message: string
  choices: readonly PromptChoice[]
}): Promise<string[] | undefined> {
  process.stdout.write(`${config.message}\n`)
  for (let index = 0; index < config.choices.length; index++) {
    const choice = config.choices[index]!
    process.stdout.write(
      `  ${index + 1}. [${choice.checked ? 'x' : ' '}] ${choice.name}\n`,
    )
  }
  const answer = await askLine(
    'Enter comma-separated numbers (blank to cancel):',
  )
  if (!answer.trim()) {
    return undefined
  }
  const indexes = answer
    .split(',')
    .map(value => Number(value.trim()))
    .filter(
      value =>
        Number.isInteger(value) && value >= 1 && value <= config.choices.length,
    )
  return [...new Set(indexes)].map(index => config.choices[index - 1]!.value)
}

export async function password(config: { message: string }): Promise<string> {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    throw new Error('Password input requires an interactive TTY')
  }
  const muted = new Writable({
    write(chunk, encoding, callback) {
      void chunk
      void encoding
      callback()
    },
  })
  const prompt = nodeReadline.createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
  })
  process.stderr.write(config.message)
  try {
    return await new Promise(resolve => {
      let settled = false
      function finish(answer: string): void {
        if (settled) {
          return
        }
        settled = true
        process.stderr.write('\n')
        resolve(answer.trim())
      }
      prompt.once('close', () => finish(''))
      prompt.question('', finish)
    })
  } finally {
    prompt.close()
  }
}

function cacheDirectory(): string {
  return (
    process.env['SOCKET_CACACHE_DIR'] ||
    path.join(
      process.env['SOCKET_HOME'] || path.join(os.homedir(), '.socket'),
      '_cacache',
    )
  )
}

function assertCachePath(pathname: string): void {
  const absolute = path.resolve(pathname)
  const root = path.parse(absolute).root
  let current = root
  for (const part of absolute
    .slice(root.length)
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, part)
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error('Refusing to use a symbolic link in the cache path')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
  }
}

function cacheFile(key: string): string {
  return path.join(
    cacheDirectory(),
    'vowen-npm-org-snapshots',
    `${createHash('sha256').update(key).digest('hex')}.json`,
  )
}

export async function put(key: string, value: string | Buffer): Promise<void> {
  if (key.includes('*')) {
    throw new TypeError('Cache key cannot contain wildcards (*)')
  }
  const file = cacheFile(key)
  const directory = path.dirname(file)
  assertCachePath(directory)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, value, { mode: 0o600, flag: 'wx' })
  await rename(temporary, file)
}

export async function safeGet(
  key: string,
): Promise<{ data: Buffer } | undefined> {
  if (key.includes('*')) {
    throw new TypeError('Cache key cannot contain wildcards (*)')
  }
  try {
    assertCachePath(file)
    return { data: await readFile(cacheFile(key)) }
  } catch {
    return undefined
  }
}

export function getDefaultFormatting(): { indent: number; newline: string } {
  return { indent: 2, newline: '\n' }
}

export function stringifyWithFormatting(
  content: Record<string, unknown>,
  formatting: { indent: string | number; newline: string },
): string {
  return `${JSON.stringify(content, undefined, formatting.indent)}\n`.replace(
    /\n/g,
    () => formatting.newline,
  )
}
