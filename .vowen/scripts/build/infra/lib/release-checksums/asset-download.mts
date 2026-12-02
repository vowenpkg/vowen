import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { open, rename, unlink } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'

export interface ReleaseChecksumDownloadOptions {
  ca?: string[] | undefined
  followRedirects?: boolean | undefined
  headers?: Record<string, string> | undefined
  integrity?: string | undefined
  maxRedirects?: number | undefined
  retries?: number | undefined
  retryDelay?: number | undefined
  sha256?: string | undefined
  timeout?: number | undefined
}

interface DownloadHashes {
  integrity: string
  sha256: string
}

interface ResolvedDownloadOptions {
  ca?: string[] | undefined
  followRedirects: boolean
  headers: Record<string, string>
  maxRedirects: number
  timeout: number
}

function constantTimeEqual(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual)
  const expectedBytes = Buffer.from(expected)
  return (
    actualBytes.length === expectedBytes.length &&
    timingSafeEqual(actualBytes, expectedBytes)
  )
}

function errorFrom(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

function wait(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

async function requestDownloadResponse(
  url: string,
  options: ResolvedDownloadOptions,
): Promise<http.IncomingMessage> {
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Unsupported download URL protocol: ${parsedUrl.protocol}`)
  }
  const requestModule = parsedUrl.protocol === 'https:' ? https : http
  const requestOptions: https.RequestOptions = {
    headers: {
      'User-Agent': 'Vowen release-checksums',
      ...options.headers,
    },
    hostname: parsedUrl.hostname,
    path: `${parsedUrl.pathname}${parsedUrl.search}`,
    port: parsedUrl.port,
    protocol: parsedUrl.protocol,
  }
  if (parsedUrl.protocol === 'https:' && options.ca) {
    requestOptions.ca = options.ca
  }

  return await new Promise((resolve, reject) => {
    const request = requestModule.get(requestOptions, response => {
      const status = response.statusCode ?? 0
      const location = response.headers.location
      if (
        options.followRedirects &&
        status >= 300 &&
        status < 400 &&
        location
      ) {
        response.resume()
        if (options.maxRedirects <= 0) {
          reject(
            new Error(
              `Too many redirects (exceeded maximum: ${options.maxRedirects})`,
            ),
          )
          return
        }
        void requestDownloadResponse(new URL(location, parsedUrl).toString(), {
          ...options,
          maxRedirects: options.maxRedirects - 1,
        }).then(resolve, reject)
        return
      }
      if (status < 200 || status >= 300) {
        response.resume()
        reject(
          new Error(
            `Download failed: HTTP ${status} ${response.statusMessage ?? ''}`,
          ),
        )
        return
      }
      resolve(response)
    })
    request.setTimeout(options.timeout, () => {
      request.destroy(
        new Error(
          `GET request timed out after ${options.timeout}ms: ${url}\n` +
            'Server did not respond in time.',
        ),
      )
    })
    request.once('error', reject)
  })
}

async function streamDownload(
  response: http.IncomingMessage,
  destinationPath: string,
  fileHandle: Awaited<ReturnType<typeof open>>,
): Promise<DownloadHashes> {
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  const hashStream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sha256.update(chunk)
      sha512.update(chunk)
      callback(null, chunk)
    },
  })
  await pipeline(
    response,
    hashStream,
    createWriteStream(destinationPath, {
      fd: fileHandle.fd,
      autoClose: false,
    }),
  )
  await fileHandle.sync()
  return {
    integrity: `sha512-${sha512.digest('base64')}`,
    sha256: sha256.digest('hex'),
  }
}

function verifyDownloadHashes(
  url: string,
  hashes: DownloadHashes,
  expected: { integrity: string | undefined; sha256: string | undefined },
): void {
  const { integrity, sha256 } = expected
  if (sha256 && !constantTimeEqual(hashes.sha256, sha256.toLowerCase())) {
    throw new Error(
      `Checksum verification failed for ${url}\n` +
        `Expected: ${sha256.toLowerCase()}\n` +
        `Computed: ${hashes.sha256}`,
    )
  }
  if (integrity && !constantTimeEqual(hashes.integrity, integrity)) {
    throw new Error(
      `Integrity verification failed for ${url}\n` +
        `Expected: ${integrity}\n` +
        `Computed: ${hashes.integrity}`,
    )
  }
}

async function downloadAttempt(
  url: string,
  destinationPath: string,
  options: ResolvedDownloadOptions,
  expected: { integrity: string | undefined; sha256: string | undefined },
): Promise<void> {
  const temporaryPath = `${destinationPath}.${randomUUID()}.download`
  let fileHandle: Awaited<ReturnType<typeof open>> | undefined
  let ownsTemporary = false
  try {
    fileHandle = await open(temporaryPath, 'wx', 0o600)
    ownsTemporary = true
    const response = await requestDownloadResponse(url, options)
    const hashes = await streamDownload(response, temporaryPath, fileHandle)
    await fileHandle.close()
    fileHandle = undefined
    verifyDownloadHashes(url, hashes, expected)
    await rename(temporaryPath, destinationPath)
  } catch (thrown) {
    if (fileHandle) {
      await fileHandle.close().catch(() => {})
    }
    if (ownsTemporary) {
      await unlink(temporaryPath).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error
        }
      })
    }
    throw thrown
  }
}

export async function downloadReleaseChecksumAsset(
  url: string,
  destinationPath: string,
  options: ReleaseChecksumDownloadOptions = {},
): Promise<void> {
  const {
    ca,
    followRedirects = true,
    headers = {},
    integrity,
    maxRedirects = 5,
    retries = 0,
    retryDelay = 1000,
    sha256,
    timeout = 120_000,
  } = options
  let lastError: Error | undefined

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      await downloadAttempt(
        url,
        destinationPath,
        { ca, followRedirects, headers, maxRedirects, timeout },
        { integrity, sha256 },
      )
      return
    } catch (thrown) {
      lastError = errorFrom(thrown)
      if (attempt === retries) {
        break
      }
      await wait(retryDelay * 2 ** attempt)
    }
  }

  throw lastError ?? new Error('Download failed after retries')
}
