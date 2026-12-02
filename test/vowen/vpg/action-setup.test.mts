import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

import {
  actionShimDirectory,
  extractProxyBinary,
  installActionPurlGuardBinary,
  isExecutableFile,
  purlGuardPlatformKey,
  registryFetch,
  resolveActionExecutable,
  setupActionPurlGuard,
  writeActionPurlGuardShims,
} from '../../../packages/vowen-purl-guard/action-setup.mts'

const execFileAsync = promisify(execFile)
const ACTION_SETUP_PATH = path.resolve(
  import.meta.dirname,
  '../../../packages/vowen-purl-guard/action-setup.mts',
)

function tarHeaderAndPayload(filename: string, body: Buffer): Buffer {
  const header = Buffer.alloc(512)
  header.write(filename, 0, 100, 'utf8')
  header.write('0000755\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(
    body.length.toString(8).padStart(11, '0') + '\0',
    124,
    12,
    'ascii',
  )
  header.write('00000000000\0', 136, 12, 'ascii')
  const payload = Buffer.alloc(Math.ceil(body.length / 512) * 512)
  body.copy(payload)
  return Buffer.concat([header, payload])
}

function tarArchive(filename: string, body: Buffer): Buffer {
  return gzipSync(
    Buffer.concat([tarHeaderAndPayload(filename, body), Buffer.alloc(1024)]),
  )
}

test('actionShimDirectory creates a stable runner temp path', () => {
  assert.equal(
    actionShimDirectory('/tmp/runner'),
    path.join('/tmp/runner', 'vowen-purl-guard-bin'),
  )
})

test('platform key covers the published binary variants', () => {
  assert.deepEqual(
    [
      purlGuardPlatformKey('darwin', 'arm64'),
      purlGuardPlatformKey('darwin', 'x64'),
      purlGuardPlatformKey('linux', 'arm64', true),
      purlGuardPlatformKey('linux', 'arm64', false),
      purlGuardPlatformKey('linux', 'x64', true),
      purlGuardPlatformKey('linux', 'x64', false),
      purlGuardPlatformKey('win32', 'arm64'),
      purlGuardPlatformKey('win32', 'x64'),
    ],
    [
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-arm64-musl',
      'linux-x64',
      'linux-x64-musl',
      'win32-arm64',
      'win32-x64',
    ],
  )
  assert.throws(() => purlGuardPlatformKey('aix', 'x64'), /Unsupported/u)
})

test('binary archive extraction selects only the named VPG executable', () => {
  const executable = Buffer.from('vpg-bin')
  assert.deepEqual(
    extractProxyBinary(tarArchive('vowen-purl-guard', executable)),
    executable,
  )
  assert.throws(
    () => extractProxyBinary(tarArchive('../vowen-purl-guard', executable)),
    /did not contain/u,
  )
})

test('GHCR binary installer validates and writes a platform artifact', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-ghcr-binary-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const archive = tarArchive('vowen-purl-guard', Buffer.from('binary'))
  const digest = createHash('sha256').update(archive).digest('hex')
  const urls: string[] = []
  const fetch = async (input: string | URL | Request) => {
    const url = String(input)
    urls.push(url)
    return url.includes('/manifests/')
      ? new Response(
          JSON.stringify({
            layers: [
              {
                digest: `sha256:${digest}`,
                mediaType: 'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                size: archive.length,
              },
            ],
          }),
          { status: 200 },
        )
      : new Response(archive, { status: 200 })
  }
  const destination = path.join(directory, 'bin', 'vowen-purl-guard')
  assert.equal(
    await installActionPurlGuardBinary({
      destination,
      platform: 'linux',
      architecture: 'x64',
      glibc: true,
      fetch,
    }),
    destination,
  )
  assert.deepEqual(await readFile(destination), Buffer.from('binary'))
  assert.equal(
    urls[0],
    'https://ghcr.io/v2/vowenpkg/vowen/purl-guard/manifests/latest-linux-x64',
  )
})

test('GHCR installer explains anonymous access requirements for private packages', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-ghcr-private-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let requests = 0
  const fetch = async () => {
    requests += 1
    if (requests === 1) {
      return new Response('', {
        status: 401,
        headers: {
          'www-authenticate':
            'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:vowenpkg/vowen/purl-guard:pull"',
        },
      })
    }
    return new Response('', { status: 401 })
  }
  await assert.rejects(
    installActionPurlGuardBinary({
      destination: path.join(directory, 'vowen-purl-guard'),
      platform: 'linux',
      architecture: 'x64',
      fetch,
    }),
    /publicly pullable/u,
  )
})

