import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { gzipSync } from 'node:zlib'

import type * as SetupPurlGuardModule from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/setup-vpg.mts'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/setup-vpg.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

const FS_MOCK_KEY = Symbol.for('vowen.test.setupPurlGuardVirtualFiles')
const virtualFiles = new Set<string>()
;(globalThis as Record<PropertyKey, unknown>)[FS_MOCK_KEY] = virtualFiles

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:setup-purl-guard-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          const virtualSet = globalThis[Symbol.for('vowen.test.setupPurlGuardVirtualFiles')]
          export const { access, appendFile, chmod, mkdir, writeFile } = realFs
          export async function stat(targetPath, options) {
            if (virtualSet && virtualSet.has(targetPath)) {
              return { isFile: () => true }
            }
            return realFs.stat(targetPath, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.startsWith(TARGET_URL) &&
      specifier === 'node:fs/promises'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:setup-purl-guard-fs-promises',
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  actionShimDirectory,
  extractProxyBinary,
  installActionPurlGuardBinary,
  isExecutableFile,
  purlGuardPlatformKey,
  registryFetch,
  resolveActionExecutable,
  setupActionPurlGuard,
  writeActionPurlGuardShims,
} = (await import(TARGET_URL)) as typeof SetupPurlGuardModule

interface TarEntrySpec {
  content?: Uint8Array | string
  name: string
  sizeOverride?: string
}

function createTarGz(
  entries: TarEntrySpec[],
  options: { includeZeroBlocks?: boolean } = {},
): Buffer {
  const blocks: Buffer[] = []
  for (const entry of entries) {
    const contentBytes =
      entry.content === undefined
        ? Buffer.alloc(0)
        : typeof entry.content === 'string'
          ? Buffer.from(entry.content, 'utf8')
          : Buffer.from(entry.content)
    const header = Buffer.alloc(512, 0)
    header.write(
      entry.name,
      0,
      Math.min(100, Buffer.byteLength(entry.name)),
      'utf8',
    )
    const sizeText =
      entry.sizeOverride ?? contentBytes.length.toString(8).padStart(11, '0')
    header.write(sizeText, 124, Math.min(12, sizeText.length), 'ascii')
    blocks.push(header)
    if (contentBytes.length > 0) {
      const paddedLen = Math.ceil(contentBytes.length / 512) * 512
      const padded = Buffer.alloc(paddedLen, 0)
      contentBytes.copy(padded)
      blocks.push(padded)
    }
  }
  if (options.includeZeroBlocks !== false) {
    blocks.push(Buffer.alloc(1024, 0))
  }
  return gzipSync(Buffer.concat(blocks))
}

function sha256Digest(data: Uint8Array): string {
  return `sha256:${createHash('sha256').update(data).digest('hex')}`
}

function makeRegistryFetch(
  archiveBytes: Uint8Array,
  options: { useBlobsArray?: boolean } = {},
): typeof fetch {
  const digest = sha256Digest(archiveBytes)
  const layer = {
    digest,
    mediaType: 'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
    size: archiveBytes.byteLength,
  }
  const manifestBody = options.useBlobsArray
    ? { blobs: [layer] }
    : { layers: [layer] }

  return (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/manifests/')) {
      return new Response(JSON.stringify(manifestBody), { status: 200 })
    }
    if (url.includes('/blobs/')) {
      return new Response(archiveBytes, { status: 200 })
    }
    return new Response('unexpected', { status: 404 })
  }) as typeof fetch
}

function withSavedEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const keys = Object.keys(overrides)
  const previous = new Map<string, string | undefined>()
  for (const key of keys) {
    previous.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of keys) {
        const prior = previous.get(key)
        if (prior === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = prior
        }
      }
    })
}

function runEntrypointWorker(
  argv1: string,
  envOverrides: Record<string, string | undefined>,
  workerScriptSetup = '',
): Promise<{ exitCode: number | string | undefined; errors: string[] }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      `
      import process from 'node:process'
      import { parentPort, workerData } from 'node:worker_threads'

      process.argv[1] = workerData.argv1
      for (const [key, value] of Object.entries(workerData.envOverrides)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
      ${workerScriptSetup}
      const errors = []
      const origError = console.error
      console.error = (...args) => errors.push(args.map(String).join(' '))
      try {
        await import(workerData.targetUrl)
      } finally {
        console.error = origError
      }
      parentPort.postMessage({ exitCode: process.exitCode, errors })
      `,
      {
        eval: true,
        workerData: { argv1, envOverrides, targetUrl: TARGET_URL },
      },
    )
    worker.on('message', resolve)
    worker.on('error', reject)
  })
}

