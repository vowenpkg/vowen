import assert from 'node:assert/strict'
import test from 'node:test'

import * as downloadEntry from '../../../../.vowen/scripts/http-request/download.mts'
import type {
  HttpDownloadOptions,
  HttpDownloadResult,
  HttpDownloadWriteStreamFactory,
  HttpDownloadWriteStreamOptions,
} from '../../../../.vowen/scripts/http-request/download.mts'
import * as downloadImpl from '../../../../.vowen/scripts/http-request/download/download.mts'

test('http-request/download re-exports httpDownload, httpDownloadAttempt, and types', () => {
  assert.equal(downloadEntry.httpDownload, downloadImpl.httpDownload)
  assert.equal(
    downloadEntry.httpDownloadAttempt,
    downloadImpl.httpDownloadAttempt,
  )
  assert.deepEqual(Object.keys(downloadEntry).toSorted(), [
    'httpDownload',
    'httpDownloadAttempt',
  ])

  const wsOpts: HttpDownloadWriteStreamOptions = { size: 42 }
  const wsFactory: HttpDownloadWriteStreamFactory = (filePath, options) => {
    assert.equal(filePath, '/tmp/out')
    assert.equal(options.size, 42)
    return {} as ReturnType<HttpDownloadWriteStreamFactory>
  }
  const opts: HttpDownloadOptions = {
    createWriteStream: wsFactory,
    retries: 1,
  }
  const result: HttpDownloadResult = {
    headers: {},
    integrity: 'sha512-x',
    ok: true,
    path: '/tmp/out',
    sha256: 'a'.repeat(64),
    size: wsOpts.size,
    status: 200,
    statusText: 'OK',
  }

  assert.equal(opts.retries, 1)
  assert.equal(result.ok, true)
  wsFactory('/tmp/out', wsOpts)
})
