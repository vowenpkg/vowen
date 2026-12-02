import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  BIN_DIR as BinDirDecl,
  RACK_DIR as RackDirDecl,
  WORKSPACE_FILE as WorkspaceFileDecl,
  detectPlatform as DetectPlatformDecl,
  installTool as InstallToolDecl,
  isPurlGuardShim as IsPurlGuardShimDecl,
  jq as JqDecl,
  log as LogDecl,
  rackedBinFor as RackedBinForDecl,
  resolveReal as ResolveRealDecl,
  rustupProxyFor as RustupProxyForDecl,
  warn as WarnDecl,
  writeShim as WriteShimDecl,
} from '../../../../../.vowen/scripts/setup/lib/bootstrap-common.d.mts'
import {
  BIN_DIR,
  RACK_DIR,
  WORKSPACE_FILE,
  detectPlatform,
  installTool,
  isPurlGuardShim,
  jq,
  log,
  rackedBinFor,
  resolveReal,
  rustupProxyFor,
  warn,
  writeShim,
} from '../../../../../.vowen/scripts/setup/lib/bootstrap-common.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/bootstrap-common.d.mts',
    import.meta.url,
  ),
)

describe('bootstrap-common.d.mts', () => {
  it('declares every typed runtime export matching bootstrap-common.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export declare function resolveReal(',
      'export declare function rackedBinFor(cmd: string): string',
      'export declare function isPurlGuardShim(filePath: string): boolean',
      'export declare function rustupProxyFor(cmd: string): string',
      'export declare const BIN_DIR: string',
      'export declare const RACK_DIR: string',
      'export declare const WORKSPACE_FILE: string',
      'export declare function detectPlatform(): string',
      'export declare function installTool(',
      'export declare function jq(...keys: string[]): string | undefined',
      'export declare function log(msg: string): void',
      'export declare function warn(msg: string): void',
      'export declare function writeShim(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedBinDir: typeof BinDirDecl = BIN_DIR
    const typedRackDir: typeof RackDirDecl = RACK_DIR
    const typedWorkspaceFile: typeof WorkspaceFileDecl = WORKSPACE_FILE
    const typedResolveReal: typeof ResolveRealDecl = resolveReal
    const typedRackedBinFor: typeof RackedBinForDecl = rackedBinFor
    const typedIsPurlGuardShim: typeof IsPurlGuardShimDecl = isPurlGuardShim
    const typedRustupProxyFor: typeof RustupProxyForDecl = rustupProxyFor
    const typedDetectPlatform: typeof DetectPlatformDecl = detectPlatform
    const typedInstallTool: typeof InstallToolDecl = installTool
    const typedJq: typeof JqDecl = jq
    const typedLog: typeof LogDecl = log
    const typedWarn: typeof WarnDecl = warn
    const typedWriteShim: typeof WriteShimDecl = writeShim

    assert.equal(typeof typedBinDir, 'string')
    assert.equal(typeof typedRackDir, 'string')
    assert.equal(typeof typedWorkspaceFile, 'string')
    assert.equal(typeof typedResolveReal, 'function')
    assert.equal(typeof typedRackedBinFor, 'function')
    assert.equal(typeof typedIsPurlGuardShim, 'function')
    assert.equal(typeof typedRustupProxyFor, 'function')
    assert.equal(typeof typedDetectPlatform, 'function')
    assert.equal(typeof typedInstallTool, 'function')
    assert.equal(typeof typedJq, 'function')
    assert.equal(typeof typedLog, 'function')
    assert.equal(typeof typedWarn, 'function')
    assert.equal(typeof typedWriteShim, 'function')
  })

  it('typed helpers operate cleanly in isolated temp directories', t => {
    const dir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-bootstrap-common-decl-'),
    )
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const typedWriteShim: typeof WriteShimDecl = writeShim
    const typedIsPurlGuardShim: typeof IsPurlGuardShimDecl = isPurlGuardShim
    const typedRackedBinFor: typeof RackedBinForDecl = rackedBinFor
    const typedRustupProxyFor: typeof RustupProxyForDecl = rustupProxyFor

    const shimPath = typedWriteShim(dir, 'demo-tool', {
      env: { FOO: 'bar' },
      exec: '/usr/bin/env',
    })
    assert.equal(shimPath, path.join(dir, 'demo-tool'))
    assert.equal(typedIsPurlGuardShim(shimPath), false)

    const purlShimPath = path.join(dir, 'purl-shim')
    writeFileSync(
      purlShimPath,
      '#!/bin/sh\nexport VOWEN_PURL_GUARD_ACTIVE_DEMO=1\n',
      'utf8',
    )
    assert.equal(typedIsPurlGuardShim(purlShimPath), true)
    assert.equal(typedRackedBinFor('nonexistent-tool'), '')
    assert.equal(typedRustupProxyFor('not-rust'), '')
  })
})