test('isExecutableFile checks regular files and executable mode', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-action-shim-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const executable = path.join(directory, 'pnpm')
  const textFile = path.join(directory, 'README')
  await writeFile(executable, '#!/bin/sh\n', { mode: 0o700 })
  await writeFile(textFile, 'not executable\n', { mode: 0o600 })
  assert.equal(await isExecutableFile(executable, 'linux'), true)
  assert.equal(await isExecutableFile(textFile, 'linux'), false)
  assert.equal(await isExecutableFile(textFile, 'win32'), true)
  assert.equal(
    await isExecutableFile(path.join(directory, 'missing'), 'linux'),
    false,
  )
})

test('resolveActionExecutable searches PATH directories in order', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-action-path-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const first = path.join(directory, 'first')
  const second = path.join(directory, 'second')
  const command = path.join(second, 'cargo')
  await Promise.all([mkdir(first), mkdir(second)])
  await writeFile(command, '#!/bin/sh\n', { mode: 0o700 })
  assert.equal(
    await resolveActionExecutable({
      command: 'cargo',
      pathValue: [first, second].join(path.delimiter),
      platform: 'linux',
    }),
    command,
  )
  assert.equal(
    await resolveActionExecutable({
      command: 'missing',
      pathValue: [first, second].join(path.delimiter),
      platform: 'linux',
    }),
    '',
  )
})

test('writeActionPurlGuardShims wraps only installed ecosystem commands', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-action-write-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const commandDir = path.join(directory, 'tools')
  const binDir = path.join(directory, 'bin')
  await mkdir(commandDir)
  const pnpm = path.join(commandDir, 'pnpm')
  await writeFile(pnpm, '#!/bin/sh\n', { mode: 0o700 })
  const written = await writeActionPurlGuardShims({
    binDir,
    proxy: '/runner/vowen-purl-guard',
    pathValue: commandDir,
    platform: 'linux',
    commands: ['pnpm', 'cargo'],
  })
  assert.deepEqual(written, [path.join(binDir, 'pnpm')])
  const shim = await readFile(written[0]!, 'utf8')
  assert.match(shim, /vowen-purl-guard/u)
  assert.match(shim, /\/tools\/pnpm/u)
  assert.match(shim, /VOWEN_PURL_GUARD_ACTIVE_PNPM/u)
})

test('setupActionPurlGuard writes the discovered shim directory to GITHUB_PATH', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-action-setup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const runnerTemp = path.join(directory, 'runner')
  const commandDir = path.join(directory, 'tools')
  const githubPath = path.join(directory, 'github-path')
  const githubEnv = path.join(directory, 'github-env')
  await mkdir(commandDir)
  await writeFile(path.join(commandDir, 'npm'), '#!/bin/sh\n', { mode: 0o700 })
  const written = await setupActionPurlGuard({
    runnerTemp,
    githubPath,
    githubEnv,
    pathValue: commandDir,
    platform: 'linux',
    proxyBinary: '/runner/vowen-purl-guard',
    commands: ['npm'],
  })
  assert.deepEqual(written, [path.join(actionShimDirectory(runnerTemp), 'npm')])
  assert.equal(
    await readFile(githubPath, 'utf8'),
    `${actionShimDirectory(runnerTemp)}\n`,
  )
  assert.equal(
    await readFile(githubEnv, 'utf8'),
    `VPG_SHIM_DIR=${actionShimDirectory(runnerTemp)}\n`,
  )
})

test('setupActionPurlGuard requires GitHub path and installed package managers', async t => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'vowen-action-errors-'),
  )
  t.after(() => rm(directory, { recursive: true, force: true }))
  await assert.rejects(
    setupActionPurlGuard({
      runnerTemp: directory,
      githubPath: '',
    }),
    /GITHUB_PATH is required/u,
  )
  await assert.rejects(
    setupActionPurlGuard({
      runnerTemp: directory,
      githubPath: path.join(directory, 'github-path'),
      githubEnv: '',
    }),
    /GITHUB_ENV is required/u,
  )
  await assert.rejects(
    setupActionPurlGuard({
      runnerTemp: directory,
      githubPath: path.join(directory, 'github-path'),
      githubEnv: path.join(directory, 'github-env'),
      pathValue: '',
      commands: ['npm'],
    }),
    /No supported package manager/u,
  )
})

