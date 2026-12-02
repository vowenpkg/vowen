import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { downloadReleaseChecksumAsset } from './asset-download.mts'

const payload = Buffer.from('release-checksum download bytes')

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

async function setup(
  t: test.TestContext,
  handler: Parameters<typeof createServer>[0],
): Promise<{ destination: string; url: string }> {
  const directory = path.join(
    process.cwd(),
    'build',
    'temp',
    `release-checksum-download-test-${randomUUID()}`,
  )
  await mkdir(directory, { recursive: true })
  t.after(async () => rm(directory, { force: true, recursive: true }))

  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const { port } = server.address() as AddressInfo
  return {
    destination: path.join(directory, 'asset.bin'),
    url: `http://127.0.0.1:${port}`,
  }
}

test('release-checksum download follows redirects and atomically publishes verified bytes', async t => {
  const { destination, url } = await setup(t, (request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: '/asset' }).end()
      return
    }
    response.end(payload)
  })
  await writeFile(destination, 'previous asset')

  await downloadReleaseChecksumAsset(`${url}/redirect`, destination, {
    sha256: sha256(payload),
    timeout: 1000,
  })

  assert.deepEqual(await readFile(destination), payload)
  assert.deepEqual(await readdir(path.dirname(destination)), ['asset.bin'])
})

test('release-checksum download retries failures and preserves the old destination when exhausted', async t => {
  let attempts = 0
  const { destination, url } = await setup(t, (_request, response) => {
    attempts += 1
    response.writeHead(503).end('unavailable')
  })
  await writeFile(destination, 'previous asset')

  await assert.rejects(
    downloadReleaseChecksumAsset(`${url}/retry`, destination, {
      retries: 1,
      retryDelay: 0,
      timeout: 1000,
    }),
    /Download failed: HTTP 503/,
  )

  assert.equal(attempts, 2)
  assert.equal(await readFile(destination, 'utf8'), 'previous asset')
  assert.deepEqual(await readdir(path.dirname(destination)), ['asset.bin'])
})

test('release-checksum download enforces deadlines and removes partial files', async t => {
  const { destination, url } = await setup(t, (_request, response) => {
    setTimeout(() => response.end(payload), 100)
  })
  await writeFile(destination, 'previous asset')

  await assert.rejects(
    downloadReleaseChecksumAsset(`${url}/slow`, destination, {
      timeout: 20,
    }),
    /timed out after 20ms/,
  )

  assert.equal(await readFile(destination, 'utf8'), 'previous asset')
  assert.deepEqual(await readdir(path.dirname(destination)), ['asset.bin'])
})

test('release-checksum download rejects a checksum mismatch before publication', async t => {
  const { destination, url } = await setup(t, (_request, response) => {
    response.end(payload)
  })

  await assert.rejects(
    downloadReleaseChecksumAsset(`${url}/asset`, destination, {
      sha256: '0'.repeat(64),
      timeout: 1000,
    }),
    /Checksum verification failed/,
  )
  await assert.rejects(readFile(destination), { code: 'ENOENT' })
  assert.deepEqual(await readdir(path.dirname(destination)), [])
})
