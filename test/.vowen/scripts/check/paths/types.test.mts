import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  AllowlistEntry,
  Finding,
} from '../../../../../.vowen/scripts/check/paths/types.mts'

describe('check/paths/types', () => {
  it('loads as a type-only module with no runtime exports', async () => {
    const mod =
      await import('../../../../../.vowen/scripts/check/paths/types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('defines compatible Finding and AllowlistEntry shapes', () => {
    const rules: Array<Finding['rule']> = ['A', 'B', 'C', 'D', 'F', 'G', 'H']
    const findings: Finding[] = rules.map((rule, index) => ({
      rule,
      file: `src/file-${index}.mts`,
      line: index + 1,
      snippet: 'path.join(root, "a")',
      message: `Rule ${rule} violation`,
      fix: 'Use canonical path helper',
    }))

    const minimalEntry: AllowlistEntry = {
      reason: 'Intentional fixture path',
    }
    const detailedEntry: AllowlistEntry = {
      file: 'src/file-0.mts',
      pattern: 'src/*.mts',
      rule: 'A',
      line: 1,
      snippet_hash: 'abc123',
      reason: 'Reviewed exception',
    }

    assert.equal(findings.length, 7)
    assert.equal(findings[0]?.rule, 'A')
    assert.equal(findings[6]?.rule, 'H')
    assert.equal(minimalEntry.reason, 'Intentional fixture path')
    assert.equal(detailedEntry.snippet_hash, 'abc123')
  })
})
