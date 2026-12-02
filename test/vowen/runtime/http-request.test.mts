import { createHash } from 'node:crypto'
import { createBrotliCompress, gzipSync } from 'node:zlib'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { httpJson, httpRequest } from '../../../.vowen/scripts/http-request.mts'
import { httpDownload } from '../../../.vowen/scripts/http-request/download/download.mts'
import { HttpResponseError } from '../../../.vowen/scripts/http-request/response-types.mts'

const servers: Array<ReturnType<typeof createServer>> = []
const tempDirs: string[] = []

async function listen(handler: Parameters<typeof createServer>[0]) {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('server did not bind')
  }
  return `http://127.0.0.1:${address.port}`
}

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        server => new Promise<void>(resolve => server.close(() => resolve())),
      ),
  )
  await Promise.all(
    tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })),
  )
})

describe('category-owned HTTP client', () => {
  it('retries 503 responses, follows redirects, and preserves failure status/body', async () => {
    let attempts = 0
    const base = await listen((req, res) => {
      if (req.url === '/retry') {
        attempts += 1
        res.statusCode = attempts === 1 ? 503 : 200
        res.end('recovered')
      } else if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/final' }).end()
      } else if (req.url === '/failure') {
        res.writeHead(418, 'Teapot').end('body retained')
      } else {
        res.end('final')
      }
    })
    const retried = await httpRequest(`${base}/retry`, {
      retries: 1,
      retryDelay: 0,
      throwOnError: true,
    })
    assert.equal(retried.text(), 'recovered')
    assert.equal(attempts, 2)
    assert.equal((await httpRequest(`${base}/redirect`)).text(), 'final')
    await assert.rejects(
      httpRequest(`${base}/failure`, { throwOnError: true }),
      error => {
        assert.ok(error instanceof HttpResponseError)
        assert.equal(error.response.status, 418)
        assert.equal(error.response.statusText, 'Teapot')
        assert.ok(Buffer.isBuffer(error.response.body))
        return true
      },
    )
    const failure = await httpRequest(`${base}/failure`)
    assert.deepEqual([failure.status, failure.text()], [418, 'body retained'])
  })

  it('strips authorization on cross-origin redirects and supports headers, JSON, compression, and streams', async () => {
    let receivedAuthorization: string | undefined
    const destination = await listen((req, res) => {
      receivedAuthorization = req.headers.authorization
      if (req.url === '/json') {
        res.setHeader('Content-Type', 'application/json')
        res.end('{"ok":true}')
      } else if (req.url === '/gzip') {
        res.setHeader('Content-Encoding', 'gzip')
        res.end(gzipSync('compressed'))
      } else if (req.url === '/br') {
        const stream = createBrotliCompress()
        res.setHeader('Content-Encoding', 'br')
        stream.pipe(res)
        stream.end('brotli')
      } else {
        res.setHeader('x-request-header', req.headers['x-custom'] ?? '')
        res.end('stream payload')
      }
    })
    const origin = await listen((_req, res) =>
      res.writeHead(302, { Location: `${destination}/final` }).end(),
    )
    assert.deepEqual(await httpJson(`${destination}/json`), { ok: true })
    assert.equal(
      (await httpRequest(`${destination}/gzip`)).text(),
      'compressed',
    )
    assert.equal((await httpRequest(`${destination}/br`)).text(), 'brotli')
    const followed = await httpRequest(`${origin}/redirect`, {
      headers: { Authorization: 'secret' },
    })
    assert.equal(receivedAuthorization, undefined)
    const stream = await httpRequest(`${destination}/stream`, {
      headers: { 'x-custom': 'header-value' },
      stream: true,
    })
    assert.equal(stream.headers['x-request-header'], 'header-value')
    assert.equal(
      await new Promise<string>((resolve, reject) => {
        let body = ''
        stream.rawResponse
          ?.setEncoding('utf8')
          .on('data', chunk => {
            body += chunk
          })
          .on('end', () => resolve(body))
          .on('error', reject)
      }),
      'stream payload',
    )
    assert.equal(followed.status, 200)
  })

  it('honors timeout and abort signals', async () => {
    const base = await listen((_req, res) =>
      setTimeout(() => res.end('late'), 100),
    )
    await assert.rejects(httpRequest(`${base}/timeout`, { timeout: 10 }))
    const controller = new AbortController()
    const pending = httpRequest(`${base}/abort`, { signal: controller.signal })
    setTimeout(() => controller.abort(), 10)
    await assert.rejects(pending)
  })

  it('streams verified downloads atomically and removes failed partial files', async () => {
    const payload = Buffer.from('verified bytes')
    const digest = createHash('sha256').update(payload).digest('hex')
    const base = await listen((req, res) => {
      if (req.url === '/bad') {
        res.write('partial')
        setTimeout(() => res.destroy(), 5)
        return
      }
      res.end(payload)
    })
    const dir = await mkdtemp(path.join(os.tmpdir(), 'vowen-http-'))
    tempDirs.push(dir)
    const destination = path.join(dir, 'artifact.bin')
    await httpDownload(`${base}/good`, destination, { sha256: digest })
    assert.deepEqual(await readFile(destination), payload)
    await assert.rejects(
      httpDownload(`${base}/good`, path.join(dir, 'bad.bin'), {
        sha256: '0'.repeat(64),
      }),
      /Checksum verification failed/,
    )
    assert.deepEqual(await readFile(destination), payload)
    assert.deepEqual(await readdir(dir), ['artifact.bin'])
  })
})
