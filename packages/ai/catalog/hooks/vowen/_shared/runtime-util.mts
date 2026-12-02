import { existsSync, rm, rmSync } from 'node:fs'
import type { SpawnSyncOptions as NodeSpawnSyncOptions } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { errorMessage } from '../../../../../../.vowen/scripts/errors/message.mts'
import { gitSync } from '../../../../../../.vowen/scripts/git/exec.mts'
import { readSecret } from '../../../../../../.vowen/scripts/auth/keychain/store.mts'
import {
  getVowenAppDir,
  getVowenDir,
  getVowenHomePath,
  getUserHomeDir as getLocalUserHomeDir,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'
import { getDefaultLogger } from '../../../../../../template/base/universal/.git-hooks/_shared/runtime.mts'
import { resolveTrustedExecutable } from '../../../../../../.vowen/scripts/process/executable-path.mts'

export {
  errorMessage,
  getDefaultLogger,
  getVowenAppDir,
  getVowenDir,
  gitSync,
  readSecret,
}

export type SpawnSyncOptions = NodeSpawnSyncOptions & {
  stdioString?: boolean | undefined
}

export function processEnv(): NodeJS.ProcessEnv {
  return process.env
}

export function getEnvValue(key: string): string | undefined {
  return process.env[key]
}

export function envAsBoolean(value: string | undefined): boolean {
  return value !== undefined && /^(?:1|true|yes)$/i.test(value)
}

export function getHome(): string | undefined {
  return process.env['HOME'] ?? process.env['USERPROFILE']
}

export function getUserHomeDir(): string {
  return getLocalUserHomeDir()
}

export function isWin32(): boolean {
  return process.platform === 'win32'
}

export const MILLISECONDS_PER_SECOND = 1000

export function findGitRoot(fromPath: string): string {
  const startPath = fromPath
  let current = startPath
  while (true) {
    try {
      if (existsSync(path.join(current, '.git'))) {
        return current
      }
    } catch {}
    const parent = path.dirname(current)
    if (parent === current) {
      return startPath
    }
    current = parent
  }
}

export function naturalCompare(left: string, right: string): number {
  return left.localeCompare(right, undefined, {
    numeric: true,
    sensitivity: 'base',
  })
}

export function arrayUnique<T>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

export function joinAnd(values: readonly string[]): string {
  return new Intl.ListFormat('en', {
    style: 'long',
    type: 'conjunction',
  }).format(values)
}

export function joinOr(values: readonly string[]): string {
  return new Intl.ListFormat('en', {
    style: 'long',
    type: 'disjunction',
  }).format(values)
}

export function pluralize(
  word: string,
  options?: {
    count?: number | undefined
    forms?: Record<string, string> | undefined
    locale?: string | undefined
    type?: Intl.PluralRuleType | undefined
  },
): string {
  const {
    count = 1,
    forms,
    locale = 'en-US',
    type = 'cardinal',
  } = options ?? {}
  if (forms) {
    const category = new Intl.PluralRules(locale, { type }).select(count)
    const field = category === 'one' ? 'singular' : category
    return forms[field] ?? forms.plural!
  }
  return count === 1 ? word : `${word}s`
}

export function errorStack(value: unknown): string | undefined {
  if (!(value instanceof Error)) {
    return undefined
  }
  const stacks: string[] = []
  let current: unknown = value
  while (current instanceof Error) {
    if (current.stack) {
      stacks.push(current.stack)
    }
    current = current.cause
  }
  return stacks.join('\nCaused by: ')
}

export function buildUserAgent(
  packageInfo: { name: string; version: string },
  caller?: string,
): string {
  const slug = packageInfo.name.startsWith('@')
    ? packageInfo.name.slice(1).replace('/', '-')
    : packageInfo.name
  const base = `${slug}/${packageInfo.version} node/${process.version} ${process.platform}/${process.arch}`
  return caller ? `${base} ${caller.trim()}` : base
}

const OWNER_REPO_RE = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/

export function ownerRepoFromRemoteUrl(url: string): string | undefined {
  const match = OWNER_REPO_RE.exec(url.trim())
  return match ? `${match[1]}/${match[2]}` : undefined
}

export function slugFromRemoteUrl(url: string): string | undefined {
  const ownerRepo = ownerRepoFromRemoteUrl(url)
  return ownerRepo?.slice(ownerRepo.indexOf('/') + 1).toLowerCase()
}

export function originRemoteUrlSync(dir: string): string | undefined {
  const result = gitSync(['remote', 'get-url', 'origin'], { cwd: dir })
  if (result.status !== 0) {
    return undefined
  }
  const url = String(result.stdout ?? '').trim()
  return url || undefined
}

export function originOwnerRepoSync(dir: string): string | undefined {
  const url = originRemoteUrlSync(dir)
  return url === undefined ? undefined : ownerRepoFromRemoteUrl(url)
}

export function originSlugSync(dir: string): string | undefined {
  const url = originRemoteUrlSync(dir)
  return url === undefined ? undefined : slugFromRemoteUrl(url)
}

export async function pRetry<T>(
  operation: () => Promise<T>,
  options: {
    retries?: number | undefined
    baseDelayMs?: number | undefined
    backoffFactor?: number | undefined
    jitter?: boolean | undefined
  } = {},
): Promise<T> {
  const retries = options.retries ?? 3
  const baseDelayMs = options.baseDelayMs ?? 100
  const backoffFactor = options.backoffFactor ?? 2
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (attempt >= retries) {
        throw error
      }
      const delay = baseDelayMs * backoffFactor ** attempt
      const adjusted = options.jitter ? Math.random() * delay : delay
      await new Promise<void>(resolve => setTimeout(resolve, adjusted))
    }
  }
}

