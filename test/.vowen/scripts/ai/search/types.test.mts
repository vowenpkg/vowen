import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  CodeSearchDependencies,
  CodeSearchInput,
  CodeSearchResult,
  SearchAction,
  SearchBackend,
  SearchEvidence,
} from '../../../../../.vowen/scripts/ai/search/types.mts'

describe('search/types', () => {
  it('loads module and validates structural type contracts', async () => {
    const mod =
      await import('../../../../../.vowen/scripts/ai/search/types.mts')
    assert.equal(typeof mod, 'object')

    const action: SearchAction = {
      id: 'multi_1',
      tool: 'multi_grep',
      query: 'alpha beta',
      patterns: ['alpha', 'beta'],
    }
    const evidence: SearchEvidence = {
      path: 'src/index.ts',
      line: 12,
      text: 'export const alpha = 1',
    }
    const backend: SearchBackend = {
      async search() {
        return [evidence]
      },
      async close() {},
    }
    const input: CodeSearchInput = {
      query: 'alpha beta',
      root: '/tmp/repo',
      allowSend: false,
      signal: new AbortController().signal,
    }
    const deps: CodeSearchDependencies = {
      backend,
    }
    const result: CodeSearchResult = {
      status: 'ok',
      strategy: 'fallback',
      fallbackReason: 'send-disabled',
      actions: [action],
      evidence: [evidence],
      errors: [],
      rounds: 1,
    }

    assert.equal(result.actions[0]?.tool, 'multi_grep')
    assert.equal(input.allowSend, false)
    assert.equal(
      (await deps.backend.search(action, { signal: input.signal! })).length,
      1,
    )
    await deps.backend.close()
  })
})
