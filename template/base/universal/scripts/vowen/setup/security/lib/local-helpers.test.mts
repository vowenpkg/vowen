import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { afterEach, describe, expect, it } from 'vitest'

import { downloadBinary, findBinaryPath } from './local-helpers.mts'
import { NpmDlxUnavailableError, downloadNpmPackage } from './npm-dlx.mts'
import { PackageUrlUnavailableError, parsePackageUrl } from './package-url.mts'

const cacheHome = path.join(
  process.cwd(),
  'template/base/universal/scripts/vowen/setup/security/lib/.local-helper-test-home',
)
const priorHome = process.env['VOWEN_HOME']

afterEach(async () => {
  if (priorHome === undefined) {
    delete process.env['VOWEN_HOME']
  } else {
    process.env['VOWEN_HOME'] = priorHome
  }
  await rm(cacheHome, { force: true, recursive: true })
})

describe('security setup local helpers', () => {
  it('uses the VOWEN_HOME DLX cache and verifies cached bytes against the pin', async () => {
    process.env['VOWEN_HOME'] = cacheHome
    const body = Buffer.from('verified security binary')
    const integrity = `sha512-${createHash('sha512').update(body).digest('base64')}`
    let requests = 0
    const server = createServer((_request, response) => {
      requests += 1
      response.end(body)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('test server did not bind to a TCP port')
    }

    try {
      const options = {
        name: 'scanner',
        url: `http://127.0.0.1:${address.port}/scanner`,
        integrity,
      }
      const concurrent = await Promise.all([
        downloadBinary(options),
        downloadBinary(options),
      ])
      expect(concurrent.filter(result => result.downloaded)).toHaveLength(1)
      expect(concurrent.filter(result => !result.downloaded)).toHaveLength(1)
      expect(requests).toBe(1)
      const first = concurrent[0]!
      expect(await readFile(first.binaryPath)).toEqual(body)

      const cached = await downloadBinary(options)
      expect(cached.downloaded).toBe(false)
      await writeFile(first.binaryPath, 'tampered')
      await expect(downloadBinary(options)).rejects.toThrow(
        /Integrity mismatch/u,
      )
      expect(
        await readFile(first.binaryPath).catch(() => undefined),
      ).toBeUndefined()
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve())),
      )
    }
  })

  it('fails closed for unavailable PURL and npm DLX contracts', async () => {
    expect(() => parsePackageUrl('pkg:npm/example@1.0.0')).toThrow(
      PackageUrlUnavailableError,
    )
    await expect(
      downloadNpmPackage({ spec: 'example@1.0.0', binaryName: 'example' }),
    ).rejects.toThrow(NpmDlxUnavailableError)
  })

  it('resolves the requested package binary and rejects paths outside the install', async () => {
    const packageDir = path.join(cacheHome, '_dlx', 'fixture')
    const installedDir = path.join(
      packageDir,
      'node_modules',
      '@test',
      'scanner',
    )
    await mkdir(installedDir, { recursive: true })
    await writeFile(
      path.join(installedDir, 'package.json'),
      JSON.stringify({
        bin: {
          other: 'bin/other.js',
          scanner: 'bin/scanner.js',
        },
      }),
    )
    expect(findBinaryPath(packageDir, '@test/scanner', 'scanner')).toBe(
      path.join(installedDir, 'bin/scanner.js'),
    )
    await writeFile(
      path.join(installedDir, 'package.json'),
      JSON.stringify({ bin: { scanner: '../escape.js' } }),
    )
    expect(() =>
      findBinaryPath(packageDir, '@test/scanner', 'scanner'),
    ).toThrow(/escapes its install directory/u)
  })
})
