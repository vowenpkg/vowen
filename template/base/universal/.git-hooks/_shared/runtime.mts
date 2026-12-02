import { spawnSync as nodeSpawnSync } from 'node:child_process'
import type { SpawnSyncOptions } from 'node:child_process'
import { rmSync } from 'node:fs'
import process from 'node:process'
import { format } from 'node:util'
import { normalizePath } from '../../../../../.vowen/scripts/paths/normalize.mts'

export { normalizePath }

export function spawnSync(
  command: string,
  args?: readonly string[],
  options?: SpawnSyncOptions & { stdioString?: boolean | undefined },
) {
  const { stdioString = true, ...nativeOptions } = options ?? {}
  return nodeSpawnSync(command, args, {
    ...nativeOptions,
    encoding:
      nativeOptions.encoding === undefined
        ? stdioString
          ? 'utf8'
          : 'buffer'
        : nativeOptions.encoding,
  })
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || 'Unknown error'
  }
  if (error === null || error === undefined) {
    return 'Unknown error'
  }
  const message = String(error)
  if (message === '' || message === '[object Object]') {
    return 'Unknown error'
  }
  return message
}

const defaultLogger = {
  debug: (...args: unknown[]) => {
    if (isDebugNs('*')) {
      console.error(format(...args))
    }
  },
  error: (...args: unknown[]) => console.error(...args),
  fail: (...args: unknown[]) => console.error(`✖ ${format(...args)}`),
  info: (...args: unknown[]) => console.error(`ℹ ${format(...args)}`),
  substep: (...args: unknown[]) => console.log(`  ${format(...args)}`),
  success: (...args: unknown[]) => console.error(`✔ ${format(...args)}`),
  warn: (...args: unknown[]) => console.error(`⚠ ${format(...args)}`),
}

export function getDefaultLogger() {
  return defaultLogger
}

export function isDebugNs(namespaces: string | undefined): boolean {
  const debug = process.env['DEBUG']
  if (!debug) {
    return false
  }
  return debug
    .split(/[\s,]+/u)
    .some(value => value === '*' || value === namespaces)
}

export function debugNs(namespaces: string, ...args: unknown[]): void {
  if (isDebugNs(namespaces)) {
    console.error(`${namespaces} ${format(...args)}`)
  }
}

export function safeDeleteSync(filePath: string): void {
  rmSync(filePath, { recursive: true })
}

export function joinAnd(values: readonly string[]): string {
  return new Intl.ListFormat('en', {
    style: 'long',
    type: 'conjunction',
  }).format(values)
}
