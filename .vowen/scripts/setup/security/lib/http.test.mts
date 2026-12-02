import { createServer } from 'node:http'
import { readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { afterEach, describe, expect, it } from 'vitest'

import { httpDownload } from './http/download.mts'
import { httpRequest } from './http/request.mts'

const destination = path.join(
  process.cwd(),
  '.vowen/scripts/setup/security/lib/.http-download-test',
)

afterEach(async () => {
  await rm(destination, { force: true })
  const entries = await readdir(path.dirname(destination))
  await Promise.all(
    entries
      .filter(
        entry =>
          entry.startsWith('.http-download-test.') &&
          entry.endsWith('.download'),
      )
      .map(entry =>
        rm(path.join(path.dirname(destination), entry), { force: true }),
      ),
  )
})

describe('security setup HTTP helpers', () => {
  it('retries requests and atomically replaces a download destination', async () => {
    let attempts = 0
    const server = createServer((request, response) => {
      if (request.url === '/request') {
        attempts += 1
        response.statusCode = attempts === 1 ? 503 : 200
        response.end('ok')
        return
      }
      response.end('new bytes')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('test server did not bind to a TCP port')
    }
    const origin = `http://127.0.0.1:${address.port}`

    try {
      const response = await httpRequest(`${origin}/request`, {
        retries: 1,
        retryDelay: 0,
        throwOnError: true,
      })
      expect(response.text()).toBe('ok')
      expect(attempts).toBe(2)

      await writeFile(destination, 'old bytes')
      await httpDownload(`${origin}/download`, destination)
      expect(await readFile(destination, 'utf8')).toBe('new bytes')
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve())),
      )
    }
  })

  it('preserves the prior destination when a download fails', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200)
      response.write('partial bytes')
      setTimeout(() => response.destroy(), 10)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('test server did not bind to a TCP port')
    }
    await writeFile(destination, 'old bytes')

    try {
      await expect(
        httpDownload(`http://127.0.0.1:${address.port}/download`, destination),
      ).rejects.toThrow()
      expect(await readFile(destination, 'utf8')).toBe('old bytes')
      expect(
        (await readdir(path.dirname(destination))).filter(
          entry =>
            entry.startsWith('.http-download-test.') &&
            entry.endsWith('.download'),
        ),
      ).toEqual([])
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve())),
      )
    }
  })

  it('enforces the request timeout', async () => {
    const server = createServer(() => {})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('test server did not bind to a TCP port')
    }

    try {
      await expect(
        httpRequest(`http://127.0.0.1:${address.port}/timeout`, {
          timeout: 10,
        }),
      ).rejects.toThrow()
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve())),
      )
    }
  })
})