test('registryFetch exchanges bearer tokens and validates GHCR challenges', async () => {
  const seenHeaders: Array<Record<string, string>> = []
  let stage = 0
  const okResponse = await registryFetch(
    'https://ghcr.io/v2/test',
    async (_input, init) => {
      stage += 1
      seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()))
      if (stage === 1) {
        return new Response('', {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer realm="https://ghcr.io/token",scope="repository:vowenpkg/vowen/purl-guard:pull"',
          },
        })
      }
      if (stage === 2) {
        return new Response(JSON.stringify({ access_token: 'pull-secret' }), {
          status: 200,
        })
      }
      return new Response('ok', { status: 200 })
    },
  )
  assert.equal(okResponse.status, 200)
  assert.equal(seenHeaders[2]?.authorization, 'Bearer pull-secret')

  await assert.rejects(
    registryFetch(
      'https://ghcr.io/v2/test',
      async () => new Response('', { status: 401 }),
    ),
    /did not offer a bearer token/u,
  )
  await assert.rejects(
    registryFetch(
      'https://ghcr.io/v2/test',
      async () =>
        new Response('', {
          status: 401,
          headers: {
            'www-authenticate': 'Bearer realm="https://ghcr.io/token"',
          },
        }),
    ),
    /invalid authentication challenge/u,
  )
  await assert.rejects(
    registryFetch(
      'https://ghcr.io/v2/test',
      async () =>
        new Response('', {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer realm="https://evil.example/token",scope="repository:vowenpkg/vowen/purl-guard:pull"',
          },
        }),
    ),
    /unexpected authentication realm/u,
  )

  let scopeStep = 0
  await assert.rejects(
    registryFetch('https://ghcr.io/v2/test', async () => {
      scopeStep += 1
      return scopeStep === 1
        ? new Response('', {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",scope="repository:other/repo:pull"',
            },
          })
        : new Response('', { status: 200 })
    }),
    /unexpected authentication realm or scope/u,
  )

  let tokenFieldStage = 0
  const tokenFieldResp = await registryFetch(
    'https://ghcr.io/v2/test',
    async () => {
      tokenFieldStage += 1
      if (tokenFieldStage === 1) {
        return new Response('', {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:vowenpkg/vowen/purl-guard:pull"',
          },
        })
      }
      if (tokenFieldStage === 2) {
        return new Response(JSON.stringify({ token: 'direct-token' }), {
          status: 200,
        })
      }
      return new Response('ok', { status: 200 })
    },
  )
  assert.equal(tokenFieldResp.status, 200)

  let serverErrStep = 0
  await assert.rejects(
    registryFetch('https://ghcr.io/v2/test', async () => {
      serverErrStep += 1
      return serverErrStep === 1
        ? new Response('', {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:vowenpkg/vowen/purl-guard:pull"',
            },
          })
        : new Response('', { status: 500 })
    }),
    /HTTP 500\.$/u,
  )

  let emptyTokenStep = 0
  await assert.rejects(
    registryFetch('https://ghcr.io/v2/test', async () => {
      emptyTokenStep += 1
      return emptyTokenStep === 1
        ? new Response('', {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer realm="https://ghcr.io/token",scope="repository:vowenpkg/vowen/purl-guard:pull"',
            },
          })
        : new Response(JSON.stringify({}), { status: 200 })
    }),
    /did not include a pull token/u,
  )
})

