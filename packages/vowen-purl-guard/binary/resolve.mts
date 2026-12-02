/**
 * @file Binary resolver for `@vowen/guard` (`vowen-purl-guard`).
 *   Resolves the native binary via a 3-tier chain:
 *
 *   1. Explicit `VOWEN_GUARD_BIN` or `VOWEN_PURL_GUARD_BIN` env override.
 *   2. Prebuilt `@vowen/guard-<platform>` npm `optionalDependency`.
 *   3. Local Cargo release target for in-repo development.
 */

import { existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

function resolvePackageDir(startDir: string): string {
  let dir = startDir
  for (let depth = 0; depth < 4; depth += 1) {
    if (existsSync(path.join(dir, 'package.json'))) {
      return dir
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  return startDir
}

const PACKAGE_DIR = resolvePackageDir(
  path.dirname(fileURLToPath(import.meta.url)),
)

const require = createRequire(import.meta.url)

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function guardBinaryName(
  platform: NodeJS.Platform = process.platform,
): 'vowen-purl-guard' | 'vowen-purl-guard.exe' {
  return platform === 'win32' ? 'vowen-purl-guard.exe' : 'vowen-purl-guard'
}

function detectLinuxMusl(): boolean {
  const report = process.report?.getReport?.() as
    | { header?: { glibcVersionRuntime?: string } }
    | undefined
  return !report?.header?.glibcVersionRuntime
}

export function detectGuardPlatformSlug(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  isMusl?: boolean | undefined,
): string | undefined {
  if (arch !== 'arm64' && arch !== 'x64') {
    return undefined
  }
  if (platform === 'darwin' || platform === 'win32') {
    return `${platform}-${arch}`
  }
  if (platform === 'linux') {
    const musl = isMusl ?? detectLinuxMusl()
    return musl ? `linux-${arch}-musl` : `linux-${arch}`
  }
  return undefined
}

export function guardPlatformPackageName(slug: string): string {
  return `@vowen/guard-${slug}`
}

export function resolveGuardBinary(
  options: {
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly platform?: NodeJS.Platform | undefined
    readonly arch?: string | undefined
    readonly isMusl?: boolean | undefined
    readonly packageDir?: string | undefined
    readonly resolvePackageJson?: ((specifier: string) => string) | undefined
  } = {},
): string | undefined {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const binName = guardBinaryName(platform)
  const override = env['VOWEN_GUARD_BIN'] || env['VOWEN_PURL_GUARD_BIN']
  if (override && isExistingFile(override)) {
    return override
  }
  const slug = detectGuardPlatformSlug(platform, options.arch, options.isMusl)
  if (slug) {
    const resolvePkg = options.resolvePackageJson ?? require.resolve
    try {
      const pkgJsonPath = resolvePkg(
        `${guardPlatformPackageName(slug)}/package.json`,
      )
      const candidate = path.join(path.dirname(pkgJsonPath), binName)
      if (isExistingFile(candidate)) {
        return candidate
      }
    } catch {
      // Optional prebuilt platform package not installed; fall through.
    }
  }
  const localCargoBin = path.join(
    options.packageDir ?? PACKAGE_DIR,
    'target',
    'release',
    binName,
  )
  if (isExistingFile(localCargoBin)) {
    return localCargoBin
  }
  return undefined
}
