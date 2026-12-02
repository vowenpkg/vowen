import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  utimesSync,
} from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  safeDelete as safeDeleteAllowed,
  safeDeleteSync as safeDeleteSyncAllowed,
} from '../../../fs/safe.mts'
import {
  getEnvValue,
  getVowenDir,
  getVowenHomePath,
} from '../../../paths/runtime.mts'
import { isWin32 } from '../../../constants/platform.mts'
import { safeProcessEnv } from '../../../process/safe-env.mts'
import { errorMessage } from '../../../errors/message.mts'
import { httpDownload } from './http/download.mts'

export { errorMessage, getEnvValue, safeProcessEnv }

export function getVowenDlxDir(): string {
  return path.join(getVowenHomePath(), '_dlx')
}

export function getVowenRackToolDir(options: {
  tool: string
  version: string
}): string {
  return path.join(getVowenDir(), 'rack', options.tool, options.version)
}

export function ensureDlxDirSync(): void {
  mkdirSync(getVowenDlxDir(), { recursive: true })
}

export function generateCacheKey(spec: string): string {
  return createHash('sha512').update(spec).digest('hex').slice(0, 16)
}

async function safeDeleteDlxFile(target: string): Promise<void> {
  await safeDeleteAllowed(target, { allowedDirs: [getVowenDlxDir()] })
}

export interface SetupLogger {
  readonly stderr: NodeJS.WriteStream
  log(message: unknown, ...args: unknown[]): void
  warn(message: unknown, ...args: unknown[]): void
  error(message: unknown, ...args: unknown[]): void
  success(message: unknown, ...args: unknown[]): void
}

export function getDefaultLogger(): SetupLogger {
  return {
    stderr: process.stderr,
    log(message, ...args) {
      console.log(message, ...args)
    },
    warn(message, ...args) {
      process.stderr.write(`⚠ ${String(message)}\n`)
      if (args.length > 0) {
        console.warn(...args)
      }
    },
    error(message, ...args) {
      process.stderr.write(`✖ ${String(message)}\n`)
      if (args.length > 0) {
        console.error(...args)
      }
    },
    success(message, ...args) {
      process.stderr.write(`✔ ${String(message)}\n`)
      if (args.length > 0) {
        console.error(...args)
      }
    },
  }
}

export function isCI(): boolean {
  return getEnvValue('CI') !== undefined
}

export function findBinaryPath(
  packageDir: string,
  packageName: string,
  binaryName?: string,
): string {
  const installedDir = path.resolve(packageDir, 'node_modules', packageName)
  const manifestPath = path.join(installedDir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    bin?: string | Record<string, string>
  }
  const bins =
    typeof manifest.bin === 'string'
      ? [[packageName.split('/').pop()!, manifest.bin] as const]
      : Object.entries(manifest.bin ?? {})
  const lastSegment = packageName.split('/').pop() ?? packageName
  const candidates = [
    binaryName,
    lastSegment,
    packageName.replace(/^@[^/]+\//u, ''),
  ]
  let selected = bins.length === 1 ? bins[0] : undefined
  if (!selected) {
    selected = candidates.flatMap(candidate =>
      candidate ? bins.filter(([name]) => name === candidate) : [],
    )[0]
  }
  if (!selected) {
    throw new Error(`No unambiguous binary found for package "${packageName}"`)
  }

  const candidatePath = path.resolve(installedDir, selected[1])
  const relative = path.relative(installedDir, candidatePath)
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      `Package binary escapes its install directory: ${selected[1]}`,
    )
  }
  if (!isWin32()) {
    return candidatePath
  }
  for (const extension of ['.cmd', '.bat', '.ps1', '.exe', '']) {
    const wrapped = `${candidatePath}${extension}`
    if (existsSync(wrapped)) {
      return wrapped
    }
  }
  return candidatePath
}

interface DownloadBinaryOptions {
  url: string
  name: string
  integrity?: string
  headers?: Record<string, string>
  force?: boolean
}

interface BinaryCacheMetadata {
  integrity: string
  timestamp: number
  size: number
  url: string
}

const BINARY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DLX_LOCK_STALE_MS = 5000
const DLX_LOCK_TOUCH_MS = 2000

async function acquireDownloadLock(entryDir: string): Promise<() => void> {
  const lockPath = path.join(entryDir, 'concurrency.lock')
  let acquired = false
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      mkdirSync(lockPath)
      acquired = true
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
      let stale = false
      try {
        const stats = lstatSync(lockPath)
        stale =
          !stats.isSymbolicLink() &&
          Date.now() - stats.mtimeMs > DLX_LOCK_STALE_MS
      } catch {
        stale = true
      }
      if (stale) {
        await safeDeleteAllowed(lockPath, { allowedDirs: [entryDir] }).catch(
          () => {},
        )
        continue
      }
      await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt))
    }
  }
  if (!acquired) {
    throw new Error(`Lock already exists: ${lockPath}`)
  }

  const touchTimer = setInterval(() => {
    try {
      const stats = lstatSync(lockPath)
      if (stats.isDirectory() && !stats.isSymbolicLink()) {
        const now = Date.now() / 1000
        utimesSync(lockPath, now, now)
      }
    } catch {}
  }, DLX_LOCK_TOUCH_MS)
  touchTimer.unref()

  const cleanupOnExit = () => {
    try {
      safeDeleteSyncAllowed(lockPath, { allowedDirs: [entryDir] })
    } catch {}
  }
  process.once('exit', cleanupOnExit)

  return () => {
    clearInterval(touchTimer)
    process.removeListener('exit', cleanupOnExit)
    try {
      safeDeleteSyncAllowed(lockPath, { allowedDirs: [entryDir] })
    } catch {}
  }
}

