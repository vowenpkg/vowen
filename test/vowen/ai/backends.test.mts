import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BACKENDS,
  detectAvailableBackends,
  isBackendName,
  resolveBackendForRole,
} from '../../../.vowen/scripts/ai/backends/index.mts'
import {
  CLAUDE_SKILLS_LIST_BUDGET,
  CLIENT_LIMIT_BUFFER,
  CODEX_CATALOG_DESCRIPTION_CHARS,
  CODEX_ORCHESTRATOR_SKILLS,
  CODEX_PROJECT_DOC_MAX_BYTES,
  CODEX_SKILL_NAME_CHARS,
  CODEX_SKILLS_LIST_BUDGET,
  MANDATED_CATALOG_DESCRIPTION_CHARS,
  MANDATED_PROJECT_DOC_BYTES,
  MANDATED_SKILLS_ENUMERATED,
  MANDATED_SKILLS_LIST_CHARS,
  MANDATED_SKILL_NAME_CHARS,
  buffered,
  conservative,
  mandate,
} from '../../../.vowen/scripts/ai/client-limits.mts'

describe('AI backend selection', () => {
  it('builds backend arguments from defaults and environment overrides', () => {
    assert.deepEqual(BACKENDS.claude.run('prompt', 'out'), {
      argv: [
        '--print',
        '--model',
        'claude-haiku-4-5',
        '--effort',
        'low',
        '--permission-mode',
        'dontAsk',
      ],
      outMode: 'stdout',
    })
    assert.deepEqual(BACKENDS.codex.run('prompt', 'out').argv, [
      'exec',
      '--model',
      'gpt-6-luna',
      '-c',
      'model_reasoning_effort=low',
      '--full-auto',
      '--ephemeral',
      '-o',
      'out',
      '-',
    ])
    assert.deepEqual(BACKENDS.kimi.run('prompt', 'out').argv, [
      'chat',
      '--model',
      'kimi-latest',
      '--no-stream',
    ])
    assert.deepEqual(BACKENDS.opencode.run('prompt', 'out').argv, ['run'])
  })

  it('detects available backends through the injected availability probe', async () => {
    const seen: string[] = []
    const found = await detectAvailableBackends(async bin => {
      seen.push(bin)
      return bin === 'codex' || bin === 'kimi'
    })
    assert.deepEqual(seen.toSorted(), ['claude', 'codex', 'kimi', 'opencode'])
    assert.deepEqual([...found].toSorted(), ['codex', 'kimi'])
  })

  it('resolves available overrides, skips hybrid preferences, and reports fallback', () => {
    assert.deepEqual(
      resolveBackendForRole({
        available: new Set(['codex', 'opencode']),
        override: 'codex',
        preferenceOrder: ['claude'],
      }),
      { backend: 'codex', reason: 'override' },
    )
    assert.deepEqual(
      resolveBackendForRole({
        available: new Set(['codex', 'opencode']),
        override: 'claude',
        preferenceOrder: ['opencode', 'codex'],
      }),
      { backend: 'codex', overrideMissing: 'claude', reason: 'preference' },
    )
    assert.deepEqual(
      resolveBackendForRole({
        available: new Set(['opencode']),
        preferenceOrder: ['opencode'],
      }),
      { backend: undefined, reason: 'unavailable' },
    )
  })

  it('recognizes only the declared backend names', () => {
    for (const name of ['claude', 'codex', 'kimi', 'opencode']) {
      assert.equal(isBackendName(name), true)
    }
    assert.equal(isBackendName('unknown'), false)
    assert.equal(isBackendName('__proto__'), false)
  })
})

describe('AI client limits', () => {
  it('buffers, selects conservative limits, and derives mandates', () => {
    assert.equal(CLIENT_LIMIT_BUFFER, 0.95)
    assert.equal(buffered(101), 95)
    assert.equal(conservative(400, 100, 250), 100)
    assert.equal(mandate(400, 100, 250), 95)
    assert.equal(
      buffered(CODEX_PROJECT_DOC_MAX_BYTES),
      MANDATED_PROJECT_DOC_BYTES,
    )
    assert.equal(
      buffered(CODEX_ORCHESTRATOR_SKILLS),
      MANDATED_SKILLS_ENUMERATED,
    )
    assert.equal(buffered(CODEX_SKILL_NAME_CHARS), MANDATED_SKILL_NAME_CHARS)
    assert.equal(
      buffered(CODEX_CATALOG_DESCRIPTION_CHARS),
      MANDATED_CATALOG_DESCRIPTION_CHARS,
    )
    assert.equal(buffered(CODEX_SKILLS_LIST_BUDGET), MANDATED_SKILLS_LIST_CHARS)
    assert.equal(
      buffered(CLAUDE_SKILLS_LIST_BUDGET),
      MANDATED_SKILLS_LIST_CHARS,
    )
  })

  it('uses the smallest declared limit and floors the safety buffer', () => {
    assert.equal(conservative(8000, 8000), 8000)
    assert.equal(mandate(101, 100), 95)
    assert.equal(buffered(1), 0)
  })
})