test('extractProxyBinary, platform keys, and GHCR installer cover error and Windows branches', async t => {
  assert.throws(() => purlGuardPlatformKey('linux', 'ia32'), /Unsupported/u)

  const executable = Buffer.from('vpg-bin')
  const multiEntryArchive = gzipSync(
    Buffer.concat([
      tarHeaderAndPayload('README.md', Buffer.from('readme')),
      tarHeaderAndPayload('vowen-purl-guard.exe', executable),
      Buffer.alloc(1024),
    ]),
  )
  assert.deepEqual(extractProxyBinary(multiEntryArchive), executable)

  const truncated = gzipSync(tarHeaderAndPayload('other', Buffer.from('x')))
  assert.throws(() => extractProxyBinary(truncated), /did not contain/u)

  const badSizeHeader = Buffer.alloc(512)
  badSizeHeader.write('vowen-purl-guard', 0, 100, 'utf8')
  badSizeHeader.write('00000001000\0', 124, 12, 'ascii')
  assert.throws(
    () => extractProxyBinary(gzipSync(badSizeHeader)),
    /invalid entry size/u,
  )

  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-ghcr-edges-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const dest = path.join(directory, 'vowen-purl-guard.exe')

  await assert.rejects(
    installActionPurlGuardBinary({
      destination: dest,
      platform: 'win32',
      architecture: 'x64',
      fetch: async () => new Response('', { status: 404 }),
    }),
    /manifest request failed with HTTP 404/u,
  )

  await assert.rejects(
    installActionPurlGuardBinary({
      destination: dest,
      platform: 'win32',
      architecture: 'x64',
      fetch: async () =>
        new Response(JSON.stringify({ layers: [] }), { status: 200 }),
    }),
    /no supported binary layer/u,
  )

  const emptyArchive = tarArchive('vowen-purl-guard.exe', Buffer.alloc(0))
  const emptyDigest = createHash('sha256').update(emptyArchive).digest('hex')
  await assert.rejects(
    installActionPurlGuardBinary({
      destination: dest,
      platform: 'win32',
      architecture: 'x64',
      fetch: async input =>
        String(input).includes('/manifests/')
          ? new Response(
              JSON.stringify({
                blobs: [
                  {
                    digest: `sha256:${emptyDigest}`,
                    mediaType:
                      'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                    size: emptyArchive.length,
                  },
                ],
              }),
              { status: 200 },
            )
          : new Response(emptyArchive, { status: 200 }),
    }),
    /executable was empty/u,
  )

  const winArchive = tarArchive('vowen-purl-guard.exe', Buffer.from('win-exe'))
  const winDigest = createHash('sha256').update(winArchive).digest('hex')
  await assert.rejects(
    installActionPurlGuardBinary({
      destination: dest,
      platform: 'win32',
      architecture: 'x64',
      fetch: async input =>
        String(input).includes('/manifests/')
          ? new Response(
              JSON.stringify({
                blobs: [
                  {
                    digest: `sha256:${winDigest}`,
                    mediaType:
                      'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                    size: winArchive.length,
                  },
                ],
              }),
              { status: 200 },
            )
          : new Response('', { status: 502 }),
    }),
    /binary request failed with HTTP 502/u,
  )

  await assert.rejects(
    installActionPurlGuardBinary({
      destination: dest,
      platform: 'win32',
      architecture: 'x64',
      fetch: async input =>
        String(input).includes('/manifests/')
          ? new Response(
              JSON.stringify({
                blobs: [
                  {
                    digest: `sha256:${winDigest}`,
                    mediaType:
                      'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                    size: winArchive.length,
                  },
                ],
              }),
              { status: 200 },
            )
          : new Response(Buffer.from('corrupt'), { status: 200 }),
    }),
    /failed size or digest validation/u,
  )

  await installActionPurlGuardBinary({
    destination: dest,
    platform: 'win32',
    architecture: 'x64',
    fetch: async input =>
      String(input).includes('/manifests/')
        ? new Response(
            JSON.stringify({
              blobs: [
                {
                  digest: `sha256:${winDigest}`,
                  mediaType:
                    'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                  size: winArchive.length,
                },
              ],
            }),
            { status: 200 },
          )
        : new Response(winArchive, { status: 200 }),
  })
  assert.deepEqual(await readFile(dest), Buffer.from('win-exe'))
})

