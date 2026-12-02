import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { verifyInstalledAgentShield as VerifyInstalledAgentShieldDecl } from '../../../../../../../../template/base/universal/.github/actions/vowen/install/verify-agentshield-install.d.mts'
import { verifyInstalledAgentShield } from '../../../../../../../../template/base/universal/.github/actions/vowen/install/verify-agentshield-install.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/install/verify-agentshield-install.d.mts',
    import.meta.url,
  ),
)

describe('verify-agentshield-install.d.mts', () => {
  it('declares verifyInstalledAgentShield matching verify-agentshield-install.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    assert.ok(
      content.includes('export declare function verifyInstalledAgentShield('),
      'missing declaration: export declare function verifyInstalledAgentShield(',
    )

    const typedVerify: typeof VerifyInstalledAgentShieldDecl =
      verifyInstalledAgentShield
    assert.equal(typeof typedVerify, 'function')

    assert.equal(
      typedVerify({
        binaryPath: '/usr/local/bin/agentshield',
        expectedVersion: '1.2.3',
        installedVersion: '1.2.3',
      }),
      true,
    )

    assert.throws(
      () =>
        typedVerify({
          binaryPath: '/usr/local/bin/agentshield',
          expectedVersion: '1.2.3',
          installedVersion: '1.2.4',
        }),
      /AgentShield version mismatch/,
    )
  })
})
