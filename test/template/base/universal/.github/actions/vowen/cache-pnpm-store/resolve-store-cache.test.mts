import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type * as ResolveStoreCacheModule from '../../../../../../../../template/base/universal/.github/actions/vowen/cache-pnpm-store/resolve-store-cache.mts'

let mockExecOutput = '{}'

const MOCK_KEY = Symbol.for('vowen.test.resolveStoreCacheExecMock')
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = () => mockExecOutput

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:resolve-store-cache-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function execFileSync() {
            return globalThis[Symbol.for('vowen.test.resolveStoreCacheExecMock')]()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:child_process' &&
      context.parentURL?.endsWith(
        '/template/base/universal/.github/actions/vowen/cache-pnpm-store/ecosystems.mts',
      )
    ) {
      return {
        shortCircuit: true,
        url: 'mock:resolve-store-cache-child-process',
      }
    }
    return nextResolve(specifier, context)
  },
})

const moduleUrl = new URL(
  '../../../../../../../../template/base/universal/.github/actions/vowen/cache-pnpm-store/resolve-store-cache.mts',
  import.meta.url,
)
const modulePath = fileURLToPath(moduleUrl)

const entryDir = mkdtempSync(
  path.join(os.tmpdir(), 'resolve-store-cache-entry-'),
)
const entryOutputFile = path.join(entryDir, 'out.txt')
const entryEnvFile = path.join(entryDir, 'env.txt')
writeFileSync(entryOutputFile, '')
writeFileSync(entryEnvFile, '')

const origArgv1AtBoot = process.argv[1]
const origLogAtBoot = console.log
const bootEnvKeys = [
  'CACHE_VERSION',
  'GITHUB_ENV',
  'GITHUB_OUTPUT',
  'KEY_PREFIX',
  'LOCKFILE_HASH',
  'QUERIED_STORE_PATH',
  'RUNNER_OS',
] as const
const prevBootEnv: Record<string, string | undefined> = {}
for (const key of bootEnvKeys) {
  prevBootEnv[key] = process.env[key]
}

const entryLogs: string[] = []
let loadedMod: typeof ResolveStoreCacheModule

try {
  process.env['GITHUB_OUTPUT'] = entryOutputFile
  process.env['GITHUB_ENV'] = entryEnvFile
  process.env['CACHE_VERSION'] = 'v9'
  process.env['KEY_PREFIX'] = 'pnpm'
  process.env['LOCKFILE_HASH'] = 'lock9'
  process.env['QUERIED_STORE_PATH'] = '/entry/store'
  process.env['RUNNER_OS'] = 'Linux'
  mockExecOutput = '{}'

  console.log = (msg: string) => {
    entryLogs.push(msg)
  }
  process.argv[1] = modulePath
  loadedMod = await import(moduleUrl.href)
} finally {
  process.argv[1] = origArgv1AtBoot
  console.log = origLogAtBoot
  for (const key of bootEnvKeys) {
    if (prevBootEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = prevBootEnv[key]
    }
  }
}

const {
  composeCacheKey,
  nodeMajorForKey,
  readStoreCacheEnv,
  resolveStorePath,
  runResolve,
} = loadedMod