test('Windows shim resolution, default commands, and full setupActionPurlGuard download flow', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-action-win-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  assert.equal(await isExecutableFile(directory, 'linux'), false)

  const toolsDir = path.join(directory, 'tools')
  const winBinDir = path.join(directory, 'win-bin')
  await mkdir(toolsDir)
  const npmCmd = path.join(toolsDir, 'npm.CMD')
  await writeFile(npmCmd, '@echo off\r\n')

  const originalCwd = process.cwd()
  process.chdir(toolsDir)
  try {
    assert.equal(
      await resolveActionExecutable({
        command: 'npm',
        pathValue: '.',
        platform: 'win32',
      }),
      'npm.CMD',
    )

    const winWritten = await writeActionPurlGuardShims({
      binDir: winBinDir,
      pathValue: '.',
      proxy: 'C:\\runner\\vowen-purl-guard.exe',
      platform: 'win32',
      pathExt: '.CMD',
    })
    assert.deepEqual(winWritten, [path.join(winBinDir, 'npm.cmd')])
    const winShim = await readFile(winWritten[0]!, 'utf8')
    assert.match(winShim, /\r\n/u)
  } finally {
    process.chdir(originalCwd)
  }

  const runnerTemp = path.join(directory, 'runner')
  const posixTools = path.join(directory, 'posix-tools')
  const githubPath = path.join(directory, 'github-path')
  const githubEnv = path.join(directory, 'github-env')
  await mkdir(posixTools)
  await writeFile(path.join(posixTools, 'npm'), '#!/bin/sh\n', { mode: 0o700 })
  const archive = tarArchive('vowen-purl-guard', Buffer.from('downloaded-bin'))
  const digest = createHash('sha256').update(archive).digest('hex')
  const setupWritten = await setupActionPurlGuard({
    runnerTemp,
    githubPath,
    githubEnv,
    pathValue: posixTools,
    platform: 'linux',
    architecture: 'arm64',
    glibc: false,
    fetch: async input =>
      String(input).includes('/manifests/')
        ? new Response(
            JSON.stringify({
              layers: [
                {
                  digest: `sha256:${digest}`,
                  mediaType:
                    'application/vnd.vowen.purl-guard.binary.v1+tar.gz',
                  size: archive.length,
                },
              ],
            }),
            { status: 200 },
          )
        : new Response(archive, { status: 200 }),
  })
  assert.deepEqual(setupWritten, [
    path.join(actionShimDirectory(runnerTemp), 'npm'),
  ])
  assert.deepEqual(
    await readFile(
      path.join(actionShimDirectory(runnerTemp), 'bin', 'vowen-purl-guard'),
    ),
    Buffer.from('downloaded-bin'),
  )
})

test('CLI entrypoint handles both failure and success exit paths', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vowen-action-cli-'))
  t.after(() => rm(directory, { recursive: true, force: true }))

  await assert.rejects(
    execFileAsync(process.execPath, [ACTION_SETUP_PATH], {
      env: { ...process.env, GITHUB_PATH: '', GITHUB_ENV: '' },
    }),
    error => {
      const err = error as { code?: number; stderr?: string }
      assert.equal(err.code, 1)
      assert.match(
        err.stderr ?? '',
        /Vowen PURL Guard setup failed: GITHUB_PATH is required/u,
      )
      return true
    },
  )

  const runnerTemp = path.join(directory, 'runner')
  const toolsDir = path.join(directory, 'tools')
  const githubPath = path.join(directory, 'github-path')
  const githubEnv = path.join(directory, 'github-env')
  const preload = path.join(directory, 'mock-fetch.mjs')
  await mkdir(toolsDir)
  await writeFile(path.join(toolsDir, 'npm'), '#!/bin/sh\n', { mode: 0o700 })
  const archive = tarArchive(
    process.platform === 'win32' ? 'vowen-purl-guard.exe' : 'vowen-purl-guard',
    Buffer.from('cli-bin'),
  )
  const digest = createHash('sha256').update(archive).digest('hex')
  await writeFile(
    preload,
    [
      `const archive = Buffer.from(${JSON.stringify(archive.toString('base64'))}, 'base64')`,
      `const manifest = JSON.stringify({ layers: [{ digest: 'sha256:${digest}', mediaType: 'application/vnd.vowen.purl-guard.binary.v1+tar.gz', size: archive.length }] })`,
      'globalThis.fetch = async input => String(input).includes("/manifests/") ? new Response(manifest, { status: 200 }) : new Response(archive, { status: 200 })',
    ].join('\n'),
  )

  await execFileAsync(
    process.execPath,
    ['--import', preload, ACTION_SETUP_PATH],
    {
      env: {
        ...process.env,
        RUNNER_TEMP: runnerTemp,
        GITHUB_PATH: githubPath,
        GITHUB_ENV: githubEnv,
        PATH: toolsDir,
      },
    },
  )
  assert.equal(
    await readFile(githubPath, 'utf8'),
    `${actionShimDirectory(runnerTemp)}\n`,
  )
  assert.equal(
    await readFile(githubEnv, 'utf8'),
    `VPG_SHIM_DIR=${actionShimDirectory(runnerTemp)}\n`,
  )
})
