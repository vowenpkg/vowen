import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  getEnvValue,
  safeProcessEnv,
} from '@fleet/lib-stable/env/rewire'
import { resolveSanitizedExecutable } from '@fleet/lib-stable/exe/path/sanitize'
import { rackedBinFor } from '../setup/lib/bootstrap-common.mjs'

export function resolvePnpmEntry(entry: string): string {
  if (existsSync(entry)) {
    return entry
  }
  if (path.basename(entry) === 'pnpm.cjs') {
    const replacement = path.join(path.dirname(entry), 'pnpm.mjs')
    const manifestPath = path.resolve(path.dirname(entry), '..', 'package.json')
    if (existsSync(replacement) && existsSync(manifestPath)) {
      const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (
        typeof manifest === 'object' &&
        manifest !== null &&
        'name' in manifest &&
        manifest.name === 'pnpm'
      ) {
        return replacement
      }
    }
  }
  throw new Error(
    `Package-manager entrypoint is unavailable. Where: ${entry}. Saw: missing npm_execpath; wanted an installed pnpm entrypoint. Fix: reinstall the pinned pnpm version through Keel setup.`,
  )
}

export function resolvePnpmCommand(
  args: string[],
  options?:
    | {
        requireInstalled?: boolean | undefined
      }
    | undefined,
): {
  command: string
  args: string[]
} {
  const opts = { __proto__: null, ...options }
  const reportedEntry = getEnvValue('npm_execpath')
  const pnpmEntry = reportedEntry
    ? resolvePnpmEntry(reportedEntry)
    : opts.requireInstalled
      ? rackedBinFor('pnpm') || resolvePinnedPathPnpm()
      : undefined
  if (opts.requireInstalled && !pnpmEntry) {
    throw new Error(
      'Package-manager entrypoint is unavailable. Where: the managed pnpm installation. Saw: no npm_execpath or installed binary; wanted the pinned manager. Fix: run Keel tool setup before formatting bootstrap artifacts.',
    )
  }
  if (/\.(?:cjs|js|mjs)$/u.test(pnpmEntry ?? '')) {
    return { command: process.execPath, args: [pnpmEntry!, ...args] }
  }
  return { command: pnpmEntry || 'pnpm', args }
}

function resolvePinnedPathPnpm(): string {
  const environment = safeProcessEnv()
  const resolved = resolveSanitizedExecutable('pnpm', {
    env: environment,
  })
  const entry = resolved.binPath
  if (!entry || !resolved.trusted) {
    return ''
  }

  return entry
}
