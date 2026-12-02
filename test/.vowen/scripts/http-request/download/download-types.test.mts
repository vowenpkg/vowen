import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import * as downloadTypes from '../../../../../.vowen/scripts/http-request/download/download-types.mts'
import type {
  ChecksumFile,
  FetchChecksumFileOptions,
  HttpDownloadOptions,
  HttpDownloadResult,
  HttpDownloadWriteStreamFactory,
  HttpDownloadWriteStreamOptions,
} from '../../../../../.vowen/scripts/http-request/download/download-types.mts'

test('download-types module loads and type contracts accept expected shapes', () => {
  assert.deepEqual(Object.keys(downloadTypes), [])

  const streamOpts: HttpDownloadWriteStreamOptions = { size: 1024 }
  const writeStreamFactory: HttpDownloadWriteStreamFactory = (
    _path,
    options,
  ) => {
    assert.equal(options.size, 1024)
    return new PassThrough()
  }

  const downloadOpts: HttpDownloadOptions = {
    ca: ['-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'],
    createWriteStream: writeStreamFactory,
    followRedirects: true,
    headers: { Authorization: 'Bearer token' },
    integrity: 'sha512-abc',
    maxRedirects: 3,
    onProgress: () => {},
    progressInterval: 25,
    retries: 2,
    retryDelay: 500,
    sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    timeout: 15_000,
  }
  const minimalDownloadOpts: HttpDownloadOptions = {}

  const result: HttpDownloadResult = {
    headers: { 'content-length': '1024' },
    integrity: 'sha512-abc',
    ok: true,
    path: '/tmp/example.tar.gz',
    sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    size: streamOpts.size,
    status: 200,
    statusText: 'OK',
  }

  const checksums: ChecksumFile = {
    'file.zip': 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
  }
  const fetchOpts: FetchChecksumFileOptions = {
    ca: ['pem'],
    headers: { Accept: 'text/plain' },
    timeout: 5000,
  }

  assert.equal(typeof downloadOpts.createWriteStream, 'function')
  assert.deepEqual(minimalDownloadOpts, {})
  assert.equal(result.ok, true)
  assert.equal(result.size, 1024)
  assert.equal(
    checksums['file.zip'],
    'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
  )
  assert.equal(fetchOpts.timeout, 5000)

  const stream = writeStreamFactory('/tmp/example.tar.gz', streamOpts)
  stream.destroy()
})