function fileDigests(filePath: string): { integrity: string; sha256: string } {
  const bytes = readFileSync(filePath)
  return {
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

function expectedHash(
  integrity: string | undefined,
): { integrity: string } | { sha256: string } | undefined {
  if (!integrity) {
    return undefined
  }
  const match = /^(sha256|sha512)-([A-Za-z0-9+/]+={0,2})$/u.exec(integrity)
  if (!match) {
    throw new Error(`Unsupported binary integrity: ${integrity}`)
  }
  if (match[1] === 'sha512') {
    return { integrity }
  }
  return { sha256: Buffer.from(match[2]!, 'base64').toString('hex') }
}

function verifyDigests(
  filePath: string,
  pin: ReturnType<typeof expectedHash>,
): string {
  const actual = fileDigests(filePath)
  if (
    pin &&
    'integrity' in pin &&
    (pin.integrity.length !== actual.integrity.length ||
      !timingSafeEqual(
        Buffer.from(pin.integrity),
        Buffer.from(actual.integrity),
      ))
  ) {
    throw new Error(
      `Integrity mismatch: expected ${pin.integrity}, got ${actual.integrity}`,
    )
  }
  if (
    pin &&
    'sha256' in pin &&
    (pin.sha256.length !== actual.sha256.length ||
      !timingSafeEqual(Buffer.from(pin.sha256), Buffer.from(actual.sha256)))
  ) {
    throw new Error(
      `SHA-256 mismatch: expected ${pin.sha256}, got ${actual.sha256}`,
    )
  }
  return actual.integrity
}

async function cachedBinaryIntegrity(
  binaryPath: string,
  metadataPath: string,
  pin: ReturnType<typeof expectedHash>,
): Promise<string | undefined> {
  if (!existsSync(binaryPath) || !existsSync(metadataPath)) {
    return undefined
  }
  try {
    const metadata = JSON.parse(
      readFileSync(metadataPath, 'utf8'),
    ) as BinaryCacheMetadata
    const age = Date.now() - metadata.timestamp
    if (age < 0 || age >= BINARY_CACHE_TTL_MS) {
      return undefined
    }
    return verifyDigests(binaryPath, pin)
  } catch (error) {
    await safeDeleteDlxFile(binaryPath)
    if (error instanceof Error && /mismatch/u.test(error.message)) {
      throw error
    }
    return undefined
  }
}

export async function downloadBinary(
  options: DownloadBinaryOptions,
): Promise<{ binaryPath: string; downloaded: boolean; integrity: string }> {
  const { integrity, name, url } = options
  if (!name || path.basename(name) !== name) {
    throw new Error(`Invalid binary cache name: ${name}`)
  }
  const cacheKey = generateCacheKey(`${url}:${name}`)
  const entryDir = path.join(getVowenDlxDir(), cacheKey)
  const binaryPath = path.join(entryDir, name)
  const metadataPath = path.join(entryDir, '.dlx-metadata.json')
  const pin = expectedHash(integrity)

  await fs.mkdir(entryDir, { recursive: true })
  const releaseLock = await acquireDownloadLock(entryDir)
  try {
    const cachedIntegrity = options.force
      ? undefined
      : await cachedBinaryIntegrity(binaryPath, metadataPath, pin)
    if (cachedIntegrity) {
      return { binaryPath, downloaded: false, integrity: cachedIntegrity }
    }
    let result
    try {
      result = await httpDownload(url, binaryPath, {
        ...(pin ?? {}),
        headers: options.headers,
      })
    } catch (error) {
      if (
        pin &&
        'integrity' in pin &&
        error instanceof Error &&
        error.message.startsWith('Integrity verification failed')
      ) {
        throw new Error(`Integrity mismatch: expected ${pin.integrity}`, {
          cause: error,
        })
      }
      throw new Error(
        `Failed to download binary from ${url}\n` +
          `Destination: ${binaryPath}\n` +
          'Check your internet connection or verify the URL is accessible.',
        { cause: error },
      )
    }
    const actualIntegrity = verifyDigests(binaryPath, pin)
    const metadata: BinaryCacheMetadata = {
      integrity: actualIntegrity,
      timestamp: Date.now(),
      size: statSync(binaryPath).size,
      url,
    }
    const metadataTemp = `${metadataPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    await fs.writeFile(metadataTemp, JSON.stringify(metadata))
    await fs.rename(metadataTemp, metadataPath)
    return {
      binaryPath,
      downloaded: result.path === binaryPath,
      integrity: actualIntegrity,
    }
  } finally {
    releaseLock()
  }
}
