import crypto from 'node:crypto'
import { Buffer } from 'node:buffer'

import {
  httpRequest,
  HttpResponseError,
} from '@fleet/lib-stable/http-request'
import type { HttpResponse } from '@fleet/lib-stable/http-request'
import type { fetchVersionTrustInfo } from './registry.mts'

const MAX_NPM_TARBALL_BYTES = 100_000_000

export type NpmPublishedArtifactVerification =
  | { kind: 'pending' }
  | { detail: string; kind: 'mismatch' }
  | { kind: 'verified' }

export async function verifyNpmPublishedArtifact(config: {
  name: string
  sha1: string
  sha512: string
  version: string
  fetchVersions: typeof fetchVersionTrustInfo
}): Promise<NpmPublishedArtifactVerification> {
  const versions = await config.fetchVersions(config.name)
  const published = versions[config.version]
  if (!published) {
    return { kind: 'pending' }
  }
  if (
    published.shasum !== config.sha1 ||
    published.integrity !== `sha512-${config.sha512}`
  ) {
    return mismatch(
      `npm packument digests for ${config.name}@${config.version} differ from the staged tarball`,
    )
  }
  const tarballUrl = parseNpmTarballUrl(published.tarball)
  if (tarballUrl.kind === 'mismatch') {
    return tarballUrl
  }
  const downloaded = await downloadNpmTarball(tarballUrl.url)
  if (downloaded.kind !== 'verified') {
    return downloaded
  }
  const sha1 = crypto.createHash('sha1').update(downloaded.bytes).digest('hex')
  const sha512 = crypto
    .createHash('sha512')
    .update(downloaded.bytes)
    .digest('base64')
  return sha1 === config.sha1 && sha512 === config.sha512
    ? { kind: 'verified' }
    : mismatch(
        `public tarball bytes for ${config.name}@${config.version} differ from the staged tarball`,
      )
}

function parseNpmTarballUrl(
  value: string | undefined,
): { kind: 'mismatch'; detail: string } | { kind: 'url'; url: URL } {
  if (!value) {
    return mismatch(`npm packument has no tarball URL`)
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return mismatch(`npm packument has an invalid tarball URL`)
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'registry.npmjs.org' ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.port.length > 0 ||
    url.hash.length > 0
  ) {
    return mismatch(`npm packument tarball URL is outside registry.npmjs.org`)
  }
  return { kind: 'url', url }
}

async function downloadNpmTarball(
  url: URL,
): Promise<
  | { kind: 'mismatch'; detail: string }
  | { kind: 'pending' }
  | { bytes: Uint8Array; kind: 'verified' }
> {
  let response: HttpResponse
  try {
    response = await httpRequest(url.toString(), {
      followRedirects: false,
      retries: 0,
      stream: true,
      timeout: 30_000,
      throwOnError: true,
    })
  } catch (error) {
    if (error instanceof HttpResponseError) {
      const status = error.response.status
      error.response.rawResponse?.destroy()
      if (status === 404 || status === 408 || status === 429 || status >= 500) {
        return { kind: 'pending' }
      }
      return mismatch(`public npm tarball request returned HTTP ${status}`)
    }
    return { kind: 'pending' }
  }
  const stream = response.rawResponse
  if (!stream) {
    return mismatch('public npm tarball response did not expose a byte stream')
  }
  const contentLength = Number(response.headers['content-length'])
  if (Number.isFinite(contentLength) && contentLength > MAX_NPM_TARBALL_BYTES) {
    stream.destroy()
    return mismatch('public npm tarball exceeds the verification size limit')
  }
  const chunks: Buffer[] = []
  let totalBytes = 0
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += bytes.byteLength
      if (totalBytes > MAX_NPM_TARBALL_BYTES) {
        stream.destroy()
        return mismatch(
          'public npm tarball exceeds the verification size limit',
        )
      }
      chunks.push(bytes)
    }
  } catch {
    return { kind: 'pending' }
  }
  const bytes = Buffer.concat(chunks, totalBytes)
  return { bytes, kind: 'verified' }
}

function mismatch(detail: string): { detail: string; kind: 'mismatch' } {
  return { detail, kind: 'mismatch' }
}
