import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { installNpm as InstallNpmDecl } from '../../../../../.vowen/scripts/setup/lib/install-npm.d.mts'
import { installNpm } from '../../../../../.vowen/scripts/setup/lib/install-npm.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/install-npm.d.mts',
    import.meta.url,
  ),
)

describe('install-npm.d.mts', () => {
  it('declares installNpm matching install-npm.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    assert.ok(content.includes('export function installNpm(): void'))

    const typedInstallNpm: typeof InstallNpmDecl = installNpm
    assert.equal(typeof typedInstallNpm, 'function')
    assert.equal(typedInstallNpm.length, 0)
  })
})