describe('resolve-store-cache.mjs', () => {
  it('resolveStorePath uses queriedPath verbatim or per-OS defaults', () => {
    assert.deepEqual(
      {
        ...resolveStorePath({
          home: '/home/u',
          localAppData: 'C:\\AppData',
          queriedPath: 'D:\\pnpm\\store',
          runnerOs: 'Windows',
        }),
      },
      { fallback: false, storePath: 'D:\\pnpm\\store' },
    )

    assert.deepEqual(
      {
        ...resolveStorePath({
          home: '/home/u',
          localAppData: 'C:\\Users\\runner\\AppData\\Local',
          queriedPath: '',
          runnerOs: 'Windows',
        }),
      },
      {
        fallback: true,
        storePath: 'C:/Users/runner/AppData/Local/pnpm/store/v3',
      },
    )

    assert.deepEqual(
      {
        ...resolveStorePath({
          home: '/home/u',
          localAppData: '',
          queriedPath: '',
          runnerOs: 'Windows',
        }),
      },
      { fallback: true, storePath: '/pnpm/store/v3' },
    )

    assert.deepEqual(
      {
        ...resolveStorePath({
          home: '/Users/runner',
          localAppData: '',
          queriedPath: '',
          runnerOs: 'macOS',
        }),
      },
      { fallback: true, storePath: '/Users/runner/.local/share/pnpm/store/v3' },
    )
  })

  it('nodeMajorForKey and composeCacheKey format key components', () => {
    assert.equal(nodeMajorForKey(''), 'x')
    assert.equal(nodeMajorForKey('24.3.1'), '24')
    assert.equal(
      composeCacheKey({
        cacheVersion: 'v3',
        keyPrefix: 'pnpm-store',
        lockfileHash: 'sha256',
        nodeMajor: '24',
        runnerOs: 'Linux',
      }),
      'pnpm-store-v3-Linux-node24-sha256',
    )
  })

  it('readStoreCacheEnv reads action env variables with empty string defaults', () => {
    assert.deepEqual(
      { ...readStoreCacheEnv({}) },
      {
        cacheVersion: '',
        home: '',
        keyPrefix: '',
        localAppData: '',
        lockfileHash: '',
        queriedPath: '',
        runnerOs: '',
      },
    )

    assert.deepEqual(
      {
        ...readStoreCacheEnv({
          CACHE_VERSION: 'v1',
          HOME: '/home/ci',
          KEY_PREFIX: 'prefix',
          LOCALAPPDATA: 'C:\\Local',
          LOCKFILE_HASH: 'abc',
          QUERIED_STORE_PATH: '/store',
          RUNNER_OS: 'Linux',
        }),
      },
      {
        cacheVersion: 'v1',
        home: '/home/ci',
        keyPrefix: 'prefix',
        localAppData: 'C:\\Local',
        lockfileHash: 'abc',
        queriedPath: '/store',
        runnerOs: 'Linux',
      },
    )
  })

  it('runResolve emits outputs, env, logs, and ecosystem fingerprint suffix', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'resolve-store-cache-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    writeFileSync(path.join(dir, 'Cargo.toml'), '[package]\nname = "demo"\n')

    const envLines: string[] = []
    const outputLines: string[] = []
    const logs: string[] = []

    runResolve({
      appendEnv: line => {
        envLines.push(line)
      },
      appendOutput: line => {
        outputLines.push(line)
      },
      ecosystemConfig: { cargo: { enabled: true } },
      env: {
        CACHE_VERSION: 'v1',
        KEY_PREFIX: 'pnpm-store',
        LOCKFILE_HASH: 'lock123',
        QUERIED_STORE_PATH: '/var/pnpm/store',
        RUNNER_OS: 'Linux',
      },
      log: message => {
        logs.push(message)
      },
      nodeVersion: '22.0.0',
      root: dir,
    })

    assert.deepEqual(outputLines, ['path=/var/pnpm/store', 'major=22'])
    assert.equal(envLines[0], 'PNPM_STORE_PATH=/var/pnpm/store')
    assert.match(
      envLines[1] ?? '',
      /^PNPM_STORE_CACHE_KEY=pnpm-store-v1-Linux-node22-lock123-[0-9a-f]{64}$/,
    )
    assert.deepEqual(logs, ['pnpm store path: /var/pnpm/store'])
  })

  it('defaultAppend validates GITHUB_OUTPUT and GITHUB_ENV and appends lines', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'resolve-store-cache-env-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const prevEnv = process.env['GITHUB_ENV']
    const prevOutput = process.env['GITHUB_OUTPUT']
    t.after(() => {
      if (prevEnv === undefined) {
        delete process.env['GITHUB_ENV']
      } else {
        process.env['GITHUB_ENV'] = prevEnv
      }
      if (prevOutput === undefined) {
        delete process.env['GITHUB_OUTPUT']
      } else {
        process.env['GITHUB_OUTPUT'] = prevOutput
      }
    })

    delete process.env['GITHUB_OUTPUT']
    delete process.env['GITHUB_ENV']
    assert.throws(
      () =>
        runResolve({
          ecosystemConfig: {},
          env: { QUERIED_STORE_PATH: '/store' },
          log: () => {},
          root: dir,
        }),
      /GITHUB_OUTPUT is not set .* step outputs/,
    )

    const outputFile = path.join(dir, 'output.txt')
    writeFileSync(outputFile, '')
    process.env['GITHUB_OUTPUT'] = outputFile
    assert.throws(
      () =>
        runResolve({
          ecosystemConfig: {},
          env: { QUERIED_STORE_PATH: '/store' },
          log: () => {},
          root: dir,
        }),
      /GITHUB_ENV is not set .* job env for the setup-and-install save step/,
    )

    const envFile = path.join(dir, 'env.txt')
    writeFileSync(outputFile, '')
    writeFileSync(envFile, '')
    process.env['GITHUB_ENV'] = envFile
    runResolve({
      ecosystemConfig: {},
      env: {
        CACHE_VERSION: 'v4',
        KEY_PREFIX: 'pnpm-store',
        LOCKFILE_HASH: 'lh',
        QUERIED_STORE_PATH: '/store',
        RUNNER_OS: 'Linux',
      },
      log: () => {},
      nodeVersion: '24.0.0',
      root: dir,
    })

    assert.equal(readFileSync(outputFile, 'utf8'), 'path=/store\nmajor=24\n')
    assert.equal(
      readFileSync(envFile, 'utf8'),
      'PNPM_STORE_PATH=/store\nPNPM_STORE_CACHE_KEY=pnpm-store-v4-Linux-node24-lh\n',
    )
  })

  it('executes main entrypoint when process.argv[1] resolves to the script', t => {
    t.after(() => rmSync(entryDir, { force: true, recursive: true }))

    const expectedMajor = process.versions.node.split('.')[0]
    assert.equal(
      readFileSync(entryOutputFile, 'utf8'),
      `path=/entry/store\nmajor=${expectedMajor}\n`,
    )
    assert.equal(
      readFileSync(entryEnvFile, 'utf8'),
      `PNPM_STORE_PATH=/entry/store\nPNPM_STORE_CACHE_KEY=pnpm-v9-Linux-node${expectedMajor}-lock9\n`,
    )
    assert.deepEqual(entryLogs, ['pnpm store path: /entry/store'])
  })
})
