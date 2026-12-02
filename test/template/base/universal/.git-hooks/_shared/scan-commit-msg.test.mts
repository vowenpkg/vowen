import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  scanLinearRefs,
  stripScanLabels,
} from '../../../../../../template/base/universal/.git-hooks/_shared/scan-commit-msg.mts'

describe('stripScanLabels', () => {
  it('returns text unchanged when no scan labels are present', () => {
    const input = 'fix: handle empty payload\n\n```\nB5 inside fence\n```'
    assert.deepEqual(stripScanLabels(input), {
      cleaned: input,
      removed: 0,
    })
  })

  it('scrubs scan-report labels outside fences while preserving fenced blocks', () => {
    const input = [
      'fix: resolve B5 and M92 in parser  ',
      '',
      '```sql',
      'SELECT H3, L400 FROM findings;',
      '```',
      '',
      'Also address H12 and leave fooB5, B5_bar, A-L9 untouched.',
    ].join('\r\n')

    assert.deepEqual(stripScanLabels(input), {
      cleaned: [
        'fix: resolve and in parser',
        '',
        '```sql',
        'SELECT H3, L400 FROM findings;',
        '```',
        '',
        'Also address and leave fooB5, B5_bar, A-L9 untouched.',
      ].join('\n'),
      removed: 3,
    })
  })
})

describe('scanLinearRefs', () => {
  it('extracts deduplicated team-key refs and linear.app URLs while skipping comment lines', () => {
    const msg = [
      '# ENG-999 in git comment line should be ignored',
      '  # PAT-888 indented git comment ignored',
      'ENG-123: fix PATCH-42 and PAT-7 (ENG-123 duplicate)',
      'See https://linear.app/vowen/issue/CORE-9/slug',
      'Also https://linear.app/acme/roadmap',
      'Ignore someENG-123foo and ENG-123bar',
    ].join('\n')

    assert.deepEqual(scanLinearRefs(msg), [
      'ENG-123',
      'PATCH-42',
      'PAT-7',
      'CORE-9',
      'linear.app/acme/roadmap',
    ])
  })

  it('stops collecting once the limit is reached and handles messages without refs', () => {
    assert.deepEqual(scanLinearRefs('plain commit message'), [])
    assert.deepEqual(
      scanLinearRefs('DEV-1, OPS-2, SEC-3, WEB-4, LAB-5, SMO-6', 2),
      ['DEV-1', 'OPS-2'],
    )
    assert.deepEqual(
      scanLinearRefs('DEV-1, OPS-2, SEC-3, WEB-4, LAB-5, SMO-6'),
      ['DEV-1', 'OPS-2', 'SEC-3', 'WEB-4', 'LAB-5'],
    )
  })
})
