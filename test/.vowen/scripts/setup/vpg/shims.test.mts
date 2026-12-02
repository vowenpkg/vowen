import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import test from 'node:test'

import {
  PURL_GUARD_SHIM_COMMANDS,
  argumentValue,
  purlGuardBinaryPath,
  purlGuardSentinel,
  installPurlGuardRuntime,
  posixPurlGuardShimLines,
  setupPurlGuardShims,
  windowsPurlGuardShimLines,
  writePurlGuardShims,
} from '../../../../../.vowen/scripts/setup/vpg/shims.mts'

function tarArchive(filename: string, body: Buffer): Buffer {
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
  return gzipSync(Buffer.concat([header, payload, Buffer.alloc(1024)]))
}

function proxyAssetFetch(body: Buffer) {
  const archive = tarArchive('vowen-purl-guard', body)
  const digest = createHash('sha256').update(archive).digest('hex')
  const urls: string[] = []
  const fetch: typeof globalThis.fetch = async input => {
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
  return { fetch, urls }
}

test('runtime paths point to the native binary and command list covers shipped PURL families', () => {
  assert.equal(
    purlGuardBinaryPath('/runtime', false),
    '/runtime/bin/vowen-purl-guard',
  )
  assert.deepEqual(PURL_GUARD_SHIM_COMMANDS, [
    'npm',
    'pnpm',
    'yarn',
    'zpm',
    'vlt',
    'aube',
    'mise',
    'pip',
    'pip3',
    'uv',
    'cargo',
    'go',
    'mvn',
    'gradle',
    'gem',
    'bundle',
    'bundler',
    'nuget',
    'dotnet',
  ])
})

test('shell shim generators preserve paths and recursion guards', () => {
  assert.equal(purlGuardSentinel('pip-3'), 'VOWEN_PURL_GUARD_ACTIVE_PIP_3')
  const posix = posixPurlGuardShimLines(
    'pnpm',
    "/tmp/a'b/pnpm",
    '/runtime/bin/vowen-purl-guard',
  ).join('\n')
  assert.match(posix, /VOWEN_PURL_GUARD_ACTIVE_PNPM/u)
  assert.match(posix, /a'\\''b/u)
  assert.match(posix, /vowen-purl-guard/u)
  const windows = windowsPurlGuardShimLines(
    'cargo',
    'C:\\Tools\\cargo.exe',
    'C:\\runtime\\bin\\vowen-purl-guard.exe',
  ).join('\n')
  assert.match(windows, /VOWEN_PURL_GUARD_ACTIVE_CARGO/u)
  assert.match(windows, /C:\\Tools\\cargo\.exe/u)
})

test('runtime installer downloads the latest matching GHCR platform asset', async t => {
  const root = await mkdtemp(
    path.join(os.tmpdir(), 'vowen-purl-guard-runtime-'),
  )
  t.after(() => rm(root, { force: true, recursive: true }))
  const runtime = path.join(root, 'runtime')
  const asset = proxyAssetFetch(Buffer.from('current-linux-x64'))
  assert.equal(
    await installPurlGuardRuntime({
      runtimeRoot: runtime,
      platform: 'linux',
      architecture: 'x64',
      glibc: true,
      windows: false,
      fetch: asset.fetch,
    }),
    purlGuardBinaryPath(runtime, false),
  )
  assert.equal(
    await readFile(purlGuardBinaryPath(runtime, false), 'utf8'),
    'current-linux-x64',
  )
  assert.equal(
    (await stat(purlGuardBinaryPath(runtime, false))).mode & 0o777,
    0o700,
  )
  assert.equal(
    asset.urls[0],
    'https://ghcr.io/v2/vowenpkg/vowen/purl-guard/manifests/latest-linux-x64',
  )
})

test('shim writer creates executable POSIX wrappers and Windows batch wrappers', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vowen-purl-guard-shims-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const posixBin = path.join(root, 'posix-bin')
  const runtime = path.join(root, 'runtime')
  const written = await writePurlGuardShims({
    binDir: posixBin,
    runtimeRoot: runtime,
    commands: ['npm', 'pip'],
    resolve: command => `/tools/${command}`,
    windows: false,
  })
  assert.equal(written.length, 2)
  assert.match(
    await readFile(path.join(posixBin, 'npm'), 'utf8'),
    /\/tools\/npm/u,
  )
  assert.equal((await stat(path.join(posixBin, 'pip'))).mode & 0o111, 0o111)

  const winBin = path.join(root, 'win-bin')
  await writePurlGuardShims({
    binDir: winBin,
    runtimeRoot: runtime,
    commands: ['nuget'],
    resolve: () => 'C:\\Tools\\nuget.exe',
    windows: true,
  })
  assert.match(
    await readFile(path.join(winBin, 'nuget.cmd'), 'utf8'),
    /nuget\.exe/u,
  )
})

test('setup installs runtime and shims from the selected repo root', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vowen-purl-guard-setup-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const runtime = path.join(root, 'runtime')
  const binDir = path.join(root, 'bin')
  const asset = proxyAssetFetch(Buffer.from('fixture'))
  const result = await setupPurlGuardShims({
    runtimeRoot: runtime,
    binDir,
    resolve: command => `/bin/${command}`,
    windows: false,
    fetch: asset.fetch,
  })
  assert.equal(result.length, PURL_GUARD_SHIM_COMMANDS.length)
  assert.ok(result.includes(path.join(binDir, 'pnpm')))
  assert.match(
    await readFile(path.join(binDir, 'pnpm'), 'utf8'),
    /vowen-purl-guard/u,
  )
})

