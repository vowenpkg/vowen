import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  IntegrityWithProvenance,
  ProvenanceOpts,
  ProvenanceResult,
  ProvenanceStatus,
  checkStaleness as CheckStalenessDecl,
  checksumsMatch as ChecksumsMatchDecl,
  parseChecksumFile as ParseChecksumFileDecl,
  verifyIntegrityProvenance as VerifyIntegrityProvenanceDecl,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/verify-integrity-provenance.d.mts'
import {
  checkStaleness,
  checksumsMatch,
  parseChecksumFile,
  verifyIntegrityProvenance,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/verify-integrity-provenance.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/_shared/verify-integrity-provenance.d.mts',
    import.meta.url,
  ),
)

describe('verify-integrity-provenance.d.mts', () => {
  it('declares provenance types and functions matching verify-integrity-provenance.mjs', async () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export interface ProvenanceOpts',
      'export type ProvenanceStatus =',
      'export interface ProvenanceResult',
      'export type IntegrityWithProvenance =',
      'export function parseChecksumFile(',
      'export function checksumsMatch(',
      'export function checkStaleness(',
      'export function verifyIntegrityProvenance(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedParseChecksumFile: typeof ParseChecksumFileDecl =
      parseChecksumFile
    const typedChecksumsMatch: typeof ChecksumsMatchDecl = checksumsMatch
    const typedCheckStaleness: typeof CheckStalenessDecl = checkStaleness
    const typedVerifyIntegrityProvenance: typeof VerifyIntegrityProvenanceDecl =
      verifyIntegrityProvenance

    const digestHex = 'a'.repeat(64)
    const parsed = typedParseChecksumFile(`${digestHex}  tool.tar.gz`, {
      assetFilename: 'tool.tar.gz',
    })
    assert.equal(parsed, digestHex)

    assert.equal(typedChecksumsMatch(`sha256-${digestHex}`, parsed), true)

    const staleness = typedCheckStaleness('2026-01-01', {
      maxAgeDays: 90,
      now: new Date('2026-01-11T00:00:00Z'),
    })
    assert.deepEqual(staleness ? { ...staleness } : undefined, {
      ageDays: 10,
      stale: false,
    })

    const pin: IntegrityWithProvenance = {
      date: '2026-01-01',
      src: 'https://example.test/SHA256SUMS',
      value: `sha256-${digestHex}`,
    }
    const opts: ProvenanceOpts = {
      assetFilename: 'tool.tar.gz',
      fetch: async () =>
        new Response(`${digestHex}  tool.tar.gz\n`, { status: 200 }),
      maxAgeDays: 90,
      now: () => new Date('2026-01-11T00:00:00Z'),
      strict: false,
      warn: () => {},
    }
    const result: ProvenanceResult = await typedVerifyIntegrityProvenance(
      pin,
      opts,
    )
    const expectedStatus: ProvenanceStatus = 'pass'
    assert.equal(result.ok, true)
    assert.equal(result.status, expectedStatus)
    assert.equal(result.ageDays, 10)
  })
})
