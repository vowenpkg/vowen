import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { normalizePathCorpus } from '../../../../test/pasta/contracts/unit/paths/normalize-corpus.mts'

import {
  errorMessage,
  normalizePath as normalizeHookPath,
} from '../../../../template/base/universal/.git-hooks/_shared/runtime.mts'
import { normalizePath as normalizeClaudeHookPath } from '../../../../packages/ai/catalog/hooks/vowen/_shared/normalize-path.mts'
import {
  isPathSeparator,
  normalizePath as normalizeCheckPath,
} from './paths.mts'

const GOLDEN_PATH = fileURLToPath(
  new URL(
    '../../../../test/pasta/contracts/unit/paths/normalize.golden.json',
    import.meta.url,
  ),
)

describe('check path utilities', () => {
  it('matches the normalization golden corpus', () => {
    const corpus = normalizePathCorpus()
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as string[]

    const mismatches: string[] = []
    for (let index = 0; index < corpus.length; index += 1) {
      if (
        normalizeCheckPath(corpus[index]!) !== golden[index] ||
        normalizeHookPath(corpus[index]!) !== golden[index] ||
        normalizeClaudeHookPath(corpus[index]!) !== golden[index]
      ) {
        mismatches.push(JSON.stringify(corpus[index]))
      }
    }
    assert.equal(corpus.length, golden.length)
    assert.deepEqual(mismatches, [])
  })

  it('recognizes both path separator characters', () => {
    assert.equal(isPathSeparator(47), true)
    assert.equal(isPathSeparator(92), true)
    assert.equal(isPathSeparator(65), false)
  })

  it('renders empty and non-error failures safely', () => {
    assert.equal(errorMessage(new Error('failure')), 'failure')
    assert.equal(errorMessage(new Error('')), 'Unknown error')
    assert.equal(errorMessage(null), 'Unknown error')
    assert.equal(errorMessage(undefined), 'Unknown error')
    assert.equal(errorMessage({}), 'Unknown error')
    assert.equal(errorMessage(42), '42')
  })
})
