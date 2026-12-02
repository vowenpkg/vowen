import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { installFff as InstallFffDecl } from '../../../../../.vowen/scripts/setup/lib/install-fff.d.mts'
import { installFff } from '../../../../../.vowen/scripts/setup/lib/install-fff.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/install-fff.d.mts',
    import.meta.url,
  ),
)

describe('install-fff.d.mts', () => {
  it('declares installFff matching install-fff.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    assert.ok(
      content.includes(
        'export function installFff(platform: string): string | undefined',
      ),
    )

    const typedInstallFff: typeof InstallFffDecl = installFff
    assert.equal(typeof typedInstallFff, 'function')
    assert.equal(typedInstallFff('unsupported-platform'), undefined)
  })
})
