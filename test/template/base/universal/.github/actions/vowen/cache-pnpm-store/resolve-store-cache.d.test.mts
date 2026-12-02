import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import process from 'node:process'
import type {
  composeCacheKey as ComposeCacheKeyDecl,
  nodeMajorForKey as NodeMajorForKeyDecl,
  resolveStorePath as ResolveStorePathDecl,
  runResolve as RunResolveDecl,
  StorePathResolution,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/cache-pnpm-store/resolve-store-cache.d.mts'

import type * as ResolveStoreCacheModule from '../../../../../../../../template/base/universal/.github/actions/vowen/cache-pnpm-store/resolve-store-cache.mts'

const origArgv1 = process.argv[1]
let loadedModule: typeof ResolveStoreCacheModule
try {
  process.argv[1] = ''
  loadedModule =
    await import('../../../../../../../../template/base/universal/.github/actions/vowen/cache-pnpm-store/resolve-store-cache.mts')
} finally {
  process.argv[1] = origArgv1
}

const { composeCacheKey, nodeMajorForKey, resolveStorePath, runResolve } =
  loadedModule

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/cache-pnpm-store/resolve-store-cache.d.mts',
    import.meta.url,
  ),
)

describe('resolve-store-cache.d.mts', () => {
  it('declares StorePathResolution, resolveStorePath, nodeMajorForKey, composeCacheKey, and runResolve', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface StorePathResolution {',
      'export declare function resolveStorePath(context: {',
      'export declare function nodeMajorForKey(nodeVersion: string): string',
      'export declare function composeCacheKey(parts: {',
      'export declare function runResolve(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedResolveStorePath: typeof ResolveStorePathDecl = resolveStorePath
    const typedNodeMajorForKey: typeof NodeMajorForKeyDecl = nodeMajorForKey
    const typedComposeCacheKey: typeof ComposeCacheKeyDecl = composeCacheKey
    const typedRunResolve: typeof RunResolveDecl = runResolve

    const queried: StorePathResolution = typedResolveStorePath({
      home: '/home/runner',
      localAppData: '',
      queriedPath: '/custom/store',
      runnerOs: 'Linux',
    })
    assert.deepEqual(
      { ...queried },
      { fallback: false, storePath: '/custom/store' },
    )

    const fallbackWin: StorePathResolution = typedResolveStorePath({
      home: '',
      localAppData: 'C:\\Users\\runner\\AppData\\Local',
      queriedPath: '',
      runnerOs: 'Windows',
    })
    assert.deepEqual(
      { ...fallbackWin },
      {
        fallback: true,
        storePath: 'C:/Users/runner/AppData/Local/pnpm/store/v3',
      },
    )

    assert.equal(typedNodeMajorForKey('24.1.0'), '24')
    assert.equal(typedNodeMajorForKey(''), 'x')

    assert.equal(
      typedComposeCacheKey({
        cacheVersion: 'v1',
        keyPrefix: 'pnpm-store',
        lockfileHash: 'abc123',
        nodeMajor: '24',
        runnerOs: 'Linux',
      }),
      'pnpm-store-v1-Linux-node24-abc123',
    )

    const envLines: string[] = []
    const outputLines: string[] = []
    const logs: string[] = []
    typedRunResolve({
      appendEnv: line => {
        envLines.push(line)
      },
      appendOutput: line => {
        outputLines.push(line)
      },
      ecosystemConfig: {},
      env: {
        CACHE_VERSION: 'v2',
        HOME: '/home/ci',
        KEY_PREFIX: 'pnpm-store',
        LOCKFILE_HASH: 'deadbeef',
        RUNNER_OS: 'Linux',
      },
      log: message => {
        logs.push(message)
      },
      nodeVersion: '22.5.0',
    })

    assert.deepEqual(outputLines, [
      'path=/home/ci/.local/share/pnpm/store/v3',
      'major=22',
    ])
    assert.deepEqual(envLines, [
      'PNPM_STORE_PATH=/home/ci/.local/share/pnpm/store/v3',
      'PNPM_STORE_CACHE_KEY=pnpm-store-v2-Linux-node22-deadbeef',
    ])
    assert.deepEqual(logs, [
      'ⓘ pnpm store path query failed; using default /home/ci/.local/share/pnpm/store/v3',
      'pnpm store path: /home/ci/.local/share/pnpm/store/v3',
    ])
  })

  it('typed runResolve writes GITHUB_OUTPUT and GITHUB_ENV in a temp directory', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'resolve-store-cache-decl-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const outputPath = path.join(dir, 'github-output.txt')
    const envPath = path.join(dir, 'github-env.txt')
    writeFileSync(outputPath, '')
    writeFileSync(envPath, '')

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
    process.env['GITHUB_ENV'] = envPath
    process.env['GITHUB_OUTPUT'] = outputPath

    const typedRunResolve: typeof RunResolveDecl = runResolve
    const logs: string[] = []
    typedRunResolve({
      ecosystemConfig: {},
      env: {
        CACHE_VERSION: 'v1',
        KEY_PREFIX: 'pnpm-store',
        LOCKFILE_HASH: 'hash1',
        QUERIED_STORE_PATH: '/tmp/store',
        RUNNER_OS: 'macOS',
      },
      log: message => {
        logs.push(message)
      },
      nodeVersion: '24.0.0',
      root: dir,
    })

    assert.equal(
      readFileSync(outputPath, 'utf8'),
      'path=/tmp/store\nmajor=24\n',
    )
    assert.equal(
      readFileSync(envPath, 'utf8'),
      'PNPM_STORE_PATH=/tmp/store\nPNPM_STORE_CACHE_KEY=pnpm-store-v1-macOS-node24-hash1\n',
    )
    assert.deepEqual(logs, ['pnpm store path: /tmp/store'])
  })
})
