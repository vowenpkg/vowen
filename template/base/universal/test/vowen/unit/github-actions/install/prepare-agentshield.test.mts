import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  agentShieldIntegrityMatches,
  resolveAgentShieldPin,
  verifyNpmInstallerFloor,
} from '../../../../../.github/actions/vowen/install/prepare-agentshield.mjs'
import { verifyInstalledAgentShield } from '../../../../../.github/actions/vowen/install/verify-agentshield-install.mjs'

const archive = Buffer.from('pinned package archive')
const integrity = `sha512-${crypto.createHash('sha512').update(archive).digest('base64')}`

function catalog() {
  return {
    tools: {
      agentshield: {
        integrity,
        origin: 'npm',
        purl: 'pkg:npm/ecc-agentshield@1.6.0',
        version: '1.6.0',
      },
    },
  }
}

describe('AgentShield installer pin', () => {
  it('requires an exact catalog package version and SRI', () => {
    expect(resolveAgentShieldPin(catalog())).toEqual({
      integrity,
      version: '1.6.0',
    })
    expect(() =>
      resolveAgentShieldPin({
        tools: {
          agentshield: {
            ...catalog().tools.agentshield,
            purl: 'pkg:npm/ecc-agentshield@latest',
          },
        },
      }),
    ).toThrow(/exact ecc-agentshield/u)
    expect(() =>
      resolveAgentShieldPin({
        tools: {
          agentshield: {
            ...catalog().tools.agentshield,
            version: '1.6.1',
          },
        },
      }),
    ).toThrow(/version and npm origin/u)
  })

  it('compares archive bytes to the catalog SRI', () => {
    expect(agentShieldIntegrityMatches(archive, integrity)).toBe(true)
    expect(agentShieldIntegrityMatches(Buffer.from('changed'), integrity)).toBe(
      false,
    )
    expect(agentShieldIntegrityMatches(archive, 'sha512-not-base64')).toBe(
      false,
    )
  })
})

describe('Vowen npm installer floor', () => {
  it('accepts npm with archive and script-suppression support', () => {
    const calls: string[][] = []
    const run = (args: string[]) => {
      calls.push(args)
      return {
        status: 0,
        stdout: args[0] === 'pack' ? '--json --pack-destination' : 'true\n',
        stderr: '',
      }
    }
    expect(verifyNpmInstallerFloor({ run })).toBe(true)
    expect(calls).toEqual([
      ['pack', '--help'],
      ['config', 'get', 'ignore-scripts'],
    ])
  })

  it('rejects npm without pinned archive options or script suppression', () => {
    expect(() =>
      verifyNpmInstallerFloor({
        run: () => ({ status: 0, stdout: '--json', stderr: '' }),
      }),
    ).toThrow(/missing --pack-destination/u)
    expect(() =>
      verifyNpmInstallerFloor({
        run: args => ({
          status: 0,
          stdout: args[0] === 'pack' ? '--json --pack-destination' : 'false',
          stderr: '',
        }),
      }),
    ).toThrow(/ignore-scripts is not enforced/u)
  })
})

describe('AgentShield install verification', () => {
  it('accepts only the catalog-pinned installed version', () => {
    expect(
      verifyInstalledAgentShield({
        expectedVersion: '1.6.0',
        installedVersion: '1.6.0',
        binaryPath: '/runner/bin/agentshield',
      }),
    ).toBe(true)
    expect(() =>
      verifyInstalledAgentShield({
        expectedVersion: '1.6.0',
        installedVersion: '1.6.1',
        binaryPath: '/runner/bin/agentshield',
      }),
    ).toThrow(/version mismatch/u)
  })
})
