import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  AgentShieldCatalog,
  AgentShieldPin,
  NpmCommandResult,
  agentShieldIntegrityMatches as AgentShieldIntegrityMatchesDecl,
  prepareAgentShieldPackage as PrepareAgentShieldPackageDecl,
  resolveAgentShieldPin as ResolveAgentShieldPinDecl,
  verifyNpmInstallerFloor as VerifyNpmInstallerFloorDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/install/prepare-agentshield.d.mts'
import {
  agentShieldIntegrityMatches,
  prepareAgentShieldPackage,
  resolveAgentShieldPin,
  verifyNpmInstallerFloor,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/install/prepare-agentshield.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/install/prepare-agentshield.d.mts',
    import.meta.url,
  ),
)

describe('prepare-agentshield.d.mts', () => {
  it('declares every runtime export and type surface matching prepare-agentshield.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface AgentShieldPin',
      'export interface AgentShieldCatalog',
      'export interface NpmCommandResult',
      'export declare function resolveAgentShieldPin(',
      'export declare function agentShieldIntegrityMatches(',
      'export declare function verifyNpmInstallerFloor(',
      'export declare function prepareAgentShieldPackage(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedResolvePin: typeof ResolveAgentShieldPinDecl =
      resolveAgentShieldPin
    const typedIntegrityMatches: typeof AgentShieldIntegrityMatchesDecl =
      agentShieldIntegrityMatches
    const typedVerifyFloor: typeof VerifyNpmInstallerFloorDecl =
      verifyNpmInstallerFloor
    const typedPreparePackage: typeof PrepareAgentShieldPackageDecl =
      prepareAgentShieldPackage

    const payload = Buffer.from('mock-agentshield-tarball')
    const integrity = `sha512-${crypto.createHash('sha512').update(payload).digest('base64')}`

    const catalog: AgentShieldCatalog = {
      tools: {
        agentshield: {
          integrity,
          origin: 'npm',
          purl: 'pkg:npm/ecc-agentshield@1.2.3',
          version: '1.2.3',
        },
      },
    }
    const pin: AgentShieldPin = typedResolvePin(catalog)
    assert.deepEqual(pin, { integrity, version: '1.2.3' })
    assert.equal(typedIntegrityMatches(payload, integrity), true)

    const floorOk = typedVerifyFloor({
      run: (args): NpmCommandResult => {
        if (args[0] === 'pack') {
          return {
            status: 0,
            stderr: '',
            stdout: '--json --pack-destination',
          }
        }
        return { status: 0, stderr: '', stdout: 'true\n' }
      },
    })
    assert.equal(floorOk, true)
    assert.equal(typeof typedPreparePackage, 'function')
  })

  it('typed prepareAgentShieldPackage prepares and verifies a tarball in a temp cache', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'prepare-agentshield-decl-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const payload = Buffer.from('tarball-bytes')
    const integrity = `sha256-${crypto.createHash('sha256').update(payload).digest('base64')}`
    const catalog: AgentShieldCatalog = {
      tools: {
        agentshield: {
          integrity,
          origin: 'npm',
          purl: 'pkg:npm/ecc-agentshield@0.9.1',
          version: '0.9.1',
        },
      },
    }

    const typedPreparePackage: typeof PrepareAgentShieldPackageDecl =
      prepareAgentShieldPackage

    const prepared = typedPreparePackage({
      cacheRoot: dir,
      catalog,
      pack: (_spec, destination) => {
        const tgzPath = path.join(destination, 'ecc-agentshield-0.9.1.tgz')
        writeFileSync(tgzPath, payload)
        return tgzPath
      },
    })

    assert.equal(prepared.integrity, integrity)
    assert.equal(prepared.version, '0.9.1')
    assert.ok(prepared.tarball.startsWith(dir))
    assert.equal(readFileSync(prepared.tarball).equals(payload), true)
  })
})
