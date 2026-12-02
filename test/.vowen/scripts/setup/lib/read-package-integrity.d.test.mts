import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { readPnpmLockIntegrity as ReadPnpmLockIntegrityDecl } from '../../../../../.vowen/scripts/setup/lib/read-package-integrity.d.mts'
import { readPnpmLockIntegrity } from '../../../../../.vowen/scripts/setup/lib/read-package-integrity.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/lib/read-package-integrity.d.mts',
    import.meta.url,
  ),
)

describe('read-package-integrity.d.mts', () => {
  it('declares readPnpmLockIntegrity matching read-package-integrity.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    assert.ok(
      content.includes('export declare function readPnpmLockIntegrity('),
      'missing declaration for readPnpmLockIntegrity',
    )

    const typedReader: typeof ReadPnpmLockIntegrityDecl = readPnpmLockIntegrity
    const lockfile = [
      'lockfileVersion: 9.0',
      'packages:',
      "  '@scope/pkg@1.2.3':",
      '    resolution: {integrity: sha512-singleQuoted==}',
      '  "double-pkg@2.0.0":',
      "    resolution: {integrity: 'sha512-doubleQuoted=='}",
      '  bare-pkg@3.1.4:',
      '    resolution: {integrity: sha512-bareQuoted==}',
    ].join('\n')

    assert.equal(
      typedReader(lockfile, '@scope/pkg', '1.2.3'),
      'sha512-singleQuoted==',
    )
    assert.equal(
      typedReader(lockfile, 'double-pkg', '2.0.0'),
      'sha512-doubleQuoted==',
    )
    assert.equal(
      typedReader(lockfile, 'bare-pkg', '3.1.4'),
      'sha512-bareQuoted==',
    )
    assert.equal(typedReader(lockfile, 'missing-pkg', '1.0.0'), undefined)
  })
})
