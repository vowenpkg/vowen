import assert from 'node:assert/strict'
import test from 'node:test'

import {
  formatSecretFindings,
  formatToolMissingFinding,
  parseTruffleHogFindings,
  readHitLocation,
  sortHits,
  type TruffleHogHit,
} from '../../../../../.vowen/scripts/doctor/scan/gap.mts'

test('readHitLocation handles invalid and missing metadata shapes', () => {
  assert.deepEqual(readHitLocation(undefined), {
    file: undefined,
    line: undefined,
  })
  assert.deepEqual(readHitLocation(null), {
    file: undefined,
    line: undefined,
  })
  assert.deepEqual(readHitLocation('not-an-object'), {
    file: undefined,
    line: undefined,
  })
  assert.deepEqual(readHitLocation({}), {
    file: undefined,
    line: undefined,
  })
  assert.deepEqual(readHitLocation({ Data: null }), {
    file: undefined,
    line: undefined,
  })
  assert.deepEqual(readHitLocation({ Data: 'bad' }), {
    file: undefined,
    line: undefined,
  })
  assert.deepEqual(readHitLocation({ Data: {} }), {
    file: undefined,
    line: undefined,
  })
  assert.deepEqual(readHitLocation({ Data: { Filesystem: 'bad' } }), {
    file: undefined,
    line: undefined,
  })
})

test('readHitLocation reads Filesystem and Git blocks and validates line', () => {
  assert.deepEqual(
    readHitLocation({
      Data: { Filesystem: { file: 'src/a.ts', line: 12 } },
    }),
    { file: 'src/a.ts', line: 12 },
  )

  assert.deepEqual(
    readHitLocation({
      Data: { Git: { file: 'src/b.ts', line: 4 } },
    }),
    { file: 'src/b.ts', line: 4 },
  )

  assert.deepEqual(
    readHitLocation({
      Data: { Filesystem: { file: 123, line: 0 } },
    }),
    { file: undefined, line: undefined },
  )

  assert.deepEqual(
    readHitLocation({
      Data: { Git: { file: 'src/c.ts', line: -3 } },
    }),
    { file: 'src/c.ts', line: undefined },
  )

  assert.deepEqual(
    readHitLocation({
      Data: { Git: { file: 'src/d.ts', line: Number.NaN } },
    }),
    { file: 'src/d.ts', line: undefined },
  )

  assert.deepEqual(
    readHitLocation({
      Data: { Git: { file: 'src/e.ts', line: '5' } },
    }),
    { file: 'src/e.ts', line: undefined },
  )
})

test('parseTruffleHogFindings parses JSONL, skips noise, and deduplicates', () => {
  const input = [
    '',
    '  ',
    'INFO starting trufflehog scan',
    '{not valid json',
    JSON.stringify({
      DetectorName: '',
      SourceMetadata: { Data: { Filesystem: { file: 'a.ts', line: 1 } } },
    }),
    JSON.stringify({
      DetectorName: 42,
      SourceMetadata: { Data: { Filesystem: { file: 'a.ts', line: 1 } } },
    }),
    JSON.stringify({
      DetectorName: 'AWS',
      SourceMetadata: { Data: { Filesystem: { line: 1 } } },
    }),
    JSON.stringify({
      DetectorName: 'AWS',
      Verified: true,
      SourceMetadata: {
        Data: { Filesystem: { file: 'src/keys.ts', line: 10 } },
      },
    }),
    // Duplicate of the verified AWS hit above
    JSON.stringify({
      DetectorName: 'AWS',
      Verified: true,
      SourceMetadata: {
        Data: { Filesystem: { file: 'src/keys.ts', line: 10 } },
      },
    }),
    // Same file/line but unverified -> distinct key
    JSON.stringify({
      DetectorName: 'AWS',
      Verified: false,
      SourceMetadata: {
        Data: { Filesystem: { file: 'src/keys.ts', line: 10 } },
      },
    }),
    // Git hit without line number
    JSON.stringify({
      DetectorName: 'GitHub',
      SourceMetadata: { Data: { Git: { file: '.env.sample' } } },
    }),
  ].join('\r\n')

  assert.deepEqual(parseTruffleHogFindings(input), [
    {
      detectorName: 'AWS',
      file: 'src/keys.ts',
      line: 10,
      verified: true,
    },
    {
      detectorName: 'AWS',
      file: 'src/keys.ts',
      line: 10,
      verified: false,
    },
    {
      detectorName: 'GitHub',
      file: '.env.sample',
      line: undefined,
      verified: false,
    },
  ])
})

test('sortHits ranks verified first, then file ascending, then line ascending', () => {
  const hits: TruffleHogHit[] = [
    { detectorName: 'A', file: 'b.ts', line: 20, verified: false },
    { detectorName: 'B', file: 'a.ts', line: 30, verified: false },
    { detectorName: 'C', file: 'a.ts', line: undefined, verified: false },
    { detectorName: 'D', file: 'z.ts', line: 1, verified: true },
    { detectorName: 'E', file: 'a.ts', line: 5, verified: true },
  ]

  const sorted = sortHits(hits)
  assert.deepEqual(
    sorted.map(h => h.detectorName),
    ['E', 'D', 'C', 'B', 'A'],
  )
  // Original array is untouched
  assert.equal(hits[0]!.detectorName, 'A')
})

test('formatSecretFindings formats verified and unverified hits with and without line', () => {
  const findings = formatSecretFindings([
    {
      detectorName: 'Generic',
      file: 'config.json',
      line: undefined,
      verified: false,
    },
    {
      detectorName: 'GitHub',
      file: 'scripts/deploy.sh',
      line: 7,
      verified: true,
    },
  ])

  assert.equal(findings.length, 2)

  assert.equal(findings[0]!.fixable, false)
  assert.equal(findings[0]!.where, 'scripts/deploy.sh:7')
  assert.match(findings[0]!.what, /GitHub \(VERIFIED live credential\)/)
  assert.match(
    findings[0]!.saw,
    /GitHub detector flagged a VERIFIED live credential/,
  )
  assert.match(findings[0]!.fix, /Rotate the exposed credential IMMEDIATELY/)
  assert.match(findings[0]!.wanted, /no credentials in tracked files/)

  assert.equal(findings[1]!.fixable, false)
  assert.equal(findings[1]!.where, 'config.json')
  assert.match(findings[1]!.what, /Generic \(unverified pattern match\)/)
  assert.match(
    findings[1]!.saw,
    /Generic detector flagged a unverified pattern match/,
  )
})

test('formatToolMissingFinding returns deterministic report-only finding', () => {
  const finding = formatToolMissingFinding()
  assert.equal(finding.fixable, false)
  assert.equal(
    finding.where,
    '.vowen/scripts/setup/security/external-tools.json (trufflehog)',
  )
  assert.match(finding.what, /TruffleHog unavailable/)
  assert.match(finding.saw, /NOT confirmed clean/)
  assert.match(finding.wanted, /setup-security-tools/)
  assert.match(finding.fix, /pnpm run setup/)
})