test('generated package-manager shim starts the Vowen PURL Guard around its child', async t => {
  if (process.platform === 'win32') {
    t.skip('POSIX process shim integration runs on POSIX hosts')
    return
  }
  const root = await mkdtemp(
    path.join(os.tmpdir(), 'vowen-purl-guard-shim-run-'),
  )
  t.after(() => rm(root, { force: true, recursive: true }))
  const runtime = path.join(root, 'runtime')
  const binDir = path.join(root, 'bin')
  const home = path.join(root, 'home')
  const marker = path.join(root, 'launched')
  const asset = proxyAssetFetch(Buffer.from('#!/bin/sh\nshift\nexec "$@"\n'))
  const result = await setupPurlGuardShims({
    runtimeRoot: runtime,
    binDir,
    commands: ['touch'],
    resolve: () => '/usr/bin/touch',
    windows: false,
    fetch: asset.fetch,
  })
  assert.equal(result.length, 1)
  const child = spawnSync(
    '/bin/bash',
    ['-x', path.join(binDir, 'touch'), marker],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: home },
    },
  )
  assert.equal(
    child.status,
    0,
    JSON.stringify({ stderr: child.stderr, stdout: child.stdout }),
  )
  assert.equal(
    existsSync(marker),
    true,
    JSON.stringify({ stderr: child.stderr, stdout: child.stdout }),
  )
})

test('writePurlGuardShims emits missing-tool stubs for POSIX and Windows when resolve returns empty', async t => {
  const root = await mkdtemp(
    path.join(os.tmpdir(), 'vowen-purl-guard-missing-'),
  )
  t.after(() => rm(root, { force: true, recursive: true }))

  const posixBin = path.join(root, 'posix-bin')
  await writePurlGuardShims({
    binDir: posixBin,
    runtimeRoot: path.join(root, 'runtime'),
    commands: ['pip'],
    resolve: () => '',
    windows: false,
  })
  const posixStub = await readFile(path.join(posixBin, 'pip'), 'utf8')
  assert.match(posixStub, /package manager is not installed\./u)
  assert.match(posixStub, /exit 127/u)

  const winBin = path.join(root, 'win-bin')
  await writePurlGuardShims({
    binDir: winBin,
    runtimeRoot: path.join(root, 'runtime'),
    commands: ['cargo'],
    resolve: () => '',
    windows: true,
  })
  const winStub = await readFile(path.join(winBin, 'cargo.cmd'), 'utf8')
  assert.match(winStub, /cargo is not installed\./u)
  assert.match(winStub, /exit \/b 127/u)
})