export async function httpRequest(
  url: string,
  options: RequestInit & { timeout?: number | undefined } = {},
): Promise<{ ok: boolean; status: number; text(): string }> {
  const { timeout, ...requestOptions } = options
  const controller = new AbortController()
  const timer =
    timeout === undefined
      ? undefined
      : setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetch(url, {
      ...requestOptions,
      signal: requestOptions.signal ?? controller.signal,
    })
    const text = await response.text()
    return {
      ok: response.ok,
      status: response.status,
      text: () => text,
    }
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export async function safeDelete(target: string): Promise<void> {
  assertDeleteAllowed(target, false)
  await removeWithRetry(target)
}

export function safeDeleteSync(target: string): void {
  assertDeleteAllowed(target, false)
  removeWithRetrySync(target)
}

export async function strictDelete(target: string): Promise<void> {
  assertDeleteAllowed(target, true)
  await removeWithRetry(target)
}

export function strictDeleteSync(target: string): void {
  assertDeleteAllowed(target, true)
  removeWithRetrySync(target)
}

function assertDeleteAllowed(target: string, strict: boolean): void {
  const trimmed = target.trim()
  const resolved = path.resolve(target)
  const root = path.parse(resolved).root
  // The catalog safe-delete contract allows cwd descendants, but refuses cwd
  // and its ancestors. Its location boundary is process-relative by design.
  // oxlint-disable-next-line vowen/no-process-cwd-in-scripts-hooks -- preserve the safe-delete contract
  const cwd = path.resolve(process.cwd())
  if (
    (strict && (!trimmed || trimmed === '.' || trimmed === './')) ||
    resolved === root ||
    resolved === cwd ||
    isWithin(resolved, cwd)
  ) {
    throw new Error(`Refusing to delete a protected path: ${target}`)
  }
  const userHome = getVowenHomePath()
  const allowedRoots = [
    os.tmpdir(),
    userHome,
    path.join(userHome, '_cacache'),
  ].map(rootPath => path.resolve(rootPath))
  const allowed = allowedRoots.some(allowedRoot =>
    isWithin(allowedRoot, resolved),
  )
  const withinCwd = resolved !== cwd && isWithin(cwd, resolved)
  if (!allowed && !withinCwd) {
    throw new Error(`Refusing to delete outside allowed directories: ${target}`)
  }
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (!path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`))
  )
}

async function removeWithRetry(target: string): Promise<void> {
  let delay = 200
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true, maxRetries: 0 })
      return
    } catch (error) {
      if (attempt >= 3) {
        throw error
      }
      await new Promise(resolve => setTimeout(resolve, delay))
      delay *= 2
    }
  }
}

function removeWithRetrySync(target: string): void {
  let delay = 200
  for (let attempt = 0; ; attempt += 1) {
    try {
      rmSync(target, { recursive: true, force: true, maxRetries: 0 })
      return
    } catch (error) {
      if (attempt >= 3) {
        throw error
      }
      if (typeof SharedArrayBuffer !== 'undefined') {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
      }
      delay *= 2
    }
  }
}

export function whichSync(command: string): string | undefined {
  return resolveTrustedExecutable(command).binPath
}

export function coerceVersion(version: string): string | undefined {
  const match = /(?:^|[^\d])v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version)
  return match
    ? `${Number(match[1])}.${Number(match[2] ?? 0)}.${Number(match[3] ?? 0)}`
    : undefined
}

export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: ReadonlyArray<string | number>
  build: readonly string[]
}

export function parseVersion(version: string): ParsedVersion | undefined {
  const match =
    /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(
      version,
    )
  if (!match) {
    return undefined
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4]
      ? match[4]
          .split('.')
          .map(identifier =>
            /^\d+$/.test(identifier) ? Number(identifier) : identifier,
          )
      : [],
    build: match[5] ? match[5].split('.') : [],
  }
}

export function gte(left: string, right: string): boolean {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) {
    return false
  }
  if (a.major !== b.major) {
    return a.major > b.major
  }
  if (a.minor !== b.minor) {
    return a.minor > b.minor
  }
  if (a.patch !== b.patch) {
    return a.patch > b.patch
  }
  if (!a.prerelease.length) {
    return true
  }
  if (!b.prerelease.length) {
    return false
  }
  return comparePrerelease(a.prerelease, b.prerelease) >= 0
}

function comparePrerelease(
  left: ReadonlyArray<string | number>,
  right: ReadonlyArray<string | number>,
): number {
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const a = left[i]
    const b = right[i]
    if (a === undefined) {
      return -1
    }
    if (b === undefined) {
      return 1
    }
    if (a === b) {
      continue
    }
    const aNumeric = typeof a === 'number'
    const bNumeric = typeof b === 'number'
    if (aNumeric && bNumeric) {
      return a - b
    }
    if (aNumeric !== bNumeric) {
      return aNumeric ? -1 : 1
    }
    return String(a) < String(b) ? -1 : 1
  }
  return 0
}
