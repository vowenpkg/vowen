import { errorMessage } from '../../errors/message.mts'
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire } from 'node:module'
import nodeReadline from 'node:readline'
import { Writable } from 'node:stream'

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

export function getVowenApiToken(): string | undefined {
  return process.env['SOCKET_API_TOKEN'] || process.env['SOCKET_API_KEY']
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
