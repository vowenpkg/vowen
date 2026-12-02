import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  CLAUDE_SKILLS_LIST_BUDGET,
  CLIENT_LIMIT_BUFFER,
  CODEX_CATALOG_DESCRIPTION_CHARS,
  CODEX_ORCHESTRATOR_SKILLS,
  CODEX_PROJECT_DOC_MAX_BYTES,
  CODEX_SKILLS_LIST_BUDGET,
  CODEX_SKILL_NAME_CHARS,
  MANDATED_CATALOG_DESCRIPTION_CHARS,
  MANDATED_PROJECT_DOC_BYTES,
  MANDATED_SKILLS_ENUMERATED,
  MANDATED_SKILLS_LIST_CHARS,
  MANDATED_SKILL_NAME_CHARS,
  buffered,
  conservative,
  mandate,
} from '../../../../.vowen/scripts/ai/client-limits.mts'

describe('client-limits', () => {
  it('applies the buffer and floors so mandates never exceed client limits', () => {
    assert.equal(CLIENT_LIMIT_BUFFER, 0.95)
    assert.equal(buffered(100), 95)
    assert.equal(buffered(10), 9)
    assert.equal(buffered(1), 0)
    assert.equal(buffered(1024), 972)
  })

  it('picks the most conservative client limit and computes mandates', () => {
    assert.equal(conservative(8000, 10_000), 8000)
    assert.equal(conservative(500, 100, 300), 100)
    assert.equal(conservative(64), 64)

    assert.equal(mandate(8000, 10_000), 7600)
    assert.equal(mandate(64, 128), 60)
  })

  it('exports expected raw client ceilings and derived mandates', () => {
    assert.equal(CODEX_SKILLS_LIST_BUDGET, 8000)
    assert.equal(CLAUDE_SKILLS_LIST_BUDGET, 8000)
    assert.equal(CODEX_ORCHESTRATOR_SKILLS, 100)
    assert.equal(CODEX_SKILL_NAME_CHARS, 64)
    assert.equal(CODEX_CATALOG_DESCRIPTION_CHARS, 1024)
    assert.equal(CODEX_PROJECT_DOC_MAX_BYTES, 32 * 1024)

    assert.equal(MANDATED_SKILLS_LIST_CHARS, 7600)
    assert.equal(MANDATED_SKILLS_ENUMERATED, 95)
    assert.equal(MANDATED_SKILL_NAME_CHARS, 60)
    assert.equal(MANDATED_CATALOG_DESCRIPTION_CHARS, 972)
    assert.equal(MANDATED_PROJECT_DOC_BYTES, 31_129)

    assert.ok(MANDATED_SKILLS_LIST_CHARS <= CODEX_SKILLS_LIST_BUDGET)
    assert.ok(MANDATED_SKILLS_LIST_CHARS <= CLAUDE_SKILLS_LIST_BUDGET)
    assert.ok(MANDATED_SKILLS_ENUMERATED <= CODEX_ORCHESTRATOR_SKILLS)
    assert.ok(MANDATED_SKILL_NAME_CHARS <= CODEX_SKILL_NAME_CHARS)
    assert.ok(
      MANDATED_CATALOG_DESCRIPTION_CHARS <= CODEX_CATALOG_DESCRIPTION_CHARS,
    )
    assert.ok(MANDATED_PROJECT_DOC_BYTES <= CODEX_PROJECT_DOC_MAX_BYTES)
  })
})
