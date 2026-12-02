import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  FetchLike,
  FsLike,
  GatePlan,
  NO_CACHE_HEADERS as NoCacheHeadersDecl,
  cacheBustedNpmUrl as CacheBustedNpmUrlDecl,
  checkCrateLive as CheckCrateLiveDecl,
  checkNpmLive as CheckNpmLiveDecl,
  crateIndexPath as CrateIndexPathDecl,
  deriveCrateNames as DeriveCrateNamesDecl,
  indexHasVersion as IndexHasVersionDecl,
  planGate as PlanGateDecl,
  runGate as RunGateDecl,
  versionFromTag as VersionFromTagDecl,
} from '../../../../.vowen/scripts/registry/liveness-gate.d.mts'
import {
  NO_CACHE_HEADERS,
  cacheBustedNpmUrl,
  checkCrateLive,
  checkNpmLive,
  crateIndexPath,
  deriveCrateNames,
  indexHasVersion,
  planGate,
  runGate,
  versionFromTag,
} from '../../../../.vowen/scripts/registry/liveness-gate.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/registry/liveness-gate.d.mts',
    import.meta.url,
  ),
)

describe('liveness-gate.d.mts', () => {
  it('declares every runtime export and type surface matching liveness-gate.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface FsLike',
      'export type GatePlan =',
      'export interface FetchLike',
      'export declare function versionFromTag(tag: string): string',
      'export declare function deriveCrateNames(',
      'export declare function planGate(',
      'export declare function crateIndexPath(name: string): string',
      'export declare function indexHasVersion(',
      'export declare const NO_CACHE_HEADERS:',
      'export declare function cacheBustedNpmUrl(',
      'export declare function checkNpmLive(',
      'export declare function checkCrateLive(',
      'export declare function runGate(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedVersionFromTag: typeof VersionFromTagDecl = versionFromTag
    const typedDeriveCrateNames: typeof DeriveCrateNamesDecl = deriveCrateNames
    const typedPlanGate: typeof PlanGateDecl = planGate
    const typedCrateIndexPath: typeof CrateIndexPathDecl = crateIndexPath
    const typedIndexHasVersion: typeof IndexHasVersionDecl = indexHasVersion
    const typedNoCacheHeaders: typeof NoCacheHeadersDecl = NO_CACHE_HEADERS
    const typedCacheBustedNpmUrl: typeof CacheBustedNpmUrlDecl =
      cacheBustedNpmUrl
    const typedCheckNpmLive: typeof CheckNpmLiveDecl = checkNpmLive
    const typedCheckCrateLive: typeof CheckCrateLiveDecl = checkCrateLive
    const typedRunGate: typeof RunGateDecl = runGate

    assert.equal(typeof typedCheckNpmLive, 'function')
    assert.equal(typeof typedCheckCrateLive, 'function')
    assert.equal(typeof typedRunGate, 'function')
    assert.equal(typedVersionFromTag('v1.2.3'), '1.2.3')
    assert.equal(typedCrateIndexPath('abcd'), 'ab/cd/abcd')
    assert.equal(typedIndexHasVersion('{"vers":"1.2.3"}', '1.2.3'), true)
    assert.deepEqual(typedNoCacheHeaders, {
      'cache-control': 'no-cache',
      pragma: 'no-cache',
    })
    assert.equal(
      typedCacheBustedNpmUrl('https://registry.npmjs.org/pkg/1.0.0', 'nonce1'),
      'https://registry.npmjs.org/pkg/1.0.0?_cb=nonce1',
    )

    const fsMock: FsLike = {
      existsSync: target => target.endsWith('Cargo.toml'),
      globSync: () => [],
      readFileSync: () => '[package]\nname = "demo"\n',
    }
    assert.deepEqual(typedDeriveCrateNames('/repo', fsMock), ['demo'])

    const plan: GatePlan = typedPlanGate('/repo', fsMock)
    assert.equal(plan.registry, 'crates')
    if (plan.registry === 'crates') {
      assert.deepEqual(plan.names, ['demo'])
    }
  })

  it('typed FetchLike and runGate contracts work end-to-end without network or repo mutation', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'liveness-gate-decl-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'demo-pkg', version: '1.2.3' }),
    )

    const fetchOk: FetchLike = async () => ({
      ok: true,
      text: async () => '{"vers":"1.2.3"}',
    })
    assert.equal(await checkNpmLive('demo-pkg', '1.2.3', fetchOk), true)
    assert.equal(await checkCrateLive('demo', '1.2.3', fetchOk), true)

    const logs: string[] = []
    const errors: string[] = []
    const exitCode = await runGate({
      fetchImpl: fetchOk,
      log: msg => logs.push(msg),
      logError: msg => errors.push(msg),
      rootDir: dir,
      tag: 'v1.2.3',
    })
    assert.equal(exitCode, 0)
    assert.equal(errors.length, 0)
    assert.deepEqual(logs, ['✓ demo-pkg@1.2.3 is live on npm.'])
  })
})
