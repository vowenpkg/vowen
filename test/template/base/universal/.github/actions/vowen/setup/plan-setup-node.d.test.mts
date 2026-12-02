import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  NodeDistAsset,
  NodeVersionSpec,
  nodeDistAsset as NodeDistAssetDecl,
  parseNodeVersionSpec as ParseNodeVersionSpecDecl,
  resolveNodeVersionFrom as ResolveNodeVersionFromDecl,
  selectNodeVersion as SelectNodeVersionDecl,
  sriFromShasums as SriFromShasumsDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-node.d.mts'
import {
  nodeDistAsset,
  parseNodeVersionSpec,
  resolveNodeVersionFrom,
  selectNodeVersion,
  sriFromShasums,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-node.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-node.d.mts',
    import.meta.url,
  ),
)

describe('plan-setup-node.d.mts', () => {
  it('declares NodeVersionSpec, NodeDistAsset, and planner functions matching plan-setup-node.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export type NodeVersionSpec =',
      'export interface NodeDistAsset {',
      'export declare function parseNodeVersionSpec(wanted: string): NodeVersionSpec',
      'export declare function selectNodeVersion(',
      'export declare function resolveNodeVersionFrom(',
      'export declare function nodeDistAsset(',
      'export declare function sriFromShasums(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedParse: typeof ParseNodeVersionSpecDecl = parseNodeVersionSpec
    const typedSelect: typeof SelectNodeVersionDecl = selectNodeVersion
    const typedResolve: typeof ResolveNodeVersionFromDecl =
      resolveNodeVersionFrom
    const typedDistAsset: typeof NodeDistAssetDecl = nodeDistAsset
    const typedSri: typeof SriFromShasumsDecl = sriFromShasums

    const exactSpec: NodeVersionSpec = typedParse('v26.5.0')
    assert.deepEqual({ ...exactSpec }, { kind: 'exact', version: '26.5.0' })

    const prefixSpec: NodeVersionSpec = typedParse('26.x')
    assert.deepEqual({ ...prefixSpec }, { kind: 'prefix', prefix: 'v26.' })

    const unsupportedSpec: NodeVersionSpec = typedParse('lts/*')
    assert.deepEqual({ ...unsupportedSpec }, { kind: 'unsupported' })

    assert.equal(typedSelect('', '26.5.0'), '26.5.0')
    assert.equal(typedResolve('26', ['v26.1.0', 'v26.5.0']), '26.5.0')

    const dist: NodeDistAsset | undefined = typedDistAsset(
      '26.5.0',
      'linux-x64',
    )
    assert.deepEqual(dist, {
      asset: 'node-v26.5.0-linux-x64.tar.gz',
      binRelDir: 'node-v26.5.0-linux-x64/bin',
    })

    const digest = 'a'.repeat(64)
    const sri = typedSri(
      `${digest}  node-v26.5.0-linux-x64.tar.gz\n`,
      dist!.asset,
    )
    assert.equal(sri, `sha256-${Buffer.from(digest, 'hex').toString('base64')}`)
  })
})
