/**
 * @file Native binary resolver for `@vowen/check` (`vowen-scan` and
 *   `vowen-check-ctl`). Resolves each native binary via a 3-tier chain:
 *
 *   1. Explicit env override (`VOWEN_SCAN_BIN` or `VOWEN_CHECK_CTL_BIN`).
 *   2. Prebuilt `@vowen/scan-<platform>` npm `optionalDependency`.
 *   3. Local Cargo release target under `packages/check/native/target/release`.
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

export type CheckNativeBinaryKind = 'vowen-check-ctl' | 'vowen-scan'

export interface ResolveCheckNativeOptions {
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
  readonly isMusl?: boolean | undefined
  readonly packageDir?: string | undefined
  readonly resolvePackageJson?: ((specifier: string) => string) | undefined
}

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function scanBinaryName(
  kind: CheckNativeBinaryKind,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32' ? `${kind}.exe` : kind
}

function detectLinuxMusl(): boolean {
  const report = process.report?.getReport?.() as
    | { header?: { glibcVersionRuntime?: string } }
    | undefined
  return !report?.header?.glibcVersionRuntime
}

export function detectScanPlatformSlug(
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

export function scanPlatformPackageName(slug: string): string {
  return `@vowen/scan-${slug}`
}

export function resolveCheckNativeBinary(
  kind: CheckNativeBinaryKind,
  options: ResolveCheckNativeOptions = {},
): string | undefined {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const binName = scanBinaryName(kind, platform)
  const envKey =
    kind === 'vowen-scan' ? 'VOWEN_SCAN_BIN' : 'VOWEN_CHECK_CTL_BIN'
  const override = env[envKey]
  if (override && isExistingFile(override)) {
    return override
  }
  const slug = detectScanPlatformSlug(platform, options.arch, options.isMusl)
  if (slug) {
    const resolvePkg = options.resolvePackageJson ?? require.resolve
    try {
      const pkgJsonPath = resolvePkg(
        `${scanPlatformPackageName(slug)}/package.json`,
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
    'native',
    'target',
    'release',
    binName,
  )
  if (isExistingFile(localCargoBin)) {
    return localCargoBin
  }
  return undefined
}

export function resolveScanBinary(
  options: ResolveCheckNativeOptions = {},
): string | undefined {
  return resolveCheckNativeBinary('vowen-scan', options)
}

export function resolveCheckCtlBinary(
  options: ResolveCheckNativeOptions = {},
): string | undefined {
  return resolveCheckNativeBinary('vowen-check-ctl', options)
}
