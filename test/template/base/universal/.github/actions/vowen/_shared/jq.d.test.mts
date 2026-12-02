import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  resolveExtends as ResolveExtendsDecl,
  walkKeys as WalkKeysDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/jq.d.mts'
import {
  resolveExtends,
  walkKeys,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/jq.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/jq.d.mts',
    import.meta.url,
  ),
)

describe('jq.d.mts', () => {
  it('declares resolveExtends and walkKeys matching jq.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export function resolveExtends(',
      'data: unknown,',
      'resolvedPath: string,',
      'visited?: Set<string> | undefined,',
      '): unknown',
      'export function walkKeys(value: unknown, keys: readonly string[]): unknown',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedResolveExtends: typeof ResolveExtendsDecl = resolveExtends
    const typedWalkKeys: typeof WalkKeysDecl = walkKeys

    const resolved = typedResolveExtends(
      { tools: { pnpm: '10.0.0' } },
      '/virtual/external-tools.json',
      new Set<string>(),
    )
    assert.equal(typedWalkKeys(resolved, ['tools', 'pnpm']), '10.0.0')
  })
})