test('argumentValue parses flag values and ignores missing or flag-shaped values', t => {
  const previousArgv = [...process.argv]
  t.after(() => {
    process.argv = previousArgv
  })

  process.argv = [
    'node',
    'script.mts',
    '--runtime-root',
    '/tmp/rt',
    '--platform',
    '--architecture',
    '--trailing',
  ]
  assert.equal(argumentValue('--runtime-root'), '/tmp/rt')
  assert.equal(argumentValue('--platform'), undefined)
  assert.equal(argumentValue('--trailing'), undefined)
  assert.equal(argumentValue('--missing'), undefined)
})

test('CLI entrypoint handles --install-runtime-only, full setup, and Error/string failures', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-purl-guard-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scriptPath = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/setup/vpg/shims.mts',
      import.meta.url,
    ),
  )
  const binDir = path.join(dir, 'vowen-home', 'bin')
  const runtimeDir = path.join(dir, 'custom-runtime')
  const commonMock = path.join(dir, 'mock-common.mjs')
  const actionSetupMock = path.join(dir, 'mock-action-setup.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    commonMock,
    `export const BIN_DIR = ${JSON.stringify(binDir)}
export function resolveReal(command) {
  return '/mock/bin/' + command
}
`,
  )
  writeFileSync(
    actionSetupMock,
    `import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
export async function installActionPurlGuardBinary(options) {
  if (process.env.MOCK_ACTION_FAIL === 'error') {
    throw new Error('mock download error')
  }
  if (process.env.MOCK_ACTION_FAIL === 'string') {
    throw 'mock raw string failure'
  }
  mkdirSync(path.dirname(options.destination), { recursive: true })
  writeFileSync(options.destination, 'mock-binary', 'utf8')
  return options.destination
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/vpg/shims.mts')) {
      if (specifier === '../lib/bootstrap-common.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(commonMock).href)} }
      }
      if (specifier === '../../../../packages/vowen-purl-guard/action/setup.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(actionSetupMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  // 1. --install-runtime-only with explicit flags (glibc/windows defined).
  const rtExplicit = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      scriptPath,
      '--install-runtime-only',
      '--runtime-root',
      runtimeDir,
      '--platform',
      'linux',
      '--architecture',
      'x64',
      '--glibc',
      'true',
      '--windows',
      'false',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, USERPROFILE: dir, MOCK_ACTION_FAIL: '' },
    },
  )
  assert.equal(rtExplicit.status, 0, rtExplicit.stderr)
  assert.equal(existsSync(purlGuardBinaryPath(runtimeDir, false)), true)

  // 2. --install-runtime-only with minimal flags (glibc/windows undefined).
  const runtimeDefault = path.join(dir, 'default-runtime')
  mkdirSync(runtimeDefault, { recursive: true })
  const rtMinimal = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      scriptPath,
      '--install-runtime-only',
      '--runtime-root',
      runtimeDefault,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, USERPROFILE: dir, MOCK_ACTION_FAIL: '' },
    },
  )
  assert.equal(rtMinimal.status, 0, rtMinimal.stderr)

  // 3. Default setupPurlGuardShims() branch (no --install-runtime-only).
  const fullRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, USERPROFILE: dir, MOCK_ACTION_FAIL: '' },
    },
  )
  assert.equal(fullRun.status, 0, fullRun.stderr)
  assert.equal(existsSync(path.join(binDir, 'pnpm')), true)

  // 4. Error instance failure branch.
  const errRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, USERPROFILE: dir, MOCK_ACTION_FAIL: 'error' },
    },
  )
  assert.equal(errRun.status, 1)
  assert.match(
    errRun.stderr,
    /Vowen PURL Guard setup failed: mock download error/u,
  )

  // 5. Non-Error thrown value branch.
  const strRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath],
    {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, USERPROFILE: dir, MOCK_ACTION_FAIL: 'string' },
    },
  )
  assert.equal(strRun.status, 1)
  assert.match(
    strRun.stderr,
    /Vowen PURL Guard setup failed: mock raw string failure/u,
  )
})
