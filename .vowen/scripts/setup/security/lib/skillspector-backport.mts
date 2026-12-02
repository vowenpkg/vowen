/**
 * @file Idempotent SkillSpector text-view cache backport (#1413). Applies
 *   `reuse-text-views.patch` onto the locked uv venv's `site-packages` so
 *   analyzers reuse text projections across a skill scan.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { spawn as defaultSpawn } from './child-process.mts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const SKILLSPECTOR_BACKPORT_PATCH_PATH = path.join(
  __dirname,
  '..',
  'skillspector',
  'reuse-text-views.patch',
)

export type BackportState =
  | 'already-applied'
  | 'applied'
  | 'missing-site-packages'
  | 'missing-patch'
  | 'failed'

export interface BackportResult {
  readonly detail?: string | undefined
  readonly state: BackportState
}

/**
 * Locate the `site-packages` directory inside a SkillSpector venv that holds
 * `skillspector/artifacts.py`. Checks both POSIX (`lib/python*`) and Windows
 * (`Lib/site-packages`) layouts.
 */
export function findSkillSpectorSitePackages(
  venvDir: string,
): string | undefined {
  const winSite = path.join(venvDir, 'Lib', 'site-packages')
  if (existsSync(path.join(winSite, 'skillspector', 'artifacts.py'))) {
    return winSite
  }
  const posixLib = path.join(venvDir, 'lib')
  if (!existsSync(posixLib)) {
    return undefined
  }
  for (const entry of readdirSync(posixLib, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('python')) {
      continue
    }
    const candidate = path.join(posixLib, entry.name, 'site-packages')
    if (existsSync(path.join(candidate, 'skillspector', 'artifacts.py'))) {
      return candidate
    }
  }
  return undefined
}

/**
 * True when the `#1413` text-view cache backport is already present in
 * `sitePackagesDir`.
 */
export function isTextViewBackportApplied(sitePackagesDir: string): boolean {
  const cacheModule = path.join(
    sitePackagesDir,
    'skillspector',
    'security_text_cache.py',
  )
  const artifactsModule = path.join(
    sitePackagesDir,
    'skillspector',
    'artifacts.py',
  )
  if (!existsSync(cacheModule) || !existsSync(artifactsModule)) {
    return false
  }
  return readFileSync(artifactsModule, 'utf8').includes(
    'current_security_text_cache',
  )
}

/**
 * Apply `reuse-text-views.patch` to `venvDir`'s `site-packages` idempotently.
 */
export async function applySkillSpectorTextViewBackport(options: {
  readonly patchPath?: string | undefined
  readonly spawnFn?: typeof defaultSpawn | undefined
  readonly venvDir: string
}): Promise<BackportResult> {
  const opts = { __proto__: null, ...options } as typeof options
  const patchPath = opts.patchPath ?? SKILLSPECTOR_BACKPORT_PATCH_PATH
  if (!existsSync(patchPath)) {
    return { detail: `missing patch at ${patchPath}`, state: 'missing-patch' }
  }
  const sitePackagesDir = findSkillSpectorSitePackages(opts.venvDir)
  if (!sitePackagesDir) {
    return {
      detail: `site-packages with skillspector/artifacts.py not found under ${opts.venvDir}`,
      state: 'missing-site-packages',
    }
  }
  if (isTextViewBackportApplied(sitePackagesDir)) {
    return { state: 'already-applied' }
  }

  const spawnFn = opts.spawnFn ?? defaultSpawn
  try {
    const check = await spawnFn(
      'git',
      ['-C', sitePackagesDir, 'apply', '--check', '-p2', patchPath],
      { stdio: 'pipe' },
    )
    if (check.code !== 0) {
      return {
        detail: String(check.stderr || check.stdout).trim(),
        state: 'failed',
      }
    }
    const apply = await spawnFn(
      'git',
      ['-C', sitePackagesDir, 'apply', '-p2', patchPath],
      { stdio: 'pipe' },
    )
    if (apply.code !== 0) {
      return {
        detail: String(apply.stderr || apply.stdout).trim(),
        state: 'failed',
      }
    }
  } catch (error) {
    return {
      detail: error instanceof Error ? error.message : String(error),
      state: 'failed',
    }
  }

  if (!isTextViewBackportApplied(sitePackagesDir)) {
    return {
      detail: 'patch exited 0 but expected symbols are absent',
      state: 'failed',
    }
  }
  return { state: 'applied' }
}
