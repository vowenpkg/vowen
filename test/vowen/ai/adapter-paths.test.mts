import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  GENERATED_AI_ADAPTER_PATHS,
  isGeneratedAiAdapterPath,
} from '../../../.vowen/scripts/ai/adapters/paths.mts'

describe('generated AI adapter paths', () => {
  it('recognizes every generated adapter destination', () => {
    for (const destination of GENERATED_AI_ADAPTER_PATHS) {
      assert.equal(isGeneratedAiAdapterPath(destination), true, destination)
    }
  })

  it('recognizes reserved roots and their descendants', () => {
    assert.equal(isGeneratedAiAdapterPath('.codex'), true)
    assert.equal(isGeneratedAiAdapterPath('.codex/custom-entry'), true)
  })

  it('normalizes path separators before checking generated destinations', () => {
    assert.equal(isGeneratedAiAdapterPath('.codex\\config.toml'), true)
    assert.equal(isGeneratedAiAdapterPath('nested/../.codex/config.toml'), true)
    assert.equal(isGeneratedAiAdapterPath('./CLAUDE.md'), true)
  })

  it('rejects paths outside generated roots and traversal attempts', () => {
    assert.equal(isGeneratedAiAdapterPath('src/index.mts'), false)
    assert.equal(isGeneratedAiAdapterPath('../.codex/config.toml'), false)
    assert.equal(isGeneratedAiAdapterPath('/.codex/config.toml'), false)
    assert.equal(
      isGeneratedAiAdapterPath('template/custom/.codex/config.toml'),
      false,
    )
  })
})
