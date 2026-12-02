import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  clearFindings,
  findings,
  getFindings,
  pushFinding,
} from '../../../../../.vowen/scripts/check/paths/state.mts'
import type { Finding } from '../../../../../.vowen/scripts/check/paths/types.mts'

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    rule: 'A',
    file: 'scripts/example.mts',
    line: 10,
    snippet: 'path.join(repoRoot, "foo")',
    message: 'Unresolved path literal',
    fix: 'Move path helper to paths.mts',
    ...overrides,
  }
}

describe('check/paths/state', () => {
  beforeEach(() => {
    clearFindings()
  })

  afterEach(() => {
    clearFindings()
  })

  it('starts empty and returns the shared findings array reference', () => {
    assert.deepEqual(findings, [])
    assert.equal(getFindings(), findings)
    assert.equal(getFindings().length, 0)
  })

  it('appends pushed findings in order and exposes them through getFindings', () => {
    const first = makeFinding({ rule: 'A', line: 1 })
    const second = makeFinding({
      rule: 'B',
      file: 'scripts/other.mts',
      line: 24,
    })

    pushFinding(first)
    pushFinding(second)

    assert.equal(getFindings().length, 2)
    assert.deepEqual(getFindings(), [first, second])
    assert.equal(findings[0], first)
    assert.equal(findings[1], second)
  })

  it('clears findings in place without replacing the array instance', () => {
    const initialRef = getFindings()
    pushFinding(makeFinding())
    assert.equal(initialRef.length, 1)

    clearFindings()

    assert.equal(getFindings(), initialRef)
    assert.equal(findings.length, 0)
    assert.deepEqual(getFindings(), [])
  })
})