describe('setup-vpg.mjs', () => {
  it('purlGuardPlatformKey maps supported platforms/architectures and rejects unsupported ones', () => {
    assert.equal(purlGuardPlatformKey('darwin', 'arm64'), 'darwin-arm64')
    assert.equal(purlGuardPlatformKey('darwin', 'x64'), 'darwin-x64')
    assert.equal(purlGuardPlatformKey('win32', 'x64'), 'win32-x64')
    assert.equal(purlGuardPlatformKey('linux', 'x64'), 'linux-x64')
    assert.equal(
      purlGuardPlatformKey('linux', 'arm64', false),
      'linux-arm64-musl',
    )
    assert.throws(
      () => purlGuardPlatformKey('freebsd', 'x64'),
      /Unsupported PURL Guard platform: freebsd\/x64/,
    )
    assert.throws(
      () => purlGuardPlatformKey('linux', 'ia32'),
      /Unsupported PURL Guard platform: linux\/ia32/,
    )
  })

  it('actionShimDirectory joins runnerTemp with vowen-purl-guard-bin', () => {
    assert.equal(
      actionShimDirectory('/tmp/runner'),
      path.join('/tmp/runner', 'vowen-purl-guard-bin'),
    )
  })

  it('registryFetch handles direct responses, bearer challenges, token shapes, and error cases', async () => {
    const direct = await registryFetch(
      'https://ghcr.io/v2/x',
      (async () => new Response('ok', { status: 200 })) as typeof fetch,
    )
    assert.equal(direct.status, 200)

    await assert.rejects(
      registryFetch(
        'https://ghcr.io/v2/x',
        (async () => new Response('', { status: 401 })) as typeof fetch,
      ),
      /GHCR did not offer a bearer token/,
    )

    await assert.rejects(
      registryFetch(
        'https://ghcr.io/v2/x',
        (async () =>
          new Response('', {
            headers: { 'www-authenticate': 'Basic realm="x"' },
            status: 401,
          })) as typeof fetch,
      ),
      /GHCR did not offer a bearer token/,
    )

    await assert.rejects(
      registryFetch(
        'https://ghcr.io/v2/x',
        (async () =>
          new Response('', {
            headers: {
              'www-authenticate': 'Bearer realm="https://ghcr.io/token"',
            },
            status: 401,
          })) as typeof fetch,
      ),
      /GHCR returned an invalid authentication challenge/,
    )

    await assert.rejects(
      registryFetch(
        'https://ghcr.io/v2/x',
        (async () =>
          new Response('', {
            headers: {
              'www-authenticate':
                'Bearer realm="https://evil.example/token",scope="repository:vowenpkg/vowen/purl-guard:pull"',
            },
            status: 401,
          })) as typeof fetch,
      ),
      /unexpected authentication realm or scope/,
    )

    await assert.rejects(
      registryFetch(
        'https://ghcr.io/v2/x',
        (async () =>
          new Response('', {
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",scope="repository:other/repo:pull"',
            },
            status: 401,
          })) as typeof fetch,
      ),
      /unexpected authentication realm or scope/,
    )

    let step = 0
    await assert.rejects(
      registryFetch('https://ghcr.io/v2/x', (async () => {
        step += 1
        if (step === 1) {
          return new Response('', {
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",scope="repository:vowenpkg/vowen/purl-guard:pull"',
            },
            status: 401,
          })
        }
        return new Response('', { status: 401 })
      }) as typeof fetch),
      /GHCR token request failed with HTTP 401\. Check that vowenpkg\/vowen\/purl-guard is publicly pullable\./,
    )

    step = 0
    await assert.rejects(
      registryFetch('https://ghcr.io/v2/x', (async () => {
        step += 1
        if (step === 1) {
          return new Response('', {
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:vowenpkg/vowen/purl-guard:pull"',
            },
            status: 401,
          })
        }
        return new Response('', { status: 500 })
      }) as typeof fetch),
      /^Error: GHCR token request failed with HTTP 500\.$/u,
    )

    step = 0
    await assert.rejects(
      registryFetch('https://ghcr.io/v2/x', (async () => {
        step += 1
        if (step === 1) {
          return new Response('', {
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",scope="repository:vowenpkg/vowen/purl-guard:pull"',
            },
            status: 401,
          })
        }
        return new Response(JSON.stringify({}), { status: 200 })
      }) as typeof fetch),
      /GHCR token response did not include a pull token/,
    )

    const seenUrls: string[] = []
    const seenAuthHeaders: Array<string | null> = []
    step = 0
    const withServiceRes = await registryFetch('https://ghcr.io/v2/x', (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      step += 1
      seenUrls.push(String(input))
      seenAuthHeaders.push(
        init?.headers && !(init.headers instanceof Headers)
          ? ((init.headers as Record<string, string>)['authorization'] ?? null)
          : null,
      )
      if (step === 1) {
        return new Response('', {
          headers: {
            'www-authenticate':
              'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:vowenpkg/vowen/purl-guard:pull"',
          },
          status: 401,
        })
      }
      if (step === 2) {
        return new Response(JSON.stringify({ token: 'tok-1' }), {
          status: 200,
        })
      }
      return new Response('authorized', { status: 200 })
    }) as typeof fetch)
    assert.equal(withServiceRes.status, 200)
    assert.ok(seenUrls[1]?.includes('service=ghcr.io'))
    assert.equal(seenAuthHeaders[2], 'Bearer tok-1')

    step = 0
    const accessTokenRes = await registryFetch(
      'https://ghcr.io/v2/x',
      (async () => {
        step += 1
        if (step === 1) {
          return new Response('', {
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",scope="repository:vowenpkg/vowen/purl-guard:pull"',
            },
            status: 401,
          })
        }
        if (step === 2) {
          return new Response(JSON.stringify({ access_token: 'tok-2' }), {
            status: 200,
          })
        }
        return new Response('authorized-access', { status: 200 })
      }) as typeof fetch,
    )
    assert.equal(await accessTokenRes.text(), 'authorized-access')
  })

  it('extractProxyBinary extracts posix/win32 binaries and rejects invalid or missing archives', () => {
    const posixTarGz = createTarGz([
      { content: 'ignore me', name: 'README.md' },
      { content: '#!/bin/sh\necho ok\n', name: 'vowen-purl-guard' },
    ])
    const extractedPosix = extractProxyBinary(posixTarGz)
    assert.equal(
      Buffer.from(extractedPosix).toString('utf8'),
      '#!/bin/sh\necho ok\n',
    )

    const winTarGz = createTarGz([
      { content: 'MZ-exe', name: 'vowen-purl-guard.exe' },
    ])
    assert.equal(
      Buffer.from(extractProxyBinary(winTarGz)).toString('utf8'),
      'MZ-exe',
    )
    assert.equal(
      Buffer.from(
        extractProxyBinary(winTarGz, 'vowen-purl-guard.exe'),
      ).toString('utf8'),
      'MZ-exe',
    )

    const badSizeTarGz = createTarGz([
      { name: 'vowen-purl-guard', sizeOverride: 'notoctal' },
    ])
    assert.throws(() => extractProxyBinary(badSizeTarGz), /invalid entry size/)

    const truncatedTarGz = createTarGz(
      [
        {
          content: 'abc',
          name: 'vowen-purl-guard',
          sizeOverride: '00000010000',
        },
      ],
      { includeZeroBlocks: false },
    )
    assert.throws(
      () => extractProxyBinary(truncatedTarGz),
      /invalid entry size/,
    )

    const missingWithZeroTarGz = createTarGz([
      { content: 'other', name: 'other.txt' },
    ])
    assert.throws(
      () => extractProxyBinary(missingWithZeroTarGz),
      /did not contain its executable/,
    )

    const missingNoZeroTarGz = createTarGz(
      [{ content: 'other', name: 'other.txt' }],
      { includeZeroBlocks: false },
    )
    assert.throws(
      () => extractProxyBinary(missingNoZeroTarGz),
      /did not contain its executable/,
    )
  })

  it('installActionPurlGuardBinary installs from layers or blobs, supports globalThis.fetch, and validates failures', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-install-proxy-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const validPosixArchive = createTarGz([
      { content: 'posix-bin', name: 'vowen-purl-guard' },
    ])
    const validWinArchive = createTarGz([
      { content: 'win-bin', name: 'vowen-purl-guard.exe' },
    ])

    const destPosix = path.join(dir, 'sub', 'vowen-purl-guard')
    await installActionPurlGuardBinary({
      architecture: 'x64',
      destination: destPosix,
      fetch: makeRegistryFetch(validPosixArchive),
      glibc: true,
      platform: 'linux',
    })
    assert.equal(readFileSync(destPosix, 'utf8'), 'posix-bin')

    const destWin = path.join(dir, 'win', 'vowen-purl-guard.exe')
    await installActionPurlGuardBinary({
      architecture: 'x64',
      destination: destWin,
      fetch: makeRegistryFetch(validWinArchive, { useBlobsArray: true }),
      platform: 'win32',
    })
    assert.equal(readFileSync(destWin, 'utf8'), 'win-bin')

    const prevFetch = globalThis.fetch
    globalThis.fetch = makeRegistryFetch(validPosixArchive)
    try {
      const destDefaultFetch = path.join(
        dir,
        'default-fetch',
        'vowen-purl-guard',
      )
      await installActionPurlGuardBinary({
        architecture: 'arm64',
        destination: destDefaultFetch,
        platform: 'darwin',
      })
      assert.equal(readFileSync(destDefaultFetch, 'utf8'), 'posix-bin')
    } finally {
      globalThis.fetch = prevFetch
    }

    await assert.rejects(
      installActionPurlGuardBinary({
        architecture: 'x64',
        destination: destPosix,
        fetch: (async () => new Response('', { status: 404 })) as typeof fetch,
        platform: 'linux',
      }),
      /manifest request failed with HTTP 404/,
    )

    await assert.rejects(
      installActionPurlGuardBinary({
        architecture: 'x64',
        destination: destPosix,
        fetch: (async () =>
          new Response(JSON.stringify({ layers: [] }), {
            status: 200,
          })) as typeof fetch,
        platform: 'linux',
      }),
      /manifest has no supported binary layer/,
    )

    await assert.rejects(
      installActionPurlGuardBinary({
        architecture: 'x64',
        destination: destPosix,
        fetch: (async () =>
          new Response(
            JSON.stringify({
              layers: [
                {
                  digest: 'sha256:abc',
                  mediaType:
                    'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                  size: 6e7,
                },
              ],
            }),
            { status: 200 },
          )) as typeof fetch,
        platform: 'linux',
      }),
      /manifest has no supported binary layer/,
    )

    await assert.rejects(
      installActionPurlGuardBinary({
        architecture: 'x64',
        destination: destPosix,
        fetch: (async (input: RequestInfo | URL) => {
          if (String(input).includes('/manifests/')) {
            return new Response(
              JSON.stringify({
                layers: [
                  {
                    digest: sha256Digest(validPosixArchive),
                    mediaType:
                      'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                    size: validPosixArchive.byteLength,
                  },
                ],
              }),
              { status: 200 },
            )
          }
          return new Response('', { status: 502 })
        }) as typeof fetch,
        platform: 'linux',
      }),
      /binary request failed with HTTP 502/,
    )

    await assert.rejects(
      installActionPurlGuardBinary({
        architecture: 'x64',
        destination: destPosix,
        fetch: (async (input: RequestInfo | URL) => {
          if (String(input).includes('/manifests/')) {
            return new Response(
              JSON.stringify({
                layers: [
                  {
                    digest: 'sha256:0000',
                    mediaType:
                      'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                    size: validPosixArchive.byteLength,
                  },
                ],
              }),
              { status: 200 },
            )
          }
          return new Response(validPosixArchive, { status: 200 })
        }) as typeof fetch,
        platform: 'linux',
      }),
      /failed size or digest validation/,
    )

    const emptyBinArchive = createTarGz([
      { content: Buffer.alloc(0), name: 'vowen-purl-guard' },
    ])
    await assert.rejects(
      installActionPurlGuardBinary({
        architecture: 'x64',
        destination: destPosix,
        fetch: makeRegistryFetch(emptyBinArchive),
        platform: 'linux',
      }),
      /executable was empty/,
    )
  })

  it('isExecutableFile, resolveActionExecutable, and writeActionPurlGuardShims work on POSIX and win32', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-shims-'))
    t.after(() => {
      virtualFiles.clear()
      rmSync(dir, { recursive: true, force: true })
    })

    const pathDir1 = path.join(dir, 'bin1')
    const pathDir2 = path.join(dir, 'bin2')
    const subDir = path.join(dir, 'subdir')
    const shimDirPosix = path.join(dir, 'shims-posix')
    const shimDirWin = path.join(dir, 'shims-win')
    mkdirSync(pathDir1, { recursive: true })
    mkdirSync(pathDir2, { recursive: true })
    mkdirSync(subDir, { recursive: true })

    const nonExecNpm = path.join(pathDir1, 'npm')
    const execNpm = path.join(pathDir2, 'npm')
    const execTool = path.join(pathDir2, 'my-tool')
    writeFileSync(nonExecNpm, '#!/bin/sh\n')
    chmodSync(nonExecNpm, 0o644)
    writeFileSync(execNpm, '#!/bin/sh\n')
    chmodSync(execNpm, 0o755)
    writeFileSync(execTool, '#!/bin/sh\n')
    chmodSync(execTool, 0o755)

    assert.equal(await isExecutableFile(path.join(dir, 'missing')), false)
    assert.equal(await isExecutableFile(subDir), false)
    assert.equal(await isExecutableFile(nonExecNpm, 'linux'), false)
    assert.equal(await isExecutableFile(execNpm, 'linux'), true)
    assert.equal(await isExecutableFile(nonExecNpm, 'win32'), true)
    assert.equal(
      await isExecutableFile(execNpm),
      process.platform === 'win32' || true,
    )

    const resolvedPosix = await resolveActionExecutable({
      command: 'npm',
      pathValue: `${path.join(dir, 'missing')}${path.delimiter}${pathDir1}${path.delimiter}${pathDir2}`,
      platform: 'linux',
    })
    assert.equal(resolvedPosix, execNpm)
    assert.equal(
      await resolveActionExecutable({
        command: 'absent-tool',
        pathValue: `${pathDir1}${path.delimiter}${pathDir2}`,
        platform: 'linux',
      }),
      '',
    )

    const winCmdPath = 'C:\\win-bin\\npm.CMD'
    virtualFiles.add(winCmdPath)
    const resolvedWinDefaultExt = await resolveActionExecutable({
      command: 'npm',
      pathValue: ';C:\\win-bin;',
      platform: 'win32',
    })
    assert.equal(resolvedWinDefaultExt, winCmdPath)

    const resolvedWinCustomExt = await resolveActionExecutable({
      command: 'npm',
      pathExt: '.CMD;.EXE;',
      pathValue: 'C:\\win-bin',
      platform: 'win32',
    })
    assert.equal(resolvedWinCustomExt, winCmdPath)

    const posixWritten = await writeActionPurlGuardShims({
      binDir: shimDirPosix,
      commands: ['npm', 'missing-cmd', 'my-tool'],
      pathValue: pathDir2,
      platform: 'linux',
      proxy: "/opt/it's/vowen-purl-guard",
    })
    assert.deepEqual(posixWritten, [
      path.join(shimDirPosix, 'npm'),
      path.join(shimDirPosix, 'my-tool'),
    ])
    const npmShim = readFileSync(path.join(shimDirPosix, 'npm'), 'utf8')
    assert.match(npmShim, /^#!\/bin\/bash\n/u)
    assert.match(npmShim, /VOWEN_PURL_GUARD_ACTIVE_NPM/u)
    assert.match(npmShim, /'\/opt\/it'\\''s\/vowen-purl-guard'/u)
    const myToolShim = readFileSync(path.join(shimDirPosix, 'my-tool'), 'utf8')
    assert.match(myToolShim, /VOWEN_PURL_GUARD_ACTIVE_MY_TOOL/u)

    const defaultCmdsWritten = await writeActionPurlGuardShims({
      binDir: path.join(dir, 'shims-default'),
      pathValue: pathDir2,
      platform: 'linux',
      proxy: '/opt/vowen-purl-guard',
    })
    assert.deepEqual(defaultCmdsWritten, [
      path.join(dir, 'shims-default', 'npm'),
    ])

    const winWritten = await writeActionPurlGuardShims({
      binDir: shimDirWin,
      commands: ['npm', 'missing-cmd'],
      pathValue: 'C:\\win-bin',
      platform: 'win32',
      proxy: 'C:\\proxy\\vowen-purl-guard.exe',
    })
    assert.deepEqual(winWritten, [path.join(shimDirWin, 'npm.cmd')])
    const winShim = readFileSync(path.join(shimDirWin, 'npm.cmd'), 'utf8')
    assert.match(winShim, /^@echo off\r\n/u)
    assert.match(winShim, /VOWEN_PURL_GUARD_ACTIVE_NPM/u)
    assert.match(winShim, /exit \/b %errorlevel%\n$/u)
  })

  it('setupActionPurlGuard validates env, installs binary/shims on posix & win32, and handles race disappearance', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-setup-proxy-'))
    t.after(() => {
      virtualFiles.clear()
      rmSync(dir, { recursive: true, force: true })
    })

    const binDir = path.join(dir, 'bin')
    const tempRoot = path.join(dir, 'runner-temp')
    const githubPath = path.join(dir, 'github-path.txt')
    const githubEnv = path.join(dir, 'github-env.txt')
    mkdirSync(binDir, { recursive: true })
    mkdirSync(tempRoot, { recursive: true })
    writeFileSync(githubPath, '')
    writeFileSync(githubEnv, '')

    const npmPath = path.join(binDir, 'npm')
    writeFileSync(npmPath, '#!/bin/sh\n')
    chmodSync(npmPath, 0o755)

    await withSavedEnv(
      {
        GITHUB_ENV: undefined,
        GITHUB_PATH: undefined,
        PATH: '',
        RUNNER_TEMP: undefined,
      },
      async () => {
        await assert.rejects(setupActionPurlGuard(), /GITHUB_PATH is required/)
        await assert.rejects(
          setupActionPurlGuard({ githubPath }),
          /GITHUB_ENV is required/,
        )
        await assert.rejects(
          setupActionPurlGuard({ githubEnv, githubPath }),
          /No supported package manager was found on PATH/,
        )
      },
    )

    const posixArchive = createTarGz([
      { content: 'posix-proxy-bin', name: 'vowen-purl-guard' },
    ])
    const writtenPosix = await setupActionPurlGuard({
      architecture: 'x64',
      fetch: makeRegistryFetch(posixArchive),
      githubEnv,
      githubPath,
      glibc: true,
      pathValue: binDir,
      platform: 'linux',
      runnerTemp: tempRoot,
    })
    assert.deepEqual(writtenPosix, [
      path.join(actionShimDirectory(tempRoot), 'npm'),
    ])
    assert.ok(
      readFileSync(githubPath, 'utf8').includes(actionShimDirectory(tempRoot)),
    )
    assert.ok(
      readFileSync(githubEnv, 'utf8').includes(
        `VPG_SHIM_DIR=${actionShimDirectory(tempRoot)}`,
      ),
    )

    const winTempRoot = path.join(dir, 'win-temp')
    const winArchive = createTarGz([
      { content: 'win-proxy-bin', name: 'vowen-purl-guard.exe' },
    ])
    virtualFiles.add('C:\\win-bin\\npm.CMD')
    const writtenWin = await setupActionPurlGuard({
      architecture: 'x64',
      fetch: makeRegistryFetch(winArchive),
      githubEnv,
      githubPath,
      pathValue: 'C:\\win-bin',
      platform: 'win32',
      runnerTemp: winTempRoot,
    })
    assert.deepEqual(writtenWin, [
      path.join(actionShimDirectory(winTempRoot), 'npm.cmd'),
    ])

    const raceDir = path.join(dir, 'race-bin')
    mkdirSync(raceDir, { recursive: true })
    const raceNpm = path.join(raceDir, 'npm')
    writeFileSync(raceNpm, '#!/bin/sh\n')
    chmodSync(raceNpm, 0o755)
    const baseFetch = makeRegistryFetch(posixArchive)
    await assert.rejects(
      setupActionPurlGuard({
        architecture: 'x64',
        commands: ['npm'],
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).includes('/manifests/')) {
            unlinkSync(raceNpm)
          }
          return baseFetch(input, init)
        }) as typeof fetch,
        githubEnv,
        githubPath,
        glibc: true,
        pathValue: raceDir,
        platform: 'linux',
        runnerTemp: path.join(dir, 'race-temp'),
      }),
      /No supported package manager was found on PATH/,
    )

    t.after(() =>
      rmSync(actionShimDirectory(os.tmpdir()), {
        force: true,
        recursive: true,
      }),
    )
    await withSavedEnv(
      {
        GITHUB_ENV: githubEnv,
        GITHUB_PATH: githubPath,
        PATH: binDir,
        RUNNER_TEMP: undefined,
      },
      async () => {
        const tmpShimResult = await setupActionPurlGuard({
          proxyBinary: '/custom/proxy',
        })
        assert.deepEqual(tmpShimResult, [
          path.join(actionShimDirectory(os.tmpdir()), 'npm'),
        ])
      },
    )
  })

  it('CLI entrypoint succeeds when invoked directly and reports Error and non-Error failures', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-proxy-entry-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const errMissingEnv = await runEntrypointWorker(TARGET_PATH, {
      GITHUB_ENV: undefined,
      GITHUB_PATH: undefined,
    })
    assert.equal(errMissingEnv.exitCode, 1)
    assert.match(
      errMissingEnv.errors[0] ?? '',
      /Vowen PURL Guard setup failed: GITHUB_PATH is required/,
    )

    const binDir = path.join(dir, 'bin')
    const tempRoot = path.join(dir, 'runner-temp')
    const githubPath = path.join(dir, 'github-path.txt')
    const githubEnv = path.join(dir, 'github-env.txt')
    mkdirSync(binDir, { recursive: true })
    mkdirSync(tempRoot, { recursive: true })
    writeFileSync(githubPath, '')
    writeFileSync(githubEnv, '')
    const npmPath = path.join(binDir, 'npm')
    writeFileSync(npmPath, '#!/bin/sh\n')
    chmodSync(npmPath, 0o755)

    const nonErrorRes = await runEntrypointWorker(
      TARGET_PATH,
      {
        GITHUB_ENV: githubEnv,
        GITHUB_PATH: githubPath,
        PATH: binDir,
        RUNNER_TEMP: tempRoot,
      },
      `globalThis.fetch = async () => { throw 'string-boom' }`,
    )
    assert.equal(nonErrorRes.exitCode, 1)
    assert.equal(
      nonErrorRes.errors[0],
      'Vowen PURL Guard setup failed: string-boom',
    )

    const archive = createTarGz([
      { content: 'entry-proxy-bin', name: 'vowen-purl-guard' },
    ])
    const digest = sha256Digest(archive)
    const archiveArray = [...archive]
    const successRes = await runEntrypointWorker(
      TARGET_PATH,
      {
        GITHUB_ENV: githubEnv,
        GITHUB_PATH: githubPath,
        PATH: binDir,
        RUNNER_TEMP: tempRoot,
      },
      `
      const archiveBytes = new Uint8Array(${JSON.stringify(archiveArray)})
      const manifest = {
        layers: [{
          digest: ${JSON.stringify(digest)},
          mediaType: 'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
          size: archiveBytes.byteLength,
        }],
      }
      globalThis.fetch = async url => {
        if (String(url).includes('/manifests/')) {
          return new Response(JSON.stringify(manifest), { status: 200 })
        }
        return new Response(archiveBytes, { status: 200 })
      }
      `,
    )
    assert.equal(successRes.exitCode, undefined)
    assert.deepEqual(successRes.errors, [])
    assert.ok(
      readFileSync(githubPath, 'utf8').includes(actionShimDirectory(tempRoot)),
    )
    assert.ok(
      readFileSync(githubEnv, 'utf8').includes(
        `VPG_SHIM_DIR=${actionShimDirectory(tempRoot)}`,
      ),
    )
  })
})
