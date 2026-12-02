import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { installPnpm as InstallPnpmDecl } from '../../../../../.vowen/scripts/setup/lib/install-pnpm.d.mts'
import { installPnpm } from '../../../../../.vowen/scripts/setup/lib/install-pnpm.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/install-pnpm.d.mts',
    import.meta.url,
  ),
)

describe('install-pnpm.d.mts', () => {
  it('declares installPnpm matching install-pnpm.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      "import type { GhAssetOriginType } from '../../lib/external-tools-schema.mts'",
      'export declare function installPnpm(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedInstallPnpm: typeof InstallPnpmDecl = installPnpm
    assert.equal(typeof typedInstallPnpm, 'function')
    assert.throws(
      () =>
        typedInstallPnpm('darwin-arm64', {
          tool: {
            platforms: {
              'darwin-arm64': {
                asset: 'pnpm-1.0.0.tgz',
                integrity: 'sha256-abc=',
                source: 'npm-registry',
              },
            },
            version: '1.0.0',
          } as Parameters<typeof InstallPnpmDecl>[1] extends infer O
            ? O extends { tool?: infer T }
              ? T
              : never
            : never,
        }),
      /Verified pnpm updates require a native release archive/u,
    )
  })
})
