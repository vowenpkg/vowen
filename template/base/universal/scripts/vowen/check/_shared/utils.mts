import { globSync as nodeGlobSync } from 'node:fs'
import { statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { readCatalogCredential } from '../../auth/resolve.mts'
import { errorMessage } from '../../errors/message.mts'
import { getKeelDir, getOsTmpDir } from '../../paths/runtime.mts'
import { safeProcessEnv } from '../../process/safe-env.mts'
import { getScriptLogger } from '../../process/script-output.mts'
import {
  getDefaultFormatting,
  getEnvValue,
  httpJson,
  httpRequest,
  isWin32,
  joinAnd,
  safeDelete,
  safeDeleteSync,
  stringifyWithFormatting,
} from '../../registry/npm/vowen-helpers.mts'

export {
  errorMessage,
  getDefaultFormatting,
  getEnvValue,
  getOsTmpDir,
  httpJson,
  httpRequest,
  isWin32,
  joinAnd,
  safeDelete,
  safeDeleteSync,
  safeProcessEnv,
  stringifyWithFormatting,
}

export function getDefaultLogger() {
  const logger = getScriptLogger()
  return {
    error: logger.error,
    fail: logger.error,
    log: logger.log,
    step: logger.log,
    substep: (message: string) => logger.error(`  ${message}`),
    warn: logger.error,
  }
}

export function getKeelWheelhouseBinDir(): string {
  return path.join(getKeelDir(), 'bin')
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

export function isCI(): boolean {
  const ci = getEnvValue('CI')
  return ci === 'true' || ci === '1'
}

export function isInEnv(name: string): boolean {
  return getEnvValue(name) !== undefined
}

export function processEnv(): Record<string, string | undefined> {
  return safeProcessEnv() ?? {}
}

export function isPathWithinRoot(target: string, root: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target))
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  )
}

export const MILLISECONDS_PER_SECOND = 1000

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function parseJsonStrict<T = unknown>(text: string): T {
  return JSON.parse(text) as T
}

export async function readKeelApiToken(): Promise<string | undefined> {
  const environmentToken =
    getEnvValue('KEEL_API_TOKEN_FOR_CLI_AND_SFW') ||
    getEnvValue('KEEL_API_TOKEN') ||
    getEnvValue('KEEL_API_KEY')
  if (environmentToken) {
    return environmentToken
  }
  try {
    return await readCatalogCredential('keel-api-token')
  } catch {
    return undefined
  }
}

export function readKeelApiTokenSync(
  options: { allowEnvOnly?: boolean } = {},
): string | undefined {
  const environmentToken =
    getEnvValue('KEEL_API_TOKEN_FOR_CLI_AND_SFW') ||
    getEnvValue('KEEL_API_TOKEN') ||
    getEnvValue('KEEL_API_KEY')
  if (environmentToken || options.allowEnvOnly) {
    return environmentToken
  }
  return undefined
}

export interface GlobOptions {
  absolute?: boolean
  cwd?: string
  dot?: boolean
  ignore?: string[]
  onlyDirectories?: boolean
  onlyFiles?: boolean
}

function expandDotPatterns(patterns: string[]): Set<string> {
  const expanded = new Set(patterns)
  for (const pattern of patterns) {
    const segments = pattern.split('/')
    for (let index = 0; index < segments.length; index += 1) {
      if (segments[index] !== '**') {
        continue
      }
      for (let depth = 1; depth <= 4; depth += 1) {
        expanded.add(
          [
            ...segments.slice(0, index),
            '**',
            ...Array.from({ length: depth }, () => '.*'),
            '**',
            ...segments.slice(index + 1),
          ].join('/'),
        )
      }
    }
  }
  return expanded
}

export function globSync(
  patterns: string | readonly string[],
  options: GlobOptions = {},
): string[] {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const exclude = options.ignore ?? []
  const sourcePatterns =
    typeof patterns === 'string' ? [patterns] : [...patterns]
  const expandedPatterns = options.dot
    ? expandDotPatterns(sourcePatterns)
    : sourcePatterns
  const found = nodeGlobSync([...expandedPatterns], { cwd, exclude })
  const matches = new Set<string>()
  for (const entry of found) {
    const absolute = path.resolve(cwd, entry)
    let isDirectory: boolean
    try {
      isDirectory = statSync(absolute).isDirectory()
    } catch {
      continue
    }
    if (options.onlyDirectories && !isDirectory) {
      continue
    }
    if (options.onlyFiles && isDirectory) {
      continue
    }
    matches.add(options.absolute ? absolute : entry)
  }
  return [...matches].toSorted()
}

interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

function parseVersion(value: string): ParsedVersion | undefined {
  const match =
    /^(?:v|=)?\s*(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      value.trim(),
    )
  if (!match) {
    return undefined
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4]?.split('.') ?? [],
  }
}

function comparePrerelease(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) {
    return left.length === right.length ? 0 : left.length === 0 ? 1 : -1
  }
  const count = Math.min(left.length, right.length)
  for (let index = 0; index < count; index += 1) {
    const a = left[index]!
    const b = right[index]!
    if (a === b) {
      continue
    }
    const aNumber = /^\d+$/.test(a)
    const bNumber = /^\d+$/.test(b)
    if (aNumber && bNumber) {
      return Number(a) - Number(b)
    }
    if (aNumber !== bNumber) {
      return aNumber ? -1 : 1
    }
    return a < b ? -1 : 1
  }
  return left.length - right.length
}

export function compare(left: string, right: string): number | undefined {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) {
    return undefined
  }
  return (
    a.major - b.major ||
    a.minor - b.minor ||
    a.patch - b.patch ||
    comparePrerelease(a.prerelease, b.prerelease)
  )
}

export function gt(left: string, right: string): boolean {
  return (compare(left, right) ?? 0) > 0
}

export function gte(left: string, right: string): boolean {
  return (compare(left, right) ?? -1) >= 0
}

export function lt(left: string, right: string): boolean {
  return (compare(left, right) ?? 0) < 0
}

export function lte(left: string, right: string): boolean {
  return (compare(left, right) ?? 1) <= 0
}

export function isValidVersion(version: string): boolean {
  return /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    version,
  )
}

export function coerceVersion(value: string): string | undefined {
  const match =
    /(?:^|[^\d])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/.exec(
      value,
    )
  return match?.[1]
}

export async function pEach<T>(
  values: readonly T[],
  operation: (value: T, index: number) => Promise<void>,
  concurrency = 1,
): Promise<void> {
  let next = 0
  const workerCount = Math.max(
    1,
    Math.min(values.length, Math.floor(concurrency)),
  )
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (next < values.length) {
        const index = next
        next += 1
        await operation(values[index]!, index)
      }
    }),
  )
}
